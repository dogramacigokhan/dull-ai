import type { Usage, UsageMeter, UsageWindow } from "@shared/types";
import { describe, expect, it } from "vitest";
import { paceHint, resetDate, usageRows, usageTone, windowElapsed } from "./usage";

const NOW = new Date("2026-11-13T14:00:00.000Z");
const AT = "2026-11-13T13:00:00.000Z";
const IN_2H = NOW.getTime() / 1000 + 7200;

const win = (over: Partial<UsageWindow> = {}): UsageWindow => ({
  status: "allowed",
  utilization: 0.42,
  resetsAt: IN_2H,
  updatedAt: AT,
  ...over,
});
const usage = (windows: Usage["windows"]): Usage => ({
  status: "allowed",
  rateLimitType: null,
  utilization: null,
  resetsAt: null,
  plan: "max",
  updatedAt: AT,
  windows,
  meters: null,
  metersAt: null,
  metersError: null,
});
const withMeters = (meters: UsageMeter[]): Usage => ({ ...usage({}), meters, metersAt: AT });
const IN_2H_ISO = new Date(IN_2H * 1000).toISOString();

describe("usageRows", () => {
  it("always shows the 5-hour and weekly rows, with no data yet when absent", () => {
    expect(usageRows(usage({}), NOW)).toEqual([
      {
        key: "five_hour",
        label: "5-hour window",
        compact: false,
        state: "none",
        fraction: null,
        resetsAt: null,
        pace: null,
        tone: "neutral",
      },
      {
        key: "seven_day",
        label: "Weekly",
        compact: false,
        state: "none",
        fraction: null,
        resetsAt: null,
        pace: null,
        tone: "neutral",
      },
    ]);
  });

  it("shows each window's figure and reset time, compact per-model rows only once reported", () => {
    const rows = usageRows(usage({ seven_day_opus: win({ utilization: 0.3 }), five_hour: win() }), NOW);
    expect(rows.map((r) => [r.key, r.compact, r.state, r.fraction])).toEqual([
      ["five_hour", false, "live", 0.42],
      ["seven_day", false, "none", null],
      ["seven_day_opus", true, "live", 0.3],
    ]);
    expect(rows[0]?.resetsAt?.getTime()).toBe(IN_2H * 1000);
  });

  it("colours against the pace, a warning at least amber, rejected red, overage by absolute usage", () => {
    const rows = usageRows(
      usage({
        five_hour: win({ utilization: 0.3 }), // 2h of 5 left: 60% gone
        seven_day: win({ utilization: 0.8 }), // 2h of the week left
        seven_day_opus: win({ status: "allowed_warning", utilization: 0.5 }),
        seven_day_sonnet: win({ status: "rejected", utilization: 0.2 }),
        overage: win({ utilization: 0.85 }),
      }),
      NOW,
    );
    expect(rows.map((r) => r.tone)).toEqual(["green", "green", "amber", "red", "amber"]);
    expect(rows[0]?.pace).toEqual({ elapsed: 0.6, of: "the 5 hours" });
    expect(rows[4]?.pace).toBeNull();
  });

  it("drops the old figure once the reset time has passed", () => {
    const [row] = usageRows(
      usage({ five_hour: win({ status: "rejected", utilization: 1, resetsAt: NOW.getTime() / 1000 - 60 }) }),
      NOW,
    );
    expect(row).toMatchObject({ state: "reset", fraction: null, pace: null, tone: "neutral" });
  });

  it("tolerates a pre-S5 server without windows", () => {
    const old = { ...usage({}), windows: undefined } as unknown as Usage;
    expect(usageRows(old, NOW).map((r) => r.state)).toEqual(["none", "none"]);
  });
});

describe("usageRows from meters", () => {
  it("shows only the reported meters, per-model ones as compact rows", () => {
    const rows = usageRows(
      withMeters([
        { window: "seven_day", utilization: 0.12, resetsAt: IN_2H_ISO },
        { window: "model", model: "Fable", utilization: 0, resetsAt: IN_2H_ISO },
      ]),
      NOW,
    );
    expect(rows.map((r) => [r.key, r.label, r.compact, r.state, r.fraction])).toEqual([
      ["seven_day", "Weekly", false, "live", 0.12],
      ["model:Fable", "Weekly · Fable", true, "live", 0],
    ]);
    expect(rows[0]?.resetsAt?.getTime()).toBe(IN_2H * 1000);
    // reset times round to the minute (the usage call sends 17:59:59.550 for 18:00)
    const early = new Date(IN_2H * 1000 - 450).toISOString();
    const [row] = usageRows(withMeters([{ window: "seven_day", utilization: 0, resetsAt: early }]), NOW);
    expect(row?.resetsAt?.getTime()).toBe(IN_2H * 1000);
    // the windows don't add rows once meters arrived
    expect(usageRows({ ...withMeters([]), windows: { five_hour: win() } }, NOW)).toEqual([]);
    // ...unless there are none and the usage call fails: the windows stand in
    const failing = { ...withMeters([]), windows: { seven_day: win({ utilization: 0.99 }) }, metersError: "429" };
    expect(usageRows(failing, NOW).map((r) => [r.key, r.state, r.fraction])).toEqual([
      ["five_hour", "none", null],
      ["seven_day", "live", 0.99],
    ]);
  });

  it("puts the caret at the share of the week gone and colours against it; no pace without a reset time", () => {
    const inDays = (d: number) => new Date(NOW.getTime() + d * 86_400_000).toISOString();
    const meter = (utilization: number, resetsAt: string | null): UsageMeter => ({
      window: "seven_day_opus",
      utilization,
      resetsAt,
    });
    const rows = usageRows(
      withMeters([
        meter(0.13, inDays(6.5)), // 1/14 of the week gone: ahead
        meter(0.79, null),
        meter(1, inDays(-1 / 1440)),
      ]),
      NOW,
    );
    expect(rows[0]?.pace?.elapsed).toBeCloseTo(1 / 14);
    expect(rows.map((r) => [r.tone, r.pace === null])).toEqual([
      ["red", false],
      ["neutral", true],
      ["neutral", true],
    ]);
    expect(rows[2]).toMatchObject({ state: "reset", fraction: null });
    expect(paceHint(rows[0]!)).toBe("Ahead of pace · 7% of the week gone");
    expect(paceHint(rows[1]!)).toBeUndefined();
  });
});

describe("usageRows: the usage credit", () => {
  const credit = (utilization: number, resetsAt: string): UsageMeter => ({
    window: "extra_usage",
    utilization,
    resetsAt,
    credits: { used: Math.round(utilization * 10_000) / 100, limit: 100, currency: "EUR" },
  });

  it("is a compact row with its credits, the caret at the share of the month gone", () => {
    // Nov 1 → Dec 1 (UTC), 12 days 14 h in
    const rows = usageRows(
      withMeters([credit(0.4438, "2026-12-01T00:00:00.000Z"), credit(0.2, "2026-12-01T00:00:00.000Z")]),
      NOW,
    );
    expect(rows[0]).toMatchObject({
      key: "extra_usage",
      label: "Usage credit",
      compact: true,
      state: "live",
      fraction: 0.4438,
      credits: { used: 44.38, limit: 100, currency: "EUR" },
      pace: { of: "the month" },
    });
    expect(rows[0]?.pace?.elapsed).toBeCloseTo(302 / 720);
    expect(rows.map((r) => r.tone)).toEqual(["red", "green"]);
    expect(paceHint(rows[0]!)).toBe("Ahead of pace · 42% of the month gone");
  });

  it("paces December by its 31 days and drops the credits once the month reset", () => {
    const [dec] = usageRows(
      withMeters([credit(0.1, "2027-01-01T00:00:00.000Z")]),
      new Date("2026-12-16T12:00:00.000Z"),
    );
    expect(dec?.pace?.elapsed).toBeCloseTo(0.5);
    const [old] = usageRows(withMeters([credit(0.9, "2026-11-01T00:00:00.000Z")]), NOW);
    expect(old).toMatchObject({ state: "reset", fraction: null, pace: null });
    expect(old?.credits).toBeUndefined();
  });
});

describe("windowElapsed", () => {
  it("is 1 − time left / window length, clamped 0..1", () => {
    const week = 7 * 86_400_000;
    const at = (msFromNow: number) => new Date(NOW.getTime() + msFromNow);
    expect(windowElapsed(week, at(2 * 86_400_000), NOW)).toBeCloseTo(5 / 7);
    expect(windowElapsed(week, at(week + 60_000), NOW)).toBe(0);
    expect(windowElapsed(week, at(-60_000), NOW)).toBe(1);
  });
});

describe("usageTone", () => {
  it("with a pace: red ahead of it or at 100%, amber within 10 points under it, green otherwise", () => {
    expect(usageTone(0.5, 0.4)).toBe("red");
    expect(usageTone(1, 1)).toBe("red");
    expect(usageTone(0.4, 0.4)).toBe("amber");
    expect(usageTone(0.31, 0.4)).toBe("amber");
    expect(usageTone(0.29, 0.4)).toBe("green");
    expect(usageTone(0, 0.05)).toBe("green"); // nothing used yet
  });

  it("without a pace: red at 100%, amber from 80%; unknown usage is neutral", () => {
    expect(usageTone(1, null)).toBe("red");
    expect(usageTone(0.8, null)).toBe("amber");
    expect(usageTone(0.79, null)).toBe("neutral");
    expect(usageTone(null, 0.5)).toBe("neutral");
  });
});

describe("resetDate", () => {
  it("reads Unix seconds or milliseconds", () => {
    expect(resetDate(1_763_042_400)?.getTime()).toBe(1_763_042_400_000);
    expect(resetDate(1_763_042_400_000)?.getTime()).toBe(1_763_042_400_000);
    expect(resetDate(null)).toBeNull();
  });
});
