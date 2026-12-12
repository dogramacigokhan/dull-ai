import { integrationMarks } from "@shared/dullProject";
import type { Project, Routine, RoutineStep } from "@shared/types";
import { describe, expect, it } from "vitest";
import {
  aiPick,
  commonParent,
  coordinatorChoice,
  customRoutine,
  openTab,
  routinesFor,
  routinesForTask,
  scheduledStart,
} from "./model";

const AT = "2026-11-13T13:00:00.000Z";
const routine = (id: string, over: Partial<Routine> = {}): Routine => ({
  id,
  name: id,
  category: "quick",
  whenToUse: "",
  steps: [],
  guidelines: "",
  projectKinds: [],
  tags: [],
  version: 1,
  history: [],
  stats: { runs: 0, done: 0, failed: 0 },
  archived: false,
  createdAt: AT,
  updatedAt: AT,
  ...over,
});
const unity = { kind: "unity" } as Project;
const step = (id: string, title: string, over: Partial<RoutineStep> = {}): RoutineStep => ({
  id,
  title,
  detail: "",
  ...over,
});

describe("new task", () => {
  it("offers routines that fit the project's kind and aren't archived", () => {
    const list = [
      routine("any"),
      routine("unity", { projectKinds: ["unity"] }),
      routine("web", { projectKinds: ["web"] }),
      routine("old", { archived: true }),
    ];
    expect(routinesFor(list, unity).map((r) => r.id)).toEqual(["any", "unity"]);
    expect(routinesFor(list, undefined).map((r) => r.id)).toEqual(["any", "unity", "web"]);
  });

  it("makes a custom routine with server-style step ids and the category to save it under", () => {
    const custom = customRoutine(
      {
        name: "dark-mode",
        whenToUse: "",
        steps: [
          { title: "Read", detail: "" },
          { title: "Build", detail: "x", script: { run: "npm run build" } },
          { title: "Verify", detail: "", use: { routineId: "verify" } },
        ],
        guidelines: "",
      },
      "feature",
    );
    expect(custom.steps.map((s) => s.id)).toEqual(["s1", "s2", "s3"]);
    expect([custom.steps[1]?.script, custom.steps[2]?.use]).toEqual([
      { run: "npm run build" },
      { routineId: "verify" },
    ]);
    expect([custom.routineId, custom.custom, custom.category]).toEqual([null, true, "feature"]);
  });

  it("opens the owner's tab, else the AI pick's, else the chosen routine's", () => {
    const list = [routine("m", { category: "design" })];
    const suggestion = {
      kind: "new" as const,
      routineId: null,
      newRoutine: null,
      category: "feature" as const,
      reason: "",
      projectId: null,
      suggestedBy: "opus",
      at: AT,
    };
    const chosen = { routineId: "m", steps: [] } as never;
    expect(openTab("design", { routine: null, routineSuggestion: suggestion }, list)).toBe("design");
    expect(openTab(null, { routine: chosen, routineSuggestion: suggestion }, list)).toBe("feature");
    expect(openTab(null, { routine: chosen, routineSuggestion: null }, list)).toBe("design");
    expect(openTab(null, { routine: null, routineSuggestion: null }, list)).toBe("quick");
  });

  it("runs the coordinator with the task's override, else the setting", () => {
    expect(coordinatorChoice({ model: null, effort: null }, { model: "opus", effort: "xhigh" })).toEqual({
      model: "opus",
      effort: "xhigh",
    });
    expect(coordinatorChoice({ model: "sonnet", effort: null }, { model: "opus" })).toEqual({
      model: "sonnet",
    });
  });
});

describe("Dull's own project", () => {
  const list = [
    routine("feature", {
      steps: [
        step("s1", "Build"),
        step("s2", "Test on the Example fleet"),
        step("s3", "Hand off", { use: { routineId: "fleet" } }),
      ],
    }),
    routine("fleet", { tags: ["example"], steps: [step("s1", "Queue")] }),
    routine("devices", { steps: [step("s1", "Run on example phones")] }),
    routine("plain", { steps: [step("s1", "Read")] }),
  ];
  const marks = integrationMarks([{ id: "example", name: "Example fleet", routineTag: "example" }]);
  const suggestion = {
    kind: "new" as const,
    routineId: null,
    category: "feature" as const,
    reason: "",
    projectId: null,
    suggestedBy: "opus",
    at: AT,
  };

  it("offers routines without integration work", () => {
    const shown = routinesForTask(list, true, marks);
    expect(shown.map((r) => r.id)).toEqual(["feature", "plain"]);
    expect(shown[0]?.steps.map((s) => s.title)).toEqual(["Build"]);
    expect(shown[1]).toBe(list[3]);
  });

  it("leaves other projects' routines as they are", () => {
    expect(routinesForTask(list, false, marks)).toBe(list);
  });

  it("drops the integration steps of the AI's new routine", () => {
    const draft = {
      name: "n",
      whenToUse: "",
      guidelines: "",
      steps: [
        { title: "Build", detail: "" },
        { title: "Hand off", detail: "", use: { routineId: "fleet" } },
      ],
    };
    const shown = routinesForTask(list, true, marks);
    expect(
      aiPick({ ...suggestion, newRoutine: draft }, shown, list, marks)?.routine.steps.map((s) => s.title),
    ).toEqual(["Build"]);
    expect(aiPick({ ...suggestion, newRoutine: draft }, list)?.routine.steps).toHaveLength(2);
    const onlyFleet = { ...draft, steps: [{ title: "Example fleet run", detail: "" }] };
    expect(aiPick({ ...suggestion, newRoutine: onlyFleet }, shown, list, marks)).toBeNull();
  });
});

describe("commonParent", () => {
  it("is the folder the projects share, slashes normalized", () => {
    expect(commonParent(["D:/Projects/A", "D:/Projects/B"])).toBe("D:/Projects");
    expect(commonParent(["D:\\Projects\\A", "d:/Projects/Games/B/"])).toBe("D:/Projects");
    expect(commonParent(["D:/Projects/A"])).toBe("D:/Projects");
    expect(commonParent(["D:/A"])).toBe("D:/");
  });
  it("is empty without projects or a shared root", () => {
    expect(commonParent([])).toBe("");
    expect(commonParent(["C:/Work/A", "D:/Projects/B"])).toBe("");
  });
});

describe("a scheduled start", () => {
  const now = new Date(2026, 10, 18, 14, 0);

  it("names the time or the task it waits for", () => {
    expect(scheduledStart({ startAt: new Date(2026, 10, 18, 22, 0).toISOString() }, now)).toEqual({
      button: "Schedule · tonight 22:00",
      short: "Tonight 22:00",
      toast: "Task scheduled for tonight 22:00",
    });
    expect(scheduledStart({ startAfter: "t1" }, now)).toEqual({
      button: "Start after task",
      short: "Start after task",
      toast: "Task waits for that task",
    });
  });

  it("is a plain start without one, or once its time has passed", () => {
    expect(scheduledStart({ startAt: null, startAfter: null }, now)).toBeNull();
    expect(scheduledStart({ startAt: new Date(2026, 10, 18, 13, 0).toISOString() }, now)).toBeNull();
  });
});
