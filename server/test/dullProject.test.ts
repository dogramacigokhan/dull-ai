// Dull's own tasks (shared/dullProject.ts): when a draft starts by itself, and routines without (then with again) their integration steps.
import { describe, expect, it } from "vitest";
import type { RoutineStep } from "../../shared/types.ts";
import { AUTO_START_MS, autoStartAt, integrationMarks, withIntegrationStepsBack, withoutIntegrationSteps } from "../../shared/dullProject.ts";

const step = (id: string, title: string, extra: Partial<RoutineStep> = {}): RoutineStep => ({ id, title, detail: "", ...extra });
const routines = [{ id: "fleet-handoff", tags: ["acme-fleet"] }, { id: "verify", tags: ["qa"] }];
// Acme (routineTag acme-fleet) marks; a broken integration marks nothing
const marks = integrationMarks([{ id: "acme", name: "Acme", routineTag: "Acme-Fleet" }, { id: "other", name: "Zed", routineTag: "qa", problem: "bad" }]);
const ids = (list: RoutineStep[]) => list.map((s) => s.id);

describe("autoStartAt", () => {
  const AT = "2026-11-23T10:00:00.000Z";
  const draft = { status: "draft" as const, routine: { name: "small-feature" } as never, updatedAt: AT };
  it("a draft with a routine on Dull's own project, 5 minutes after its last change; nothing else", () => {
    expect(autoStartAt(draft, true)).toBe(Date.parse(AT) + AUTO_START_MS);
    expect(autoStartAt(draft, false)).toBeNull();
    expect(autoStartAt({ ...draft, routine: null }, true)).toBeNull();
    expect(autoStartAt({ ...draft, status: "queued" }, true)).toBeNull();
  });
  it("never a scheduled job's follow-up (filedBy): a draft one waits for the owner", () => {
    expect(autoStartAt({ ...draft, filedBy: { taskId: "t_run", scheduleId: "sch_1" } }, true)).toBeNull();
  });
});

describe("withoutIntegrationSteps", () => {
  it("drops steps that name an integration and steps that nest a routine tagged with its routineTag", () => {
    const steps = [step("s1", "Plan"), step("s2", "Device run on the Acme fleet"), step("s3", "Hand off", { use: { routineId: "fleet-handoff" } }),
      step("s4", "Verify", { use: { routineId: "verify" } })];
    expect(ids(withoutIntegrationSteps(steps, routines, marks))).toEqual(["s1", "s4"]);
  });
  it("marks: tags lowercased, names and ids as whole words, nothing from an integration with a problem", () => {
    expect(marks).toEqual({ tags: ["acme-fleet"], names: ["Acme", "acme"] });
    const steps = [step("s1", "Acmeville notes"), step("s2", "Ask Zed"), step("s3", "ACME check")];
    expect(ids(withoutIntegrationSteps(steps, routines, marks))).toEqual(["s1", "s2"]);
  });
  it("walks into resolved nested steps", () => {
    const steps = [step("s1", "Verify", { use: { routineId: "verify" }, steps: [step("s1.s1", "Unit tests"), step("s1.s2", "acme smoke run")] })];
    const out = withoutIntegrationSteps(steps, routines, marks);
    expect(ids(out[0]!.steps!)).toEqual(["s1.s1"]);
    expect(steps[0]!.steps).toHaveLength(2); // not mutated
  });
  it("a parallel group whose head went: the next kept step heads it, the rest stay joined", () => {
    const steps = [step("s1", "Plan"), step("s2", "Acme run"), step("s3", "Lint", { flags: { parallel: true, subAgent: "mechanic" } }),
      step("s4", "Test", { flags: { parallel: true } }), step("s5", "Review")];
    const out = withoutIntegrationSteps(steps, routines, marks);
    expect(out.map((s) => [s.id, s.flags ?? null])).toEqual([["s1", null], ["s3", { subAgent: "mechanic" }], ["s4", { parallel: true }], ["s5", null]]);
  });
  it("a step joined to a kept step stays joined when an integration step between them goes", () => {
    const steps = [step("s1", "Code"), step("s2", "Acme build", { flags: { parallel: true } }), step("s3", "Docs", { flags: { parallel: true } })];
    expect(withoutIntegrationSteps(steps, routines, marks).map((s) => [s.id, !!s.flags?.parallel])).toEqual([["s1", false], ["s3", true]]);
  });
  it("the same array when nothing changes", () => {
    const steps = [step("s1", "Plan"), step("s2", "Verify", { use: { routineId: "verify" }, steps: [step("s2.s1", "Tests")] })];
    expect(withoutIntegrationSteps(steps, routines, marks)).toBe(steps);
  });
});

describe("withIntegrationStepsBack", () => {
  const full = [step("s1", "Plan"), step("s2", "Acme run"), step("s3", "Review"), step("s4", "Hand off", { use: { routineId: "fleet-handoff" } })];
  it("each goes back after the last step before it that is still there; added steps keep their place", () => {
    const edited = [step("s1", "Plan it"), step("s3", "Review"), step("s5", "Ship")];
    expect(ids(withIntegrationStepsBack(edited, full, routines, marks))).toEqual(["s1", "s2", "s3", "s4", "s5"]);
    expect(ids(withIntegrationStepsBack([step("s3", "Review")], full, routines, marks))).toEqual(["s2", "s3", "s4"]); // s1 went: s2 goes first
  });
  it("an integration step whose id an added step took gets a fresh id", () => {
    const edited = [step("s1", "Plan"), step("s2", "Write docs"), step("s3", "Review")];
    const out = withIntegrationStepsBack(edited, full, routines, marks);
    expect(out.map((s) => [s.id, s.title])).toEqual([["s1", "Plan"], ["s5", "Acme run"], ["s2", "Write docs"], ["s3", "Review"], ["s4", "Hand off"]]);
  });
  it("a step never taken out isn't put back twice", () => {
    expect(withIntegrationStepsBack(full, full, routines, marks)).toEqual(full);
    expect(withIntegrationStepsBack(withoutIntegrationSteps(full, routines, marks), full, routines, marks)).toEqual(full);
  });
});
