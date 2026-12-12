// Milestone reports: ETA maths, the step-state reducer (started/done/failed/skipped/changed/added), report shaping, revise_steps.
import { describe, expect, it } from "vitest";
import type { FleetJob, StepState, Task } from "../../shared/types.ts";
import {
  applyProgress, archiveSteps, archiveTaskSteps, currentStep, etaFrom, fleetNudge, holdsForBackground, prematureTaskDone, reportFirstText, reportGate,
  reportProgress, reviseSteps, reviseTaskSteps, settleArchived, toReport, TASK_STEP, turnEndStatus, waitsOnOwner, waitText, type BackgroundTask,
  type OnIntegration, type ProgressInput, type ReviseInput, type TurnEnd,
} from "../src/progress.ts";
import { draftTask, getTask, readEvents, saveTask, updateTask } from "../src/store.ts";

const AT = "2026-11-13T14:00:00.000Z";
const ACME: OnIntegration = { id: "acme", name: "Acme", prefix: "acme", reportRequired: true };
const ON = { ons: [ACME] };
const LATER = "2026-11-13T14:20:00.000Z";
const steps = (...xs: [string, StepState["status"]][]): StepState[] => xs.map(([stepId, status]) => ({ stepId, status }));
const report = (stepId: string, status: ProgressInput["status"], extra: Partial<ProgressInput> = {}): ProgressInput =>
  ({ stepId, status, bullets: ["Did a thing"], etaMinutes: 10, ...extra });

describe("etaFrom", () => {
  it("adds etaMinutes to the report time", () => {
    expect(etaFrom(AT, 18)).toBe("2026-11-13T14:18:00.000Z");
    expect(etaFrom(AT, 0.5)).toBe("2026-11-13T14:00:30.000Z");
  });
  it("is null when the estimate or the time is unusable", () => {
    expect(etaFrom(AT, null)).toBeNull();
    expect(etaFrom(AT, Number.NaN)).toBeNull();
    expect(etaFrom("not a date", 5)).toBeNull();
  });
  it("clamps to 0..7 days", () => {
    expect(etaFrom(AT, -5)).toBe(AT);
    expect(etaFrom(AT, 1e9)).toBe("2026-11-20T14:00:00.000Z");
  });
});

describe("applyProgress", () => {
  const base = steps(["s1", "pending"], ["s2", "pending"], ["s3", "pending"]);

  it("starts a step: active + startedAt, without touching the input", () => {
    const out = applyProgress(base, report("s1", "active"), AT);
    expect(out[0]).toMatchObject({ stepId: "s1", status: "active", startedAt: AT, report: "Did a thing" });
    expect(out[0].finishedAt).toBeUndefined();
    expect(base[0]).toEqual({ stepId: "s1", status: "pending" });
  });

  it("finishes a step: keeps startedAt, sets finishedAt and a one-line report", () => {
    const started = applyProgress(base, report("s1", "active"), AT);
    const out = applyProgress(started, report("s1", "done", { bullets: ["Read the code", "  Found  the bug "] }), LATER);
    expect(out[0]).toMatchObject({ status: "done", startedAt: AT, finishedAt: LATER, report: "Read the code; Found the bug" });
  });

  it("a step done without a start report gets both times; failed also finishes it", () => {
    expect(applyProgress(base, report("s2", "done"), AT)[1]).toMatchObject({ startedAt: AT, finishedAt: AT });
    expect(applyProgress(base, report("s2", "failed"), AT)[1]).toMatchObject({ status: "failed", finishedAt: AT });
  });

  it("reopening a finished step clears finishedAt", () => {
    const done = applyProgress(base, report("s1", "done"), AT);
    const out = applyProgress(done, report("s1", "active"), LATER);
    expect(out[0]).toMatchObject({ status: "active", startedAt: AT });
    expect(out[0].finishedAt).toBeUndefined();
  });

  it("a skip is always a diversion (reason from the report unless given)", () => {
    const out = applyProgress(base, report("s2", "skipped", { bullets: ["No tests in this repo"] }), AT);
    expect(out[1]).toMatchObject({ status: "skipped", finishedAt: AT, diverted: { kind: "skipped", reason: "No tests in this repo" } });
    expect(out[1].startedAt).toBeUndefined();
    const given = applyProgress(base, report("s2", "skipped", { diverted: { kind: "skipped", reason: "Owner said so" } }), AT);
    expect(given[1].diverted).toEqual({ kind: "skipped", reason: "Owner said so" });
  });

  it("keeps a 'changed' diversion on the step", () => {
    const out = applyProgress(base, report("s1", "active", { diverted: { kind: "changed", reason: "Used the CLI instead" } }), AT);
    expect(out[0].diverted).toEqual({ kind: "changed", reason: "Used the CLI instead" });
  });

  it("inserts an added step after the step where work is, with its title", () => {
    const working = applyProgress(applyProgress(base, report("s1", "done"), AT), report("s2", "active"), AT);
    const out = applyProgress(working, report("x1", "active", { title: "Migrate the data", diverted: { kind: "added", reason: "Old rows break" } }), LATER);
    expect(out.map((s) => s.stepId)).toEqual(["s1", "s2", "x1", "s3"]);
    expect(out[2]).toMatchObject({ status: "active", title: "Migrate the data", startedAt: LATER, diverted: { kind: "added", reason: "Old rows break" } });
  });

  it("an added step with parallel runs alongside the step before it (stored on the added step only)", () => {
    const working = applyProgress(base, report("s1", "active"), AT);
    const out = applyProgress(working, report("x1", "active", { title: "Android build", parallel: true }), LATER);
    expect(out.map((s) => `${s.stepId}${s.parallel ? "+" : ""}`)).toEqual(["s1", "x1+", "s2", "s3"]);
    expect(applyProgress(out, report("s2", "active", { parallel: true }), LATER)[2]).not.toHaveProperty("parallel");
  });

  it("an added step before any work goes first; without a title it is named by its id", () => {
    const out = applyProgress(base, report("x1", "active", { diverted: { kind: "added", reason: "Setup" } }), AT);
    expect(out.map((s) => s.stepId)).toEqual(["x1", "s1", "s2", "s3"]);
    expect(out[0].title).toBe("x1");
  });

  it("rejects an unknown step that isn't an added one, listing the valid ids", () => {
    expect(() => applyProgress(base, report("s9", "done"), AT)).toThrow(/Valid ids: s1, s2, s3/);
  });

  it(`stepId "${TASK_STEP}" reports on the whole task without step changes`, () => {
    expect(applyProgress(base, report(TASK_STEP, "active"), AT)).toBe(base);
  });
});

describe("applyProgress with a nested routine", () => {
  const tree = steps(["s1", "done"], ["s2", "pending"], ["s2.s1", "pending"], ["s2.s2", "pending"], ["s2.s2.s1", "pending"], ["s3", "pending"]);
  const status = (xs: StepState[]) => xs.map((s) => `${s.stepId}:${s.status}`).join(" ");

  it("rolls parents up from their steps", () => {
    const started = applyProgress(tree, report("s2.s1", "active"), AT);
    expect(status(started)).toBe("s1:done s2:active s2.s1:active s2.s2:pending s2.s2.s1:pending s3:pending");
    expect(started[1].startedAt).toBe(AT);
    let out = applyProgress(started, report("s2.s1", "done"), AT);
    expect(out[1].status).toBe("active"); // one done, one pending
    out = applyProgress(out, report("s2.s2.s1", "done"), LATER);
    expect(status(out)).toBe("s1:done s2:done s2.s1:done s2.s2:done s2.s2.s1:done s3:pending");
    expect(out[1]).toMatchObject({ startedAt: AT, finishedAt: LATER });
    expect(status(applyProgress(out, report("s2.s1", "active"), LATER))).toMatch(/^s1:done s2:active s2.s1:active s2.s2:done/); // reopened
  });

  it("a nested step reported done or skipped closes its open steps the same way", () => {
    const failedOne = applyProgress(tree, report("s2.s1", "failed"), AT);
    const done = applyProgress(failedOne, report("s2", "done"), LATER);
    expect(status(done)).toBe("s1:done s2:done s2.s1:failed s2.s2:done s2.s2.s1:done s3:pending");
    expect(done[3]).toMatchObject({ startedAt: LATER, finishedAt: LATER });
    expect(done[3].diverted).toBeUndefined();
    const skipped = applyProgress(tree, report("s2", "skipped"), AT, (id) => (id === "s2" ? "Verify" : undefined));
    expect(status(skipped)).toBe("s1:done s2:skipped s2.s1:skipped s2.s2:skipped s2.s2.s1:skipped s3:pending");
    expect(skipped[4]).toMatchObject({ finishedAt: AT, diverted: { kind: "skipped", reason: 'with "Verify"' } });
    expect(applyProgress(tree, report("s2.s2", "skipped"), AT)[4].diverted).toEqual({ kind: "skipped", reason: "with s2.s2" });
  });

  it("an added step under a nested step rolls into it", () => {
    const working = applyProgress(tree, report("s2.s1", "done"), AT);
    const out = applyProgress(working, report("s2.x1", "active", { title: "Fix a lint error" }), LATER);
    expect(out.map((s) => s.stepId)).toEqual(["s1", "s2", "s2.s1", "s2.x1", "s2.s2", "s2.s2.s1", "s3"]);
    expect(out[1].status).toBe("active");
  });
});

describe("applyProgress on a script step (who did it)", () => {
  const isScript = (id: string) => id === "s1";
  const ran = (outcome: "ok" | "failed"): StepState[] =>
    [{ stepId: "s1", status: outcome === "ok" ? "done" : "failed", via: "script", script: { outcome, exitCode: outcome === "ok" ? 0 : 1, durationMs: 900, at: AT } }];

  it("the coordinator doing a failed script step by hand marks it via agent (a fallback)", () => {
    expect(applyProgress(ran("failed"), report("s1", "done"), LATER, undefined, isScript)[0]).toMatchObject({ status: "done", via: "agent" });
    expect(applyProgress(steps(["s1", "pending"]), report("s1", "active"), LATER, undefined, isScript)[0].via).toBe("agent");
  });
  it("reporting done a step the server's script passed keeps via script; agent steps and skips get no via", () => {
    expect(applyProgress(ran("ok"), report("s1", "done"), LATER, undefined, isScript)[0].via).toBe("script");
    expect(applyProgress(steps(["s1", "pending"]), report("s1", "skipped"), LATER, undefined, isScript)[0].via).toBeUndefined();
    expect(applyProgress(steps(["s2", "pending"]), report("s2", "done"), LATER, undefined, isScript)[0].via).toBeUndefined();
  });
});

describe("toReport", () => {
  it("keeps at most 3 one-line bullets and 3 risks, and computes the ETA", () => {
    const r = toReport(report("s1", "done", { bullets: ["a\nb", "", "c", "d", "e"], risks: [], etaMinutes: 30 }), AT);
    expect(r).toEqual({ stepId: "s1", status: "done", bullets: ["a b", "c", "d"], etaAt: "2026-11-13T14:30:00.000Z", source: "coordinator", at: AT });
    expect(toReport(report("s1", "done", { risks: ["r1", "r2", "r3", "r4"] }), AT).risks).toEqual(["r1", "r2", "r3"]);
  });
});

describe("currentStep", () => {
  const task = (status: Task["status"], s: StepState[]) => ({ status, steps: s }) as Task;
  it("prefers the active step, then the last one touched", () => {
    expect(currentStep(task("running", steps(["s1", "done"], ["s2", "active"], ["s3", "pending"])))).toEqual({ stepId: "s2", status: "active" });
    expect(currentStep(task("review", steps(["s1", "done"], ["s2", "skipped"], ["s3", "pending"])))).toEqual({ stepId: "s2", status: "skipped" });
  });
  it("in a nested routine, the deepest active step", () => {
    expect(currentStep(task("running", steps(["s1", "done"], ["s2", "active"], ["s2.s1", "done"], ["s2.s2", "active"])))).toEqual({ stepId: "s2.s2", status: "active" });
  });
  it("falls back to the whole task, with a status from the task's", () => {
    expect(currentStep(task("running", []))).toEqual({ stepId: TASK_STEP, status: "active" });
    expect(currentStep(task("review", steps(["s1", "pending"])))).toEqual({ stepId: TASK_STEP, status: "done" });
  });
});

describe("turnEndStatus (turn end with nothing pending)", () => {
  const rep = (stepId: string, status: ProgressInput["status"], source?: "log") => ({ ...toReport(report(stepId, status), AT), ...(source ? { source } : {}) });
  const end = (st: StepState[], reports: ReturnType<typeof rep>[], restart = false) => {
    const e = turnEndStatus({ steps: st, reports }, restart);
    return e.pausedFor ? `${e.status}:${e.pausedFor}` : e.status;
  };
  const taskDone = rep(TASK_STEP, "done");
  it("with steps: done (every step done or skipped) > review (failed) > paused for a pending restart > paused (open, waiting too)", () => {
    const table: [StepState["status"], string, string][] = [ // the open step, no restart, restart pending
      ["skipped", "done", "done"],
      ["failed", "review", "review"],
      ["waiting", "paused", "paused:restart"], // blocked on the owner: Paused, not for review (owner, 2026-11-16)
      ["active", "paused", "paused:restart"],
      ["pending", "paused", "paused:restart"],
    ];
    for (const [status, plain, restart] of table) {
      const st = steps(["s1", "done"], ["s2", status]);
      expect([end(st, [taskDone]), end(st, [taskDone], true)], status).toEqual([plain, restart]);
    }
    expect(end(steps(["s1", "failed"], ["s2", "pending"]), [], true)).toBe("review"); // a failure is for review first
  });
  it("without steps: the coordinator's latest report decides (log summaries don't count)", () => {
    const table: [ReturnType<typeof rep>[], string, string][] = [ // reports, no restart, restart pending
      [[rep(TASK_STEP, "active"), taskDone], "done", "done"],
      [[taskDone, rep(TASK_STEP, "done", "log")], "done", "done"],
      [[rep(TASK_STEP, "failed")], "review", "review"],
      [[rep(TASK_STEP, "waiting")], "paused", "paused:restart"],
      [[taskDone, rep(TASK_STEP, "active")], "paused", "paused:restart"],
      [[], "review", "paused:restart"], // a plain answer
      [[rep(TASK_STEP, "done", "log")], "review", "paused:restart"],
    ];
    for (const [reports, plain, restart] of table)
      expect([end([], reports), end([], reports, true)], JSON.stringify(reports.map((r) => r.status))).toEqual([plain, restart]);
  });
});

describe("holdsForBackground (owner, 2026-11-22)", () => {
  const shell: BackgroundTask = { type: "local_bash", description: "Metro" };
  it("sub-agents always hold; other background work only a plain pause", () => {
    const table: [TurnEnd, boolean, BackgroundTask[], boolean][] = [ // end, agents busy, tasks, holds
      [{ status: "done" }, true, [], true],
      [{ status: "paused" }, false, [shell], true],
      [{ status: "paused" }, false, [], false],
      [{ status: "done" }, false, [shell], false], // a leftover dev server never keeps a finished task open
      [{ status: "review" }, false, [shell], false],
      [{ status: "paused", pausedFor: "restart" }, false, [shell], false],
    ];
    for (const [e, busy, tasks, holds] of table) expect(holdsForBackground(e, busy, tasks), JSON.stringify([e, busy, tasks.length])).toBe(holds);
  });
  it("a step reported waiting (blocked on the owner) is never hidden by other background work", () => {
    expect(holdsForBackground({ status: "paused" }, false, [shell], true)).toBe(false);
    expect(holdsForBackground({ status: "paused" }, true, [shell], true)).toBe(true);
  });
});

describe("waitsOnOwner", () => {
  const step = (status: StepState["status"]) => ({ stepId: "s1", status }) as StepState;
  const report = (stepId: string, status: StepState["status"], source?: "log") => ({ stepId, status, source }) as Task["reports"][number];
  it("a waiting step, or without steps a waiting task report", () => {
    expect(waitsOnOwner({ steps: [step("done"), step("waiting")], reports: [] })).toBe(true);
    expect(waitsOnOwner({ steps: [step("active")], reports: [report(TASK_STEP, "waiting")] })).toBe(false);
    expect(waitsOnOwner({ steps: [], reports: [report(TASK_STEP, "waiting")] })).toBe(true);
    expect(waitsOnOwner({ steps: [], reports: [report(TASK_STEP, "waiting"), report(TASK_STEP, "active", "log")] })).toBe(true);
    expect(waitsOnOwner({ steps: [], reports: [report(TASK_STEP, "active")] })).toBe(false);
  });
});

describe("waitText", () => {
  const bg = (type: string, description: string): BackgroundTask => ({ type, description });
  it("names background tasks with their kind, at most three", () => {
    const table: [BackgroundTask[], boolean, string[], string | null][] = [
      [[bg("local_agent", "Build and run the app"), bg("local_bash", "Wait for the build")], true, [],
        "Waiting for background work: Build and run the app (sub-agent), Wait for the build (shell)"],
      [[bg("local_workflow", "Sweep"), bg("mcp_task", "Export"), bg("remote_agent", "Ultra"), bg("local_bash", "")], false, [],
        "Waiting for background work: Sweep (workflow), Export (MCP task), Ultra (remote agent) and 1 more"],
      [[bg("local_bash", "")], false, [], "Waiting for background work: shell"],
      [[], true, [], "Waiting for background sub-agents"], // an older CLI: no task list
      [[], false, ["Keeper", "Dull"], "Waiting for a reply from Keeper, Dull"],
      [[], true, ["Keeper"], "Waiting for a reply from Keeper, and for background sub-agents"],
      [[bg("local_bash", "Gradle")], false, ["Keeper"], "Waiting for a reply from Keeper, and for background work: Gradle (shell)"],
      [[], false, [], null],
    ];
    for (const [tasks, busy, replies, text] of table) expect(waitText(tasks, busy, replies)).toBe(text);
  });
  it("clips a long description to one line", () => {
    const text = waitText([bg("local_bash", `Run the\nfull suite ${"x".repeat(100)}`)], false, [])!;
    expect(text).toMatch(/^Waiting for background work: Run the full suite x+… \(shell\)$/);
    expect(text.length).toBeLessThan(110);
  });
});

describe("prematureTaskDone", () => {
  const routine = { steps: [{ id: "s3", title: "Implement" }, { id: "s4", title: "Test" }] } as Task["routine"];
  const t = (s: StepState[]) => ({ steps: s, routine });
  it("refuses a task done while steps are open, naming them by id and title", () => {
    const s = [...steps(["s1", "done"], ["s2", "skipped"], ["s3", "active"], ["s4", "pending"]), { stepId: "x1", status: "waiting" as const, title: "Migrate" }];
    expect(prematureTaskDone(t(s), report(TASK_STEP, "done"))).toBe(
      'Steps s3 "Implement", s4 "Test", x1 "Migrate" are not finished. Report each one first (done, or skipped with a reason), then report the task done.',
    );
    expect(prematureTaskDone(t(steps(["s3", "done"], ["s4", "pending"])), report(TASK_STEP, "done"))).toMatch(/^Step s4 "Test" is not finished\./);
  });
  it("names only open steps with nothing open below them (a nested routine's steps, by their titles)", () => {
    const nested = { steps: [{ id: "s2", title: "Verify", detail: "", steps: [{ id: "s2.s1", title: "Lint", detail: "" }, { id: "s2.s2", title: "Test", detail: "" }] }] } as Task["routine"];
    const s = steps(["s2", "active"], ["s2.s1", "done"], ["s2.s2", "pending"]);
    expect(prematureTaskDone({ steps: s, routine: nested }, report(TASK_STEP, "done"))).toMatch(/^Step s2.s2 "Test" is not finished\./);
  });
  it("allows it once every step is done, skipped or failed, and leaves other reports alone", () => {
    expect(prematureTaskDone(t(steps(["s3", "done"], ["s4", "failed"])), report(TASK_STEP, "done"))).toBeNull();
    expect(prematureTaskDone(t([]), report(TASK_STEP, "done"))).toBeNull();
    const open = t(steps(["s3", "active"]));
    expect(prematureTaskDone(open, report(TASK_STEP, "active"))).toBeNull();
    expect(prematureTaskDone(open, report("s3", "done"))).toBeNull();
  });
});

describe("applyProgress: planned steps (status pending)", () => {
  const working = steps(["s1", "done"], ["s2", "active"], ["s3", "pending"]);
  const plan = (st: StepState[], id: string, title: string) => applyProgress(st, report(id, "pending", { title }), AT);

  it("adds new steps not started, in the order reported, after the current work", () => {
    const out = plan(plan(plan(working, "p2", "Wire the API"), "p3", "Tune the layout"), "p4", "Ship a build");
    expect(out.map((s) => `${s.stepId}:${s.status}`)).toEqual(["s1:done", "s2:active", "p2:pending", "p3:pending", "p4:pending", "s3:pending"]);
    const p2 = out.find((s) => s.stepId === "p2")!;
    expect(p2).toEqual({ stepId: "p2", status: "pending", title: "Wire the API" });
  });

  it("starts a planned step like any other", () => {
    const out = applyProgress(plan(working, "p2", "Wire the API"), report("p2", "active"), LATER);
    expect(out.find((s) => s.stepId === "p2")).toMatchObject({ status: "active", startedAt: LATER, title: "Wire the API" });
  });

  it("refuses pending for an existing step, without a title, and for the whole task", () => {
    expect(() => applyProgress(working, report("s3", "pending"), AT)).toThrow(/already exists/);
    expect(() => applyProgress(working, report("p9", "pending"), AT)).toThrow(/needs a title/);
    expect(() => applyProgress(working, report(TASK_STEP, "pending"), AT)).toThrow(/planned step/);
  });
});

describe("reviseSteps (owner, 2026-11-25: Refresh steps)", () => {
  const old: StepState[] = [
    { stepId: "s1", status: "done", startedAt: AT, finishedAt: AT, report: "Read the code", via: "script" },
    { stepId: "s2", status: "active", startedAt: AT, report: "Writing", diverted: { kind: "changed", reason: "Used the CLI" } },
    { stepId: "s3", status: "pending" },
    { stepId: "s4", status: "pending" },
  ];
  const revise = (list: ReviseInput["steps"], reason = "Plan changed") => reviseSteps(old, { steps: list, reason }, LATER);
  const states = (xs: StepState[]) => xs.map((s) => `${s.stepId}:${s.status}`).join(" ");

  it("keeps a listed step's fields with the new status and times; the list sets the order, unlisted steps are removed", () => {
    const out = revise([{ stepId: "s3", status: "active" }, { stepId: "s1", status: "done" }, { stepId: "s2", status: "done" }]);
    expect(states(out)).toBe("s3:active s1:done s2:done");
    expect(out[0]).toEqual({ stepId: "s3", status: "active", startedAt: LATER });
    expect(out[1]).toEqual(old[0]); // already done: finishedAt kept
    expect(out[2]).toEqual({ ...old[1], status: "done", finishedAt: LATER });
    expect(old[2]).toEqual({ stepId: "s3", status: "pending" });
  });

  it("reopening clears finishedAt; a title renames (one line), parallel sets", () => {
    const out = revise([{ stepId: "s1", status: "active", title: "  Read \n the docs ", parallel: true }]);
    expect(out).toEqual([{ stepId: "s1", status: "active", startedAt: AT, report: "Read the code", via: "script", title: "Read the docs", parallel: true }]);
  });

  it("a new step needs a title and is a diversion 'added'; a skip records the reason unless the step has a diversion", () => {
    const out = revise([{ stepId: "x1", status: "pending", title: "Migrate the data" }, { stepId: "s3", status: "skipped" }, { stepId: "s2", status: "skipped" }]);
    expect(out[0]).toEqual({ stepId: "x1", status: "pending", title: "Migrate the data", diverted: { kind: "added", reason: "Plan changed" } });
    expect(out[1]).toEqual({ stepId: "s3", status: "skipped", finishedAt: LATER, diverted: { kind: "skipped", reason: "Plan changed" } });
    expect(out[2].diverted).toEqual({ kind: "changed", reason: "Used the CLI" });
    expect(() => revise([{ stepId: "x2", status: "active" }])).toThrow('New step "x2" needs a title.');
  });

  it("a nested step needs its parent listed before it; listed parents roll up from their steps", () => {
    const tree = steps(["s1", "done"], ["s2", "active"], ["s2.s1", "done"], ["s2.s2", "active"], ["s3", "pending"]);
    const list = [{ stepId: "s2", status: "active" }, { stepId: "s2.s1", status: "done" }, { stepId: "s2.s2", status: "skipped" }] as const;
    const out = reviseSteps(tree, { steps: [...list], reason: "No tests here" }, LATER);
    expect(states(out)).toBe("s2:done s2.s1:done s2.s2:skipped");
    expect(out[0]).toMatchObject({ startedAt: LATER, finishedAt: LATER });
    expect(() => reviseSteps(tree, { steps: [list[1], list[0]], reason: "x" }, LATER)).toThrow(/nested under "s2": list "s2" before it/);
  });

  it("refuses an empty or too long list, a blank reason, the whole task and a step listed twice", () => {
    expect(() => revise([])).toThrow(/Pass 1 to 40 steps/);
    expect(() => revise(Array.from({ length: 41 }, (_, i) => ({ stepId: `x${i}`, status: "pending" as const, title: "T" })))).toThrow(/got 41/);
    expect(() => revise([{ stepId: "s1", status: "done" }], " \n ")).toThrow(/Give a reason/);
    expect(() => revise([{ stepId: TASK_STEP, status: "done" }])).toThrow(/whole task/);
    expect(() => revise([{ stepId: "s1", status: "done" }, { stepId: " s1 ", status: "active" }])).toThrow(/listed twice/);
  });

  it("reviseTaskSteps: one write with the steps, the ETA and the refresh request answered, plus a system row; a refusal changes nothing", () => {
    const t = saveTask({ ...draftTask("Refresh", "", null), status: "running", steps: old, stepsRefresh: { at: AT } });
    const out = reviseTaskSteps(t.id, { steps: [{ stepId: "s2", status: "active" }], reason: "Owner asked", etaMinutes: 5 }, LATER);
    expect(out).toMatchObject({ steps: [{ stepId: "s2", status: "active" }], etaAt: "2026-11-13T14:25:00.000Z" });
    expect(getTask(t.id)).not.toHaveProperty("stepsRefresh");
    expect(readEvents(t.id).at(-1)?.event).toEqual({ kind: "system", text: "Steps updated: Owner asked" });
    updateTask(t.id, (x) => { x.stepsRefresh = { at: AT }; });
    expect(() => reviseTaskSteps(t.id, { steps: [{ stepId: "x9", status: "active" }], reason: "x" }, LATER)).toThrow(/needs a title/);
    expect(getTask(t.id)).toMatchObject({ steps: out.steps, stepsRefresh: { at: AT } });
  });
});

describe("archive finished steps (owner, 2026-11-25, d-0062: Earlier work)", () => {
  /** Finished units s1, s2 (nested), x1; s3 done over a failed step; s4 open (nested); s5 not started. */
  const tree: StepState[] = [
    { stepId: "s1", status: "done", startedAt: AT, finishedAt: AT, report: "Read the code" },
    { stepId: "s2", status: "done" }, { stepId: "s2.s1", status: "done" }, { stepId: "s2.s2", status: "skipped" },
    { stepId: "s3", status: "done" }, { stepId: "s3.s1", status: "failed" },
    { stepId: "x1", status: "skipped", title: "Docs" },
    { stepId: "s4", status: "active" }, { stepId: "s4.s1", status: "done" }, { stepId: "s4.s2", status: "active" },
    { stepId: "s5", status: "pending" },
  ];
  const snapshot = structuredClone(tree);
  /** "s1*": archived. */
  const marks = (xs: StepState[]) => xs.map((s) => `${s.stepId}${s.archivedAt ? "*" : ""}`).join(" ");
  const archived = () => archiveSteps(tree, {}, AT).steps;

  it("no stepIds: every finished unit, its nested steps too; open and failed units untouched, nothing moved or removed", () => {
    const out = archiveSteps(tree, {}, LATER);
    expect(out.archived).toEqual(["s1", "s2", "x1"]);
    expect(marks(out.steps)).toBe("s1* s2* s2.s1* s2.s2* s3 s3.s1 x1* s4 s4.s1 s4.s2 s5");
    expect(out.steps[0]).toEqual({ ...tree[0], archivedAt: LATER }); // reports and times kept
    expect(out.steps.filter((s) => s.archivedAt).every((s) => s.archivedAt === LATER)).toBe(true);
    expect(archiveSteps(tree, { stepIds: [] }, LATER)).toEqual(out);
    expect(tree).toEqual(snapshot);
  });

  it("stepIds: only those units (trimmed, each once)", () => {
    const out = archiveSteps(tree, { stepIds: [" s2 ", "s2", "x1"] }, LATER);
    expect(out.archived).toEqual(["s2", "x1"]);
    expect(marks(out.steps)).toBe("s1 s2* s2.s1* s2.s2* s3 s3.s1 x1* s4 s4.s1 s4.s2 s5");
  });

  it("refuses with a fix-it message and changes nothing: unknown, nested, already archived, open or failed, nothing to archive", () => {
    const archive = (stepIds?: string[], from = tree) => () => archiveSteps(from, { stepIds }, LATER);
    expect(archive(["s9"])).toThrow('Unknown stepId "s9". Current top-level steps: s1, s2, s3, x1, s4, s5.');
    expect(archive(["s2.s1"])).toThrow('Step "s2.s1" is nested: archive its parent "s2" (with every step under it).');
    expect(archive(["s1"], archiveSteps(tree, { stepIds: ["s1"] }, AT).steps)).toThrow('Step "s1" is already archived (Earlier work).');
    expect(archive(["s3"])).toThrow('Step "s3" can\'t be archived: only done or skipped steps can (s3.s1 is failed).');
    expect(archive(["s1", "s4"])).toThrow("(s4 is active)");
    expect(archive(["s5"])).toThrow("(s5 is pending)");
    expect(archive(undefined, archived())).toThrow(/^No finished steps to archive: /);
    expect(archive(undefined, steps(["s1", "active"]))).toThrow(/^No finished steps to archive: /);
    expect(tree).toEqual(snapshot);
  });

  it("reporting an archived step, or a step under one, active, waiting or failed brings its whole unit back; done or skipped keeps it", () => {
    const back = (r: ProgressInput) => marks(applyProgress(archived(), r, LATER));
    expect(back(report("s2", "active"))).toBe("s1* s2 s2.s1 s2.s2 s3 s3.s1 x1* s4 s4.s1 s4.s2 s5");
    expect(back(report("s2.s1", "active"))).toBe("s1* s2 s2.s1 s2.s2 s3 s3.s1 x1* s4 s4.s1 s4.s2 s5");
    expect(back(report("s1", "waiting"))).toBe("s1 s2* s2.s1* s2.s2* s3 s3.s1 x1* s4 s4.s1 s4.s2 s5");
    expect(back(report("s2.s2", "failed"))).toBe("s1* s2 s2.s1 s2.s2 s3 s3.s1 x1* s4 s4.s1 s4.s2 s5");
    expect(back(report("s2.x1", "active", { title: "Fix a lint error" }))).toBe("s1* s2 s2.s1 s2.s2 s3 s3.s1 x1* s4 s4.s1 s4.s2 s2.x1 s5"); // added under it
    const kept = applyProgress(archived(), report("s2.s1", "done", { bullets: ["Checked again"] }), LATER);
    expect(marks(kept)).toBe(marks(archived()));
    expect(kept.find((s) => s.stepId === "s2.s1")).toMatchObject({ archivedAt: AT, report: "Checked again" });
    const added = applyProgress(archived(), report("s2.x1", "done", { title: "Note" }), LATER); // a finished step added under it joins it
    expect(added.find((s) => s.stepId === "s2.x1")?.archivedAt).toBe(AT);
    // finishing the current work doesn't archive it
    expect(marks(applyProgress(archived(), report("s4.s2", "done"), LATER))).toBe(marks(archived()));
  });

  it("settleArchived: every member carries its archived top's archivedAt; a step under a current top has none", () => {
    const out = settleArchived([
      { stepId: "s1", status: "done", archivedAt: AT }, { stepId: "s1.s1", status: "done" },
      { stepId: "s2", status: "done" }, { stepId: "s2.s1", status: "done", archivedAt: AT },
    ]);
    expect(out.map((s) => s.archivedAt)).toEqual([AT, AT, undefined, undefined]);
    expect(out[3]).not.toHaveProperty("archivedAt");
  });

  it("reviseSteps: archived steps are kept first, untouched, when left out; listing one throws; the cap counts the listed steps only", () => {
    const from = archived();
    const out = reviseSteps(from, { steps: [{ stepId: "s4", status: "active" }, { stepId: "x2", status: "pending", title: "Ship" }], reason: "Follow-up" }, LATER);
    expect(marks(out)).toBe("s1* s2* s2.s1* s2.s2* x1* s4 x2");
    expect(out.slice(0, 5)).toEqual(from.filter((s) => s.archivedAt));
    expect(() => reviseSteps(from, { steps: [{ stepId: "s1", status: "done" }], reason: "x" }, LATER)).toThrow(
      'Step "s1" is archived (Earlier work): leave it out of revise_steps. To work on it again, report it active with mcp__dull__report_progress.',
    );
    const many = (n: number) => Array.from({ length: n }, (_, i) => ({ stepId: `n${i}`, status: "pending" as const, title: "T" }));
    expect(reviseSteps(from, { steps: many(40), reason: "Long plan" }, LATER)).toHaveLength(45);
    expect(() => reviseSteps(from, { steps: many(41), reason: "Long plan" }, LATER)).toThrow(/got 41/);
  });

  it("archiveTaskSteps: one write with the steps and the ETA (when given), plus a system row; a refusal changes nothing", () => {
    const t = saveTask({ ...draftTask("Archive", "", null), status: "running", steps: tree });
    const out = archiveTaskSteps(t.id, { etaMinutes: 5 }, LATER);
    expect(marks(out.steps)).toBe("s1* s2* s2.s1* s2.s2* s3 s3.s1 x1* s4 s4.s1 s4.s2 s5");
    expect(out.etaAt).toBe("2026-11-13T14:25:00.000Z");
    expect(getTask(t.id)).toMatchObject({ steps: out.steps, etaAt: out.etaAt });
    expect(readEvents(t.id).at(-1)?.event).toEqual({ kind: "system", text: "Archived 3 finished steps (Earlier work)" });

    const u = saveTask({ ...draftTask("Archive one", "", null), status: "running", steps: tree, etaAt: AT });
    expect(archiveTaskSteps(u.id, { stepIds: ["s1"] }, LATER).etaAt).toBe(AT); // no etaMinutes: the ETA stays
    expect(readEvents(u.id).at(-1)?.event).toEqual({ kind: "system", text: "Archived 1 finished step (Earlier work)" });
    const before = { task: getTask(u.id), events: readEvents(u.id).length };
    expect(() => archiveTaskSteps(u.id, { stepIds: ["s4"], etaMinutes: 1 }, LATER)).toThrow(/s4 is active/);
    expect(getTask(u.id)).toEqual(before.task);
    expect(readEvents(u.id)).toHaveLength(before.events);
  });

  it("turnEndStatus: a task whose steps are all archived ends done", () => {
    const all = archiveSteps(steps(["s1", "done"], ["s2", "skipped"]), {}, AT).steps;
    expect(all.every((s) => s.archivedAt)).toBe(true);
    expect(turnEndStatus({ steps: all, reports: [] }, false)).toEqual({ status: "done" });
    expect(turnEndStatus({ steps: all, reports: [] }, true)).toEqual({ status: "done" });
  });
});

describe("integration usage report gate (design §5)", () => {
  it("layer 1: report_progress refuses the task-done report while the required report is missing", () => {
    const t = saveTask(draftTask("Fix login", "", null));
    expect(() => reportProgress(t.id, report(TASK_STEP, "done"), AT, ON)).toThrow(reportFirstText([ACME]));
    expect(getTask(t.id).reports).toEqual([]);
    reportProgress(t.id, report("x1", "done", { title: "Fix" }), AT, ON); // other reports pass
    reportProgress(t.id, report(TASK_STEP, "done"), AT); // not required (no integration on)
    updateTask(t.id, (x) => { x.integrationReports = { acme: { at: AT, used: "minor task", worked: "-", didnt: "none", improve: "-" } }; });
    reportProgress(t.id, report(TASK_STEP, "done"), LATER, ON);
    expect(getTask(t.id).reports.map((r) => `${r.stepId} ${r.status}`)).toEqual(["x1 done", "task done", "task done"]);
  });

  it("layer 2: a done or review end without it sends the coordinator back once, then ends flagged missing", () => {
    for (const end of ["done", "review"] as const) {
      expect(reportGate(end, true, false)).toBe("send-back");
      expect(reportGate(end, true, true)).toBe("missing");
      expect(reportGate(end, false, false)).toBe("end");
    }
    expect(reportGate("paused", true, false)).toBe("end");
  });
});

describe("fleet step flag and the integration line (design §6-7)", () => {
  const job = (id: string, state: string): FleetJob => ({ id, title: id, state, by: "task:x", sentAt: AT, seenAt: AT });
  const routine = {
    routineId: null, name: "r", whenToUse: "", guidelines: "", baseVersion: null, modified: false, custom: true,
    steps: [{ id: "s1", title: "Device run", detail: "", flags: { fleet: true } }, { id: "s2", title: "Fix", detail: "" }],
  } as Task["routine"];
  const fleetTask = (fleet: FleetJob[] = []) =>
    saveTask({ ...draftTask("Login", "", null), routine, steps: steps(["s1", "active"], ["s2", "pending"]), fleet });
  const s1 = (id: string) => getTask(id).steps.find((s) => s.stepId === "s1");

  it("refuses a fleet step done without a job id or a kept-local reason; skipped needs none", () => {
    const t = fleetTask();
    expect(() => reportProgress(t.id, report("s1", "done"), AT, ON)).toThrow(/s1 is a \[fleet\] step.*fleetJobs.*keptLocal/);
    expect(() => reportProgress(t.id, report("s1", "done", { keptLocal: { reason: " ", category: "other" } }), AT, ON))
      .toThrow(/keptLocal needs a reason/);
    expect(getTask(t.id).reports).toEqual([]);
    reportProgress(t.id, report("s2", "done"), AT, ON); // a plain step needs nothing
    const u = fleetTask();
    reportProgress(u.id, report("s1", "skipped"), AT, ON);
    expect(s1(u.id)?.status).toBe("skipped");
  });

  it("revise_steps can't finish a [fleet] step as done without evidence; without an integration on it can", () => {
    const revise = { steps: [{ stepId: "s1", status: "done" as const }, { stepId: "s2", status: "active" as const }], reason: "Refresh" };
    const t = fleetTask();
    expect(() => reviseTaskSteps(t.id, revise, AT, ON)).toThrow(/s1 is a \[fleet\] step.*report s1 done with mcp__dull__report_progress first/);
    expect(s1(t.id)?.status).toBe("active");
    reviseTaskSteps(t.id, revise, AT);
    expect(s1(t.id)?.status).toBe("done");
  });

  it("keeps the evidence on the step: job ids of the task's fleet (added up), or why it stayed local", () => {
    const t = fleetTask([job("j-14", "doing"), job("j-15", "done")]);
    reportProgress(t.id, report("s1", "active", { fleetJobs: ["J-14 "] }), AT, ON);
    expect(s1(t.id)?.fleet).toEqual({ jobs: ["j-14"] });
    reportProgress(t.id, report("s1", "done", { fleetJobs: ["15", "j-14"] }), LATER, ON);
    expect(s1(t.id)).toMatchObject({ status: "done", fleet: { jobs: ["j-14", "j-15"] } });
    const u = fleetTask();
    reportProgress(u.id, report("s1", "done", { keptLocal: { reason: "Needs the\ninternal packages", category: "packages" } }), AT, ON);
    expect(s1(u.id)?.fleet).toEqual({ keptLocal: { reason: "Needs the internal packages", category: "packages" } });
  });

  it("refuses a parent done that would close an open [fleet] step below it without evidence", () => {
    const nested = {
      ...routine!,
      steps: [{ id: "s1", title: "Ship", detail: "", use: { routineId: "r2", version: 1 }, steps: [
        { id: "s1.s1", title: "Device run", detail: "", flags: { fleet: true } }, { id: "s1.s2", title: "Merge", detail: "" },
      ] }],
    } as Task["routine"];
    const ship = () => saveTask({
      ...draftTask("Ship", "", null), routine: nested, steps: steps(["s1", "active"], ["s1.s1", "active"], ["s1.s2", "pending"]), fleet: [job("j-14", "done")],
    });
    const t = ship();
    expect(() => reportProgress(t.id, report("s1", "done"), AT, ON))
      .toThrow(/^Step s1\.s1 is a \[fleet\] step: .*Then report s1 done\.$/);
    reportProgress(t.id, report("s1", "skipped"), AT, ON); // skipped closes it without evidence
    const u = ship();
    reportProgress(u.id, report("s1.s1", "active", { fleetJobs: ["j-14"] }), AT, ON);
    reportProgress(u.id, report("s1", "done"), LATER, ON);
    expect(getTask(u.id).steps.map((s) => `${s.stepId} ${s.status}`)).toEqual(["s1 done", "s1.s1 done", "s1.s2 done"]);
  });

  it("accepts a done report on a [fleet] step that is done already (rolled up from its steps)", () => {
    const parent = {
      ...routine!,
      steps: [{ id: "s1", title: "Device runs", detail: "", flags: { fleet: true }, use: { routineId: "r2", version: 1 }, steps: [
        { id: "s1.s1", title: "iOS", detail: "" }, { id: "s1.s2", title: "Android", detail: "" },
      ] }],
    } as Task["routine"];
    const t = saveTask({ ...draftTask("Runs", "", null), routine: parent, steps: steps(["s1", "active"], ["s1.s1", "active"], ["s1.s2", "pending"]) });
    reportProgress(t.id, report("s1.s1", "done"), AT, ON);
    reportProgress(t.id, report("s1.s2", "done"), AT, ON);
    expect(getTask(t.id).steps.find((s) => s.stepId === "s1")).toMatchObject({ status: "done" });
    expect(() => reportProgress(t.id, report("s1", "done"), LATER, ON)).not.toThrow();
    expect(() => reportProgress(t.id, report("s1", "done", { fleetJobs: ["j-99"] }), LATER, ON)).toThrow(/j-99 is not among/);
  });

  it("counts evidence reported earlier on the step", () => {
    const t = fleetTask([job("j-14", "doing")]);
    reportProgress(t.id, report("s1", "active", { fleetJobs: ["j-14"] }), AT, ON);
    reportProgress(t.id, report("s1", "done"), LATER, ON);
    expect(s1(t.id)).toMatchObject({ status: "done", fleet: { jobs: ["j-14"] } });
  });

  it("refuses a job id that isn't the task's, naming the known ones", () => {
    const t = fleetTask([job("j-14", "doing")]);
    expect(() => reportProgress(t.id, report("s1", "done", { fleetJobs: ["j-14", "j-99"] }), AT, ON))
      .toThrow(/^j-99 is not among this task's jobs \(j-14\)/);
    expect(() => reportProgress(fleetTask().id, report("s2", "done", { fleetJobs: ["j-1"] }), AT, ON)).toThrow(/\(none yet\)/);
    expect(getTask(t.id).reports).toEqual([]);
  });

  it("ignores the flag and the evidence without an integration on", () => {
    const t = fleetTask();
    reportProgress(t.id, report("s1", "done", { fleetJobs: ["j-99"] }), AT);
    expect(s1(t.id)).toMatchObject({ status: "done" });
    expect(s1(t.id)?.fleet).toBeUndefined();
  });

  it("adds the jobs so far to a step-done report, and the nudge at 2+ done steps with none sent", () => {
    const st = (...xs: [string, StepState["status"]][]) => ({ steps: steps(...xs) });
    const done = report("s1", "done");
    expect(fleetNudge({ ...st(["s1", "done"]), fleet: [job("j-14", "done"), job("j-15", "doing")] }, done, [ACME]))
      .toBe("Acme so far: j-14 done, j-15 doing.");
    expect(fleetNudge(st(["s1", "done"], ["s2", "active"]), done, [ACME])).toBe("Acme so far: none sent.");
    expect(fleetNudge(st(["s1", "done"], ["s2", "done"], ["s3", "skipped"]), done, [ACME])).toBe(
      "Acme so far: none sent. No job sent yet after 2 steps: send a piece with acme_send, or note in your brief why each " +
      "piece stays local (category).",
    );
    expect(fleetNudge({ ...st(["s1", "done"], ["s2", "done"]), fleet: [job("j-14", "open")] }, done, [ACME])).toBe("Acme so far: j-14 open.");
    // nested: a done parent counts once, through its steps
    expect(fleetNudge(st(["s2", "done"], ["s2.s1", "done"]), done, [ACME])).toBe("Acme so far: none sent.");
    // the reported step stayed local, with its reason: no nudge
    const kept = { keptLocal: { reason: "needs the internal packages", category: "packages" as const } };
    expect(fleetNudge(st(["s1", "done"], ["s2", "done"]), { ...done, ...kept }, [ACME])).toBe("Acme so far: none sent.");
    const steps2 = steps(["s1", "done"], ["s2", "done"]).map((s) => (s.stepId === "s1" ? { ...s, fleet: kept } : s));
    expect(fleetNudge({ steps: steps2 }, done, [ACME])).toBe("Acme so far: none sent.");
  });

  it("adds no line without an integration on, on the task step or on reports other than done", () => {
    const t = { steps: steps(["s1", "done"], ["s2", "done"]) };
    expect(fleetNudge(t, report("s2", "done"), [])).toBeNull();
    expect(fleetNudge(t, report(TASK_STEP, "done"), [ACME])).toBeNull();
    expect(fleetNudge(t, report("s2", "active"), [ACME])).toBeNull();
    expect(fleetNudge(t, report("s2", "skipped"), [ACME])).toBeNull();
  });
});
