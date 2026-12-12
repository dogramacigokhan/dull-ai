// The Dull agent's routine pick (taskRoutine.ts): which routines a task can take, a draft's or queued task's routine, a coordinator's
// pick on Auto (pick_routine), and the integration improvements draft's routine (integrations/reports.ts saveImprovementsDraft).
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Task } from "../../shared/types.ts";
import { flatSteps } from "../../shared/routineTree.ts";
import { db, draftTask, saveTask } from "../src/store.ts";
import { isSelfProject } from "../src/seed.ts";
import { createRoutine } from "../src/routines.ts";
import { pickRoutine, picksRoutine, routineForTask, setTaskRoutine } from "../src/taskRoutine.ts";
import { ownDraftChange, saveImprovementsDraft as saveFor, updatable } from "../src/integrations/reports.ts";
import type { Integration } from "../src/integrations/registry.ts";
import { installAcme } from "./acme.ts";

const step = (title: string, extra = {}) => ({ id: "", title, detail: "", ...extra });
const selfId = () => db.projects.find(isSelfProject)!.id;
const draft = (projectId: string | null = selfId()) => saveTask(draftTask("Fix the queue", "", projectId));

let acme: Integration;
const saveImprovementsDraft = (a: Parameters<typeof saveFor>[1]) => saveFor(acme, a);
beforeAll(() => { acme = installAcme(); });
beforeEach(() => { db.tasks = []; });

describe("routineForTask", () => {
  it("finds a routine by id or name; refuses unknown, archived, build and (on Dull's own project) integration routines", () => {
    const self = { projectId: selfId() };
    expect(routineForTask(" small-feature ", self).id).toBe("small-feature");
    expect(() => routineForTask("nope", self)).toThrow(/No routine "nope".*list_routines/);
    expect(() => routineForTask(" ", self)).toThrow(/No routine/);
    const old = createRoutine({ name: "Old way", steps: [step("Do it")] });
    expect(routineForTask("old WAY", self)).toBe(old);
    old.archived = true;
    expect(() => routineForTask(old.id, self)).toThrow(/No routine/);
    const build = createRoutine({ name: "Ship build", steps: [step("Build")] });
    build.build = { machineId: "local", projectId: selfId() } as never;
    expect(() => routineForTask(build.id, self)).toThrow(/build routine/);
    const fleet = createRoutine({ name: "Fleet work", steps: [step("Gather"), step("Report")], tags: ["acme-fleet"] });
    expect(() => routineForTask(fleet.id, self)).toThrow(/is work for an integration/);
    const onlyFleet = createRoutine({ name: "Device run", steps: [step("Run it on the Acme fleet")] });
    expect(() => routineForTask(onlyFleet.id, self)).toThrow(/is work for an integration/);
    expect(routineForTask(fleet.id, { projectId: null })).toBe(fleet);
  });
});

describe("setTaskRoutine", () => {
  it("gives a draft the routine as the owner's pick would: unmodified snapshot, integration steps dropped on Dull, Auto cleared", () => {
    const t = draft();
    t.autoRoutine = true;
    setTaskRoutine(t, "small-feature");
    const saved = db.routines.find((r) => r.id === "small-feature")!;
    expect(t.routine).toMatchObject({ routineId: "small-feature", name: saved.name, baseVersion: saved.version, modified: false, custom: false });
    expect(t.routine!.steps.some((s) => /acme/i.test(s.title) || s.use)).toBe(false);
    expect(t.autoRoutine).toBeUndefined();
    expect(t.steps).toEqual([]);
    const elsewhere = setTaskRoutine(draft(null), "small-feature");
    expect(elsewhere.routine!.steps.length).toBe(saved.steps.length);
  });

  it("re-resolves a queued task that never ran, moving its run count; refuses started and queued-after-running tasks", () => {
    const t = draft();
    setTaskRoutine(t, "spike");
    t.status = "queued";
    t.steps = [{ stepId: "s1", status: "pending" }];
    const runs = () => [db.routines.find((r) => r.id === "spike")!.stats.runs, db.routines.find((r) => r.id === "bug-fix")!.stats.runs];
    const [spike, bug] = runs();
    setTaskRoutine(t, "bug-fix");
    expect(t.routine!.routineId).toBe("bug-fix");
    expect(t.steps.length).toBe(t.routine!.steps.length);
    expect(t.steps.every((s) => s.status === "pending")).toBe(true);
    expect(runs()).toEqual([Math.max(0, spike! - 1), bug! + 1]);
    t.sessionId = "s_1";
    expect(() => setTaskRoutine(t, "spike")).toThrow(/queued after it ran/);
    const running = saveTask({ ...draft(), status: "running" } as Task);
    expect(() => setTaskRoutine(running, "spike")).toThrow(/is running/);
  });
});

describe("pickRoutine (Auto, d-0134)", () => {
  it("a started task adopts the routine: snapshot, its steps pending after the ones already added, Auto cleared, the run counted", () => {
    const t = saveTask({ ...draft(), status: "running", startedAt: "2026-12-07T10:00:00.000Z", autoRoutine: true } as Task);
    t.steps = [{ stepId: "x1", status: "done", title: "First look" }];
    const saved = db.routines.find((r) => r.id === "bug-fix")!;
    const runs = saved.stats.runs;
    expect(pickRoutine(t, "bug-fix")).toBe(saved);
    expect(t.routine).toMatchObject({ routineId: "bug-fix", baseVersion: saved.version, modified: false, custom: false });
    expect(t.autoRoutine).toBeUndefined();
    expect(t.steps[0]).toEqual({ stepId: "x1", status: "done", title: "First look" });
    expect(t.steps.slice(1).map((s) => s.stepId)).toEqual(flatSteps(t.routine!.steps).map((f) => f.step.id));
    expect(t.steps.slice(1).every((s) => s.status === "pending")).toBe(true);
    expect(saved.stats.runs).toBe(runs + 1);
    expect(saved.stats.lastRunAt).toBeTruthy();
    expect(() => pickRoutine(t, "spike")).toThrow(/already has routine "[^"]+": a task's routine is picked once/);
    expect(t.routine!.routineId).toBe("bug-fix");
  });

  it("refuses an unknown or build routine, changing nothing", () => {
    const t = saveTask({ ...draft(), status: "running" } as Task);
    expect(() => pickRoutine(t, "nope")).toThrow(/No routine "nope"/);
    const build = createRoutine({ name: "Ship it", steps: [step("Build")] });
    build.build = { machineId: "local", projectId: selfId() } as never;
    expect(() => pickRoutine(t, build.id)).toThrow(/build routine/);
    expect(t.routine).toBeNull();
    expect(t.steps).toEqual([]);
    expect(picksRoutine(t)).toBe(true);
    expect(picksRoutine({ routine: null, build: { by: "owner" } })).toBe(false);
  });
});

describe("integration improvements draft routine", () => {
  it("a new draft gets small-feature, a given routine replaces it, Auto stays, a bad id saves nothing", () => {
    const created = saveImprovementsDraft({ description: "- one", taskIds: [] }).dull!.draft;
    expect(created.routine?.routineId).toBe("small-feature");
    expect(saveImprovementsDraft({ description: "- two", taskIds: [], routineId: "bug-fix" }).dull!.draft.routine?.routineId).toBe("bug-fix");
    expect(created.description).toBe("- two");
    expect(() => saveImprovementsDraft({ description: "- three", taskIds: [], routineId: "nope" })).toThrow(/No routine "nope".*Nothing saved/);
    expect(created.description).toBe("- two");
    const held = draft();
    held.title = "Acme notes";
    held.autoRoutine = true;
    expect(saveImprovementsDraft({ description: "- four", taskIds: [], adopt: held.id }).dull!.draft.routine).toBeNull();
  });

  it("the Dull agent's own hold or routine change keeps its draft the one reports go into; the owner's edit doesn't", () => {
    const d = saveImprovementsDraft({ description: "- one", taskIds: [] }).dull!.draft;
    ownDraftChange(d, () => { d.routine = null; d.autoRoutine = true; saveTask(d); });
    expect(updatable(d)).toBe(true);
    const next = saveImprovementsDraft({ description: "- two", taskIds: [] }).dull!.draft;
    expect(next).toBe(d);
    expect(next.routine).toBeNull();
    ownDraftChange(d, () => setTaskRoutine(d, "bug-fix"));
    expect(updatable(d)).toBe(true);
    setTaskRoutine(d, "spike"); // not through ownDraftChange: as if the owner changed it
    expect(updatable(d)).toBe(false);
    expect(saveImprovementsDraft({ description: "- three", taskIds: [] }).dull?.draft).not.toBe(d);
  });
});
