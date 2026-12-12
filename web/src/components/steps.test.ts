import { flatSteps } from "@shared/routineTree";
import type { ScriptRun, Task, TaskEventEnvelope } from "@shared/types";
import { describe, expect, it } from "vitest";
import { stepProgress } from "@/lib/tasks";
import {
  childProgress,
  currentLine,
  currentLines,
  currentText,
  earlierSplit,
  findLine,
  latestScriptRun,
  routineStepLines,
  scriptFailed,
  scriptOutcome,
  stageChunks,
  stageTotal,
  stepLabel,
  taskStepLines,
} from "./steps";

const routine: Task["routine"] = {
  routineId: "small-feature",
  name: "small-feature",
  whenToUse: "",
  guidelines: "",
  baseVersion: 1,
  modified: false,
  custom: false,
  steps: [
    { id: "s1", title: "Understand", detail: "Read the code" },
    { id: "s2", title: "Implement", detail: "" },
    { id: "s3", title: "Test", detail: "" },
  ],
};
const NOW = new Date("2026-11-13T14:22:00Z");
/** stepProgress reads only steps + routine. */
const TASK = {} as Task;

describe("taskStepLines", () => {
  it("shows the routine's steps as todo before the first run", () => {
    const lines = taskStepLines({ routine, steps: [] }, NOW);
    expect(lines.map((l) => [l.n, l.title, l.state])).toEqual([
      [1, "Understand", "todo"],
      [2, "Implement", "todo"],
      [3, "Test", "todo"],
    ]);
  });

  it("names steps from the snapshot, keeps added steps in place without a number, and times them", () => {
    const lines = taskStepLines(
      {
        routine,
        steps: [
          {
            stepId: "s1",
            status: "done",
            startedAt: "2026-11-13T14:00:00Z",
            finishedAt: "2026-11-13T14:04:10Z",
          },
          {
            stepId: "migrate",
            status: "active",
            title: "Settings migration",
            startedAt: "2026-11-13T14:09:00Z",
            diverted: { kind: "added", reason: "old prefs" },
          },
          { stepId: "s2", status: "pending" },
          { stepId: "s3", status: "failed" },
        ],
      },
      NOW,
    );
    expect(lines.map((l) => [l.n, l.title, l.state, l.end])).toEqual([
      [1, "Understand", "done", "4m 10s"],
      [null, "Settings migration", "now", "13m"],
      [2, "Implement", "todo", undefined],
      [3, "Test", "fail", undefined],
    ]);
  });
});

describe("nested routines", () => {
  // store-release: s1 script, s2 nests release-build (s2.s1 script, s2.s2 nests verify), s3
  const nested: Task["routine"] = {
    ...routine!,
    steps: [
      { id: "s1", title: "Bump version", detail: "", script: { run: "npm version minor" } },
      {
        id: "s2",
        title: "Release build",
        detail: "",
        use: { routineId: "release-build", version: 3, name: "release-build" },
        steps: [
          { id: "s2.s1", title: "Clean", detail: "", script: { run: "rm -rf dist" } },
          {
            id: "s2.s2",
            title: "Verify",
            detail: "",
            use: { routineId: "verify", version: 2, name: "verify" },
            steps: [{ id: "s2.s2.s1", title: "Type-check", detail: "" }],
          },
        ],
      },
      { id: "s3", title: "Upload", detail: "" },
    ],
  };
  const states: Task["steps"] = [
    { stepId: "s1", status: "done", via: "agent" },
    { stepId: "s2", status: "active" },
    { stepId: "s2.s1", status: "done" },
    { stepId: "s2.s2", status: "active" },
    { stepId: "s2.s2.s1", status: "active" },
    { stepId: "s3", status: "pending" },
  ];

  it("draws one line per top-level step, nested steps as children with dotted numbers", () => {
    const lines = taskStepLines({ routine: nested, steps: states }, NOW);
    expect(lines.map((l) => [l.num, l.title, l.state, l.kind])).toEqual([
      ["1", "Bump version", "done", "script"],
      ["2", "Release build", "now", "routine"],
      ["3", "Upload", "todo", "agent"],
    ]);
    expect(lines[0]?.via).toBe("agent");
    expect(lines[1]?.nest).toEqual({ routineId: "release-build", name: "release-build", version: 3 });
    expect(lines[1]?.children?.map((c) => [c.n, c.num, c.title])).toEqual([
      [1, "2.1", "Clean"],
      [2, "2.2", "Verify"],
    ]);
    expect(lines[1]?.children?.[1]?.children?.[0]?.num).toBe("2.2.1");
  });

  it("counts a nested step's direct children, finds and follows the current step down the tree", () => {
    const lines = taskStepLines({ routine: nested, steps: states }, NOW);
    expect(childProgress(lines[1]!)).toEqual({ done: 1, total: 2 });
    expect(currentLine(lines)?.id).toBe("s2.s2.s1");
    expect(findLine(lines, "s2.s2")?.title).toBe("Verify");
    expect(stepProgress({ ...TASK, routine: nested, steps: states })).toEqual({ done: 1, total: 3 });
  });

  it("shows a resolved snapshot as a todo tree before the first run", () => {
    const lines = taskStepLines({ routine: nested, steps: [] }, NOW);
    expect(lines).toHaveLength(3);
    expect(lines[1]?.children?.map((c) => c.state)).toEqual(["todo", "todo"]);
  });

  it("labels a step by its dotted number and title, the raw id when it isn't in the tree", () => {
    const lines = taskStepLines({ routine: nested, steps: states }, NOW);
    expect(stepLabel(lines, "s1")).toBe("1 Bump version");
    expect(stepLabel(lines, "s2.s1")).toBe("2.1 Clean");
    expect(stepLabel(lines, "s2.s2.s1")).toBe("2.2.1 Type-check");
    expect(stepLabel(lines, "s9")).toBe("s9");
  });

  it("closes the gap a removed step leaves, at every level", () => {
    const without = states.filter((s) => s.stepId !== "s1" && s.stepId !== "s2.s1");
    const lines = taskStepLines({ routine: nested, steps: without }, NOW);
    expect(lines.map((l) => [l.n, l.num, l.title])).toEqual([
      [1, "1", "Release build"],
      [2, "2", "Upload"],
    ]);
    expect(stageTotal(lines)).toBe(2);
    expect(lines[0]?.children?.map((c) => [c.n, c.num, c.title])).toEqual([[1, "1.1", "Verify"]]);
    expect(stepLabel(lines, "s2.s2.s1")).toBe("1.1.1 Type-check");
  });

  it("renumbers reordered steps, nested steps under their parent's new number", () => {
    const byId = new Map(states.map((s) => [s.stepId, s]));
    const order = ["s1", "s3", "s2", "s2.s1", "s2.s2", "s2.s2.s1"];
    const lines = taskStepLines({ routine: nested, steps: order.map((id) => byId.get(id)!) }, NOW);
    expect(lines.map((l) => [l.num, l.title])).toEqual([
      ["1", "Bump version"],
      ["2", "Upload"],
      ["3", "Release build"],
    ]);
    expect(lines[2]?.children?.map((c) => c.num)).toEqual(["3.1", "3.2"]);
    expect(stepLabel(lines, "s2.s2.s1")).toBe("3.2.1 Type-check");
  });
});

describe("parallel groups", () => {
  // 1, 2a (nests verify: 2a.1, 2a.2a, 2a.2b), 2b, 2c, 3
  const parallel: Task["routine"] = {
    ...routine!,
    steps: [
      { id: "s1", title: "Bump version", detail: "" },
      {
        id: "s2",
        title: "Verify",
        detail: "",
        use: { routineId: "verify", version: 1, name: "verify" },
        steps: [
          { id: "s2.s1", title: "Lint", detail: "" },
          { id: "s2.s2", title: "Unit tests", detail: "" },
          { id: "s2.s3", title: "Type-check", detail: "", flags: { parallel: true } },
        ],
      },
      { id: "s3", title: "iOS build", detail: "", flags: { parallel: true } },
      { id: "s4", title: "Android build", detail: "", flags: { parallel: true } },
      { id: "s5", title: "Upload", detail: "" },
    ],
  };
  const show = (lines: ReturnType<typeof taskStepLines>) =>
    lines.map((l) => [l.n, l.label, l.num, l.group ? `${l.group.at}/${l.group.size}` : "-"]);

  it("labels a routine's steps by stage and places group members on the rail", () => {
    const lines = routineStepLines(parallel.steps);
    expect(show(lines)).toEqual([
      [1, "1", "1", "-"],
      [2, "2a", "2a", "first/3"],
      [2, "2b", "2b", "mid/3"],
      [2, "2c", "2c", "last/3"],
      [3, "3", "3", "-"],
    ]);
    expect(show(lines[1]!.children!)).toEqual([
      [1, "1", "2a.1", "-"],
      [2, "2a", "2a.2a", "first/2"],
      [2, "2b", "2a.2b", "last/2"],
    ]);
    expect(stageTotal(lines)).toBe(3);
    expect(stageChunks(lines).map((c) => c.map((l) => l.label))).toEqual([["1"], ["2a", "2b", "2c"], ["3"]]);
  });

  it("numbers an unrevised run exactly as the snapshot does", () => {
    const tree = flatSteps(parallel.steps);
    const lines = taskStepLines(
      { routine: parallel, steps: tree.map((f) => ({ stepId: f.step.id, status: "pending" as const })) },
      NOW,
    );
    const nums = (ls: ReturnType<typeof taskStepLines>): (string | null)[] =>
      ls.flatMap((l) => [l.num, ...nums(l.children ?? [])]);
    expect(nums(lines)).toEqual(tree.map((f) => f.number));
  });

  it("keeps the snapshot's labels in a run; an added parallel step joins the group before it, unnumbered", () => {
    const lines = taskStepLines(
      {
        routine: parallel,
        steps: [
          { stepId: "s1", status: "done" },
          { stepId: "s2", status: "active" },
          { stepId: "s2.s1", status: "done" },
          { stepId: "s2.s2", status: "active" },
          { stepId: "s2.s3", status: "active" },
          { stepId: "s3", status: "active" },
          { stepId: "s4", status: "done" },
          {
            stepId: "web",
            status: "pending",
            title: "Web build",
            parallel: true,
            diverted: { kind: "added", reason: "web too" },
          },
          { stepId: "s5", status: "pending" },
        ],
      },
      NOW,
    );
    expect(show(lines)).toEqual([
      [1, "1", "1", "-"],
      [2, "2a", "2a", "first/4"],
      [2, "2b", "2b", "mid/4"],
      [2, "2c", "2c", "mid/4"],
      [null, null, null, "last/4"],
      [3, "3", "3", "-"],
    ]);
    expect(lines[1]?.children?.map((c) => c.num)).toEqual(["2a.1", "2a.2a", "2a.2b"]);
    expect(stepLabel(lines, "s2.s3")).toBe("2a.2b Type-check");
    // several current members of one group, each as deep as it goes
    const current = currentLines(lines);
    expect(current.map((l) => l.id)).toEqual(["s2.s2", "s2.s3", "s3"]);
    expect(currentLine(lines)?.id).toBe("s2.s2");
    expect(currentText(current)).toEqual({ num: "2a.2a + 2a.2b + 2b", title: "Unit tests", more: 2 });
  });

  it("reads one current step as before and nothing when none is current", () => {
    const lines = routineStepLines(parallel.steps);
    expect(currentLines(lines)).toEqual([]);
    expect(currentText([])).toBeUndefined();
    expect(currentText([{ ...lines[0]!, state: "now" }])).toEqual({
      num: "1",
      title: "Bump version",
      more: 0,
    });
  });
});

describe("script runs", () => {
  const run = (stepId: string, outcome: ScriptRun["outcome"], seq: number): TaskEventEnvelope => ({
    seq,
    taskId: "t1",
    at: NOW.toISOString(),
    event: {
      kind: "script",
      run: {
        stepId,
        outcome,
        exitCode: outcome === "ok" ? 0 : outcome === "failed" ? 2 : null,
        durationMs: 12_000,
        output: "",
        command: "npm test",
        shell: "bash",
        cwd: "D:/p",
        by: "autopilot",
        at: NOW.toISOString(),
      },
    },
  });

  it("finds a step's latest run in the log", () => {
    const log = [
      run("s1", "failed", 1),
      run("s2", "ok", 2),
      run("s1", "ok", 3),
      { seq: 4, taskId: "t1", at: NOW.toISOString(), event: { kind: "user", text: "hi" } } as const,
    ];
    expect(latestScriptRun(log, "s1")?.outcome).toBe("ok");
    expect(latestScriptRun(log, "s3")).toBeUndefined();
  });

  it("reads failed, timed out, blocked and unstarted runs as failures; stopped is neutral", () => {
    const failing = (["ok", "failed", "timeout", "blocked", "error", "stopped"] as const).filter(
      scriptFailed,
    );
    expect(failing).toEqual(["failed", "timeout", "blocked", "error"]);
    expect(scriptOutcome({ outcome: "failed", exitCode: 2, durationMs: 12_000 })).toBe("exit 2 · 12s");
    expect(scriptOutcome({ outcome: "timeout", exitCode: null, durationMs: 600_000 })).toBe(
      "timed out · 10m",
    );
  });
});

describe("archived steps (Earlier work)", () => {
  // 1, 2 (nests release-build: 2.1, 2.2), 3a, 3b, 4a, 4b
  const earlier: Task["routine"] = {
    ...routine!,
    steps: [
      { id: "s1", title: "Understand", detail: "" },
      {
        id: "s2",
        title: "Release build",
        detail: "",
        use: { routineId: "release-build", version: 1, name: "release-build" },
        steps: [
          { id: "s2.s1", title: "Clean", detail: "" },
          { id: "s2.s2", title: "Verify", detail: "" },
        ],
      },
      { id: "s3", title: "Fix review", detail: "" },
      { id: "s4", title: "iOS build", detail: "", flags: { parallel: true } },
      { id: "s5", title: "Android build", detail: "" },
      { id: "s6", title: "Upload", detail: "", flags: { parallel: true } },
    ],
  };
  type Status = Task["steps"][number]["status"];
  /** Every step done unless `status` says otherwise; `archived` ids get archivedAt. */
  const lines = (archived: string[], status: Record<string, Status> = {}) =>
    taskStepLines(
      {
        routine: earlier,
        steps: ["s1", "s2", "s2.s1", "s2.s2", "s3", "s4", "s5", "s6"].map((stepId) => ({
          stepId,
          status: status[stepId] ?? "done",
          ...(archived.includes(stepId) ? { archivedAt: "2026-11-13T14:10:00Z" } : {}),
        })),
      },
      NOW,
    );
  const S2 = ["s1", "s2", "s2.s1", "s2.s2"];
  const show = (ls: ReturnType<typeof taskStepLines>) =>
    ls.map((l) => [l.id, l.n, l.num, l.group ? `${l.group.at}/${l.group.size}` : "-", l.archived ?? false]);
  const ids = (ls: readonly { id: string }[]) => ls.map((l) => l.id);

  it("puts archived steps first, numbered among themselves, and numbers the current steps from 1", () => {
    const ls = lines([...S2, "s3"], { s5: "active", s6: "pending" });
    // s4 joins s3 in the snapshot, but s3 is archived: the group doesn't cross into the current steps
    expect(show(ls)).toEqual([
      ["s1", 1, "1", "-", true],
      ["s2", 2, "2", "-", true],
      ["s3", 3, "3", "-", true],
      ["s4", 1, "1", "-", false],
      ["s5", 2, "2a", "first/2", false],
      ["s6", 2, "2b", "last/2", false],
    ]);
    expect(ls.map((l) => l.label)).toEqual(["1", "2", "3", "1", "2a", "2b"]);
    expect(ls[1]?.children?.map((c) => [c.num, c.title, c.state])).toEqual([
      ["2.1", "Clean", "done"],
      ["2.2", "Verify", "done"],
    ]);
    expect(stageTotal(ls)).toBe(2);
    expect(currentLine(ls)?.id).toBe("s5");
  });

  it("keeps a group archived whole as a group among the archived steps", () => {
    expect(show(lines([...S2, "s3", "s4"], { s6: "active" }))).toEqual([
      ["s1", 1, "1", "-", true],
      ["s2", 2, "2", "-", true],
      ["s3", 3, "3a", "first/2", true],
      ["s4", 3, "3b", "last/2", true],
      ["s5", 1, "1a", "first/2", false],
      ["s6", 1, "1b", "last/2", false],
    ]);
  });

  it("still finds and labels an archived step and its children", () => {
    const ls = lines(S2, { s3: "active" });
    expect(findLine(ls, "s2.s2")?.title).toBe("Verify");
    expect(stepLabel(ls, "s2.s1")).toBe("2.1 Clean");
    expect(stepLabel(ls, "s1")).toBe("1 Understand");
    expect(stepLabel(ls, "s3")).toBe("1a Fix review");
  });

  it("counts no stages when every step is archived", () => {
    const ls = lines([...S2, "s3", "s4", "s5", "s6"]);
    expect(ls.every((l) => l.archived)).toBe(true);
    expect(stageTotal(ls)).toBe(0);
  });

  describe("earlierSplit", () => {
    it("folds only the archived steps when the fold is off", () => {
      const ls = lines(S2, { s4: "active", s5: "pending", s6: "pending" });
      expect(ids(earlierSplit(ls, false).earlier)).toEqual(["s1", "s2"]);
      expect(ids(earlierSplit(ls, false).current)).toEqual(["s3", "s4", "s5", "s6"]);
    });

    it("with the fold on, also folds the current steps' leading stages that are all done or skipped", () => {
      // current stages: [s3 done, s4 skipped], [s5 active, s6 pending]
      const ls = lines(S2, { s4: "skipped", s5: "active", s6: "pending" });
      expect(ids(earlierSplit(ls, true).earlier)).toEqual(["s1", "s2", "s3", "s4"]);
      expect(ids(earlierSplit(ls, true).current)).toEqual(["s5", "s6"]);
    });

    it("stops at a parallel group with a running member; a finished stage after it stays current", () => {
      // nothing archived; stages: [s1 done], [s2 done], [s3 done, s4 active], [s5 done, s6 done]
      const ls = lines([], { s4: "active" });
      expect(ids(earlierSplit(ls, true).earlier)).toEqual(["s1", "s2"]);
      expect(ids(earlierSplit(ls, true).current)).toEqual(["s3", "s4", "s5", "s6"]);
    });

    it("folds every line when every current step is finished", () => {
      const ls = lines(S2);
      expect(earlierSplit(ls, true)).toEqual({ earlier: ls, current: [] });
    });

    it("keeps everything current when nothing is archived and the fold is off", () => {
      const ls = lines([], { s3: "active" });
      expect(earlierSplit(ls, false)).toEqual({ earlier: [], current: ls });
    });
  });
});
