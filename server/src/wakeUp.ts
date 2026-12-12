// The 5-hour wake-up call (owner, 2026-11-22): the plan's 5-hour window starts with the first message after the last one
// ended, so when it ends (or none is open) the server sends one tiny Haiku message to start the next. Nothing else
// spends tokens: the checks read the plan meters (the zero-token usage call). Only Team logins: a computer on a plan
// without a 5-hour limit runs the same code and is left alone. A Claude login has its own window: wakeLoop is one
// login's loop; this module runs the server's own login's.
import type { Usage } from "../../shared/types.ts";
import { wakeUpPing } from "./assist.ts";
import { baseEnv, loginName } from "./claudeLogin.ts";
import { db, recordLoginRateLimit } from "./store.ts";
import { loginMeters, type MeterReader } from "./usage.ts";
import { clip, oneLine } from "./util.ts";

/** A wall-clock check, not one long timer: a sleeping Mac pauses timers. */
export const WAKE_TICK_MS = 30_000;
/** Past the reset time by this much, the window has surely ended (clock skew), so the ping starts a new one. */
const GRACE_MS = 30_000;
/** Older meters are fetched again before a ping. */
const FRESH_MS = 90_000;
const REFRESH_GAP_MS = 60_000;
/** The meter shows a new window a minute or so after its first message; a failed ping is tried again after this too. */
const PING_GAP_MS = 30 * 60_000;
/** A Team login whose meters show no 5-hour window is looked at again this often. */
const RECHECK_MS = 30 * 60_000;
/** Sent pings in a row that no open window followed: stop until one opens (the usage call's shape may change). */
const MAX_UNCONFIRMED = 2;

export type WakeUpStep = "off" | "wait" | "refresh" | "ping" | "stalled";

const ms = (iso: string | null | undefined) => (iso ? Date.parse(iso) : NaN);

/** What the wake-up does now (pure). `unconfirmed` = pings sent since the meters last showed an open window. */
export function wakeUpStep(
  u: Pick<Usage, "plan" | "meters" | "metersAt">, nowMs: number, lastPingMs: number | null, unconfirmed = 0,
): WakeUpStep {
  if (!u.plan || !/\bteam\b/i.test(u.plan)) return "off";
  const age = nowMs - ms(u.metersAt);
  const five = u.meters?.find((m) => m.window === "five_hour");
  if (!five) return age < RECHECK_MS ? "off" : "refresh";
  if (nowMs < ms(five.resetsAt) + GRACE_MS) return "wait";
  if (unconfirmed >= MAX_UNCONFIRMED) return age < RECHECK_MS ? "stalled" : "refresh";
  // weekly limit spent: a ping would draw on extra usage and start a window nobody can use
  const week = u.meters?.find((m) => m.window === "seven_day");
  if (week && (week.utilization ?? 0) >= 1 && !(nowMs >= ms(week.resetsAt))) return "wait";
  if (lastPingMs !== null && nowMs - lastPingMs < PING_GAP_MS) return "wait";
  // meters from before the reset can't show a window a running task opened since
  if (!(age < FRESH_MS) || ms(u.metersAt) < ms(five.resetsAt)) return "refresh";
  return "ping";
}

interface WakeState { lastPing: number | null; unconfirmed: number; busy: boolean; loggedReset: string | null; loggedStall: boolean }

export interface WakeLoopOptions {
  /** The login's name in the log lines. */
  name: () => string;
  /** The login's usage: its plan and meters. */
  usage: () => Pick<Usage, "plan" | "meters" | "metersAt">;
  /** The reader of its plan meters (usage.ts meterReader). */
  meters: Pick<MeterReader, "due" | "refresh">;
  /** One tiny message with this login (it may throw). */
  ping: () => Promise<void>;
  /** Asked right before a ping: the login may be gone or logged out since the refresh. Absent = always there. */
  usable?: () => boolean;
}
export interface WakeLoop {
  /** One look at the login's window (a look still under way: nothing). */
  tick(): Promise<void>;
}

/**
 * The wake-up of one login. Its start (boot, or a later login's first look) counts as a ping 2 min ago: a restart right
 * after one waits for the meter to show its window.
 */
export function wakeLoop({ name, usage, meters, ping, usable }: WakeLoopOptions): WakeLoop {
  const s: WakeState = { lastPing: Date.now() - PING_GAP_MS + 2 * 60_000, unconfirmed: 0, busy: false, loggedReset: null, loggedStall: false };
  const step = () => wakeUpStep(usage(), Date.now(), s.lastPing, s.unconfirmed);

  async function send() {
    s.lastPing = Date.now();
    try {
      await ping();
      s.unconfirmed++;
      console.log(`Wake-up (${name()}): sent a Haiku message to start a new 5-hour window`);
    } catch (e) {
      console.error(`Wake-up (${name()}): message failed:`, clip(oneLine(e instanceof Error ? e.message : String(e)), 200));
    }
  }

  async function tick() {
    if (s.busy) return;
    s.busy = true;
    try {
      let next = step();
      if (next === "refresh" && meters.due(REFRESH_GAP_MS)) {
        await meters.refresh();
        next = step();
      }
      const reset = usage().meters?.find((m) => m.window === "five_hour")?.resetsAt ?? null;
      if (ms(reset) > Date.now()) {
        s.unconfirmed = 0;
        s.loggedStall = false;
        if (reset !== s.loggedReset) {
          s.loggedReset = reset;
          console.log(`Wake-up (${name()}): 5-hour window open until ${reset}, the next one starts after it`);
        }
      }
      if (next === "stalled" && !s.loggedStall) {
        s.loggedStall = true;
        console.error(`Wake-up (${name()}): ${MAX_UNCONFIRMED} messages opened no 5-hour window on the meter; none sent until one opens`);
      }
      if (next === "ping" && (usable?.() ?? true)) await send();
    } finally { s.busy = false; }
  }
  return { tick };
}

/** The server's own login: its state starts with the server. */
const loginWake = wakeLoop({ name: loginName, usage: () => db.usage, meters: loginMeters, ping: () => wakeUpPing(baseEnv(), recordLoginRateLimit) });

/** At boot, only under the supervisor (the live server): a throwaway test server never pings with the real login. */
export function initWakeUp(supervised: boolean) {
  if (supervised) setInterval(() => void loginWake.tick(), WAKE_TICK_MS).unref();
}
