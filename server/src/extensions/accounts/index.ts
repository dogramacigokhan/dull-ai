// The Claude accounts as an extension (extensions.ts ServerExtension): the core reaches the multi-account feature
// only through these hooks. The loader imports this folder at boot (DULL_EXTENSIONS); without it the server runs on its own
// login. Unit tests that need it register it themselves (registerExtension, and wire() for the hooks below). The hooks live
// in accountSession.ts (the session's account and the switch) and the account modules; this file assembles them, moves
// older tasks' fields (init), wires the core's other registries (wire), takes the task's fields from POST / PATCH
// /api/tasks (taskFields) and mounts the routes (/api/x/accounts).
import { Router } from "express";
import type { Task, TaskLimitWait } from "../../../../shared/types.ts";
import type { AccountsState, TaskAccountSwitch } from "../../../../shared/extensions/accounts/types.ts";
import { ACCOUNTS_EXT, OLD_ACCOUNTS_EXT } from "../../../../shared/extensions/accounts/accounts.ts";
import { taskMachine } from "../../../../shared/folders.ts";
import { LOCAL_MACHINE } from "../../../../shared/runner.ts";
import { addCoordinatorTools, addSessionEndHook } from "../../agent.ts";
import { setLoginName } from "../../claudeLogin.ts";
import { publishExt, setTaskExt, type ServerExtension } from "../../extensions.ts";
import { supervised } from "../../restart.ts";
import { addEvent, db, onLimitsChanged, onLogin, persist } from "../../store.ts";
import { setReadUnwatched } from "../../usage.ts";
import { initAccountLimitCheck } from "./accountLimitCheck.ts";
import { accountUsageOnConnect, extraMeters, initAccountLogins, readUnwatched } from "./accountLogins.ts";
import { accountRoutes, agentEnv, copyMainLogin, helperAccount, initAccounts, listAccounts, mainName, taskAccountPatch } from "./accounts.ts";
import {
  blocksHandoff, cancelTaskAccountSwitch, coordinatorAccountTools, gate, holdsMessages, limitHit, limitPush, lockCancelsSwitch, promptLines,
  quietTurn, rateLimit, recheck, requestTaskAccount, resumeNow, sessionPlan, setPageRouter, settled, stopped, stoppedAgents, toolGate, turnEnd,
} from "./accountSession.ts";
import { lockRow } from "./accountSwitch.ts";
import { dullAccountTools } from "./dullTools.ts";
import { mainJobRoutes, mainJobTools, routePage, stopSessionJobs, stopStaleJobs } from "./mainJob.ts";
import { adb, recordRateLimit, restoreLogin } from "./store.ts";
import { acct, setAcct } from "./taskExt.ts";

// ---------- boot: older tasks ----------
/** What a task saved before this extension (d-0159) kept at its top level, and an older wait's account. */
type OldTask = Task & {
  accountId?: string;
  accountLock?: boolean;
  accountSwitch?: TaskAccountSwitch;
  accountWait?: Omit<TaskLimitWait, "name"> & { name?: string | null; accountId?: string | null };
};

/**
 * One saved task's older fields into today's (true = it changed): its fields under the extension's old id (ext.harbor,
 * before d-0197) into ext.accounts, which wins when it is there already; accountId / accountLock / accountSwitch into
 * ext.accounts, accountWait into limitWait (the queue names it again), a wait's accountId into its loginKey.
 */
export function migrateTask(t: Task): boolean {
  const o = t as OldTask;
  let changed = false;
  const ext = t.ext as unknown;
  if (ext && typeof ext === "object" && OLD_ACCOUNTS_EXT in ext) {
    const old = t.ext![OLD_ACCOUNTS_EXT];
    setTaskExt(t, OLD_ACCOUNTS_EXT, undefined);
    if (t.ext?.[ACCOUNTS_EXT] === undefined && old && typeof old === "object" && !Array.isArray(old)) setTaskExt(t, ACCOUNTS_EXT, old);
    changed = true;
  }
  if (o.accountId !== undefined || o.accountLock !== undefined || o.accountSwitch !== undefined) {
    setAcct(t, { accountId: o.accountId || undefined, lock: o.accountLock || undefined, switch: o.accountSwitch });
    delete o.accountId;
    delete o.accountLock;
    delete o.accountSwitch;
    changed = true;
  }
  // an odd saved shape (not an object) must not throw: an init that throws leaves the extension out on the live server
  if (o.accountWait !== undefined) {
    if (o.accountWait && typeof o.accountWait === "object" && !t.limitWait) t.limitWait = { ...o.accountWait, name: o.accountWait.name ?? null };
    delete o.accountWait;
    changed = true;
  }
  const w = t.limitWait as (TaskLimitWait & { accountId?: string | null }) | undefined;
  if (w && typeof w === "object" && "accountId" in w) {
    if (w.accountId) w.loginKey ??= w.accountId;
    delete w.accountId;
    changed = true;
  }
  return changed;
}

// ---------- tasks ----------
const accountName = (id: string | undefined) => adb.accounts.find((a) => a.id === id)?.name ?? String(id);

/**
 * POST / PATCH /api/tasks: ext.accounts { accountId?, lock? } (shared/extensions/accounts/types.ts); null = { accountId: null }
 * (Auto: a draft drops its account and pin, as EXTENSIONS.md's null). A draft on a paired machine drops its fields (that
 * computer's own login).
 * Checked and set inside the request, before the core's later checks; when a started task's pin changed, its row and (a
 * new pin) the cancel of the switch the coordinator or Auto asked for are the after-save step, so a refused request
 * leaves neither.
 */
function taskFields(t: Task, body: unknown, create: boolean): string | (() => void) | void {
  if (body !== undefined && body !== null && (typeof body !== "object" || Array.isArray(body))) return "ext.accounts must be an object.";
  const fields = (body === null ? { accountId: null } : (body ?? {})) as { accountId?: unknown; lock?: unknown };
  const patch = taskAccountPatch(t, fields, adb.accounts, create);
  if (typeof patch === "string") return patch;
  const before = acct(t);
  if (t.status === "draft" && taskMachine(t) !== LOCAL_MACHINE) {
    setAcct(t, { accountId: undefined, lock: undefined, switch: undefined });
    return;
  }
  setAcct(t, patch);
  const { accountId, lock } = acct(t);
  if (create || !!lock === !!before.lock) return;
  return () => {
    if (t.startedAt) addEvent(t.id, { kind: "system", text: lockRow(!!lock, accountName(accountId)) });
    if (lock) lockCancelsSwitch(t.id);
  };
}

// ---------- routes (/api/x/accounts) ----------
const routes = Router();
routes.use(accountRoutes); // add, rename, status, check again, remove (accounts.ts)
routes.use(mainJobRoutes); // stop a Main job (mainJob.ts)
routes.post("/tasks/:id/account", (req, res) => res.json(requestTaskAccount(req.params.id, req.body ?? {}, "owner")));
routes.delete("/tasks/:id/account-switch", (req, res) => res.json(cancelTaskAccountSwitch(req.params.id)));

// ---------- the core's own registries ----------
/**
 * The extension's hooks in core registries outside ServerExtension (agent.ts, store.ts, claudeLogin.ts, usage.ts). init calls
 * it at its end, after the work that may throw, so an extension that failed to load leaves none of them; no module of
 * this folder registers at import. A unit test that needs them calls it once (the hooks add up).
 */
export function wire() {
  addCoordinatorTools(coordinatorAccountTools); // switch_account + confirm_account_switch (accountSession.ts)
  addCoordinatorTools(mainJobTools); // main_job off Main (mainJob.ts)
  addSessionEndHook(stopSessionJobs); // a session's Main jobs stop with it
  onLogin(copyMainLogin); // Main's status = the server's login after each check
  setLoginName(mainName); // the server's login carries Main's name in rows and texts
  setReadUnwatched(readUnwatched); // with 2+ accounts the login's meters are read while nobody watches
  onLimitsChanged(() => publishExt(ACCOUNTS_EXT)); // any login's limits changed: the extension's state goes out (SSE "ext")
}

const accountsExtension: ServerExtension = {
  id: ACCOUNTS_EXT,
  /**
   * Before recover: older tasks' fields (ext.harbor, top-level ones) move into ext.accounts, Main jobs the old server ran
   * are marked stopped, the login shows Main's saved status, then the hooks are wired and an off-Main coordinator's page
   * calls go to Main.
   */
  init() {
    let changed = false;
    for (const t of db.tasks) if (migrateTask(t)) changed = true;
    if (changed) persist("tasks");
    stopStaleJobs();
    restoreLogin();
    wire();
    setPageRouter(routePage); // not in wire(): a unit test that wires the extension runs no real Main job
  },
  started() {
    initAccounts(); // every extra Claude account's login now, then every 10 minutes
    initAccountLogins(supervised); // the extra accounts' meters, and their wake-up (accountLogins.ts)
    initAccountLimitCheck(extraMeters); // a task held by an account's limit resumes when its meters show room (accountLimitCheck.ts)
  },
  routes,
  state: (): AccountsState => ({ accounts: listAccounts() }),
  /** Fresh meters of the extra accounts reach the new client (SSE "ext") unless they are recent. */
  connected: accountUsageOnConnect,

  // ---- tasks ----
  taskFields,
  /** A pinned task's draft keeps its account while that account is still there. */
  draftFrom(from, draft) {
    const { accountId, lock } = acct(from);
    if (lock && adb.accounts.some((a) => a.id === accountId)) setAcct(draft, { accountId, lock });
  },
  /** On a paired machine the task runs on that machine's own login. */
  toMachine(x) {
    setAcct(x, { accountId: undefined, lock: undefined });
  },

  // ---- the queue ----
  gate, limitPush, resumeNow,

  // ---- sessions ----
  sessionPlan, promptLines, toolGate, rateLimit, limitHit, quietTurn, turnEnd, settled, holdsMessages, blocksHandoff, recheck,
  stopped, stoppedAgents,
  busy: (t) => !!acct(t).switch,

  // ---- helper calls and the Dull agent ----
  /** A helper call (titles, suggestions, the command review) runs on the helper account (accounts.ts helperAccount), and its rate limits count there. */
  helperEnv() {
    const id = helperAccount();
    return { env: agentEnv(id), rateLimit: (info) => recordRateLimit(info, id) };
  },
  /** The Dull agent's account tools while there are two accounts or more. */
  dullTools: () => (adb.accounts.length >= 2
    ? { tools: dullAccountTools(), promptLine: "list_accounts + switch_task_account (a task's Claude account; switch only when the owner asks), " }
    : undefined),
};

export default accountsExtension;
