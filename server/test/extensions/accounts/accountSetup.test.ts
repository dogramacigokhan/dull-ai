// Extra Claude account folders (server/src/accountSetup.ts): folder problems, shared links, MCP copy, env, a missing folder's login.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { checkToolCall, DEFAULT_GUARD } from "../../../../scripts/creds-guard.mjs";
import {
  accountEnv, checkShared, copyMcpServers, folderProblem, guardEntries, MAIN_MADE_DIRS, readFolderLogin, setupShared,
} from "../../../src/extensions/accounts/accountSetup.ts";
import { pcCredsFolders } from "../../../src/credsFolders.ts";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "dull-accounts-"));
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));
const tempDir = (name: string) => fs.mkdtempSync(path.join(root, `${name}-`));
const write = (file: string, text: string) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};
const read = (file: string) => fs.readFileSync(file, "utf8");
const isLinkTo = (link: string, target: string) =>
  fs.lstatSync(link).isSymbolicLink() && fs.realpathSync(link) === fs.realpathSync(target);

/** Windows without link rights cannot make file links; those cases only run where it can. */
const canLink = (() => {
  const dir = tempDir("probe");
  write(path.join(dir, "f"), "");
  try {
    fs.symlinkSync(path.join(dir, "f"), path.join(dir, "l"), "file");
    return true;
  } catch {
    return false;
  }
})();

/** A main folder with two files and two folders of the SHARED list. */
function makeMain() {
  const main = tempDir("main");
  write(path.join(main, "settings.json"), '{"model":"opus"}');
  write(path.join(main, "CLAUDE.md"), "# rules");
  write(path.join(main, "agents", "explorer.md"), "agent");
  write(path.join(main, "skills", "x", "SKILL.md"), "skill");
  return main;
}
const NOW = new Date(2026, 10, 23, 14, 5);
const STAMP = "dull-backup-20261123-1405";

describe("folderProblem", () => {
  const main = tempDir("main");
  it("refuses a relative path, the root, the main folder, its inside and its parents, and another account's folder", async () => {
    expect(await folderProblem(null, main, [])).toMatch(/absolute/);
    expect(await folderProblem(path.parse(main).root, main, [])).toMatch(/root/);
    expect(await folderProblem(main, main, [])).toMatch(/main account's folder/);
    expect(await folderProblem(main.toUpperCase(), main, [])).toMatch(/main account's folder/);
    expect(await folderProblem(path.join(main, "sub"), main, [])).toMatch(/inside/);
    expect(await folderProblem(path.dirname(main), main, [])).toMatch(/contain/);
    const other = path.join(root, "work");
    expect(await folderProblem(other, main, [other.toUpperCase()])).toMatch(/Another account/);
  });
  it.skipIf(!canLink)("refuses a path that reaches the main folder through a link, also one not made yet", async () => {
    write(path.join(main, ".claude.json"), "{}");
    const links = tempDir("links");
    fs.symlinkSync(main, path.join(links, "to-main"), "dir");
    fs.symlinkSync(path.dirname(main), path.join(links, "to-parent"), "dir");
    expect(await folderProblem(path.join(links, "to-main"), main, [])).toMatch(/main account's folder/);
    expect(await folderProblem(path.join(links, "to-main", "new", "work"), main, [])).toMatch(/inside/);
    expect(await folderProblem(path.join(links, "to-parent"), main, [])).toMatch(/contain/);
    expect(await folderProblem(path.join(links, "work"), main, [])).toBeNull();
  });
  it("refuses a file and a non-empty folder that is not a Claude config folder", async () => {
    const file = path.join(tempDir("file"), "x.txt");
    write(file, "x");
    expect(await folderProblem(file, main, [])).toMatch(/not a folder/);
    const full = tempDir("full");
    write(path.join(full, "notes.txt"), "x");
    expect(await folderProblem(full, main, [])).toMatch(/not a Claude config folder/);
  });
  it("accepts a new path, an empty folder (.DS_Store aside) and a Claude config folder", async () => {
    expect(await folderProblem(path.join(root, "new-work"), main, [path.join(root, "work2")])).toBeNull();
    const empty = tempDir("empty");
    write(path.join(empty, ".DS_Store"), "");
    expect(await folderProblem(empty, main, [])).toBeNull();
    const claude = tempDir("claude");
    write(path.join(claude, ".claude.json"), "{}");
    write(path.join(claude, "history.jsonl"), "");
    expect(await folderProblem(claude, main, [])).toBeNull();
  });
});

describe.skipIf(!canLink)("setupShared", () => {
  it("creates the folder and the main folder's resume folders, and links every entry main has", async () => {
    const main = makeMain();
    const extra = path.join(root, "extra-new");
    const out = await setupShared(extra, main, { now: NOW });
    expect(out).toEqual({ issues: [], copied: [] });
    for (const dir of MAIN_MADE_DIRS) expect(fs.statSync(path.join(main, dir)).isDirectory()).toBe(true);
    for (const e of ["settings.json", "CLAUDE.md", "agents", "skills", ...MAIN_MADE_DIRS]) expect(isLinkTo(path.join(extra, e), path.join(main, e))).toBe(true);
    expect(fs.existsSync(path.join(extra, "hooks"))).toBe(false);
    expect(read(path.join(extra, "agents", "explorer.md"))).toBe("agent");
    expect(await checkShared(extra, main, [])).toEqual([]);
  });

  it("backs up a real entry, a wrong link and a dangling link (never deletes), with -2 / -3 on a clash", async () => {
    const main = makeMain();
    const extra = tempDir("extra");
    write(path.join(extra, "settings.json"), "mine");
    write(path.join(extra, `settings.json.${STAMP}`), "older backup");
    write(path.join(extra, `settings.json.${STAMP}-2`), "older backup 2");
    write(path.join(extra, "agents", "mine.md"), "my agent");
    const elsewhere = path.join(tempDir("elsewhere"), "CLAUDE.md");
    write(elsewhere, "other rules");
    fs.symlinkSync(elsewhere, path.join(extra, "CLAUDE.md"), "file");
    fs.symlinkSync(path.join(root, "gone"), path.join(extra, "skills"), "dir");
    expect((await setupShared(extra, main, { now: NOW })).issues).toEqual([]);
    expect(read(path.join(extra, `settings.json.${STAMP}-3`))).toBe("mine");
    expect(read(path.join(extra, `settings.json.${STAMP}`))).toBe("older backup");
    expect(read(path.join(extra, `agents.${STAMP}`, "mine.md"))).toBe("my agent");
    expect(fs.readlinkSync(path.join(extra, `CLAUDE.md.${STAMP}`))).toBe(elsewhere);
    expect(fs.readlinkSync(path.join(extra, `skills.${STAMP}`))).toBe(path.join(root, "gone"));
    for (const e of ["settings.json", "CLAUDE.md", "agents", "skills"]) expect(isLinkTo(path.join(extra, e), path.join(main, e))).toBe(true);
  });

  it("leaves a link that already points at the main entry untouched, also a relative one", async () => {
    const main = makeMain();
    const extra = tempDir("extra");
    const link = path.join(extra, "settings.json");
    fs.symlinkSync(path.relative(extra, path.join(main, "settings.json")), link, "file");
    fs.symlinkSync(path.join(main, "agents"), path.join(extra, "agents"), "dir");
    const before = [fs.lstatSync(link), fs.lstatSync(path.join(extra, "agents"))];
    await setupShared(extra, main, { now: NOW });
    const after = [fs.lstatSync(link), fs.lstatSync(path.join(extra, "agents"))];
    for (const [i, b] of before.entries()) {
      expect(after[i].ino).toBe(b.ino);
      expect(after[i].mtimeMs).toBe(b.mtimeMs);
    }
    expect(fs.readdirSync(extra).filter((n) => n.includes("dull-backup"))).toEqual([]);
  });

  it("puts a real entry back when the link fails, and reports it", async () => {
    const main = makeMain();
    const extra = tempDir("extra");
    write(path.join(extra, "settings.json"), "mine");
    const fail = (async () => {
      throw Object.assign(new Error("no"), { code: "EPERM" });
    }) as unknown as typeof fs.promises.symlink;
    const out = await setupShared(extra, main, { now: NOW, platform: "linux", symlink: fail });
    expect(out.issues).toContainEqual({ entry: "settings.json", problem: "failed", detail: "Could not link it (EPERM)." });
    expect(read(path.join(extra, "settings.json"))).toBe("mine");
    expect(fs.readdirSync(extra).filter((n) => n.includes("dull-backup"))).toEqual([]);
  });
});

describe("setupShared on Windows without link rights", () => {
  const filesFail = (async (target: fs.PathLike, p: fs.PathLike, type?: fs.symlink.Type | null) => {
    if (type === "file") throw Object.assign(new Error("no"), { code: "EPERM" });
    return fs.promises.symlink(target, p, type);
  }) as typeof fs.promises.symlink;

  it("copies the files, links the folders, re-copies a copy only when main's file is newer", async () => {
    const main = makeMain();
    const extra = tempDir("extra");
    const opts = { now: NOW, platform: "win32" as const, symlink: filesFail };
    const out = await setupShared(extra, main, opts);
    expect(out).toEqual({ issues: [], copied: ["settings.json", "CLAUDE.md"] });
    const copy = path.join(extra, "settings.json");
    expect(fs.lstatSync(copy).isFile()).toBe(true);
    expect(read(copy)).toBe('{"model":"opus"}');
    expect(isLinkTo(path.join(extra, "agents"), path.join(main, "agents"))).toBe(true);
    expect(await checkShared(extra, main, out.copied, "win32")).toEqual([]);

    write(path.join(main, "settings.json"), '{"model":"sonnet"}');
    const past = new Date(Date.now() - 3600_000);
    fs.utimesSync(copy, past, past);
    expect(await checkShared(extra, main, out.copied, "win32")).toEqual([{ entry: "settings.json", problem: "stale_copy" }]);
    const again = await setupShared(extra, main, { ...opts, copied: out.copied });
    expect(again).toEqual({ issues: [], copied: ["settings.json", "CLAUDE.md"] });
    expect(read(copy)).toBe('{"model":"sonnet"}');
    expect(fs.readdirSync(extra).filter((n) => n.includes("dull-backup"))).toEqual([]);
    expect(await checkShared(extra, main, again.copied, "win32")).toEqual([]);
  });
});

describe.skipIf(!canLink)("checkShared", () => {
  it("reports missing, not_linked, wrong_target, stale_copy and a resume folder missing in main", async () => {
    const main = makeMain();
    const extra = tempDir("extra");
    await setupShared(extra, main, { now: NOW });
    fs.rmSync(path.join(extra, "agents"));
    fs.rmSync(path.join(extra, "CLAUDE.md"));
    write(path.join(extra, "CLAUDE.md"), "real");
    fs.rmSync(path.join(extra, "skills"));
    fs.symlinkSync(tempDir("other"), path.join(extra, "skills"), "dir");
    fs.rmSync(path.join(extra, "settings.json"));
    write(path.join(extra, "settings.json"), "copy");
    const past = new Date(Date.now() - 3600_000);
    fs.utimesSync(path.join(extra, "settings.json"), past, past);
    fs.rmSync(path.join(main, "todos"), { recursive: true });
    expect(await checkShared(extra, main, ["settings.json"])).toEqual([
      { entry: "settings.json", problem: "stale_copy" },
      { entry: "CLAUDE.md", problem: "not_linked" },
      { entry: "agents", problem: "missing" },
      { entry: "skills", problem: "wrong_target" },
      { entry: "todos", problem: "missing", detail: "Missing in the main folder." },
    ]);
    expect(await checkShared(extra, main, [])).toContainEqual({ entry: "settings.json", problem: "not_linked" });
  });
});

describe("copyMcpServers", () => {
  const secret = "test-value-123";
  const servers = { github: { type: "http", url: "https://x.test", headers: { Authorization: `Bearer ${secret}` } }, local: { command: "x" } };
  const setup = (mainJson: string | null, extraJson: string | null) => {
    const dir = tempDir("mcp");
    const mainFile = path.join(dir, "main.json");
    const folder = path.join(dir, "work");
    fs.mkdirSync(folder);
    if (mainJson !== null) write(mainFile, mainJson);
    if (extraJson !== null) write(path.join(folder, ".claude.json"), extraJson);
    return { mainFile, folder, file: path.join(folder, ".claude.json") };
  };

  it("merges only mcpServers into the folder's file, keeping its other keys, and returns only the count", async () => {
    const { mainFile, folder, file } = setup(JSON.stringify({ userID: "main", mcpServers: servers, projects: { a: 1 } }), JSON.stringify({ userID: "work", mcpServers: { old: {} }, theme: "dark" }));
    const out = await copyMcpServers(mainFile, folder);
    expect(out).toEqual({ count: 2 });
    expect(JSON.stringify(out)).not.toContain(secret);
    expect(JSON.parse(read(file))).toEqual({ userID: "work", mcpServers: servers, theme: "dark" });
    expect(fs.readdirSync(folder)).toEqual([".claude.json"]);
  });

  it("creates a missing file with just the key, mode 0600", async () => {
    const { mainFile, folder, file } = setup(JSON.stringify({ mcpServers: servers }), null);
    expect(await copyMcpServers(mainFile, folder)).toEqual({ count: 2 });
    expect(JSON.parse(read(file))).toEqual({ mcpServers: servers });
    if (process.platform !== "win32") expect(fs.statSync(file).mode & 0o777).toBe(0o600);
  });

  it("removes the key when main has none, and creates nothing when the folder has no file", async () => {
    const a = setup(JSON.stringify({ userID: "main" }), JSON.stringify({ userID: "work", mcpServers: servers }));
    expect(await copyMcpServers(a.mainFile, a.folder)).toEqual({ count: 0 });
    expect(JSON.parse(read(a.file))).toEqual({ userID: "work" });
    const b = setup(JSON.stringify({ userID: "main" }), null);
    expect(await copyMcpServers(b.mainFile, b.folder)).toEqual({ count: 0 });
    expect(fs.existsSync(b.file)).toBe(false);
  });

  it("changes nothing when main's file is missing or unreadable, or the folder's file is unreadable", async () => {
    const extra = JSON.stringify({ userID: "work", mcpServers: { old: {} } });
    const missing = setup(null, extra);
    expect(await copyMcpServers(missing.mainFile, missing.folder)).toEqual({ error: expect.stringMatching(/not found/) });
    expect(read(missing.file)).toBe(extra);
    const bad = setup(`{"mcpServers": {"x": "${secret}"`, extra);
    const out = await copyMcpServers(bad.mainFile, bad.folder);
    expect(out).toEqual({ error: expect.stringMatching(/could not be read/) });
    expect(JSON.stringify(out)).not.toContain(secret);
    expect(read(bad.file)).toBe(extra);
    const broken = setup(JSON.stringify({ mcpServers: servers }), "{not json");
    expect(await copyMcpServers(broken.mainFile, broken.folder)).toEqual({ error: expect.stringMatching(/This account's/) });
    expect(read(broken.file)).toBe("{not json");
  });
});

describe("accountEnv", () => {
  const base = { PATH: "/bin", ANTHROPIC_API_KEY: "k", anthropic_auth_token: "t", Claude_Code_OAuth_Token: "o", CLAUDE_CONFIG_DIR: "/e2e/claude", OTHER: "1" };
  it("main: the base env as is, its CLAUDE_CONFIG_DIR too", () => {
    const env = accountEnv(base, null, false);
    expect(env).toEqual(base);
    expect(env).not.toBe(base);
  });
  it("extra: its folder and no auth token (any key case)", () => {
    expect(accountEnv({ ...base, claude_config_dir: "/x" }, "/Users/me/.claude-work", false)).toEqual({ PATH: "/bin", OTHER: "1", CLAUDE_CONFIG_DIR: "/Users/me/.claude-work" });
  });
  it("extra with keepTokens (e2e): the tokens stay", () => {
    expect(accountEnv(base, "/q", true)).toEqual({ ...base, CLAUDE_CONFIG_DIR: "/q" });
  });
});

describe("readFolderLogin", () => {
  it("a missing folder is folder_missing, without running the CLI or creating anything", async () => {
    const folder = path.join(root, "no-such-account");
    expect(await readFolderLogin(folder, {})).toEqual({ login: "folder_missing", email: null, orgName: null, plan: null, loginExpiresAt: null, error: null });
    expect(fs.existsSync(folder)).toBe(false);
  });
});

describe("guardEntries", () => {
  it("~/… under home, forward slashes; absolute elsewhere", () => {
    expect(guardEntries("/Users/me/.claude-work", "/Users/me")).toEqual(["~/.claude-work/.credentials.json", "~/.claude-work/.claude.json"]);
    expect(guardEntries("C:\\Users\\Me\\.claude-work", "C:\\Users\\me")).toEqual(["~/.claude-work/.credentials.json", "~/.claude-work/.claude.json"]);
    expect(guardEntries("/Volumes/X/claude", "/Users/me")).toEqual(["/Volumes/X/claude/.credentials.json", "/Volumes/X/claude/.claude.json"]);
  });
  it("the guard blocks them, and prompts do not list them as credentials folders", () => {
    const folder = path.join(os.homedir(), ".claude-work");
    const cfg = { ...DEFAULT_GUARD, protectedPaths: [...DEFAULT_GUARD.protectedPaths, ...guardEntries(folder)] };
    for (const f of [".credentials.json", ".claude.json"]) expect(checkToolCall("Read", { file_path: path.join(folder, f) }, root, cfg).allowed).toBe(false);
    expect(checkToolCall("Read", { file_path: path.join(folder, "settings.json") }, root, cfg).allowed).toBe(true);
    expect(pcCredsFolders(cfg.protectedPaths)).toEqual(pcCredsFolders(DEFAULT_GUARD.protectedPaths));
  });
});
