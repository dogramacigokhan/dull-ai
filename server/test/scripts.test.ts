// Scripted steps (scripts.ts): chain planning, autopilot's start, the output tail, and real runs on this PC (Git Bash / pwsh).
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import type { RoutineStep, StepScript, StepState, Task } from "../../shared/types.ts";
import { db, draftTask, readEvents, saveTask } from "../src/store.ts";
import { rollUpAncestors } from "../../shared/routineTree.ts";
import {
  autopilotFrom, autopilotNote, chainResult, firstBatch, nextBatch, outputTail, remoteScriptCwd, runChain, runScript, scriptCwd, stopScripts,
} from "../src/scripts.ts";

const agent = (id: string, extra: Partial<RoutineStep> = {}): RoutineStep => ({ id, title: `Agent ${id}`, detail: "", ...extra });
const script = (id: string, run = "echo hi", extra: Partial<RoutineStep> = {}): RoutineStep => ({ id, title: `Script ${id}`, detail: "", script: { run }, ...extra });
const states = (steps: RoutineStep[], done: string[] = []): StepState[] => {
  const out: StepState[] = [];
  const walk = (l: RoutineStep[]) => l.forEach((s) => { out.push({ stepId: s.id, status: done.includes(s.id) ? "done" : "pending" }); if (s.steps) walk(s.steps); });
  walk(steps);
  return out;
};
/** s1 script · s2 nested (s2.s1 script, s2.s2 script) · s3 agent · s4 script */
const tree = (nested: Partial<RoutineStep> = {}, s21: Partial<RoutineStep> = {}): RoutineStep[] => [
  script("s1"),
  { ...agent("s2"), use: { routineId: "child", version: 1 }, steps: [script("s2.s1", "echo a", s21), script("s2.s2")], ...nested },
  agent("s3"),
  script("s4"),
];

/** The whole chain from `fromId` if every run passes: firstBatch, then nextBatch on the states after each batch. */
function plan(steps: RoutineStep[], st: StepState[], fromId: string): string[][] {
  const out: string[][] = [];
  for (let b = firstBatch(steps, st, fromId); b.length; b = nextBatch(steps, st, b)) {
    out.push(b);
    for (const id of b) st = rollUpAncestors(st.map((s) => (s.stepId === id ? { ...s, status: "done" as const } : s)), id, "t");
  }
  return out;
}
const scriptChain = (steps: RoutineStep[], st: StepState[], fromId: string) => plan(steps, st, fromId).flat();

describe("script chain (one batch per sequential step)", () => {
  it("runs consecutive script steps through a nested routine and stops before the agent step", () => {
    expect(scriptChain(tree(), states(tree()), "s1")).toEqual(["s1", "s2.s1", "s2.s2"]);
    expect(scriptChain(tree(), states(tree()), "s4")).toEqual(["s4"]);
  });
  it("passes over done steps after the first, and the first always runs", () => {
    expect(scriptChain(tree(), states(tree(), ["s2.s1"]), "s1")).toEqual(["s1", "s2.s2"]);
    expect(scriptChain(tree(), states(tree(), ["s1"]), "s1")).toEqual(["s1", "s2.s1", "s2.s2"]);
  });
  it("stops after a step that asks before continuing, and on leaving a nested routine that does", () => {
    expect(scriptChain(tree({}, { flags: { askBeforeContinuing: true } }), states(tree()), "s1")).toEqual(["s1", "s2.s1"]);
    const steps = tree({ flags: { askBeforeContinuing: true } });
    steps[2] = script("s3"); // a script after the nested routine: still not run, the parent asks first
    expect(scriptChain(steps, states(steps), "s1")).toEqual(["s1", "s2.s1", "s2.s2"]);
  });
  it("passes over steps revise_steps removed (no state), script or agent", () => {
    const without = (ids: string[]) => states(tree()).filter((s) => !ids.includes(s.stepId));
    expect(scriptChain(tree(), without(["s2.s1"]), "s1")).toEqual(["s1", "s2.s2"]);
    expect(scriptChain(tree(), without(["s3"]), "s1")).toEqual(["s1", "s2.s1", "s2.s2", "s4"]);
  });
  it("runs nothing from an agent step, a nested routine or an unknown id", () => {
    expect(scriptChain(tree(), states(tree()), "s3")).toEqual([]);
    expect(scriptChain(tree(), states(tree()), "s2")).toEqual([]);
    expect(scriptChain(tree(), states(tree()), "nope")).toEqual([]);
  });
});

describe("autopilotFrom", () => {
  it("starts at the first open leaf when it is a script step", () => {
    expect(autopilotFrom(tree(), states(tree()))).toBe("s1");
    expect(autopilotFrom(tree(), states(tree(), ["s1"]))).toBe("s2.s1");
    expect(autopilotFrom(tree(), states(tree(), ["s1", "s2", "s2.s1", "s2.s2"]))).toBeNull(); // s3 is an agent step
    expect(autopilotFrom([agent("s1"), script("s2")], states([agent("s1"), script("s2")]))).toBeNull();
  });
  it("a failed or interrupted script step is still open", () => {
    const st = states(tree());
    st[0].status = "failed";
    expect(autopilotFrom(tree(), st)).toBe("s1");
  });
});

describe("parallel batches (docs/PARALLEL.md §3)", () => {
  const par = { flags: { parallel: true } };
  /** 1 · 2a ∥ 2b · 3, all scripts */
  const scripts = [script("s1"), script("s2"), script("s3", "echo b", par), script("s4")];
  it("runs a group of scripts as one batch, then the next stage", () => {
    expect(plan(scripts, states(scripts), "s1")).toEqual([["s1"], ["s2", "s3"], ["s4"]]);
    expect(plan(scripts, states(scripts), "s3")).toEqual([["s2", "s3"], ["s4"]]); // any member starts the group's batch
    expect(nextBatch(scripts, states(scripts, ["s1", "s2", "s3"]), ["s2", "s3"])).toEqual(["s4"]);
  });
  it("a mixed group: the chain stops before it, an explicit call runs its scripts and stops while the agent step is open", () => {
    const mixed = [script("s1"), script("s2"), agent("s3", par), script("s4")];
    expect(plan(mixed, states(mixed), "s1")).toEqual([["s1"]]);
    expect(autopilotFrom(mixed, states(mixed, ["s1"]))).toBeNull(); // the coordinator starts 2a and 2b together
    expect(plan(mixed, states(mixed, ["s1"]), "s2")).toEqual([["s2"]]);
    expect(nextBatch(mixed, states(mixed, ["s1", "s2", "s3"]), ["s2"])).toEqual(["s4"]); // the agent finished the group
  });
  it("reruns the called member, with the group's other scripts nobody is on", () => {
    expect(firstBatch(scripts, states(scripts, ["s2"]), "s2")).toEqual(["s2", "s3"]);
    expect(firstBatch(scripts, states(scripts, ["s2", "s3"]), "s3")).toEqual(["s3"]);
    const busy = states(scripts).map((s) => (s.stepId === "s3" ? { ...s, status: "active" as const } : s)); // the agent's fallback
    expect(firstBatch(scripts, busy, "s2")).toEqual(["s2"]);
    expect(nextBatch(scripts, busy.map((s) => (s.stepId === "s2" ? { ...s, status: "done" as const } : s)), ["s2"])).toEqual([]);
  });
  it("stops after a batch with a member that asks before continuing", () => {
    const asking = [script("s1"), script("s2", "echo a", { flags: { askBeforeContinuing: true } }), script("s3", "echo b", par), script("s4")];
    expect(plan(asking, states(asking), "s1")).toEqual([["s1"], ["s2", "s3"]]);
  });
  it("a nested routine member runs its own steps in order and stops on leaving while its group is open", () => {
    const steps = [script("s1"), { ...agent("s2"), use: { routineId: "child" }, steps: [script("s2.s1"), script("s2.s2")] }, script("s3", "echo b", par), script("s4")];
    expect(plan(steps, states(steps), "s1")).toEqual([["s1"], ["s2.s1"], ["s2.s2"]]);
    expect(firstBatch(steps, states(steps), "s3")).toEqual(["s3"]); // the nested member isn't in the batch
    expect(nextBatch(steps, states(steps, ["s1", "s3"]), ["s3"])).toEqual([]); // s2 is still open
    expect(nextBatch(steps, states(steps, ["s1", "s2", "s2.s1", "s2.s2", "s3"]), ["s3"])).toEqual(["s4"]);
    expect(autopilotFrom(steps, states(steps, ["s1", "s2", "s2.s1", "s2.s2"]))).toBe("s3"); // a build goes on from here
  });
});

describe("chain texts with parallel steps", () => {
  const par = { flags: { parallel: true } };
  const steps = [script("s1"), script("s2"), script("s3", "echo b", par), agent("s4"), agent("s5", par)];
  const run = (stepId: string, outcome: "ok" | "failed" = "ok") =>
    ({ stepId, outcome, exitCode: outcome === "ok" ? 0 : 1, durationMs: 2000, output: outcome === "ok" ? "" : "boom", command: "x", shell: "bash" as const, cwd: "", by: "agent" as const, at: "2026-11-18T10:00:00.000Z" });
  it("names the next stage's steps together", () => {
    const st = states(steps, ["s1", "s2", "s3"]);
    expect(chainResult(steps, st, [run("s1"), run("s2"), run("s3")]))
      .toMatch(/Next, in parallel: steps 3a "Agent s4" \(stepId s4\) and 3b "Agent s5" \(stepId s5\)\.$/);
    expect(autopilotNote(steps, st, [run("s1"), run("s2"), run("s3")]).headline)
      .toBe("Autopilot: Steps 1–2b ran as scripts (results below); continue at 3a + 3b (in parallel).");
  });
  it("a batch with failures: each one falls back to the agent", () => {
    const st = states(steps, ["s1"]);
    expect(chainResult(steps, st, [run("s2", "failed"), run("s3", "failed")])).toMatch(/Do steps 2a and 2b yourself from their instructions/);
    expect(autopilotNote(steps, st, [run("s1"), run("s2", "failed"), run("s3")]).headline)
      .toMatch(/^Autopilot: Steps 1 and 2b ran as scripts\. Script 2a failed \(exit 1; last lines below\): do it yourself/);
  });
  it("an open member of the group comes first", () => {
    const mixed = [script("s1"), agent("s2"), script("s3", "echo b", par), agent("s4")];
    expect(chainResult(mixed, states(mixed, ["s3"]), [run("s3")])).toMatch(/Still open in its parallel group: step 2a "Agent s2" \(stepId s2\)\./);
  });
});

describe("outputTail", () => {
  it("keeps the last 40 lines", () => {
    const text = Array.from({ length: 100 }, (_, i) => `line ${i + 1}`).join("\n");
    const tail = outputTail(text).split("\n");
    expect(tail).toHaveLength(40);
    expect(tail[0]).toBe("line 61");
    expect(tail.at(-1)).toBe("line 100");
  });
  it("caps characters, marking the cut", () => {
    const tail = outputTail("x".repeat(10_000));
    expect(tail).toHaveLength(4000);
    expect(tail.startsWith("…")).toBe(true);
  });
  it("drops colour codes, CRLF and progress-bar redraws", () => {
    expect(outputTail("\x1b[32mok\x1b[0m\r\n 10%\r 50%\r100%\r\ndone\r\n\n")).toBe("ok\n100%\ndone");
  });
});

describe("scriptCwd", () => {
  it("stays inside the task's folder", () => {
    const base = path.resolve(os.tmpdir(), "proj");
    expect(scriptCwd(base)).toBe(base);
    expect(scriptCwd(base, "web/app")).toBe(path.join(base, "web", "app"));
    expect(scriptCwd(base, "..")).toBeNull();
    expect(scriptCwd(base, "../proj-other")).toBeNull();
    expect(scriptCwd(base, path.resolve(os.tmpdir(), "elsewhere"))).toBeNull();
  });
  it("a paired machine's folder: POSIX (or X:/ for a Windows runner) whatever this PC's rules, forward slashes", () => {
    const mac = "/Users/me/Projects/MyApp";
    expect(remoteScriptCwd(mac)).toBe(mac);
    expect(remoteScriptCwd(mac, "ios/App")).toBe(`${mac}/ios/App`);
    expect(remoteScriptCwd(`${mac}/`, "./web/../web")).toBe(`${mac}/web`);
    expect(remoteScriptCwd(mac, "..")).toBeNull();
    expect(remoteScriptCwd(mac, "../Other")).toBeNull();
    expect(remoteScriptCwd(mac, "/etc")).toBeNull();
    expect(remoteScriptCwd("C:/Users/me/Temp/proj", "sub")).toBe("C:/Users/me/Temp/proj/sub");
    expect(remoteScriptCwd("C:/Users/me/Temp/proj", "..\\x")).toBeNull();
  });
});

// ---------- real runs ----------
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dull-scripts-test-")); // no "creds" in the path (the guard)
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

function taskWith(steps: RoutineStep[]): Task {
  const t = draftTask("Scripts", "", null);
  t.folder = dir;
  t.routine = { routineId: null, name: "r", whenToUse: "", steps, guidelines: "", baseVersion: null, modified: false, custom: true };
  t.steps = states(steps);
  t.status = "running";
  return saveTask(t);
}
async function runOne(s: StepScript) {
  const step: RoutineStep = { id: "s1", title: "One", detail: "", script: s };
  const t = taskWith([step]);
  const run = await runScript(t, step, "agent");
  return { run, state: db.tasks.find((x) => x.id === t.id)!.steps[0], t };
}

describe("runScript", () => {
  it("ok: exit 0, output tail, the step done via script, a script event, DULL_* (and pre-Dull ROUTINES_*) in the env", async () => {
    const { run, state, t } = await runOne({ run: 'echo hi\necho "step=$DULL_STEP_ID dir=$DULL_PROJECT_DIR legacy=$ROUTINES_STEP_ID"' });
    expect(run).toMatchObject({ outcome: "ok", exitCode: 0, shell: "bash", cwd: dir, by: "agent", stepId: "s1" });
    expect(run.output).toBe(`hi\nstep=s1 dir=${dir} legacy=s1`);
    expect(state).toMatchObject({ status: "done", via: "script", script: { outcome: "ok", exitCode: 0, at: run.at } });
    expect(state.startedAt && state.finishedAt).toBeTruthy();
    expect(db.tasks.find((x) => x.id === t.id)!.now).toBeUndefined();
    expect(readEvents(t.id).filter((e) => e.event.kind === "script")).toHaveLength(1);
  }, 20_000);

  it("failed: a non-zero exit fails the step", async () => {
    const { run, state } = await runOne({ run: "echo before\nexit 3" });
    expect(run).toMatchObject({ outcome: "failed", exitCode: 3, output: "before" });
    expect(state).toMatchObject({ status: "failed", via: "script", script: { outcome: "failed", exitCode: 3 } });
  }, 20_000);

  it("rerunning an archived step (Earlier work, d-0062) brings it back as current work: a failure is never hidden", async () => {
    const step: RoutineStep = { id: "s1", title: "One", detail: "", script: { run: "exit 2" } };
    const t = taskWith([step]);
    t.steps = [{ ...t.steps[0], status: "done", archivedAt: "2026-11-25T10:00:00.000Z" }];
    saveTask(t);
    await runScript(t, step, "agent");
    const state = db.tasks.find((x) => x.id === t.id)!.steps[0];
    expect(state).toMatchObject({ status: "failed", via: "script" });
    expect(state.archivedAt).toBeUndefined();
  }, 20_000);

  it("timeout: kills the whole tree, also what Git Bash forked off it", async () => {
    const late = path.join(dir, "late.txt");
    // A program bash starts (fork + exec) isn't in the Windows tree of bash: taskkill /T alone would leave it writing late.txt.
    const { run } = await runOne({ run: "bash -c 'sleep 3; echo late > late.txt' &\nsleep 6", timeoutSec: 1 });
    expect(run).toMatchObject({ outcome: "timeout", exitCode: null });
    expect(run.durationMs).toBeLessThan(3000);
    await new Promise((r) => setTimeout(r, 3500));
    expect(fs.existsSync(late)).toBe(false); // the background subshell died with it
  }, 20_000);

  it("blocked: the credentials guard refuses a command touching a key file, nothing runs", async () => {
    const before = db.guardBlocks.length;
    const { run, state } = await runOne({ run: "cat D:/creds/x.p8 > key.txt" });
    expect(run.outcome).toBe("blocked");
    expect(run.output).toMatch(/Credentials guard/);
    expect(fs.existsSync(path.join(dir, "key.txt"))).toBe(false);
    expect(db.guardBlocks.length).toBe(before + 1);
    expect(state.status).toBe("failed");
  }, 20_000);

  it("error: a folder outside the task's folder", async () => {
    const { run } = await runOne({ run: "echo hi", cwd: "../.." });
    expect(run.outcome).toBe("error");
    expect(run.output).toMatch(/outside the task's folder/);
  });

  const hasPwsh = spawnSync("pwsh", ["-NoProfile", "-Command", "exit 0"]).error === undefined;
  if (!hasPwsh) process.stderr.write("skipped: pwsh missing (scripts.test.ts: pwsh: Write-Output)\n"); // console.log is hidden for passing files under agents
  it.skipIf(!hasPwsh)(`pwsh: Write-Output${hasPwsh ? "" : " (skipped: pwsh missing)"}`, async () => {
    const { run } = await runOne({ run: "Write-Output hi", shell: "pwsh" });
    expect(run).toMatchObject({ outcome: "ok", exitCode: 0, output: "hi", shell: "pwsh" });
  }, 30_000);

  it("stop: kills the running script (outcome stopped)", async () => {
    const step: RoutineStep = { id: "s1", title: "Long", detail: "", script: { run: "sleep 8" } };
    const t = taskWith([step]);
    const p = runScript(t, step, "autopilot");
    await new Promise((r) => setTimeout(r, 800));
    expect(stopScripts(t.id)).toBe(true);
    const run = await p;
    expect(run).toMatchObject({ outcome: "stopped", exitCode: null, by: "autopilot" });
    expect(run.durationMs).toBeLessThan(5000);
  }, 20_000);
});

describe("runChain", () => {
  it("runs the chain in order and stops at the first failure", async () => {
    const steps = [script("s1", "echo one > one.txt"), script("s2", "exit 1"), script("s3", "echo three > three.txt"), agent("s4")];
    const t = taskWith(steps);
    const runs = await runChain(t.id, "s1", "autopilot");
    expect(runs.map((r) => `${r.stepId}:${r.outcome}`)).toEqual(["s1:ok", "s2:failed"]);
    expect(fs.existsSync(path.join(dir, "one.txt"))).toBe(true);
    expect(fs.existsSync(path.join(dir, "three.txt"))).toBe(false);
    expect(db.tasks.find((x) => x.id === t.id)!.steps.map((s) => s.status)).toEqual(["done", "failed", "pending", "pending"]);
  }, 30_000);

  it("runs a parallel batch at the same time: the Now row names both, a stop kills both", async () => {
    const steps = [script("s1", "sleep 6"), script("s2", "sleep 6", { flags: { parallel: true } }), script("s3")];
    const t = taskWith(steps);
    const p = runChain(t.id, "s1", "autopilot");
    await new Promise((r) => setTimeout(r, 800));
    expect(db.tasks.find((x) => x.id === t.id)!.now?.text).toBe("Running scripts 1a, 1b");
    expect(stopScripts(t.id)).toBe(true);
    const runs = await p;
    expect(runs.map((r) => `${r.stepId}:${r.outcome}`)).toEqual(["s1:stopped", "s2:stopped"]);
    expect(Math.max(...runs.map((r) => r.durationMs))).toBeLessThan(5000);
    expect(db.tasks.find((x) => x.id === t.id)!.now).toBeUndefined();
  }, 30_000);
});
