import type { EffortLevel, ReviewModelUsage, ReviewRun } from "@shared/types";

// Settings → Routine review → Stats: what the routine reviews of the last N days took and cost (owner, 2026-11-14:
// to decide whether reviews should run daily or less often). Pure; unit-tested in reviewStats.test.ts.

const DAY_MS = 24 * 60 * 60 * 1000;

/** A run's tokens: input + output + cache read + cache write over its models; null without usage. */
export function runTokens(run: ReviewRun): number | null {
  if (!run.usage?.length) return null;
  return run.usage.reduce(
    (sum, u) => sum + u.inputTokens + u.outputTokens + u.cacheReadTokens + u.cacheCreationTokens,
    0,
  );
}

/** A run's cost: its total, else the sum over its models; null when neither is known. */
export function runCost(run: ReviewRun): number | null {
  if (run.costUsd !== undefined) return run.costUsd;
  if (!run.usage?.length) return null;
  return run.usage.reduce((sum, u) => sum + u.costUsd, 0);
}

/** One "By model" row: a model + effort summed over the runs that used it. */
export interface ReviewModelRow extends Omit<ReviewModelUsage, "effort"> {
  /** model + effort. */
  key: string;
  effort?: EffortLevel;
  /** Runs that used this model at this effort. */
  runs: number;
}

export interface ReviewStats {
  /** Runs in the window (any status). */
  total: number;
  done: number;
  skipped: number;
  failed: number;
  running: number;
  /** The averages are over done runs that have the figure; null when none has. */
  avgMs: number | null;
  avgTokens: number | null;
  avgCostUsd: number | null;
  /** Routine versions saved per done review. */
  avgChanges: number | null;
  /** Every run in the window, failed and running ones included. */
  costUsd: number;
  /** Most expensive first. */
  byModel: ReviewModelRow[];
}

const mean = (values: (number | null | undefined)[]) => {
  const known = values.filter((v): v is number => v != null);
  return known.length ? known.reduce((a, b) => a + b, 0) / known.length : null;
};

/** The figures of the runs from the last `days` days before `now`. */
export function reviewStats(runs: readonly ReviewRun[], now: Date, days = 30): ReviewStats {
  const since = now.getTime() - days * DAY_MS;
  const recent = runs.filter((r) => Date.parse(r.at) >= since);
  const done = recent.filter((r) => r.status === "done");
  const count = (status: ReviewRun["status"]) => recent.filter((r) => r.status === status).length;

  const models = new Map<string, ReviewModelRow>();
  for (const u of recent.flatMap((r) => r.usage ?? [])) {
    const key = `${u.model}|${u.effort ?? ""}`;
    const row = models.get(key);
    if (row) {
      row.runs += 1;
      row.inputTokens += u.inputTokens;
      row.outputTokens += u.outputTokens;
      row.cacheReadTokens += u.cacheReadTokens;
      row.cacheCreationTokens += u.cacheCreationTokens;
      row.costUsd += u.costUsd;
    } else {
      models.set(key, { ...u, key, runs: 1 });
    }
  }

  return {
    total: recent.length,
    done: done.length,
    skipped: count("skipped"),
    failed: count("failed"),
    running: count("running"),
    avgMs: mean(done.map((r) => r.durationMs)),
    avgTokens: mean(done.map(runTokens)),
    avgCostUsd: mean(done.map(runCost)),
    avgChanges: mean(done.map((r) => r.changes)),
    costUsd: recent.reduce((sum, r) => sum + (runCost(r) ?? 0), 0),
    byModel: [...models.values()].toSorted((a, b) => b.costUsd - a.costUsd),
  };
}
