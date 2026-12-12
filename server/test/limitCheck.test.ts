// The limit check of one login (limitCheck.ts loginCheck): when it reads the login's meters, when a read clears the out
// mark, the backoff after a clear that proved early, Resume now. The rules themselves: planLimit.test.ts.
import { describe, expect, it } from "vitest";
import "../src/agent.ts"; // first: agent.ts and limitCheck.ts import each other (through usage.ts), and agent.ts registers with it at import
import type { Task, Usage, UsageMeter } from "../../shared/types.ts";
import { loginCheck, type CheckedLogin } from "../src/limitCheck.ts";

const MIN = 60_000;
const T0 = Date.parse("2026-11-23T12:00:00Z");
const iso = (ms: number) => new Date(ms).toISOString();
const week = (utilization: number): UsageMeter => ({ window: "seven_day", utilization, resetsAt: iso(T0 + 300 * MIN) });

/** A login out since T0 on the weekly window (until T0 + 5 h), one task held; `u` is its usage, changed in place. */
function setup(over: Partial<Usage> = {}, opts: { usable?: boolean; held?: number } = {}) {
  const u: Usage = {
    status: "rejected", rateLimitType: null, utilization: null, resetsAt: null, plan: null, updatedAt: null, windows: {},
    meters: null, metersAt: null, metersError: null,
    limitedUntil: iso(T0 + 300 * MIN), limitedAt: iso(T0), limitedWindow: "seven_day", ...over,
  };
  const seen = { reads: 0, clears: 0, lastReadMs: 0, held: opts.held ?? 1 };
  const login: CheckedLogin = {
    name: () => "Claude", usage: () => u, usable: () => opts.usable ?? true,
    held: () => Array.from({ length: seen.held }, (_, i) => ({ id: `t${i}` }) as Task),
    lastReadMs: () => seen.lastReadMs,
    read: () => { seen.reads++; },
    clear: () => { seen.clears++; Object.assign(u, { limitedUntil: null, limitedAt: null, limitedWindow: null }); },
  };
  /** The meters as read at `ms`. */
  const read = (ms: number, utilization: number) => Object.assign(u, { meters: [week(utilization)], metersAt: iso(ms), metersError: null });
  /** Refused again at `ms`. */
  const hit = (ms: number) => Object.assign(u, { limitedUntil: iso(T0 + 300 * MIN), limitedAt: iso(ms), limitedWindow: "seven_day" });
  const check = loginCheck(login);
  /** A read's look at the meters, with no task held meanwhile: the tasks here aren't in the store, so no row is written. */
  const afterMeters = (ms: number) => { const held = seen.held; seen.held = 0; check.afterMeters(ms); seen.held = held; };
  return { u, seen, read, hit, check, afterMeters };
}

describe("loginCheck", () => {
  it("reads an out login a task waits for once a minute has passed since the hit and since the last read", () => {
    const { seen, check } = setup();
    check.tick(T0 + MIN - 1);
    expect(seen.reads).toBe(0);
    check.tick(T0 + MIN);
    expect(seen.reads).toBe(1);
    seen.lastReadMs = T0 + MIN;
    check.tick(T0 + 2 * MIN - 1);
    expect(seen.reads).toBe(1);
    check.tick(T0 + 2 * MIN);
    expect(seen.reads).toBe(2);
  });

  it("reads nothing with no held task, a login that can't run, an older mark without its time or a login that isn't out", () => {
    for (const s of [setup({}, { held: 0 }), setup({}, { usable: false }), setup({ limitedAt: null }), setup({ limitedUntil: null })]) {
      s.check.tick(T0 + 10 * MIN);
      expect(s.seen.reads).toBe(0);
    }
  });

  it("the interval a wait shows: a minute; none for a login it can't read (unusable, a failed read, an older mark)", () => {
    expect(setup().check.every(T0)).toBe(MIN);
    expect(setup({}, { usable: false }).check.every(T0)).toBeNull();
    expect(setup({ metersError: "Plan limits not available" }).check.every(T0)).toBeNull();
    expect(setup({ limitedAt: null }).check.every(T0)).toBeNull();
  });

  it("a login whose last read failed is read 5 times less often", () => {
    const { seen, check } = setup({ metersError: "timed out" });
    check.tick(T0 + 5 * MIN - 1);
    expect(seen.reads).toBe(0);
    check.tick(T0 + 5 * MIN);
    expect(seen.reads).toBe(1);
  });

  it("meters read after the hit that show room clear the mark; full ones, or ones read before the hit, don't", () => {
    const s = setup();
    s.read(T0 - MIN, 0.4);
    s.afterMeters(T0 + MIN);
    s.read(T0 + MIN, 1);
    s.afterMeters(T0 + MIN);
    expect(s.seen.clears).toBe(0);
    s.read(T0 + 2 * MIN, 0.4);
    s.afterMeters(T0 + 2 * MIN);
    expect(s.seen.clears).toBe(1);
  });

  it("a clear that proved early doubles the interval, also for a read outside the check; Resume now starts afresh", () => {
    const s = setup();
    s.read(T0 + MIN, 0.4);
    s.afterMeters(T0 + MIN); // cleared at +1
    s.hit(T0 + 2 * MIN); // refused again a minute later: a miss
    expect(s.check.every(T0 + 2 * MIN)).toBe(2 * MIN);
    s.check.tick(T0 + 4 * MIN - 1);
    expect(s.seen.reads).toBe(0);
    s.check.tick(T0 + 4 * MIN);
    expect(s.seen.reads).toBe(1);
    s.read(T0 + 3 * MIN, 0.4); // the dashboard's read, a minute after the new hit: too soon to clear again
    s.afterMeters(T0 + 3 * MIN);
    expect(s.seen.clears).toBe(1);
    s.afterMeters(T0 + 4 * MIN);
    expect(s.seen.clears).toBe(2);

    s.hit(T0 + 5 * MIN); // early again: 2 misses
    expect(s.check.every(T0 + 5 * MIN)).toBe(4 * MIN);
    s.check.resume();
    expect(s.seen.clears).toBe(3);
    s.hit(T0 + 6 * MIN);
    expect(s.check.every(T0 + 6 * MIN)).toBe(MIN);
  });
});
