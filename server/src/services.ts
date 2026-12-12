// The coordinator's service_* tools (d-0058): long-lived processes owned by the server, detached with their own log fd,
// stopped by service_stop or when the task ends. On macOS and Linux a server restart leaves them running (restart.ts exitNow
// spares them) and the next boot adopts them; on Windows it stops them. Sub-agents can't call them (agent.ts guardHook).
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { syncSpawn } from "./syncSpawn.ts";
import { tool } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import type { Task, TaskService } from "../../shared/types.ts";
import { taskMachine } from "../../shared/folders.ts";
import { LOCAL_MACHINE } from "../../shared/runner.ts";
import { taskRef } from "../../shared/taskRef.ts";
import { checkToolCall } from "../../scripts/creds-guard.mjs";
import { addCoordinatorTools, workFolder } from "./agent.ts";
import { coordinatorId } from "./agents.ts";
import { recordGuardBlock } from "./guardBlocks.ts";
import { gitBash, scriptBaseEnv } from "./scripts.ts";
import { addEvent, agentGuard, db, notesDir, onTaskDeleted, onTaskSaved, updateTask } from "./store.ts";
import { clip, hhmm, now, oneLine } from "./util.ts";

const reply = (text: string) => ({ content: [{ type: "text" as const, text }] });
const failed = (text: string) => ({ ...reply(text), isError: true });

const COMMAND_MAX = 2000;
const STARTUP_MS = 1500;
const STOP_WAIT_MS = 5000;
const SWEEP_MS = 30_000;
const TAIL_BYTES = 16_384;
const ENDED: readonly Task["status"][] = ["done", "failed", "stopped"];
const KEEPS = process.platform === "win32" ? "across turns (a server restart stops it)" : "across turns and server restarts";

// ---------- pure ----------
export const SERVICE_NAME = /^[a-z0-9][a-z0-9._-]{0,39}$/i;
/** Names match case-insensitively: "Metro" and "metro" would share one log on a case-insensitive disk. */
const sameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** What is wrong with service_start's name, command or port; null = nothing. */
export function startInputError(a: { name: string; command: string; port?: number }): string | null {
  if (!SERVICE_NAME.test(a.name))
    return `"${a.name}" isn't a service name: up to 40 letters, digits, ".", "_" or "-", starting with a letter or digit.`;
  if (!a.command.trim()) return "The command is empty.";
  if (a.command.length > COMMAND_MAX) return `The command is longer than ${COMMAND_MAX} characters: put it in a script and run that.`;
  if (a.port !== undefined && !(Number.isInteger(a.port) && a.port >= 1 && a.port <= 65535))
    return `${a.port} isn't a port: give a whole number from 1 to 65535.`;
  return null;
}

/** The running service (of any task) that holds the port, with its task; null = none. */
export function portHolder(tasks: readonly Task[], port: number): { task: Task; service: TaskService } | null {
  for (const task of tasks) {
    const service = task.services?.find((s) => s.state === "running" && s.port === port);
    if (service) return { task, service };
  }
  return null;
}

/** One line on where a service stands: running since when, or how and when it ended. */
export function stateText(s: TaskService): string {
  const ids = [`pid ${s.pid}`, ...(s.port ? [`port ${s.port}`] : [])].join(", ");
  if (s.state === "running") return `running (${ids}) since ${hhmm(s.startedAt)}`;
  const how = s.state === "stopped" ? `stopped${s.stoppedBy ? ` (${s.stoppedBy})` : ""}` : `exited${typeof s.exitCode === "number" ? ` (code ${s.exitCode})` : ""}`;
  return `${how}${s.endedAt ? ` at ${hhmm(s.endedAt)}` : ""} (${ids}, started ${hhmm(s.startedAt)})`;
}

/** service_list's text: running ones first, each with its command, folder, log and the log's last lines (`tails` by name). */
export function listText(services: readonly TaskService[], tails: Record<string, string[]>): string {
  if (!services.length) return "No services. Start one with service_start.";
  const running = (s: TaskService) => (s.state === "running" ? 0 : 1);
  return [...services].sort((a, b) => running(a) - running(b)).map((s) => [
    `${s.name}: ${stateText(s)}`,
    `  command: ${clip(oneLine(s.command), 300)}`,
    `  cwd: ${s.cwd}`,
    `  log: ${s.log}`,
    ...(tails[s.name]?.length ? ["  last lines:", ...tails[s.name].map((l) => `    ${clip(l, 200)}`)] : []),
  ].join("\n")).join("\n\n");
}

// ---------- processes ----------
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const taskOf = (taskId: string) => db.tasks.find((t) => t.id === taskId);
const keyOf = (taskId: string, name: string) => `${taskId}/${name.toLowerCase()}`;

const known = new Map<string, { taskId: string; name: string; pid: number; pidStart?: string; child?: ChildProcess }>();
const stopping = new Set<string>();

function startOf(pid: number): string | null {
  if (process.platform === "win32") return null;
  const r = syncSpawn("ps", ["-o", "lstart=", "-p", String(pid)], { encoding: "utf8", timeout: 5000, env: { ...process.env, LC_ALL: "C", TZ: "UTC" } });
  return r.status === 0 ? r.stdout.trim() || null : null;
}

function pidExists(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (e: any) { return e?.code === "EPERM"; }
}

function isAlive(s: { pid: number; pidStart?: string }): boolean {
  if (!pidExists(s.pid)) return false;
  if (!s.pidStart) return true;
  const start = startOf(s.pid);
  return start === null || start === s.pidStart;
}

function signalGroup(pid: number, signal: NodeJS.Signals | 0): boolean {
  try { process.kill(-pid, signal); return true; } catch { return false; }
}

/** The main process exited by itself: what it left in its group would keep the port with no record. */
function endLeftovers(pid: number) {
  if (process.platform !== "win32") signalGroup(pid, "SIGTERM");
}

function taskkill(pid: number): Promise<void> {
  return new Promise((resolve) => {
    const p = spawn("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
    p.on("error", () => resolve());
    p.on("close", () => resolve());
  });
}

async function endProcess(s: { pid: number; pidStart?: string }) {
  const reused = pidExists(s.pid) && !isAlive(s);
  if (reused) return;
  if (process.platform === "win32") {
    if (pidExists(s.pid)) await taskkill(s.pid);
    return;
  }
  if (!signalGroup(s.pid, "SIGTERM")) return;
  for (let waited = 0; waited < STOP_WAIT_MS && signalGroup(s.pid, 0); waited += 200) await sleep(200);
  if (!signalGroup(s.pid, "SIGKILL")) return;
  for (let waited = 0; waited < 1000 && signalGroup(s.pid, 0); waited += 100) await sleep(100);
}

/** Something on this computer listens on the port. Each loopback and wildcard address is tried: macOS lets a wildcard listen past a loopback one. */
export async function portInUse(port: number): Promise<boolean> {
  for (const host of ["127.0.0.1", "::1", "0.0.0.0", "::"]) if (await listenFails(port, host)) return true;
  return false;
}

function listenFails(port: number, host: string): Promise<boolean> {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.once("error", (e: NodeJS.ErrnoException) => resolve(e.code === "EADDRINUSE"));
    s.listen(port, host, () => s.close(() => resolve(false)));
  });
}

function tailLines(file: string, n: number): string[] {
  try {
    const fd = fs.openSync(file, "r");
    try {
      const size = fs.fstatSync(fd).size;
      const buf = Buffer.alloc(Math.min(size, TAIL_BYTES));
      fs.readSync(fd, buf, 0, buf.length, size - buf.length);
      const text = buf.toString("utf8").replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "");
      return text.split(/\r?\n|\r/).map((l) => l.trimEnd()).filter((l) => l.trim()).slice(-n);
    } finally { fs.closeSync(fd); }
  } catch { return []; }
}

function patchService(taskId: string, name: string, pid: number, patch: Partial<TaskService>): boolean {
  const s = taskOf(taskId)?.services?.find((x) => x.name === name && x.pid === pid && x.state === "running");
  if (!s) return false;
  updateTask(taskId, () => { Object.assign(s, patch); });
  return true;
}

/** Stop one of the task's running services and record why; false when it isn't running or is being stopped already. */
export async function stopService(taskId: string, name: string, by: string): Promise<boolean> {
  const key = keyOf(taskId, name);
  const s = taskOf(taskId)?.services?.find((x) => x.name === name && x.state === "running");
  if (!s || stopping.has(key)) return false;
  stopping.add(key);
  try { await endProcess(s); } finally { stopping.delete(key); }
  if (known.get(key)?.pid === s.pid) known.delete(key);
  if (patchService(taskId, name, s.pid, { state: "stopped", stoppedBy: by, endedAt: now() }))
    addEvent(taskId, { kind: "system", text: by === "service_stop" ? `Service ${name} stopped` : `Service ${name} stopped: ${by}` });
  return true;
}

/** One pass: a deleted task's services are killed and forgotten, an ended task's stopped, a gone process marked exited. */
export function sweepServices() {
  for (const [key, e] of [...known]) {
    if (stopping.has(key)) continue;
    const t = taskOf(e.taskId);
    if (!t) {
      known.delete(key);
      void endProcess(e);
      continue;
    }
    const s = t.services?.find((x) => x.name === e.name && x.pid === e.pid && x.state === "running");
    if (!s) known.delete(key);
    else if (ENDED.includes(t.status)) void stopService(t.id, s.name, "the task ended");
    else if (!isAlive(s)) {
      known.delete(key);
      if (!pidExists(s.pid)) endLeftovers(s.pid);
      if (patchService(t.id, s.name, s.pid, { state: "exited", exitCode: null, endedAt: now() }))
        addEvent(t.id, { kind: "system", text: `Service ${s.name} is gone (found by Dull)` });
    }
  }
}

function launch(taskId: string, name: string, command: string, cwd: string, port: number | undefined, bash: string): TaskService | { error: string } {
  const log = path.join(notesDir(taskId), "services", `${name}.log`);
  let child: ChildProcess;
  try {
    fs.mkdirSync(path.dirname(log), { recursive: true });
    const fd = fs.openSync(log, "a");
    try {
      fs.writeSync(fd, `--- ${now()} service_start ${name}: ${oneLine(command)} (cwd ${cwd}${port ? `, port ${port}` : ""})\n`);
      child = spawn(bash, ["-c", command], {
        cwd, env: { ...scriptBaseEnv(), DULL_TASK_ID: taskId, DULL_SERVICE: name }, stdio: ["ignore", fd, fd], windowsHide: true,
        detached: process.platform !== "win32",
      });
    } finally { fs.closeSync(fd); }
  } catch (e: any) {
    return { error: `Couldn't start it: ${e?.message ?? e}` };
  }
  child.on("error", () => {});
  const pid = child.pid;
  if (!pid) return { error: `Couldn't start ${bash}.` };
  child.unref();
  const key = keyOf(taskId, name);
  child.on("exit", (code, signal) => {
    if (known.get(key)?.child !== child || stopping.has(key)) return;
    known.delete(key);
    endLeftovers(pid);
    if (patchService(taskId, name, pid, { state: "exited", exitCode: code, endedAt: now() }))
      addEvent(taskId, { kind: "system", text: `Service ${name} exited (${code === null ? `signal ${signal}` : `code ${code}`})` });
  });
  const pidStart = startOf(pid) ?? undefined;
  const service: TaskService = {
    name, command, cwd, ...(port ? { port } : {}), pid, ...(pidStart ? { pidStart } : {}), log, state: "running", startedAt: now(),
  };
  updateTask(taskId, (t) => { t.services = [...(t.services ?? []).filter((s) => !sameName(s.name, name)), service]; });
  known.set(key, { taskId, name, pid, pidStart, child });
  addEvent(taskId, { kind: "system", text: `Service ${name} started: ${clip(oneLine(command), 200)} (pid ${pid}${port ? `, port ${port}` : ""})` });
  return service;
}

function conflict(taskId: string, name: string, port: number | undefined): string | null {
  const t = taskOf(taskId);
  if (!t) return "This task is gone.";
  const same = t.services?.find((s) => sameName(s.name, name) && s.state === "running");
  if (same) return `${same.name} is already running (pid ${same.pid}): stop it first, or pick another name.`;
  const held = port === undefined ? null : portHolder(db.tasks, port);
  if (held)
    return `Port ${port} is held by service ${held.service.name} of ${held.task.id === taskId ? "this task" : taskRef(held.task.num)} (pid ${held.service.pid}).`;
  return null;
}

const isDir = (p: string) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };

// ---------- the tools ----------
export function serviceTools(taskId: string) {
  return [
    tool("service_start",
      "Start a long-lived process for this task (Metro on a port, a booted emulator, a dev server), owned by the Dull server " +
      `instead of a background Bash: it keeps running ${KEEPS} until service_stop or the task ` +
      "ends (done, failed or stopped). Its output goes to services/<name>.log in the task's notes folder. Refused when this " +
      "task already runs a service of that name or the port is taken. Only on the Dull server's computer.",
      {
        name: z.string().describe("Short name, unique in this task: letters, digits, \".\", \"_\" or \"-\" (e.g. metro, emulator)"),
        command: z.string().describe("The bash command; it runs in the foreground and must not exit while the service is up (no trailing & or nohup)"),
        port: z.number().optional().describe("The port it serves on, if any: it must be free, and no other service may take it while this one runs"),
        cwd: z.string().optional().describe("The folder to run in; relative = against the task's folder (the default)"),
      },
      async (a) => {
        const t = taskOf(taskId);
        if (!t) return failed("This task is gone.");
        const name = a.name.trim();
        const command = a.command.replace(/\r\n?/g, "\n").trim();
        const bad = startInputError({ name, command, port: a.port });
        if (bad) return failed(`${bad} Nothing was started.`);
        if (taskMachine(t) !== LOCAL_MACHINE)
          return failed("Services run only on the Dull server's computer, and this task works on a paired machine. Nothing was started.");
        let cwd: string;
        try { cwd = path.resolve(workFolder(t), a.cwd?.trim() || "."); } catch (e: any) { return failed(`${e?.message ?? e} Nothing was started.`); }
        if (!isDir(cwd)) return failed(`${cwd} isn't a folder. Nothing was started.`);
        const v = checkToolCall("Bash", { command }, cwd, agentGuard(), db.capabilities);
        if (!v.allowed) {
          recordGuardBlock({ taskId, agentId: coordinatorId(taskId), tool: "Bash", input: { command }, reason: v.reason });
          return failed(`${v.reason ?? "Blocked by the credentials guard."} Nothing was started.`);
        }
        const bash = gitBash();
        if (!bash) return failed("Git Bash wasn't found: install Git for Windows or set CLAUDE_CODE_GIT_BASH_PATH. Nothing was started.");
        const busy = a.port !== undefined && (await portInUse(a.port));
        // No await from here to the saved record: two starts at once can't both pass, and an exit always finds the record.
        sweepServices();
        const why = conflict(taskId, name, a.port) ?? (busy ? `Port ${a.port} is in use by another process: stop it or pick another port.` : null);
        if (why) return failed(`${why} Nothing was started.`);
        const started = launch(taskId, name, command, cwd, a.port, bash);
        if ("error" in started) return failed(`${started.error} Nothing was started.`);
        await sleep(STARTUP_MS);
        const s = taskOf(taskId)?.services?.find((x) => x.name === name && x.pid === started.pid);
        if (s?.state === "exited") {
          const code = typeof s.exitCode === "number" ? `code ${s.exitCode}` : "killed by a signal";
          const tail = tailLines(s.log, 20);
          return failed(`${name} exited right away (${code}).${tail.length ? ` Last lines of ${s.log}:\n${tail.join("\n")}` : ` Log: ${s.log}`}`);
        }
        if (s?.state === "stopped") return failed(`${name} was stopped right away (${s.stoppedBy ?? "stopped"}).`);
        return reply(`Started ${name} (pid ${started.pid}${a.port ? `, port ${a.port}` : ""}). Log: ${started.log}. It keeps running ` +
          `${KEEPS} until service_stop or the task ends.`);
      },
      { alwaysLoad: true }),

    tool("service_list",
      "This task's services, running ones first: state, pid, port, since when (or how and when it ended), command, folder, log " +
      "path and the log's last lines.",
      {},
      async () => {
        sweepServices();
        const services = taskOf(taskId)?.services ?? [];
        return reply(listText(services, Object.fromEntries(services.map((s) => [s.name, tailLines(s.log, 3)]))));
      }),

    tool("service_stop",
      "Stop one of this task's services: SIGTERM to its whole process group, then SIGKILL after 5 s. Its log stays.",
      { name: z.string().describe("The service's name") },
      async (a) => {
        const name = a.name.trim();
        sweepServices();
        const services = taskOf(taskId)?.services ?? [];
        const s = services.find((x) => sameName(x.name, name));
        if (!s) return failed(`No service named "${name}" in this task (${services.map((x) => x.name).join(", ") || "none"}).`);
        if (s.state !== "running") return reply(`${s.name} isn't running: ${stateText(s)}.`);
        if (!(await stopService(taskId, s.name, "service_stop"))) return reply(`${s.name} is being stopped already.`);
        return reply(`Stopped ${s.name} (pid ${s.pid}).`);
      }),
  ];
}

/**
 * At boot: adopt every task's running services (the sweep marks the gone ones exited), then sweep every 30 s. On Windows
 * the restart killed them (exitNow) and a pid can't be told from a reused one, so they are marked stopped instead.
 */
export function startServices() {
  for (const t of db.tasks)
    for (const s of (t.services ?? []).filter((x) => x.state === "running")) {
      if (process.platform !== "win32") known.set(keyOf(t.id, s.name), { taskId: t.id, name: s.name, pid: s.pid, pidStart: s.pidStart });
      else if (patchService(t.id, s.name, s.pid, { state: "stopped", stoppedBy: "the server restart", endedAt: now() }))
        addEvent(t.id, { kind: "system", text: `Service ${s.name} stopped by the server restart` });
    }
  sweepServices();
  setInterval(sweepServices, SWEEP_MS).unref();
}

onTaskSaved((t) => {
  if (!ENDED.includes(t.status)) return;
  for (const s of t.services ?? []) if (s.state === "running") void stopService(t.id, s.name, "the task ended");
});

onTaskDeleted((t) => {
  for (const s of t.services ?? []) {
    if (s.state !== "running") continue;
    known.delete(keyOf(t.id, s.name));
    void endProcess(s);
  }
});

// Safe at import: agent.ts never imports this module.
addCoordinatorTools((taskId) => serviceTools(taskId));
