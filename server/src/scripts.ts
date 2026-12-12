// Scripted steps (docs/NESTED.md §2): the server runs a script step's command, never the model. One runner, two ways in:
// autopilot (agent.ts runs the leading script steps before a session opens) and the coordinator's run_script tool. A run
// passes the credentials guard first, gets the agents' scrubbed env, runs in the task's folder, is killed with its whole
// process tree at its timeout or when the task stops, and ends as a "script" TaskEvent + the step's state (via "script").
// A paired machine's task runs its scripts there (docs/MACHINES.md §1): a `script` frame to its runner, which does the same
// (guard, scrubbed env, process group, timeout) and answers `script_done`; a stop sends `script_kill`; a lost connection
// ends the run as stopped (the runner kills it).
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { syncSpawn } from "./syncSpawn.ts";
import fs from "node:fs";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";
import type { BuildBefore, RoutineStep, ScriptRun, StepState, StepStatus, Task } from "../../shared/types.ts";
import { findStep, flatSteps, isWithin, parentId, rollUpAncestors, stepKind, type FlatStep } from "../../shared/routineTree.ts";
import { checkToolCall, scrubEnv } from "../../scripts/creds-guard.mjs";
import { addEvent, agentGuard, db, getTask, updateTask } from "./store.ts";
import { coordinatorId } from "./agents.ts";
import { recordGuardBlock } from "./guardBlocks.ts";
import { clip, newId, now } from "./util.ts";
import { LOCAL_MACHINE } from "../../shared/runner.ts";
import { taskFolder, taskMachine } from "../../shared/folders.ts";
import { attachScript, type ScriptDone } from "./machines.ts";
import { paramEnv, scanOutput, type OutputScan } from "./builds.ts";
import { withLegacyEnv } from "./legacy.ts";
import { settleArchived } from "./progress.ts";
import { privateDir, userTmpDir } from "../../runner/src/notes.ts";

export const DEFAULT_TIMEOUT_SEC = 600;
/** A build's before-script (Routine.build.before) default timeout. */
export const BEFORE_TIMEOUT_SEC = 120;
/** The ScriptRun.stepId of a build's before-script: it is no routine step. */
export const BEFORE_STEP = "before";
export const MAX_TIMEOUT_SEC = 3600;
/** Output kept while a script runs; the tail is cut from it at the end. */
const KEEP_CHARS = 64_000;
/** pwsh gets the script as one -Command argument, and Windows caps a command line at 32767 chars. */
const MAX_PWSH_CHARS = 30_000;
/** Temp script files: outside every repo, private to this user (privateDir), deleted after the run. */
const SCRIPT_DIR = userTmpDir("dull-scripts");
const FINISHED: StepStatus[] = ["done", "skipped"];

// ---------- pure ----------
/** A step's timeout in seconds: default 600, 1..3600. */
export const timeoutSec = (s: { timeoutSec?: number }, fallback = DEFAULT_TIMEOUT_SEC) =>
  typeof s.timeoutSec === "number" && Number.isFinite(s.timeoutSec) ? Math.min(Math.max(Math.round(s.timeoutSec), 1), MAX_TIMEOUT_SEC) : fallback;

/**
 * The end of a script's output for the log and the agent: colour codes dropped, CRLF and progress-bar \r collapsed,
 * at most `lines` lines and `chars` characters ("…" marks a cut inside a line).
 */
export function outputTail(text: string, lines = 40, chars = 4000): string {
  const clean = text
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "")
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((l) => { const s = l.replace(/\r+$/, ""); return s.slice(s.lastIndexOf("\r") + 1); })
    .join("\n")
    .replace(/^\n+/, "")
    .trimEnd();
  const out = clean.split("\n").slice(-lines).join("\n");
  return out.length > chars ? `…${out.slice(-(chars - 1))}` : out;
}

/** The folder a script runs in: `rel` resolved inside `base`; null when it would leave it. */
export function scriptCwd(base: string, rel?: string): string | null {
  const cwd = path.resolve(base, rel || ".");
  const r = path.relative(path.resolve(base), cwd);
  return r === "" || (r.split(path.sep)[0] !== ".." && !path.isAbsolute(r)) ? cwd : null;
}

/**
 * The same for a folder on a paired machine (POSIX "/Users/…", or "X:/…" for a runner on Windows), with forward slashes,
 * independent of this PC's path rules; null when `rel` would leave `base` (the runner checks its roots too).
 */
export function remoteScriptCwd(base: string, rel?: string): string | null {
  const p = /^[A-Za-z]:[\\/]/.test(base) ? path.win32 : path.posix;
  const b = p.resolve(base.replace(/\\/g, "/"));
  const cwd = p.resolve(b, (rel || ".").replace(/\\/g, "/"));
  const r = p.relative(b, cwd);
  const inside = r === "" || (r.split(/[\\/]/)[0] !== ".." && !p.isAbsolute(r));
  return inside ? cwd.replace(/\\/g, "/") : null;
}

// A chain of script runs works in batches (docs/PARALLEL.md §3): a batch is the open script steps of one parallel group,
// run at the same time. The chain is planned one batch at a time from the current step states: firstBatch for where it
// starts, nextBatch after each batch that passed (a failure stops it at run time, after the whole batch).

/**
 * The tree, each step by id, which steps are still to do (open: neither done nor skipped) and which of those nobody is on
 * (idle: pending, or failed), for planning.
 */
function planOf(steps: RoutineStep[], states: StepState[]) {
  const flat = flatSteps(steps);
  const byId = new Map(flat.map((f) => [f.step.id, f]));
  const status = new Map(states.map((s) => [s.stepId, s.status]));
  const of = (id: string) => status.get(id) ?? (states.length ? "skipped" : "pending"); // no state: revise_steps removed it
  return { flat, byId, open: (id: string) => !FINISHED.includes(of(id)), idle: (id: string) => of(id) === "pending" || of(id) === "failed" };
}
type Plan = ReturnType<typeof planOf>;
const isLeaf = (f: FlatStep) => !f.step.steps?.length;
/** A leaf the agent does: an agent step, or a nested routine that couldn't be resolved. */
const agentLeaf = (f: FlatStep) => isLeaf(f) && stepKind(f.step) !== "script";
/** The members of f's parallel group (f alone outside one). */
const members = (p: Plan, f: FlatStep) => (f.group ?? [f.step.id]).map((id) => p.byId.get(id)!);
/** f, with the script steps of its parallel group that nobody is on (an active one may be the agent's fallback), in step order. */
const batchFrom = (p: Plan, f: FlatStep) =>
  members(p, f).filter((m) => m === f || (stepKind(m.step) === "script" && p.idle(m.step.id))).map((m) => m.step.id);
/** f's stage, or the stage of a nested routine around it that the chain enters (one not holding `from`), has an open agent step. */
function agentStage(p: Plan, f: FlatStep, from: string | null): boolean {
  for (let id: string | null = f.step.id; id && !(from && isWithin(from, id)); id = parentId(id))
    if (members(p, p.byId.get(id)!).some((m) => agentLeaf(m) && p.open(m.step.id))) return true;
  return false;
}

/**
 * The batch a chain starts with at `fromId` (a script step; else none): it always runs (an explicit call reruns a done
 * step), with the script steps of its parallel group still to do that nobody is on (pending or failed). Pure.
 */
export function firstBatch(steps: RoutineStep[], states: StepState[], fromId: string): string[] {
  const p = planOf(steps, states);
  const f = p.byId.get(fromId);
  return f && stepKind(f.step) === "script" ? batchFrom(p, f) : [];
}

/**
 * The batch after `batch` (which passed; `states` include its runs), or none. Nested routines are transparent (their steps
 * follow) and done or skipped steps are passed over. It stops after a step of the batch that asks before continuing, while
 * the batch's parallel group has an open member (an agent or nested step: the agent finishes the group), on leaving a nested
 * routine that asks before continuing or that is in a parallel group with an open member, and before an agent step or a
 * stage that holds one (the coordinator starts that stage's steps together). Pure.
 */
export function nextBatch(steps: RoutineStep[], states: StepState[], batch: string[]): string[] {
  const p = planOf(steps, states);
  const last = p.byId.get(batch.at(-1) ?? "");
  if (!last || batch.some((id) => p.byId.get(id)?.step.flags?.askBeforeContinuing)) return [];
  const group = members(p, last);
  if (group.some((m) => p.open(m.step.id))) return [];
  const end = p.flat.findLastIndex((f) => isWithin(f.step.id, group.at(-1)!.step.id));
  for (const f of p.flat.slice(end + 1)) {
    if (!isLeaf(f)) continue;
    for (let a = parentId(last.step.id); a && !isWithin(f.step.id, a); a = parentId(a)) { // leaving nested routine a
      const left = p.byId.get(a)!;
      if (left.step.flags?.askBeforeContinuing || members(p, left).some((m) => m !== left && p.open(m.step.id))) return [];
    }
    if (!p.open(f.step.id)) continue;
    return stepKind(f.step) !== "script" || agentStage(p, f, last.step.id) ? [] : batchFrom(p, f);
  }
  return [];
}

/**
 * Where autopilot starts: the first step still to do (a leaf neither done nor skipped) when it is a script step and its
 * stage holds no open agent step (else the coordinator starts that stage); else null. Pure.
 */
export function autopilotFrom(steps: RoutineStep[], states: StepState[]): string | null {
  const p = planOf(steps, states);
  const next = p.flat.find((f) => isLeaf(f) && p.open(f.step.id));
  return next && stepKind(next.step) === "script" && !agentStage(p, next, null) ? next.step.id : null;
}

/** "2.1 Clean" for a step of the tree (its id when unknown). */
export function stepLabel(steps: RoutineStep[], id: string): string {
  if (id === BEFORE_STEP) return "Before the build";
  const f = flatSteps(steps).find((x) => x.step.id === id);
  return f ? `${f.number} ${f.step.title}` : id;
}
const numberOf = (steps: RoutineStep[], id: string) => flatSteps(steps).find((x) => x.step.id === id)?.number ?? id;

/** "<1s", "12s", "2m 5s". */
export function durationText(ms: number): string {
  if (ms < 1000) return "<1s";
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
}

/** "ok · exit 0 · 2s", "failed · exit 1 · 9s", "timed out after 600s", "blocked by the credentials guard", "couldn't run", "stopped · 3s". */
export function outcomeText(r: ScriptRun): string {
  const took = durationText(r.durationMs);
  switch (r.outcome) {
    case "ok": return `ok · exit 0 · ${took}`;
    case "failed": return `failed · exit ${r.exitCode ?? "?"} · ${took}`;
    case "timeout": return `timed out after ${took}`;
    case "blocked": return "blocked by the credentials guard";
    case "error": return "couldn't run";
    case "stopped": return `stopped · ${took}`;
  }
}

/** One line per run ("2.1 Clean: ok · exit 0 · 2s"); a run that didn't pass adds its output tail (or the reason). */
export function runLines(steps: RoutineStep[], runs: ScriptRun[]): string {
  return runs.map((r) => {
    const line = `${stepLabel(steps, r.stepId)}: ${outcomeText(r)}`;
    return r.outcome === "ok" || r.outcome === "stopped" || !r.output ? line : `${line} — last lines:\n${r.output}`;
  }).join("\n");
}

/**
 * What comes after a chain whose last run is `lastId`: the other open members of the parallel groups it is in (its own, its
 * nested routines'; peers = true: the agent finishes them first), else the open steps of the next stage (several = run them
 * in parallel); none when nothing is left.
 */
function upNext(steps: RoutineStep[], states: StepState[], lastId: string): { peers: boolean; steps: FlatStep[] } {
  const p = planOf(steps, states);
  const peers: FlatStep[] = [];
  for (let a: string | null = lastId; a && p.byId.has(a); a = parentId(a))
    for (const m of members(p, p.byId.get(a)!)) if (!isWithin(lastId, m.step.id) && p.open(m.step.id)) peers.push(m);
  if (peers.length) return { peers: true, steps: peers };
  const i = p.flat.findIndex((f) => f.step.id === lastId);
  const f = p.flat.slice(i + 1).find((x) => isLeaf(x) && p.open(x.step.id));
  return { peers: false, steps: f ? members(p, f).filter((m) => m === f || p.open(m.step.id)) : [] };
}

/** "a", "a and b", "a, b and c". */
const and = (xs: string[]) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`);
/** `step 3 "Title" (stepId s4)`, `steps 3a "A" (stepId s4) and 3b "B" (stepId s5)`. */
const stepsText = (fs: FlatStep[]) => `${fs.length > 1 ? "steps" : "step"} ${and(fs.map((f) => `${f.number} "${f.step.title}" (stepId ${f.step.id})`))}`;
/** The runs of the chain's last batch: the trailing runs in the last run's parallel group. */
function lastBatch(steps: RoutineStep[], runs: ScriptRun[]): ScriptRun[] {
  const group = flatSteps(steps).find((f) => f.step.id === runs.at(-1)?.stepId)?.group ?? [runs.at(-1)?.stepId];
  let i = runs.length;
  while (i > 0 && group.includes(runs[i - 1].stepId)) i--;
  return runs.slice(i);
}

const FALLBACK = (ns: string[]) => ns.length > 1
  ? `Do steps ${and(ns)} yourself from their instructions (fallback), then report each one done. If a script itself is wrong, fix it in the routine later.`
  : `Do step ${ns[0]} yourself from its instructions (fallback), then report it done. If the script itself is wrong, fix it in the routine later.`;
const ASK_BEFORE = (ns: string[]) =>
  `${ns.length > 1 ? "Steps" : "Step"} ${and(ns)} ${ns.length > 1 ? "ask" : "asks"} before continuing: ask the user with AskUserQuestion whether to go on before the next step.`;
/** Numbers of the last batch's steps that ask before continuing. */
const askingIn = (steps: RoutineStep[], runs: ScriptRun[]) =>
  lastBatch(steps, runs).filter((r) => findStep(steps, r.stepId)?.flags?.askBeforeContinuing).map((r) => numberOf(steps, r.stepId));

/** The run_script tool's answer: one line per run, then what to do next. `states` = the task's steps after the runs. */
export function chainResult(steps: RoutineStep[], states: StepState[], runs: ScriptRun[]): string {
  const last = runs.at(-1);
  if (!last) return "Nothing ran: the step and the script steps after it are already done.";
  const bad = runs.filter((r) => r.outcome !== "ok");
  const asking = askingIn(steps, runs);
  let next: string;
  if (bad.some((r) => r.outcome === "stopped")) next = "The task was stopped.";
  else if (bad.length) next = FALLBACK(bad.map((r) => numberOf(steps, r.stepId)));
  else if (asking.length) next = ASK_BEFORE(asking);
  else {
    const up = upNext(steps, states, last.stepId);
    next = up.peers ? `Still open in its parallel group: ${stepsText(up.steps)}. Start the next step only when every step of the group is finished.`
      : up.steps.length ? `Next${up.steps.length > 1 ? ", in parallel" : ""}: ${stepsText(up.steps)}.`
      : states.every((x) => FINISHED.includes(x.status)) ? "Every step is done or skipped." : "";
  }
  return [runLines(steps, runs), next].filter(Boolean).join("\n");
}

/** Why a run didn't pass, for the autopilot note: "failed (exit 1)", "timed out after 600s"… */
function failure(r: ScriptRun): string {
  switch (r.outcome) {
    case "failed": return `failed (exit ${r.exitCode ?? "?"}; last lines below)`;
    case "timeout": return `timed out after ${durationText(r.durationMs)} (last lines below)`;
    case "blocked": return `was blocked by the credentials guard (${clip(r.output, 200)})`;
    default: return `couldn't run (${clip(r.output, 200)})`;
  }
}

/**
 * What autopilot tells the coordinator it opens (its first message, after the task) and the system row (headline):
 * "Steps 1–2.2 ran as scripts (results below); continue at 2.3." or "Script 2.3 failed (exit 1; …): do it yourself…".
 * A batch of parallel steps: "continue at 3a + 3b (in parallel)", "Scripts 2a failed (…); 2b timed out …: do them yourself…".
 * `states` = the task's steps after the runs; runs is not empty.
 */
export function autopilotNote(steps: RoutineStep[], states: StepState[], runs: ScriptRun[]): { headline: string; text: string } {
  const ok = runs.filter((r) => r.outcome === "ok");
  const bad = runs.filter((r) => r.outcome !== "ok");
  const last = runs.at(-1)!;
  const nums = (rs: ScriptRun[]) => rs.map((r) => numberOf(steps, r.stepId));
  const ran = !ok.length ? "" : ok.length === 1 ? `Step ${nums(ok)[0]} ran as a script`
    : `Steps ${bad.length ? and(nums(ok)) : `${nums(ok)[0]}–${nums(ok).at(-1)}`} ran as scripts`;
  const asking = askingIn(steps, runs);
  let headline: string;
  if (bad.length) {
    const what = bad.map((r) => `${numberOf(steps, r.stepId)} ${failure(r)}`).join("; ");
    headline = `${ran ? `${ran}. ` : ""}${bad.length > 1 ? "Scripts" : "Script"} ${what}: do ${bad.length > 1 ? "them" : "it"} yourself from ${bad.length > 1 ? "their" : "its"} instructions, then continue.`;
  } else if (asking.length) headline = `${ran} (results below). ${ASK_BEFORE(asking)}`;
  else {
    const next = upNext(steps, states, last.stepId).steps.map((f) => f.number);
    headline = `${ran} (${ok.length === 1 ? "result" : "results"} below)${next.length ? `; continue at ${next.join(" + ")}${next.length > 1 ? " (in parallel)" : ""}.` : "."}`;
  }
  return {
    headline: `Autopilot: ${headline}`,
    text: [
      `Autopilot: ${headline}`,
      runLines(steps, runs),
      "The server already marked these steps done or failed: don't run their commands again and don't report them again; report only the steps you do yourself.",
    ].join("\n"),
  };
}

/** How long runs took from the first start to the last end (parallel runs overlap); their sum when a start is unknown. */
export function wallMs(runs: Pick<ScriptRun, "at" | "durationMs">[]): number {
  const starts = runs.map((r) => Date.parse(r.at));
  if (!runs.length || starts.some(Number.isNaN)) return runs.reduce((a, r) => a + r.durationMs, 0);
  return Math.max(...runs.map((r, i) => starts[i] + r.durationMs)) - Math.min(...starts);
}

/** Bullets for the autopilot's "task" done report when every step ran as a script. */
export function autopilotDoneBullets(steps: RoutineStep[], runs: ScriptRun[]): string[] {
  const took = durationText(wallMs(runs));
  return [
    `Every step ran as a script (${runs.length} ${runs.length === 1 ? "run" : "runs"}, ${took}), no agent needed`,
    clip(`Ran ${runs.map((r) => stepLabel(steps, r.stepId)).join(", ")}`, 200),
  ];
}

// ---------- shells ----------
let bashPath: string | null | undefined;
/**
 * Git Bash (what the agents' Bash tool uses), never WSL's C:\Windows\System32\bash.exe: CLAUDE_CODE_GIT_BASH_PATH, the
 * usual install folders, then the Git install `where git` finds. Cached; null when there is none.
 */
export function gitBash(): string | null {
  if (bashPath === undefined) bashPath = findGitBash();
  return bashPath;
}
function findGitBash(): string | null {
  if (process.platform !== "win32") return fs.existsSync("/bin/bash") ? "/bin/bash" : "bash";
  const env = process.env;
  const usable = (p: string | undefined): p is string => !!p && !/[\\/]windows[\\/]system32[\\/]/i.test(path.resolve(p)) && fs.existsSync(p);
  const installs = [env.ProgramW6432, env.ProgramFiles, env["ProgramFiles(x86)"], env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, "Programs"), "C:\\Program Files"]
    .filter((r): r is string => !!r)
    .map((r) => path.join(r, "Git", "bin", "bash.exe"));
  const hit = [env.CLAUDE_CODE_GIT_BASH_PATH, ...installs].find(usable);
  if (hit) return path.resolve(hit);
  // <git>\cmd\git.exe, <git>\bin\git.exe or <git>\mingw64\bin\git.exe -> <git>\bin\bash.exe
  const where = spawnSync("where", ["git"], { encoding: "utf8", windowsHide: true });
  for (const git of (where.stdout ?? "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean))
    for (let dir = path.dirname(git), i = 0; i < 3; i++, dir = path.dirname(dir)) {
      const b = path.join(dir, "bin", "bash.exe");
      if (usable(b)) return b;
    }
  return null;
}

/** The agents' scrubbed env (creds-guard scrubEnv), minus Claude Code's own login: a script isn't Claude Code. */
export function scriptBaseEnv(): NodeJS.ProcessEnv {
  const env = scrubEnv(process.env, db.guard);
  for (const k of Object.keys(env)) if (/^(ANTHROPIC_API_KEY|ANTHROPIC_AUTH_TOKEN|CLAUDE_CODE_OAUTH_TOKEN)$/i.test(k)) delete env[k];
  return env;
}

/**
 * scriptBaseEnv plus DULL_*: the task, step and folder, and the task's params (DULL_PARAM_<KEY>, pinned commits
 * DULL_PARAM_<KEY>_COMMIT; values only ever travel as env). Each DULL_* again under its pre-Dull name (legacy.ts withLegacyEnv).
 */
function scriptEnv(t: Task, stepId: string, projectDir: string, runId: string): NodeJS.ProcessEnv {
  const env = scriptBaseEnv();
  // DULL_SCRIPT_RUN marks every process of the run, so a kill finds the ones Git Bash's fork() detached from the tree.
  return {
    ...env, ...withLegacyEnv({
      ...paramEnv(t.params, t.pinnedCommits), DULL_TASK_ID: t.id, DULL_STEP_ID: stepId, DULL_PROJECT_DIR: projectDir, DULL_SCRIPT_RUN: runId,
    }),
  };
}

/** What runScript / runBefore return: the run as logged, plus what its whole output said (scanOutput; never logged). */
export type ScriptResult = ScriptRun & { scan: OutputScan };
type Result = Pick<ScriptRun, "outcome" | "exitCode" | "output"> & { scan?: OutputScan };

/** The command line for a script: bash runs a temp file (multi-line safe), pwsh takes it as -Command (pwsh's exit rules). */
function commandFor(shell: ScriptRun["shell"], run: string, runId: string): { exe: string; args: string[]; file?: string } | { error: string } {
  if (shell === "pwsh") {
    if (run.length > MAX_PWSH_CHARS) return { error: `The pwsh script is longer than ${MAX_PWSH_CHARS} characters: put it in a .ps1 file in the repo and call that.` };
    return { exe: "pwsh", args: ["-NoProfile", "-NonInteractive", "-Command", run] };
  }
  const exe = gitBash();
  if (!exe) return { error: "Git Bash wasn't found: install Git for Windows or set CLAUDE_CODE_GIT_BASH_PATH." };
  const file = path.join(privateDir(SCRIPT_DIR), `${runId}.sh`);
  fs.writeFileSync(file, `${run.replace(/\r\n?/g, "\n")}\n`, { mode: 0o600 }); // bash reads it; nobody else may
  return { exe, args: [file.split(path.sep).join("/")], file };
}

// ---------- running scripts (per task) ----------
interface Running { child: ChildProcess; runId: string; stopped: boolean; timedOut: boolean }
/** The scripts running for a task now (several at once in a parallel batch), and the task's chain of runs (stop ends both). */
const running = new Map<string, Set<Running>>();
/** Scripts running on a paired machine for a task: kill() sends script_kill. */
const remoteRunning = new Map<string, Set<{ kill(): void }>>();
const chains = new Map<string, { stopped: boolean }>();
/** Add / drop a task's entry in one of the per-task sets above (an empty set goes). */
function track<T>(map: Map<string, Set<T>>, taskId: string, item: T, on: boolean) {
  const set = map.get(taskId) ?? new Set<T>();
  if (on) map.set(taskId, set.add(item));
  else if (set.delete(item) && !set.size) map.delete(taskId);
}

/** A script (or a chain of them) is running for the task. */
export const scriptsBusy = (taskId: string) => chains.has(taskId) || running.has(taskId) || remoteRunning.has(taskId);

/** Stop the task's scripts: the chain runs no further batch and every running one is killed (outcome "stopped"). True if any ran. */
export function stopScripts(taskId: string): boolean {
  const c = chains.get(taskId);
  if (c) c.stopped = true;
  const local = [...(running.get(taskId) ?? [])];
  for (const r of local) if (!r.stopped && !r.timedOut) { r.stopped = true; void killTree(r); }
  const remote = [...(remoteRunning.get(taskId) ?? [])];
  for (const r of remote) r.kill();
  return !!(c || local.length || remote.length);
}

/** On the server's exit (restart.ts exitNow): kill every running script's tree, synchronously. */
export function killScriptsSync() {
  for (const r of [...running.values()].flatMap((set) => [...set])) {
    r.stopped = true;
    const pids = [r.child.pid, ...(process.platform === "win32" ? msysPidsSync(r.runId) : [])];
    killPids(pids, true);
  }
}

const sweep = (runId: string) =>
  `for f in $(grep -la 'DULL_SCRIPT_RUN=${runId}' /proc/[0-9]*/environ 2>/dev/null); do cat "\${f%/environ}/winpid"; done`;
const pidsOf = (out: string | null | undefined) => (out ?? "").split(/\s+/).map(Number).filter((n) => n > 0);

/**
 * Windows pids of the run's Git Bash processes, found by their env marker: bash's fork() leaves a command's process
 * outside the Windows tree of its parent, so `taskkill /T` alone misses e.g. a `sleep` (tested 2026-11-14).
 */
function msysPids(runId: string): Promise<number[]> {
  const bash = gitBash();
  if (!bash) return Promise.resolve([]);
  return new Promise((resolve) => {
    let out = "";
    const p = spawn(bash, ["-c", sweep(runId)], { stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
    p.stdout.on("data", (d) => (out += d));
    p.on("error", () => resolve([]));
    p.on("close", () => resolve(pidsOf(out)));
  });
}
function msysPidsSync(runId: string): number[] {
  const bash = gitBash();
  return bash ? pidsOf(syncSpawn(bash, ["-c", sweep(runId)], { encoding: "utf8", windowsHide: true, timeout: 5000 }).stdout) : [];
}

function killPids(pids: (number | undefined)[], sync = false) {
  const list = [...new Set(pids.filter((p): p is number => !!p))];
  if (!list.length) return;
  if (process.platform !== "win32") {
    for (const p of list) try { process.kill(-p, "SIGKILL"); } catch { try { process.kill(p, "SIGKILL"); } catch { /* gone */ } }
    return;
  }
  const args = ["/F", "/T", ...list.flatMap((p) => ["/PID", String(p)])];
  if (sync) spawnSync("taskkill", args, { stdio: "ignore", windowsHide: true });
  else spawn("taskkill", args, { stdio: "ignore", windowsHide: true }).on("error", () => {});
}

/** Kill a run's whole tree: its Windows tree, then (twice, for processes forked meanwhile) the Git Bash processes it marked. */
async function killTree(r: Running) {
  killPids([r.child.pid]);
  if (process.platform !== "win32") return;
  for (let i = 0; i < 2; i++) killPids(await msysPids(r.runId));
}

/** Run the command; resolves when the shell exits (output still in the pipes gets a moment) or can't start. */
function execute(t: Task, stepId: string, shell: ScriptRun["shell"], run: string, cwd: string, base: string, timeout: number) {
  const runId = newId("run");
  let cmd: ReturnType<typeof commandFor>;
  try { cmd = commandFor(shell, run, runId); } catch (e: any) { return Promise.resolve<Result>({ outcome: "error", exitCode: null, output: String(e?.message ?? e) }); }
  if ("error" in cmd) return Promise.resolve<Result>({ outcome: "error", exitCode: null, output: cmd.error });
  const { exe, args, file } = cmd;
  return new Promise<Result>((resolve) => {
    let out = "";
    const add = (s: string) => { out += s; if (out.length > KEEP_CHARS) out = out.slice(-KEEP_CHARS / 2); };
    const child = spawn(exe, args, {
      cwd, env: scriptEnv(t, stepId, base, runId), stdio: ["ignore", "pipe", "pipe"], windowsHide: true,
      detached: process.platform !== "win32", // its own process group, so a kill reaches its children
    });
    const r: Running = { child, runId, stopped: false, timedOut: false };
    track(running, t.id, r, true);
    for (const s of [child.stdout, child.stderr]) { const d = new StringDecoder("utf8"); s.on("data", (b: Buffer) => add(d.write(b))); }
    const timer = setTimeout(() => { if (!r.stopped) { r.timedOut = true; void killTree(r); } }, timeout * 1000);
    let settled = false;
    const settle = (res: Result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      track(running, t.id, r, false);
      child.stdout.destroy();
      child.stderr.destroy();
      if (file) fs.rm(file, { force: true }, () => {});
      resolve(res);
    };
    child.on("error", (e) => settle({ outcome: "error", exitCode: null, output: `Couldn't start ${shell}: ${e.message}` }));
    child.on("exit", (code) => {
      const ended: Pick<Result, "outcome" | "exitCode"> = r.timedOut ? { outcome: "timeout", exitCode: null }
        : r.stopped ? { outcome: "stopped", exitCode: null }
        : { outcome: code === 0 ? "ok" : "failed", exitCode: code };
      const done = () => settle({ ...ended, output: outputTail(out), scan: scanOutput(out) });
      // A process the script left running in the background may hold the pipes open: don't wait for it.
      const grace = setTimeout(done, 1000);
      child.on("close", () => { clearTimeout(grace); done(); });
    });
  });
}

/** How long past its timeout the server waits for a paired machine's answer before it calls the run timed out. */
const REMOTE_GRACE_MS = 30_000;

/**
 * Run the command on the task's paired machine (its runner does the guard, the env, the process group and the timeout).
 * Resolves with its `script_done`; stopped when the connection goes (the runner kills it then); error when it isn't connected.
 */
function executeRemote(machineId: string, t: Task, stepId: string, shell: ScriptRun["shell"], run: string, cwd: string, base: string, timeout: number) {
  const runId = newId("run");
  return new Promise<Result>((resolve) => {
    let settled = false;
    let timer: NodeJS.Timeout | undefined;
    const settle = (res: Result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      link?.detach();
      track(remoteRunning, t.id, handle, false);
      resolve(res);
    };
    const link = attachScript(machineId, runId, {
      done: (f: ScriptDone) => {
        const outcome = (["ok", "failed", "timeout", "blocked", "error", "stopped"] as const).find((o) => o === f.outcome) ?? "error";
        const text = String(f.output ?? "");
        if (outcome === "blocked") recordGuardBlock({ taskId: t.id, agentId: coordinatorId(t.id), tool: shell === "pwsh" ? "PowerShell" : "Bash", input: { command: run }, reason: text || null });
        settle({
          outcome, exitCode: typeof f.exitCode === "number" ? f.exitCode : null,
          output: outcome === "blocked" || outcome === "error" ? clip(text, 1000) : outputTail(text), scan: scanOutput(text),
        });
      },
      lost: (reason) => settle({ outcome: "stopped", exitCode: null, output: `${reason}: the script was stopped there.` }),
    });
    const handle = { kill: () => { link?.send({ t: "script_kill", runId }); } };
    if (!link) return settle({ outcome: "error", exitCode: null, output: "The task's machine isn't connected: do this step yourself from its instructions, or wait for it." });
    track(remoteRunning, t.id, handle, true);
    const env = withLegacyEnv({ ...paramEnv(t.params, t.pinnedCommits), DULL_TASK_ID: t.id, DULL_STEP_ID: stepId, DULL_PROJECT_DIR: base });
    if (!link.send({ t: "script", runId, task: t.id, shell, run, cwd, env, timeoutSec: timeout }))
      return settle({ outcome: "error", exitCode: null, output: `Couldn't reach ${link.name}.` });
    timer = setTimeout(() => {
      handle.kill();
      settle({ outcome: "timeout", exitCode: null, output: `${link.name} didn't answer within ${timeout}s.` });
    }, timeout * 1000 + REMOTE_GRACE_MS);
  });
}

/** The steps whose scripts run for each task now, in start order (a parallel batch runs several): the "Now" row names them. */
const nowSteps = new Map<string, string[]>();
/** "Running script 2a Build iOS", "Running scripts 2a, 2b", "Running the before-build script on this computer". */
function runningText(steps: RoutineStep[], ids: string[]): string {
  if (ids.length === 1 && ids[0] === BEFORE_STEP) return "Running the before-build script on this computer";
  return ids.length === 1 ? `Running script ${stepLabel(steps, ids[0])}` : `Running scripts ${ids.map((id) => numberOf(steps, id)).join(", ")}`;
}
/** A script of `stepId` started (on) or ended: the task's running steps before and after. */
function nowChange(taskId: string, stepId: string, on: boolean): { before: string[]; after: string[] } {
  const before = nowSteps.get(taskId) ?? [];
  const after = on ? [...before, stepId] : before.filter((id) => id !== stepId);
  if (after.length) nowSteps.set(taskId, after);
  else nowSteps.delete(taskId);
  return { before, after };
}
/** The "Now" row after a script started or ended: it names every script still running; a row the agent set since stays. */
function setNow(t: Task, { before, after }: { before: string[]; after: string[] }, on: boolean, at: string) {
  const steps = t.routine?.steps ?? [];
  if (on) t.now = { agentId: coordinatorId(t.id), text: runningText(steps, after), since: at };
  else if (t.now?.text === runningText(steps, before)) {
    if (after.length) t.now = { ...t.now, text: runningText(steps, after) };
    else delete t.now;
  }
}

/** The step's state while its script runs (active, open again if it ran before) and the "Now" row. */
function markStarted(taskId: string, stepId: string, at: string) {
  const change = nowChange(taskId, stepId, true);
  updateTask(taskId, (t) => {
    if (stepId !== BEFORE_STEP) t.steps = settleArchived(rollUpAncestors(t.steps.map((s) => {
      if (s.stepId !== stepId) return s;
      const next: StepState = { ...s, status: "active", startedAt: s.startedAt ?? at };
      delete next.finishedAt;
      return next;
    }), stepId, at));
    setNow(t, change, true, at);
  });
}

/**
 * The run's end: the step done (ok) or failed, via "script", with the run's summary (a build's before-script has no step);
 * the result lines it printed (Task.result, per field); the "script" event; the "Now" row names the scripts still running.
 */
function markFinished(taskId: string, run: ScriptRun, scan: OutputScan) {
  const change = nowChange(taskId, run.stepId, false);
  if (!db.tasks.some((t) => t.id === taskId)) return; // deleted meanwhile
  const at = now();
  const status: StepStatus = run.outcome === "ok" ? "done" : "failed";
  updateTask(taskId, (t) => {
    if (run.stepId !== BEFORE_STEP) t.steps = settleArchived(rollUpAncestors(t.steps.map((s) => (s.stepId !== run.stepId ? s : {
      ...s, status, finishedAt: at, via: "script" as const,
      script: { outcome: run.outcome, exitCode: run.exitCode, durationMs: run.durationMs, at: run.at },
    })), run.stepId, at));
    if (scan.summary || scan.url || scan.commit)
      t.result = {
        ...t.result, ...(scan.summary ? { summary: scan.summary } : {}), ...(scan.url ? { url: scan.url } : {}), ...(scan.commit ? { commit: scan.commit } : {}),
      };
    setNow(t, change, false, at);
  });
  addEvent(taskId, { kind: "script", run });
}

/**
 * Run one script step for a task (by autopilot or the coordinator's run_script) and record it: the step goes active, then
 * done or failed with via "script"; a "script" TaskEvent holds the run. Never throws for the script's own problems (bad
 * folder, guard block, no shell: outcome "error" / "blocked"); throws when the task is gone.
 */
export async function runScript(t: Task, step: RoutineStep, by: ScriptRun["by"]): Promise<ScriptResult> {
  const script = step.script;
  if (!script) throw new Error(`Step ${step.id} is not a script step.`);
  const shell = script.shell ?? "bash";
  const at = now();
  const t0 = Date.now();
  markStarted(t.id, step.id, at);
  const base = taskFolder(t, db.projects.find((p) => p.id === t.projectId));
  const machineId = taskMachine(t);
  const remote = machineId !== LOCAL_MACHINE;
  const cwd = base ? (remote ? remoteScriptCwd(base, script.cwd) : scriptCwd(base, script.cwd)) : null;
  const shown = cwd ?? (base ? (remote ? `${base}/${script.cwd ?? ""}` : path.resolve(base, script.cwd ?? "")) : "");
  let res: Result;
  if (t.worktree && !t.worktreeAt && !t.worktreeRemoved) res = { outcome: "error", exitCode: null, output: "The task's worktree isn't made yet." };
  else if (!base) res = { outcome: "error", exitCode: null, output: "The task has no folder: pick a project or a folder." };
  else if (!cwd) res = { outcome: "error", exitCode: null, output: `The script's folder "${script.cwd}" is outside the task's folder ${base}.` };
  else if (remote) res = await executeRemote(machineId, t, step.id, shell, script.run, cwd, base, timeoutSec(script)); // its runner checks folder + guard
  else if (!fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) res = { outcome: "error", exitCode: null, output: `Folder not found: ${cwd}` };
  else {
    const tool = shell === "pwsh" ? "PowerShell" : "Bash";
    const v = checkToolCall(tool, { command: script.run }, cwd, agentGuard(), db.capabilities);
    if (!v.allowed) {
      recordGuardBlock({ taskId: t.id, agentId: coordinatorId(t.id), tool, input: { command: script.run }, reason: v.reason });
      res = { outcome: "blocked", exitCode: null, output: v.reason ?? "Blocked by the credentials guard." };
    } else res = await execute(t, step.id, shell, script.run, cwd, base, timeoutSec(script));
  }
  return finished(t.id, step.id, res, t0, script.run, shell, shown, by, at);
}

function finished(
  taskId: string, stepId: string, res: Result, t0: number, command: string, shell: ScriptRun["shell"], cwd: string, by: ScriptRun["by"], at: string,
): ScriptResult {
  const { scan = scanOutput(res.output), ...rest } = res;
  const run: ScriptRun = { stepId, ...rest, durationMs: Date.now() - t0, command, shell, cwd, by, at };
  markFinished(taskId, run, scan);
  return { ...run, scan };
}

/**
 * A build's before-script (Routine.build.before): always on this PC, in `base` (the project's folder here) or its cwd
 * inside it, with the guard, the scrubbed env and the task's params like a script step, default timeout 120 s. Logged as a
 * "script" event with stepId "before"; no step changes. Never throws for the script's own problems.
 */
export async function runBefore(t: Task, before: BuildBefore, base: string | null): Promise<ScriptResult> {
  const shell = before.shell ?? "bash";
  const at = now();
  const t0 = Date.now();
  markStarted(t.id, BEFORE_STEP, at);
  const cwd = base ? scriptCwd(base, before.cwd) : null;
  let res: Result;
  if (!base) res = { outcome: "error", exitCode: null, output: "The project has no folder on this computer." };
  else if (!cwd) res = { outcome: "error", exitCode: null, output: `The folder "${before.cwd}" is outside the project's folder ${base}.` };
  else if (!fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) res = { outcome: "error", exitCode: null, output: `Folder not found: ${cwd}` };
  else {
    const tool = shell === "pwsh" ? "PowerShell" : "Bash";
    const v = checkToolCall(tool, { command: before.run }, cwd, agentGuard(), db.capabilities);
    if (!v.allowed) {
      recordGuardBlock({ taskId: t.id, agentId: coordinatorId(t.id), tool, input: { command: before.run }, reason: v.reason });
      res = { outcome: "blocked", exitCode: null, output: v.reason ?? "Blocked by the credentials guard." };
    } else res = await execute(t, BEFORE_STEP, shell, before.run, cwd, base, timeoutSec(before, BEFORE_TIMEOUT_SEC));
  }
  return finished(t.id, BEFORE_STEP, res, t0, before.run, shell, cwd ?? base ?? "", "autopilot", at);
}

/**
 * Run the script steps from `fromId` batch by batch (firstBatch, then nextBatch from the states after each one): a batch's
 * steps run at the same time (on this PC and on a paired machine alike: its runner keys each run by runId), and a batch
 * with a run that didn't pass, or a stop, ends the chain once the whole batch has finished. One chain per task at a time
 * (throws while one runs). Returns the runs in batch order.
 */
export async function runChain(taskId: string, fromId: string, by: ScriptRun["by"]): Promise<ScriptResult[]> {
  if (scriptsBusy(taskId)) throw new Error("A script is already running for this task. Wait for its result.");
  const chain = { stopped: false };
  chains.set(taskId, chain);
  try {
    const t = getTask(taskId);
    const steps = t.routine?.steps ?? [];
    const runs: ScriptResult[] = [];
    for (let batch = firstBatch(steps, t.steps, fromId); batch.length;) {
      const cur = db.tasks.find((x) => x.id === taskId);
      if (chain.stopped || !cur) break;
      const done = await Promise.all(batch.map((id) => runScript(cur, findStep(steps, id)!, by)));
      runs.push(...done);
      const after = db.tasks.find((x) => x.id === taskId);
      if (chain.stopped || !after || done.some((r) => r.outcome !== "ok")) break;
      batch = nextBatch(steps, after.steps, batch);
    }
    return runs;
  } finally {
    chains.delete(taskId);
  }
}
