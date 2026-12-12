// Remote machines (docs/MACHINES.md): this PC + paired runners.
// - Registry: db.machines -> data/machines.json (no secrets); this computer (id "local", named LOCAL_NAME: "This PC" /
//   "This Mac") is synthesized, always online, first.
// - Pairing: one open code at a time, 10 Crockford base32 characters, 10 minutes, single use; only its sha256, in memory.
// - Tokens: sha256(token) per machine in <secrets dir>/runner-tokens.json (server process only; never in data/, AppState,
//   logs or responses). Revoke deletes the hash and closes the socket.
// - Hub: one WebSocket per machine (a new one replaces the old), heartbeat, frames routed to the task's RemoteQuery
//   (remoteQuery.ts) through attachTask. agent.ts listens for machines coming online (no import cycle).
// - Stats (runner 0.3.0+, docs/MACHINES.md §10): `watch_stats` on only while the machine has a running task and an app is
//   open (checked every tick, sent on change); its `stats` frames go to system.ts.
// - Battery (runner 0.4.0+, §10b): `watch_battery` on while the machine is online and an app is open (idle too); its
//   `battery` frames live on the connection only (never in db.machines / data): every Machine that leaves this module goes
//   through machineOut, which adds it.
// - Notes (runner 0.7.0+, d-0070 §11.6): requestNotes (`notes_get` → `notes`) and sendNotes (`notes_put`) for notesCarry.ts;
//   never sent to an older runner (runnerAtLeast NOTES_MIN_RUNNER: it would ignore them).
// - Self-update (runner 0.8.0+, d-0084 §6): requestUpdate (`update` → `update_status`) for the update_runner tool
//   (runnerUpdate.ts); an older runner gets the manual command instead.
// - Plan limit (runner 0.11.0+, d-0132): setMachineLimit (Machine.limit, its own login at its plan limit) and requestUsage
//   (`usage_get` → `usage`: its plan meters) for limitCheck.ts.
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { Router, type Request } from "express";
import { WebSocketServer, type RawData, type WebSocket } from "ws";
import type { Machine, MachineBattery, MachineLimit, PairingCode, RunnerUpdate } from "../../shared/types.ts";
import {
  CLOSE_REPLACED, CLOSE_REVOKED, createJoiner, heartbeatTimings, LOCAL_MACHINE, NOTES_MIN_RUNNER, RUNNER_PROTOCOL, RUNNER_WS_PATH,
  UPDATE_MIN_RUNNER, USAGE_MIN_RUNNER, type NotesFiles, type PairResponse, type RunnerCap, type RunnerFrame, type RunnerGuard, type RunnerUpdateState,
  type ServerFrame,
} from "../../shared/runner.ts";
import { notesEntries, selectNotes } from "../../runner/src/pure.ts";
import { folderOn, machineWorking, taskMachine } from "../../shared/folders.ts";
import type { MachineGate } from "./queue.ts";
import { db, onGuardOrCapsChanged, persist } from "./store.ts";
import { broadcast, clientCount } from "./bus.ts";
import { clientIp, createLimiter } from "./auth.ts";
import { forgetMachineSamples, recordMachineSample } from "./system.ts";
import { badRequest, clip, ensureSecretsDir, HttpError, LOCAL_NAME, newId, notFound, now, oneLine, secretsFile } from "./util.ts";

const readVersion = (file: string) => {
  try { return String(JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, file), "utf8")).version ?? "0.0.0"); } catch { return "0.0.0"; }
};
const SERVER_VERSION = readVersion("../package.json");
/** The runner version this server ships (runner/package.json). */
export const LATEST_RUNNER_VERSION = readVersion("../../runner/package.json");

// ---------- pure helpers ----------
/** Crockford base32 (no I, L, O, U). */
export const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
export const CODE_TTL_MS = 10 * 60_000;
export const sha256 = (s: string) => crypto.createHash("sha256").update(s).digest("hex");
const sameHex = (a: string, b: string) => {
  const x = Buffer.from(a, "hex"), y = Buffer.from(b, "hex");
  return x.length > 0 && x.length === y.length && crypto.timingSafeEqual(x, y);
};

/** "XXXXX-XXXXX": 10 characters, 5 bits each (~50 bits); 256 is a multiple of 32, so `byte & 31` is unbiased. */
export function newCode(bytes: Uint8Array = crypto.randomBytes(10)): string {
  let s = "";
  for (let i = 0; i < 10; i++) s += CROCKFORD[bytes[i]! & 31];
  return `${s.slice(0, 5)}-${s.slice(5)}`;
}
/** What the owner typed -> the code's canonical form: uppercase, no dashes or spaces, O → 0, I / L → 1. */
export const normalizeCode = (typed: string) => typed.toUpperCase().replace(/[\s-]/g, "").replace(/O/g, "0").replace(/[IL]/g, "1");

export interface OpenCode { hash: string; expiresAt: number; machineId: string | null }
export function issueCode(at: number, machineId: string | null, bytes?: Uint8Array): { code: string; open: OpenCode } {
  const code = newCode(bytes);
  return { code, open: { hash: sha256(normalizeCode(code)), expiresAt: at + CODE_TTL_MS, machineId } };
}
/** The typed code matches the open one (hash compared timing-safe) and it hasn't expired. */
export function codeMatches(open: OpenCode | null, typed: unknown, at: number): boolean {
  if (!open || typeof typed !== "string" || typed.length > 40 || at >= open.expiresAt) return false;
  return sameHex(sha256(normalizeCode(typed)), open.hash);
}
/** The machine a runner token belongs to (its sha256 compared timing-safe with every stored hash), or null. */
export function tokenMachine(token: string, hashes: Record<string, string>): string | null {
  const h = sha256(token);
  let found: string | null = null;
  for (const [id, stored] of Object.entries(hashes)) if (typeof stored === "string" && sameHex(h, stored)) found = id;
  return found;
}
/**
 * A runner's `battery` frame (untrusted) → MachineBattery, `at` stamped on receipt. Null = no battery (b: null) or not a
 * battery: percent must be a finite number (rounded, clamped 0..100) and state one of the four; minutesLeft a whole number
 * of minutes 0..10080 (a week), else null. Only these keys.
 */
export function toBattery(raw: unknown, at: string): MachineBattery | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const states: readonly unknown[] = ["discharging", "charging", "charged", "ac"] satisfies MachineBattery["state"][];
  if (typeof r.percent !== "number" || !Number.isFinite(r.percent) || !states.includes(r.state)) return null;
  const min = r.minutesLeft;
  const minutesLeft = typeof min === "number" && Number.isInteger(min) && min >= 0 && min <= 10_080 ? min : null;
  return { percent: Math.min(100, Math.max(0, Math.round(r.percent))), state: r.state as MachineBattery["state"], minutesLeft, at };
}
const sameBattery = (a: MachineBattery | null, b: MachineBattery | null) =>
  a === b || (!!a && !!b && a.percent === b.percent && a.state === b.state && a.minutesLeft === b.minutesLeft);

/** Protocol differs → needed (no dispatch); version differs → available (still works). */
export const updateFor = (protocol: number, version: string, latest = LATEST_RUNNER_VERSION): RunnerUpdate =>
  protocol !== RUNNER_PROTOCOL ? "needed" : version !== latest ? "available" : "ok";
/** a ≥ b for "x.y.z" versions (numeric parts, a pre-release suffix ignored); a missing or unreadable one is never at least. */
export function versionAtLeast(a: string | null | undefined, b: string): boolean {
  const parse = (v: string | null | undefined) => (v ? /^\s*(\d+)\.(\d+)\.(\d+)/.exec(v)?.slice(1).map(Number) ?? null : null);
  const x = parse(a), y = parse(b);
  if (!x || !y) return false;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i]! > y[i]!;
  return true;
}
export const bearer = (header: string | undefined) => /^Bearer\s+(\S+)\s*$/i.exec(header ?? "")?.[1] ?? null;

/**
 * A project's folder on a paired machine (Project.machinePaths): an absolute path there (POSIX "/Users/…", or "X:/…" for
 * a runner on Windows), normalized (forward slashes, no trailing slash), inside one of the roots its runner reported
 * (Windows paths compared case-insensitively, like the runner). 400 otherwise; no roots reported yet = 400 too. The
 * runner checks it again (realpath) when a session opens.
 */
export function machineFolder(raw: unknown, m: Pick<Machine, "name" | "roots">): string {
  const s = (typeof raw === "string" ? raw.trim() : "").replace(/\\/g, "/");
  const windows = /^[A-Za-z]:\/./.test(s);
  const example = `${(m.roots[0] ?? "/Users/me/Projects").replace(/\\/g, "/").replace(/\/+$/, "")}/MyApp`;
  if (!windows && !/^\/[^/]/.test(s)) throw badRequest(`Use the folder's absolute path on ${m.name}, e.g. ${example}.`);
  const p = path.posix.normalize(s).replace(/\/+$/, "");
  if (!m.roots.length) throw badRequest(`${m.name} hasn't reported its folders yet: start its runner, then add the folder.`);
  const norm = (x: string) => (windows ? x.toLowerCase() : x);
  const inside = m.roots.some((r) => {
    const root = norm(r.replace(/\\/g, "/").replace(/\/+$/, ""));
    return root !== "" && (norm(p) === root || norm(p).startsWith(`${root}/`));
  });
  if (!inside) throw badRequest(`${p} is outside ${m.name}'s folders (${m.roots.join(", ")}).`);
  return p;
}

// ---------- pairing code (memory only: a restart voids it) ----------
let openCode: OpenCode | null = null;

/** A new code (replaces an open one). machineId = re-pair that machine (projects keep their folders there). */
export function createPairing(machineId: string | null, at = Date.now()): PairingCode {
  const { code, open } = issueCode(at, machineId);
  openCode = open;
  return { code, expiresAt: new Date(open.expiresAt).toISOString(), machineId };
}
/** Single use: a match consumes the code. Returns the claim, or null (wrong, expired, used). */
export function consumeCode(typed: unknown, at = Date.now()): { machineId: string | null } | null {
  if (!codeMatches(openCode, typed, at)) return null;
  const claim = { machineId: openCode!.machineId };
  openCode = null;
  return claim;
}

// ---------- token hashes (<secrets dir>/runner-tokens.json, server process only) ----------
const tokensFile = () => secretsFile("runner-tokens.json");
function readTokens(): Record<string, string> {
  try {
    const v = JSON.parse(fs.readFileSync(tokensFile(), "utf8"));
    return v && typeof v === "object" && !Array.isArray(v) ? v : {};
  } catch { return {}; }
}
function writeTokens(t: Record<string, string>) {
  const file = tokensFile();
  ensureSecretsDir(file);
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(t), { mode: 0o600 });
  fs.renameSync(`${file}.tmp`, file);
}

// ---------- registry ----------
function localMachine(): Machine {
  return {
    id: LOCAL_MACHINE, name: LOCAL_NAME, os: `${os.version()} (${os.arch()})`, hostname: os.hostname(), status: "online",
    lastSeenAt: now(), pairedAt: null, runnerVersion: SERVER_VERSION, latestRunnerVersion: LATEST_RUNNER_VERSION, update: "ok", roots: [],
    tools: db.capabilities.filter((c) => c.kind === "cli").map((c) => ({
      capabilityId: c.id, found: !!c.detected?.found, path: c.detected?.path ?? null, version: c.detected?.version ?? null,
    })),
  };
}
/** AppState.machines: this PC first, then paired machines by name (each with its live battery). */
export const listMachines = (): Machine[] => [localMachine(), ...[...db.machines].sort((a, b) => a.name.localeCompare(b.name)).map(machineOut)];

export const findMachine = (id: string) => db.machines.find((m) => m.id === id);
function getMachine(id: string): Machine {
  if (id === LOCAL_MACHINE) throw badRequest(`${LOCAL_NAME} isn't a paired machine.`);
  const m = findMachine(id);
  if (!m) throw notFound("Machine");
  return m;
}
/** Persisted and broadcast; returns what leaves the server (machineOut). */
function saveMachine(m: Machine): Machine {
  if (!db.machines.includes(m)) db.machines.push(m);
  persist("machines");
  const out = machineOut(m);
  broadcast("machine", out);
  return out;
}
/** A paired machine's name, else its id (this computer: LOCAL_NAME). */
export const machineName = (id: string) => (id === LOCAL_MACHINE ? LOCAL_NAME : findMachine(id)?.name ?? id);

/** Boot: nobody is connected yet; a machine without a token hash is revoked. */
export function initMachines() {
  const tokens = readTokens();
  for (const m of db.machines) {
    m.status = tokens[m.id] ? "offline" : "revoked";
    m.latestRunnerVersion = LATEST_RUNNER_VERSION;
    if (m.update !== "needed") m.update = m.runnerVersion && m.runnerVersion !== LATEST_RUNNER_VERSION ? "available" : "ok";
  }
  persist("machines");
  heartbeat ??= setInterval(tick, Math.min(5_000, Math.max(250, Math.floor(PING_MS / 3)))).unref();
  onGuardOrCapsChanged(() => setImmediate(pushConfig)); // once the change is complete
}

// ---------- connections ----------
/** A task's frames on its machine's connection (remoteQuery.ts). */
export interface TaskLink {
  onFrame(f: RunnerFrame): void;
  /** The connection went away (or was replaced / revoked): the task's query is gone on that machine. */
  lost(reason: string): void;
}
export type ScriptDone = Extract<RunnerFrame, { t: "script_done" }>;
/** A script run on a machine (scripts.ts): its `script_done`, or the connection went away (the runner killed it). */
export interface ScriptLink {
  done(f: ScriptDone): void;
  lost(reason: string): void;
}
interface Conn {
  id: string;
  ws: WebSocket;
  /** hello received: the machine takes work. */
  ready: boolean;
  lastFrameAt: number;
  pingAt: number;
  /** lastSeenAt was persisted then (at most once a minute). */
  seenSavedAt: number;
  tasks: Map<string, TaskLink>;
  /** Script runs on the machine, by runId. */
  scripts: Map<string, ScriptLink>;
  /** Queries on the machine the server no longer tracks, already told to close. */
  orphans: Set<string>;
  /** The guard + capabilities last sent (welcome / config), as JSON: a change is pushed once. */
  config: string;
  /** `watch_stats on` was sent last (a new connection starts off). */
  watching: boolean;
  /** `watch_battery on` was sent last (a new connection starts off). */
  watchingBattery: boolean;
  /** Its last `battery` frame (null = none yet, or no battery). Memory only: it goes with the connection. */
  battery: MachineBattery | null;
  /** Joins its `part` frames (a frame split by the runner). */
  joiner: ReturnType<typeof createJoiner>;
  /** requestNotes waiting for their `notes` answer, by frame id (rejected when the connection goes). */
  notes: Map<string, Pending<NotesFiles>>;
  /** requestUpdate waiting for their `update_status` answer, by frame id (rejected when the connection goes). */
  updates: Map<string, Pending<UpdateStatus>>;
  /** requestUsage waiting for their `usage` answer, by frame id (rejected when the connection goes). */
  usages: Map<string, Pending<UsageAnswer>>;
}
const conns = new Map<string, Conn>();
const isOnline = (id: string) => !!conns.get(id)?.ready;
/** This PC, or a paired machine whose runner is connected (said hello). */
export const machineOnline = (id: string) => id === LOCAL_MACHINE || isOnline(id);
/** When this server process started: right after a restart no runner is connected yet. */
const BOOTED_AT = Date.now();
/** "Lately" for machineSeenLately: a short blip or a server restart, not a machine that is away. */
export const SEEN_LATELY_MS = 120_000;
/**
 * A paired machine that isn't connected but is likely back in moments: not revoked, and seen within SEEN_LATELY_MS
 * (Machine.lastSeenAt, set when its connection closes), or this server booted that recently. notesCarry.ts waits for it.
 */
export function machineSeenLately(id: string, at = Date.now()): boolean {
  const m = findMachine(id);
  if (!m || m.status === "revoked") return false;
  const seen = m.lastSeenAt ? Date.parse(m.lastSeenAt) : NaN;
  return at - BOOTED_AT < SEEN_LATELY_MS || at - seen < SEEN_LATELY_MS;
}
/** A paired machine's runner (its last hello) is `version` or newer; this PC has no runner: true. */
export const runnerAtLeast = (machineId: string, version: string) =>
  machineId === LOCAL_MACHINE || versionAtLeast(findMachine(machineId)?.runnerVersion, version);
/** A stored machine as it leaves the server: plus its live battery while online (else null); the stored object never gets one. */
function machineOut(m: Machine): Machine {
  const c = conns.get(m.id);
  return { ...m, battery: m.status === "online" && c?.ready ? c.battery : null };
}
/** Ping interval and dead timeout (15 s / 45 s; DULL_RUNNER_PING_MS / DULL_RUNNER_DEAD_MS override them, e.g. in the e2e). */
const { pingMs: PING_MS, deadMs: DEAD_MS } = heartbeatTimings(process.env);
/**
 * Largest runner frame (ws closes the socket with 1009 above it; its default is 100 MiB), and largest joined `part` frame
 * (in chars). Not 8 MiB: a `msg` frame carries a whole SDKMessage, and a tool result holding a base64 image or PDF can be
 * several MB, sent twice (message content + tool_use_result). On bun maxPayload is ignored: Bun's built-in ws caps incoming
 * messages at 16 MiB and closes the socket above. Runner frames above RUNNER_PART_CHARS arrive split (`part`), which is
 * what keeps them under that cap.
 */
const MAX_FRAME_BYTES = 64 * 1024 * 1024;
const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME_BYTES });
// Bun drops bytes written straight to an upgrade socket; ws's own refusal reaches the client on bun and Node alike.
const refuse = new WebSocketServer({ noServer: true, verifyClient: (_info, cb) => cb(false, 401, "Unauthorized") });
let heartbeat: NodeJS.Timeout | null = null;

const onlineFns: ((machineId: string) => void)[] = [];
const offlineFns: ((machineId: string) => void)[] = [];
/** agent.ts: a machine said hello (its queued tasks may run now). */
export const onMachineOnline = (fn: (machineId: string) => void) => { onlineFns.push(fn); };
/** A machine's connection ended (after its tasks' links got `lost`). */
export const onMachineOffline = (fn: (machineId: string) => void) => { offlineFns.push(fn); };
const removedFns: ((machineId: string, name: string) => void)[] = [];
/** agent.ts: a machine is being removed (migrations to it are dropped). */
export const onMachineRemoved = (fn: (machineId: string, name: string) => void) => { removedFns.push(fn); };

/** The queue's view (queue.ts GateFn): null = may take work now. */
export function machineGate(id: string): MachineGate | null {
  if (id === LOCAL_MACHINE) return null;
  const m = findMachine(id);
  if (!m) return { name: id, why: "offline" };
  if (m.status === "revoked") return { name: m.name, why: "revoked" };
  if (!isOnline(id)) return { name: m.name, why: "offline" };
  if (m.update === "needed") return { name: m.name, why: "update needed" };
  return null;
}

function send(c: Conn, f: ServerFrame): boolean {
  if (c.ws.readyState !== c.ws.OPEN) return false;
  c.ws.send(JSON.stringify(f));
  return true;
}

/**
 * Route the frames of one task session (frame `task` = the RemoteQuery's id, "<taskId>~<suffix>") to `link` on its machine's
 * live connection. Null when the machine isn't online (or its runner needs an update). send() is false once that
 * connection is gone.
 */
export function attachTask(machineId: string, taskId: string, link: TaskLink): { name: string; send(f: ServerFrame): boolean; detach(): void } | null {
  const c = conns.get(machineId);
  if (!c?.ready || machineGate(machineId)) return null;
  c.tasks.get(taskId)?.lost("Replaced by a new session.");
  c.tasks.set(taskId, link);
  c.orphans.delete(taskId);
  return {
    name: machineName(machineId),
    send: (f) => conns.get(machineId) === c && send(c, f),
    detach: () => { if (c.tasks.get(taskId) === link) c.tasks.delete(taskId); },
  };
}

/**
 * A script run on that machine's live connection: `script_done` frames with its runId go to `link`. Null when the machine
 * isn't online (or needs an update).
 */
export function attachScript(machineId: string, runId: string, link: ScriptLink): { name: string; send(f: ServerFrame): boolean; detach(): void } | null {
  const c = conns.get(machineId);
  if (!c?.ready || machineGate(machineId)) return null;
  c.scripts.set(runId, link);
  return {
    name: machineName(machineId),
    send: (f) => conns.get(machineId) === c && send(c, f),
    detach: () => { if (c.scripts.get(runId) === link) c.scripts.delete(runId); },
  };
}

/**
 * The task's notes folder on a paired machine (`notes_get` → `notes`, runner NOTES_MIN_RUNNER+), checked like every notes
 * frame (selectNotes). Rejects with a sentence: the machine is offline, its runner is older, it answered an error, the
 * connection went, or no answer within timeoutMs.
 */
export function requestNotes(machineId: string, taskId: string, timeoutMs: number): Promise<NotesFiles> {
  const name = machineName(machineId);
  const c = conns.get(machineId);
  if (!c?.ready) return Promise.reject(new Error(`${name} is offline`));
  if (!runnerAtLeast(machineId, NOTES_MIN_RUNNER)) {
    return Promise.reject(new Error(`${name}'s runner ${findMachine(machineId)?.runnerVersion ?? "(unknown)"} can't send notes: update it (dull-runner update)`));
  }
  return ask(c, c.notes, { t: "notes_get", id: newId("nts"), task: taskId }, timeoutMs, "didn't send the notes");
}

/** An ask of a runner waiting for its answer (the frame with the same id). */
interface Pending<T> { resolve(v: T): void; reject(e: Error): void }
/**
 * Send a frame the runner answers with the same id: its answer settles the promise through `pending` (onText); no answer
 * within timeoutMs ("<name> <late> within N s") or a frame that can't be sent (offline) rejects it.
 */
function ask<T>(c: Conn, pending: Map<string, Pending<T>>, frame: ServerFrame & { id: string }, timeoutMs: number, late: string): Promise<T> {
  const name = machineName(c.id);
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(frame.id);
      reject(new Error(`${name} ${late} within ${Math.round(timeoutMs / 1000)} s`));
    }, timeoutMs);
    pending.set(frame.id, { resolve: (v) => { clearTimeout(timer); resolve(v); }, reject: (e) => { clearTimeout(timer); reject(e); } });
    if (send(c, frame)) return;
    pending.delete(frame.id);
    clearTimeout(timer);
    reject(new Error(`${name} is offline`));
  });
}

/** The usage call's answer from a paired machine's runner (`usage`): its rate_limits_available and rate_limits (unchecked). */
export interface UsageAnswer { available: boolean; limits: unknown }

/** A `usage` frame (untrusted) → the answer, or its error (one line, clipped). limits: an object, null or absent. */
export function toUsageAnswer(f: Record<string, unknown>): UsageAnswer | { error: string } {
  if (f.error !== undefined && f.error !== null) return { error: clip(oneLine(String(f.error)), 300) || "an empty error" };
  const limits = f.limits ?? null;
  if (typeof f.available !== "boolean" || (limits !== null && (typeof limits !== "object" || Array.isArray(limits)))) {
    return { error: "an unreadable answer" };
  }
  return { available: f.available, limits };
}

/**
 * A paired machine's own Claude plan meters (`usage_get` → `usage`, runner USAGE_MIN_RUNNER+): the limit check
 * (limitCheck.ts) asks while that login is at its limit and a task waits for it. Rejects with a sentence: the machine is
 * offline, its runner is older, it answered an error, the connection went, or no answer within timeoutMs.
 */
export function requestUsage(machineId: string, timeoutMs: number): Promise<UsageAnswer> {
  const name = machineName(machineId);
  const c = conns.get(machineId);
  if (!c?.ready) return Promise.reject(new Error(`${name} is offline`));
  if (!runnerAtLeast(machineId, USAGE_MIN_RUNNER)) {
    return Promise.reject(new Error(`${name}'s runner ${findMachine(machineId)?.runnerVersion ?? "(unknown)"} can't read its plan meters (${USAGE_MIN_RUNNER}+)`));
  }
  return ask(c, c.usages, { t: "usage_get", id: newId("use") }, timeoutMs, "didn't send its plan meters");
}

/** Machine.limit (d-0132): set at a plan-limit hit of a session there, cleared once it has room again (persisted, `machine` SSE). */
export function setMachineLimit(machineId: string, limit: MachineLimit | null) {
  const m = findMachine(machineId);
  if (!m || (!m.limit && !limit)) return;
  m.limit = limit;
  saveMachine(m);
}

/** `notes_put` to a paired machine whose runner takes it (NOTES_MIN_RUNNER+); false (nothing sent) when offline or older. */
export function sendNotes(machineId: string, taskId: string, files: NotesFiles): boolean {
  const c = conns.get(machineId);
  if (!c?.ready || !runnerAtLeast(machineId, NOTES_MIN_RUNNER)) return false;
  return send(c, { t: "notes_put", task: taskId, files });
}

/** A runner's `update_status` answer, checked (toUpdateStatus). */
export type UpdateStatus = Omit<Extract<RunnerFrame, { t: "update_status" }>, "t" | "id">;
const UPDATE_STATES: readonly RunnerUpdateState[] = ["updating", "waiting", "current", "off", "failed"];
const UPDATE_ANSWER_MS = 20_000;

/** An `update_status` frame (untrusted) → UpdateStatus: an unknown state is "failed", texts one line and clipped. */
export function toUpdateStatus(f: Record<string, unknown>): UpdateStatus {
  const str = (v: unknown, n: number) => (typeof v === "string" ? clip(oneLine(v), n) : "");
  const known = UPDATE_STATES.includes(f.state as RunnerUpdateState);
  return {
    state: known ? (f.state as RunnerUpdateState) : "failed",
    from: str(f.from, 20),
    to: str(f.to, 20) || null,
    detail: known ? str(f.detail, 500) : `an unreadable answer (state ${clip(oneLine(String(f.state)), 20)})`,
  };
}

/**
 * Ask a paired machine's runner to update itself from this server's bundle (`update` → `update_status`, runner
 * UPDATE_MIN_RUNNER+). now false: once nothing runs there; now true: right away, closing its sessions. Rejects with a
 * sentence: unknown, revoked or offline machine, a runner too old to update itself (the manual command), the connection
 * went, or no answer within timeoutMs.
 */
export function requestUpdate(machineId: string, now: boolean, timeoutMs = UPDATE_ANSWER_MS): Promise<UpdateStatus> {
  if (machineId === LOCAL_MACHINE) return Promise.reject(new Error(`${LOCAL_NAME} has no runner: it is the server`));
  const m = findMachine(machineId);
  if (!m) return Promise.reject(new Error(`No paired machine ${machineId}`));
  if (m.status === "revoked") return Promise.reject(new Error(`${m.name} is revoked: pair it again first (Settings › Machines)`));
  const c = conns.get(machineId);
  if (!c?.ready) return Promise.reject(new Error(`${m.name} is offline: its runner checks for an update when it connects again`));
  if (!runnerAtLeast(machineId, UPDATE_MIN_RUNNER)) {
    return Promise.reject(new Error(`${m.name}'s runner ${m.runnerVersion ?? "(unknown)"} can't update itself: run \`dull-runner update\` ` +
      `in Terminal on ${m.name} (once; later updates are automatic)`));
  }
  return ask(c, c.updates, { t: "update", id: newId("upd"), now }, timeoutMs, "didn't answer the update");
}

/**
 * Every task on that connection loses its query (sessions stay on the machine's disk); its script runs end (killed there);
 * notes and updates asked of it fail.
 */
function dropTasks(c: Conn) {
  const links = [...c.tasks.values()];
  const scripts = [...c.scripts.values()];
  const asks = [...c.notes.values(), ...c.updates.values(), ...c.usages.values()];
  c.tasks.clear();
  c.scripts.clear();
  c.notes.clear();
  c.updates.clear();
  c.usages.clear();
  const reason = `Lost the connection to ${machineName(c.id)}`;
  for (const l of links) l.lost(reason);
  for (const s of scripts) s.lost(reason);
  for (const a of asks) a.reject(new Error(reason));
}

/** What a runner gets of the guard and the capabilities (welcome, config). */
function configPayload(): { guard: RunnerGuard; caps: RunnerCap[] } {
  const caps = db.capabilities.map((x) => ({ id: x.id, name: x.name, kind: x.kind, command: x.command, usesCreds: x.usesCreds, enabled: x.enabled }));
  return { guard: { ...db.guard }, caps };
}
/** The guard or the capabilities changed: tell every online runner that has something else (it re-detects its tools). */
function pushConfig() {
  const p = configPayload();
  const json = JSON.stringify(p);
  for (const c of conns.values()) {
    if (!c.ready || c.config === json) continue;
    c.config = json;
    send(c, { t: "config", ...p });
  }
}

function tick() {
  const at = Date.now();
  for (const c of conns.values()) {
    if (at - c.lastFrameAt > DEAD_MS) { c.ws.terminate(); continue; } // asleep or gone: "close" marks it offline
    if (at - c.pingAt >= PING_MS) { c.pingAt = at; send(c, { t: "ping" }); }
    watchStats(c);
    watchBattery(c);
  }
}

/**
 * Stats from a machine only while it works (a task running there) and an app is open, never otherwise: its runner samples
 * nothing while off (no overhead, nothing that keeps it awake). Sent only when the wish changes.
 */
function watchStats(c: Conn) {
  if (!c.ready) return;
  const m = findMachine(c.id);
  const want = !!m && m.status !== "revoked" && m.update !== "needed" && clientCount() > 0 && machineWorking(c.id, db.tasks);
  if (want !== c.watching && send(c, { t: "watch_stats", on: want })) c.watching = want;
}

/**
 * The battery of every online machine while an app is open, at work or idle (owner, 2026-11-18): one pmset read a minute
 * on the machine, a frame only on change; off when no app is open. Sent only when the wish changes.
 */
function watchBattery(c: Conn) {
  if (!c.ready) return;
  const m = findMachine(c.id);
  const want = !!m && m.status !== "revoked" && m.update !== "needed" && clientCount() > 0;
  if (want !== c.watchingBattery && send(c, { t: "watch_battery", on: want })) c.watchingBattery = want;
}

/** Upgrade on /api/runner/ws: Bearer token -> its machine, else 401 before the upgrade (revoked = no hash = 401). */
export function handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer) {
  const pathname = new URL(req.url ?? "/", "http://runner").pathname;
  if (pathname !== RUNNER_WS_PATH) { socket.destroy(); return; }
  const id = authorize(req.headers.authorization);
  if (!id) {
    refuse.handleUpgrade(req, socket, head, () => {});
    return;
  }
  wss.handleUpgrade(req, socket, head, (ws) => attach(id, ws));
}

function authorize(header: string | undefined): string | null {
  const token = bearer(header);
  const id = token ? tokenMachine(token, readTokens()) : null;
  return id && findMachine(id) ? id : null;
}

function attach(id: string, ws: WebSocket) {
  const prev = conns.get(id);
  const c: Conn = {
    id, ws, ready: false, lastFrameAt: Date.now(), pingAt: Date.now(), seenSavedAt: 0, tasks: new Map(), scripts: new Map(), orphans: new Set(), config: "",
    watching: false, watchingBattery: false, battery: null, joiner: createJoiner(MAX_FRAME_BYTES), notes: new Map(),
    updates: new Map(), usages: new Map(),
  };
  conns.set(id, c);
  if (prev) { dropTasks(prev); prev.ws.close(CLOSE_REPLACED, "Replaced by a new connection"); }
  ws.on("message", (data) => onData(c, data));
  ws.on("close", () => onClose(c));
  ws.on("error", (e) => console.error(`[machine ${machineName(id)}] ${e.message}`));
}

function onClose(c: Conn) {
  dropTasks(c);
  if (conns.get(c.id) !== c) return; // replaced: the new connection is the machine's state
  conns.delete(c.id);
  const m = findMachine(c.id);
  if (m) {
    if (m.status !== "revoked") m.status = "offline";
    m.lastSeenAt = now();
    saveMachine(m);
  }
  if (c.ready) for (const fn of offlineFns) fn(c.id);
}

function onData(c: Conn, data: RawData) {
  c.lastFrameAt = Date.now();
  onText(c, String(data), false);
}

/** One frame's JSON. `part` frames are joined first (before hello too); a joined frame is never a part itself. */
function onText(c: Conn, text: string, joined: boolean) {
  let f: RunnerFrame;
  try { f = JSON.parse(text); } catch { return; }
  if (!f || typeof f.t !== "string") return;
  if (f.t === "part") {
    if (joined) return;
    const r = c.joiner.add(f);
    if ("error" in r) console.error(`[machine ${machineName(c.id)}] dropped a split frame: ${r.error}`);
    else if ("done" in r) onText(c, r.done, true);
    return;
  }
  const m = findMachine(c.id);
  if (!m) { c.ws.close(CLOSE_REVOKED, "Unknown machine"); return; }
  if (c.ready && c.lastFrameAt - c.seenSavedAt >= 60_000) { c.seenSavedAt = c.lastFrameAt; m.lastSeenAt = now(); saveMachine(m); }
  switch (f.t) {
    case "hello": return hello(c, m, f);
    case "pong": return;
    case "log": console.log(`[machine ${m.name}] ${f.level}: ${clip(oneLine(String(f.text ?? "")), 500)}`); return;
    case "tools": if (c.ready) setTools(m, f.results); return;
    case "stats": if (c.ready) recordMachineSample(c.id, f.s); return;
    case "battery": if (c.ready) setBattery(c, m, f.b); return;
    case "notes": {
      const n = c.notes.get(String(f.id));
      if (!n) return;
      c.notes.delete(String(f.id));
      if (f.error) return n.reject(new Error(`${m.name}: ${clip(oneLine(String(f.error)), 300)}`));
      return n.resolve(selectNotes(notesEntries(f.files), db.guard.protectedFiles).files);
    }
    case "update_status": {
      const s = toUpdateStatus(f);
      console.log(`[machine ${m.name}] update: ${s.state} ${s.from || "?"} → ${s.to ?? "?"}${s.detail ? ` (${s.detail})` : ""}`);
      const u = c.updates.get(String(f.id));
      if (!u) return;
      c.updates.delete(String(f.id));
      return u.resolve(s);
    }
    case "usage": {
      const u = c.usages.get(String(f.id));
      if (!u) return;
      c.usages.delete(String(f.id));
      const a = toUsageAnswer(f);
      return "error" in a ? u.reject(new Error(`${m.name}: ${a.error}`)) : u.resolve(a);
    }
    case "script_done": {
      const link = c.scripts.get(String(f.runId));
      if (!link) return;
      c.scripts.delete(String(f.runId));
      return link.done(f);
    }
    default: {
      if (!c.ready || !("task" in f)) return;
      const link = c.tasks.get(f.task);
      if (link) return link.onFrame(f);
      // A query the server no longer tracks: refuse its asks (a hook call gets {}), and close it on the machine.
      if (f.t === "rpc") send(c, { t: "rpc_result", id: f.id, result: { behavior: "deny", message: "Session is closing." } });
      else if (f.t === "hook") send(c, { t: "hook_result", id: f.id, output: {} });
      else if (f.t === "msg" && !c.orphans.has(f.task)) { c.orphans.add(f.task); send(c, { t: "control", id: newId("ctl"), task: f.task, op: "close" }); }
    }
  }
}

function hello(c: Conn, m: Machine, f: Extract<RunnerFrame, { t: "hello" }>) {
  const str = (v: unknown, n: number) => clip(oneLine(String(v ?? "")), n);
  const version = str(f.version, 20);
  Object.assign(m, {
    os: str(f.os, 80) || m.os, hostname: str(f.hostname, 80) || m.hostname,
    roots: Array.isArray(f.roots) ? f.roots.slice(0, 20).map((r) => str(r, 300)) : [],
    credsDir: typeof f.credsDir === "string" && f.credsDir.trim() ? str(f.credsDir, 300) : null,
    runnerVersion: version, latestRunnerVersion: LATEST_RUNNER_VERSION, update: updateFor(Number(f.protocol), version),
    status: m.status === "revoked" ? "revoked" : "online", lastSeenAt: now(),
  });
  c.ready = true;
  c.seenSavedAt = Date.now();
  saveMachine(m);
  const config = configPayload();
  c.config = JSON.stringify(config);
  send(c, { t: "welcome", machineId: m.id, name: m.name, ...config, update: m.update }); // the runner answers with `tools`
  console.log(`[machine ${m.name}] online (runner ${version}${m.update === "ok" ? "" : `, update ${m.update}`})`);
  if (m.credsDir && f.credsDirExists === false) console.log(`[machine ${m.name}] its credentials folder ${m.credsDir} doesn't exist (yet)`);
  for (const fn of onlineFns) fn(m.id);
}

/** The runner's tool detection (`tools`) -> Machine.tools (persisted, `machine` SSE). */
function setTools(m: Machine, results: unknown) {
  if (!Array.isArray(results)) return;
  const str = (v: unknown, n: number) => (typeof v === "string" && v.trim() ? clip(oneLine(v), n) : null);
  m.tools = results.slice(0, 200).flatMap((r) => {
    if (typeof r?.id !== "string" || !r.id) return [];
    const p = str(r.path, 400);
    const found = r.found === true && !!p;
    return [{ capabilityId: clip(r.id, 80), found, path: found ? p : null, version: found ? str(r.version, 80) : null }];
  });
  saveMachine(m);
}

/** A `battery` frame: kept on the connection; the machine is broadcast only when it changed (not persisted: nothing stored changed). */
function setBattery(c: Conn, m: Machine, raw: unknown) {
  const b = toBattery(raw, now());
  if (sameBattery(c.battery, b)) return;
  c.battery = b;
  broadcast("machine", machineOut(m));
}

/** A paired machine that runs macOS (its runner said so at hello). */
export const isMac = (id: string) => /^macos\b/i.test(findMachine(id)?.os ?? "");

// ---------- operations ----------
const pairLimiter = createLimiter(5, 5 * 60_000);

/** POST /api/runner/pair: a valid open code -> a new (or re-paired) machine and its token, shown once. */
export function pair(body: any, ip: string): PairResponse {
  const wait = pairLimiter.retryIn(ip);
  if (wait > 0) throw new HttpError(429, `Too many wrong codes. Try again in ${Math.ceil(wait / 60_000)} min.`);
  const claim = consumeCode(body?.code);
  if (!claim) {
    pairLimiter.fail(ip);
    throw new HttpError(401, "That code is wrong, expired or already used. Make a new one in the app (Settings › Machines).");
  }
  pairLimiter.reset(ip);
  const str = (v: unknown, n: number) => clip(oneLine(String(v ?? "")), n);
  const version = str(body.version, 20);
  const info = {
    os: str(body.os, 80), hostname: str(body.hostname, 80), runnerVersion: version || null, latestRunnerVersion: LATEST_RUNNER_VERSION,
    update: updateFor(Number(body.protocol), version), pairedAt: now(), status: "offline" as const,
  };
  let m = claim.machineId ? findMachine(claim.machineId) : undefined;
  if (m) Object.assign(m, info); // re-paired: same id and name, projects keep their folders there
  else m = { id: newId("m"), name: str(body.name, 40) || info.hostname || "Machine", lastSeenAt: null, roots: [], tools: [], ...info };
  const token = crypto.randomBytes(32).toString("base64url");
  writeTokens({ ...readTokens(), [m.id]: sha256(token) });
  const c = conns.get(m.id);
  if (c) c.ws.close(CLOSE_REVOKED, "Paired again"); // that connection used the old token
  saveMachine(m);
  console.log(`[machine ${m.name}] paired`);
  return { machineId: m.id, token };
}

/** Token forgotten, connection closed (its tasks wait: queue blocker "revoked"); the machine stays listed. */
export function revokeMachine(id: string): Machine {
  const m = getMachine(id);
  const tokens = readTokens();
  delete tokens[id];
  writeTokens(tokens);
  m.status = "revoked";
  const out = saveMachine(m);
  const c = conns.get(id);
  if (c) { send(c, { t: "revoked" }); c.ws.close(CLOSE_REVOKED, "Revoked"); }
  return out;
}

export function renameMachine(id: string, name: unknown): Machine {
  const m = getMachine(id);
  const n = typeof name === "string" ? oneLine(name) : "";
  if (!n || n.length > 40) throw badRequest("Use a name of 1 to 40 characters.");
  m.name = n;
  return saveMachine(m);
}

/** Only when unused: no project has a folder on it and no unfinished task (not done or failed) runs there. */
export function removeMachine(id: string) {
  const m = getMachine(id);
  const used = db.projects.filter((p) => folderOn(p, id)).map((p) => p.name);
  if (used.length) throw badRequest(`Projects still have a folder on ${m.name}: ${used.join(", ")}. Remove those folders first.`);
  const open = db.tasks.filter((t) => taskMachine(t) === id && t.status !== "done" && t.status !== "failed").map((t) => `"${t.title}"`);
  if (open.length) throw badRequest(`Tasks on ${m.name} aren't finished: ${open.slice(0, 5).join(", ")}${open.length > 5 ? "…" : ""}. Mark them done or delete them first.`);
  for (const fn of removedFns) fn(id, m.name);
  revokeMachine(id);
  db.machines = db.machines.filter((x) => x.id !== id);
  persist("machines");
  forgetMachineSamples(id);
  broadcast("machine_deleted", { id });
}

// ---------- REST ----------
const ipOf = (req: Request) => clientIp(req.socket.remoteAddress, req.headers["x-forwarded-for"]);

/** Public (before requireSession): the runner's own auth, never the cookie. */
export const runnerRoutes = Router();
runnerRoutes.post("/runner/pair", (req, res) => { res.status(201).json(pair(req.body ?? {}, ipOf(req))); });
// A plain GET of the WebSocket path tells a runner whether its token is accepted (its WebSocket can't read a 401).
runnerRoutes.get("/runner/ws", (req, res) => {
  if (!authorize(req.headers.authorization)) return res.status(401).json({ error: "Unknown or revoked token. Pair this machine again." });
  res.status(426).setHeader("Upgrade", "websocket").json({ error: "Connect with a WebSocket." });
});

/** Signed in. */
export const machineRoutes = Router();
machineRoutes.post("/machines/pairing", (req, res) => {
  const id = req.body?.machineId;
  if (id !== undefined && id !== null) getMachine(String(id));
  res.json(createPairing(id ? String(id) : null));
});
machineRoutes.patch("/machines/:id", (req, res) => { res.json(renameMachine(req.params.id, req.body?.name)); });
machineRoutes.post("/machines/:id/revoke", (req, res) => { res.json(revokeMachine(req.params.id)); });
machineRoutes.delete("/machines/:id", (req, res) => { removeMachine(req.params.id); res.status(204).end(); });
