import type { ReviewModelUsage, ReviewRun } from "@shared/types";
import { describe, expect, it } from "vitest";
import { usageModelName } from "@/lib/models";
import { reviewStats, runCost, runTokens } from "./reviewStats";

const NOW = new Date("2026-11-14T12:00:00.000Z");
const daysAgo = (d: number) => new Date(NOW.getTime() - d * 86_400_000).toISOString();

const use = (model: string, costUsd: number, over: Partial<ReviewModelUsage> = {}): ReviewModelUsage => ({
  model,
  inputTokens: 100,
  outputTokens: 50,
  cacheReadTokens: 1000,
  cacheCreationTokens: 200,
  costUsd,
  ...over,
});

let n = 0;
const run = (over: Partial<ReviewRun>): ReviewRun => ({
  id: `r${++n}`,
  at: daysAgo(1),
  asked: false,
  status: "done",
  routines: 3,
  ...over,
});

describe("review stats", () => {
  it("counts a run's tokens with the cache and takes its total cost, else the sum over models", () => {
    const r = run({ usage: [use("claude-opus-5-5", 1, { effort: "xhigh" }), use("claude-haiku-4-5", 0.25)] });
    expect(runTokens(r)).toBe(2 * 1350);
    expect(runCost(r)).toBe(1.25);
    expect(runCost({ ...r, costUsd: 2 })).toBe(2);
    expect(runTokens(run({ status: "skipped" }))).toBeNull();
    expect(runCost(run({ status: "skipped" }))).toBeNull();
  });

  it("keeps the last 30 days, averages done runs only and sums the cost of every run", () => {
    const runs = [
      run({ status: "running", at: daysAgo(0), usage: [use("claude-opus-5-5", 0.5, { effort: "xhigh" })] }),
      run({
        durationMs: 60_000,
        changes: 2,
        usage: [use("claude-opus-5-5", 1, { effort: "xhigh" }), use("claude-haiku-4-5", 0.2)],
      }),
      run({ durationMs: 180_000, changes: 0, usage: [use("claude-opus-5-5", 3, { effort: "xhigh" })] }),
      run({ status: "skipped", routines: 0 }),
      run({ status: "failed", error: "boom", costUsd: 0.3 }),
      run({ durationMs: 999_000, changes: 9, costUsd: 99, at: daysAgo(31) }),
    ];
    const s = reviewStats(runs, NOW);
    expect(s).toMatchObject({ total: 5, done: 2, skipped: 1, failed: 1, running: 1 });
    expect(s.avgMs).toBe(120_000);
    expect(s.avgChanges).toBe(1);
    expect(s.avgTokens).toBe((2 * 1350 + 1350) / 2);
    expect(s.avgCostUsd).toBeCloseTo(2.1);
    expect(s.costUsd).toBeCloseTo(0.5 + 1.2 + 3 + 0.3);
    expect(reviewStats(runs, NOW, 7).total).toBe(5);
    expect(reviewStats([], NOW)).toMatchObject({ total: 0, avgMs: null, avgTokens: null, costUsd: 0 });
  });

  it("groups usage by model and effort, most expensive first", () => {
    const runs = [
      run({ usage: [use("claude-opus-5-5", 1, { effort: "xhigh" }), use("claude-haiku-4-5", 0.2)] }),
      run({ usage: [use("claude-opus-5-5", 2, { effort: "xhigh" }), use("claude-haiku-4-5", 0.1)] }),
      run({ usage: [use("claude-opus-5-5", 0.4, { effort: "high" })] }),
    ];
    const rows = reviewStats(runs, NOW).byModel;
    expect(rows.map((r) => [r.model, r.effort, r.runs])).toEqual([
      ["claude-opus-5-5", "xhigh", 2],
      ["claude-opus-5-5", "high", 1],
      ["claude-haiku-4-5", undefined, 2],
    ]);
    expect(rows[0]).toMatchObject({ inputTokens: 200, cacheReadTokens: 2000, costUsd: 3 });
  });

  it("names models from their ids", () => {
    expect(usageModelName("claude-opus-5-5", [])).toBe("Opus 5.5");
    expect(usageModelName("claude-haiku-4-5-20251001", [])).toBe("Haiku 4.5");
    expect(usageModelName("claude-sonnet-4-20250514", [])).toBe("Sonnet 4");
    expect(usageModelName("opus", [])).toBe("Opus");
  });
});
