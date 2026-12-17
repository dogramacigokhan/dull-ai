// Claude accounts of this PC (shared/extensions/accounts/types.ts ClaudeAccount): the list in adb.accounts, each account's env, its login and
// folder checks, add / rename / remove and the REST routes. Folder work is in accountSetup.ts. Main is the server's own
// login: claudeLogin.ts checks it (db.login) and Main's status here is a copy of it.
import fs from "node:fs";
import { Router } from "express";
import type { LoginStatus, Task } from "../../../../shared/types.ts";
import type { AccountSetupIssue, AccountStatus, ClaudeAccount } from "../../../../shared/extensions/accounts/types.ts";
import {
  ACCOUNT_NAME_MAX, bestAccount, FOLDER_CHARS_TEXT, MAIN_ACCOUNT, MAIN_ACCOUNT_NAME, plainFolder, reserveOn,
} from "../../../../shared/extensions/accounts/accounts.ts";
import { taskMachine } from "../../../../shared/folders.ts";
import { LOCAL_MACHINE } from "../../../../shared/runner.ts";
import { normPath } from "../../../../scripts/creds-guard.mjs";
import { accountEnv, checkShared, copyMcpServers, folderProblem, guardEntries, readFolderLogin, setupShared } from "./accountSetup.ts";
import { baseEnv, checkLogin, claudeConfigDir, globalConfigFile, normalizeFolder } from "../../claudeLogin.ts";
import { db, loadUsage, setGuard } from "../../store.ts";
import { adb, newAccountStatus, saveAccount, setAccountUsage } from "./store.ts";
import { acct, type AccountsPatch } from "./taskExt.ts";
import { badRequest, newId, notFound, now, oneLine, whenText } from "../../util.ts";
import { outUntil } from "../../planLimit.ts";

const CHECK_EVERY_MS = 10 * 60_000;

/** AccountsState.accounts: main first, then the extras by createdAt. */
export const listAccounts = (): ClaudeAccount[] => adb.accounts;

export function getAccount(id: string): ClaudeAccount {
  const a = adb.accounts.find((x) => x.id === id);
  if (!a) throw notFound("Account");
  return a;
}

/** The account's Claude config folder (main and unknown ids: the main folder). */
export const accountFolder = (id: string): string => adb.accounts.find((a) => a.id === id)?.configDir ?? claudeConfigDir();

/** The env Claude Code runs with on this account (unknown ids: main). Callers add their own variables after it. */
export function agentEnv(accountId: string, base = baseEnv()): Record<string, string | undefined> {
  const configDir = adb.accounts.find((a) => a.id === accountId)?.configDir ?? null;
  return accountEnv(base, configDir, process.env.DULL_E2E_ACCOUNT_ENV === "keep");
}

// ---------- checks: one at a time per account (the CLI and the setup both write the folder) ----------
const tails = new Map<string, Promise<unknown>>();
const pendingStatus = new Map<string, Promise<ClaudeAccount>>();

function queued<T>(id: string, job: () => Promise<T>): Promise<T> {
  const run = (tails.get(id) ?? Promise.resolve()).then(job);
  const tail = run.catch(() => {});
  tails.set(id, tail);
  void tail.then(() => { if (tails.get(id) === tail) tails.delete(id); });
  return run;
}

const alive = (a: ClaudeAccount) => adb.accounts.includes(a);

let liveOn = (_id: string) => false;
/** accountSession.ts tells which accounts a live session on this PC runs on (it imports this module, so not the other way). */
export const setLiveOn = (fn: (id: string) => boolean) => { liveOn = fn; };

const sameStatus = (a: AccountStatus, b: AccountStatus) =>
  a.login === b.login && a.email === b.email && a.orgName === b.orgName && a.plan === b.plan && a.loginExpiresAt === b.loginExpiresAt &&
  a.error === b.error && JSON.stringify(a.issues) === JSON.stringify(b.issues);

/** store.ts onLogin (index.ts wire): Main's status is the server's login, copied after each of its checks, saved when anything but checkedAt changed. */
export function copyMainLogin(login: LoginStatus) {
  const main = adb.accounts.find((a) => a.id === MAIN_ACCOUNT);
  if (!main) return;
  const status: AccountStatus = { ...login, issues: [] };
  const changed = !sameStatus(main.status, status);
  main.status = status;
  if (changed) saveAccount();
}
/** Main's name: the server's login is called so (claudeLogin.ts setLoginName, index.ts wire), and so are Main jobs' rows. */
export const mainName = () => adb.accounts.find((a) => a.id === MAIN_ACCOUNT)?.name ?? MAIN_ACCOUNT_NAME;

/** Reads an extra's login (and its shared entries, unless `issues` are given) and saves it when anything but checkedAt changed. */
async function readStatus(a: ClaudeAccount, issues?: AccountSetupIssue[]): Promise<ClaudeAccount> {
  if (!alive(a) || !a.configDir) return a;
  const login = await readFolderLogin(a.configDir, agentEnv(a.id));
  if (!issues) issues = login.login !== "folder_missing" ? await checkShared(a.configDir, claudeConfigDir(), a.copied ?? []) : [];
  const status: AccountStatus = { ...login, issues, checkedAt: now() };
  const changed = !sameStatus(a.status, status);
  a.status = status;
  if (!alive(a)) return a;
  if (status.login === "ok" && status.plan && status.plan !== a.usage.plan) setAccountUsage(a.id, { plan: status.plan }); // saves it
  else if (changed) saveAccount();
  return a;
}

/** The login again (no file changes from Dull). A call while one for the account is under way gets that one's result. Main: checkLogin. */
export async function refreshStatus(id: string): Promise<ClaudeAccount> {
  const a = getAccount(id);
  if (id === MAIN_ACCOUNT) return checkLogin().then(() => a);
  const pending = pendingStatus.get(id);
  if (pending) return pending;
  const run = queued(id, () => readStatus(a)).finally(() => pendingStatus.delete(id));
  pendingStatus.set(id, run);
  return run;
}

/** "Check again": extras repair the shared entries and copy main's MCP servers first; then the login. */
export async function fullCheck(id: string): Promise<ClaudeAccount> {
  const a = getAccount(id);
  if (!a.configDir) return refreshStatus(id);
  const folder = a.configDir;
  return queued(id, async () => {
    if (!alive(a)) return a;
    let issues: AccountSetupIssue[];
    try {
      const setup = await setupShared(folder, claudeConfigDir(), { copied: a.copied ?? [] });
      issues = setup.issues;
      a.copied = setup.copied;
    } catch (e) {
      a.status = { ...newAccountStatus(), login: "error", error: (e as Error).message, checkedAt: now() };
      if (alive(a)) saveAccount();
      return a;
    }
    if (!alive(a)) return a;
    if (liveOn(a.id)) a.mcpSync = { count: a.mcpSync?.count ?? 0, at: a.mcpSync?.at ?? now(), error: "A task runs on this account: copied next time." };
    else {
      const mcp = await copyMcpServers(globalConfigFile(), folder);
      a.mcpSync = "count" in mcp ? { count: mcp.count, at: now() } : { count: a.mcpSync?.count ?? 0, at: now(), error: mcp.error };
    }
    if (alive(a)) saveAccount();
    return readStatus(a, issues);
  });
}

const isFolder = (p: string) => {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
};

/**
 * Whether the account's login may run now (plan meters, wake-up): main always; an extra while its login is "ok" and its
 * folder is there. A missing folder starts a status read (it shows folder_missing): the CLI would make the folder again.
 */
export function usableNow(a: ClaudeAccount): boolean {
  if (a.id === MAIN_ACCOUNT) return true;
  if (!alive(a) || a.status.login !== "ok" || !a.configDir) return false;
  if (isFolder(a.configDir)) return true;
  refreshStatus(a.id).catch(() => {});
  return false;
}

/**
 * At a session's open on an extra, and before a switch opens one there: its shared entries checked again, repaired only when
 * broken and no live session runs on the account (a CLI may be reading them). No login check, no MCP copy.
 */
export function recheckShared(id: string): Promise<void> {
  const a = adb.accounts.find((x) => x.id === id);
  const folder = a?.configDir;
  if (!a || !folder) return Promise.resolve();
  return queued(id, async () => {
    if (!alive(a) || !isFolder(folder)) return;
    let copied = a.copied ?? [];
    let issues = await checkShared(folder, claudeConfigDir(), copied);
    if (issues.length && !liveOn(id)) ({ issues, copied } = await setupShared(folder, claudeConfigDir(), { copied }));
    if (!alive(a)) return;
    const changed = JSON.stringify(issues) !== JSON.stringify(a.status.issues) || JSON.stringify(copied) !== JSON.stringify(a.copied ?? []);
    if (!changed) return;
    a.status = { ...a.status, issues };
    a.copied = copied;
    saveAccount();
  }).catch(() => console.error(`Could not check the shared entries of account ${id}.`));
}

/** Why the account can't run a session now, as a short reason; null = it can (main always can). */
export function whyUnusable(id: string): string | null {
  const a = adb.accounts.find((x) => x.id === id);
  if (!a) return "removed";
  if (usableNow(a)) return null;
  if (a.status.login === "logged_out") return "not logged in";
  if (a.status.login === "error") return "its login check failed";
  if (a.status.login === "checking") return "its login is being checked";
  return "its folder is missing";
}

/** Why no task may switch to the account now: whyUnusable, or it is at its plan limit (Usage.limitedUntil ahead). */
export function switchBlocked(id: string, nowMs = Date.now()): string | null {
  const why = whyUnusable(id);
  if (why) return why;
  const until = outUntil(adb.accounts.find((a) => a.id === id)!.usage, nowMs);
  return until ? `at its usage limit until ${whenText(until, nowMs)}` : null;
}

/** The account for helper calls (titles, suggestions, probes): the usable Auto account with the most room (by effectiveRoom:
 *  Main keeps its reserve while reserveOn), else main. */
export const helperAccount = (nowMs = Date.now()): string =>
  bestAccount(adb.accounts, whyUnusable, MAIN_ACCOUNT, undefined, nowMs, reserveOn(adb.accounts, whyUnusable, nowMs)) ?? MAIN_ACCOUNT;

/**
 * POST / PATCH /api/tasks ext.accounts (taskFields), checked (the task's computer already resolved): the 400 text, or the
 * patch for setAcct (a key with undefined / false drops that field: accountId null or "" = Auto, unpinned).
 */
export function taskAccountPatch(
  t: Pick<Task, "status" | "projectId" | "machineId" | "ext">, body: { accountId?: unknown; lock?: unknown },
  accounts: Pick<ClaudeAccount, "id">[], create: boolean,
): string | AccountsPatch {
  const { accountId, lock } = body;
  if (taskMachine(t) !== LOCAL_MACHINE && ((accountId != null && accountId !== "") || lock === true))
    return "A task on a paired machine uses that computer's own Claude login.";
  const out: AccountsPatch = {};
  if (accountId !== undefined) {
    if (!create && t.status !== "draft") return "Only a draft takes an account here: switch it from the account chip.";
    if (accountId === null || accountId === "") Object.assign(out, { accountId: undefined, lock: false });
    else if (typeof accountId === "string" && accounts.some((a) => a.id === accountId)) Object.assign(out, { accountId, lock: true });
    else return "Unknown account.";
  }
  if (lock !== undefined) {
    if (typeof lock !== "boolean") return "lock must be true or false.";
    if (lock && !("accountId" in out ? out.accountId : acct(t).accountId)) return "Pick an account first.";
    out.lock = lock;
  }
  return out;
}

// ---------- add / rename / remove ----------
/** A valid, unique (case-insensitive, main included) name, else 400. */
function accountName(raw: unknown, selfId: string | null): string {
  const name = typeof raw === "string" ? oneLine(raw) : "";
  if (!name || name.length > ACCOUNT_NAME_MAX) throw badRequest(`Use a name of 1 to ${ACCOUNT_NAME_MAX} characters.`);
  if (adb.accounts.some((a) => a.id !== selfId && a.name.toLowerCase() === name.toLowerCase())) throw badRequest("Another account has that name.");
  return name;
}

const extraFolders = () => adb.accounts.flatMap((a) => (a.configDir ? [a.configDir] : []));

/** A new extra starts outside Auto: tasks run on it only when pinned there, until the owner turns on useInAuto. */
export async function createAccount(body: any): Promise<ClaudeAccount> {
  accountName(body?.name, null);
  const folder = normalizeFolder(typeof body?.configDir === "string" ? body.configDir : "");
  if (folder && !plainFolder(folder)) throw badRequest(FOLDER_CHARS_TEXT);
  const problem = await folderProblem(folder, claudeConfigDir(), extraFolders());
  if (problem || !folder) throw badRequest(problem ?? "Use an absolute folder path.");
  const name = accountName(body.name, null); // again: another add may have finished meanwhile
  if (extraFolders().some((f) => f.toLowerCase() === folder.toLowerCase())) throw badRequest("Another account already uses this folder.");
  const a: ClaudeAccount = {
    id: newId("acc"), name, configDir: folder, useInAuto: false, createdAt: now(), status: newAccountStatus(), usage: loadUsage({}),
    copied: [], mcpSync: null,
  };
  adb.accounts.push(a);
  saveAccount();
  const have = new Set(db.guard.protectedPaths.map((p) => normPath(p)));
  const add = guardEntries(folder).filter((e) => !have.has(normPath(e)));
  if (add.length) setGuard({ protectedPaths: [...db.guard.protectedPaths, ...add] });
  return fullCheck(a.id);
}

export function patchAccount(id: string, body: any): ClaudeAccount {
  const a = getAccount(id);
  const name = body?.name !== undefined ? accountName(body.name, a.id) : a.name;
  if (body?.useInAuto !== undefined && typeof body.useInAuto !== "boolean") throw badRequest("useInAuto must be true or false.");
  a.name = name;
  if (body?.useInAuto !== undefined) a.useInAuto = body.useInAuto;
  saveAccount();
  return a;
}

/**
 * Forgets the account; its folder and the guard entries for its login files stay (the login is still in the folder).
 * Tasks waiting for it are picked again.
 */
export function deleteAccount(id: string) {
  if (id === MAIN_ACCOUNT) throw badRequest("The main account cannot be removed.");
  const a = getAccount(id);
  if (liveOn(id)) throw badRequest("A task is running on this account. Switch it to another account or wait until it ends.");
  adb.accounts.splice(adb.accounts.indexOf(a), 1);
  saveAccount();
}

// ---------- REST (shared/extensions/accounts/types.ts) ----------
export const accountRoutes = Router();
accountRoutes.post("/accounts", async (req, res) => { res.json(await createAccount(req.body ?? {})); });
accountRoutes.patch("/accounts/:id", (req, res) => { res.json(patchAccount(req.params.id, req.body ?? {})); });
accountRoutes.post("/accounts/:id/status", async (req, res) => { res.json(await refreshStatus(req.params.id)); });
accountRoutes.post("/accounts/:id/check", async (req, res) => { res.json(await fullCheck(req.params.id)); });
accountRoutes.delete("/accounts/:id", (req, res) => { deleteAccount(req.params.id); res.status(204).end(); });

/** Boot: every extra account's login now (not awaited), then every 10 minutes (Main: claudeLogin.ts initLogin). */
export function initAccounts() {
  const checkAll = () => {
    for (const a of adb.accounts) if (a.id !== MAIN_ACCOUNT) refreshStatus(a.id).catch(() => console.error(`Could not check the login of account ${a.id}.`));
  };
  checkAll();
  setInterval(checkAll, CHECK_EVERY_MS).unref();
}
