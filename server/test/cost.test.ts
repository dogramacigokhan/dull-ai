// A task's cost (d-0129): every session adds up, a resumed session's carried-over total counts once, and older tasks are
// recomputed from their logs once. Temp data dir (vitest.config.ts).
import { describe, expect, it } from "vitest";
import type { TaskEvent, TaskEventEnvelope } from "../../shared/types.ts";
import { COST_ROW_NEEDLES, costFromEvents, costStep } from "../src/cost.ts";
import { addEvent, db, draftTask, recostTasks, saveTask } from "../src/store.ts";

/** One process's results through costStep: what they add, and the chain after it. */
function run(chain: number, resumed: boolean, totals: number[]) {
  let seen: number | null = null;
  let added = 0;
  for (const total of totals) {
    const s = costStep(chain, seen, resumed, total);
    expect(s.deltaUsd).toBeGreaterThanOrEqual(0);
    added += s.deltaUsd;
    chain = seen = s.sessionCostUsd;
  }
  return { added, chain };
}

describe("costStep", () => {
  it("adds only the rise between one process's results", () => {
    expect(run(0, false, [1, 1.5, 4]).added).toBeCloseTo(4);
  });

  it("adds fresh sessions up (a context reset starts at $0)", () => {
    const a = run(0, false, [2, 5]);
    const b = run(a.chain, false, [1, 3]); // fresh: the chain doesn't count
    expect(a.added + b.added).toBeCloseTo(8);
  });

  it("counts a resumed session's carried-over total once", () => {
    const a = run(0, false, [2, 5]);
    const b = run(a.chain, true, [6, 7.5]); // the CLI carried $5 over
    expect(a.added + b.added).toBeCloseTo(7.5);
    expect(b.chain).toBe(7.5);
  });

  it("counts all of a resume that started from $0", () => {
    const a = run(0, false, [2, 5]);
    const b = run(a.chain, true, [1, 2]);
    expect(a.added + b.added).toBeCloseTo(7);
  });

  it("takes a drop within a process as a restart, never a negative delta", () => {
    expect(costStep(0, 5, false, 3)).toEqual({ deltaUsd: 3, sessionCostUsd: 3 });
    expect(costStep(4, null, true, Number.NaN)).toEqual({ deltaUsd: 0, sessionCostUsd: 0 });
  });
});

const result = (costUsd: number): TaskEvent => ({ kind: "result", ok: true, text: "", costUsd, durationMs: 1, turns: 1 });
const RESET: TaskEvent = { kind: "system", text: "Context reset · 300k → fresh session · handed over via the diary" };
/** An extension's job row (one key per job: its latest row counts). */
const job = (key: string, costUsd?: number): TaskEvent => ({ kind: "ext", ext: "alpha", type: "job", key, text: "", ...(costUsd ? { costUsd } : {}) });
const rows = (events: TaskEvent[]): TaskEventEnvelope[] => events.map((event, seq) => ({ seq, taskId: "t", at: "", event }));

describe("costFromEvents", () => {
  it("sums each segment's highest total: split at a context reset and at a drop", () => {
    const r = costFromEvents(rows([result(1), result(3), RESET, result(2), result(4), result(1.5), result(2.5)]));
    expect(r.costUsd).toBeCloseTo(3 + 4 + 2.5);
    expect(r.lastTotalUsd).toBe(2.5);
  });

  it("adds the latest row of each job; a reset after the last result leaves no total to resume", () => {
    const r = costFromEvents(rows([result(2), job("j_a"), job("j_a", 0.4), job("j_b", 0.1), RESET, { kind: "system", text: "other" }]));
    expect(r.costUsd).toBeCloseTo(2.5);
    expect(r.lastTotalUsd).toBe(0);
    expect(costFromEvents([])).toEqual({ costUsd: 0, lastTotalUsd: 0 });
  });

  it("adds extensions' rows: the latest row per ext + key, every row without a key", () => {
    const ext = (costUsd?: number, key?: string, id = "alpha"): TaskEvent => ({ kind: "ext", ext: id, type: "job", text: "x", ...(key ? { key } : {}), ...(costUsd === undefined ? {} : { costUsd }) });
    const r = costFromEvents(rows([result(2), ext(0.1, "j1"), ext(0.3, "j1"), ext(0.5, "j1", "beta"), ext(0.2), ext(0.2), ext(), ext(9, "j2"), ext(undefined, "j2")]));
    expect(r.costUsd).toBeCloseTo(2 + 0.3 + 0.5 + 0.2 + 0.2);
    expect(r.lastTotalUsd).toBe(2);
    expect(COST_ROW_NEEDLES.some((n) => JSON.stringify(ext(0.1)).includes(n))).toBe(true);
  });
});

describe("recostTasks", () => {
  it("recomputes older tasks from their logs once, never lowering a cost", () => {
    const old = (costUsd: number, sessionId: string | null) => {
      const t = draftTask("Old", "", null);
      delete t.sessionCostUsd;
      return saveTask({ ...t, costUsd, sessionId });
    };
    const split = old(3, "s2");
    const quoted: TaskEvent = { kind: "user", text: "Context reset soon?" }; // passes the line filter, splits nothing
    for (const e of [result(1), result(3), quoted, RESET, result(0.5), job("j_a", 0.25)]) addEvent(split.id, e);
    const higher = old(9, null);
    addEvent(higher.id, result(2));
    const fresh = saveTask(draftTask("New", "", null));

    expect(recostTasks()).toEqual({ checked: 2, raised: 1 });
    expect(db.tasks.find((t) => t.id === split.id)).toMatchObject({ costUsd: 3.75, sessionCostUsd: 0.5 });
    expect(db.tasks.find((t) => t.id === higher.id)).toMatchObject({ costUsd: 9, sessionCostUsd: 0 }); // no session: nothing to resume
    expect(fresh.sessionCostUsd).toBe(0);
    expect(recostTasks()).toEqual({ checked: 0, raised: 0 });
  });
});
