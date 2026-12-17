// The limit check (limitCheck.ts) across the Claude accounts of this PC: the waits each account's limit holds (waitsOn),
// a loginCheck per extra account (Main is the server's own login: limitCheck.ts loginLimit), the interval a task's wait
// shows (waitCheckEvery) and the owner's Resume now (resumeAccount). Account code: it uses the core's check as it is.
import type { Task, TaskLimitWait } from "../../../../shared/types.ts";
import type { ClaudeAccount } from "../../../../shared/extensions/accounts/types.ts";
import { MAIN_ACCOUNT } from "../../../../shared/extensions/accounts/accounts.ts";
import { waitsOn } from "./accountAuto.ts";
import { getAccount, usableNow } from "./accounts.ts";
import { LIMIT_TICK_MS, loginCheck, loginLimit, setLoginCheck, type LoginCheck } from "../../limitCheck.ts";
import { outUntil } from "../../planLimit.ts";
import { db } from "../../store.ts";
import { clearAccountOut, adb, setAccountUsage } from "./store.ts";
import type { MeterReader } from "../../usage.ts";

/** The queued tasks held by the account's limit. */
const heldBy = (a: ClaudeAccount): Task[] =>
  db.tasks.filter((t) => t.status === "queued" && t.limitWait && waitsOn(t.limitWait, a));

/** The check of each extra account, made at its first use (in memory: a restart starts afresh). */
const checks = new Map<string, LoginCheck>();
/** The extras' meter readers (accountLogins.ts extraMeters; set at boot). */
let metersOf = (_accountId: string): MeterReader | null => null;

/** The account's check: the server's own for Main. */
function checkOf(a: ClaudeAccount): LoginCheck {
  if (a.id === MAIN_ACCOUNT) return loginLimit;
  let check = checks.get(a.id);
  if (!check) {
    const id = a.id;
    const account = () => adb.accounts.find((x) => x.id === id) ?? a; // removed meanwhile: its last state (the store drops its writes)
    check = loginCheck({
      name: () => account().name,
      usage: () => account().usage,
      usable: () => usableNow(account()),
      held: () => heldBy(account()),
      lastReadMs: () => metersOf(id)?.lastAttempt() ?? 0,
      read: () => void metersOf(id)?.refresh(),
      clear: () => clearAccountOut(id),
    });
    checks.set(id, check);
  }
  return check;
}

const findAccount = (id: string) => adb.accounts.find((a) => a.id === id);

/**
 * TaskLimitWait.checkEveryMs for a task's wait: the shortest interval among the out accounts the wait is for; null when
 * the check reads none of them.
 */
export function waitCheckEvery(wait: Pick<TaskLimitWait, "loginKey" | "machineId">): number | null {
  const nowMs = Date.now();
  const every = adb.accounts
    .filter((a) => waitsOn(wait, a) && outUntil(a.usage, nowMs))
    .map((a) => checkOf(a).every(nowMs))
    .filter((ms): ms is number => ms !== null);
  return every.length ? Math.min(...every) : null;
}

/** The owner's Resume now (agent.ts resumeNow): the account's out mark goes, its backoff starts afresh. */
export function resumeAccount(accountId: string) {
  const a = findAccount(accountId);
  if (a) checkOf(a).resume();
}

/** A successful meters read of an extra account (accountLogins.ts; the server's own login's goes to limitCheck.ts). */
export function afterAccountMeters(accountId: string) {
  const a = findAccount(accountId);
  if (a && a.id !== MAIN_ACCOUNT) checkOf(a).afterMeters();
}

/** Each extra account (limitCheck.ts ticks the server's own login). */
function tick() {
  const nowMs = Date.now();
  for (const a of adb.accounts) if (a.id !== MAIN_ACCOUNT) checkOf(a).tick(nowMs);
}

/**
 * At boot (next to initLimitCheck): the server's own login is the Main account here (its limit holds the waits that are
 * for Main, and its rows name it), and the extras held tasks wait for are read with `meters` (accountLogins.ts extraMeters).
 */
export function initAccountLimitCheck(meters: (accountId: string) => MeterReader | null) {
  metersOf = meters;
  setLoginCheck({ name: () => getAccount(MAIN_ACCOUNT).name, held: () => heldBy(getAccount(MAIN_ACCOUNT)) });
  // an out mark from before the check has no time: every read from now on is after its hit
  const at = new Date().toISOString();
  for (const a of adb.accounts)
    if (a.id !== MAIN_ACCOUNT && outUntil(a.usage, Date.now()) && !a.usage.limitedAt) setAccountUsage(a.id, { limitedAt: at });
  setInterval(tick, LIMIT_TICK_MS).unref();
}
