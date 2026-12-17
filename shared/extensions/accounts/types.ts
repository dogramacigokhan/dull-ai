// The Claude accounts' contract (the accounts extension; the core's is shared/types.ts). The task's fields sit in
// Task.ext.accounts (AccountsTask), the account list in AppState.ext.accounts (AccountsState, SSE "ext" after every change), a
// Main job's rows are TaskEvent { kind: "ext", ext: "accounts", type: "main_job", key: job.id, data: MainJob }.
//
// REST (server/src/extensions/accounts/index.ts routes, behind the session cookie, under /api/x/accounts):
// POST /accounts              CreateAccountBody             -> ClaudeAccount  (prepares the folder: links to the main folder's
//   shared entries, a replaced entry kept as <entry>.dull-backup-<yyyymmdd-hhmm>; copies main's MCP servers; then reads the
//   login; 400: name empty / too long / taken, folder not absolute, the root, equal to / inside / containing the main
//   folder, used by another account, or a non-empty folder without .claude.json)
// PATCH /accounts/:id          AccountPatch                  -> ClaudeAccount  (main too)
// POST /accounts/:id/status                                 -> ClaudeAccount  (reads the login again, changes no file; the
//   add-account panel polls it every 5 s; a missing folder = "folder_missing", never created)
// POST /accounts/:id/check                                  -> ClaudeAccount  (Check again: the login; extras also repair the
//   shared links and copy main's MCP servers again, the copy skipped while a session uses the account)
// DELETE /accounts/:id                                        -> 204 (never touches the folder; its guard entries go) | 400 "main"
// POST   /tasks/:id/account     { to: <account id> | "auto", when?: AccountSwitchWhen } -> Task  (the owner's pick; when default
//   "next"; a named account pins the task (lock) and switches it (no open session: at once), the current account
//   only pins it and cancels a pending switch; "auto" unpins it and cancels a pending switch. 400: unknown account,
//   one that can't be used now (not logged in, folder missing), a task on a paired machine)
// DELETE /tasks/:id/account-switch                            -> Task  (cancel the pending switch; 400 none)
// POST   /tasks/:id/main-jobs/:jobId/stop                     -> 204  (stops a running MainJob; 404 when it isn't running)
//
// POST / PATCH /api/tasks take ext: { accounts: { accountId? } } (taskFields): an id pins the task to it (lock), null = Auto
// (unpinned; ext.accounts null is the same); PATCH ext.accounts.lock alone pins / unpins (true needs an account: 400 "Pick an account first."). Drafts
// only for accountId (a started task uses POST /tasks/:id/account); 400 unknown, or on a paired machine.
import type { LoginState, LoginStatus, Usage } from "../../types.ts";

/** Task.ext.accounts: the account the task's coordinator uses (this PC only; sub-agents run in its process). */
export interface AccountsTask {
  /** ClaudeAccount.id. Server-written when a session opens and when a switch happens; absent = picked at the first open. */
  accountId?: string;
  /** Pinned to accountId by the owner (a named account in New task or the account picker): Auto never moves it and the coordinator's switch_account is refused. */
  lock?: true;
  /** A requested change of accountId, until it happens or is cancelled (one at a time: a newer request replaces it). */
  switch?: TaskAccountSwitch;
}

/** AppState.ext.accounts. */
export interface AccountsState {
  /** Main first, then the extras by createdAt. */
  accounts: ClaudeAccount[];
}

/** next = at the next good moment (the coordinator gets to finish what it is in); now = its turn is interrupted. */
export type AccountSwitchWhen = "next" | "now";

/**
 * Task.accountSwitch: the coordinator's session moves to another Claude account and resumes there with its context (the
 * accounts share the transcripts). Server-written; survives a server restart (then applied before the next open).
 */
export interface TaskAccountSwitch {
  /** ClaudeAccount.id it moves to. */
  to: string;
  when: AccountSwitchWhen;
  /** owner = the app (account picker); dull = the Dull agent on the owner's word; auto = Dull's own rules (M3). */
  by: "owner" | "coordinator" | "auto" | "dull";
  /** One line, shown in the task log and the switch note. */
  reason: string;
  requestedAt: string;
  /** pending = waiting for a good moment; asked = the coordinator asked for it itself (switch_account). Dull never asks. */
  phase: "pending" | "asked";
}


export type MainJobKind = "page" | "connector";
export type MainJobStatus = "running" | "done" | "failed" | "stopped";

/**
 * Pages (Artifact) and claude.ai connectors run only on the Main account (owner, 2026-11-23). A coordinator on another
 * account asks for them with mcp__dull__main_job: Dull runs a separate session on Main in the task's folder with only that
 * kind's tools (page: Artifact, ArtifactComments, Read; connector: Read + claude.ai connectors; Read only of `files`), no
 * turn or time cap. It shows in the coordinator's thread. Stop: POST /api/tasks/:id/main-jobs/:jobId/stop, the task's Stop,
 * or the coordinator's session ending.
 */
export interface MainJob {
  /** "mj_<random>". */
  id: string;
  kind: MainJobKind;
  /** One line from the instruction (what it does), at most ~80 characters. */
  title: string;
  status: MainJobStatus;
  /** The model alias it runs on ("haiku" | "sonnet" | "opus"). */
  model: string;
  startedAt: string;
  finishedAt?: string;
  /** Done: what it did, in a few words ("published a page", "read 3 Jira tickets"); failed / stopped: why, one line. */
  outcome?: string;
  /** Connector jobs that finished: the file in the task's notes folder with the full result (absolute). */
  resultPath?: string;
  costUsd?: number;
}


/**
 * A Claude login is per config folder (env CLAUDE_CONFIG_DIR). "main" = the server's own login (its env as is); extras
 * get CLAUDE_CONFIG_DIR = configDir and none of the env auth tokens. Paired machines use their own login.
 */
export type AccountLogin = LoginState | "folder_missing";

/** A problem with one shared entry of an extra account's folder (a link to the main folder's entry). */
export interface AccountSetupIssue {
  /** The entry's name, e.g. "settings.json", "projects". */
  entry: string;
  /** stale_copy = a copied file (no link rights on Windows) older than main's; failed = could not link or copy it. */
  problem: "missing" | "not_linked" | "wrong_target" | "stale_copy" | "failed";
  detail?: string;
}

/** Server-written: from `claude auth status --json` run with the account's env, and the shared-entry check. */
export interface AccountStatus extends Omit<LoginStatus, "login"> {
  login: AccountLogin;
  /** Extras only (main: []). */
  issues: AccountSetupIssue[];
}

/** The last copy of the main login's user-scope MCP servers into an extra folder's .claude.json (only a count). */
export interface AccountMcpSync {
  count: number;
  at: string;
  error?: string;
}

/** data/accounts.json + server-written status and usage. */
export interface ClaudeAccount {
  /** "main" (MAIN_ACCOUNT) or "acc_<random>". */
  id: string;
  /** Owner-editable, at most ACCOUNT_NAME_MAX characters, unique (case-insensitive). Main: "Main" by default. */
  name: string;
  /** Extras: the config folder, absolute, `~` expanded, no trailing slash, NFC (the login is keyed by this exact string). Main: null. */
  configDir: string | null;
  /** Whether Auto may use it (stored now, used later). */
  useInAuto: boolean;
  createdAt: string;
  status: AccountStatus;
  /** This account's plan usage. Main's equals AppState.usage (a change sends both `usage` and `account`). */
  usage: Usage;
  /** Shared files kept as copies (no link rights on Windows); re-copied when main's file is newer. */
  copied?: string[];
  /** Extras: the last MCP servers copy; null = none yet. */
  mcpSync?: AccountMcpSync | null;
}

/** POST /api/accounts */
export interface CreateAccountBody {
  name: string;
  /** May start with "~/" (expanded by the server). */
  configDir: string;
}

/** PATCH /api/accounts/:id */
export type AccountPatch = Partial<Pick<ClaudeAccount, "name" | "useInAuto">>;

