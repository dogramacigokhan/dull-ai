// Plan usage: each rate_limit_event updates its own window; an old usage.json (one window) migrates on load.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Usage } from "../../shared/types.ts";
import { loadUsage, mergeRateLimit } from "../src/store.ts";
import type { SDKControlGetUsageResponse } from "@anthropic-ai/claude-agent-sdk";
import { failGapMs, meterReader, toMeters } from "../src/usage.ts";

const T1 = "2026-11-13T15:00:00.000Z";
const T2 = "2026-11-13T15:05:00.000Z";
const empty = (): Usage => loadUsage({});

describe("mergeRateLimit", () => {
  it("keeps the 5-hour and weekly windows apart", () => {
    let u = mergeRateLimit(empty(), { status: "allowed", rateLimitType: "five_hour", utilization: 0.42, resetsAt: 1000 }, T1);
    u = mergeRateLimit(u, { status: "allowed_warning", rateLimitType: "seven_day", utilization: 0.96, resetsAt: 9000 }, T2);
    expect(u.windows).toEqual({
      five_hour: { status: "allowed", utilization: 0.42, resetsAt: 1000, updatedAt: T1 },
      seven_day: { status: "allowed_warning", utilization: 0.96, resetsAt: 9000, updatedAt: T2 },
    });
    // the top-level fields stay the latest event
    expect(u).toMatchObject({ status: "allowed_warning", rateLimitType: "seven_day", utilization: 0.96, resetsAt: 9000, updatedAt: T2 });
  });

  it("an event without a type updates the latest-event fields only", () => {
    const before = mergeRateLimit(empty(), { status: "allowed", rateLimitType: "five_hour", utilization: 0.4, resetsAt: 1000 }, T1);
    const u = mergeRateLimit(before, { status: "rejected" }, T2);
    expect(u.windows).toEqual(before.windows);
    expect(u).toMatchObject({ status: "rejected", rateLimitType: null, utilization: null, resetsAt: null, updatedAt: T2 });
  });

  it("keeps a window's last values for fields an event leaves out, but not utilization across a reset", () => {
    const base = mergeRateLimit(empty(), { status: "allowed", rateLimitType: "five_hour", utilization: 0.5, resetsAt: 1000 }, T1);
    expect(mergeRateLimit(base, { status: "allowed_warning", rateLimitType: "five_hour" }, T2).windows.five_hour)
      .toEqual({ status: "allowed_warning", utilization: 0.5, resetsAt: 1000, updatedAt: T2 });
    expect(mergeRateLimit(base, { status: "allowed", rateLimitType: "five_hour", resetsAt: 2000 }, T2).windows.five_hour)
      .toEqual({ status: "allowed", utilization: null, resetsAt: 2000, updatedAt: T2 });
  });

  it("a request that went through (not rejected) clears limitedUntil (and when and where it was refused); a rejected one keeps it", () => {
    const out: Usage = { ...empty(), limitedUntil: "2026-11-13T20:00:00.000Z", limitedAt: T1, limitedWindow: "seven_day" };
    expect(mergeRateLimit(out, { status: "rejected", rateLimitType: "five_hour", resetsAt: 2000 }, T2))
      .toMatchObject({ limitedUntil: out.limitedUntil, limitedAt: T1, limitedWindow: "seven_day" });
    expect(mergeRateLimit(out, { status: "allowed", rateLimitType: "five_hour" }, T2)).toMatchObject({ limitedUntil: null, limitedAt: null, limitedWindow: null });
    expect(mergeRateLimit(out, { status: "rejected" }, T2).limitedUntil).toBe(out.limitedUntil);
    expect(mergeRateLimit(out, { status: "allowed_warning", rateLimitType: "five_hour", utilization: 0.9 }, T2).limitedUntil).toBeNull();
    expect(mergeRateLimit(out, { status: "allowed" }, T2).limitedUntil).toBeNull();
    expect(mergeRateLimit(empty(), { status: "allowed" }, T2)).not.toHaveProperty("limitedUntil");
  });

  it("keeps limitedUntil while another window is still rejected until later", () => {
    const later = Date.parse(T2) / 1000 + 3600;
    const earlier = Date.parse(T2) / 1000 - 60;
    const out = (resetsAt: number | null) => ({
      ...mergeRateLimit(empty(), { status: "rejected", rateLimitType: "seven_day_opus", resetsAt: resetsAt ?? undefined }, T1),
      limitedUntil: "2026-11-13T20:00:00.000Z",
    });
    const sonnet = { status: "allowed", rateLimitType: "five_hour", utilization: 0.2 } as const;
    expect(mergeRateLimit(out(later), sonnet, T2).limitedUntil).toBe("2026-11-13T20:00:00.000Z");
    expect(mergeRateLimit(out(later), { status: "allowed" }, T2).limitedUntil).toBe("2026-11-13T20:00:00.000Z");
    expect(mergeRateLimit(out(earlier), sonnet, T2).limitedUntil).toBeNull();
    expect(mergeRateLimit(out(null), sonnet, T2).limitedUntil).toBeNull();
    expect(mergeRateLimit(out(later), { status: "allowed", rateLimitType: "seven_day_opus", resetsAt: later + 600_000 }, T2).limitedUntil).toBeNull();
  });

  it("does not mutate its input", () => {
    const base = empty();
    mergeRateLimit(base, { status: "allowed", rateLimitType: "seven_day_opus", utilization: 0.1 }, T1);
    expect(base.windows).toEqual({});
  });
});

describe("loadUsage", () => {
  it("fills defaults for a missing file", () => {
    expect(empty()).toEqual({ status: "unknown", rateLimitType: null, utilization: null, resetsAt: null, plan: null, updatedAt: null, windows: {},
      meters: null, metersAt: null, metersError: null,
    });
  });

  it("migrates a pre-S5 usage.json: its latest event seeds that window", () => {
    const u = loadUsage({ status: "allowed_warning", rateLimitType: "seven_day", utilization: 0.96, resetsAt: 9000, plan: "max", updatedAt: T1 });
    expect(u.windows).toEqual({ seven_day: { status: "allowed_warning", utilization: 0.96, resetsAt: 9000, updatedAt: T1 } });
    expect(u.plan).toBe("max");
    expect(loadUsage({ status: "unknown", rateLimitType: null, plan: "max", updatedAt: T1 }).windows).toEqual({});
  });

  it("keeps stored windows as they are", () => {
    const windows = { five_hour: { status: "allowed" as const, utilization: 0.2, resetsAt: 1000, updatedAt: T1 } };
    expect(loadUsage({ status: "allowed", rateLimitType: "seven_day", utilization: 0.9, updatedAt: T2, windows }).windows).toEqual(windows);
  });
});

describe("toMeters", () => {
  it("maps the reported windows to 0..1 and skips the ones the plan doesn't report", () => {
    expect(toMeters({
      five_hour: null,
      seven_day: { utilization: 12, resets_at: "2026-11-20T18:00:00.466159+00:00" },
      seven_day_opus: null,
      seven_day_sonnet: { utilization: null, resets_at: null },
      model_scoped: [{ display_name: "Fable", utilization: 0, resets_at: "2026-11-20T18:00:00+00:00" }],
    })).toEqual([
      { window: "seven_day", utilization: 0.12, resetsAt: "2026-11-20T18:00:00.466Z" },
      { window: "seven_day_sonnet", utilization: null, resetsAt: null },
      { window: "model", model: "Fable", utilization: 0, resetsAt: "2026-11-20T18:00:00.000Z" },
    ]);
  });

  it("adds extra usage after the per-model meters, minor units as major ones, resetting the 1st of next month (UTC)", () => {
    const extra = { is_enabled: true, monthly_limit: 10000, used_credits: 4438, utilization: 44.38, currency: "EUR", decimal_places: 2 };
    expect(toMeters({
      model_scoped: [{ display_name: "Fable", utilization: 0, resets_at: null }],
      extra_usage: extra,
    }, new Date("2026-11-22T10:00:00Z"))).toEqual([
      { window: "model", model: "Fable", utilization: 0, resetsAt: null },
      { window: "extra_usage", utilization: 0.4438, resetsAt: "2026-12-01T00:00:00.000Z",
        credits: { used: 44.38, limit: 100, currency: "EUR" } },
    ]);
    // December rolls over to January 1st; no currency, no decimal_places (2 by default)
    const plain = { is_enabled: true, monthly_limit: 10000, used_credits: 4438, utilization: 44.38 };
    expect(toMeters({ extra_usage: plain }, new Date("2026-12-31T23:30:00Z")))
      .toEqual([{ window: "extra_usage", utilization: 0.4438, resetsAt: "2027-01-01T00:00:00.000Z",
        credits: { used: 44.38, limit: 100, currency: null } }]);
  });

  it("skips extra usage when disabled or without a limit; no credits without the amount used", () => {
    const extra = { is_enabled: true, monthly_limit: 10000, used_credits: 4438, utilization: 44.38, currency: "EUR" };
    expect(toMeters({ extra_usage: null })).toEqual([]);
    expect(toMeters({ extra_usage: { ...extra, is_enabled: false } })).toEqual([]);
    const [spent] = toMeters({ extra_usage: { ...extra, is_enabled: false, used_credits: 10000 } });
    expect(spent).toMatchObject({ window: "extra_usage", utilization: 1, credits: { used: 100, limit: 100, currency: "EUR" } });
    expect(toMeters({ extra_usage: { ...extra, monthly_limit: null } })).toEqual([]);
    const [m] = toMeters({ extra_usage: { ...extra, used_credits: null, utilization: 50 } }, new Date("2026-11-22T10:00:00Z"));
    expect(m).toEqual({ window: "extra_usage", utilization: 0.5, resetsAt: "2026-12-01T00:00:00.000Z" });
  });

  it("gives no meters when the call has no rate limits", () => {
    expect(toMeters(null)).toEqual([]);
    expect(toMeters({})).toEqual([]);
  });
});

describe("failGapMs", () => {
  it("adds no gap without failures, then 10, 20 and at most 30 minutes", () => {
    expect([0, 1, 2, 3, 6].map((n) => failGapMs(n) / 60_000)).toEqual([0, 10, 20, 30, 30]);
  });
});

describe("meterReader", () => {
  const T0 = Date.parse(T1);
  const RESETS = "2026-11-13T20:00:00.000Z";
  const figures = (pct: number) => ({ rate_limits_available: true, rate_limits: { five_hour: { utilization: pct, resets_at: RESETS } } }) as unknown as SDKControlGetUsageResponse;
  const noFigures = { rate_limits_available: true, rate_limits: null } as unknown as SDKControlGetUsageResponse;
  function reader(read: () => Promise<SDKControlGetUsageResponse>) {
    const saved: Partial<Usage>[] = [];
    const onRead = vi.fn();
    return { saved, onRead, r: meterReader({ read, save: (u) => saved.push(u), name: () => "Test", onRead }) };
  }
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("callers at once share one fetch; a read saves the meters with the read's start and runs onRead", async () => {
    let answer!: (v: SDKControlGetUsageResponse) => void;
    const read = vi.fn(() => new Promise<SDKControlGetUsageResponse>((r) => (answer = r)));
    const { r, saved, onRead } = reader(read);
    expect(r.lastAttempt()).toBe(0);
    expect(r.due(60_000)).toBe(true);
    const first = r.refresh();
    expect(r.refresh()).toBe(first);
    expect(read).toHaveBeenCalledTimes(1);
    vi.setSystemTime(T0 + 1000);
    answer(figures(42));
    await first;
    expect(saved).toEqual([{ meters: [{ window: "five_hour", utilization: 0.42, resetsAt: RESETS }], metersAt: T1, metersError: null }]);
    expect(onRead).toHaveBeenCalledTimes(1);
    expect(r.lastAttempt()).toBe(T0);
    expect(r.due(60_000)).toBe(false);
    const again = r.refresh(); // asked for: not held back by the gap
    expect(again).not.toBe(first);
    expect(read).toHaveBeenCalledTimes(2);
    answer(figures(43));
    await again;
    expect(saved).toHaveLength(2);
  });

  it("an answer without figures (claude.ai's 429) is a failed read: the last meters stay and the routine reads wait 10, then 20 min", async () => {
    const read = vi.fn(async () => noFigures);
    const { r, saved, onRead } = reader(read);
    await r.refresh();
    expect(saved).toEqual([{ metersError: expect.stringContaining("claude.ai sent no figures") }]);
    expect(onRead).not.toHaveBeenCalled();
    expect(r.nextReadAt(60_000)).toBe(T0 + 10 * 60_000);
    vi.setSystemTime(T0 + 10 * 60_000 - 1);
    expect(r.due(60_000)).toBe(false);
    vi.setSystemTime(T0 + 10 * 60_000);
    expect(r.due(60_000)).toBe(true);
    await r.refresh();
    expect(r.nextReadAt(60_000)).toBe(T0 + 30 * 60_000);

    read.mockResolvedValueOnce(figures(10));
    await r.refresh();
    expect(r.nextReadAt(60_000)).toBe(T0 + 11 * 60_000); // a good read ends the backoff
    expect(onRead).toHaveBeenCalledTimes(1);

    read.mockRejectedValueOnce(new Error("boom\nsecond line"));
    await r.refresh();
    expect(saved.at(-1)).toEqual({ metersError: "Couldn't fetch plan usage: boom second line" });
  });

  it("a login without plan limits has no meters, and that is not a failure", async () => {
    const { r, saved, onRead } = reader(async () => ({ rate_limits_available: false }) as unknown as SDKControlGetUsageResponse);
    await r.refresh();
    expect(saved).toEqual([{ meters: [], metersAt: T1, metersError: "Plan limits not available for this login" }]);
    expect(onRead).not.toHaveBeenCalled();
    expect(r.nextReadAt(60_000)).toBe(T0 + 60_000);
  });

  it("after rate_limit_events: one read once a minute has passed since the last try, only if still wanted; each reader keeps its own", async () => {
    const read = vi.fn(async () => figures(5));
    const { r } = reader(read);
    const other = reader(vi.fn(async () => noFigures));
    await r.refresh();
    await other.r.refresh();
    expect(r.due(60_000)).toBe(false);
    let wanted = true;
    r.readAfterEvent(() => wanted);
    r.readAfterEvent(() => wanted);
    await vi.advanceTimersByTimeAsync(59_000);
    expect(read).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(read).toHaveBeenCalledTimes(2);
    expect(other.r.due(60_000)).toBe(false); // its failed read holds it back for 10 min; the first reader's reads don't count
    wanted = false;
    r.readAfterEvent(() => wanted);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(read).toHaveBeenCalledTimes(2);
  });
});
