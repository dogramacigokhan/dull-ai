import type { RoutineStep } from "@shared/types";
import { describe, expect, it } from "vitest";
import {
  cleanSteps,
  countChanges,
  isIncomplete,
  nextStepId,
  stepChange,
  stepPlaces,
  stepsReducer,
  type StepAction,
} from "./model";

const STEPS: RoutineStep[] = [
  { id: "s1", title: "Understand", detail: "Read the code", flags: { subAgent: "researcher" } },
  { id: "s2", title: "Implement", detail: "" },
  { id: "s3", title: "Test", detail: "" },
];
const titles = (steps: RoutineStep[]) => steps.map((s) => s.title);

describe("nextStepId", () => {
  it("continues the server's s<n> numbering, ignoring other ids", () => {
    expect(nextStepId(STEPS)).toBe("s4");
    expect(nextStepId([{ id: "x1", title: "a", detail: "" }])).toBe("s1");
    expect(nextStepId(STEPS, ["s9"])).toBe("s10");
  });
});

describe("stepsReducer", () => {
  it("inserts at the start, between two steps and at the end with fresh ids", () => {
    let steps = stepsReducer(STEPS, { type: "insert", index: 0, title: " Plan " });
    steps = stepsReducer(steps, { type: "insert", index: 2, title: "Migrate" });
    steps = stepsReducer(steps, { type: "insert", index: steps.length, title: "Report" });
    expect(titles(steps)).toEqual(["Plan", "Understand", "Migrate", "Implement", "Test", "Report"]);
    expect(new Set(steps.map((s) => s.id)).size).toBe(steps.length);
    expect(steps[0]).toEqual({ id: "s4", title: "Plan", detail: "" });
  });

  it("ignores an empty insert", () => {
    expect(stepsReducer(STEPS, { type: "insert", index: 1, title: "  " })).toBe(STEPS);
  });

  it("updates title and instructions, and replaces flags keeping only meaningful ones", () => {
    let steps = stepsReducer(STEPS, { type: "update", id: "s2", patch: { title: "Build", detail: "Do it" } });
    expect(steps[1]).toEqual({ id: "s2", title: "Build", detail: "Do it" });
    steps = stepsReducer(steps, {
      type: "update",
      id: "s2",
      patch: { flags: { askBeforeContinuing: true } },
    });
    expect(steps[1]?.flags).toEqual({ askBeforeContinuing: true });
    steps = stepsReducer(steps, {
      type: "update",
      id: "s1",
      patch: { flags: { askBeforeContinuing: false, subAgent: " " } },
    });
    expect(steps[0]).not.toHaveProperty("flags");
    // a text-only patch leaves the flags alone
    steps = stepsReducer(steps, { type: "update", id: "s2", patch: { title: "Build it" } });
    expect(steps[1]?.flags).toEqual({ askBeforeContinuing: true });
  });

  it("moves a step down and up, and ignores out-of-range moves", () => {
    expect(titles(stepsReducer(STEPS, { type: "move", from: 0, to: 2 }))).toEqual([
      "Implement",
      "Test",
      "Understand",
    ]);
    expect(titles(stepsReducer(STEPS, { type: "move", from: 2, to: 1 }))).toEqual([
      "Understand",
      "Test",
      "Implement",
    ]);
    expect(stepsReducer(STEPS, { type: "move", from: 0, to: -1 })).toBe(STEPS);
    expect(stepsReducer(STEPS, { type: "move", from: 2, to: 3 })).toBe(STEPS);
  });

  it("removes a step and restores it at its old place (undo)", () => {
    const removed = stepsReducer(STEPS, { type: "remove", id: "s2" });
    expect(titles(removed)).toEqual(["Understand", "Test"]);
    const restored = stepsReducer(removed, { type: "restore", step: STEPS[1]!, index: 1 });
    expect(restored).toEqual(STEPS);
  });

  it("gives a restored step a fresh id when its id was reused meanwhile", () => {
    const removed = stepsReducer(STEPS, { type: "remove", id: "s3" });
    const added = stepsReducer(removed, { type: "insert", index: 2, title: "New" }); // takes s3 again
    expect(added[2]?.id).toBe("s3");
    const restored = stepsReducer(added, { type: "restore", step: STEPS[2]!, index: 9 });
    expect(restored.map((s) => s.id)).toEqual(["s1", "s2", "s3", "s4"]);
    expect(restored[3]?.title).toBe("Test");
  });

  it("duplicates a step right after itself", () => {
    const steps = stepsReducer(STEPS, { type: "duplicate", id: "s1" });
    expect(titles(steps)).toEqual(["Understand", "Understand", "Implement", "Test"]);
    expect(steps[1]).toEqual({ ...STEPS[0], id: "s4" });
  });
});

describe("parallel groups", () => {
  // A | B C D (parallel) | E
  const step = (id: string, parallel = false): RoutineStep => ({
    id,
    title: id,
    detail: "",
    ...(parallel ? { flags: { parallel: true } } : {}),
  });
  const GROUP = [step("A"), step("B"), step("C", true), step("D", true), step("E")];
  /** "A|BCD|E": the stages, members run together. */
  const stages = (steps: RoutineStep[]) =>
    steps.map((s, i) => (i > 0 && !s.flags?.parallel ? "|" : "") + s.title).join("");
  const run = (...actions: StepAction[]) => stages(actions.reduce(stepsReducer, GROUP));

  it("sets and clears a step's own flag; the first step never keeps it", () => {
    expect(run({ type: "update", id: "E", patch: { flags: { parallel: true } } })).toBe("A|BCDE");
    expect(run({ type: "update", id: "C", patch: { flags: { parallel: false } } })).toBe("A|B|CD|E");
    expect(run({ type: "update", id: "A", patch: { flags: { parallel: true } } })).toBe("A|BCD|E");
    expect(
      run({ type: "update", id: "B", patch: { flags: { parallel: true, askBeforeContinuing: true } } }),
    ).toBe("ABCD|E");
  });

  it("removing a head makes the next member the head; undo puts it back at the head", () => {
    const removed = stepsReducer(GROUP, { type: "remove", id: "B" });
    expect(stages(removed)).toBe("A|CD|E");
    expect(removed[1]).toEqual(step("C"));
    const back = stepsReducer(removed, { type: "restore", step: GROUP[1]!, index: 1, ledNext: true });
    expect(stages(back)).toBe("A|BCD|E");
    // a member comes back into its group by its own flag
    const member = stepsReducer(stepsReducer(GROUP, { type: "remove", id: "D" }), {
      type: "restore",
      step: GROUP[3]!,
      index: 3,
    });
    expect(stages(member)).toBe("A|BCD|E");
  });

  it("moves into a group only between two members, keeps a member next to its own group, else alone", () => {
    expect(run({ type: "move", from: 0, to: 1 })).toBe("BACD|E"); // A lands between B and C: joins
    expect(run({ type: "move", from: 4, to: 3 })).toBe("A|BCED"); // E between C and D: joins
    expect(run({ type: "move", from: 4, to: 1 })).toBe("A|E|BCD"); // before the head: alone
    expect(run({ type: "move", from: 1, to: 3 })).toBe("A|CDB|E"); // the head after its own group: stays
    expect(run({ type: "move", from: 1, to: 2 })).toBe("A|CBD|E"); // inside its own group
    expect(run({ type: "move", from: 3, to: 4 })).toBe("A|BC|E|D"); // out past E: alone
    expect(run({ type: "move", from: 1, to: 0 })).toBe("B|A|CD|E"); // the head out to the top: the group goes on
  });

  it("an insert from a gap between members joins the group; a duplicate joins its original's group", () => {
    const inserted = stepsReducer(GROUP, { type: "insert", index: 2, title: "X" });
    expect(stages(inserted)).toBe("A|BXCD|E");
    expect(stages(stepsReducer(GROUP, { type: "insert", index: 4, title: "Y" }))).toBe("A|BCD|Y|E");
    expect(stages(stepsReducer(GROUP, { type: "insert", index: 1, title: "Z" }))).toBe("A|Z|BCD|E");
    expect(run({ type: "duplicate", id: "D" })).toBe("A|BCDD|E");
    expect(run({ type: "duplicate", id: "B" })).toBe("A|BBCD|E");
    expect(run({ type: "duplicate", id: "E" })).toBe("A|BCD|E|E");
  });

  it("numbers the editor's rows by stage, with the rail and the switch's hint", () => {
    expect(stepPlaces(GROUP)).toEqual([
      { label: "1" },
      { label: "2a", rail: "first" },
      {
        label: "2b",
        rail: "mid",
        hint: "Starts together with steps 2a and 2c; step 3 waits for the whole group.",
      },
      {
        label: "2c",
        rail: "last",
        hint: "Starts together with steps 2a and 2b; step 3 waits for the whole group.",
      },
      { label: "3" },
    ]);
    expect(stepPlaces([step("A"), step("B", true)])[1]?.hint).toBe("Starts together with step 1a.");
  });

  it("saves groups without their untitled steps, and counts a flag change as an edit", () => {
    const untitled = [step("A"), { ...step("B"), title: " " }, step("C", true), step("D", true)];
    expect(stages(cleanSteps(untitled))).toBe("A|CD");
    expect(cleanSteps([{ ...step("A"), flags: { parallel: true } }])[0]).not.toHaveProperty("flags");
    const toggled = stepsReducer(GROUP, { type: "update", id: "C", patch: { flags: {} } });
    expect(stepChange(GROUP, toggled[2]!)).toBe("edited");
    expect(countChanges(GROUP, toggled)).toBe(1);
  });
});

describe("cleanSteps", () => {
  it("trims, drops untitled steps and empty flags", () => {
    expect(
      cleanSteps([
        { id: "s1", title: " A ", detail: " x ", flags: {} },
        { id: "s2", title: "   ", detail: "gone" },
        { id: "s3", title: "B", detail: "", flags: { subAgent: "coder" } },
      ]),
    ).toEqual([
      { id: "s1", title: "A", detail: "x" },
      { id: "s3", title: "B", detail: "", flags: { subAgent: "coder" } },
    ]);
  });
});

describe("stepChange / countChanges", () => {
  it("labels added and edited steps", () => {
    expect(stepChange(STEPS, { id: "s9", title: "New", detail: "" })).toBe("added");
    expect(stepChange(STEPS, { ...STEPS[1]!, detail: "More" })).toBe("edited");
    expect(stepChange(STEPS, { ...STEPS[0]!, flags: undefined })).toBe("edited");
    expect(stepChange(STEPS, { ...STEPS[1]!, flags: {} })).toBeNull();
  });

  it("counts added, removed and edited steps plus one for a new order", () => {
    expect(countChanges(STEPS, STEPS)).toBe(0);
    let steps = stepsReducer(STEPS, { type: "insert", index: 3, title: "Report" });
    steps = stepsReducer(steps, { type: "remove", id: "s1" });
    steps = stepsReducer(steps, { type: "update", id: "s2", patch: { title: "Build" } });
    expect(countChanges(STEPS, steps)).toBe(3);
    expect(countChanges(STEPS, stepsReducer(STEPS, { type: "move", from: 0, to: 1 }))).toBe(1);
  });
});

describe("step kinds (agent | script | nested routine)", () => {
  const steps: RoutineStep[] = [
    {
      id: "s1",
      title: "Build",
      detail: "By hand: npm run build",
      flags: { subAgent: "coder", askBeforeContinuing: true },
    },
    { id: "s2", title: "Verify", detail: "", use: { routineId: "verify" } },
  ];

  it("switches kind and clears the other kind's field (and the sub-agent)", () => {
    const script = stepsReducer(steps, { type: "kind", id: "s1", kind: "script" });
    expect(script[0]).toEqual({
      id: "s1",
      title: "Build",
      detail: "By hand: npm run build",
      flags: { askBeforeContinuing: true },
      script: { run: "" },
    });
    const nested = stepsReducer(script, { type: "kind", id: "s1", kind: "routine", routineId: "release" });
    expect(nested[0]).not.toHaveProperty("script");
    expect(nested[0]?.use).toEqual({ routineId: "release" });
    const agent = stepsReducer(steps, { type: "kind", id: "s2", kind: "agent" });
    expect(agent[1]).toEqual({ id: "s2", title: "Verify", detail: "" });
    // same kind: nothing changes
    expect(stepsReducer(steps, { type: "kind", id: "s2", kind: "routine", routineId: "x" })).toEqual(steps);
  });

  it("updates a script or the nested routine, one replacing the other", () => {
    let next = stepsReducer(steps, {
      type: "update",
      id: "s2",
      patch: { use: { routineId: "verify", version: 2 } },
    });
    expect(next[1]?.use).toEqual({ routineId: "verify", version: 2 });
    next = stepsReducer(next, { type: "update", id: "s2", patch: { script: { run: "npm test" } } });
    expect(next[1]).not.toHaveProperty("use");
    expect(next[1]?.script).toEqual({ run: "npm test" });
  });

  it("round-trips use and script through cleanSteps, dropping defaults and empty kinds", () => {
    const saved: RoutineStep[] = [
      {
        id: "s1",
        title: "Clean",
        detail: "",
        script: { run: "rm -rf dist", shell: "pwsh", cwd: "app", timeoutSec: 60 },
      },
      { id: "s2", title: "Verify", detail: "", use: { routineId: "verify", version: 2 } },
    ];
    expect(cleanSteps(saved)).toEqual(saved);
    expect(
      cleanSteps([
        {
          id: "s1",
          title: "A",
          detail: "",
          script: { run: " npm test \n", shell: "bash", cwd: " ", timeoutSec: 600 },
        },
        { id: "s2", title: "B", detail: "", script: { run: "  " } },
        { id: "s3", title: "C", detail: "", use: { routineId: "" } },
        {
          id: "s4",
          title: "D",
          detail: "",
          use: { routineId: "v", name: "verify", guidelines: "g" },
          steps: [],
        },
      ]),
    ).toEqual([
      { id: "s1", title: "A", detail: "", script: { run: "npm test" } },
      { id: "s2", title: "B", detail: "" },
      { id: "s3", title: "C", detail: "" },
      { id: "s4", title: "D", detail: "", use: { routineId: "v" } },
    ]);
  });

  it("counts a kind change as an edit, but not spelled-out defaults", () => {
    const saved: RoutineStep = { id: "s1", title: "Test", detail: "", script: { run: "npm test" } };
    expect(
      stepChange([saved], { ...saved, script: { run: "npm test", shell: "bash", timeoutSec: 600 } }),
    ).toBeNull();
    expect(stepChange([saved], { ...saved, script: { run: "npm test -- --ci" } })).toBe("edited");
    expect(stepChange([saved], { id: "s1", title: "Test", detail: "" })).toBe("edited");
    expect(isIncomplete({ ...saved, script: { run: " " } })).toBe(true);
    expect(isIncomplete({ id: "s2", title: "V", detail: "", use: { routineId: "" } })).toBe(true);
    expect(isIncomplete(saved)).toBe(false);
  });
});
