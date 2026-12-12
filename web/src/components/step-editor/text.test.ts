import type { RoutineStep } from "@shared/types";
import { describe, expect, it } from "vitest";
import { cleanSteps, countChanges, stepKey } from "./model";
import { stepsToText, textToSteps } from "./text";

const keys = (steps: readonly RoutineStep[]) => steps.map(stepKey);
const titles = (steps: readonly RoutineStep[]) => steps.map((s) => s.title);

const ROUTINE: RoutineStep[] = [
  {
    id: "s1",
    title: "Understand the code path",
    detail: "Read the relevant code and CLAUDE.md before changing anything.",
    flags: { subAgent: "researcher" },
  },
  {
    id: "s2",
    title: "Provide the template",
    detail: "Show it, apply edits until approved.",
    flags: { askBeforeContinuing: true },
  },
  { id: "s3", title: "Review", detail: "", flags: { subAgent: "design-critic", askBeforeContinuing: true } },
  {
    id: "s4",
    title: "Build",
    detail: "If it fails: run tools/build.sh by hand on the Mac.",
    script: {
      run: 'args=(ios)\n\nif [ "$X" = "1" ]; then\n  args+=(--fast)\nfi\ntools/build.sh "${args[@]}"',
      timeoutSec: 3600,
    },
  },
  {
    id: "s5",
    title: "Clean",
    detail: "",
    flags: { askBeforeContinuing: true },
    script: { run: "Remove-Item -Recurse dist", shell: "pwsh", cwd: "app/web", timeoutSec: 90 },
  },
  { id: "s6", title: "Ship it", detail: "", use: { routineId: "store-release", version: 3 } },
  { id: "s7", title: "Verify", detail: "", use: { routineId: "verify" } },
  {
    id: "s8",
    title: "Write it up [draft]",
    detail: "Sections:\n1. What changed\n2. Why\n\n```md\n3) not a step\n```\n- a bullet",
  },
];

describe("stepsToText", () => {
  it("writes numbered steps, non-default tags, commands in ``` blocks", () => {
    expect(stepsToText(ROUTINE.slice(0, 2))).toBe(
      "1. Understand the code path [researcher]\nRead the relevant code and CLAUDE.md before changing anything.\n\n" +
        "2. Provide the template [ask]\nShow it, apply edits until approved.",
    );
    expect(stepsToText([ROUTINE[4]!, ROUTINE[5]!, ROUTINE[2]!])).toBe(
      "1. Clean [script, pwsh, cwd: app/web, 90 s, ask]\n```\nRemove-Item -Recurse dist\n```\n\n" +
        "2. Ship it [routine: store-release v3]\n\n" +
        "3. Review [agent: design-critic, ask]",
    );
  });

  it("guards details that would read as steps and titles that end in brackets", () => {
    const text = stepsToText([ROUTINE[7]!]);
    expect(text).toContain("1. Write it up [draft] []\n");
    expect(text).toContain("\n 1. What changed\n 2. Why\n");
    expect(text).toContain("\n 3) not a step\n");
  });

  it("uses a longer fence when the command has one", () => {
    const step: RoutineStep = { id: "s1", title: "Doc", detail: "", script: { run: "cat <<EOF\n```\nEOF" } };
    expect(stepsToText([step])).toBe("1. Doc [script]\n````\ncat <<EOF\n```\nEOF\n````");
    expect(textToSteps(stepsToText([step]), [step]).steps[0]).toBe(step);
  });
});

describe("round trip", () => {
  it("reads back what it wrote: same steps, ids and no changes", () => {
    const { steps, problems } = textToSteps(stepsToText(ROUTINE), ROUTINE, { nesting: true });
    expect(keys(steps)).toEqual(keys(cleanSteps(ROUTINE)));
    expect(steps.map((s) => s.id)).toEqual(ROUTINE.map((s) => s.id));
    expect(countChanges(ROUTINE, steps)).toBe(0);
    expect(problems).toEqual([]);
    expect(steps[3]).toBe(ROUTINE[3]); // unchanged steps are the same objects
  });

  it("keeps a nested step in an editor without nesting", () => {
    const { steps, problems } = textToSteps(stepsToText(ROUTINE), ROUTINE);
    expect(keys(steps)).toEqual(keys(ROUTINE));
    expect(problems).toEqual([]);
  });

  it("writes and reads the fleet flag as [fleet]", () => {
    const fleet: RoutineStep[] = [{ id: "s1", title: "Run on phones", detail: "", flags: { fleet: true } }];
    expect(stepsToText(fleet)).toBe("1. Run on phones [fleet]");
    const back = textToSteps("1. Run on phones [fleet]", []).steps;
    expect(back[0]?.flags).toEqual({ fleet: true });
    expect(countChanges(fleet, textToSteps("1. Run on phones", fleet).steps)).toBe(1);
  });
});

describe("textToSteps", () => {
  it("reads the owner's example", () => {
    const text = [
      "1. Understand the code path",
      "Read the relevant code and CLAUDE.md before changing anything.",
      "",
      "2. Provide the template [ask]",
      "Show the template, apply the owner's edits until approved.",
      "",
      "3. Compare options [researcher]",
      "Three parallel researchers …",
      "",
      "4. Build [script, 60 min]",
      "```bash",
      "args=(ios)",
      'tools/build.sh "${args[@]}"',
      "```",
      "If it fails: run tools/build.sh by hand on the Mac.",
      "",
      "5. Ship it [routine: store-release v3]",
    ].join("\n");
    const { steps, problems } = textToSteps(text, [], { nesting: true });
    expect(problems).toEqual([]);
    expect(steps).toEqual([
      {
        id: "s1",
        title: "Understand the code path",
        detail: "Read the relevant code and CLAUDE.md before changing anything.",
      },
      {
        id: "s2",
        title: "Provide the template",
        detail: "Show the template, apply the owner's edits until approved.",
        flags: { askBeforeContinuing: true },
      },
      {
        id: "s3",
        title: "Compare options",
        detail: "Three parallel researchers …",
        flags: { subAgent: "researcher" },
      },
      {
        id: "s4",
        title: "Build",
        detail: "If it fails: run tools/build.sh by hand on the Mac.",
        script: { run: 'args=(ios)\ntools/build.sh "${args[@]}"', timeoutSec: 3600 },
      },
      { id: "s5", title: "Ship it", detail: "", use: { routineId: "store-release", version: 3 } },
    ]);
  });

  it("ignores the numbers: order is position, and writing renumbers", () => {
    const { steps } = textToSteps("3. A\n7) B\nmore about B\n\n1. C [Coder, ASK]", []);
    expect(titles(steps)).toEqual(["A", "B", "C"]);
    expect(steps[1]?.detail).toBe("more about B");
    expect(steps[2]?.flags).toEqual({ subAgent: "coder", askBeforeContinuing: true });
    expect(stepsToText(steps)).toBe("1. A\n\n2. B\nmore about B\n\n3. C [coder, ask]");
  });

  it("without numbers, blank lines separate steps (first line = title)", () => {
    expect(titles(textToSteps("Plan\n\nBuild\n\nTest", []).steps)).toEqual(["Plan", "Build", "Test"]);
    const { steps } = textToSteps("Plan [ask]\nthink first\n\n\nDeploy [script]\n```\na\n\nb\n```", []);
    expect(steps).toEqual([
      { id: "s1", title: "Plan", detail: "think first", flags: { askBeforeContinuing: true } },
      { id: "s2", title: "Deploy", detail: "", script: { run: "a\n\nb" } },
    ]);
    // text before the first numbered step is read the same way
    expect(titles(textToSteps("Plan\n\nBuild\n\n3. Test", []).steps)).toEqual(["Plan", "Build", "Test"]);
  });

  it("keeps ids through a reorder and a rename; a new step gets a fresh id", () => {
    const before = ROUTINE.slice(0, 3);
    const reordered = textToSteps(
      "1. Review\n\n2. Understand the code path\n\n3. Provide the template",
      before,
    );
    expect(reordered.steps.map((s) => s.id)).toEqual(["s3", "s1", "s2"]);

    const renamed = textToSteps(
      "1. Understand the code\n\n2. Provide the template\n\n3. Review\n\n4. Ship",
      before,
    );
    expect(renamed.steps.map((s) => s.id)).toEqual(["s1", "s2", "s3", "s4"]);
    expect(renamed.steps[0]?.detail).toBe("");

    // fresh ids skip the saved steps' ids, so a removed step's id never comes back for another one
    const fresh = textToSteps("1. Review\n\n2. Ship", [before[2]!], { original: before });
    expect(fresh.steps.map((s) => s.id)).toEqual(["s3", "s4"]);
  });

  it("gives a cut-and-pasted step its saved id back", () => {
    const saved = ROUTINE.slice(0, 3);
    const cut = textToSteps(stepsToText(saved.slice(1)), saved).steps;
    expect(cut.map((s) => s.id)).toEqual(["s2", "s3"]);
    const pasted = textToSteps(stepsToText([...cut, saved[0]!]), cut, { original: saved }).steps;
    expect(pasted.map((s) => s.id)).toEqual(["s2", "s3", "s1"]);
    expect(countChanges(saved, pasted)).toBe(1); // only the order
  });

  it("keeps a ``` block of a step without [script] in its detail", () => {
    const { steps } = textToSteps("1. Explain\nUse this:\n```ts\nconst a = 1;\n```", []);
    expect(steps[0]).toEqual({ id: "s1", title: "Explain", detail: "Use this:\n```ts\nconst a = 1;\n```" });
  });

  it("ends a ``` block left open with its step; a numbered line still starts the next", () => {
    const { steps } = textToSteps("1. Build [script]\n```\nnpm run build\n2. Test", []);
    expect(steps.map((s) => s.script?.run)).toEqual(["npm run build", undefined]);
  });

  it("reads script options as a script step, pwsh from the fence too", () => {
    const { steps } = textToSteps("1. A [timeout: 5 min, cwd: tools]\n```powershell\nls\n```", []);
    expect(steps[0]?.script).toEqual({ run: "ls", shell: "pwsh", cwd: "tools", timeoutSec: 300 });
  });
});

describe("parallel steps", () => {
  const BUILDS: RoutineStep[] = [
    { id: "s1", title: "Bump version", detail: "" },
    { id: "s2", title: "iOS build", detail: "", script: { run: "build ios" } },
    {
      id: "s3",
      title: "Android build",
      detail: "1a. not a step",
      flags: { parallel: true },
      script: { run: "build android" },
    },
    { id: "s4", title: "Web build", detail: "", flags: { parallel: true, subAgent: "coder" } },
    { id: "s5", title: "Upload", detail: "" },
  ];

  it("writes a group's members with letters and reads them back as one group", () => {
    const text = stepsToText(BUILDS);
    expect(text).toBe(
      "1. Bump version\n\n" +
        "2a. iOS build [script]\n```\nbuild ios\n```\n\n" +
        "2b. Android build [script]\n```\nbuild android\n```\n 1a. not a step\n\n" +
        "2c. Web build [coder]\n\n" +
        "3. Upload",
    );
    const { steps, problems } = textToSteps(text, BUILDS);
    expect(problems).toEqual([]);
    expect(steps).toEqual(BUILDS);
    expect(steps[2]).toBe(BUILDS[2]); // unchanged = the same object
    expect(countChanges(BUILDS, steps)).toBe(0);
  });

  it("joins a lettered step to the one before only when the numbers match", () => {
    const parallel = (text: string) => textToSteps(text, []).steps.map((s) => !!s.flags?.parallel);
    expect(parallel("1. A\n2. B\n2b. C\n2c) D\n3. E")).toEqual([false, false, true, true, false]);
    expect(parallel("1. A\n2a. B\n2b. C")).toEqual([false, false, true]);
    // a lone "3b." after "2." is sequential; so is "2." after "2.", and a first step
    expect(parallel("1. A\n2. B\n3b. C")).toEqual([false, false, false]);
    expect(parallel("2. A\n2. B")).toEqual([false, false]);
    expect(parallel("1b. A\n1c. B")).toEqual([false, true]);
  });

  it("names problems by stage label", () => {
    expect(textToSteps("1. A\n\n2a. B\n\n2b. [ask, soon]", []).problems).toEqual([
      "Step 2b: unknown tag “soon” (left in the title)",
    ]);
  });
});

describe("problems", () => {
  it("leaves unknown tags in the title", () => {
    const { steps, problems } = textToSteps("1. Fix it [ask, soon]", []);
    expect(steps[0]).toEqual({ id: "s1", title: "Fix it [ask, soon]", detail: "" });
    expect(problems).toEqual(["Step 1: unknown tag “soon” (left in the title)"]);
  });

  it("asks for a script's command and a missing title", () => {
    const { steps, problems } = textToSteps("1. Build [script]\nnpm run build\n\n2.", []);
    expect(steps[0]?.script).toEqual({ run: "" });
    expect(steps[0]?.detail).toBe("npm run build");
    expect(steps[1]?.title).toBe("");
    expect(problems).toEqual(["Step 1: add the command in a ``` block", "Step 2: add a title"]);
  });

  it("flags bad script options", () => {
    const { steps, problems } = textToSteps("1. A [script, 2 h, cwd: ../x]\n```\nls\n```", []);
    expect(steps[0]?.script).toEqual({ run: "ls", timeoutSec: 3600 });
    expect(problems).toEqual([
      "Step 1: the timeout is 1 s to 60 min",
      "Step 1: cwd is a folder inside the task's folder",
    ]);
  });

  it("without nesting, ignores a new nested routine but keeps one the step already had", () => {
    const previous: RoutineStep[] = [
      {
        id: "s1",
        title: "Ship it",
        detail: "",
        use: { routineId: "store-release", version: 3, name: "Store release" },
      },
      { id: "s2", title: "Test", detail: "" },
    ];
    const { steps, problems } = textToSteps(
      "1. Ship it [routine: store-release v4]\n\n2. Test [routine: verify]",
      previous,
    );
    expect(steps[0]?.use).toBe(previous[0]!.use);
    expect(steps[1]).toEqual({ id: "s2", title: "Test", detail: "" });
    expect(problems).toEqual([
      "Step 1: the nested routine can't be changed here",
      "Step 2: routines can't be nested here",
    ]);
  });

  it("with nesting, checks the routine id and spells it the routine's way", () => {
    const opts = { nesting: true, routineIds: ["Research-artifact", "verify"] };
    const { steps, problems } = textToSteps(
      "1. A [routine: research-artifact]\n\n2. B [routine: nope v2]",
      [],
      opts,
    );
    expect(steps.map((s) => s.use)).toEqual([
      { routineId: "Research-artifact" },
      { routineId: "nope", version: 2 },
    ]);
    expect(problems).toEqual(["Step 2: no routine “nope” to nest"]);
  });
});
