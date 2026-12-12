// Script steps of this machine's tasks (docs/MACHINES.md §1): the server's `script` frame runs with bash (/bin/bash) or
// pwsh (only when installed) in the task's folder (inside the roots), after this machine's guard, with a scrubbed env, in
// its own process group; a timeout, a `script_kill` or a lost connection ends the whole group. Answered once by
// `script_done` (the end of the output; the server cuts the tail for the log).
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";
import { checkToolCall, scrubEnv } from "../../scripts/creds-guard.mjs";
import type { RunnerCap, RunnerFrame, RunnerGuard, ScriptOutcome, ServerFrame } from "../../shared/runner.ts";
import { privateDir, userTmpDir } from "./notes.ts";
import { insideRoots, lastChars } from "./pure.ts";

type ScriptFrame = Extract<ServerFrame, { t: "script" }>;
type Done = Extract<RunnerFrame, { t: "script_done" }>;

/** What a script needs from its connection. */
export interface ScriptContext {
  /** This machine's name (for messages). */
  name: string;
  roots: string[];
  guard: RunnerGuard;
  caps: RunnerCap[];
}

const win = process.platform === "win32";
/** Output kept while a script runs (the end of it goes back). */
const KEEP_CHARS = 64_000;
/** Temp script files: outside every project, private to this user (privateDir), deleted after the run. */
const SCRIPT_DIR = userTmpDir("dull-runner-scripts");

let bash: string | null | undefined;
/** /bin/bash; on a Windows stand-in runner Git Bash (never WSL's System32\bash.exe). Cached; null when there is none. */
function bashPath(): string | null {
  if (bash !== undefined) return bash;
  if (!win) return (bash = fs.existsSync("/bin/bash") ? "/bin/bash" : null);
  const env = process.env;
  const usable = (p: string | undefined): p is string => !!p && !/[\\/]windows[\\/]system32[\\/]/i.test(p) && fs.existsSync(p);
  const installs = [env.ProgramW6432, env.ProgramFiles, env["ProgramFiles(x86)"], env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, "Programs")]
    .filter((r): r is string => !!r)
    .map((r) => path.join(r, "Git", "bin", "bash.exe"));
  const hit = [env.CLAUDE_CODE_GIT_BASH_PATH, ...installs].find(usable);
  if (hit) return (bash = hit);
  const where = spawnSync("where.exe", ["git"], { encoding: "utf8", windowsHide: true });
  for (const git of (where.stdout ?? "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean))
    for (let dir = path.dirname(git), i = 0; i < 3; i++, dir = path.dirname(dir)) {
      const b = path.join(dir, "bin", "bash.exe");
      if (usable(b)) return (bash = b);
    }
  return (bash = null);
}

let pwsh: string | null | undefined;
/** pwsh when it is installed here (PowerShell 7), else null. Cached. */
function pwshPath(): string | null {
  if (pwsh !== undefined) return pwsh;
  const r = win
    ? spawnSync("where.exe", ["pwsh"], { encoding: "utf8", windowsHide: true })
    : spawnSync("/bin/sh", ["-c", "command -v pwsh"], { encoding: "utf8" });
  const p = (r.stdout ?? "").split(/\r?\n/).map((s) => s.trim()).find(Boolean);
  return (pwsh = p && fs.existsSync(p) ? p : null);
}

/**
 * The scrubbed env (no Claude login either: a script isn't Claude Code) plus the server's DULL_* variables only, and
 * DULL_SCRIPT_RUN = the run's id. The pre-Dull names of the same variables pass too (existing build scripts use them).
 */
function scriptEnv(f: ScriptFrame, guard: RunnerGuard): NodeJS.ProcessEnv {
  const env = scrubEnv(process.env, guard);
  for (const k of Object.keys(env)) if (/^(ANTHROPIC_API_KEY|ANTHROPIC_AUTH_TOKEN|CLAUDE_CODE_OAUTH_TOKEN)$/i.test(k)) delete env[k];
  const extra: Record<string, string> = {};
  for (const [k, v] of Object.entries(f.env ?? {})) if (/^(DULL|ROUTINES)_[A-Z_]+$/.test(k) && typeof v === "string") extra[k] = v;
  return { ...env, ...extra, DULL_SCRIPT_RUN: f.runId, ROUTINES_SCRIPT_RUN: f.runId };
}

/** The run's whole process group (POSIX: it was spawned detached, so -pid is its group) or tree (Windows). */
function killGroup(child: ChildProcess) {
  const pid = child.pid;
  if (!pid) return;
  if (win) {
    spawn("taskkill", ["/F", "/T", "/PID", String(pid)], { stdio: "ignore", windowsHide: true }).on("error", () => {});
    return;
  }
  try { process.kill(-pid, "SIGKILL"); } catch { try { child.kill("SIGKILL"); } catch { /* gone */ } }
}

/** Start one script; `done` is called exactly once. kill() = stopped (the whole group). */
export function startScript(f: ScriptFrame, ctx: ScriptContext, done: (d: Done) => void): { kill(): void } {
  let over = false;
  const finish = (outcome: ScriptOutcome, exitCode: number | null, output: string) => {
    if (over) return;
    over = true;
    done({ t: "script_done", runId: f.runId, outcome, exitCode, output: lastChars(output) });
  };
  const refuse = (outcome: "error" | "blocked", text: string) => { finish(outcome, null, text); return { kill() {} }; };

  let cwd: string;
  try { cwd = fs.realpathSync(String(f.cwd ?? "")); } catch { return refuse("error", `Folder not found on ${ctx.name}: ${f.cwd}`); }
  const roots = ctx.roots.flatMap((r) => { try { return [fs.realpathSync(r)]; } catch { return []; } });
  if (!insideRoots(cwd, roots, win)) return refuse("error", `${f.cwd} is outside this runner's folders (${ctx.roots.join(", ")}).`);
  const run = String(f.run ?? "");
  const shell = f.shell === "pwsh" ? "pwsh" : "bash";
  const v = checkToolCall(shell === "pwsh" ? "PowerShell" : "Bash", { command: run }, cwd, ctx.guard, ctx.caps);
  if (!v.allowed) return refuse("blocked", v.reason ?? "Blocked by the credentials guard.");

  let exe: string | null;
  let args: string[];
  let file: string | undefined;
  if (shell === "pwsh") {
    exe = pwshPath();
    if (!exe) return refuse("error", `pwsh isn't installed on ${ctx.name}: do this step yourself from its instructions.`);
    args = ["-NoProfile", "-NonInteractive", "-Command", run];
  } else {
    exe = bashPath();
    if (!exe) return refuse("error", `${win ? "Git Bash" : "/bin/bash"} wasn't found on ${ctx.name}.`);
    try {
      file = path.join(privateDir(SCRIPT_DIR), `${f.runId.replace(/[^\w-]/g, "_")}.sh`);
      fs.writeFileSync(file, `${run.replace(/\r\n?/g, "\n")}\n`, { mode: 0o600 });
    } catch (e) {
      return refuse("error", `Couldn't write the script: ${(e as Error).message}`);
    }
    args = [file.split(path.sep).join("/")];
  }

  let out = "";
  const add = (s: string) => { out += s; if (out.length > KEEP_CHARS) out = out.slice(-KEEP_CHARS / 2); };
  let stopped = false;
  let timedOut = false;
  const child = spawn(exe, args, {
    cwd, env: scriptEnv(f, ctx.guard), stdio: ["ignore", "pipe", "pipe"], windowsHide: true,
    detached: !win, // its own process group, so a kill reaches its children
  });
  for (const s of [child.stdout, child.stderr]) { const d = new StringDecoder("utf8"); s.on("data", (b: Buffer) => add(d.write(b))); }
  const secs = Math.min(Math.max(Math.round(Number(f.timeoutSec) || 600), 1), 3600);
  const timer = setTimeout(() => { if (!stopped) { timedOut = true; killGroup(child); } }, secs * 1000);
  const settle = (outcome: ScriptOutcome, code: number | null) => {
    clearTimeout(timer);
    child.stdout.destroy();
    child.stderr.destroy();
    if (file) fs.rm(file, { force: true }, () => {});
    finish(outcome, code, out);
  };
  child.on("error", (e) => { out = `Couldn't start ${shell}: ${e.message}`; settle("error", null); });
  child.on("exit", (code) => {
    const end = () => settle(timedOut ? "timeout" : stopped ? "stopped" : code === 0 ? "ok" : "failed", timedOut || stopped ? null : code);
    // A process the script left running in the background may hold the pipes open: don't wait for it.
    const grace = setTimeout(end, 1000);
    child.on("close", () => { clearTimeout(grace); end(); });
  });
  return { kill() { if (over || stopped || timedOut) return; stopped = true; killGroup(child); } };
}
