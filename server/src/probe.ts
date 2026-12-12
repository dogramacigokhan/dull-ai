// Short read-only bash commands the server runs for its own checks (d-0070; docs/MACHINES.md §11.6): the repo probe
// (portable.ts repoProbeScript) at a milestone report and at a migration's confirm, and the project's machine check
// (Project.machineCheck) on a migration's target. This PC: Git Bash with the agents' scrubbed env; a paired machine: a
// `script` frame to its runner (its roots, guard and timeout apply). No step run: no ScriptRun, TaskEvent or Now row.
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";
import { LOCAL_MACHINE } from "../../shared/runner.ts";
import { checkToolCall } from "../../scripts/creds-guard.mjs";
import { agentGuard, db } from "./store.ts";
import { attachScript, machineName } from "./machines.ts";
import { gitBash, outputTail, scriptBaseEnv } from "./scripts.ts";
import { clip, newId } from "./util.ts";
import { privateDir, userTmpDir } from "../../runner/src/notes.ts";

/** ok = it ran and exited 0. output = what it printed (capped), or why it didn't run (offline, guard, no bash, no folder). */
export interface ProbeResult { ok: boolean; exitCode: number | null; output: string; timedOut?: boolean }

/** Output kept (chars): a runner sends at most the last 16k of a script's output. */
export const PROBE_MAX = 16_000;
/** How long past its timeout the server waits for a paired machine's answer. */
const REMOTE_GRACE_MS = 10_000;
/** Temp script files: outside every repo, private to this user (privateDir), deleted after the run. */
const PROBE_DIR = userTmpDir("dull-probes");

export interface ProbeOpts {
  /** The task it runs for (a runner logs it). */
  taskId?: string;
  /**
   * head = the start of the output matters (the repo probe: git state first): cut at its source after PROBE_MAX bytes,
   * since a runner sends only the tail of a longer one. tail (default) = the end matters (the machine check).
   */
  keep?: "head" | "tail";
  /** Check the command with the credentials guard on this PC too (a runner always does): set for configured commands. */
  guard?: boolean;
}

/** The script as it runs: with keep head, its whole output (stderr too) cut after PROBE_MAX bytes. Pure. */
export function probeScript(script: string, keep: "head" | "tail" = "tail"): string {
  const s = script.replace(/\r\n?/g, "\n");
  return keep === "head" ? `{\n${s}\n} 2>&1 | head -c ${PROBE_MAX}\n` : `${s}\n`;
}

/** The output kept: its start (head) or its end (tail), ≤ PROBE_MAX chars. Pure. */
export const capOutput = (text: string, keep: "head" | "tail" = "tail") =>
  text.length <= PROBE_MAX ? text : keep === "head" ? text.slice(0, PROBE_MAX) : text.slice(-PROBE_MAX);

/** Why a run didn't pass, in a few words: "timed out after 60 s", "exit 1"; "" when it passed or never ran. Pure. */
export function failWhy(r: ProbeResult, timeoutSec: number): string {
  if (r.ok) return "";
  if (r.timedOut) return `timed out after ${timeoutSec} s`;
  return r.exitCode !== null ? `exit ${r.exitCode}` : "";
}

/**
 * TaskMigration.check from a machine-check run: ok = its output's tail (≤ 3000 chars); else why it didn't pass, then the
 * end of what it printed ("exit 1: …", "timed out after 60 s: …", "Mac is offline"). Pure.
 */
export function checkResult(command: string, r: ProbeResult, timeoutSec: number): { command: string; ok: boolean; output: string } {
  const tail = outputTail(r.output, 60, 3000);
  if (r.ok) return { command, ok: true, output: tail || "(no output)" };
  const why = failWhy(r, timeoutSec);
  const text = why ? (tail ? `${why}: ${outputTail(r.output, 20, 1000)}` : why) : tail || "it failed without output";
  return { command, ok: false, output: clip(text, 3000) };
}

/**
 * Run `script` with bash in `cwd` on that computer (LOCAL_MACHINE = this PC), killed at timeoutSec. Never throws: a run
 * that couldn't start resolves ok false with the reason as its output.
 */
export function runProbe(machineId: string, cwd: string, script: string, timeoutSec: number, opts: ProbeOpts = {}): Promise<ProbeResult> {
  const keep = opts.keep ?? "tail";
  const run = probeScript(script, keep);
  return machineId === LOCAL_MACHINE ? runLocal(cwd, run, script, timeoutSec, keep, !!opts.guard) : runRemote(machineId, cwd, run, timeoutSec, keep, opts.taskId);
}

function runLocal(cwd: string, run: string, command: string, timeoutSec: number, keep: "head" | "tail", guard: boolean): Promise<ProbeResult> {
  const fail = (output: string) => Promise.resolve<ProbeResult>({ ok: false, exitCode: null, output });
  if (!fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) return fail(`Folder not found: ${cwd}`);
  if (guard) {
    const v = checkToolCall("Bash", { command }, cwd, agentGuard(), db.capabilities);
    if (!v.allowed) return fail(v.reason ?? "Blocked by the credentials guard.");
  }
  const exe = gitBash();
  if (!exe) return fail("Git Bash wasn't found: install Git for Windows or set CLAUDE_CODE_GIT_BASH_PATH.");
  const file = path.join(PROBE_DIR, `${newId("probe")}.sh`);
  try {
    privateDir(PROBE_DIR);
    fs.writeFileSync(file, run, { mode: 0o600 });
  } catch (e: any) {
    return fail(`Couldn't write the script: ${e?.message ?? e}`);
  }
  return new Promise<ProbeResult>((resolve) => {
    let out = "";
    const add = (s: string) => { out += s; if (out.length > PROBE_MAX * 2) out = keep === "head" ? out.slice(0, PROBE_MAX) : out.slice(-PROBE_MAX); };
    let child: ChildProcess;
    try {
      child = spawn(exe, [file.split(path.sep).join("/")], {
        cwd, env: scriptBaseEnv(), stdio: ["ignore", "pipe", "pipe"], windowsHide: true, detached: process.platform !== "win32",
      });
    } catch (e: any) {
      fs.rm(file, { force: true }, () => {});
      return resolve({ ok: false, exitCode: null, output: `Couldn't start bash: ${e?.message ?? e}` });
    }
    for (const s of [child.stdout!, child.stderr!]) { const d = new StringDecoder("utf8"); s.on("data", (b: Buffer) => add(d.write(b))); }
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; killTree(child); }, timeoutSec * 1000);
    let settled = false;
    const settle = (r: ProbeResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.stdout?.destroy();
      child.stderr?.destroy();
      fs.rm(file, { force: true }, () => {});
      resolve(r);
    };
    child.on("error", (e) => settle({ ok: false, exitCode: null, output: `Couldn't start bash: ${e.message}` }));
    child.on("exit", (code) => {
      const done = () => settle(timedOut
        ? { ok: false, exitCode: null, output: capOutput(out, keep), timedOut: true }
        : { ok: code === 0, exitCode: code, output: capOutput(out, keep) });
      // A process the command left running in the background may hold the pipes open: don't wait for it.
      const grace = setTimeout(done, 1000);
      child.on("close", () => { clearTimeout(grace); done(); });
    });
  });
}

/** Its whole tree (Windows) or process group (it was spawned detached elsewhere). */
function killTree(child: ChildProcess) {
  const pid = child.pid;
  if (!pid) return;
  if (process.platform === "win32") {
    spawn("taskkill", ["/F", "/T", "/PID", String(pid)], { stdio: "ignore", windowsHide: true }).on("error", () => {});
    return;
  }
  try { process.kill(-pid, "SIGKILL"); } catch { try { child.kill("SIGKILL"); } catch { /* gone */ } }
}

function runRemote(machineId: string, cwd: string, run: string, timeoutSec: number, keep: "head" | "tail", taskId = "probe"): Promise<ProbeResult> {
  const runId = newId("run");
  return new Promise<ProbeResult>((resolve) => {
    let settled = false;
    let timer: NodeJS.Timeout | undefined;
    const settle = (r: ProbeResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      link?.detach();
      resolve(r);
    };
    const link = attachScript(machineId, runId, {
      done: (f) => {
        const output = capOutput(String(f.output ?? ""), keep);
        const exitCode = typeof f.exitCode === "number" ? f.exitCode : null;
        settle(f.outcome === "timeout" ? { ok: false, exitCode: null, output, timedOut: true } : { ok: f.outcome === "ok", exitCode, output });
      },
      lost: (reason) => settle({ ok: false, exitCode: null, output: `${reason}.` }),
    });
    if (!link) return settle({ ok: false, exitCode: null, output: `${machineName(machineId)} is offline` });
    if (!link.send({ t: "script", runId, task: taskId, shell: "bash", run, cwd, env: {}, timeoutSec: Math.max(1, Math.round(timeoutSec)) }))
      return settle({ ok: false, exitCode: null, output: `Couldn't reach ${link.name}` });
    timer = setTimeout(() => {
      link.send({ t: "script_kill", runId });
      settle({ ok: false, exitCode: null, output: `${link.name} didn't answer within ${timeoutSec} s`, timedOut: true });
    }, timeoutSec * 1000 + REMOTE_GRACE_MS);
  });
}
