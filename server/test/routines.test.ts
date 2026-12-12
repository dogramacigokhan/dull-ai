// Routine versioning, task snapshots and custom-save. Runs against a temp data dir (vitest.config.ts).
import { describe, expect, it } from "vitest";
import type { RoutineChangeSuggestion, Task, TaskRoutine } from "../../shared/types.ts";
import { db, saveTask } from "../src/store.ts";
import { isSelfProject } from "../src/seed.ts";
import { installAcme } from "./acme.ts";
import {
  applyOptimization, applySuggestion, createRoutine, discardOptimization, normalizeSteps, normalizeTaskRoutine, restoreRoutine, saveCustomRoutine, saveTaskRoutine,
  setSuggestionStatus, updateRoutine,
} from "../src/routines.ts";

const step = (id: string, title: string, detail = "") => ({ id, title, detail });

function draftTask(routine: TaskRoutine | null, extra: Partial<Task> = {}): Task {
  const t: Task = {
    id: `t_${Math.random().toString(36).slice(2, 8)}`, num: 1, title: "Dark mode toggle", description: "", projectId: null, folder: null, routine,
    status: "draft", permissionMode: "default", model: null, effort: null, sessionId: null, steps: [], reports: [], etaAt: null,
    pending: [], suggestions: [], routineSuggestion: null, optimization: null, lastText: "", error: null, costUsd: 0, turns: 0,
    queuedMessages: [], createdAt: "", updatedAt: "", startedAt: null, finishedAt: null, ...extra,
  };
  return saveTask(t);
}

describe("normalizeSteps", () => {
  it("keeps known ids, renumbers new and duplicate ones, drops untitled steps", () => {
    const out = normalizeSteps([step("s1", " A "), step("new", "B"), step("s1", "C"), step("x", "  ")], [step("s3", "old")]);
    expect(out.map((s) => [s.id, s.title])).toEqual([["s1", "A"], ["s4", "B"], ["s5", "C"]]);
  });

  it("keeps only meaningful flags", () => {
    const out = normalizeSteps([
      { ...step("s1", "A"), flags: { askBeforeContinuing: true, subAgent: " coder " } },
      { ...step("s2", "B"), flags: { askBeforeContinuing: false, subAgent: "" } },
    ]);
    expect(out[0].flags).toEqual({ askBeforeContinuing: true, subAgent: "coder" });
    expect(out[1]).not.toHaveProperty("flags");
  });

  it("round-trips nested routine and script steps", () => {
    const steps = [
      { ...step("s1", "Verify"), use: { routineId: "verify", version: 2 } },
      { ...step("s2", "Build", "By hand: npm run build"), script: { run: "npm ci\nnpm run build", shell: "pwsh" as const, cwd: "web", timeoutSec: 120 } },
    ];
    expect(normalizeSteps(steps)).toEqual(steps);
  });

  it("sanitizes use and script: use wins, bad fields drop, saved routines keep only the reference", () => {
    const [both, noId, badVersion, resolved] = normalizeSteps([
      { ...step("s1", "A"), use: { routineId: " verify " }, script: { run: "x" } },
      { ...step("s2", "B"), use: { routineId: " " }, script: { run: "  npm test \r\n  npm run lint  ", shell: "zsh" as never, cwd: "/abs", timeoutSec: 99999 } },
      { ...step("s3", "C"), use: { routineId: "v", version: 1.5 } },
      { ...step("s4", "D"), use: { routineId: "v", version: 3, name: "verify" }, steps: [step("s4.s1", "Inner")] },
    ]);
    expect(both).toEqual({ ...step("s1", "A"), use: { routineId: "verify" } });
    expect(noId).toEqual({ ...step("s2", "B"), script: { run: "npm test \n  npm run lint", timeoutSec: 3600 } });
    expect(badVersion.use).toEqual({ routineId: "v" });
    expect(resolved).toEqual({ ...step("s4", "D"), use: { routineId: "v", version: 3 } });
    const cwd = (c: string) => normalizeSteps([{ ...step("s1", "S"), script: { run: "x", cwd: c, timeoutSec: 0 } }])[0].script;
    for (const bad of ["C:/x", "\\\\server\\x", "../up", "a/../../b", "~/x", " . "]) expect(cwd(bad)).toEqual({ run: "x", timeoutSec: 1 });
    expect(cwd(" tools\\build/./ ")!.cwd).toBe("tools/build");
    expect(normalizeSteps([{ ...step("s1", "S"), script: { run: "   " } }])[0]).toEqual(step("s1", "S"));
  });

  it("keeps parallel, but never on a sibling list's first step (top level and resolved children)", () => {
    const par = { flags: { parallel: true } };
    const out = normalizeSteps([
      { ...step("s1", "A"), flags: { parallel: true, askBeforeContinuing: true } },
      { ...step("s2", "Nested"), use: { routineId: "v", version: 1 }, steps: [{ ...step("s2.s1", "In 1"), ...par }, { ...step("s2.s2", "In 2"), ...par }] },
      { ...step("s3", "B"), flags: { parallel: "yes" as never } },
      { ...step("s4", "C"), ...par },
    ], [], true);
    expect(out.map((s) => s.flags)).toEqual([{ askBeforeContinuing: true }, undefined, undefined, { parallel: true }]);
    expect(out[1].steps!.map((s) => s.flags)).toEqual([undefined, { parallel: true }]);
    expect(normalizeSteps([step("s1", "x"), { ...step("s2", "y"), ...par }]).map((s) => s.flags)).toEqual([undefined, { parallel: true }]);
  });

  it("keeps fleet only when true, on any step", () => {
    const out = normalizeSteps([
      { ...step("s1", "Device run"), flags: { fleet: true } },
      { ...step("s2", "B"), flags: { fleet: "yes" as never, subAgent: "coder" } },
      { ...step("s3", "C"), flags: { fleet: false } },
    ]);
    expect(out.map((s) => s.flags)).toEqual([{ fleet: true }, { subAgent: "coder" }, undefined]);
  });

  it("task trees keep resolved steps, with ids under their parent", () => {
    const [nested] = normalizeSteps([{ ...step("s2", "Verify"), use: { routineId: "verify", version: 1, name: "verify" }, steps: [step("s2.s1", "Lint"), step("x", "Test")] }], [], true);
    expect(nested.use).toEqual({ routineId: "verify", version: 1, name: "verify" });
    expect(nested.steps!.map((s) => s.id)).toEqual(["s2.s1", "s2.x"]);
  });
});

describe("routine versioning", () => {
  it("creates a new version only for content changes; old content moves to history", () => {
    const r = createRoutine({ name: "Versioned", category: "design", whenToUse: "w", steps: [step("s1", "One")] });
    expect(r).toMatchObject({ version: 1, category: "design", history: [] });

    updateRoutine(r.id, { name: "Renamed", category: "feature" });
    expect(r).toMatchObject({ version: 1, name: "Renamed", category: "feature" });

    updateRoutine(r.id, { steps: [step("s1", "One")] }); // same content
    expect(r.version).toBe(1);

    updateRoutine(r.id, { steps: [step("s1", "One"), step("new", "Two")], note: "Added a step" });
    expect(r).toMatchObject({ version: 2, versionNote: "Added a step" });
    expect(r.history[0]).toMatchObject({ version: 1, steps: [{ id: "s1", title: "One" }] });
  });

  it("tags: normalized on create and update (REST passes raw input), never a new version", () => {
    const r = createRoutine({ name: "Tagged", steps: [step("s1", "One")], tags: ["Unity", " App Store ", "unity"] });
    expect(r).toMatchObject({ version: 1, tags: ["unity", "app-store"] });
    updateRoutine(r.id, { tags: "mygame, unity" as unknown as string[] });
    expect(r).toMatchObject({ version: 1, tags: ["mygame", "unity"] });
    updateRoutine(r.id, { whenToUse: "w" });
    expect(r).toMatchObject({ version: 2, tags: ["mygame", "unity"] }); // a content change keeps them
    expect(createRoutine({ name: "Untagged", steps: [step("s1", "One")] }).tags).toEqual([]);
  });

  it("treats a flag change as a content change", () => {
    const r = createRoutine({ name: "Flagged", steps: [step("s1", "One")] });
    updateRoutine(r.id, { steps: [{ ...step("s1", "One"), flags: { askBeforeContinuing: true } }] });
    expect(r.version).toBe(2);
    expect(r.steps[0].flags).toEqual({ askBeforeContinuing: true });
    updateRoutine(r.id, { steps: [{ ...step("s1", "One"), flags: { askBeforeContinuing: true } }, { ...step("s2", "Two"), flags: { parallel: true } }] });
    updateRoutine(r.id, { steps: [{ ...step("s1", "One"), flags: { askBeforeContinuing: true } }, step("s2", "Two")] }); // parallel off
    expect(r.version).toBe(4);
    restoreRoutine(r.id, 3);
    expect(r.steps[1].flags).toEqual({ parallel: true });
    updateRoutine(r.id, { steps: [{ ...step("s1", "One"), flags: { askBeforeContinuing: true } }, { ...step("s2", "Two"), flags: { parallel: true, fleet: true } }] });
    expect(r.version).toBe(6); // fleet alone
    expect(r.steps[1].flags).toEqual({ parallel: true, fleet: true });
  });

  it("treats a script change as a content change", () => {
    const r = createRoutine({ name: "Scripted", steps: [{ ...step("s1", "Build"), script: { run: "npm run build" } }] });
    updateRoutine(r.id, { steps: [{ ...step("s1", "Build"), script: { run: "npm run build", shell: "bash", timeoutSec: 600 } }] }); // defaults
    expect(r.version).toBe(1);
    updateRoutine(r.id, { steps: [{ ...step("s1", "Build"), script: { run: "npm run build", cwd: "web" } }] });
    expect(r.version).toBe(2);
    expect(r.steps[0].script).toEqual({ run: "npm run build", cwd: "web" });
  });

  it("rejects nesting that makes a cycle or names an unknown routine (400), changing nothing", () => {
    const a = createRoutine({ name: "Nest A", steps: [step("s1", "One")] });
    const b = createRoutine({ name: "Nest B", steps: [{ ...step("s1", "A"), use: { routineId: a.id } }] });
    expect(b.steps[0].use).toEqual({ routineId: a.id });
    const cycle = () => updateRoutine(a.id, { name: "Renamed", steps: [step("s1", "One"), { ...step("s2", "B"), use: { routineId: b.id } }] });
    expect(cycle).toThrow(expect.objectContaining({ status: 400, message: expect.stringMatching(/cycle/) }));
    expect(a).toMatchObject({ name: "Nest A", version: 1 });
    expect(() => createRoutine({ name: "Nest C", steps: [{ ...step("s1", "X"), use: { routineId: "nope" } }] })).toThrow(/unknown routine/);
  });

  it("rejects an unknown category; a legacy one maps (an open page from before 2026-11-18)", () => {
    const r = createRoutine({ name: "Strict" });
    expect(r.category).toBe("quick");
    expect(() => updateRoutine(r.id, { category: "nope" as never })).toThrow(/category/i);
    updateRoutine(r.id, { category: "big-feature" as never });
    expect(r.category).toBe("feature");
    expect(createRoutine({ name: "Old page", category: "mock" as never }).category).toBe("design");
  });

  it("favorite: the owner's PATCH sets and clears it (absent = false), never a new version; non-booleans are a 400", () => {
    const r = createRoutine({ name: "Starred", steps: [step("s1", "One")], favorite: true });
    expect(r).not.toHaveProperty("favorite"); // create never sets it
    updateRoutine(r.id, { favorite: true });
    expect(r).toMatchObject({ version: 1, favorite: true });
    updateRoutine(r.id, { whenToUse: "w" });
    expect(r).toMatchObject({ version: 2, favorite: true }); // a content change keeps it
    updateRoutine(r.id, { favorite: false });
    expect(r.version).toBe(2);
    expect(r).not.toHaveProperty("favorite");
    expect(() => updateRoutine(r.id, { favorite: "yes" as never })).toThrow(expect.objectContaining({ status: 400, message: expect.stringMatching(/favorite/) }));
    expect(r).not.toHaveProperty("favorite");
  });
});

describe("version authors + restore", () => {
  const agent = { by: "agent" as const, agentId: "task:t_x", taskId: "t_x" };

  it("records who made each version and when; both move into history with it", () => {
    const r = createRoutine({ name: "Authored", steps: [step("s1", "One")] });
    expect(r).toMatchObject({ versionAuthor: { by: "owner" }, versionNote: "Created" });
    const createdAt = r.versionAt!;
    expect(createdAt).toBeTruthy();
    updateRoutine(r.id, { steps: [step("s1", "One"), step("new", "Two")], note: "Added a step" }, agent);
    expect(r).toMatchObject({ version: 2, versionAuthor: agent, versionNote: "Added a step" });
    expect(r.history[0]).toMatchObject({ version: 1, author: { by: "owner" }, note: "Created", at: createdAt });
    updateRoutine(r.id, { name: "Authored 2" }); // no content change: no version, the author stays
    expect(r).toMatchObject({ version: 2, versionAuthor: agent });
    updateRoutine(r.id, { guidelines: "Be brief" });
    expect(r.versionAuthor).toEqual({ by: "owner" });
    expect(r.history[0]).toMatchObject({ version: 2, author: agent });
  });

  it("an applied optimizer proposal is by the optimizer, from its task", () => {
    const r = createRoutine({ name: "Optimized", steps: [step("s1", "One")] });
    const t = draftTask(normalizeTaskRoutine({ routineId: r.id, name: r.name, whenToUse: "", steps: r.steps, guidelines: "", baseVersion: 1, modified: false, custom: false }), {
      optimization: { routineId: r.id, summary: "Split the step", whenToUse: "", steps: [step("s1", "One"), step("s2", "Two")], guidelines: "", changes: [], at: "" },
    });
    applyOptimization(t.id);
    expect(r).toMatchObject({ version: 2, versionAuthor: { by: "optimizer", taskId: t.id } });
  });

  it("restore saves vN+1 with an old version's content, by the owner", () => {
    const r = createRoutine({ name: "Restorable", whenToUse: "w1", steps: [step("s1", "One")], guidelines: "g1" });
    updateRoutine(r.id, { whenToUse: "w2", steps: [{ ...step("s1", "One"), script: { run: "npm test" } }], guidelines: "g2" }, agent);
    restoreRoutine(r.id, 1);
    expect(r).toMatchObject({ version: 3, versionNote: "Restored v1", versionAuthor: { by: "owner" }, whenToUse: "w1", guidelines: "g1" });
    expect(r.steps).toEqual([step("s1", "One")]);
    expect(r.history.map((h) => [h.version, h.author?.by])).toEqual([[2, "agent"], [1, "owner"]]);
  });

  it("restore refuses an unknown version, the current one, the current content and a deleted nested routine; archived is fine", () => {
    const child = createRoutine({ name: "Restore child", steps: [step("s1", "Inner")] });
    const r = createRoutine({ name: "Restore parent", steps: [{ ...step("s1", "Child"), use: { routineId: child.id } }] });
    updateRoutine(r.id, { steps: [step("s1", "Plain")] });
    updateRoutine(r.id, { steps: [{ ...step("s1", "Child"), use: { routineId: child.id } }] }); // v3 = v1's content
    expect(() => restoreRoutine(r.id, 9)).toThrow(expect.objectContaining({ status: 400, message: expect.stringMatching(/no v9/) }));
    expect(() => restoreRoutine(r.id, 3)).toThrow(/current version/);
    expect(() => restoreRoutine(r.id, 1)).toThrow(/same as the current/);
    expect(() => restoreRoutine(r.id, "2")).toThrow(/version number/);
    restoreRoutine(r.id, 2);
    child.archived = true; // archived since v3: restoring it still works
    restoreRoutine(r.id, 3);
    expect(r).toMatchObject({ version: 5, steps: [{ use: { routineId: child.id } }] });
    restoreRoutine(r.id, 4);
    db.routines.splice(db.routines.indexOf(child), 1); // gone: refused
    expect(() => restoreRoutine(r.id, 5)).toThrow(expect.objectContaining({ status: 400, message: expect.stringMatching(/unknown routine/) }));
    expect(r.version).toBe(6);
  });
});

describe("task routine snapshots", () => {
  it("marks a snapshot of a saved routine as modified only when it differs", () => {
    const r = createRoutine({ name: "Base", steps: [step("s1", "One")] });
    const same = normalizeTaskRoutine({ routineId: r.id, name: r.name, whenToUse: r.whenToUse, steps: r.steps, guidelines: r.guidelines, baseVersion: 1, modified: true, custom: true })!;
    expect(same).toMatchObject({ routineId: r.id, modified: false, custom: false });
    expect(same).not.toHaveProperty("category");
    const edited = normalizeTaskRoutine({ ...same, steps: [...r.steps, step("new", "Two")] })!;
    expect(edited.modified).toBe(true);
  });

  it("saving a started task's resolved tree keeps references, pinned only where the routine pinned them", () => {
    const child = createRoutine({ name: "Child", steps: [step("s1", "Inner")] });
    const parent = createRoutine({ name: "Parent", steps: [{ ...step("s1", "Latest"), use: { routineId: child.id } }, { ...step("s2", "Pinned"), use: { routineId: child.id, version: 1 } }] });
    const resolved = (id: string, title: string) => ({ ...step(id, title), use: { routineId: child.id, version: 1, name: "Child" }, steps: [step(`${id}.s1`, "Inner")] });
    const t = draftTask({ routineId: parent.id, name: "Parent", whenToUse: "", steps: [resolved("s1", "Latest"), resolved("s2", "Pinned"), step("s3", "Added")], guidelines: "", baseVersion: 1, modified: true, custom: false });
    saveTaskRoutine(t.id);
    expect(parent.version).toBe(2);
    expect(parent.steps.map((s) => s.use ?? null)).toEqual([{ routineId: child.id }, { routineId: child.id, version: 1 }, null]);
    expect(parent.steps.every((s) => !s.steps)).toBe(true);
  });

  it("Dull's own tasks: the snapshot drops integration steps and isn't modified by that; saving it back keeps them in the routine", () => {
    installAcme();
    const r = createRoutine({ name: "Small feature (Dull)", steps: [step("", "Plan"), step("", "Device run on the Acme fleet"), step("", "Review")] });
    const snap = (steps: ReturnType<typeof step>[], self: boolean) =>
      normalizeTaskRoutine({ routineId: r.id, name: r.name, whenToUse: r.whenToUse, steps, guidelines: r.guidelines, baseVersion: 1, modified: false, custom: false }, self)!;
    expect(snap(r.steps, true)).toMatchObject({ modified: false, steps: [r.steps[0], r.steps[2]] });
    expect(snap([r.steps[0]!, r.steps[2]!], true).modified).toBe(false);
    expect(snap([r.steps[0]!, r.steps[2]!], false).modified).toBe(true);
    const selfProject = db.projects.find(isSelfProject)!;
    const t = draftTask(snap([r.steps[0]!, step("s3", "Review twice"), step("new", "Ship")], true), { projectId: selfProject.id });
    saveTaskRoutine(t.id);
    expect(r.steps.map((s) => [s.id, s.title])).toEqual([["s1", "Plan"], ["s2", "Device run on the Acme fleet"], ["s3", "Review twice"], ["s4", "Ship"]]);
  });

  it("treats a snapshot without a saved routine as custom and keeps its category", () => {
    const tr = normalizeTaskRoutine({ routineId: null, name: "", whenToUse: "", steps: [step("", "Do it")], guidelines: "", baseVersion: null, modified: false, custom: false, category: "design" })!;
    expect(tr).toMatchObject({ routineId: null, custom: true, modified: true, category: "design", name: "Custom routine" });
    const legacy = (category: unknown) => normalizeTaskRoutine({ ...tr, category: category as never })!.category;
    expect([legacy("small-fix"), legacy("mock"), legacy("big-feature"), legacy("nope")]).toEqual(["quick", "design", "feature", undefined]);
  });
});

describe("applySuggestion", () => {
  const r = { steps: [step("s1", "Read"), step("s2", "Fix"), step("s3", "Test")], guidelines: "- Be brief" };
  it("adds after its step (or at the end) with a fresh id", () => {
    expect(applySuggestion(r, { change: "add", stepId: "s1", text: "Plan" })!.steps.map((s) => [s.id, s.title]))
      .toEqual([["s1", "Read"], ["s4", "Plan"], ["s2", "Fix"], ["s3", "Test"]]);
    expect(applySuggestion(r, { change: "add", text: "Ship" })!.steps.at(-1)).toEqual(step("s4", "Ship"));
  });
  it("removes and edits its step; null when the step is gone", () => {
    expect(applySuggestion(r, { change: "remove", stepId: "s2", text: "" })!.steps.map((s) => s.id)).toEqual(["s1", "s3"]);
    expect(applySuggestion(r, { change: "edit", stepId: "s3", text: "Test + lint" })!.steps[2]).toEqual(step("s3", "Test + lint"));
    expect(applySuggestion(r, { change: "edit", stepId: "s9", text: "x" })).toBeNull();
  });
  it("keeps parallel groups intact: an added step between members joins, a removed head hands over to the next member", () => {
    const par = { flags: { parallel: true } };
    const g = { steps: [step("s1", "Read"), step("s2", "iOS"), { ...step("s3", "Android"), ...par }, { ...step("s4", "Web"), ...par }, step("s5", "Ship")], guidelines: "" };
    expect(applySuggestion(g, { change: "add", stepId: "s2", text: "Mac" })!.steps.map((s) => `${s.title}${s.flags?.parallel ? "+" : ""}`))
      .toEqual(["Read", "iOS", "Mac+", "Android+", "Web+", "Ship"]);
    expect(applySuggestion(g, { change: "add", stepId: "s4", text: "Notes" })!.steps[4]).toEqual(step("s6", "Notes"));
    expect(applySuggestion(g, { change: "remove", stepId: "s2", text: "" })!.steps.map((s) => `${s.id}${s.flags?.parallel ? "+" : ""}`))
      .toEqual(["s1", "s3", "s4+", "s5"]);
    expect(applySuggestion(g, { change: "remove", stepId: "s3", text: "" })!.steps.map((s) => `${s.id}${s.flags?.parallel ? "+" : ""}`))
      .toEqual(["s1", "s2", "s4+", "s5"]);
  });
  it("appends a guideline, as a bullet when the last line is one", () => {
    expect(applySuggestion(r, { change: "guideline", text: "Check package.json" })!.guidelines).toBe("- Be brief\n- Check package.json");
    expect(applySuggestion({ ...r, guidelines: "" }, { change: "guideline", text: "Be brief" })!.guidelines).toBe("Be brief");
  });
});

describe("suggestion status + optimizer discard", () => {
  const suggestion = (id: string, over: Partial<RoutineChangeSuggestion> = {}): RoutineChangeSuggestion =>
    ({ id, source: "agent", change: "add", text: "Run lint", reason: "", status: "open", at: "", ...over });
  const linkedTask = () => {
    const r = createRoutine({ name: "Accepting", steps: [step("s1", "One")] });
    const t = draftTask(normalizeTaskRoutine({ routineId: r.id, name: r.name, whenToUse: "", steps: r.steps, guidelines: "", baseVersion: 1, modified: false, custom: false }),
      { suggestions: [suggestion("a"), suggestion("b", { change: "edit", stepId: "s7" }), suggestion("c")] });
    return { r, t };
  };

  it("accept applies the change as a new routine version and records it", () => {
    const { r, t } = linkedTask();
    setSuggestionStatus(t.id, "a", "accepted");
    expect(r).toMatchObject({ version: 2, versionNote: `Agent suggestion from "${t.title}"` });
    expect(r.steps.map((s) => s.title)).toEqual(["One", "Run lint"]);
    expect(t.suggestions[0]).toMatchObject({ status: "accepted", acceptedVersion: 2 });
    expect(setSuggestionStatus(t.id, "a", "accepted")).toBe(t); // same status: no-op
    expect(() => setSuggestionStatus(t.id, "a", "dismissed")).toThrow(/already in the routine/);
  });

  it("a suggestion whose step is gone can't be accepted, only dismissed (and reopened)", () => {
    const { r, t } = linkedTask();
    expect(() => setSuggestionStatus(t.id, "b", "accepted")).toThrow(/isn't in the routine/);
    expect(r.version).toBe(1);
    setSuggestionStatus(t.id, "b", "dismissed");
    expect(t.suggestions[1]!.status).toBe("dismissed");
    setSuggestionStatus(t.id, "b", "open");
    expect(t.suggestions[1]!.status).toBe("open");
    expect(() => setSuggestionStatus(t.id, "b", "nope")).toThrow(/status must be/);
    expect(() => setSuggestionStatus(t.id, "zz", "dismissed")).toThrow(/not found/);
  });

  it("needs a saved routine behind the task", () => {
    const t = draftTask(null, { suggestions: [suggestion("a")] });
    expect(() => setSuggestionStatus(t.id, "a", "accepted")).toThrow(/library/);
  });

  it("discard clears the optimizer's proposal", () => {
    const t = draftTask(null, { optimization: { routineId: null, summary: "", whenToUse: "", steps: [], guidelines: "", changes: [], at: "" } });
    expect(discardOptimization(t.id).optimization).toBeNull();
  });
});

describe("saveCustomRoutine", () => {
  const custom = (category?: TaskRoutine["category"]) =>
    normalizeTaskRoutine({ routineId: null, name: "Dark mode", whenToUse: "Add a dark mode", steps: [step("", "Add the theme"), step("", "Test")], guidelines: "no new packages", baseVersion: null, modified: false, custom: true, category })!;

  it("saves a custom routine with the owner's category and links the task to it", () => {
    const t = draftTask(custom("design"));
    const r = saveCustomRoutine(t.id)!;
    expect(r).toMatchObject({ name: "Dark mode", category: "design", version: 1, guidelines: "no new packages" });
    expect(r.steps.map((s) => s.title)).toEqual(["Add the theme", "Test"]);
    expect(db.routines).toContain(r);
    expect(t.routine).toMatchObject({ routineId: r.id, baseVersion: 1, modified: false, custom: true });
    expect(saveCustomRoutine(t.id)).toBeNull(); // already saved: no duplicate
  });

  it("falls back to the suggester's category, then quick", () => {
    const suggested = draftTask(custom(), {
      routineSuggestion: { kind: "new", routineId: null, newRoutine: null, category: "feature", reason: "", projectId: null, suggestedBy: "opus", at: "" },
    });
    expect(saveCustomRoutine(suggested.id)!.category).toBe("feature");
    expect(saveCustomRoutine(draftTask(custom()).id)!.category).toBe("quick");
  });

  it("leaves tasks with a saved routine or no routine alone", () => {
    const r = createRoutine({ name: "Library", steps: [step("s1", "One")] });
    const linked = draftTask(normalizeTaskRoutine({ routineId: r.id, name: r.name, whenToUse: "", steps: r.steps, guidelines: "", baseVersion: 1, modified: false, custom: false }));
    const before = db.routines.length;
    expect(saveCustomRoutine(linked.id)).toBeNull();
    expect(saveCustomRoutine(draftTask(null).id)).toBeNull();
    expect(db.routines.length).toBe(before);
  });
});
