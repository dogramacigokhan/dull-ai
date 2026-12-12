import type { Project, Routine, RoutineStep, Task } from "@shared/types";
import { describe, expect, it } from "vitest";
import { guessProject, quickMatch } from "./match";

const AT = "2026-11-13T13:00:00.000Z";
const steps = (...titles: string[]): RoutineStep[] =>
  titles.map((title, i) => ({ id: `s${i + 1}`, title, detail: "" }));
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
const project = (id: string, name: string, kind: Project["kind"], over: Partial<Project> = {}): Project => ({
  id,
  name,
  path: `D:/Projects/${name}`,
  kind,
  description: "",
  exclusive: false,
  createdAt: AT,
  ...over,
});
const task = (title: string, over: Partial<Task> = {}): Task =>
  ({
    id: title,
    title,
    description: "",
    projectId: null,
    routine: null,
    status: "draft",
    createdAt: AT,
    startedAt: null,
    ...over,
  }) as Task;

const PROJECTS = [
  project("mygame", "MyGame", "unity"),
  project("myapp", "MyApp", "react-native"),
  project("web-tool", "web-tool", "web"),
  project("mywebgame", "MyWebGame", "js-game"),
];
const ROUTINES = [
  routine("ui-mock", {
    category: "design",
    whenToUse: "New or changed screens: a static HTML/CSS mock first.",
    steps: steps("Mock phone + desktop", "Your review"),
  }),
  routine("spike", {
    category: "research",
    whenToUse: "A throwaway probe or investigation: answer a question, measure something.",
  }),
  routine("small-feature", {
    whenToUse: "One contained feature or screen change that fits in one session.",
    steps: steps("Plan the change", "Implement", "Test"),
  }),
  routine("bug-fix", {
    whenToUse: "Something is broken: a crash, wrong behaviour, a regression or a failing test.",
    steps: steps("Reproduce", "Find the root cause", "Fix"),
  }),
  routine("feature", {
    category: "feature",
    whenToUse: "A bigger feature across several files or screens, with milestones.",
  }),
  routine("unity-change", {
    category: "feature",
    projectKinds: ["unity"],
    whenToUse: "A gameplay, UI or tooling change in a Unity project.",
  }),
];
const web = { projectId: "web-tool" };

describe("quickMatch", () => {
  it("scores the task's words against the routines and says which ones matched", () => {
    const m = quickMatch(task("App crashes on launch", web), PROJECTS, ROUTINES, []);
    expect(m?.routine.id).toBe("bug-fix");
    expect(m?.reason).toBe('Matches "crashes"');
    expect(m?.projectId).toBe("web-tool");
    expect(
      quickMatch(task("Try a few options for the settings mockup", web), PROJECTS, ROUTINES, [])?.routine.id,
    ).toBe("ui-mock");
  });

  it("learns the owner's words from tasks they started with a routine", () => {
    const past = [
      task("Profile card overflow", {
        status: "done",
        routine: { routineId: "spike" } as Task["routine"],
      }),
      task("Profile drag ghosting", {
        status: "draft",
        routine: { routineId: "bug-fix" } as Task["routine"],
      }), // drafts don't count
    ];
    const m = quickMatch(task("Profile sorting", web), PROJECTS, ROUTINES, past);
    expect(m?.routine.id).toBe("spike");
    expect(m?.reason).toBe('Matches "profile"');
  });

  it("keeps the project's default on ties and weak matches, a clearly better match replaces it", () => {
    const projects = [project("p", "Plain", "web", { defaultRoutineId: "small-feature" })];
    const weak = quickMatch(task("Quick pass over the settings", { projectId: "p" }), projects, ROUTINES, []);
    expect(weak).toMatchObject({ routine: { id: "small-feature" }, reason: "Project default" });
    const nothing = quickMatch(task("Settings", { projectId: "p" }), projects, ROUTINES, []);
    expect(nothing).toMatchObject({ routine: { id: "small-feature" }, reason: "Project default" });
    const strong = quickMatch(
      task("Broken build: crash and a regression", { projectId: "p" }),
      projects,
      ROUTINES,
      [],
    );
    expect(strong?.routine.id).toBe("bug-fix");
  });

  it("starts on the hinted routine while it fits, else matches as usual", () => {
    const projects = [project("p", "Plain", "web", { defaultRoutineId: "small-feature" })];
    expect(
      quickMatch(task("App crashes", { projectId: "p" }), projects, ROUTINES, [], "spike"),
    ).toMatchObject({
      routine: { id: "spike" },
      reason: "Picked for this task",
      projectId: "p",
    });
    // a Unity-only routine doesn't fit a web project; an archived or unknown one is ignored
    expect(quickMatch(task("App crashes", web), PROJECTS, ROUTINES, [], "unity-change")?.routine.id).toBe(
      "bug-fix",
    );
    const archived = ROUTINES.map((r) => (r.id === "spike" ? { ...r, archived: true } : r));
    expect(quickMatch(task("App crashes", web), PROJECTS, archived, [], "spike")?.routine.id).toBe("bug-fix");
    expect(quickMatch(task("App crashes", web), PROJECTS, ROUTINES, [], "gone")?.routine.id).toBe("bug-fix");
  });

  it("falls back to the most-run routine, else nothing", () => {
    const ran = ROUTINES.map((r) =>
      r.id === "feature" ? { ...r, stats: { runs: 4, done: 4, failed: 0 } } : r,
    );
    expect(quickMatch(task("Settings", web), PROJECTS, ran, [])).toMatchObject({
      routine: { id: "feature" },
      reason: "Most used",
    });
    expect(quickMatch(task("Settings", web), PROJECTS, ROUTINES, [])).toBeNull();
    expect(quickMatch(task("Fix the crash", web), PROJECTS, [], [])).toBeNull();
  });

  it("guesses the project when the task has none and filters routines by its kind", () => {
    const m = quickMatch(task("MyGame: gameplay tweak to the UI"), PROJECTS, ROUTINES, []);
    expect(m?.projectId).toBe("mygame");
    expect(m?.routine.id).toBe("unity-change");
    expect(quickMatch(task("Gameplay tweak", web), PROJECTS, ROUTINES, [])?.routine.id).not.toBe(
      "unity-change",
    );
  });
});

describe("guessProject", () => {
  const id = (text: string) => guessProject(text, PROJECTS)?.id ?? null;

  it("finds a mentioned project however its name is written", () => {
    expect(id("Fix the MyGame crash")).toBe("mygame");
    expect(id("my app: dark mode")).toBe("myapp");
    expect(id("My-Web-Game lighting")).toBe("mywebgame");
    const withLedger = [...PROJECTS, project("ledger", "ledger-web", "web")];
    expect(guessProject("Ledger chart labels", withLedger)?.id).toBe("ledger"); // a distinctive name word
    expect(id("mygames folder")).toBeNull(); // not inside another word
  });

  it("falls back to a kind cue that maps to one project", () => {
    expect(id("Unity editor freezes")).toBe("mygame");
    expect(id("React Native list is slow")).toBe("myapp"); // not the web project
    expect(id("three.js shadows")).toBe("mywebgame");
    expect(id("vite build warning")).toBe("web-tool");
    expect(guessProject("vite", [...PROJECTS, project("b", "Other", "web")])).toBeNull(); // two web projects
    expect(id("Make it faster")).toBeNull();
    expect(id("MyGame and MyApp icons")).toBeNull(); // two mentioned
  });
});
