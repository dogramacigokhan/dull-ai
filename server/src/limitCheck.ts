// The limit check (d-0132): a task held by a plan limit resumes as soon as its login has room again, not only at the
// reset the CLI reported (the owner's quota reset, a window that cleared early). While a task waits for an out login,
// the check reads that login's plan meters (the zero-token usage call, usage.ts) every minute; every successful read
// (the dashboard's too) is looked at, and meters read after the hit that show room clear the out mark: the queue resumes
// its tasks. A clear that proves early (the login is refused again within 10 minutes) doubles the interval, up to 15
// minutes. Here: the check of one login (loginCheck), the server's own login (loginLimit: db.usage) and a paired machine's
// own login (Machine.limit, d-0132): its runner reads the meters there (usage_get, runner USAGE_MIN_RUNNER+; an older
// runner is asked once to update itself). An extension may add its own loginCheck.
import type { SDKControlGetUsageResponse } from "@anthropic-ai/claude-agent-sdk";
import type { Machine, Task, Usage, UsageMeter } from "../../shared/types.ts";
import { USAGE_MIN_RUNNER } from "../../shared/runner.ts";
import { checkEveryMs, LIMIT_CHECK_MS, limitCleared, outUntil, roomAgainRow, settleBackoff, type CheckBackoff } from "./planLimit.ts";
import { findMachine, machineOnline, requestUpdate, requestUsage, runnerAtLeast, setMachineLimit } from "./machines.ts";
import { addEvent, db, NOT_OUT, setUsage } from "./store.ts";
import { loginMeters, onMetersRead, toMeters } from "./usage.ts";
import { loginName as serverLoginName } from "./claudeLogin.ts";
import { clip, oneLine } from "./util.ts";

/** The first interval: env DULL_LIMIT_CHECK_S (seconds; the e2e's 2) else a minute. */
const BASE_MS = Number(process.env.DULL_LIMIT_CHECK_S) > 0 ? Number(process.env.DULL_LIMIT_CHECK_S) * 1000 : LIMIT_CHECK_MS;
/** How often a check's tick runs. */
export const LIMIT_TICK_MS = Math.min(15_000, BASE_MS / 2);
/** A login whose last read failed (or reports no plan limits) is read this many times less often: the wait shows no check. */
const ERROR_SLOWDOWN = 5;

// ---------- one login ----------
/** What the check needs of one login on this PC. */
export interface CheckedLogin {
  /** Its name in the row of a resumed task and in the log ("Claude has room again"). */
  name: () => string;
  usage: () => Usage;
  /** The login may run now (the server's own always may): only then can a read clear its out mark. */
  usable: () => boolean;
  /** The queued tasks its limit holds. */
  held: () => Task[];
  /** When its meters were last asked for (ms; 0 = never). */
  lastReadMs: () => number;
  /** Read its meters now (never throws; a successful read comes back through afterMeters). */
  read: () => void;
  /** Its out mark goes: the queue resumes the tasks it held. */
  clear: () => void;
}

export interface LoginCheck {
  /** How often the check reads the login's meters now; null = it can't (unusable login, no meters, an older out mark). */
  every(nowMs: number): number | null;
  /** A successful read of its meters: out and the meters show room = its mark is cleared, with a row on each held task. */
  afterMeters(nowMs?: number): void;
  /** Out with a held task: read once its interval has passed since the last read and since the hit (a new hit right after an early clear waits the doubled interval). */
  tick(nowMs: number): void;
  /** The owner's Resume now: the out mark goes, the backoff starts afresh. */
  resume(): void;
}

/** One login's check. It keeps the login's backoff in memory: misses and the last clear that hasn't settled (a restart starts afresh). */
export function loginCheck(l: CheckedLogin): LoginCheck {
  let kept: CheckBackoff = { misses: 0, clearedAtMs: null };
  /** The backoff after what happened since the last clear (settled and kept). */
  const backoff = (nowMs: number) => (kept = settleBackoff(kept, l.usage(), nowMs));
  /** An out mark the check can clear: its login may run, it was set with its time (older marks predate the check). */
  const checkable = () => l.usable() && !!l.usage().limitedAt;
  return {
    every(nowMs) {
      const { misses } = backoff(nowMs);
      return checkable() && !l.usage().metersError ? checkEveryMs(misses, BASE_MS) : null;
    },
    afterMeters(nowMs = Date.now()) {
      const u = l.usage();
      if (!limitCleared(u, nowMs)) return;
      // after an early clear, a read outside the check (the dashboard's, the one after a rate_limit_event) clears no sooner
      // than the check would: else meters that show room while requests are refused resume the task every minute or two
      const b = backoff(nowMs);
      const since = Math.max(b.clearedAtMs ?? 0, Date.parse(u.limitedAt ?? "") || 0);
      if (b.misses > 0 && nowMs - since < checkEveryMs(b.misses, BASE_MS)) return;
      kept = { ...b, clearedAtMs: nowMs };
      const held = l.held();
      const name = l.name();
      for (const t of held) addEvent(t.id, { kind: "system", text: roomAgainRow(name) });
      console.log(`Limit check: ${name} has room again (plan meters), its out mark cleared${held.length ? `; resuming ${held.length} task(s)` : ""}`);
      l.clear();
    },
    tick(nowMs) {
      const u = l.usage();
      if (!outUntil(u, nowMs) || !checkable() || !l.held().length) return;
      const every = checkEveryMs(backoff(nowMs).misses, BASE_MS) * (u.metersError ? ERROR_SLOWDOWN : 1);
      const since = Math.max(l.lastReadMs(), Date.parse(u.limitedAt ?? "") || 0);
      if (nowMs - since >= every) l.read();
    },
    resume() {
      kept = { misses: 0, clearedAtMs: null };
      l.clear();
    },
  };
}

// ---------- the server's own login (db.usage) ----------
/** Its name (claudeLogin.ts loginName), and the queued tasks its limit holds: every wait that isn't for a paired machine's login. */
let loginName = () => serverLoginName();
let loginHeld = (): Task[] => db.tasks.filter((t) => t.status === "queued" && !!t.limitWait && !t.limitWait.machineId);
/** An extension (at boot) that names the server's login and says which waits are for it. */
export function setLoginCheck(o: { name: () => string; held: () => Task[] }) {
  loginName = o.name;
  loginHeld = o.held;
}

/** The check of the server's own login: its meters are usage.ts loginMeters (initLimitCheck hooks their reads). */
export const loginLimit = loginCheck({
  name: () => loginName(),
  usage: () => db.usage,
  usable: () => true,
  held: () => loginHeld(),
  lastReadMs: () => loginMeters.lastAttempt(),
  read: () => void loginMeters.refresh(),
  clear: () => setUsage({ ...NOT_OUT }),
});

// ---------- a paired machine's own login (Machine.limit) ----------
/** A machine's last meters read through its runner (memory only): when it was asked (ms), and the meters or the error. */
interface MachineRead { attemptMs: number; meters: UsageMeter[]; metersAt: string | null; metersError: string | null }
const machineReads = new Map<string, MachineRead>();
const machineBackoffs = new Map<string, CheckBackoff>();
const reading = new Set<string>();
/** Per machine: the limit episode (Machine.limit.until) its older runner was asked to update in. */
const updateAsked = new Map<string, string>();
/** How long a runner gets for its answer (the usage call itself has 30 s there). */
const USAGE_ANSWER_MS = 60_000;

let machineHook = () => {};
/** agent.ts: a machine's mark cleared, or what its waits say may have changed (the queue looks again). */
export const onMachineCheck = (fn: () => void) => { machineHook = fn; };

const outOn = (m: Machine, nowMs: number) => !!m.limit && Date.parse(m.limit.until) > nowMs;
/** The queued tasks held by the machine's own limit. */
const heldOn = (machineId: string): Task[] => db.tasks.filter((t) => t.status === "queued" && t.limitWait?.machineId === machineId);
/** Its runner can read the meters now: online, and new enough. */
const readable = (machineId: string) => machineOnline(machineId) && runnerAtLeast(machineId, USAGE_MIN_RUNNER);

/** The machine's backoff after what happened since its last clear by the check (a new hit there: Machine.limit.at). */
function machineBackoff(m: Machine, nowMs: number): CheckBackoff {
  const prev = machineBackoffs.get(m.id) ?? { misses: 0, clearedAtMs: null };
  const next = settleBackoff(prev, { limitedAt: m.limit?.at ?? null, windows: {} }, nowMs);
  if (next !== prev) machineBackoffs.set(m.id, next);
  return next;
}

/** TaskLimitWait.checkEveryMs of a wait for the machine's login; null = the check can't read it (offline, older runner, an error). */
export function machineCheckEvery(machineId: string): number | null {
  const m = findMachine(machineId);
  if (!m || !readable(machineId) || machineReads.get(machineId)?.metersError) return null;
  return checkEveryMs(machineBackoff(m, Date.now()).misses, BASE_MS);
}

/** A request of a session on that machine went through: a clear by the check held (its misses start afresh). */
export function machineRequestWent(machineId: string) {
  if (machineBackoffs.get(machineId)?.clearedAtMs != null) machineBackoffs.delete(machineId);
}

/** The owner's Resume now on a task held by the machine's limit: the mark goes, its backoff starts afresh. */
export function resumeMachine(machineId: string) {
  machineBackoffs.delete(machineId);
  setMachineLimit(machineId, null);
}

/** Read the machine's meters through its runner (never throws: an error lands in its read), then look at them. */
async function readMachine(m: Machine) {
  reading.add(m.id);
  const attemptMs = Date.now();
  const metersAt = new Date(attemptMs).toISOString(); // the read's start: newer than the hit = asked after it
  let read: MachineRead;
  try {
    const r = await requestUsage(m.id, USAGE_ANSWER_MS);
    read = r.available
      ? { attemptMs, meters: toMeters(r.limits as SDKControlGetUsageResponse["rate_limits"]), metersAt, metersError: null }
      : { attemptMs, meters: [], metersAt, metersError: "Plan limits not available for this login" };
  } catch (e) {
    const message = clip(oneLine(e instanceof Error ? e.message : String(e)), 200) || "Unknown error";
    console.error(`Limit check: couldn't read ${m.name}'s plan meters: ${message}`);
    read = { attemptMs, meters: [], metersAt: null, metersError: message };
  } finally {
    reading.delete(m.id);
  }
  machineReads.set(m.id, read);
  afterMachineMeters(m.id);
}

/** A read of the machine's meters: meters read after the hit that show room clear its mark (its held tasks resume). */
function afterMachineMeters(machineId: string) {
  const m = findMachine(machineId);
  const read = machineReads.get(machineId);
  const nowMs = Date.now();
  if (m?.limit && read && limitCleared({ limitedUntil: m.limit.until, limitedAt: m.limit.at, limitedWindow: m.limit.window,
    meters: read.meters, metersAt: read.metersAt, metersError: read.metersError }, nowMs)) {
    machineBackoffs.set(m.id, { ...machineBackoff(m, nowMs), clearedAtMs: nowMs });
    const held = heldOn(m.id);
    for (const t of held) addEvent(t.id, { kind: "system", text: roomAgainRow(m.name) });
    console.log(`Limit check: ${m.name} has room again (plan meters), its limit mark cleared${held.length ? `; resuming ${held.length} task(s)` : ""}`);
    setMachineLimit(m.id, null);
  }
  machineHook(); // cleared, or the wait's interval may have changed (an error, or one gone)
}

/** A held machine whose runner can't read its meters: asked once per limit episode to update itself (it is idle: its tasks wait). */
function askUpdate(m: Machine, until: string) {
  if (updateAsked.get(m.id) === until) return;
  updateAsked.set(m.id, until);
  console.log(`Limit check: ${m.name}'s runner ${m.runnerVersion ?? "(unknown)"} can't read its plan meters (${USAGE_MIN_RUNNER}+): asking it to update`);
  requestUpdate(m.id, false).then(
    (s) => console.log(`Limit check: ${m.name}'s runner update: ${s.state}${s.detail ? ` (${s.detail})` : ""}`),
    (e) => console.log(`Limit check: ${m.name}'s runner can't update: ${e instanceof Error ? e.message : e}`),
  );
}

/** Each machine at its limit with a held task: read once its interval has passed (since the last read and the hit). */
function tickMachines(nowMs: number) {
  for (const m of db.machines) {
    if (!m.limit) continue;
    if (!outOn(m, nowMs)) { setMachineLimit(m.id, null); machineHook(); continue; } // the reset passed: the mark goes quietly
    if (!heldOn(m.id).length || !machineOnline(m.id) || reading.has(m.id)) continue;
    if (!runnerAtLeast(m.id, USAGE_MIN_RUNNER)) { askUpdate(m, m.limit.until); continue; }
    const every = checkEveryMs(machineBackoff(m, nowMs).misses, BASE_MS) * (machineReads.get(m.id)?.metersError ? ERROR_SLOWDOWN : 1);
    const since = Math.max(machineReads.get(m.id)?.attemptMs ?? 0, Date.parse(m.limit.at) || 0);
    if (nowMs - since >= every) void readMachine(m);
  }
}

/** The server's own login, then the paired machines. */
function tick() {
  const nowMs = Date.now();
  loginLimit.tick(nowMs);
  tickMachines(nowMs);
}

/** At boot (after initPlanUsage): from now on the meters held tasks wait for are read. */
export function initLimitCheck() {
  // an out mark from before the check has no time: every read from now on is after its hit
  if (outUntil(db.usage, Date.now()) && !db.usage.limitedAt) setUsage({ limitedAt: new Date().toISOString() });
  onMetersRead(() => loginLimit.afterMeters());
  setInterval(tick, LIMIT_TICK_MS).unref();
}
