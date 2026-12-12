// A task's steps for display (server/src/steps.ts): stage numbers with parallel groups, the current-step text.
import { describe, expect, it } from "vitest";
import type { RoutineStep, StepState, Task } from "../../shared/types.ts";
import { currentStepText, stepNumbers, stepStateLines } from "../src/steps.ts";

const step = (id: string, title: string, extra: Partial<RoutineStep> = {}): RoutineStep => ({ id, title, detail: "", ...extra });
const par = { flags: { parallel: true } };
/** 1 Plan · 2a iOS ∥ 2b Android (nested: 2b.1 Gradle ∥ 2b.2 Lint) · 3 Ship */
const routine = [
  step("s1", "Plan"), step("s2", "iOS"),
  step("s3", "Android", { ...par, use: { routineId: "android", version: 1 }, steps: [step("s3.s1", "Gradle"), step("s3.s2", "Lint", par)] }),
  step("s4", "Ship"),
];
const task = (states: StepState[]): Pick<Task, "steps" | "routine"> => ({
  steps: states, routine: { routineId: "r", name: "r", whenToUse: "", steps: routine, guidelines: "", baseVersion: 1, modified: false, custom: false },
});
const st = (stepId: string, status: StepState["status"] = "pending", extra: Partial<StepState> = {}): StepState => ({ stepId, status, ...extra });
const all = () => [st("s1"), st("s2"), st("s3"), st("s3.s1"), st("s3.s2"), st("s4")];

describe("stepNumbers", () => {
  it("numbers by stage, nested members too", () => {
    expect([...stepNumbers(task(all())).values()]).toEqual(["1", "2a", "2b", "2b.1a", "2b.1b", "3"]);
  });
  it("an added step joins the group before it only with its own parallel flag", () => {
    const states = [st("s1", "done"), st("x1", "active", { title: "Docs", parallel: true }), st("s2"), st("s3"), st("s4"), st("x2", "pending", { title: "Notes" })];
    expect([...stepNumbers(task(states)).values()]).toEqual(["1a", "1b", "2a", "2b", "3", "4"]);
  });
  it("without parallel steps a number is the position, as before", () => {
    const plain = { ...task([st("s1"), st("s2")]), routine: { ...task([]).routine!, steps: [step("s1", "A"), step("s2", "B")] } };
    expect([...stepNumbers(plain).values()]).toEqual(["1", "2"]);
  });
});

describe("currentStepText", () => {
  it("one current step: its stage number over the top-level stages", () => {
    const states = all().map((s) => (s.stepId === "s1" ? { ...s, status: "active" as const } : s));
    expect(currentStepText(task(states))).toBe(' · step 1/3 "Plan"');
  });
  it("two current members of one group read together", () => {
    const states = all().map((s) => (s.stepId === "s1" ? { ...s, status: "done" as const } : ["s2", "s3.s1"].includes(s.stepId) ? { ...s, status: "active" as const } : s));
    expect(currentStepText(task(states))).toBe(' · step 2a/3 "iOS"'); // 2b.1a is a different stage
    const both = all().map((s) => (["s2", "s3"].includes(s.stepId) ? { ...s, status: "active" as const } : s));
    expect(currentStepText(task(both))).toBe(' · steps 2a + 2b/3 "iOS" +1 more');
  });
  it("lines show the stage numbers, nested ones indented", () => {
    expect(stepStateLines(task(all()), false)[3]).toBe("   2b.1a. Gradle: pending");
  });
});

describe("archived steps (d-0062: Earlier work)", () => {
  /** Earlier work s1, s2 ∥ s3 (nested); the current work: an added x1, then s4. */
  const states = (archivedAt?: string) => [
    st("s1", "done", { archivedAt }), st("s2", "done", { archivedAt }), st("s3", "done", { archivedAt }),
    st("s3.s1", "done", { archivedAt }), st("s3.s2", "skipped", { archivedAt }),
    st("x1", "active", { title: "Follow-up" }), st("s4"),
  ];
  const archived = task(states("2026-11-25T10:00:00.000Z"));

  it("the current steps are numbered from 1 again; archived ones among themselves", () => {
    expect([...stepNumbers(archived).values()]).toEqual(["1", "2a", "2b", "2b.1a", "2b.1b", "1", "2"]);
    expect([...stepNumbers(task(states())).values()]).toEqual(["1", "2a", "2b", "2b.1a", "2b.1b", "3", "4"]);
  });

  it("the counter counts the current top-level stages only", () => {
    expect(currentStepText(archived)).toBe(' · step 1/2 "Follow-up"');
    expect(currentStepText(task(states()))).toBe(' · step 3/4 "Follow-up"');
  });

  it("lines: one Earlier work line first (top-level ids with ids), then the current steps", () => {
    expect(stepStateLines(archived, true)).toEqual([
      "Earlier work (archived, 3 steps): s1, s2, s3", "1. Follow-up (stepId x1): active", "2. Ship (stepId s4): pending",
    ]);
    expect(stepStateLines(archived, false)).toEqual(["Earlier work: 3 archived steps", "1. Follow-up: active", "2. Ship: pending"]);
    const one = task([st("s1", "done", { archivedAt: "2026-11-25T10:00:00.000Z" }), st("s2", "active")]);
    expect(stepStateLines(one, true)[0]).toBe("Earlier work (archived, 1 step): s1");
    expect(stepStateLines(one, false)[0]).toBe("Earlier work: 1 archived step");
    expect(stepStateLines(task(states()), true)[0]).toBe("1. Plan (stepId s1): done");
  });
});
