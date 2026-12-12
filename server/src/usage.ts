// The dashboard's plan meters: the SDK's usage call (what /usage shows) on a zero-token probe (~1s, no model call), per
// Claude login. meterReader is one login's reader; this module keeps the server's own login's (loginMeters): fetched at
// boot, when a client connects and its last try is a minute old, every 2 min while someone is watching and after its
// rate_limit_events (at most once a minute; setReadUnwatched: also while nobody watches), and by the limit check while a
// task waits at its plan limit (limitCheck.ts, which looks at every successful read). No button: it is cheap enough to
// keep fresh by itself.
// claude.ai limits how often the figures are asked for: a busy endpoint answers 429 and the CLI then sends no figures. That
// counts as a failed read (the last figures stay, with the error), and the routine reads wait longer after it (failGapMs).
import type { SDKControlGetUsageResponse } from "@anthropic-ai/claude-agent-sdk";
import type { Usage, UsageMeter } from "../../shared/types.ts";
import { planUsage } from "./assist.ts";
import { clientCount } from "./bus.ts";
import { baseEnv, loginName } from "./claudeLogin.ts";
import { onRateLimit, setUsage } from "./store.ts";
import { clip, oneLine } from "./util.ts";

/** While someone is watching, meters older than this are read again. */
export const METERS_STALE_MS = 2 * 60_000;
/** A client connecting (the app opened, a phone woke up) refreshes when the last try is older than this. */
export const METERS_ON_CONNECT_MS = 60_000;
const EVENT_GAP_MS = 60_000;
/** After a failed read the routine reads wait this long, doubling per failure in a row up to FAIL_CAP_MS (the 429 asks ~7 min). */
const FAIL_GAP_MS = 10 * 60_000;
const FAIL_CAP_MS = 30 * 60_000;
/** The CLI's answer when claude.ai sent no figures (its usage endpoint answered 429 or failed): `rate_limits` null. */
const NO_FIGURES = "claude.ai sent no figures (it limits how often they are asked for)";
const WINDOWS = ["five_hour", "seven_day", "seven_day_opus", "seven_day_sonnet"] as const;

type Pct = { utilization: number | null; resets_at: string | null };
const meter = (window: UsageMeter["window"], w: Pct, model?: string): UsageMeter => ({
  window, ...(model !== undefined ? { model } : {}),
  utilization: w.utilization === null ? null : w.utilization / 100,
  resetsAt: iso(w.resets_at),
});
/** The SDK's ISO has microseconds; some browsers parse only milliseconds. */
function iso(s: string | null): string | null {
  const t = s ? Date.parse(s) : NaN;
  return Number.isNaN(t) ? s : new Date(t).toISOString();
}

type ExtraUsage = NonNullable<SDKControlGetUsageResponse["rate_limits"]>["extra_usage"];

/** Extra usage with a monthly limit as a meter: amounts come in minor units (4438 = €44.38), it resets the 1st (UTC). */
function creditMeters(e: ExtraUsage, at: Date): UsageMeter[] {
  if (!e || e.monthly_limit === null) return [];
  const limit = e.monthly_limit;
  const used = e.used_credits;
  // is_enabled turns false once the credit can't cover sends, so a spent limit stays on show
  if (!e.is_enabled && !(used !== null && used >= limit)) return [];
  // not in the SDK's type yet, but sent
  const places = (e as { decimal_places?: unknown }).decimal_places;
  const scale = 10 ** (typeof places === "number" && Number.isInteger(places) && places >= 0 && places <= 4 ? places : 2);
  const utilization = used !== null && limit > 0 ? used / limit : e.utilization === null ? null : e.utilization / 100;
  return [{
    window: "extra_usage", utilization,
    resetsAt: new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + 1, 1)).toISOString(),
    ...(used !== null ? { credits: { used: used / scale, limit: limit / scale, currency: e.currency ?? null } } : {}),
  }];
}

/**
 * The usage call's typed windows as meters (pure): 0-100 → 0..1, windows the plan doesn't report skipped, then the
 * per-model ones, then extra usage (with a monthly limit, while enabled or once spent).
 */
export function toMeters(limits: SDKControlGetUsageResponse["rate_limits"] | undefined, at = new Date()): UsageMeter[] {
  if (!limits) return [];
  const meters = WINDOWS.flatMap((window) => { const w = limits[window]; return w ? [meter(window, w)] : []; });
  return [
    ...meters,
    ...(limits.model_scoped ?? []).map((m) => meter("model", m, m.display_name)),
    ...creditMeters(limits.extra_usage, at),
  ];
}

/** The least gap after `fails` failed reads in a row (pure): none, then 10, 20, 30 min. */
export const failGapMs = (fails: number) => (fails > 0 ? Math.min(FAIL_GAP_MS * 2 ** (fails - 1), FAIL_CAP_MS) : 0);

// ---------- one login's meters ----------
export interface MeterSource {
  /** The usage call with this login. */
  read: () => Promise<SDKControlGetUsageResponse>;
  /** Keeps the read's Usage fields (meters, metersAt, metersError). */
  save: (u: Partial<Usage>) => void;
  /** The login's name in the log line. */
  name: () => string;
  /** Run after every successful read. */
  onRead?: () => void;
}

/** The one reader of a login's meters: every caller shares its fetch, its throttle and its backoff after failed reads. */
export interface MeterReader {
  /** Fetch the meters now (concurrent callers share one fetch). Never throws: a failure lands in metersError. */
  refresh(): Promise<void>;
  /** When the last fetch started (ms), successful or not; 0 = never. */
  lastAttempt(): number;
  /** When a routine read (the timer, a client connecting, a rate_limit_event, the wake-up) may run: `gapMs` after the last try, longer after failures. */
  nextReadAt(gapMs: number): number;
  due(gapMs: number): boolean;
  /** After a rate_limit_event of the login: one read once a minute has passed since the last try, if `wanted()` still says so then. */
  readAfterEvent(wanted: () => boolean): void;
}

export function meterReader({ read, save, name, onRead }: MeterSource): MeterReader {
  let inflight: Promise<void> | null = null;
  let lastAttempt = 0;
  /** Failed reads in a row (memory only). */
  let failures = 0;
  let afterEvent: NodeJS.Timeout | null = null;

  async function fetchMeters() {
    const startedAt = Date.now();
    lastAttempt = startedAt;
    // when the read started: meters newer than a limit hit (Usage.limitedAt) were asked for after it
    const metersAt = new Date(startedAt).toISOString();
    let ok = false;
    let failed = false;
    try {
      const res = await read();
      if (!res.rate_limits_available) save({ meters: [], metersAt, metersError: "Plan limits not available for this login" });
      else if (!res.rate_limits) throw new Error(NO_FIGURES); // the last figures stay
      else {
        save({ meters: toMeters(res.rate_limits), metersAt, metersError: null }); // the plan comes from elsewhere (the init, the login's status)
        ok = true;
      }
    } catch (e) {
      const message = clip(oneLine(e instanceof Error ? e.message : String(e)), 200) || "Unknown error";
      failed = true;
      failures++;
      console.error(`Could not fetch plan usage (${name()}; next routine read in ${failGapMs(failures) / 60_000} min):`, message);
      save({ metersError: `Couldn't fetch plan usage: ${message}` });
    }
    if (!failed) failures = 0;
    if (ok) onRead?.();
  }

  const refresh = () => (inflight ??= fetchMeters().finally(() => { inflight = null; }));
  const nextReadAt = (gapMs: number) => lastAttempt + Math.max(gapMs, failGapMs(failures));
  return {
    refresh,
    lastAttempt: () => lastAttempt,
    nextReadAt,
    due: (gapMs) => Date.now() >= nextReadAt(gapMs),
    readAfterEvent(wanted) {
      if (afterEvent) return;
      afterEvent = setTimeout(() => {
        afterEvent = null;
        if (wanted()) void refresh();
      }, Math.max(0, nextReadAt(EVENT_GAP_MS) - Date.now())); // the delay holds the gap: no second check
      afterEvent.unref();
    },
  };
}

// ---------- the server's own login ----------
let metersHook = () => {};
/** Run after every successful read of the login's meters (limitCheck.ts: an out login with room again is cleared). */
export const onMetersRead = (fn: () => void) => { metersHook = fn; };

/** The reader of the server's login's meters (db.usage). Nothing else asks claude.ai for them. */
export const loginMeters: MeterReader = meterReader({
  read: () => planUsage(baseEnv()),
  save: setUsage,
  name: loginName,
  onRead: () => metersHook(),
});

let readUnwatched = () => false;
/** Whether the login's rate_limit_events refresh its meters while no client is connected (false unless an extension asks). */
export const setReadUnwatched = (fn: () => boolean) => { readUnwatched = fn; };

/** An SSE client connected: fresh figures reach it (SSE "usage") about a second later unless they are recent. */
export function planUsageOnConnect() {
  if (loginMeters.due(METERS_ON_CONNECT_MS)) void loginMeters.refresh();
}

/** At boot: fetch them once, then keep them fresh while a client is connected, and after the login's rate_limit_events. */
export function initPlanUsage() {
  void loginMeters.refresh();
  setInterval(() => {
    if (clientCount() > 0 && loginMeters.due(METERS_STALE_MS)) void loginMeters.refresh();
  }, 30_000).unref();
  onRateLimit(() => loginMeters.readAfterEvent(() => clientCount() > 0 || readUnwatched()));
}
