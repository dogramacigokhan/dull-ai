// One e2e group's world: its own fake model, temp data / secrets / project / Claude config folders, a server on a free
// port with the fake model's env, and the helpers the cases use. The safety net stops the group (exit 3) at once when a
// request reaches the fake with another key or model, or a session transcript holds a reply from any other model. A
// subscriber group logs the CLI in with a fake OAuth token instead of the API key (plan limits only exist there).
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import type { AppState, Task, TaskEventEnvelope, ThreadEntry, Routine } from "../../../shared/types.ts";
import { FAKE_KEY, FAKE_MODEL, FAKE_OAUTH, startFakeModel, type FakeModel, type FakeRequest } from "./fakeModel.ts";
import { cookieName } from "../../src/auth.ts";

export const SERVER_DIR = path.resolve(import.meta.dirname, "../..");
export const REPO = path.resolve(SERVER_DIR, "..");
const made: string[] = [];
const tmp = (name: string) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), `dull-e2e-${name}-`)); made.push(d); return d; };
export const removeTemp = () => { for (const d of made) fs.rmSync(d, { recursive: true, force: true, maxRetries: 3 }); };

export let DATA = "";
export let PROJ = "";
// Its own secrets folder (password + Pushover keys): never the owner's real one. No "creds" in the path (the guard).
export let SECRETS = "";
export let CLAUDE_HOME = "";
export const PASSWORD = "e2e password";
export const tempDir = tmp;
/** The main folder's device id (seedDevice). */
export let MAIN_DEVICE = "";
/**
 * Writes a fresh config folder's Claude Code device id (userID in .claude.json) before any CLI runs there, and returns it.
 * CLIs that start close together on a fresh folder each make their own, so a limit per device would miss some of them.
 */
export function seedDevice(dir: string): string {
  const id = crypto.randomBytes(32).toString("hex");
  fs.writeFileSync(path.join(dir, ".claude.json"), JSON.stringify({ userID: id }));
  return id;
}

export const HEARTBEAT_ENV = { DULL_RUNNER_PING_MS: "500", DULL_RUNNER_DEAD_MS: "2000" };
export const MIGRATE_ENV = { DULL_MIGRATE_GRACE_MS: "1000", DULL_MIGRATE_HANDOVER_MS: "60000", DULL_MIGRATE_MOVING_MS: "30000" };

export let fake!: FakeModel;
export let PORT = 0;
export let BASE = "";
export let server!: ChildProcess;
export let cookie = "";
let subscriber = false;
const children = new Set<ChildProcess>();

const UNSAFE_ENV = /^(ANTHROPIC_|CLAUDE_CODE_OAUTH_TOKEN$|CLAUDE_CODE_USE_|AWS_BEARER_TOKEN_BEDROCK$|CLAUDE_CONFIG_DIR$|CLAUDECODE$|CLAUDE_CODE_ENTRYPOINT$|CLAUDE_CODE_SSE_PORT$|ROUTINES_|DULL_(?!WEB_DIST$))/;
export function fakeModelEnv(configDir: string): Record<string, string> {
  // CLAUDE_CODE_AUTO_MODE_SERVER=0: auto mode's safety check runs in the CLI, on the fake; else auto mode refuses every tool.
  return {
    ANTHROPIC_BASE_URL: fake.url, ...(subscriber ? { CLAUDE_CODE_OAUTH_TOKEN: FAKE_OAUTH } : { ANTHROPIC_API_KEY: FAKE_KEY }),
    CLAUDE_CONFIG_DIR: configDir, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    ANTHROPIC_DEFAULT_HAIKU_MODEL: FAKE_MODEL, ANTHROPIC_DEFAULT_SONNET_MODEL: FAKE_MODEL, ANTHROPIC_DEFAULT_OPUS_MODEL: FAKE_MODEL, ANTHROPIC_SMALL_FAST_MODEL: FAKE_MODEL,
    CLAUDE_CODE_AUTO_MODE_SERVER: "0", CLAUDE_CODE_AUTO_MODE_MODEL: FAKE_MODEL,
  };
}
export function baseEnv(configDir: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !UNSAFE_ENV.test(k)) env[k] = v;
  return { ...env, ...fakeModelEnv(configDir) };
}
/** A group's own server env on top (startGroup env), e.g. the integrations group turns integrations on. */
let groupEnv: Record<string, string> = {};
/** Subscriber groups: Dull and the runner read the plan meters from the fake (fake.usage sets them; the CLI would ask claude.ai). */
export const usageEnv =(): Record<string, string> => (subscriber ? { DULL_E2E_USAGE_URL: `${fake.url}/e2e/usage` } : {});
export const serverEnv = () => ({ ...baseEnv(CLAUDE_HOME), PORT: String(PORT), DULL_HOST: "127.0.0.1", DULL_DATA: DATA, DULL_SECRETS_DIR: SECRETS, DULL_AUTO_PULL: "off", DULL_INTEGRATIONS: "off", DULL_EXTENSIONS: "off", DULL_WORKTREE_SETTLE_MS: "500", DULL_MILESTONE_PROBE_S: "60", ...usageEnv(), ...HEARTBEAT_ENV, ...MIGRATE_ENV, ...groupEnv });
const configDirs: string[] = [];
export function addConfigDir(dir: string) { configDirs.push(dir); }

export function stop(why: string): never {
  console.log(`E2E-VIOLATION ${why}`);
  killAll();
  process.exit(3);
}
const offsets = new Map<string, number>();
export function checkTranscripts() {
  for (const dir of configDirs) {
    const root = path.join(dir, "projects");
    if (!fs.existsSync(root)) continue;
    for (const f of fs.readdirSync(root, { recursive: true }) as string[]) {
      if (!f.endsWith(".jsonl")) continue;
      const file = path.join(root, f);
      const from = offsets.get(file) ?? 0;
      const size = fs.statSync(file).size;
      if (size <= from) continue;
      const fd = fs.openSync(file, "r");
      const buf = Buffer.alloc(size - from);
      fs.readSync(fd, buf, 0, buf.length, from);
      fs.closeSync(fd);
      const text = buf.toString("utf8");
      const cut = text.lastIndexOf("\n") + 1; // a line still being written waits for the next scan
      offsets.set(file, from + Buffer.byteLength(text.slice(0, cut)));
      for (const line of text.slice(0, cut).split("\n")) {
        if (!line.includes('"assistant"')) continue;
        let j: any;
        try { j = JSON.parse(line); } catch { continue; }
        const model = j?.message?.model;
        // "<synthetic>": the CLI's own notes (an interrupt, an API error)
        if (j?.type === "assistant" && model && model !== FAKE_MODEL && model !== "<synthetic>") stop(`a transcript holds a reply from model "${model}" (${file})`);
      }
    }
  }
}

export const freePort = () => new Promise<number>((resolve) => {
  const s = net.createServer().listen(0, "127.0.0.1", () => { const p = (s.address() as net.AddressInfo).port; s.close(() => resolve(p)); });
});
const WATCHDOG = path.join(import.meta.dirname, "watchdog.ts");
/**
 * Every process the e2e starts, so killAll takes it along with its whole tree. A Bun one gets the watchdog: it stops by
 * itself once this process is gone. POSIX: its own process group (killPidTree). Windows: not detached, so it stays in
 * this process's job object and dies with it even when this one is killed hard.
 */
export function spawnTracked(cmd: string, args: string[], opts: { cwd?: string; env: NodeJS.ProcessEnv; stdin?: "pipe" | "ignore" }): ChildProcess {
  const preload = cmd === process.execPath ? ["--preload", WATCHDOG] : [];
  const p = spawn(cmd, [...preload, ...args], {
    cwd: opts.cwd, env: { ...opts.env, DULL_E2E_PARENT: String(process.pid) }, stdio: [opts.stdin ?? "ignore", "pipe", "pipe"],
    detached: process.platform !== "win32",
  });
  children.add(p);
  p.once("exit", () => children.delete(p));
  return p;
}
/** A process and everything it started: Windows `taskkill /T /F` (sync, for exit handlers), POSIX its process group. */
export function killPidTree(pid: number | undefined, signal: NodeJS.Signals = "SIGKILL") {
  if (!pid) return;
  if (process.platform === "win32") spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
  else try { process.kill(-pid, signal); } catch { try { process.kill(pid, signal); } catch { /* gone */ } }
}
export async function killTree(p: ChildProcess | null, signal: NodeJS.Signals = "SIGKILL") {
  if (!p || p.exitCode !== null || p.signalCode !== null) return;
  const exited = new Promise((r) => p.once("exit", r));
  killPidTree(p.pid, signal);
  await exited;
}
/** Every tracked process still running, each with its tree (sync: exit handlers use it). */
export function killAll(signal: NodeJS.Signals = "SIGKILL") {
  for (const p of children) if (p.exitCode === null && p.signalCode === null) killPidTree(p.pid, signal);
  children.clear();
}

export async function startGroup(opts: { subscriber?: boolean; env?: Record<string, string> } = {}) {
  subscriber = !!opts.subscriber;
  groupEnv = opts.env ?? {};
  DATA = tmp("data");
  PROJ = tmp("proj");
  SECRETS = tmp("secrets");
  CLAUDE_HOME = tmp("claude");
  MAIN_DEVICE = seedDevice(CLAUDE_HOME);
  addConfigDir(CLAUDE_HOME);
  fs.writeFileSync(path.join(PROJ, "CLAUDE.md"), "# Fixture project\nThe project codename is ZEBRA-42.\n");
  // Every way out (the end, a failure, an uncaught error, a stop signal, the watchdog) passes the exit handler.
  for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, () => process.exit(1));
  process.on("exit", () => killAll());
  fake = await startFakeModel((why) => stop(`fake model: ${why}`), { subscriber });
  PORT = await freePort();
  BASE = `http://127.0.0.1:${PORT}`;
  setInterval(checkTranscripts, 500).unref();
  await boot();
}

/**
 * The group's server moves to a fresh port (boot and serverEnv use it from now on). Windows: a shell an agent left running
 * outlives the server and holds the server's end of fetch's pooled keep-alive connection, so the next request to a new
 * server on the same port would go down that dead connection and hang until the shell exits.
 */
export async function newPort() {
  PORT = await freePort();
  BASE = `http://127.0.0.1:${PORT}`;
  // The session cookie is named per port (auth.ts cookieName): the same session, under the new port's name.
  if (cookie) cookie = `${cookieName(PORT)}=${cookie.slice(cookie.indexOf("=") + 1)}`;
}

export function boot() {
  const s = (server = spawnTracked(process.execPath, ["src/index.ts"], { cwd: SERVER_DIR, env: serverEnv() }));
  s.stderr!.on("data", (d) => process.stderr.write(`[server] ${d}`));
  return new Promise<void>((res, rej) => {
    s.stdout!.on("data", (d) => { if (String(d).includes("Dull server on")) res(); });
    s.once("exit", (code, signal) => rej(new Error(`the server exited (${signal ?? `code ${code}`}) before it served`)));
  });
}

export async function api<T = any>(method: string, url: string, body?: unknown, expect = 200): Promise<T> {
  const r = await fetch(BASE + url, { method, headers: { "Content-Type": "application/json", Cookie: cookie }, body: body ? JSON.stringify(body) : undefined });
  if (r.status !== expect) throw new Error(`${method} ${url} -> ${r.status} ${await r.text()}`);
  const sc = r.headers.get("set-cookie"); if (sc) cookie = sc.split(";")[0];
  const text = await r.text(); // 204, and an empty 202 (POST /api/routines/review), have no body
  return (text ? JSON.parse(text) : undefined) as T;
}
export const state = () => api<AppState>("GET", "/api/state");
export const task = (id: string) => state().then((s) => s.tasks.find((t) => t.id === id)!);
export const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
export async function until<T>(fn: () => Promise<T | undefined | null | false>, what: string, ms = 60_000): Promise<T> {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { const v = await fn(); if (v) return v; await pause(100); }
  throw new Error(`timeout waiting for ${what}`);
}
export async function waitFor(id: string, pred: (t: Task) => boolean, what: string, ms = 60_000): Promise<Task> {
  try { return await until(async () => { const t = await task(id); return pred(t) && t; }, what, ms); }
  catch { const t = await task(id); throw new Error(`timeout waiting for ${what}; status=${t.status} pending=${t.pending.map((p) => p.kind)} error=${t.error} last="${t.lastText}"`); }
}
export const events = (id: string) => api<TaskEventEnvelope[]>("GET", `/api/tasks/${id}/events`);
export const kinds = (ev: TaskEventEnvelope[]) => [...new Set(ev.map((e) => e.event.kind))].join(",");
export const ended = (t: Task) => t.status === "done" || t.status === "review" || t.status === "paused" || t.status === "failed";
export const finished = (t: Task) => t.status === "done" || t.status === "review" || t.status === "paused";
export const thread = (agentId: string) => api<ThreadEntry[]>("GET", `/api/messages/${encodeURIComponent(agentId)}`);
export const texts = (th: ThreadEntry[]) => th.flatMap((e) => (e.event.kind === "text" ? [e.event.text] : []));
export const woke = (th: ThreadEntry[]) => th.some((e) => e.event.kind === "system" && e.event.text === "Woke up · read brief + current state");
export const sys = (ev: TaskEventEnvelope[], prefix: string) => ev.filter((e) => e.event.kind === "system" && e.event.text.startsWith(prefix));
export const statusRows = (ev: TaskEventEnvelope[]) => ev.flatMap((e) => (e.event.kind === "status" ? [`${e.event.status}${e.event.detail ? `: ${e.event.detail}` : ""}`] : []));
export const read = (f: string, dir = PROJ) => (fs.existsSync(path.join(dir, f)) ? fs.readFileSync(path.join(dir, f), "utf8").trim() : null);

export async function settle(id: string, what: string): Promise<Task> {
  let d = await waitFor(id, (x) => ended(x) || x.pending.length > 0, what);
  while (!ended(d) && d.pending.length) {
    const p = d.pending[0];
    await api("POST", `/api/tasks/${id}/respond`, { requestId: p.id, decision: p.kind === "question" ? "deny" : "allow" }).catch(() => {});
    d = await waitFor(id, (x) => ended(x) || (x.pending.length > 0 && x.pending[0].id !== p.id), what);
  }
  return d;
}
export async function approveUntil(id: string, pred: (t: Task, ev: TaskEventEnvelope[]) => boolean, what: string, ms = 60_000): Promise<Task> {
  return until(async () => {
    const x = await task(id);
    for (const p of x.pending) await api("POST", `/api/tasks/${id}/respond`, { requestId: p.id, decision: p.kind === "question" ? "deny" : "allow" }).catch(() => {});
    return pred(x, await events(id)) && x;
  }, what, ms);
}
export const running = (cmd: string) => (x: Task, ev: TaskEventEnvelope[]) =>
  x.status === "running" && !x.pending.length && ev.some((e) => e.event.kind === "tool" && e.event.name === "Bash" && e.event.summary.includes(cmd));

export async function scriptTask(title: string, steps: unknown[], projectId: string, description = "Follow the routine."): Promise<Task> {
  const r = await api<Routine>("POST", "/api/routines", { name: title, steps });
  const t = await api<Task>("POST", "/api/tasks", { title, description, projectId });
  return api<Task>("PATCH", `/api/tasks/${t.id}`, { permissionMode: "auto", routine: { routineId: r.id, name: r.name, whenToUse: "", steps: r.steps, guidelines: "", baseVersion: r.version, modified: false } });
}
export const scriptRuns = (ev: TaskEventEnvelope[]) => ev.flatMap((e) => (e.event.kind === "script" ? [e.event.run] : []));
export const runsText = (ev: TaskEventEnvelope[]) => scriptRuns(ev).map((r) => `${r.stepId}:${r.outcome}/${r.by}`).join(" ");
export const statesText = (t: Task) => t.steps.map((s) => `${s.stepId}:${s.status}${s.via ? `/${s.via}` : ""}`).join(" ");

export const mark = () => fake.requests.length;
export const since = (n: number): FakeRequest[] => fake.requests.slice(n);
export const askedWith = (reqs: FakeRequest[], needle: string) => reqs.filter((r) => JSON.stringify(r.messages.at(-1)?.content ?? "").includes(needle));

export const bash = (command: string) => `Run this exact command with the Bash tool: ${command}`;
export const callTool = (name: string, input: unknown) => `Call ${name} with ${JSON.stringify(input)}`;
export const reply = (text: string) => `Reply with exactly: ${text}`;
export const waitForFile = (file: string, maxS = 60) =>
  `node -e "const f=require('fs');const t0=Date.now();const i=setInterval(()=>{if(f.existsSync('${file}')||Date.now()-t0>${maxS * 1000}){clearInterval(i);console.log('WAITED')}},100)"`;

export let projectId = "";
export const setProjectId = (id: string) => { projectId = id; };
export async function signIn() {
  await api("POST", "/api/auth/setup", { password: PASSWORD }, 204);
  await api("POST", "/api/login", { password: PASSWORD }, 204);
}
export const MODELS = Object.fromEntries(["coordinator", "coding", "research", "mechanical", "suggest", "assist", "summary"].map((r) => [r, { model: "haiku" }]));
export async function setup() {
  await signIn();
  await api("PATCH", "/api/settings", { models: MODELS, idleCloseMinutes: 1, defaultPermissionMode: "default" });
  const p = await api("POST", "/api/projects", { path: PROJ, name: "Fixture", kind: "web", exclusive: true });
  projectId = p.id;
}
