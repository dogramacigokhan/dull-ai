// Claude accounts (shared/extensions/accounts/types.ts ClaudeAccount): the account list and a task's account fields, how a
// login reads, the add-account panel's folder prefill, the terminal commands that log a config folder in, the account
// Auto would pick (the shared rules in shared/extensions/accounts/accounts.ts), a draft's Account pick, the Needs-you
// items. Pure (no React). The plan-limit helpers are the core's (@/lib/planLimit).
import {
  bestAccount,
  ACCOUNTS_EXT,
  MAIN_ACCOUNT,
  MAIN_RESERVE,
  mainHeld,
  plainFolder,
  reserveOn,
} from "@shared/extensions/accounts/accounts";
import type {
  AccountLogin,
  ClaudeAccount,
  AccountsState,
  AccountsTask,
} from "@shared/extensions/accounts/types";
import { taskMachine } from "@shared/folders";
import { LOCAL_MACHINE } from "@shared/runner";
import type { AppState, Task, Usage } from "@shared/types";
import type { Tone } from "@/components/status";
import { capitalize, percent } from "@/lib/format";
import { atLimit, heldHere } from "@/lib/planLimit";

export { limitText, resetTime } from "@/lib/planLimit";

/** AppState.ext.accounts's accounts (main first, then the extras); [] while loading or from a server without them. */
export const accountsOf = (state: Pick<AppState, "ext">): ClaudeAccount[] =>
  (state.ext?.[ACCOUNTS_EXT] as AccountsState | undefined)?.accounts ?? [];

/** The task's account fields (Task.ext.accounts); {} when it has none. */
export const acct = (task: Pick<Task, "ext">): AccountsTask =>
  (task.ext?.[ACCOUNTS_EXT] as AccountsTask | undefined) ?? {};

export const isMainAccount = (a: Pick<ClaudeAccount, "id">) => a.id === MAIN_ACCOUNT;

/** Main's reserve (keepsReserve) on the dashboard meters: "Auto keeps 15% free for pages and connectors". */
export const RESERVE_TEXT = `${percent(MAIN_RESERVE)} free for pages and connectors`;

/** Settings: Main's row while Auto keeps its reserve, and each extra account's row. */
export const MAIN_ROLE_TEXT = `Pages and connectors · keeps ${percent(MAIN_RESERVE)} free`;
export const EXTRA_ROLE_TEXT = "Main does pages and connectors for tasks here";

/**
 * Whether account things show: only with 2+ accounts, and (given a task) for a task on this PC; a task on a paired
 * machine uses that computer's own login.
 */
export const showsAccounts = (
  accounts: readonly ClaudeAccount[],
  task?: Pick<Task, "projectId" | "machineId">,
): boolean => accounts.length >= 2 && (!task || taskMachine(task) === LOCAL_MACHINE);

/** A task's account chip: the account's name; "Auto" before its first session (no accountId); "Removed" for a gone account. */
export function taskAccountName(
  accounts: readonly ClaudeAccount[],
  accountId: string | null | undefined,
): string {
  if (!accountId) return "Auto";
  return accounts.find((a) => a.id === accountId)?.name ?? "Removed";
}

/** The account a pending switch goes to, by name ("Removed" when gone). */
export const switchTargetName = (accounts: readonly ClaudeAccount[], task: AccountsTask): string | null =>
  task.switch ? taskAccountName(accounts, task.switch.to) : null;

/**
 * "5 h 42% · week 61%": the account's 5-hour and weekly use, from the plan meters, or before the first fetch from the
 * latest rate-limit windows; "" when neither is known.
 */
export function roomLine(usage: Pick<Usage, "meters" | "windows">): string {
  const used = (w: "five_hour" | "seven_day") =>
    usage.meters?.find((m) => m.window === w)?.utilization ?? usage.windows?.[w]?.utilization ?? null;
  return [
    ["5 h", used("five_hour")],
    ["week", used("seven_day")],
  ]
    .filter((x): x is [string, number] => x[1] !== null)
    .map(([label, u]) => `${label} ${percent(u)}`)
    .join(" · ");
}

/** The login's label and dot: amber / red only for problems. */
export const LOGIN = {
  ok: { label: "Logged in", tone: "green", live: false },
  logged_out: { label: "Logged out", tone: "amber", live: false },
  folder_missing: { label: "Folder missing", tone: "amber", live: false },
  checking: { label: "Checking…", tone: "neutral", live: true },
  error: { label: "Check failed", tone: "red", live: false },
} as const satisfies Record<AccountLogin, { label: string; tone: Tone; live: boolean }>;

/** The Account option's Auto (no account has this id: POST /api/tasks/:id/account takes it the same way). */
export const AUTO_ACCOUNT = "auto";

/** The account a draft is pinned to; null = Auto (no account, not pinned, or the account is gone). */
export const pinnedAccount = (
  task: AccountsTask,
  accounts: readonly Pick<ClaudeAccount, "id">[],
): string | null =>
  task.lock && task.accountId && accounts.some((a) => a.id === task.accountId) ? task.accountId : null;

/** The login's label and tone when it is a problem (amber or red), else null: such an account can't be picked. */
export function loginProblem(account: Pick<ClaudeAccount, "status">) {
  const login = LOGIN[account.status.login];
  return login.tone === "amber" || login.tone === "red" ? login : null;
}

/** "me@x.com · Team plan", "Team plan", "me@x.com"; "" when neither is known. */
export const whoLine = (s: Pick<ClaudeAccount["status"], "email" | "plan">) =>
  [s.email, s.plan && `${capitalize(s.plan)} plan`].filter(Boolean).join(" · ");

/** The folder prefill for a new account's name: "Work 2" → "~/.claude-work-2"; "~/.claude-2" when the name has no letters. */
export function folderFor(name: string): string {
  const slug = name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return `~/.claude-${slug || "2"}`;
}

const WINDOWS_PATH = /^[A-Za-z]:|\\/;

/** Whether the Dull server runs on Windows: an extra account's folder, else the data folder, has a drive letter or a backslash. */
export function serverOnWindows(
  accounts: readonly Pick<ClaudeAccount, "configDir">[],
  dataDir: string,
): boolean {
  return WINDOWS_PATH.test(accounts.find((a) => a.configDir)?.configDir ?? dataDir);
}

/** macOS / Linux shells, or Windows PowerShell. */
export type LoginShell = "posix" | "powershell";

/** Instead of the login commands for a folder that isn't plainFolder (an account added before the server refused one). */
export const ODD_FOLDER_TEXT =
  "This folder has characters Dull won't put in a command: remove the account and add it again with a simpler folder.";

/**
 * What the owner types to log a folder in: start Claude on that folder, then /login and /exit inside it; null when the
 * folder isn't plainFolder (Dull puts no other character in a command: ODD_FOLDER_TEXT). The folder is quoted so it
 * reaches the CLI exactly as stored (the login is keyed by that string): double quotes, or in a POSIX shell single quotes
 * when it holds a backslash.
 */
export function loginCommands(
  configDir: string,
  shell: LoginShell,
): [start: string, ...inside: string[]] | null {
  if (!plainFolder(configDir)) return null;
  const start =
    shell === "powershell"
      ? `$env:CLAUDE_CONFIG_DIR="${configDir}"; claude`
      : `CLAUDE_CONFIG_DIR=${configDir.includes("\\") ? `'${configDir}'` : `"${configDir}"`} claude`;
  return [start, "/login", "/exit"];
}

type AutoFields = Pick<ClaudeAccount, "id" | "configDir" | "useInAuto" | "status" | "usage">;

/** The server's usableNow as the web sees it: Main always; an extra while logged in with its folder set. */
const unusableOf =
  (accounts: readonly AutoFields[]) =>
  (id: string): string | null => {
    const a = accounts.find((x) => x.id === id);
    return a && (isMainAccount(a) || (a.status.login === "ok" && !!a.configDir)) ? null : "unusable";
  };

/**
 * Whether Auto keeps Main's reserve (shared reserveOn): another account is in Auto and either logged in with its folder
 * set, or out at its plan limit (it waits for its reset).
 */
export const keepsReserve = (accounts: readonly AutoFields[], now: Date): boolean =>
  reserveOn(accounts, unusableOf(accounts), now.getTime());

/**
 * The account Auto would open a new task on (server pickAccount for an unpinned task that never ran): the usable Auto
 * account with the most room (Main's reserve kept, a held Main skipped; tie: Main), else Main while it is neither out nor
 * held; null = the task would wait. No model: its family's weekly window is left out.
 */
export function autoAccount<A extends AutoFields>(accounts: readonly A[], now: Date): A | null {
  const nowMs = now.getTime();
  const unusable = unusableOf(accounts);
  const reserve = reserveOn(accounts, unusable, nowMs);
  const held = mainHeld(accounts, unusable, undefined, nowMs);
  const open = (a: A) => atLimit(a, now) === null && !(held && isMainAccount(a));
  const auto = accounts.filter((a) => a.useInAuto && unusable(a.id) === null && open(a));
  if (auto.length) {
    const best = bestAccount(auto, unusable, null, undefined, nowMs, reserve);
    return auto.find((a) => a.id === best) ?? auto.find(isMainAccount) ?? auto[0] ?? null;
  }
  const main = accounts.find(isMainAccount);
  return main && open(main) ? main : null;
}

/** The account a new task on this PC would run on: the pinned one, else autoAccount, else Main. */
export const newTaskAccount = <A extends AutoFields>(
  accounts: readonly A[],
  pinned: string | null,
  now: Date,
): A | null =>
  accounts.find((a) => a.id === pinned) ?? autoAccount(accounts, now) ?? accounts.find(isMainAccount) ?? null;

const checkedMs = (a: ClaudeAccount) => (a.status.checkedAt ? Date.parse(a.status.checkedAt) : -Infinity);

/** The freshest copy of one account (the SSE-fed state, a status answer, the create answer): latest check wins, ties keep the first. */
export function freshest(...copies: (ClaudeAccount | null | undefined)[]): ClaudeAccount | null {
  let best: ClaudeAccount | null = null;
  for (const a of copies) if (a && (!best || checkedMs(a) > checkedMs(best))) best = a;
  return best;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const WARN_MS = 3 * 24 * 60 * 60 * 1000;

/** "Sign-in ends 21 Dec" (warn within 3 days), "Sign-in ended 21 Dec" (warn); null when the login has no known end. */
export function signInEnd(loginExpiresAt: string | null, now: Date): { text: string; warn: boolean } | null {
  const end = loginExpiresAt ? new Date(loginExpiresAt) : null;
  if (!end || Number.isNaN(end.getTime())) return null;
  const year = end.getFullYear() === now.getFullYear() ? "" : ` ${end.getFullYear()}`;
  const day = `${end.getDate()} ${MONTHS[end.getMonth()]}${year}`;
  const leftMs = end.getTime() - now.getTime();
  return leftMs <= 0
    ? { text: `Sign-in ended ${day}`, warn: true }
    : { text: `Sign-in ends ${day}`, warn: leftMs <= WARN_MS };
}

/** A Needs-you item about the Claude accounts (accountNeeds). */
export type AccountNeed =
  | { key: string; kind: "accounts_out"; until: Date | null; waiting: number }
  | {
      key: string;
      kind: "account_login";
      account: ClaudeAccount;
      problem: "logged_out" | "folder_missing" | "error";
    }
  | { key: string; kind: "account_signin"; account: ClaudeAccount; ends: string };

/**
 * The accounts' Needs-you items, main included: every logged-in account an unpinned task may use (in Auto, or Main) at
 * its limit while a task waits (until = the earliest reset; also with one account; the server's allOutPush), then, with 2+ accounts only, each logged-out / folder-missing / failed login
 * and each login whose sign-in ends within 3 days.
 */
export function accountNeeds(
  accounts: readonly ClaudeAccount[],
  tasks: readonly Pick<Task, "status" | "limitWait">[],
  now: Date,
): AccountNeed[] {
  const needs: AccountNeed[] = [];
  const loggedIn = accounts.filter((a) => a.status.login === "ok");
  const outs = loggedIn.filter((a) => a.useInAuto || isMainAccount(a)).map((a) => atLimit(a, now));
  const waiting = heldHere(tasks);
  if (waiting > 0 && outs.length > 0 && outs.every((o) => o !== null)) {
    const until = outs.reduce<Date | null>((min, o) => (o && (!min || o.until < min) ? o.until : min), null);
    needs.push({ key: "acc-out", kind: "accounts_out", until, waiting });
  }
  if (accounts.length < 2) return needs;
  for (const a of accounts) {
    const problem = a.status.login;
    if (problem === "logged_out" || problem === "folder_missing" || problem === "error")
      needs.push({ key: `acc-login:${a.id}`, kind: "account_login", account: a, problem });
  }
  for (const a of loggedIn) {
    const ends = signInEnd(a.status.loginExpiresAt, now);
    if (ends?.warn)
      needs.push({ key: `acc-signin:${a.id}`, kind: "account_signin", account: a, ends: ends.text });
  }
  return needs;
}
