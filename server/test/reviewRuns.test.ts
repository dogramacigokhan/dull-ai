// Routine review stats (reviewRuns.ts): per-turn usage from the SDK's cumulative totals, finishing runs, the cap, boot cleanup.
import { describe, expect, it } from "vitest";
import type { ReviewRun, Routine } from "../../shared/types.ts";
import { db } from "../src/store.ts";
import {
  agentVersions, answered, failedRuns, finishedRun, finishRun, initReviewRuns, INTERRUPTED, KEEP_RUNS, resultTook, usageDelta, usageTotals, withRun,
  addRun, type UsageTotals,
} from "../src/reviewRuns.ts";

const t = (inputTokens: number, outputTokens: number, cacheReadInputTokens: number, cacheCreationInputTokens: number, costUSD: number) =>
  ({ inputTokens, outputTokens, cacheReadInputTokens, cacheCreationInputTokens, costUSD });

describe("usageDelta", () => {
  it("is the cumulative totals minus the totals before the turn; effort only on the session's main model", () => {
    const before: UsageTotals = { "claude-opus-5-5": t(100, 50, 1000, 200, 0.5), "claude-haiku-5-5": t(10, 5, 0, 0, 0.01) };
    const after: UsageTotals = { "claude-opus-5-5": t(130, 80, 3000, 260, 0.75), "claude-haiku-5-5": t(10, 5, 0, 0, 0.01), "claude-sonnet-5": t(7, 3, 0, 0, 0.002) };
    expect(usageDelta(after, before, { model: "claude-opus-5-5", effort: "xhigh" })).toEqual([
      { model: "claude-opus-5-5", effort: "xhigh", inputTokens: 30, outputTokens: 30, cacheReadTokens: 2000, cacheCreationTokens: 60, costUsd: 0.25 },
      // haiku unchanged: left out; sonnet new this turn: all of it, no effort
      { model: "claude-sonnet-5", inputTokens: 7, outputTokens: 3, cacheReadTokens: 0, cacheCreationTokens: 0, costUsd: 0.002 },
    ]);
  });

  it("a fresh session (no baseline) counts everything; a model below its baseline (reset) counts its current total", () => {
    const now: UsageTotals = { "claude-opus-5-5": t(5, 4, 3, 2, 0.1) };
    expect(usageDelta(now, {})[0]).toMatchObject({ inputTokens: 5, costUsd: 0.1 });
    expect(usageDelta(now, { "claude-opus-5-5": t(50, 1, 1, 1, 1) })[0]).toMatchObject({ inputTokens: 5, outputTokens: 4, costUsd: 0.1 });
  });

  it("follows the verified SDK behaviour: totals cumulative per query(), a resume continues from the saved totals", () => {
    // Figures from the Haiku experiment (docs/HANDOFF.md §5): turns 3 and 4 of a session, then the resumed session's first turn.
    const t3 = usageTotals({ "claude-haiku-5-5": { inputTokens: 6, outputTokens: 11, cacheReadInputTokens: 135414, cacheCreationInputTokens: 0, costUSD: 0.00136024, contextWindow: 1000000 } as never });
    const t4 = usageTotals({ "claude-haiku-5-5": { inputTokens: 1176, outputTokens: 27, cacheReadInputTokens: 202867, cacheCreationInputTokens: 0, costUSD: 0.00215977 } as never });
    const resumed = usageTotals({ "claude-haiku-5-5": { inputTokens: 1178, outputTokens: 31, cacheReadInputTokens: 205377, cacheCreationInputTokens: 0, costUSD: 0.00218707 } as never });
    expect(t3["claude-haiku-5-5"]).not.toHaveProperty("contextWindow");
    expect(usageDelta(t4, t3)[0]).toMatchObject({ inputTokens: 1170, outputTokens: 16, cacheReadTokens: 67453, costUsd: 0.0008 });
    expect(usageDelta(resumed, t4)[0]).toMatchObject({ inputTokens: 2, outputTokens: 4, cacheReadTokens: 2510, costUsd: 0.000027 });
  });
});

describe("answered", () => {
  const sent = [{ uuid: "a", runIds: [] }, { uuid: "b", runIds: ["rv_1"] }, { uuid: "c", runIds: [] }];
  it("takes the messages whose uuids the result echoes (several when sends coalesced), else the oldest", () => {
    expect(answered(sent, { user_message_uuid: "c", user_message_uuids: ["b", "c"] })).toEqual([[sent[1], sent[2]], [sent[0]]]);
    expect(answered(sent, { user_message_uuid: "a" })).toEqual([[sent[0]], [sent[1], sent[2]]]);
    expect(answered(sent, {})).toEqual([[sent[0]], [sent[1], sent[2]]]);
    expect(answered(sent, { user_message_uuids: ["zz"] })).toEqual([[], sent]); // a turn we didn't send (e.g. a re-run)
  });

  it("with no uuids, never takes an oldest message the CLI still reports queued (a turn the CLI started itself)", () => {
    const queued = [{ uuid: "a", queued: true }, { uuid: "b" }];
    expect(answered(queued, {})).toEqual([[], queued]);
    const started = [{ uuid: "a", queued: false }, { uuid: "b", queued: true }];
    expect(answered(started, {})).toEqual([[started[0]], [started[1]]]);
  });
});

describe("resultTook (d-0161)", () => {
  type In = { uuid: string; queued?: boolean; seqs?: number[]; echoed?: boolean };
  const ok = (num_turns: number, ids?: string[]) => ({ subtype: "success", num_turns, ...(ids ? { user_message_uuids: ids } : {}) });

  it("a result whose model ran: as answered", () => {
    const sent: In[] = [{ uuid: "h" }, { uuid: "w", seqs: [7] }, { uuid: "x", seqs: [8] }];
    expect(resultTook(sent, ok(3, ["h", "w"]))).toEqual([[sent[0], sent[1]], [sent[2]]]);
  });

  it("a successful one whose model never ran keeps the owner's inputs it took, marked; housekeeping ones go", () => {
    const sent: In[] = [{ uuid: "h" }, { uuid: "w", seqs: [7], queued: true }, { uuid: "x", seqs: [8] }];
    const [took, rest] = resultTook(sent, ok(0, ["h", "w"]));
    expect(took).toEqual([sent[0]]);
    expect(rest).toEqual([sent[1], sent[2]]);
    expect(sent[1]).toMatchObject({ echoed: true, queued: false });
    expect(sent[2].echoed).toBeUndefined();
    // the FIFO fallback (no uuids) too
    const one: In[] = [{ uuid: "w", seqs: [7] }];
    expect(resultTook(one, ok(0))).toEqual([[], one]);
  });

  it("the next result that ran takes the marked ones whether it echoes them again or not; an error result too", () => {
    const sent: In[] = [{ uuid: "w", seqs: [7], echoed: true }, { uuid: "x", seqs: [8] }];
    expect(resultTook(sent, ok(2, ["x"]))).toEqual([sent, []]);
    expect(resultTook(sent, ok(2, ["zz"]))).toEqual([[sent[0]], [sent[1]]]);
    expect(resultTook(sent, { subtype: "error_during_execution", num_turns: 0, user_message_uuids: ["x"] })).toEqual([sent, []]);
    // another turn that never ran keeps holding it
    expect(resultTook(sent, ok(0, ["w"]))).toEqual([[], sent]);
  });
});

const routine = (extra: Partial<Routine>): Routine => ({
  id: "r", name: "r", category: "quick", whenToUse: "", steps: [], guidelines: "", projectKinds: [], tags: [], version: 1, history: [],
  stats: { runs: 0, done: 0, failed: 0 }, archived: false, createdAt: "", updatedAt: "", ...extra,
});
const RA = { by: "agent" as const, agentId: "dull" };

describe("agentVersions + finishedRun", () => {
  it("counts the Dull agent's versions in (from, to], current and history", () => {
    const routines = [
      routine({ version: 3, versionAt: "2026-11-14T04:05:00.000Z", versionAuthor: RA, history: [
        { version: 2, author: RA, whenToUse: "", steps: [], guidelines: "", note: "", at: "2026-11-14T04:02:00.000Z" },
        { version: 1, author: RA, whenToUse: "", steps: [], guidelines: "", note: "", at: "2026-11-13T04:02:00.000Z" }, // before
      ] }),
      routine({ version: 2, versionAt: "2026-11-14T04:03:00.000Z", versionAuthor: { by: "agent", agentId: "task:t1", taskId: "t1" } }), // a coordinator
      routine({ version: 4, versionAt: "2026-11-14T05:00:00.000Z", versionAuthor: RA }), // after
    ];
    expect(agentVersions(routines, "2026-11-14T04:00:00.000Z", "2026-11-14T04:10:00.000Z")).toBe(2);
  });

  it("done: duration, turns, model, effort, usage, summed cost, changes; failed: the error, clipped", () => {
    const run: ReviewRun = { id: "rv_1", at: "2026-11-14T04:00:00.000Z", asked: false, status: "running", routines: 3 };
    const usage = [
      { model: "claude-opus-5-5", effort: "xhigh" as const, inputTokens: 1, outputTokens: 2, cacheReadTokens: 3, cacheCreationTokens: 4, costUsd: 0.1 },
      { model: "claude-haiku-5-5", inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheCreationTokens: 0, costUsd: 0.2 },
    ];
    const end = { ok: true, at: "2026-11-14T04:03:00.000Z", durationMs: 95_000, turns: 12, model: "claude-opus-5-5", effort: "xhigh" as const, usage, changes: 2 };
    expect(finishedRun(run, end)).toEqual({
      ...run, status: "done", finishedAt: end.at, durationMs: 95_000, turns: 12, model: "claude-opus-5-5", effort: "xhigh", usage, costUsd: 0.3, changes: 2,
    });
    const failed = finishedRun(run, { ...end, ok: false, error: `boom ${"x".repeat(400)}` });
    expect(failed).toMatchObject({ status: "failed" });
    expect(failed.error).toHaveLength(300);
  });
});

describe("stored runs", () => {
  const run = (id: string, status: ReviewRun["status"] = "done"): ReviewRun => ({ id, at: "2026-11-14T04:00:00.000Z", asked: false, status, routines: 0 });

  it("keeps the newest 365, replaces a finished run in place", () => {
    let runs: ReviewRun[] = [];
    for (let i = 0; i < KEEP_RUNS + 5; i++) runs = withRun(runs, run(`rv_${i}`));
    expect(runs).toHaveLength(KEEP_RUNS);
    expect(runs[0].id).toBe(`rv_${KEEP_RUNS + 4}`);
    runs = withRun(runs, { ...run("rv_100"), changes: 7 });
    expect(runs).toHaveLength(KEEP_RUNS);
    expect(runs.find((r) => r.id === "rv_100")?.changes).toBe(7);
    expect(runs.findIndex((r) => r.id === "rv_100")).toBe(KEEP_RUNS + 4 - 100);
  });

  it("failedRuns: only running ones (those named, or all)", () => {
    const runs = [run("a", "running"), run("b", "done"), run("c", "running")];
    expect(failedRuns(runs, "gone", "2026-11-14T05:00:00.000Z", ["c"]).map((r) => r.status)).toEqual(["running", "done", "failed"]);
    expect(failedRuns(runs, "gone", "2026-11-14T05:00:00.000Z").map((r) => r.status)).toEqual(["failed", "done", "failed"]);
  });

  it("boot: runs still running fail as interrupted; finishRun counts the agent's versions since the run", () => {
    db.reviewRuns = [run("rv_old", "running"), run("rv_ok")];
    initReviewRuns();
    expect(db.reviewRuns[0]).toMatchObject({ id: "rv_old", status: "failed", error: INTERRUPTED });
    expect(db.reviewRuns[1].status).toBe("done");

    const r = addRun({ at: new Date(Date.now() - 60_000).toISOString(), asked: true, status: "running", routines: 1 });
    db.routines.push(routine({ id: "rv-routine", version: 2, versionAt: new Date(Date.now() - 1000).toISOString(), versionAuthor: RA }));
    finishRun(r.id, { ok: true, at: new Date().toISOString(), durationMs: 1000, turns: 2, usage: [] });
    expect(db.reviewRuns[0]).toMatchObject({ id: r.id, status: "done", changes: 1, costUsd: 0, turns: 2 });
    finishRun(r.id, { ok: false, at: new Date().toISOString(), durationMs: 1, turns: 1, usage: [] }); // finished once only
    expect(db.reviewRuns[0].status).toBe("done");
  });
});
