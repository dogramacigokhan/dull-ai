// The server's own Claude login (server/src/claudeLogin.ts): folder paths, the auth status JSON, the login read (the CLI is
// faked: none runs) and the status kept in db.login.
import { execFile } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { broadcast } from "../src/bus.ts";
import { baseEnv, checkLogin, claudeConfigDir, globalConfigFile, normalizeFolder, parseAuthStatus, readLogin } from "../src/claudeLogin.ts";
import { db, onLogin } from "../src/store.ts";

vi.mock("node:child_process", async (importOriginal) => ({ ...(await importOriginal<typeof import("node:child_process")>()), execFile: vi.fn() }));
vi.mock("../src/bus.ts", async (importOriginal) => ({ ...(await importOriginal<typeof import("../src/bus.ts")>()), broadcast: vi.fn() }));

type Done = (err: unknown, stdout: string, stderr: string) => void;
const cli = vi.mocked(execFile) as unknown as ReturnType<typeof vi.fn>;
/** The CLI's answer, a moment later. */
const reply = (err: unknown, stdout: string) => (_file: string, _args: string[], _opts: unknown, done: Done) => { setTimeout(() => done(err, stdout, ""), 5); };
const failure = (fields: object) => Object.assign(new Error("failed"), fields);
const IN = JSON.stringify({ loggedIn: true, email: "me@example.com", orgName: "Org", subscriptionType: "team" });
const sent = () => vi.mocked(broadcast).mock.calls.map(([event, data]) => [event, data]);

beforeEach(() => {
  cli.mockReset();
  cli.mockImplementation(reply(null, IN));
  vi.mocked(broadcast).mockClear();
});

describe("normalizeFolder", () => {
  it("posix: expands ~, strips quotes and the trailing slash, resolves .., NFC; relative is null", () => {
    const home = "/Users/me";
    expect(normalizeFolder("~/.claude-work", home, "darwin")).toBe("/Users/me/.claude-work");
    expect(normalizeFolder("~", home, "darwin")).toBe("/Users/me");
    expect(normalizeFolder('  "/Users/me/.claude-work/"  ', home, "darwin")).toBe("/Users/me/.claude-work");
    expect(normalizeFolder("'/Users/me/x/../.claude-work'", home, "linux")).toBe("/Users/me/.claude-work");
    expect(normalizeFolder("/Users/me/Cafe\u0301", home, "darwin")).toBe("/Users/me/Caf\u00e9");
    expect(normalizeFolder("/", home, "darwin")).toBe("/");
    for (const bad of ["", "  ", ".claude-work", "~other/x", "./x", "C:\\Users\\me"]) expect(normalizeFolder(bad, home, "darwin")).toBeNull();
  });
  it("win32: ~\\ and ~/, drive paths with either slash; no drive is null", () => {
    const home = "C:\\Users\\me";
    expect(normalizeFolder("~\\.claude-work", home, "win32")).toBe("C:\\Users\\me\\.claude-work");
    expect(normalizeFolder("~/.claude-work/", home, "win32")).toBe("C:\\Users\\me\\.claude-work");
    expect(normalizeFolder('"D:/Claude/work\\"', home, "win32")).toBe("D:\\Claude\\work");
    expect(normalizeFolder("C:\\Users\\me\\x\\..\\.claude-work", home, "win32")).toBe("C:\\Users\\me\\.claude-work");
    for (const bad of ["\\Claude", "Claude\\work", "/Users/me/x"]) expect(normalizeFolder(bad, home, "win32")).toBeNull();
  });
});

describe("main folder and global config file", () => {
  const home = path.resolve(os.tmpdir(), "home-me");
  it("~/.claude and ~/.claude.json by default", () => {
    expect(claudeConfigDir({}, home)).toBe(path.join(home, ".claude"));
    expect(claudeConfigDir({ CLAUDE_CONFIG_DIR: " " }, home)).toBe(path.join(home, ".claude"));
    expect(globalConfigFile({}, home)).toBe(path.join(home, ".claude.json"));
  });
  it("the server env's CLAUDE_CONFIG_DIR, normalized, with the global config inside it", () => {
    const env = { CLAUDE_CONFIG_DIR: "~/e2e/claude/" };
    expect(claudeConfigDir(env, home)).toBe(path.join(home, "e2e", "claude"));
    expect(globalConfigFile(env, home)).toBe(path.join(home, "e2e", "claude", ".claude.json"));
  });
});

describe("parseAuthStatus", () => {
  const expires = "2026-12-21T10:00:00.000Z";
  it("a logged-in status", () => {
    const out = { loggedIn: true, authMethod: "claude.ai", email: "me@example.com", orgName: "Org", subscriptionType: "team", loginExpiresAt: expires };
    expect(parseAuthStatus(JSON.stringify(out, null, 2))).toEqual({ login: "ok", email: "me@example.com", orgName: "Org", plan: "team", loginExpiresAt: expires });
  });
  it("a logged-out status", () => {
    expect(parseAuthStatus('{"loggedIn":false,"authMethod":"none","loginExpiresAt":null}\n')).toEqual({ login: "logged_out", email: null, orgName: null, plan: null, loginExpiresAt: null });
  });
  it("epoch seconds and milliseconds become ISO", () => {
    const ms = Date.parse(expires);
    expect(parseAuthStatus(JSON.stringify({ loggedIn: true, loginExpiresAt: ms / 1000 }))?.loginExpiresAt).toBe(expires);
    expect(parseAuthStatus(JSON.stringify({ loggedIn: true, loginExpiresAt: ms }))?.loginExpiresAt).toBe(expires);
    expect(parseAuthStatus(JSON.stringify({ loggedIn: true, loginExpiresAt: "soon" }))?.loginExpiresAt).toBeNull();
  });
  it("a line before the JSON is skipped; anything else is null", () => {
    expect(parseAuthStatus('Warning: x\n{"loggedIn":true}')?.login).toBe("ok");
    for (const bad of ["", "garbage", "[]", "null", '{"email":"me@example.com"}']) expect(parseAuthStatus(bad)).toBeNull();
  });
});


describe("readLogin", () => {
  it("runs `claude auth status --json` with the env it is given", async () => {
    expect(await readLogin({ PATH: "/bin" })).toEqual({ login: "ok", email: "me@example.com", orgName: "Org", plan: "team", loginExpiresAt: null, error: null });
    expect(cli).toHaveBeenCalledWith(expect.any(String), ["auth", "status", "--json"], expect.objectContaining({ env: { PATH: "/bin" } }), expect.any(Function));
  });
  it("logged out: exit 1 with the JSON on stdout", async () => {
    cli.mockImplementationOnce(reply(failure({ code: 1 }), '{"loggedIn":false}'));
    expect(await readLogin({})).toMatchObject({ login: "logged_out", email: null, error: null });
  });
  it("a failure is a fixed text, never the CLI's output", async () => {
    cli.mockImplementationOnce(reply(failure({ code: "ENOENT" }), ""));
    expect(await readLogin({})).toMatchObject({ login: "error", error: "Claude Code was not found." });
    cli.mockImplementationOnce(reply(failure({ killed: true }), "partial output"));
    expect(await readLogin({})).toMatchObject({ login: "error", error: "The login check timed out." });
    cli.mockImplementationOnce(reply(failure({ code: 2 }), "some output"));
    expect(await readLogin({})).toEqual({ login: "error", email: null, orgName: null, plan: null, loginExpiresAt: null, error: "The login check failed." });
  });
});

describe("checkLogin", () => {
  it("two calls at once share one read; SSE login only when something but checkedAt changed; the hook after every check", async () => {
    const seen: string[] = [];
    onLogin((l) => seen.push(l.login));
    expect(db.login).toMatchObject({ login: "checking", checkedAt: null });
    const [x, y] = await Promise.all([checkLogin(), checkLogin()]);
    expect(x).toBe(y);
    expect(cli).toHaveBeenCalledTimes(1);
    expect(cli.mock.calls[0]![2].env).toEqual(baseEnv());
    expect(db.login).toBe(x);
    expect(x).toMatchObject({ login: "ok", email: "me@example.com", orgName: "Org", plan: "team", error: null });
    expect(x.checkedAt).not.toBeNull();
    expect(sent()).toEqual([["login", x]]);

    vi.mocked(broadcast).mockClear();
    const z = await checkLogin();
    expect(cli).toHaveBeenCalledTimes(2);
    expect(db.login).toBe(z);
    expect(sent()).toEqual([]);

    cli.mockImplementationOnce(reply(failure({ code: 1 }), '{"loggedIn":false}'));
    const out = await checkLogin();
    expect(sent()).toEqual([["login", out]]);
    expect(out).toMatchObject({ login: "logged_out", email: null, plan: null });
    expect(seen).toEqual(["ok", "ok", "logged_out"]);
  });
});

describe("baseEnv", () => {
  it("the server's env with Dull's client app name", () => {
    expect(baseEnv()).toMatchObject({ CLAUDE_AGENT_SDK_CLIENT_APP: "routines/0.1", DULL_DATA: process.env.DULL_DATA });
  });
});
