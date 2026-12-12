// Plan limits of one Claude login (the server's own, a paired machine's). Pure: whether a login is out (outUntil, limitUntil), whether a failed turn stopped at a plan limit (turnLimit +
// isLimitHit), whether the plan meters show an out login has room again (limitCleared, d-0132: limitCheck.ts reads them)
// and how often the check looks (checkEveryMs, settleBackoff), a paired machine's own login at its limit (machineWait,
// machineLimitClears) and the texts. agent.ts, queue.ts and limitCheck.ts act on it.
import { ORG_POLICY_LIMIT_PREFIXES, USAGE_LIMIT_ERROR_PREFIXES, type SDKRateLimitInfo } from "@anthropic-ai/claude-agent-sdk";
import type { Machine, MachineLimit, RateLimitWindow, Usage, UsageMeter } from "../../shared/types.ts";
import type { PlanGate } from "./queue.ts";
import { stoppedLines, type StoppedWork } from "./sessionNotes.ts";
import { whenText } from "./util.ts";

const FALLBACK_MS = 5 * 60_000;

/** Unix seconds or ISO -> ms; NaN when unknown. */
const resetMs = (resetsAt: number | string | null | undefined) =>
  typeof resetsAt === "number" ? resetsAt * 1000 : typeof resetsAt === "string" ? Date.parse(resetsAt) : NaN;

// ---------- out ----------
/** Usage.limitedUntil while it is ahead (the login is out until then), else null. */
export function outUntil(usage: Pick<Usage, "limitedUntil">, nowMs: number): string | null {
  return usage.limitedUntil && Date.parse(usage.limitedUntil) > nowMs ? usage.limitedUntil : null;
}

/** The new Usage.limitedUntil after a limit hit: the reset (unix s or ISO) when it is ahead, else now + fallbackMs (ISO). */
export function limitUntil(resetsAt: number | string | null | undefined, nowMs: number, fallbackMs = FALLBACK_MS): string {
  const at = new Date(resetMs(resetsAt));
  return (at.getTime() > nowMs ? at : new Date(nowMs + fallbackMs)).toISOString();
}

// ---------- limit hit ----------
export interface LimitInfo {
  /** Unix seconds; null = unknown. */
  resetsAt: number | null;
  /** The rate limit type (five_hour, seven_day …) when known. */
  window?: string;
}

/** What one coordinator turn saw of a plan limit (fold its messages with turnLimit; start each turn with null). */
export interface TurnLimit {
  /** The coordinator's own assistant message said api_error usage_limit_reached. */
  usage: LimitInfo | null;
  /** The last rate_limit_event rejected WITH a reset and a type (a plan limit); a later allowed one clears it. */
  rejected: LimitInfo | null;
}

export type LimitMessage =
  | { kind: "rate-limit"; info: SDKRateLimitInfo }
  /** api_error / api_error_params are untyped wire fields of the SDK's assistant message. */
  | { kind: "assistant"; parentToolUseId: string | null; apiError?: unknown; apiErrorParams?: unknown };

/** The SDK's api_error_params.rate_limit_info. */
function paramsInfo(params: unknown): LimitInfo {
  const info = (params as { rate_limit_info?: { resetsAt?: unknown; rateLimitType?: unknown } } | null | undefined)?.rate_limit_info;
  const resetsAt = typeof info?.resetsAt === "number" && Number.isFinite(info.resetsAt) ? info.resetsAt : null;
  return { resetsAt, ...(typeof info?.rateLimitType === "string" ? { window: info.rateLimitType } : {}) };
}

export function turnLimit(prev: TurnLimit | null, m: LimitMessage): TurnLimit | null {
  const base: TurnLimit = prev ?? { usage: null, rejected: null };
  if (m.kind === "rate-limit") {
    const { status, resetsAt, rateLimitType } = m.info;
    if (status === "rejected") return resetsAt && rateLimitType ? { ...base, rejected: { resetsAt, window: rateLimitType } } : prev;
    return prev?.rejected ? { ...prev, rejected: null } : prev;
  }
  if (m.parentToolUseId || m.apiError !== "usage_limit_reached") return prev;
  return { ...base, usage: paramsInfo(m.apiErrorParams) };
}

export interface TurnResult {
  ok: boolean;
  /** The result text (the SDK's result, or its errors joined). */
  text: string;
  /** Untyped wire fields of the SDK's result message: api_error, api_error_params, api_error_status. */
  apiError?: unknown;
  apiErrorParams?: unknown;
  apiErrorStatus?: number | null;
}

const REJECTED_429 = "API Error: Request rejected (429) · ";
const startsWithAny = (text: string, prefixes: readonly string[]) =>
  prefixes.some((p) => text.startsWith(p) || text.startsWith(REJECTED_429 + p));

/**
 * Whether a coordinator turn stopped at its login's plan limit, and its reset (the result's, else the turn's). Never for
 * an ok result; not for an org policy, a server throttle, an overload or a plain rate_limit error.
 */
export function isLimitHit(turn: TurnLimit | null, r: TurnResult): LimitInfo | null {
  if (r.ok) return null;
  const text = r.text.trimStart();
  const notPlan = startsWithAny(text, ORG_POLICY_LIMIT_PREFIXES) || text.includes("not your usage limit");
  const hit = r.apiError === "usage_limit_reached" || !!turn?.usage ||
    (!notPlan && (startsWithAny(text, USAGE_LIMIT_ERROR_PREFIXES) || (!!turn?.rejected && r.apiErrorStatus === 429)));
  if (!hit) return null;
  const from = [paramsInfo(r.apiErrorParams), turn?.usage, turn?.rejected];
  const window = from.find((i) => i?.window)?.window;
  return { resetsAt: from.find((i) => i?.resetsAt != null)?.resetsAt ?? null, ...(window ? { window } : {}) };
}

// ---------- the limit check (d-0132): the plan meters say an out login has room again ----------
const RATE_LIMIT_WINDOWS: readonly RateLimitWindow[] = ["five_hour", "seven_day", "seven_day_opus", "seven_day_sonnet", "seven_day_overage_included", "overage"];
/** A hit's window (LimitInfo.window, the CLI's rate limit type) as Usage.limitedWindow; null = unknown. */
export const limitWindow = (window: string | undefined): RateLimitWindow | null =>
  RATE_LIMIT_WINDOWS.includes(window as RateLimitWindow) ? (window as RateLimitWindow) : null;

/** What the check reads of a login: its Usage here, a paired machine's Machine.limit with the meters its runner read. */
export type LimitCheckUsage = Pick<Usage, "limitedUntil" | "limitedAt" | "limitedWindow" | "meters" | "metersAt" | "metersError">;

/** The refused window's own meter. */
const LIMIT_METER: Partial<Record<RateLimitWindow, UsageMeter["window"]>> = {
  five_hour: "five_hour", seven_day: "seven_day", seven_day_opus: "seven_day_opus", seven_day_sonnet: "seven_day_sonnet",
};

/**
 * The login is out (outUntil) and meters read after the hit (metersAt after limitedAt, no metersError) show room: the
 * refused window's meter under 100% or past its reset. A window that is unknown or has no meter of its own (overage, a
 * model's): every meter but extra usage shows room, and there is one. No meters, or none newer than the hit: false.
 */
export function limitCleared(u: LimitCheckUsage, nowMs: number): boolean {
  if (!outUntil(u, nowMs) || u.metersError || !u.meters?.length) return false;
  if (!(Date.parse(u.metersAt ?? "") > Date.parse(u.limitedAt ?? ""))) return false;
  const room = (m: UsageMeter) => (m.utilization !== null && m.utilization < 1) || Date.parse(m.resetsAt ?? "") <= nowMs;
  const own = u.limitedWindow ? LIMIT_METER[u.limitedWindow] : undefined;
  const refused = own ? u.meters.find((m) => m.window === own) : undefined;
  if (refused) return room(refused);
  const limits = u.meters.filter((m) => m.window !== "extra_usage");
  return limits.length > 0 && limits.every(room);
}

/** How often the check reads an out login's meters at first (limitCheck.ts: DULL_LIMIT_CHECK_S overrides it). */
export const LIMIT_CHECK_MS = 60_000;
const CHECK_CAP_MS = 15 * 60_000;
/** A new hit this soon after a clear by the check makes that clear a miss; a clear that holds this long resets the misses. */
const CLEAR_HOLDS_MS = 10 * 60_000;

/** The check's interval after `misses` clears that proved early: the base, then 2, 4, 8 times it, at most 15 minutes. */
export const checkEveryMs = (misses: number, baseMs = LIMIT_CHECK_MS) => Math.min(baseMs * 2 ** misses, Math.max(baseMs, CHECK_CAP_MS));

/** The check's backoff for one login (in memory): misses so far, and its last clear (ms) that hasn't settled yet. */
export interface CheckBackoff { misses: number; clearedAtMs: number | null }

/**
 * The backoff after what happened since the check's last clear: a request that went through (an allowed rate_limit_event
 * on a window) or 10 minutes without a new hit reset the misses; a new hit (limitedAt after the clear) within 10 minutes
 * counts one, a later one resets them.
 */
export function settleBackoff(b: CheckBackoff, u: Pick<Usage, "limitedAt" | "windows">, nowMs: number): CheckBackoff {
  const at = b.clearedAtMs;
  if (at === null) return b;
  const allowed = Object.values(u.windows).some((w) => w && w.status !== "rejected" && Date.parse(w.updatedAt) > at);
  if (allowed) return { misses: 0, clearedAtMs: null };
  const hitAt = Date.parse(u.limitedAt ?? "");
  if (hitAt > at) return { misses: hitAt - at < CLEAR_HOLDS_MS ? b.misses + 1 : 0, clearedAtMs: null };
  return nowMs - at >= CLEAR_HOLDS_MS ? { misses: 0, clearedAtMs: null } : b;
}

// ---------- a paired machine's own login (d-0132: Machine.limit) ----------
/**
 * The queue's wait for a task on a paired machine whose own login is at its plan limit (the mark's reset still ahead);
 * null when it isn't. It always names the machine ("Held by Mac's usage limit"); checkEveryMs: limitCheck.ts machineCheckEvery.
 */
export function machineWait(m: Pick<Machine, "id" | "name" | "limit">, nowMs: number, checkEveryMs: number | null): PlanGate | null {
  if (!m.limit || !(Date.parse(m.limit.until) > nowMs)) return null;
  return { name: m.name, machineId: m.id, resetsAt: m.limit.until, checkEveryMs };
}

/**
 * A rate_limit_event of a session on that machine clears its mark as mergeRateLimit does the server login's: a request went
 * through (not rejected) and no window is still refused. The refused window is the only one known there, so an allowed
 * event on another window leaves the mark; with the window unknown any allowed event clears it.
 */
export const machineLimitClears = (limit: Pick<MachineLimit, "window">, info: Pick<SDKRateLimitInfo, "status" | "rateLimitType">) =>
  info.status !== "rejected" && (!limit.window || info.rateLimitType === limit.window);

// ---------- texts (names, not ids) ----------
/** " · resets 17:00" while the reset (unix s or ISO) is ahead, else "". */
function resetsPart(resetsAt: number | string | null | undefined, nowMs: number): string {
  const ms = resetMs(resetsAt);
  return ms > nowMs ? ` · resets ${whenText(new Date(ms).toISOString(), nowMs)}` : "";
}

/** "every minute", "every 4 min"; under a minute (the e2e's base) "every 2 s". */
const everyText = (ms: number) =>
  ms < 60_000 ? `every ${Math.round(ms / 1000)} s` : ms === 60_000 ? "every minute" : `every ${Math.round(ms / 60_000)} min`;

/**
 * A task held by a plan limit, its status detail (d-0132): "Held by the usage limit · checking every minute · resets Dec 11
 * at 20:00" (no name: the server's login), "Held by Mac's usage limit · checking every 4 min · …" (a named login, e.g. a
 * paired machine's). checkEveryMs null or absent (the check can't read that login's meters, an older wait): no checking part.
 */
export const waitDetail = (name: string | null, resetsAt: number | string | null, nowMs: number, checkEveryMs?: number | null) =>
  `Held by ${name ? `${name}'s` : "the"} usage limit${checkEveryMs ? ` · checking ${everyText(checkEveryMs)}` : ""}${resetsPart(resetsAt, nowMs)}`;

/** The row on each task the limit check resumes: its login's plan meters show room before the reset. */
export const roomAgainRow = (name: string) => `${name} has room again (plan meters): resuming`;
/** The row of the owner's Resume now on a task held by a plan limit. */
export const RESUME_NOW_ROW = "Resume now: trying again";

/** The system row of a turn that stopped at the limit (instead of the result row). */
export const limitRow = (name: string, resetsAt: number | string | null, nowMs: number) =>
  `${name} reached its usage limit${resetsPart(resetsAt, nowMs)}`;

/** The first message when a task that waited at a limit runs again (first in queuedMessages, held messages after it). */
export function limitResumeNote(c: { login: string } & StoppedWork): string {
  return [
    `[Dull] Your last turn stopped at ${c.login}'s usage limit. You can work again now: continue where you left off.`,
    ...stoppedLines(c),
  ].join("\n");
}

/**
 * A limit push's line: "2 tasks wait and continue at 17:00." (waiting: the tasks held, the new one included); a reset that
 * is unknown or past: `unknown` in its place.
 */
export function outPushLine(c: { resetsAt: string | null; waiting: number; nowMs: number }, unknown = "when the limit resets"): string {
  const who = c.waiting === 1 ? "1 task waits and continues" : `${c.waiting} tasks wait and continue`;
  const ms = resetMs(c.resetsAt);
  const when = ms > c.nowMs ? whenText(new Date(ms).toISOString(), c.nowMs) : null;
  return `${who} ${when ? `${/^\d/.test(when) ? "at " : ""}${when}` : unknown}.`;
}

/** The push when the login is at its plan limit (one per episode). waiting = the tasks it holds, the new one included. */
export const planOutPushText = (c: { resetsAt: string | null; waiting: number; nowMs: number }): { title: string; line: string } =>
  ({ title: "Claude plan limit reached", line: outPushLine(c) });

/** The push when a paired machine's own login is at its limit (one per episode of that machine). waiting: tasks held by it. */
export const machineOutPushText = (c: { machine: string; resetsAt: string | null; waiting: number; nowMs: number }): { title: string; line: string } =>
  ({ title: `Claude plan limit reached on ${c.machine}`, line: outPushLine(c) });
