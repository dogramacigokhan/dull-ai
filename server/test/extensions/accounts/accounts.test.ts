// Claude accounts (server/src/accounts.ts + store.ts): loading accounts.json, per-account usage, add / rename / remove,
// status checks one at a time per account. Temp folders only; the login read is faked (no CLI runs).
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import "../../../src/agent.ts"; // first: agent.ts and limitCheck.ts import each other (through usage.ts), and agent.ts registers with it at import
import { ACCOUNTS_EXT, FOLDER_CHARS_TEXT, MAIN_ACCOUNT, MAIN_ACCOUNT_NAME, plainFolder } from "../../../../shared/extensions/accounts/accounts.ts";
import { normPath } from "../../../../scripts/creds-guard.mjs";
import { guardEntries } from "../../../src/extensions/accounts/accountSetup.ts";
import {
  agentEnv, createAccount, deleteAccount, fullCheck, getAccount, helperAccount, listAccounts, patchAccount, recheckShared, refreshStatus,
  setLiveOn, switchBlocked, taskAccountPatch, usableNow, whyUnusable,
} from "../../../src/extensions/accounts/accounts.ts";
import { whenText } from "../../../src/util.ts";
import { broadcast } from "../../../src/bus.ts";
import { db, loadUsage, onRateLimit, setGuard } from "../../../src/store.ts";
import { adb, loadAccounts, onAccountRateLimit, recordRateLimit, setAccountUsage } from "../../../src/extensions/accounts/store.ts";
import accountsExtension, { wire } from "../../../src/extensions/accounts/index.ts";
import { registerExtension } from "../../../src/extensions.ts";

const login = { active: 0, most: 0 };
// The one CLI call of these modules is the login read (claudeLogin.ts readLogin: `claude auth status --json`); a missing
// folder never gets there (accountSetup.ts readFolderLogin answers folder_missing first).
vi.mock("node:child_process", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:child_process")>()),
  execFile: vi.fn((_file: string, _args: string[], _opts: unknown, done: (err: null, stdout: string, stderr: string) => void) => {
    login.most = Math.max(login.most, ++login.active);
    setTimeout(() => {
      login.active--;
      done(null, JSON.stringify({ loggedIn: true, email: "qa@example.com", orgName: "Example", subscriptionType: "team" }), "");
    }, 10);
  }),
}));
const readLogin = vi.mocked(execFile);
/** The login read's call with this env. */
const withEnv = (env: Record<string, string>) =>
  [expect.any(String), ["auth", "status", "--json"], expect.objectContaining({ env: expect.objectContaining(env) }), expect.any(Function)] as const;
vi.mock("../../../src/bus.ts", async (importOriginal) => ({ ...(await importOriginal<typeof import("../../../src/bus.ts")>()), broadcast: vi.fn() }));

const root = fs.mkdtempSync(path.join(os.tmpdir(), "dull-accounts-api-"));
const mainDir = path.join(root, "main");
const MCP = { github: { command: "gh-mcp" }, notes: { url: "http://localhost:9" } };
fs.mkdirSync(path.join(mainDir, "agents"), { recursive: true });
fs.writeFileSync(path.join(mainDir, "settings.json"), "{}");
fs.writeFileSync(path.join(mainDir, ".claude.json"), JSON.stringify({ mcpServers: MCP, userID: "x" }));
const configDirBefore = process.env.CLAUDE_CONFIG_DIR;
process.env.CLAUDE_CONFIG_DIR = mainDir;
afterAll(() => {
  process.env.CLAUDE_CONFIG_DIR = configDirBefore;
  fs.rmSync(root, { recursive: true, force: true });
});

let n = 0;
const newFolder = () => path.join(root, `extra-${++n}`);
const statusOf = async (f: () => unknown) => {
  try {
    await f();
  } catch (e) {
    return { status: (e as { status?: number }).status, message: (e as Error).message };
  }
  return { status: 200, message: "" };
};
registerExtension(accountsExtension);
wire(); // its state goes out as SSE "ext" after every account change (store.ts onLimitsChanged), Main's status follows the login (onLogin)
const sent = () => vi.mocked(broadcast).mock.calls.map(([event]) => event);
/** A link to target; on Windows without the file-symlink right (no Developer Mode) a file is a copy instead, setupShared's fallback. */
const isLinkTo = (link: string, target: string) =>
  fs.lstatSync(link).isSymbolicLink()
    ? fs.realpathSync(link) === fs.realpathSync(target)
    : process.platform === "win32" && fs.statSync(target).isFile() && fs.readFileSync(link).equals(fs.readFileSync(target));
const guardHas = (entry: string) => db.guard.protectedPaths.filter((p) => normPath(p) === normPath(entry)).length;

beforeEach(() => {
  vi.mocked(broadcast).mockClear();
  vi.mocked(readLogin).mockClear();
});

describe("loadAccounts", () => {
  it("main is always there and first, with the given usage object", () => {
    const usage = loadUsage({});
    for (const raw of [undefined, null, {}, "x", []]) {
      const [main, ...rest] = loadAccounts(raw, usage);
      expect(rest).toEqual([]);
      expect(main).toMatchObject({ id: MAIN_ACCOUNT, name: MAIN_ACCOUNT_NAME, configDir: null, useInAuto: true, status: { login: "checking", checkedAt: null } });
      expect(main.usage).toBe(usage);
    }
  });

  it("keeps main's name and switch, not its stored usage or folder; extras by createdAt, junk dropped, gaps filled", () => {
    const usage = loadUsage({});
    const list = loadAccounts([
      { id: "acc_b", name: "Home", configDir: "/x/b", useInAuto: false, createdAt: "2026-11-23T10:00:00.000Z",
        status: { login: "ok", email: "b@example.com" }, usage: { plan: "team" }, copied: ["settings.json", 3], mcpSync: { count: 2, at: "t" } },
      "junk", null, { id: 5, configDir: "/x/c" }, { id: "acc_c" }, { id: "acc_b", configDir: "/x/dup" },
      { id: "acc_a", configDir: "/x/.claude-a", createdAt: "2026-11-22T10:00:00.000Z", status: { login: "nope" } },
      { id: MAIN_ACCOUNT, name: "Work", configDir: "/x/main", useInAuto: false, usage: { plan: "stale" } },
    ], usage);
    expect(list.map((a) => a.id)).toEqual([MAIN_ACCOUNT, "acc_a", "acc_b"]);
    expect(list[0]).toMatchObject({ name: "Work", configDir: null, useInAuto: false });
    expect(list[0].usage).toBe(usage);
    expect(list[1]).toMatchObject({ name: ".claude-a", configDir: "/x/.claude-a", useInAuto: true, status: { login: "checking" }, copied: [], mcpSync: null });
    expect(list[1].usage).toEqual(loadUsage({}));
    expect(list[2]).toMatchObject({ name: "Home", useInAuto: false, status: { login: "ok", email: "b@example.com", issues: [] }, copied: ["settings.json"], mcpSync: { count: 2 } });
    expect(list[2].usage.plan).toBe("team");
  });
});

describe("createAccount", () => {
  it("refuses bad names and folders with a plain 400 and adds nothing", async () => {
    const before = listAccounts().length;
    const notEmpty = newFolder();
    fs.mkdirSync(notEmpty);
    fs.writeFileSync(path.join(notEmpty, "notes.txt"), "x");
    const cases: [unknown, string][] = [
      [{ name: " ", configDir: newFolder() }, "Use a name of 1 to 24 characters."],
      [{ name: "x".repeat(25), configDir: newFolder() }, "Use a name of 1 to 24 characters."],
      [{ configDir: newFolder() }, "Use a name of 1 to 24 characters."],
      [{ name: "main", configDir: newFolder() }, "Another account has that name."],
      [{ name: "Spare" }, "Use an absolute folder path, for example ~/.claude-work."],
      [{ name: "Spare", configDir: "relative/folder" }, "Use an absolute folder path, for example ~/.claude-work."],
      [{ name: "Spare", configDir: mainDir }, "That is the main account's folder."],
      [{ name: "Spare", configDir: path.join(mainDir, "inner") }, "The folder cannot be inside the main account's folder."],
      [{ name: "Spare", configDir: notEmpty }, "That folder is not empty and is not a Claude config folder."],
      ...["x$y", "a&b", "a\u0007b", "it's", 'a"b', "a`b"].map((odd): [unknown, string] =>
        [{ name: "Spare", configDir: path.join(root, odd) }, FOLDER_CHARS_TEXT]),
    ];
    for (const [body, message] of cases) expect(await statusOf(() => createAccount(body))).toEqual({ status: 400, message });
    expect(listAccounts()).toHaveLength(before);
    expect(readLogin).not.toHaveBeenCalled();
  });

  it("plainFolder: letters (any script, with marks), digits, spaces and . _ - ~ / \\ : only", () => {
    for (const ok of ["/Users/me/.claude-work", "C:\\Users\\Zoë Müller\\.claude work", "/home/me/.claude_2~x", "/Users/me/Cafe\u0301"])
      expect(plainFolder(ok), ok).toBe(true);
    for (const odd of ["", "/tmp/x$y", "/tmp/a&b", "/tmp/a\u0007b", "/tmp/it's", "/tmp/a(b)", "/tmp/a;b", "/tmp/a\nb", "/tmp/a%b"])
      expect(plainFolder(odd), JSON.stringify(odd)).toBe(false);
  });

  it("prepares the folder, copies main's MCP servers, adds the guard entries once and reads the login; outside Auto", async () => {
    const folder = newFolder();
    const [credentials, config] = guardEntries(folder);
    setGuard({ protectedPaths: [...db.guard.protectedPaths, credentials] });
    const a = await createAccount({ name: "  Home ", configDir: `${folder}/` });
    expect(a.id).toMatch(/^acc_/);
    expect(a).toMatchObject({
      name: "Home", configDir: folder, useInAuto: false, mcpSync: { count: 2 },
      status: { login: "ok", email: "qa@example.com", plan: "team", issues: [], error: null },
    });
    expect(a.usage.plan).toBe("team");
    expect(listAccounts().at(-1)).toBe(a);
    expect(isLinkTo(path.join(folder, "settings.json"), path.join(mainDir, "settings.json"))).toBe(true);
    expect(isLinkTo(path.join(folder, "agents"), path.join(mainDir, "agents"))).toBe(true);
    expect(fs.existsSync(path.join(mainDir, "projects"))).toBe(true);
    expect(JSON.parse(fs.readFileSync(path.join(folder, ".claude.json"), "utf8"))).toEqual({ mcpServers: MCP });
    expect(guardHas(credentials)).toBe(1);
    expect(guardHas(config)).toBe(1);
    expect(readLogin).toHaveBeenLastCalledWith(...withEnv({ CLAUDE_CONFIG_DIR: folder }));
    expect(sent()).toContain("ext");

    expect(await statusOf(() => createAccount({ name: "Other", configDir: folder }))).toEqual({ status: 400, message: "Another account already uses this folder." });
    expect(await statusOf(() => createAccount({ name: "home", configDir: newFolder() }))).toEqual({ status: 400, message: "Another account has that name." });
  });
});

describe("agentEnv", () => {
  it("main keeps the server's own config folder; an extra gets its folder; an unknown id is main", async () => {
    const a = await createAccount({ name: "Env", configDir: newFolder() });
    expect(agentEnv(MAIN_ACCOUNT)).toMatchObject({ CLAUDE_CONFIG_DIR: mainDir, CLAUDE_AGENT_SDK_CLIENT_APP: "routines/0.1" });
    expect(agentEnv(a.id)).toMatchObject({ CLAUDE_CONFIG_DIR: a.configDir, CLAUDE_AGENT_SDK_CLIENT_APP: "routines/0.1" });
    expect(agentEnv("acc_unknown").CLAUDE_CONFIG_DIR).toBe(mainDir);
  });
});

describe("per-account usage", () => {
  it("main's events change db.usage in place and send usage + account; an extra's change only its own usage", async () => {
    const extra = await createAccount({ name: "Usage", configDir: newFolder() });
    const mainUsage = db.usage;
    const hook = vi.fn();
    onRateLimit(() => hook(MAIN_ACCOUNT)); // the server's own login has its own hook
    onAccountRateLimit(hook);
    vi.mocked(broadcast).mockClear();

    recordRateLimit({ status: "allowed", rateLimitType: "five_hour", utilization: 0.4 }, MAIN_ACCOUNT);
    expect(db.usage).toBe(mainUsage);
    expect(getAccount(MAIN_ACCOUNT).usage).toBe(mainUsage);
    expect(mainUsage.windows.five_hour?.utilization).toBe(0.4);
    expect(extra.usage.windows.five_hour).toBeUndefined();
    expect(sent()).toEqual(["usage", "ext"]);
    expect(hook).toHaveBeenLastCalledWith(MAIN_ACCOUNT);

    vi.mocked(broadcast).mockClear();
    recordRateLimit({ status: "allowed_warning", rateLimitType: "seven_day", utilization: 0.9 }, extra.id);
    expect(extra.usage.windows.seven_day?.utilization).toBe(0.9);
    expect(mainUsage.windows.seven_day).toBeUndefined();
    expect(vi.mocked(broadcast).mock.calls).toEqual([["ext", { id: ACCOUNTS_EXT, data: { accounts: listAccounts() } }]]);
    expect(hook).toHaveBeenLastCalledWith(extra.id);

    vi.mocked(broadcast).mockClear();
    hook.mockClear();
    const mainBefore = structuredClone(mainUsage);
    recordRateLimit({ status: "allowed", rateLimitType: "seven_day_opus", utilization: 0.1 }, "acc_unknown");
    setAccountUsage("acc_unknown", { metersError: "z" });
    expect(mainUsage).toEqual(mainBefore);
    expect(sent()).toEqual([]);
    expect(hook).not.toHaveBeenCalled();

    setAccountUsage(extra.id, { metersError: "x" });
    expect(extra.usage.metersError).toBe("x");
    expect(mainUsage.metersError).toBeNull();
    setAccountUsage(MAIN_ACCOUNT, { metersError: "y" });
    expect(mainUsage.metersError).toBe("y");
    expect(getAccount(MAIN_ACCOUNT).usage).toBe(db.usage);
  });
});

describe("patchAccount", () => {
  it("renames (main too) with the add rules and switches useInAuto", async () => {
    const a = await createAccount({ name: "Patch", configDir: newFolder() });
    expect(patchAccount(MAIN_ACCOUNT, { name: " Work " }).name).toBe("Work");
    expect(await statusOf(() => patchAccount(a.id, { name: "work" }))).toEqual({ status: 400, message: "Another account has that name." });
    expect(patchAccount(a.id, { name: "PATCH" }).name).toBe("PATCH");
    expect((await statusOf(() => patchAccount(a.id, { name: "" }))).status).toBe(400);
    expect((await statusOf(() => patchAccount(a.id, { name: "New", useInAuto: "no" }))).status).toBe(400);
    expect(a.name).toBe("PATCH");
    expect(patchAccount(MAIN_ACCOUNT, { useInAuto: false })).toMatchObject({ name: "Work", useInAuto: false });
    expect(patchAccount(a.id, { useInAuto: false }).useInAuto).toBe(false);
    expect((await statusOf(() => patchAccount("acc_nope", {}))).status).toBe(404);
    patchAccount(MAIN_ACCOUNT, { name: MAIN_ACCOUNT_NAME, useInAuto: true });
  });
});

describe("deleteAccount", () => {
  it("refuses main; forgets the account, never its folder or the guard entries for its login files", async () => {
    expect(await statusOf(() => deleteAccount(MAIN_ACCOUNT))).toEqual({ status: 400, message: "The main account cannot be removed." });
    const keep = await createAccount({ name: "Keep", configDir: newFolder() });
    const folder = newFolder();
    const a = await createAccount({ name: "Gone", configDir: folder });
    vi.mocked(broadcast).mockClear();
    deleteAccount(a.id);
    expect(listAccounts()).not.toContain(a);
    expect(vi.mocked(broadcast)).toHaveBeenCalledWith("ext", { id: ACCOUNTS_EXT, data: { accounts: listAccounts() } });
    for (const e of guardEntries(folder)) expect(guardHas(e)).toBe(1);
    for (const e of guardEntries(keep.configDir!)) expect(guardHas(e)).toBe(1);
    expect(isLinkTo(path.join(folder, "settings.json"), path.join(mainDir, "settings.json"))).toBe(true);
    expect(fs.existsSync(path.join(folder, ".claude.json"))).toBe(true);
    expect((await statusOf(() => deleteAccount(a.id))).status).toBe(404);
  });
});

describe("status checks", () => {
  it("two calls at once share one login read; a later call reads again", async () => {
    const [x, y] = await Promise.all([refreshStatus(MAIN_ACCOUNT), refreshStatus(MAIN_ACCOUNT)]);
    expect(x).toBe(y);
    expect(readLogin).toHaveBeenCalledTimes(1);
    expect(readLogin).toHaveBeenLastCalledWith(...withEnv({ CLAUDE_CONFIG_DIR: mainDir }));
    expect(x.status).toMatchObject({ login: "ok", email: "qa@example.com", plan: "team", issues: [] });
    expect(x.status).toEqual({ ...db.login, issues: [] }); // Main's status is the server's login
    expect(sent()).toEqual(["login", "ext"]);
    vi.mocked(broadcast).mockClear();
    await refreshStatus(MAIN_ACCOUNT);
    expect(readLogin).toHaveBeenCalledTimes(2);
    expect(x.status.checkedAt).toBe(db.login.checkedAt);
    expect(sent()).toEqual([]); // nothing but checkedAt changed
  });

  it("checks of one account run one at a time; Check again repairs a removed link and keeps the MCP count on a failed copy", async () => {
    const folder = newFolder();
    const a = await createAccount({ name: "Repair", configDir: folder });
    fs.rmSync(path.join(folder, "settings.json"));
    expect((await refreshStatus(a.id)).status.issues).toEqual([{ entry: "settings.json", problem: "missing" }]);

    const mainConfig = path.join(mainDir, ".claude.json");
    fs.renameSync(mainConfig, `${mainConfig}.away`);
    login.most = 0;
    await Promise.all([refreshStatus(a.id), fullCheck(a.id), refreshStatus(a.id)]);
    fs.renameSync(`${mainConfig}.away`, mainConfig);
    expect(login.most).toBe(1);
    expect(a.status.issues).toEqual([]);
    expect(isLinkTo(path.join(folder, "settings.json"), path.join(mainDir, "settings.json"))).toBe(true);
    expect(a.mcpSync).toMatchObject({ count: 2, error: "The main account's Claude config file was not found." });
  });

  it("a check queued for an account removed meanwhile touches nothing", async () => {
    const folder = newFolder();
    const a = await createAccount({ name: "Removed", configDir: folder });
    vi.mocked(readLogin).mockClear();
    const first = refreshStatus(a.id);
    await vi.waitFor(() => expect(readLogin).toHaveBeenCalledTimes(1));
    const check = fullCheck(a.id);
    deleteAccount(a.id);
    fs.rmSync(folder, { recursive: true });
    vi.mocked(broadcast).mockClear();
    await Promise.all([first, check]);
    expect(fs.existsSync(folder)).toBe(false);
    expect(readLogin).toHaveBeenCalledTimes(1);
    expect(sent()).toEqual([]);
  });

  it("usableNow: main always; an extra while logged in with its folder there; a deleted folder is read again, never made", async () => {
    expect(usableNow(getAccount(MAIN_ACCOUNT))).toBe(true);
    const folder = newFolder();
    const a = await createAccount({ name: "Usable", configDir: folder });
    expect(usableNow(a)).toBe(true);
    fs.rmSync(folder, { recursive: true });
    expect(usableNow(a)).toBe(false);
    await vi.waitFor(() => expect(a.status.login).toBe("folder_missing"));
    expect(usableNow(a)).toBe(false);
    expect(fs.existsSync(folder)).toBe(false);
    const b = await createAccount({ name: "Usable2", configDir: newFolder() });
    deleteAccount(b.id);
    expect(usableNow(b)).toBe(false);
  });

  it("a deleted folder is folder_missing and is not made again", async () => {
    const folder = newFolder();
    const a = await createAccount({ name: "Missing", configDir: folder });
    fs.rmSync(folder, { recursive: true });
    const r = await refreshStatus(a.id);
    expect(r.status).toMatchObject({ login: "folder_missing", email: null, issues: [], error: null });
    expect(r.status.checkedAt).not.toBeNull();
    expect(fs.existsSync(folder)).toBe(false);
  });
});

describe("task account", () => {
  it("whyUnusable / switchBlocked: main always usable; an unknown id, a logged-out or broken extra say why; out until later blocks switches only", async () => {
    expect(whyUnusable(MAIN_ACCOUNT)).toBeNull();
    expect(whyUnusable("acc_nope")).toBe("removed");
    expect(switchBlocked("acc_nope")).toBe("removed");

    const folder = newFolder();
    const a = await createAccount({ name: "Task", configDir: folder });
    expect(whyUnusable(a.id)).toBeNull();
    expect(switchBlocked(a.id)).toBeNull();
    const reasons = { logged_out: "not logged in", error: "its login check failed", checking: "its login is being checked", folder_missing: "its folder is missing" } as const;
    for (const [login, why] of Object.entries(reasons)) {
      a.status = { ...a.status, login: login as keyof typeof reasons };
      expect(whyUnusable(a.id)).toBe(why);
      expect(switchBlocked(a.id)).toBe(why);
    }
    a.status = { ...a.status, login: "ok" };
    const at = Date.parse("2026-11-23T12:00:00.000Z");
    a.usage.limitedUntil = new Date(at + 3_600_000).toISOString();
    expect(whyUnusable(a.id)).toBeNull();
    expect(switchBlocked(a.id, at)).toBe(`at its usage limit until ${whenText(a.usage.limitedUntil, at)}`);
    expect(switchBlocked(a.id, at + 3_600_000)).toBeNull();
    a.usage.limitedUntil = null;
    fs.rmSync(folder, { recursive: true });
    expect(whyUnusable(a.id)).toBe("its folder is missing");
    await vi.waitFor(() => expect(a.status.login).toBe("folder_missing"));
  });

  it("helperAccount: the most room; with 2+ accounts Main keeps its reserve; else main", async () => {
    const a = await createAccount({ name: "Helper", configDir: newFolder() });
    patchAccount(a.id, { useInAuto: true }); // a new account starts outside Auto
    const saved = adb.accounts;
    const at = Date.parse("2026-11-23T12:00:00.000Z");
    const used = (five: number, limitedUntil: string | null = null) =>
      ({ ...loadUsage({}), meters: [{ window: "five_hour" as const, utilization: five, resetsAt: null }], limitedUntil });
    const withMain = (five: number) => [{ ...saved[0], usage: used(five) }, a];
    try {
      a.usage = used(0.95);
      adb.accounts = withMain(0.86);
      expect(helperAccount(at)).toBe(a.id);
      adb.accounts = withMain(0.5);
      expect(helperAccount(at)).toBe(MAIN_ACCOUNT);
      a.usage = used(0, new Date(at + 3_600_000).toISOString());
      adb.accounts = withMain(0.86);
      expect(helperAccount(at)).toBe(MAIN_ACCOUNT);
    } finally {
      adb.accounts = saved;
      deleteAccount(a.id);
    }
  });

  it("taskAccountPatch: ext.accounts of POST / PATCH /api/tasks, as a setAcct patch", () => {
    const accounts = [{ id: MAIN_ACCOUNT }, { id: "acc_a" }];
    const on = (accountId: string | undefined) => (accountId ? { ext: { [ACCOUNTS_EXT]: { accountId } } } : {});
    const draft = { status: "draft" as const, projectId: null, machineId: null };
    const paired = { ...draft, projectId: "p_1", machineId: "m_1" };
    const started = { ...draft, status: "running" as const, ...on("acc_a") };
    const patch = (t: Parameters<typeof taskAccountPatch>[0], body: Record<string, unknown>, create = false) => taskAccountPatch(t, body, accounts, create);
    const PAIRED = "A task on a paired machine uses that computer's own Claude login.";
    const AUTO = { accountId: undefined, lock: false }; // both keys present: setAcct drops both fields

    expect(patch(draft, {})).toStrictEqual({});
    expect(patch(draft, { accountId: "acc_a" })).toStrictEqual({ accountId: "acc_a", lock: true });
    expect(patch(draft, { accountId: MAIN_ACCOUNT }, true)).toStrictEqual({ accountId: MAIN_ACCOUNT, lock: true });
    expect(patch(draft, { accountId: null })).toStrictEqual(AUTO);
    expect(patch(draft, { accountId: "" })).toStrictEqual(AUTO);
    expect(patch(draft, { accountId: "acc_x" })).toBe("Unknown account.");
    expect(patch(draft, { accountId: 5 })).toBe("Unknown account.");

    expect(patch(paired, { accountId: "acc_a" })).toBe(PAIRED);
    expect(patch(paired, { accountId: "acc_x" }, true)).toBe(PAIRED);
    expect(patch(paired, { lock: true })).toBe(PAIRED);
    expect(patch(paired, { accountId: null, lock: false })).toStrictEqual(AUTO);
    expect(patch({ ...paired, projectId: null }, { accountId: "acc_a" })).toStrictEqual({ accountId: "acc_a", lock: true });

    expect(patch(started, { accountId: "acc_a" })).toBe("Only a draft takes an account here: switch it from the account chip.");
    expect(patch(started, { accountId: null })).toBe("Only a draft takes an account here: switch it from the account chip.");
    expect(patch(started, { lock: true })).toStrictEqual({ lock: true });
    expect(patch(started, { lock: false })).toStrictEqual({ lock: false });

    expect(patch(draft, { lock: "yes" })).toBe("lock must be true or false.");
    expect(patch(draft, { lock: true })).toBe("Pick an account first.");
    expect(patch({ ...started, ext: undefined }, { lock: true })).toBe("Pick an account first.");
    expect(patch({ ...draft, ...on("acc_a") }, { accountId: null, lock: true })).toBe("Pick an account first.");
    expect(patch({ ...draft, ...on("acc_a") }, { lock: true })).toStrictEqual({ lock: true });
    expect(patch(draft, { accountId: "acc_a", lock: false }, true)).toStrictEqual({ accountId: "acc_a", lock: false });
  });
});

describe("while a task runs on an account", () => {
  afterAll(() => setLiveOn(() => false));

  it("Check again skips the MCP copy (keeping the last count) and remove is refused", async () => {
    const folder = newFolder();
    const a = await createAccount({ name: "Busy", configDir: folder });
    const last = a.mcpSync!;
    const mainConfig = path.join(mainDir, ".claude.json");
    fs.writeFileSync(mainConfig, JSON.stringify({ mcpServers: { ...MCP, more: { command: "x" } } }));
    setLiveOn((id) => id === a.id);
    try {
      await fullCheck(a.id);
      expect(a.mcpSync).toEqual({ count: 2, at: last.at, error: "A task runs on this account: copied next time." });
      expect(JSON.parse(fs.readFileSync(path.join(folder, ".claude.json"), "utf8"))).toEqual({ mcpServers: MCP });
      expect(await statusOf(() => deleteAccount(a.id))).toEqual({
        status: 400, message: "A task is running on this account. Switch it to another account or wait until it ends.",
      });
      expect(listAccounts()).toContain(a);

      setLiveOn(() => false);
      await fullCheck(a.id);
      expect(a.mcpSync).toMatchObject({ count: 3 });
      expect(a.mcpSync?.error).toBeUndefined();
      deleteAccount(a.id);
      expect(listAccounts()).not.toContain(a);
    } finally {
      fs.writeFileSync(mainConfig, JSON.stringify({ mcpServers: MCP, userID: "x" }));
    }
  });
});

describe("recheckShared", () => {
  it("repairs a broken link (not while a session runs on the account) and saves the issues only when they changed; no login read; a missing folder is left alone", async () => {
    const folder = newFolder();
    const a = await createAccount({ name: "Recheck", configDir: folder });
    fs.rmSync(path.join(folder, "settings.json"));
    expect((await refreshStatus(a.id)).status.issues).toEqual([{ entry: "settings.json", problem: "missing" }]);
    const checkedAt = a.status.checkedAt;
    vi.mocked(readLogin).mockClear();
    vi.mocked(broadcast).mockClear();

    await recheckShared(a.id);
    expect(isLinkTo(path.join(folder, "settings.json"), path.join(mainDir, "settings.json"))).toBe(true);
    expect(a.status.issues).toEqual([]);
    expect(a.status.checkedAt).toBe(checkedAt);
    expect(sent()).toEqual(["ext"]);

    vi.mocked(broadcast).mockClear();
    await recheckShared(a.id);
    await recheckShared(MAIN_ACCOUNT);
    await recheckShared("acc_nope");
    expect(sent()).toEqual([]);

    fs.rmSync(path.join(folder, "settings.json"));
    setLiveOn((id) => id === a.id);
    try {
      await recheckShared(a.id);
    } finally {
      setLiveOn(() => false);
    }
    expect(fs.existsSync(path.join(folder, "settings.json"))).toBe(false);
    expect(a.status.issues).toEqual([{ entry: "settings.json", problem: "missing" }]);

    fs.rmSync(folder, { recursive: true });
    await recheckShared(a.id);
    expect(fs.existsSync(folder)).toBe(false);
    expect(readLogin).not.toHaveBeenCalled();
  });
});
