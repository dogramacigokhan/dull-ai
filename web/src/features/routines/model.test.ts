import type { Routine, RoutineStep, Task } from "@shared/types";
import { describe, expect, it } from "vitest";
import {
  applySuggestion,
  authorLine,
  favoritesOf,
  hasChanges,
  recentAgentChanges,
  routineNumbers,
  stepDiff,
  textDiff,
  withContext,
} from "./model";

const steps: RoutineStep[] = [
  { id: "s1", title: "Understand", detail: "" },
  { id: "s2", title: "Plan", detail: "" },
  { id: "s3", title: "Implement", detail: "" },
  { id: "s4", title: "Test", detail: "" },
  { id: "s5", title: "Report", detail: "" },
];
const show = (lines: { kind: string; text?: string; n?: string }[]) =>
  lines.map((l) =>
    l.kind === "gap" ? "…" : `${l.kind === "add" ? "+" : l.kind === "del" ? "-" : " "}${l.n ?? ""} ${l.text}`,
  );

describe("stepDiff", () => {
  it("shows an added step, and an edit as a deletion then an addition", () => {
    const after: RoutineStep[] = [
      steps[0]!,
      steps[1]!,
      { id: "s6", title: "Migrate", detail: "" },
      steps[2]!,
      { id: "s4", title: "Test and type-check", detail: "" },
      steps[4]!,
    ];
    expect(show(stepDiff(steps, after))).toEqual([
      " 1 Understand",
      " 2 Plan",
      "+3 Migrate",
      " 4 Implement",
      "-4 Test",
      "+5 Test and type-check",
      " 6 Report",
    ]);
  });

  it("marks a step whose title stayed but whose instructions changed", () => {
    const after = steps.map((s) => (s.id === "s2" ? { ...s, detail: "Ask first" } : s));
    expect(show(stepDiff(steps, after)).filter((l) => !l.startsWith(" "))).toEqual([
      "-2 Plan",
      "+2 Plan · details changed",
    ]);
  });

  it("names a change of kind, script or nested routine in words", () => {
    const before: RoutineStep[] = [
      { id: "s1", title: "Build", detail: "" },
      { id: "s2", title: "Verify", detail: "" },
      { id: "s3", title: "Lint", detail: "", script: { run: "npm run lint" } },
      { id: "s4", title: "Release", detail: "", use: { routineId: "release-build" } },
    ];
    const after: RoutineStep[] = [
      { id: "s1", title: "Build", detail: "", script: { run: "npm run build" } },
      { id: "s2", title: "Verify", detail: "", use: { routineId: "verify" } },
      { id: "s3", title: "Lint", detail: "", script: { run: "npm run lint -- --fix" } },
      { id: "s4", title: "Release", detail: "", use: { routineId: "release-build", version: 3 } },
      { id: "s5", title: "Smoke", detail: "", script: { run: "npm run smoke" } },
    ];
    expect(show(stepDiff(before, after)).filter((l) => l.startsWith("+"))).toEqual([
      "+1 Build · now a script",
      "+2 Verify · nests verify",
      "+3 Lint · script changed",
      "+4 Release · pins v3",
      "+5 Smoke · script",
    ]);
    expect(show(stepDiff(after, before)).filter((l) => l.startsWith("+"))).toEqual([
      "+1 Build · no longer a script",
      "+2 Verify · no longer nested",
      "+3 Lint · script changed",
      "+4 Release · follows the latest",
    ]);
    // spelled-out defaults are no change
    const same = [
      { ...before[2]!, script: { run: "npm run lint", shell: "bash" as const, timeoutSec: 600 } },
    ];
    expect(hasChanges(stepDiff([before[2]!], same))).toBe(false);
  });

  it("keeps one line of context around changes and folds the rest", () => {
    const after = steps.filter((s) => s.id !== "s5");
    expect(show(withContext(stepDiff(steps, after)))).toEqual(["…", " 4 Test", "-5 Report"]);
    expect(withContext(stepDiff(steps, steps))).toEqual([]);
  });
});

describe("parallel steps", () => {
  // Understand | Plan, Implement (parallel) | Test | Report
  const grouped = steps.map((s) => (s.id === "s3" ? { ...s, flags: { parallel: true } } : s));
  const stages = (list: RoutineStep[] | undefined) =>
    list?.map((s, i) => (i > 0 && !s.flags?.parallel ? "|" : "") + s.title).join("");

  it("numbers diff lines by stage and names a parallel flag change", () => {
    // unchanged lines take the new list's labels (Plan is now 2a)
    expect(show(withContext(stepDiff(steps, grouped)))).toEqual([
      " 2a Plan",
      "-3 Implement",
      "+2b Implement · now parallel",
      " 3 Test",
    ]);
    expect(show(stepDiff(grouped, steps)).filter((l) => !l.startsWith(" "))).toEqual([
      "-2b Implement",
      "+3 Implement · no longer parallel",
    ]);
  });

  it("keeps groups when applying a suggestion, like the server", () => {
    const routine = { steps: grouped, guidelines: "" };
    // between two members: joins their group; after the last one: the next stage
    expect(stages(applySuggestion(routine, { change: "add", stepId: "s2", text: "Docs" })?.steps)).toBe(
      "Understand|PlanDocsImplement|Test|Report",
    );
    expect(stages(applySuggestion(routine, { change: "add", stepId: "s3", text: "Docs" })?.steps)).toBe(
      "Understand|PlanImplement|Docs|Test|Report",
    );
    // removing the head: the next member leads the group
    expect(stages(applySuggestion(routine, { change: "remove", stepId: "s2", text: "" })?.steps)).toBe(
      "Understand|Implement|Test|Report",
    );
  });
});

describe("textDiff", () => {
  it("diffs guideline lines, ignoring blank lines", () => {
    expect(show(textDiff("- Ask first\n\n- Report", "- Check package.json, then ask\n- Report"))).toEqual([
      "- - Ask first",
      "+ - Check package.json, then ask",
      "  - Report",
    ]);
  });
});

describe("applySuggestion", () => {
  const routine = { steps, guidelines: "- Follow CLAUDE.md" };

  it("adds after the named step, or at the end", () => {
    expect(
      applySuggestion(routine, { change: "add", stepId: "s2", text: "Migrate" })?.steps.map((s) => s.title),
    ).toEqual(["Understand", "Plan", "Migrate", "Implement", "Test", "Report"]);
    expect(applySuggestion(routine, { change: "add", text: "Ship" })?.steps.at(-1)).toEqual({
      id: "s6",
      title: "Ship",
      detail: "",
    });
  });

  it("removes or retitles the named step, and gives up when it is gone", () => {
    expect(applySuggestion(routine, { change: "remove", stepId: "s4", text: "" })?.steps).toHaveLength(4);
    expect(
      applySuggestion(routine, { change: "edit", stepId: "s4", text: "Test and type-check" })?.steps[3],
    ).toEqual({ id: "s4", title: "Test and type-check", detail: "" });
    expect(applySuggestion(routine, { change: "edit", stepId: "s9", text: "x" })).toBeNull();
    // a retitled script / nested step keeps its kind
    const kinds = {
      steps: [
        { id: "s1", title: "Lint", detail: "", script: { run: "npm run lint" } },
        { id: "s2", title: "Verify", detail: "", use: { routineId: "verify", version: 2 } },
      ],
      guidelines: "",
    };
    expect(
      applySuggestion(kinds, { change: "edit", stepId: "s1", text: "Lint all" })?.steps[0]?.script,
    ).toEqual({
      run: "npm run lint",
    });
    expect(applySuggestion(kinds, { change: "add", stepId: "s1", text: "Fix" })?.steps[2]?.use).toEqual({
      routineId: "verify",
      version: 2,
    });
    expect(applySuggestion(routine, { change: "remove", text: "" })).toBeNull();
  });

  it("appends a guideline line in the list's bullet style", () => {
    expect(
      applySuggestion(routine, { change: "guideline", text: "Check package.json first" })?.guidelines,
    ).toBe("- Follow CLAUDE.md\n- Check package.json first");
    expect(
      applySuggestion({ steps, guidelines: "" }, { change: "guideline", text: "Be brief" })?.guidelines,
    ).toBe("Be brief");
  });
});

describe("routineNumbers", () => {
  const routine = {
    id: "bug-fix",
    stats: { runs: 4, done: 3, failed: 1 },
  } as Routine;
  const task = (status: Task["status"], extra: Partial<Task> = {}) =>
    ({
      status,
      routine: { routineId: "bug-fix" },
      suggestions: [],
      pending: [],
      startedAt: null,
      finishedAt: null,
      ...extra,
    }) as unknown as Task;

  it("counts live tasks, open suggestions, success and done durations", () => {
    const n = routineNumbers(routine, [
      task("running", {
        suggestions: [{ status: "open" }, { status: "dismissed" }] as Task["suggestions"],
      }),
      task("review"),
      task("done", { startedAt: "2026-11-13T10:00:00Z", finishedAt: "2026-11-13T10:20:00Z" }),
      task("done", { startedAt: "2026-11-13T11:00:00Z", finishedAt: "2026-11-13T11:40:00Z" }),
      { ...task("running"), routine: { routineId: "other" } } as Task,
    ]);
    expect(n).toMatchObject({ running: 1, needsYou: 1, suggestions: 1, success: 0.75 });
    expect([n.avgMs, n.minMs, n.maxMs].map((ms) => ms! / 60_000)).toEqual([30, 20, 40]);
  });
});

describe("favoritesOf", () => {
  it("keeps favorites that aren't archived, by name", () => {
    const r = (name: string, extra: Partial<Routine> = {}) =>
      ({ id: name, name, favorite: true, archived: false, ...extra }) as Routine;
    const list = [
      r("ui-polish"),
      r("bug-fix"),
      r("spike", { favorite: false }),
      r("old", { archived: true }),
      r("Release-2"),
      r("release-10"),
      { id: "feature", name: "feature", archived: false } as Routine, // no field = not a favorite
    ];
    expect(favoritesOf(list).map((x) => x.name)).toEqual(["bug-fix", "Release-2", "release-10", "ui-polish"]);
  });
});

describe("versions by agents", () => {
  const NOW = new Date("2026-11-14T12:00:00Z");
  const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000).toISOString();
  const version = (v: number, at: string, author?: Routine["versionAuthor"]) => ({
    version: v,
    whenToUse: "",
    steps: [],
    guidelines: "",
    note: `note v${v}`,
    at,
    ...(author ? { author } : {}),
  });
  const routine = (id: string, extra: Partial<Routine>) =>
    ({ id, name: id, archived: false, history: [], version: 1, updatedAt: hoursAgo(1), ...extra }) as Routine;
  const tasks = [{ id: "t1", title: "Ship 1.3" }] as Task[];

  it("lists agent and optimizer versions from the last 7 days, newest first, with the version before as Restore", () => {
    const routines = [
      routine("store-release", {
        version: 5,
        versionNote: "Step 3 now a script",
        versionAuthor: { by: "agent", agentId: "task:t1", taskId: "t1" },
        updatedAt: hoursAgo(2),
        history: [
          version(4, hoursAgo(30), { by: "optimizer", taskId: "t0" }),
          version(3, hoursAgo(40), { by: "owner" }),
          version(2, hoursAgo(24 * 9), { by: "agent", agentId: "dull" }),
          version(1, hoursAgo(24 * 20)),
        ],
      }),
      routine("feature", {
        version: 1,
        versionAuthor: { by: "agent", agentId: "dull" },
        updatedAt: hoursAgo(8),
      }),
      routine("old", { archived: true, version: 2, versionAuthor: { by: "agent" }, updatedAt: hoursAgo(1) }),
    ];
    const changes = recentAgentChanges(routines, NOW);
    expect(changes.map((c) => [c.routine.id, c.version, c.note, c.restore])).toEqual([
      ["store-release", 5, "Step 3 now a script", 4],
      ["feature", 1, "", null],
      ["store-release", 4, "note v4", 3],
    ]);
    expect(recentAgentChanges(routines, NOW, 1)).toHaveLength(1);
  });

  it("names who made a version and the task it came from", () => {
    expect(authorLine(undefined, tasks)).toEqual({ ai: false, text: null });
    expect(authorLine({ by: "owner" }, tasks)).toEqual({ ai: false, text: "by you" });
    expect(authorLine({ by: "agent", agentId: "task:t1", taskId: "t1" }, tasks)).toEqual({
      ai: true,
      text: "by agent · from",
      task: { id: "t1", title: "Ship 1.3" },
    });
    expect(authorLine({ by: "agent", agentId: "dull" }, tasks).text).toBe("by the Dull agent");
    expect(authorLine({ by: "optimizer", taskId: "t1" }, tasks).text).toBe("Improved after");
    expect(authorLine({ by: "optimizer", taskId: "gone" }, tasks)).toEqual({
      ai: true,
      text: "by the optimizer",
    });
  });
});
