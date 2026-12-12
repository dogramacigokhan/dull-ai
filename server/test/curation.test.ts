// The daily routine review (curation.ts): when it is due, what the Dull agent is told, and the run itself.
import { describe, expect, it } from "vitest";
import type { Routine, StepState, Task } from "../../shared/types.ts";
import { db } from "../src/store.ts";
import { reviewDue, reviewInstructions, reviewMessage, reviewNote, runReview } from "../src/curation.ts";

const local = (d: number, h: number, m = 0) => new Date(2026, 10, d, h, m); // Nov 2026, local time
const on = { enabled: true, at: "04:00" };

describe("reviewDue", () => {
  it("is due once the day's time has passed since the last review", () => {
    const last = local(13, 4); // yesterday's review
    expect(reviewDue(on, local(14, 3, 59), last)).toBe(false);
    expect(reviewDue(on, local(14, 4, 0), last)).toBe(true);
    expect(reviewDue(on, local(14, 4, 1), local(14, 4))).toBe(false); // today's already ran
    expect(reviewDue(on, local(14, 23, 0), local(14, 4, 0).toISOString())).toBe(false);
  });

  it("works across midnight", () => {
    const late = { enabled: true, at: "23:30" };
    expect(reviewDue(late, local(15, 0, 10), local(14, 23, 0))).toBe(true); // yesterday's 23:30 came after it
    expect(reviewDue(late, local(15, 0, 10), local(14, 23, 31))).toBe(false);
  });

  it("never when disabled; since = the boot when there was no review: a fresh install waits for its time", () => {
    expect(reviewDue({ ...on, enabled: false }, local(14, 5), local(10, 4))).toBe(false);
    const boot = local(14, 10);
    expect(reviewDue(on, local(14, 12), boot)).toBe(false);
    expect(reviewDue(on, local(15, 4), boot)).toBe(true);
  });
});

// ---------- reviewNote ----------
const SINCE = "2026-11-13T04:00:00.000Z";
const state = (stepId: string, status: StepState["status"], script?: StepState["script"]): StepState => ({ stepId, status, ...(script ? { script } : {}) });
const run = (outcome: "ok" | "failed" | "timeout", exitCode: number | null) => ({ outcome, exitCode, durationMs: 1000, at: SINCE });
function task(id: string, status: Task["status"], finishedAt: string | null, steps: StepState[], routineId = "release", baseVersion = 3): Task {
  return {
    id, title: `Task ${id}`, status, finishedAt, steps,
    routine: { routineId, name: routineId, whenToUse: "", baseVersion, modified: false, custom: false, guidelines: "", steps: [
      { id: "s1", title: "Build", detail: "", script: { run: "npm run build" } }, { id: "s2", title: "Upload", detail: "" },
    ] },
  } as Task;
}
function routine(id: string, extra: Partial<Routine> = {}): Routine {
  return {
    id, name: id, category: "quick", whenToUse: "", steps: [], guidelines: "", projectKinds: [], tags: [], version: 1, history: [],
    stats: { runs: 0, done: 0, failed: 0 }, archived: false, createdAt: SINCE, updatedAt: "2026-11-14T03:00:00.000Z", ...extra,
  };
}

describe("reviewNote", () => {
  it("is null when nothing was used or changed since", () => {
    const old = task("t_old", "done", "2026-11-12T10:00:00.000Z", []);
    const running = task("t_run", "running", null, []);
    // A version from before versionAt: updatedAt moves with every run, so it isn't a change.
    expect(reviewNote({ tasks: [old, running], routines: [routine("release", { version: 3 })] }, SINCE)).toBeNull();
  });

  it("groups the runs since by routine version with failed steps and script fallbacks, and lists new versions by author", () => {
    const after = "2026-11-13T12:00:00.000Z";
    const tasks = [
      task("t_a", "done", after, [state("s1", "done", run("ok", 0)), state("s2", "done")]),
      task("t_b", "review", after, [state("s1", "done", run("failed", 1)), state("s2", "failed")]),
      task("t_c", "failed", after, [state("s1", "failed", run("failed", 1)), state("s2", "pending")]),
      task("t_d", "done", after, [state("s1", "done", run("timeout", null))], "release", 4),
      task("t_old", "failed", "2026-11-12T10:00:00.000Z", [state("s2", "failed")]),
    ];
    const routines = [
      routine("release", {
        version: 5, tags: ["mobile", "app-store"], versionAt: "2026-11-13T20:00:00.000Z", versionNote: "Build is a script", versionAuthor: { by: "agent", agentId: "task:t_a", taskId: "t_a" },
        history: [
          { version: 4, author: { by: "owner" }, whenToUse: "", steps: [], guidelines: "", note: "Edited", at: "2026-11-13T08:00:00.000Z" },
          { version: 3, whenToUse: "", steps: [], guidelines: "", note: "Old", at: "2026-11-01T08:00:00.000Z" },
        ],
      }),
      routine("verify", { versionAt: "2026-11-01T00:00:00.000Z" }),
      routine("lint", { versionAt: "2026-11-13T09:00:00.000Z", versionNote: "New" }),
    ];
    const note = reviewNote({ tasks, routines }, SINCE)!;
    expect(note).toContain(`Since ${SINCE}:`);
    expect(note).toContain('- release (release) v3: 3 runs (1 done, 1 review, 1 failed) · failed steps: s2 "Upload", s1 "Build" · ' +
      'script fallbacks: s1 "Build" (failed exit 1) ×2 · tasks: t_a, t_b, t_c · tags: mobile, app-store\n');
    expect(note).toContain('- release (release) v4: 1 run (1 done) · script fallbacks: s1 "Build" (timeout) · tasks: t_d');
    expect(note).not.toContain("t_old");
    expect(note).toContain('New versions:\n- release (release) v4 by the owner: Edited · tags: mobile, app-store\n' +
      '- lint (lint) v1 by the owner: New · untagged\n- release (release) v5 by agent task:t_a from task t_a "Task t_a": Build is a script · tags: mobile, app-store');
    expect(note).not.toContain("verify");
  });
});

describe("reviewMessage", () => {
  it("tells the draft split per integration that folds reports, none without one", () => {
    const split = "fixes for Acme itself into its separate draft for the owner's review (save_acme_draft description / integrationDescription)";
    expect(reviewInstructions([])).not.toContain("usage reports");
    expect(reviewInstructions([{ name: "Acme", prefix: "acme" }])).toContain(split);
    expect(reviewMessage(null, SINCE, false)).not.toContain("usage reports"); // no integration found in this file's data folder
  });
});

describe("runReview", () => {
  it("records lastAt; skips a daily review with nothing to review, delivers one the owner asked for", () => {
    db.settings.curation = { enabled: true, at: "04:00", lastAt: "2026-11-01T04:00:00.000Z" };
    db.tasks = [];
    db.routines = db.routines.filter((r) => !r.versionAt); // the seeds: nothing changed since
    const sent: [string, string][] = [];
    const deliver = (row: string, text: string) => { sent.push([row, text]); };
    expect(runReview(false, deliver, new Date("2026-11-14T02:00:00.000Z"))).toBe(false);
    expect(db.settings.curation.lastAt).toBe("2026-11-14T02:00:00.000Z");
    expect(sent).toEqual([]);
    expect(runReview(true, deliver, new Date("2026-11-14T03:00:00.000Z"))).toBe(true);
    expect(sent[0][0]).toBe("Routine review (asked)");
    expect(sent[0][1]).toContain("The owner asked for a routine review now.\n\nNothing was used or changed since 2026-11-14T02:00:00.000Z.");
    expect(sent[0][1]).toContain("Merge duplicates into one routine");
    expect(db.settings.curation).toEqual({ enabled: true, at: "04:00", lastAt: "2026-11-14T03:00:00.000Z" });
  });

  it("records each pass as a ReviewRun: skipped with nothing to review, else running with its routines and id handed on", () => {
    db.settings.curation = { enabled: true, at: "04:00", lastAt: "2026-11-13T04:00:00.000Z" };
    db.reviewRuns = [];
    db.tasks = [];
    const runIds: string[] = [];
    const deliver = (_row: string, _text: string, runId: string) => { runIds.push(runId); };
    expect(runReview(false, deliver, new Date("2026-11-14T02:00:00.000Z"))).toBe(false);
    expect(db.reviewRuns[0]).toMatchObject({ at: "2026-11-14T02:00:00.000Z", asked: false, status: "skipped", routines: 0 });

    db.routines.push(routine("rv-changed", { versionAt: "2026-11-14T02:30:00.000Z", versionNote: "x" }));
    db.tasks = [task("t_rv", "done", "2026-11-14T02:40:00.000Z", [], "rv-used", 1), task("t_rv2", "done", "2026-11-14T02:41:00.000Z", [], "rv-changed", 1)];
    expect(runReview(false, deliver, new Date("2026-11-14T04:00:00.000Z"))).toBe(true);
    expect(db.reviewRuns[0]).toMatchObject({ id: runIds[0], at: "2026-11-14T04:00:00.000Z", asked: false, status: "running", routines: 2 });
    expect(db.reviewRuns).toHaveLength(2);

    expect(() => runReview(true, () => { throw new Error("no session"); }, new Date("2026-11-14T05:00:00.000Z"))).toThrow("no session");
    expect(db.reviewRuns[0]).toMatchObject({ asked: true, status: "failed", error: "Not delivered: no session" });
  });
});
