// Nested routines: shared/routineTree.ts (pure).
import { describe, expect, it } from "vitest";
import type { Routine, RoutineStep, StepState } from "../../shared/types.ts";
import {
  flatSteps, joinedFlags, joinedStates, nestingError, parentId, resolveTree, rollUpAncestors, rollUpStatus, stageGroups, stageLabels, stepCounts,
  stepKind, usedIn,
} from "../../shared/routineTree.ts";

const step = (id: string, title: string, extra: Partial<RoutineStep> = {}): RoutineStep => ({ id, title, detail: "", ...extra });
const routine = (id: string, steps: RoutineStep[], extra: Partial<Routine> = {}): Routine => ({
  id, name: id, category: "quick", whenToUse: "", steps, guidelines: "", projectKinds: [], tags: [], version: 1, history: [],
  stats: { runs: 0, done: 0, failed: 0 }, archived: false, createdAt: "", updatedAt: "", ...extra,
});
const verify = routine("verify", [step("s1", "Type-check", { script: { run: "npm run typecheck" } }), step("s2", "Tests")], { guidelines: "Be quick." });
const build = routine("build", [step("s1", "Clean"), step("s2", "Verify", { use: { routineId: "verify" } }), step("s3", "Bundle")], { version: 3 });
const lib = [verify, build];

describe("stepKind / stepCounts", () => {
  it("derives the kind from the fields", () => {
    expect(stepKind(step("s1", "a"))).toBe("agent");
    expect(stepKind(step("s1", "a", { script: { run: "x" } }))).toBe("script");
    expect(stepKind(step("s1", "a", { use: { routineId: "verify" } }))).toBe("routine");
  });
  it("counts top-level steps only", () => {
    expect(stepCounts(build.steps)).toEqual({ steps: 3, parallel: 0, scripted: 0, nested: 1, stages: 3 });
    expect(stepCounts(verify.steps)).toEqual({ steps: 2, parallel: 0, scripted: 1, nested: 0, stages: 2 });
  });
  it("counts parallel members of groups of 2 or more and stages", () => {
    const par = { flags: { parallel: true } };
    const steps = [step("s1", "a", par), step("s2", "b"), step("s3", "c", par), step("s4", "d", par), step("s5", "e"), step("s6", "f", par)];
    expect(stepCounts(steps)).toEqual({ steps: 6, parallel: 5, scripted: 0, nested: 0, stages: 3 });
  });
});

describe("parallel groups", () => {
  const par = { flags: { parallel: true } };
  it("joins flagged siblings to the step before, never the first", () => {
    expect(joinedFlags([step("s1", "a", par), step("s2", "b"), step("s3", "c", par)])).toEqual([false, false, true]);
    expect(stageGroups([false, false, true, true, false])).toEqual([[0], [1, 2, 3], [4]]);
    expect(stageGroups([])).toEqual([]);
  });
  it("labels stages with letters for members", () => {
    expect(stageLabels([false, false, true, false])).toEqual(["1", "2a", "2b", "3"]);
    expect(stageLabels([false, true, false, true, true])).toEqual(["1a", "1b", "2a", "2b", "2c"]);
    const many = stageLabels([false, ...Array<boolean>(28).fill(true)]);
    expect([many[0], many[25], many[26], many[27], many[28]]).toEqual(["1a", "1z", "1aa", "1ab", "1ac"]);
  });
  it("takes an added step's own flag, else the snapshot's", () => {
    const byId = new Map([["s2", step("s2", "b", par)]]);
    expect(joinedStates([{ stepId: "s1" }, { stepId: "x1", parallel: true }, { stepId: "s2" }, { stepId: "x2" }], byId)).toEqual([false, true, true, false]);
    expect(joinedStates([{ stepId: "x1", parallel: true }], byId)).toEqual([false]);
  });
  it("numbers flat steps by stage, nested too, with the group's ids", () => {
    const inner = [step("s2.s1", "i1"), step("s2.s2", "i2", par)];
    const tree = [step("s1", "a"), step("s2", "b", { steps: inner }), step("s3", "c", par), step("s4", "d")];
    expect(flatSteps(tree).map((f) => `${f.number} ${f.step.id} ${f.group?.join("+") ?? "-"}`)).toEqual([
      "1 s1 -", "2a s2 s2+s3", "2a.1a s2.s1 s2.s1+s2.s2", "2a.1b s2.s2 s2.s1+s2.s2", "2b s3 s2+s3", "3 s4 -",
    ]);
  });
});

describe("nestingError", () => {
  it("accepts a valid nesting", () => {
    expect(nestingError("release", [step("s1", "Build", { use: { routineId: "build" } })], lib)).toBeNull();
  });
  it("rejects unknown and archived routines", () => {
    expect(nestingError(null, [step("s1", "X", { use: { routineId: "nope" } })], lib)).toMatch(/unknown/);
    expect(nestingError(null, [step("s1", "X", { use: { routineId: "old" } })], [...lib, routine("old", [], { archived: true })])).toMatch(/archived/);
  });
  it("rejects cycles, direct and indirect", () => {
    expect(nestingError("verify", [step("s1", "Self", { use: { routineId: "verify" } })], lib)).toMatch(/cycle/);
    expect(nestingError("verify", [step("s1", "Build", { use: { routineId: "build" } })], lib)).toMatch(/cycle: verify → build → verify/);
  });
  it("rejects nesting deeper than 3 levels", () => {
    const chain = [routine("a", [step("s1", "B", { use: { routineId: "b" } })]), routine("b", [step("s1", "C", { use: { routineId: "c" } })]),
      routine("c", [step("s1", "D", { use: { routineId: "d" } })]), routine("d", [step("s1", "Leaf")])];
    expect(nestingError(null, [step("s1", "B", { use: { routineId: "b" } })], chain)).toBeNull(); // b → c → d = 3 levels
    expect(nestingError(null, [step("s1", "A", { use: { routineId: "a" } })], chain)).toMatch(/levels deep/);
  });
});

describe("resolveTree / flatSteps", () => {
  it("expands nested routines with dotted ids, version, name and guidelines", () => {
    const tree = resolveTree([step("s1", "Bump"), step("s2", "Build", { use: { routineId: "build" } })], lib);
    expect(tree[1].use).toEqual({ routineId: "build", version: 3, name: "build" });
    expect(flatSteps(tree).map((f) => `${f.number} ${f.step.id} ${f.depth}`)).toEqual([
      "1 s1 0", "2 s2 0", "2.1 s2.s1 1", "2.2 s2.s2 1", "2.2.1 s2.s2.s1 2", "2.2.2 s2.s2.s2 2", "2.3 s2.s3 1",
    ]);
    expect(tree[1].steps![1].use).toEqual({ routineId: "verify", version: 1, name: "verify", guidelines: "Be quick." });
    expect(tree[1].steps![1].steps![0].script).toEqual({ run: "npm run typecheck" });
  });
  it("uses a pinned version from history", () => {
    const v2 = routine("verify", [step("s9", "New only")], { version: 2, history: [{ version: 1, whenToUse: "", steps: [step("s1", "Old")], guidelines: "", note: "", at: "" }] });
    const tree = resolveTree([step("s1", "V", { use: { routineId: "verify", version: 1 } })], [v2]);
    expect(tree[0].steps!.map((s) => s.title)).toEqual(["Old"]);
    expect(resolveTree([step("s1", "V", { use: { routineId: "verify" } })], [v2])[0].steps!.map((s) => s.title)).toEqual(["New only"]);
  });
  it("leaves missing or cyclic routines unresolved and is idempotent", () => {
    expect(resolveTree([step("s1", "X", { use: { routineId: "nope" } })], lib)[0].steps).toBeUndefined();
    const cyc = [routine("a", [step("s1", "B", { use: { routineId: "b" } })]), routine("b", [step("s1", "A", { use: { routineId: "a" } })])];
    const t = resolveTree([step("s1", "A", { use: { routineId: "a" } })], cyc, "a");
    expect(t[0].steps).toBeUndefined();
    const once = resolveTree([step("s2", "Build", { use: { routineId: "build" } })], lib);
    expect(resolveTree(once, lib)).toEqual(once);
  });
});

describe("usedIn", () => {
  it("lists routines nesting a routine", () => {
    expect(usedIn("verify", lib).map((u) => u.routine.id)).toEqual(["build"]);
    expect(usedIn("build", lib)).toEqual([]);
  });
});

describe("roll-up", () => {
  it("derives a parent status from its children", () => {
    expect(rollUpStatus(["pending", "pending"])).toBeNull();
    expect(rollUpStatus(["done", "pending"])).toBe("active");
    expect(rollUpStatus(["done", "waiting"])).toBe("waiting");
    expect(rollUpStatus(["done", "failed"])).toBe("failed");
    expect(rollUpStatus(["done", "skipped"])).toBe("done");
    expect(rollUpStatus(["skipped", "skipped"])).toBe("skipped");
  });
  it("updates every ancestor of a changed step", () => {
    const st = (stepId: string, status: StepState["status"], extra: Partial<StepState> = {}): StepState => ({ stepId, status, ...extra });
    const states = [st("s1", "done"), st("s2", "pending"), st("s2.s1", "done", { startedAt: "t1" }), st("s2.s2", "pending"),
      st("s2.s2.s1", "done", { startedAt: "t2" }), st("s2.s2.s2", "done")];
    const out = rollUpAncestors(states, "s2.s2.s2", "t9");
    expect(out.find((s) => s.stepId === "s2.s2")).toMatchObject({ status: "done", startedAt: "t2", finishedAt: "t9" });
    expect(out.find((s) => s.stepId === "s2")).toMatchObject({ status: "done", startedAt: "t1", finishedAt: "t9" });
    expect(parentId("s2.s2.s1")).toBe("s2.s2");
    expect(parentId("s2")).toBeNull();
  });
});
