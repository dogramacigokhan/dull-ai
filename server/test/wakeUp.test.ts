// The 5-hour wake-up rule: ping only a Team plan whose window has ended, on fresh meters, at most every 30 min.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Usage, UsageMeter } from "../../shared/types.ts";
import { wakeLoop, wakeUpStep } from "../src/wakeUp.ts";

const NOW = Date.parse("2026-11-22T17:51:00.000Z");
const at = (offsetS: number) => new Date(NOW + offsetS * 1000).toISOString();
const five = (resetsAt: string | null, utilization = resetsAt ? 0.3 : 0): UsageMeter => ({ window: "five_hour", utilization, resetsAt });
const week = (utilization: number, resetsAt: string | null = at(86_400)): UsageMeter => ({ window: "seven_day", utilization, resetsAt });
const usage = (meters: UsageMeter[] | null, o: Partial<Usage> = {}): Pick<Usage, "plan" | "meters" | "metersAt"> =>
  ({ plan: "Claude Team", meters, metersAt: at(-10), ...o });

describe("wakeUpStep", () => {
  it("pings when no 5-hour window is open", () => {
    expect(wakeUpStep(usage([five(null), week(0.48)]), NOW, null)).toBe("ping");
  });

  it("waits while a window is open, and until 30 s past its reset", () => {
    expect(wakeUpStep(usage([five(at(3600))]), NOW, null)).toBe("wait");
    expect(wakeUpStep(usage([five(at(-20))]), NOW, null)).toBe("wait");
    expect(wakeUpStep(usage([five(at(-31))]), NOW, null)).toBe("ping");
  });

  it("looks at stale meters, or meters from before the reset, again before a ping", () => {
    expect(wakeUpStep(usage([five(at(-600))], { metersAt: at(-120) }), NOW, null)).toBe("refresh");
    expect(wakeUpStep(usage([five(null)], { metersAt: null }), NOW, null)).toBe("refresh");
    expect(wakeUpStep(usage([five(at(-40))], { metersAt: at(-60) }), NOW, null)).toBe("refresh");
    expect(wakeUpStep(usage([five(at(-40))], { metersAt: at(-20) }), NOW, null)).toBe("ping");
  });

  it("doesn't fetch while stale meters show an open window", () => {
    expect(wakeUpStep(usage([five(at(3600))], { metersAt: at(-3 * 3600) }), NOW, null)).toBe("wait");
  });

  it("stops after two sent pings opened no window, looking again every 30 min", () => {
    expect(wakeUpStep(usage([five(null)]), NOW, null, 1)).toBe("ping");
    expect(wakeUpStep(usage([five(null)]), NOW, null, 2)).toBe("stalled");
    expect(wakeUpStep(usage([five(null)], { metersAt: at(-31 * 60) }), NOW, null, 2)).toBe("refresh");
    expect(wakeUpStep(usage([five(at(600))]), NOW, null, 2)).toBe("wait");
  });

  it("pings at most every 30 min (the meter lags, a failed ping waits too)", () => {
    expect(wakeUpStep(usage([five(null)], { metersAt: at(-200) }), NOW, NOW - 5 * 60_000)).toBe("wait");
    expect(wakeUpStep(usage([five(null)]), NOW, NOW - 31 * 60_000)).toBe("ping");
  });

  it("is off for other plans, and for a Team login whose fresh meters show no 5-hour window", () => {
    expect(wakeUpStep(usage([five(null)], { plan: "Claude Max" }), NOW, null)).toBe("off");
    expect(wakeUpStep(usage([five(null)], { plan: null }), NOW, null)).toBe("off");
    expect(wakeUpStep(usage([week(0.2)]), NOW, null)).toBe("off");
    expect(wakeUpStep(usage(null, { plan: "Claude Max", metersAt: null }), NOW, null)).toBe("off");
  });

  it("looks again every 30 min when a Team login shows no 5-hour window", () => {
    expect(wakeUpStep(usage([week(0.2)], { metersAt: at(-31 * 60) }), NOW, null)).toBe("refresh");
    expect(wakeUpStep(usage(null, { metersAt: null }), NOW, null)).toBe("refresh");
  });

  it("waits while the weekly limit is spent, then pings after its reset", () => {
    expect(wakeUpStep(usage([five(null), week(1, at(3600))]), NOW, null)).toBe("wait");
    expect(wakeUpStep(usage([five(null), week(1, null)]), NOW, null)).toBe("wait");
    expect(wakeUpStep(usage([five(null), week(1, at(-60))]), NOW, null)).toBe("ping");
  });
});

describe("wakeLoop", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });
  /** A Team login whose 5-hour window ended a minute before NOW; a refresh brings meters read at that moment. */
  function login(o: { due?: boolean; usable?: () => boolean; ping?: () => Promise<void> } = {}) {
    let u = usage([five(at(-60))]);
    const meters = {
      due: vi.fn(() => o.due ?? true),
      refresh: vi.fn(async () => { u = usage([five(at(-60))], { metersAt: new Date(Date.now()).toISOString() }); }),
    };
    const ping = vi.fn(o.ping ?? (async () => {}));
    return { meters, ping, loop: wakeLoop({ name: () => "Test", usage: () => u, meters, ping, usable: o.usable }) };
  }

  it("its start counts as a ping 2 min ago; then an ended window is pinged once, on meters read again first", async () => {
    const { loop, meters, ping } = login();
    await loop.tick();
    expect(meters.refresh).not.toHaveBeenCalled();
    expect(ping).not.toHaveBeenCalled();
    vi.setSystemTime(NOW + 2 * 60_000);
    await loop.tick();
    expect(meters.due).toHaveBeenCalledWith(60_000);
    expect(meters.refresh).toHaveBeenCalledTimes(1);
    expect(ping).toHaveBeenCalledTimes(1);
    vi.setSystemTime(NOW + 3 * 60_000);
    await loop.tick();
    expect(ping).toHaveBeenCalledTimes(1); // the next one at most 30 min later
  });

  it("no refresh while the reader holds it back, no ping for a login that is gone, and a failed ping is not thrown", async () => {
    const held = login({ due: false });
    const gone = login({ usable: () => false });
    const failing = login({ ping: async () => { throw new Error("no"); } });
    vi.setSystemTime(NOW + 2 * 60_000);
    await held.loop.tick();
    expect(held.meters.due).toHaveBeenCalledTimes(1);
    expect(held.meters.refresh).not.toHaveBeenCalled();
    expect(held.ping).not.toHaveBeenCalled();

    await gone.loop.tick();
    expect(gone.meters.refresh).toHaveBeenCalledTimes(1);
    expect(gone.ping).not.toHaveBeenCalled();

    await expect(failing.loop.tick()).resolves.toBeUndefined();
    expect(failing.ping).toHaveBeenCalledTimes(1);
  });
});
