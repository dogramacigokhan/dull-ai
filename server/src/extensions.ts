// Extensions (docs/EXTENSIONS.md): optional server modules, one folder each in server/src/extensions/<id>/, that the core
// reaches only through the ServerExtension interface below. The core imports none of them: loadExtensions() finds them at
// boot, and with no such folder the server runs exactly as it does without this file. An extension imports core modules freely.
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Router } from "express";
import type { Options, SdkMcpToolDefinition, SDKRateLimitInfo } from "@anthropic-ai/claude-agent-sdk";
import type { Task } from "../../shared/types.ts";
import type { LimitInfo } from "./planLimit.ts";
import type { PlanGate } from "./queue.ts";
import type { StoppedWork } from "./sessionNotes.ts";
import { broadcast } from "./bus.ts";
import { baseEnv } from "./claudeLogin.ts";
import { envVar } from "./legacy.ts";
import { recordLoginRateLimit } from "./store.ts";

type Env = Record<string, string | undefined>;

/** A live coordinator session as an extension sees it. data = what its SessionPlan.data gave when the session opened. */
export interface SessionRef {
  taskId: string;
  data: unknown;
  model: string | null;
  /** none = no live session (or its input is closed); idle = open between turns; busy = in a turn. */
  state: "none" | "idle" | "busy";
  /** The coordinator's turn is in progress (also once the input closed: its result may still come). */
  inTurn: boolean;
  /** Sub-agents, a script or the session's background work are still going. */
  running: boolean;
  /** Something else is moving the session (a handoff turn, a migration, a worktree move). */
  blocked: boolean;
  /** The owner stopped or paused it (until a message starts a turn again). */
  stopped: boolean;
}

/** One tool call of a session's agent, as the PreToolUse hook gets it. */
export interface ToolCall {
  tool_name: string;
  tool_input: unknown;
  cwd: string;
  /** A sub-agent's call; absent = the coordinator's. */
  agent_id?: string;
  signal: AbortSignal;
}

/** What an extension changes about the session a task opens. */
export interface SessionPlan {
  /** The session's environment from the server's own: a transform, so it may also remove variables. The guard expands a command's $VARs from it. */
  env?(base: Env): Env;
  options?: Pick<Options, "disallowedTools" | "settings">;
  /** The PreToolUse hook's matcher options (toolGate may wait long: a timeout, and what a failed hook means). */
  guardHook?: { timeout?: number; onFailure?: "block" };
  /** Appended to the session's first message (a resume: before the open cards' note). */
  note?: string;
  /** A system row after the open's own rows. */
  row?: string;
  /** Kept on the live session: SessionRef.data (its identity is the session's). */
  data?: unknown;
  /** What the session's login is called in what the core keeps per login (the MCP servers its sessions saw); none = the machine's. */
  loginKey?: string;
  /** In the update that saves the task as running: its own fields. */
  saved?(x: Task): void;
}

/**
 * An extension's server side: the default export of server/src/extensions/<id>/index.ts (a unit test registers the one it
 * needs, registerExtension). Every hook is optional; the core calls each where docs/EXTENSIONS.md says.
 */
export interface ServerExtension {
  /** The folder's name; also the key in Task.ext and AppState.ext and the route prefix. */
  id: string;
  /**
   * At boot, once the store is loaded: it runs before machines, integrations and recover (tasks resuming). For
   * migrations and its own set-up: work it defers (a timer, an I/O callback) may run before recover with several
   * extensions, so nothing deferred from here touches tasks. A throw = the extension is not loaded. Hooks in the core's
   * own registries (addCoordinatorTools, onLimitsChanged, ...) are added here, last, never at import: a failed load leaves none.
   */
  init?(): void | Promise<void>;
  /** At the end of boot, once tasks resumed: its timers and loops (one that throws is logged). */
  started?(): void;
  /** Mounted at /api/x/<id>, behind the session cookie. */
  routes?: Router;
  /** AppState.ext[id]. After a change, publishExt(id) sends it as SSE "ext". */
  state?(): unknown;
  /** A client opened the SSE stream (GET /api/stream): fresh figures of its own may follow as SSE "ext". */
  connected?(): void;

  // ---- tasks ----
  /**
   * POST / PATCH /api/tasks: `body` = the request's `ext[id]` (undefined when it carries none; the hook still runs, so it
   * can react to another field of the task changing). It sets its own fields on the task (setTaskExt). A string = 400 with
   * it. A function = its side effects (a row, a cancelled switch), run once the core saved the task: never for a request
   * that is refused, by any extension or by the core's own checks after this hook.
   */
  taskFields?(t: Task, body: unknown, create: boolean): string | (() => void) | void;
  /** A stopped task goes back to a draft: copy what the draft keeps. */
  draftFrom?(from: Task, draft: Task): void;
  /** In the update that moves the task to a paired machine (a migration lands there): drop what only this computer's sessions use. */
  toMachine?(x: Task): void;

  // ---- the queue ----
  /** The queue's plan gate for a task on this computer: hold it, let it through ("pass"), or leave it to the core (its own login's limit). */
  gate?(t: Task): PlanGate | "pass" | void;
  /** A task began to wait at a plan limit: the Needs-you push (false = none: some login still has room), or the core's own. */
  limitPush?(t: Task): { title: string; line: string } | false | void;
  /** The owner's Resume now on a task held by a plan limit on this computer: true = it handles it (the core leaves its own login alone). */
  resumeNow?(t: Task): boolean | void;

  // ---- sessions ----
  /**
   * A session of the task opens (local: on this computer, else on a paired machine). carry = what the extension gave
   * relaunch() for this open. Runs first, before anything of the session exists.
   */
  sessionPlan?(t: Task, c: { mode: "start" | "wake" | "fresh"; local: boolean; carry?: unknown }): SessionPlan | void;
  /** The coordinator's system prompt: lines after the Artifacts rule (data = its SessionPlan.data). */
  promptLines?(t: Task, data: unknown): string[];
  /**
   * Every tool call of the session (its PreToolUse hook): "before" ahead of the core's own checks, "allowed" once the
   * credentials guard and the integrations let it through. A string = the call is denied with it.
   */
  toolGate?(s: SessionRef, call: ToolCall, phase: "before" | "allowed"): Promise<string | void> | string | void;
  /** A rate_limit_event of a session on this computer. true = recorded elsewhere: the core skips its own login's usage. */
  rateLimit?(s: SessionRef, info: SDKRateLimitInfo): boolean | void;
  /**
   * A turn of a session on this computer stopped at its plan limit. Returns the login's name for the row once it marked
   * that login out itself (else the core marks its own); takeOver runs once the turn is booked: true = it took the
   * session over (else the task waits for the reset).
   */
  limitHit?(s: SessionRef, hit: LimitInfo): { name: string; takeOver(): boolean } | void;
  /** At every result that isn't a limit hit, before its row: true = housekeeping of its own (no result row, status row or push). */
  quietTurn?(s: SessionRef, ok: boolean): boolean;
  /** A turn's end was applied (or, quiet, the task's status stays). */
  turnEnd?(s: SessionRef, e: { ok: boolean }): void;
  /** The session's background work settled after its turn's end. */
  settled?(s: SessionRef): void;
  /** Messages to the session wait for the next one meanwhile. */
  holdsMessages?(s: SessionRef): boolean;
  /** No context handoff is asked of the session meanwhile. */
  blocksHandoff?(s: SessionRef): boolean;
  /** Housekeeping of its own is pending for the task: a turn end that waits for a handoff isn't told to carry on. */
  busy?(t: Task): boolean;
  /** What held the task's session back ended (a migration, a session closed for a move): its own pending work may go now. */
  recheck?(t: Task): void;
  /**
   * The owner stops or pauses the task, or deletes it (a live one through its stop): its own pending work for the task ends
   * (e.g. a timer that would act on the session).
   */
  stopped?(t: Task): void;
  /**
   * Sub-agents that were mid-work when it interrupted the session's turn (the session may no longer show them working): the
   * note that resumes the task after its process closed (a plan-limit wait, relaunch) lists them first.
   */
  stoppedAgents?(s: SessionRef): StoppedWork["agents"];

  // ---- helper calls and the Dull agent ----
  helperEnv?(): { env: Env; rateLimit(info: SDKRateLimitInfo): void } | void;
  dullTools?(): { tools: SdkMcpToolDefinition<any>[]; promptLine?: string } | void;
}

// ---------- the registry ----------
const loaded: ServerExtension[] = [];
/** The loaded extensions, in load order (registered ones first, then by folder name). */
export const extensions = (): readonly ServerExtension[] => loaded;
export const extension = (id: string): ServerExtension | undefined => loaded.find((e) => e.id === id);

/** An extension added without the loader (DULL_EXTENSIONS doesn't gate it): unit tests that need one. Its init, if any, is the caller's to run. */
export function registerExtension(ext: ServerExtension): void {
  if (!ID.test(ext.id)) throw new Error(`Extension id ${JSON.stringify(ext.id)}: lowercase letters, digits and dashes`);
  if (extension(ext.id)) throw new Error(`An extension with the id ${ext.id} is already registered`);
  if (ext.routes) extensionRoutes.use(`/${ext.id}`, ext.routes);
  loaded.push(ext);
}

/** The end of boot: each extension's started(). */
export function startExtensions(): void {
  for (const e of loaded) {
    try { e.started?.(); } catch (err) { console.error(`Extension ${e.id}: started() failed:`, err); }
  }
}

/** The helper calls' environment and rate-limit sink: the first extension's, else the server's own login. */
export function helperEnv(): { env: Env; rateLimit(info: SDKRateLimitInfo): void } {
  for (const e of loaded) {
    const h = e.helperEnv?.();
    if (h) return h;
  }
  return { env: baseEnv(), rateLimit: recordLoginRateLimit };
}

/** The Dull agent's tools from the extensions, and their part of its prompt's tool list (inline, in order). */
export function dullTools(): { tools: SdkMcpToolDefinition<any>[]; promptLine: string } {
  const parts = loaded.flatMap((e) => { const d = e.dullTools?.(); return d ? [d] : []; });
  return { tools: parts.flatMap((d) => d.tools), promptLine: parts.map((d) => d.promptLine ?? "").join("") };
}

/** Every extension's routes, each under /<id>: index.ts mounts it once at /api/x. */
export const extensionRoutes = Router();

// ---------- the loader ----------
const ID = /^[a-z][a-z0-9-]*$/;

/** The folder whose sub-folders are extensions: server/src/extensions; DULL_EXTENSIONS=<dir> = that one, "off" = none. */
export function extensionsDir(mode = envVar("EXTENSIONS")?.trim()): string | null {
  if (mode === "off") return null;
  return mode ? path.resolve(mode) : path.join(import.meta.dirname, "extensions");
}

/** Each <dir>/<id>/index.ts, by folder name. Files, and folders without an index.ts, are not extensions. */
export function extensionFiles(dir: string | null): { id: string; file: string }[] {
  if (!dir || !fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => ({ id: d.name, file: path.join(dir, d.name, "index.ts") }))
    .filter((x) => fs.existsSync(x.file))
    .sort((a, b) => a.id.localeCompare(b.id));
}

/** An extension found on disk that did not load, and why. */
export interface ExtensionFailure { id: string; why: string }

/** A failure's log line; notLoadedLines finds these in a server's output. */
export const notLoadedLine = (f: ExtensionFailure) => `Extension ${f.id} not loaded: ${f.why}`;

/** The notLoadedLine lines in a server's output: the restart preflight fails on any (restart.ts bootVerdict). */
export const notLoadedLines = (out: string): string[] => out.split(/\r?\n/).filter((l) => /^Extension \S+ not loaded: /.test(l));

/**
 * Boot: imports every extension found, runs its init and registers it (its routes too). One that fails (the import or
 * the init throws, no default export, an id that isn't its folder's name, an id already loaded, routes that aren't a
 * Router) is logged and left out, and the server boots without it. Returns the failures: boot() shows them to the owner.
 */
export async function loadExtensions(dir = extensionsDir(), log: (line: string) => void = console.error): Promise<ExtensionFailure[]> {
  const failed: ExtensionFailure[] = [];
  for (const { id, file } of extensionFiles(dir)) {
    try {
      if (!ID.test(id)) throw new Error("its folder's name must be lowercase letters, digits and dashes");
      const ext = (await import(pathToFileURL(file).href)).default as ServerExtension | undefined;
      if (!ext || typeof ext !== "object") throw new Error("index.ts has no default export");
      if (ext.id !== id) throw new Error(`its id is ${JSON.stringify(ext.id)}, not its folder's name`);
      if (extension(id)) throw new Error("an extension with this id is already loaded");
      if (ext.routes !== undefined && typeof ext.routes !== "function") throw new Error("its routes are not an Express Router");
      await ext.init?.();
      if (ext.routes) extensionRoutes.use(`/${id}`, ext.routes); // before the push: a mount that throws leaves it out
      loaded.push(ext);
    } catch (e) {
      const failure = { id, why: e instanceof Error ? e.message : String(e) };
      failed.push(failure);
      log(notLoadedLine(failure));
    }
  }
  return failed;
}

// ---------- state ----------
/** AppState.ext: each extension's state by id ({} with none). One whose state() throws is left out. */
export function extState(): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const e of loaded) {
    if (!e.state) continue;
    try { out[e.id] = e.state(); } catch (err) { console.error(`Extension ${e.id}: state() failed:`, err); }
  }
  return out;
}

/** A client opened the SSE stream: each extension's connected() (one that throws is logged). */
export function clientConnected(): void {
  for (const e of loaded) {
    try { e.connected?.(); } catch (err) { console.error(`Extension ${e.id}: connected() failed:`, err); }
  }
}

/** An extension calls it after its state changed: SSE "ext" with its state now. */
export function publishExt(id: string): void {
  const e = extension(id);
  if (e?.state) broadcast("ext", { id, data: e.state() });
}

// ---------- tasks ----------
/** An extension's own fields on a task (Task.ext[id]). */
export const taskExt = <T>(t: Task, id: string): T | undefined => t.ext?.[id] as T | undefined;

/** Sets or (undefined) drops an extension's fields on a task; a task with none left has no `ext`. */
export function setTaskExt(t: Task, id: string, value: unknown): void {
  const { [id]: _old, ...rest } = t.ext ?? {};
  const next = value === undefined ? rest : { ...rest, [id]: value };
  if (Object.keys(next).length) t.ext = next;
  else delete t.ext;
}

/**
 * POST / PATCH /api/tasks, once the request's project, computer and worktree are on the task: `ext` (the body's) must be
 * an object whose keys are loaded extensions; then every extension's taskFields runs with its part. Returns the first
 * refusal (a 400), else what to run right after the core saved the task (each extension's side effects, in order).
 */
export function applyTaskFields(t: Task, ext: unknown, create: boolean): string | (() => void)[] {
  if (ext !== undefined && (ext === null || typeof ext !== "object" || Array.isArray(ext))) return "ext must be an object keyed by extension id.";
  const parts = (ext ?? {}) as Record<string, unknown>;
  const unknown = Object.keys(parts).find((id) => !extension(id)?.taskFields);
  if (unknown !== undefined) return `No extension "${unknown}" takes task fields here.`;
  const afterSave: (() => void)[] = [];
  for (const e of loaded) {
    const r = e.taskFields?.(t, parts[e.id], create);
    if (typeof r === "string") return r;
    if (r) afterSave.push(r);
  }
  return afterSave;
}

/** A stopped task goes back to a draft (agent.ts toDraft): each extension copies what the draft keeps. */
export function draftFrom(from: Task, draft: Task): void {
  for (const e of loaded) e.draftFrom?.(from, draft);
}

/** What held the task's session back ended: each extension's pending work may go now. */
export function recheck(t: Task): void {
  for (const e of loaded) e.recheck?.(t);
}

/** agent.ts stopTask / removeTask: the owner stopped, paused or deleted the task. */
export function extStopped(t: Task): void {
  for (const e of loaded) e.stopped?.(t);
}
