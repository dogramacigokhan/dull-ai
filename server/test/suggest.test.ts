// Suggester output normalisation (pure; never calls a model) + the "Ask AI" settings defaults.
import { describe, expect, it } from "vitest";
import type { Routine } from "../../shared/types.ts";
import { normalizeSuggestion, optimizedStep, type RawSuggestion } from "../src/assist.ts";
import { loadSettings } from "../src/store.ts";

const routine = (id: string, category: Routine["category"], over: Partial<Routine> = {}): Routine => ({
  id, name: id, category, whenToUse: "", steps: [], guidelines: "", projectKinds: [], tags: [], version: 1, history: [],
  stats: { runs: 0, done: 0, failed: 0 }, archived: false, createdAt: "", updatedAt: "", ...over,
});
const ctx = {
  routines: [routine("bug-fix", "quick", { whenToUse: "Something is broken", guidelines: "- smallest change" }), routine("feature", "feature")],
  projectIds: ["myapp"], hadProject: false, suggestedBy: "opus", at: "2026-11-13T15:00:00.000Z",
};
const raw = (r: Partial<RawSuggestion>): RawSuggestion => ({ kind: "existing", routineId: null, newRoutine: null, category: "quick", reason: "", projectId: null, ...r });
const draft = (over: Partial<NonNullable<RawSuggestion["newRoutine"]>> = {}): NonNullable<RawSuggestion["newRoutine"]> =>
  ({ name: "", whenToUse: "", steps: [{ title: "Reproduce", detail: "" }], guidelines: "", ...over });

describe("normalizeSuggestion", () => {
  it("uses a known routine as is, with its own category and a one-line reason", () => {
    const s = normalizeSuggestion(raw({
      routineId: "feature", category: "design", reason: "Several screens\n  and a   setting", newRoutine: draft({ name: "ignored" }),
    }), ctx);
    expect(s).toEqual({ kind: "existing", routineId: "feature", newRoutine: null, category: "feature", reason: "Several screens and a setting", projectId: null, suggestedBy: "opus", at: ctx.at });
  });

  it("clips a long reason", () => {
    expect(normalizeSuggestion(raw({ routineId: "bug-fix", reason: "word ".repeat(100) }), ctx).reason.length).toBeLessThanOrEqual(160);
  });

  it("keeps a tailored routine with its base, the base's category and the base's text where the draft has none", () => {
    const s = normalizeSuggestion(raw({
      kind: "tailored", routineId: "bug-fix", category: "design",
      newRoutine: draft({ steps: [
        { title: " Reproduce ", detail: " on device ", askBeforeContinuing: false, subAgent: null },
        { title: "Profile", detail: "", askBeforeContinuing: true, subAgent: " researcher " },
      ] }),
    }), ctx);
    expect(s.kind).toBe("tailored");
    expect(s.routineId).toBe("bug-fix");
    expect(s.category).toBe("quick");
    expect(s.newRoutine).toEqual({
      name: "bug-fix", whenToUse: "Something is broken", guidelines: "- smallest change",
      steps: [{ title: "Reproduce", detail: "on device" }, { title: "Profile", detail: "", flags: { askBeforeContinuing: true, subAgent: "researcher" } }],
    });
  });

  it("a tailored step kept from the base (same title) keeps its nested routine or script and flags", () => {
    const base = routine("release", "feature", { steps: [
      { id: "s1", title: "Verify", detail: "", use: { routineId: "verify" }, flags: { askBeforeContinuing: true } },
      { id: "s2", title: "Build", detail: "", script: { run: "npm run build" } },
    ] });
    const s = normalizeSuggestion(raw({ kind: "tailored", routineId: "release", newRoutine: draft({ steps: [
      { title: "Verify", detail: "all of it", askBeforeContinuing: false, subAgent: null },
      { title: "Build", detail: "", askBeforeContinuing: false, subAgent: "mechanic" },
      { title: "Ship", detail: "", askBeforeContinuing: false, subAgent: null },
    ] }) }), { ...ctx, routines: [base] });
    expect(s.newRoutine!.steps).toEqual([
      { title: "Verify", detail: "all of it", flags: { askBeforeContinuing: true }, use: { routineId: "verify" } },
      { title: "Build", detail: "", flags: { subAgent: "mechanic" }, script: { run: "npm run build" } },
      { title: "Ship", detail: "" },
    ]);
  });

  it("keeps parallel steps (never the first); a kept base step takes the draft's parallel, not the base's", () => {
    const base = routine("release", "release", { steps: [
      { id: "s1", title: "iOS", detail: "", script: { run: "ios" } },
      { id: "s2", title: "Android", detail: "", script: { run: "android" }, flags: { parallel: true } },
    ] });
    const s = normalizeSuggestion(raw({ kind: "tailored", routineId: "release", newRoutine: draft({ steps: [
      { title: "Android", detail: "", askBeforeContinuing: false, subAgent: null, parallel: true },
      { title: "iOS", detail: "", askBeforeContinuing: false, subAgent: null, parallel: true },
      { title: "Notes", detail: "", askBeforeContinuing: false, subAgent: null, parallel: false },
    ] }) }), { ...ctx, routines: [base] });
    expect(s.newRoutine!.steps).toEqual([
      { title: "Android", detail: "", script: { run: "android" } },
      { title: "iOS", detail: "", flags: { parallel: true }, script: { run: "ios" } },
      { title: "Notes", detail: "" },
    ]);
  });

  it("the optimizer's steps: kept flags by id, parallel from the model", () => {
    const b = { id: "s2", title: "Android", detail: "", flags: { parallel: true, askBeforeContinuing: true }, script: { run: "android" } };
    expect(optimizedStep({ id: "s2", title: "Android", detail: "d", parallel: false }, b))
      .toEqual({ id: "s2", title: "Android", detail: "d", flags: { askBeforeContinuing: true }, use: undefined, script: { run: "android" } });
    expect(optimizedStep({ id: "new", title: "Web", detail: "", parallel: true }, undefined).flags).toEqual({ parallel: true });
  });

  it("falls back to the routine as is when a tailored pick has no usable steps", () => {
    const s = normalizeSuggestion(raw({ kind: "tailored", routineId: "bug-fix", newRoutine: draft({ steps: [{ title: " ", detail: "" }] }) }), ctx);
    expect([s.kind, s.routineId, s.newRoutine]).toEqual(["existing", "bug-fix", null]);
  });

  it("makes a cleaned-up new routine when the id is unknown", () => {
    const s = normalizeSuggestion(raw({
      kind: "existing", routineId: "made-up", category: "weird",
      newRoutine: { name: " dark mode ", whenToUse: "When\ndark mode", steps: [{ title: " Add ", detail: " d " }, { title: " ", detail: "" }], guidelines: " g " },
    }), ctx);
    expect(s.kind).toBe("new");
    expect(s.routineId).toBeNull();
    expect(s.newRoutine).toEqual({ name: "dark mode", whenToUse: "When dark mode", steps: [{ title: "Add", detail: "d" }], guidelines: "g" });
    expect(s.category).toBe("quick"); // unknown category -> default
  });

  it("takes a new routine when the model says new, even next to a known id, and keeps its category", () => {
    const s = normalizeSuggestion(raw({ kind: "new", routineId: "bug-fix", category: "design", newRoutine: draft({ name: "n" }) }), ctx);
    expect([s.kind, s.routineId, s.category]).toEqual(["new", null, "design"]);
  });

  it("throws when there is neither a known routine nor a usable new one", () => {
    expect(() => normalizeSuggestion(raw({ routineId: "made-up" }), ctx)).toThrow(/no usable routine/);
    expect(() => normalizeSuggestion(raw({ kind: "new", newRoutine: draft({ name: "n", steps: [] }) }), ctx)).toThrow();
    expect(() => normalizeSuggestion(raw({ kind: "tailored", routineId: "made-up", newRoutine: draft() }), ctx)).toThrow(); // no base, no name
  });

  it("suggests a project only when the task had none and the id exists", () => {
    expect(normalizeSuggestion(raw({ routineId: "bug-fix", projectId: "myapp" }), ctx).projectId).toBe("myapp");
    expect(normalizeSuggestion(raw({ routineId: "bug-fix", projectId: "nope" }), ctx).projectId).toBeNull();
    expect(normalizeSuggestion(raw({ routineId: "bug-fix", projectId: "myapp" }), { ...ctx, hadProject: true }).projectId).toBeNull();
  });
});

describe("Ask AI settings", () => {
  it("runs the pick on Opus medium and asks only on a tap by default", () => {
    const s = loadSettings({ models: { assist: { model: "sonnet" } } }); // settings saved before the suggest role
    expect(s.models.suggest).toEqual({ model: "opus", effort: "medium" });
    expect(s.models.assist).toEqual({ model: "sonnet" });
    expect(s.autoAskAi).toBe(false);
    expect(loadSettings({ autoAskAi: true }).autoAskAi).toBe(true);
    expect(loadSettings({ autoAskAi: "yes" }).autoAskAi).toBe(false);
    expect(s.jiraUrl).toBe("");
    expect(loadSettings({ jiraUrl: "https://acme.atlassian.net" }).jiraUrl).toBe("https://acme.atlassian.net");
  });
});
