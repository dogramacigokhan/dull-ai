import fs from "node:fs";
import path from "node:path";
import type {
  Project, Routine, Task, Settings, Usage, TaskEvent, TaskEventEnvelope, ModelOption, Capability, GuardConfig,
  ModelRole, ModelChoice, EffortLevel, NotificationSettings, AgentInfo, Conversation, RateLimitWindow, UsageWindow, GuardBlock,
  ContextResetSettings, CurationSettings, PermissionChoice, ReviewRun, Machine, AutoPullSettings, AutoPullStatus, PullEvery,
  ToolChangeRequest, Schedule, LoginStatus,
} from "../../shared/types.ts";
import { findTask } from "../../shared/taskRef.ts";
import { cadenceError } from "../../shared/schedules.ts";
import type { SDKRateLimitInfo } from "@anthropic-ai/claude-agent-sdk";
import { DEFAULT_GUARD, isProtectedPath, normPath } from "../../scripts/creds-guard.mjs";
import { migrateCapabilities } from "./capabilities.ts";
import { broadcast } from "./bus.ts";
import { dataDirOf, now, newId, notFound, secretsDir } from "./util.ts";
import { SELF_ROOT, isSelfProject, projectOut, seedProjects, withSeeds, withSelfProject } from "./seed.ts";
import { isCategory, knownCategory, toCategory } from "./categories.ts";
import { migratePreDull } from "./legacy.ts";
import { COST_ROW_NEEDLES, costFromEvents } from "./cost.ts";

/** DULL_DATA, else <repo>/data (util.dataDirOf). */
export const DATA_DIR = dataDirOf();
const EVENTS_DIR = path.join(DATA_DIR, "events");
fs.mkdirSync(EVENTS_DIR, { recursive: true });
/** A pre-Dull data folder is migrated once, before anything below reads it (legacy.ts). */
export const preDullMigration = migratePreDull(DATA_DIR, SELF_ROOT);
if (preDullMigration) console.log(`Migrated pre-Dull data (${preDullMigration.changed.length} files); backup in ${preDullMigration.backupDir}`);

/** A local task's working-notes folder (owner, 2026-11-20): its agents keep notes files here; removed with the task. */
export const notesDir = (taskId: string) => path.join(DATA_DIR, "notes", taskId);

const file = (name: string) => path.join(DATA_DIR, `${name}.json`);
const readJson = <T>(name: string, fallback: () => T): T => readJsonFile(file(name), fallback);
/**
 * A data file, or `fallback()` when it is missing. One that doesn't parse (a crash mid-write) is copied aside first
 * (<name>.corrupt-<time>) with one log line: the next save overwrites it with what the fallback starts.
 */
export function readJsonFile<T>(f: string, fallback: () => T): T {
  let text: string;
  try { text = fs.readFileSync(f, "utf8"); } catch { return fallback(); }
  try { return JSON.parse(text) as T; } catch (e: any) {
    const aside = `${f}.corrupt-${now().replace(/[:.]/g, "-")}`;
    let kept: string;
    try { fs.copyFileSync(f, aside); kept = `copied to ${path.basename(aside)}`; } catch (c: any) { kept = `not copied aside: ${c?.message ?? c}`; }
    console.error(`${path.basename(f)} doesn't parse (${e?.message ?? e}); ${kept}; starting from defaults`);
    return fallback();
  }
}
/** A JSONL log's rows (the lines `keep` lets through); a line that doesn't parse (a crash mid-append) is skipped, not the log. */
export function jsonLines<T>(text: string, keep: (line: string) => boolean = Boolean): T[] {
  const rows: T[] = [];
  for (const l of text.split("\n")) {
    if (!keep(l)) continue;
    try { rows.push(JSON.parse(l) as T); } catch { /* skipped */ }
  }
  return rows;
}
/** A JSONL log's last seq (0: none), first ending a line a crash cut off so that the next append starts its own line. */
export function lastSeq(f: string): number {
  let text: string;
  try { text = fs.readFileSync(f, "utf8"); } catch { return 0; }
  if (text && !text.endsWith("\n")) fs.appendFileSync(f, "\n");
  return jsonLines<{ seq?: number }>(text).at(-1)?.seq ?? 0;
}
/** data/<name>.json written whole (a temp file renamed over it). */
export function writeJsonAtomic(name: string, value: unknown) {
  const tmp = file(name) + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2));
  fs.renameSync(tmp, file(name));
}

/** The owner's model policy (docs/PRODUCT.md §5). Never downgraded automatically. */
export const DEFAULT_MODELS: Settings["models"] = {
  coordinator: { model: "opus", effort: "xhigh" },
  coding: { model: "opus", effort: "xhigh" },
  research: { model: "sonnet" },
  mechanical: { model: "haiku" },
  suggest: { model: "opus", effort: "medium" }, // "Ask AI" routine pick (owner, 2026-11-13)
  assist: { model: "opus", effort: "xhigh" },
  summary: { model: "sonnet" },
};
export const MODEL_ROLES = Object.keys(DEFAULT_MODELS) as ModelRole[];
export const EFFORTS: EffortLevel[] = ["low", "medium", "high", "xhigh", "max"];

/** A valid ModelChoice from untrusted input, or null. */
export function modelChoice(v: any): ModelChoice | null {
  if (typeof v?.model !== "string" || !v.model.trim()) return null;
  return { model: v.model.trim(), ...(EFFORTS.includes(v.effort) ? { effort: v.effort as EffortLevel } : {}) };
}

const defaultNotifications: NotificationSettings = {
  provider: "pushover", configured: false, pushover: true, devices: [], publicUrl: "",
  events: { needsYou: "high", failed: "high", done: "normal", milestone: "off" },
};

export const DEFAULT_CONTEXT_RESET: ContextResetSettings = {
  tokens: 400_000, idleHours: 8, idleMinTokens: 100_000, subAgentTokens: 200_000, compactTokens: 450_000,
};

/**
 * A ContextResetSettings patch, clamped (tokens and subAgentTokens 0 = off or 1000..2M; idleHours 0..168; idleMinTokens
 * 0..2M; compactTokens 0 = off or 50k..1M). Missing fields keep `prev` (on load: the defaults).
 */
export function contextResetPatch(prev: ContextResetSettings, v: any): ContextResetSettings {
  const num = (x: unknown, fallback: number, min: number, max: number) =>
    typeof x === "number" && Number.isFinite(x) ? Math.round(Math.min(max, Math.max(min, x))) : fallback;
  /** 0 = off, else at least min. */
  const limit = (x: unknown, fallback: number, min: number, max: number) => {
    const n = num(x, fallback, 0, max);
    return n > 0 && n < min ? min : n;
  };
  return {
    tokens: limit(v?.tokens, prev.tokens, 1000, 2_000_000),
    idleHours: num(v?.idleHours, prev.idleHours, 0, 168),
    idleMinTokens: num(v?.idleMinTokens, prev.idleMinTokens, 0, 2_000_000),
    subAgentTokens: limit(v?.subAgentTokens, prev.subAgentTokens, 1000, 2_000_000),
    compactTokens: limit(v?.compactTokens, prev.compactTokens, 50_000, 1_000_000),
  };
}

/** A CurationSettings patch: enabled boolean, at "HH:MM"; lastAt only from the server (`lastAt` argument). */
export function curationPatch(prev: CurationSettings, v: any, lastAt = prev.lastAt): CurationSettings {
  return {
    enabled: typeof v?.enabled === "boolean" ? v.enabled : prev.enabled,
    at: typeof v?.at === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(v.at) ? v.at : prev.at,
    ...(typeof lastAt === "string" && lastAt ? { lastAt } : {}),
  };
}

export const PULL_EVERY: [PullEvery, ...PullEvery[]] = ["hourly", "2h", "12h", "daily", "never"];
const PULL_KINDS: AutoPullStatus["kind"][] = ["current", "waiting", "pulled", "handed-over", "failed"];
export const isPullEvery = (v: unknown): v is PullEvery => PULL_EVERY.includes(v as PullEvery);

/** settings.json's autoPull -> AutoPullSettings: every defaults to hourly; the server-written fields are kept when valid. */
export function autoPullSettings(v: any): AutoPullSettings {
  const last = v?.last;
  const str = (x: unknown): x is string => typeof x === "string" && !!x;
  return {
    every: isPullEvery(v?.every) ? v.every : "hourly",
    ...(str(v?.lastCheckAt) ? { lastCheckAt: v.lastCheckAt } : {}),
    ...(str(last?.at) && PULL_KINDS.includes(last.kind) && typeof last.text === "string" ? { last: { at: last.at, kind: last.kind, text: last.text } } : {}),
    ...(str(v?.handedOver) ? { handedOver: v.handedOver } : {}),
    ...(str(v?.owed?.from) ? { owed: { from: v.owed.from, ...(str(v.owed.failedAt) ? { failedAt: v.owed.failedAt } : {}) } } : {}),
  };
}

/** A loaded project's autoPull: absent stays absent; every defaults to never; valid server-written fields kept; never on the Dull project. */
export function loadProjectPull(p: Project): Project {
  const { owed, ...s } = autoPullSettings({ ...p.autoPull, every: isPullEvery(p.autoPull?.every) ? p.autoPull.every : "never" });
  if (p.autoPull && typeof p.autoPull === "object" && !isSelfProject(p)) p.autoPull = s;
  else delete p.autoPull;
  return p;
}

/**
 * settings.json -> Settings. Old fields (agentModel, assistModel) are dropped; missing roles get the policy defaults; new
 * tasks start in Auto unless the owner saved another default (owner, 2026-11-21).
 */
export function loadSettings(raw: Record<string, any>): Settings {
  const models = { ...DEFAULT_MODELS };
  for (const role of MODEL_ROLES) models[role] = modelChoice(raw.models?.[role]) ?? models[role];
  const { quietHours, ...n } = raw.notifications ?? {}; // an old `quietHours: null` (= off) is dropped
  return {
    models,
    defaultPermissionMode: raw.defaultPermissionMode === undefined ? "auto" : permissionChoice(raw.defaultPermissionMode),
    idleCloseMinutes: typeof raw.idleCloseMinutes === "number" ? raw.idleCloseMinutes : 15,
    maxParallel: typeof raw.maxParallel === "number" ? raw.maxParallel : 3,
    contextReset: contextResetPatch(DEFAULT_CONTEXT_RESET, raw.contextReset),
    autoAskAi: raw.autoAskAi === true,
    jiraUrl: typeof raw.jiraUrl === "string" ? raw.jiraUrl : "",
    curation: curationPatch({ enabled: true, at: "04:00" }, raw.curation, raw.curation?.lastAt),
    autoPull: autoPullSettings(raw.autoPull),
    notifications: {
      ...defaultNotifications, ...n, provider: "pushover", events: { ...defaultNotifications.events, ...n.events },
      pushover: n.pushover !== false, devices: [], // devices: notify.ts initNotifications reads them from webpush.json
      ...(quietHours?.from && quietHours?.to ? { quietHours } : {}),
    },
  };
}

/** usage.json -> Usage. Before S5 it held the latest event only: that event seeds its window. */
export function loadUsage(raw: Partial<Usage>): Usage {
  const u: Usage = {
    status: "unknown", rateLimitType: null, utilization: null, resetsAt: null, plan: null, updatedAt: null,
    meters: null, metersAt: null, metersError: null, ...raw,
    windows: { ...raw.windows },
  };
  if (!raw.windows && u.rateLimitType && u.status !== "unknown" && u.updatedAt) {
    u.windows[u.rateLimitType as RateLimitWindow] = { status: u.status, utilization: u.utilization, resetsAt: u.resetsAt, updatedAt: u.updatedAt };
  }
  return u;
}

/** Usage fields of a login that is not out at its plan limit (every clear: an allowed request, the limit check, Resume now). */
export const NOT_OUT = { limitedUntil: null, limitedAt: null, limitedWindow: null } as const satisfies Partial<Usage>;

/**
 * A rate_limit_event folded into Usage (pure): the top-level "latest event" fields always, and the event's own
 * window when it names one. A field the event leaves out keeps the window's last value, except utilization
 * once the reset time moves on (a new period). A request went through (not rejected): the login is no longer out,
 * unless a window is still rejected until later (a Sonnet request leaves a weekly Opus limit in place).
 */
export function mergeRateLimit(usage: Usage, info: SDKRateLimitInfo, at: string): Usage {
  const next: Usage = {
    ...usage, status: info.status, rateLimitType: info.rateLimitType ?? null,
    utilization: info.utilization ?? null, resetsAt: info.resetsAt ?? null, updatedAt: at,
  };
  if (info.rateLimitType) {
    const prev = usage.windows[info.rateLimitType];
    const samePeriod = prev !== undefined && (info.resetsAt === undefined || info.resetsAt === prev.resetsAt);
    const w: UsageWindow = {
      status: info.status,
      utilization: info.utilization ?? (samePeriod ? prev.utilization : null),
      resetsAt: info.resetsAt ?? prev?.resetsAt ?? null,
      updatedAt: at,
    };
    next.windows = { ...usage.windows, [info.rateLimitType]: w };
  }
  const atMs = Date.parse(at);
  const stillOut = Object.values(next.windows).some((w) => w?.status === "rejected" && w.resetsAt != null && w.resetsAt * 1000 > atMs);
  return usage.limitedUntil && info.status !== "rejected" && !stillOut ? { ...next, ...NOT_OUT } : next;
}

/**
 * schedules.json as saved (PRODUCT §44): entries without an id or project, or with a cadence cadenceError refuses, are
 * dropped (one log line each), missing fields get their defaults (notes "", followUps "queue", machine "auto", armedAt =
 * createdAt). nextAt is recomputed at boot (schedules.ts).
 */
export function loadSchedules(raw: unknown): Schedule[] {
  if (!Array.isArray(raw)) return [];
  const str = (v: unknown, d: string) => (typeof v === "string" ? v : d);
  const valid = (s: any): s is Schedule => {
    if (!s || typeof s.id !== "string" || typeof s.projectId !== "string") return false;
    let why: string | null;
    try { why = cadenceError(s.cadence); } catch { why = "unreadable cadence"; }
    if (why) console.error(`schedules.json: dropped schedule ${s.id} "${str(s.name, "")}": ${why}`);
    return !why;
  };
  return raw
    .filter(valid)
    .map((s) => {
      const createdAt = str(s.createdAt, now());
      return {
        ...s, name: str(s.name, "Scheduled job"), description: str(s.description, ""), routineId: typeof s.routineId === "string" ? s.routineId : null,
        machine: str(s.machine, "") || "auto", followUps: s.followUps === "draft" ? "draft" : "queue", enabled: s.enabled !== false,
        notes: str(s.notes, ""), createdAt, updatedAt: str(s.updatedAt, createdAt), armedAt: str(s.armedAt, "") || createdAt,
      };
    });
}

/** A saved permission mode -> PermissionChoice: the dropped "acceptEdits" becomes "auto", anything unknown "default". */
const permissionChoice = (m: unknown): PermissionChoice =>
  m === "plan" || m === "auto" ? m : m === "acceptEdits" ? "auto" : "default";

/**
 * Fill fields added to Task after it was saved; legacy routine groups (mock / small-fix / big-feature) map to the new ones.
 * It changes the task in place: a field it doesn't know (an extension's, a newer server's) stays as saved.
 */
export function migrateTask(t: Task): Task {
  t.permissionMode = permissionChoice(t.permissionMode);
  t.effort ??= null;
  t.folder ??= null;
  t.reports ??= [];
  t.etaAt ??= null;
  if (t.routine) t.routine.custom ??= t.routine.routineId === null;
  const legacy = t as Task & { noRoutine?: true }; // "No routine" became "Auto" (d-0134)
  if (legacy.noRoutine) t.autoRoutine = true;
  delete legacy.noRoutine;
  if (t.routine?.category !== undefined && !isCategory(t.routine.category)) {
    const c = knownCategory(t.routine.category);
    if (c) t.routine.category = c;
    else delete t.routine.category;
  }
  if (t.routineSuggestion) {
    t.routineSuggestion.kind ??= t.routineSuggestion.routineId ? "existing" : "new";
    t.routineSuggestion.category = toCategory(t.routineSuggestion.category);
  }
  return t;
}

/**
 * Folders per computer (owner, 2026-11-15): a project saved with one machine (`machineId` X, `path` P on it) gets
 * machinePaths[X] = P and no folder on this PC (path ""), and its tasks without a machine get X. A `machineId` of
 * null / "" / "local" (this PC) is just dropped. Mutates its inputs; true when anything changed (write both back).
 */
export function migrateProjectMachines(projects: Project[], tasks: Task[]): boolean {
  let changed = false;
  for (const p of projects as (Project & { machineId?: string | null })[]) {
    if (!("machineId" in p)) continue;
    const id = p.machineId;
    delete p.machineId;
    changed = true;
    if (!id || id === "local") continue;
    p.machinePaths = { ...p.machinePaths, [id]: p.path };
    p.path = "";
    for (const t of tasks) if (t.projectId === p.id && t.machineId === undefined) t.machineId = id;
  }
  return changed;
}

const isNum = (n: unknown): n is number => Number.isInteger(n) && (n as number) >= 1;
const cmp = (x: string, y: string) => (x < y ? -1 : x > y ? 1 : 0);

/**
 * Task numbers (owner, 2026-11-23): tasks without a `num` get the next ones after `last` and every saved num, in createdAt
 * order (ties by id). Mutates the tasks; returns the new last number and how many tasks got one.
 */
export function numberTasks(tasks: Task[], last: number): { last: number; numbered: number } {
  let top = tasks.reduce((m, t) => (isNum(t.num) ? Math.max(m, t.num) : m), isNum(last) ? last : 0);
  const missing = tasks.filter((t) => !isNum(t.num)).sort((a, b) => cmp(a.createdAt, b.createdAt) || cmp(a.id, b.id));
  for (const t of missing) t.num = ++top;
  return { last: top, numbered: missing.length };
}

const savedProjects = readJson<Project[]>("projects", seedProjects).map(loadProjectPull);
const mainUsage = loadUsage(readJson<Partial<Usage>>("usage", () => ({})));
export const db = {
  projects: withSelfProject(savedProjects, SELF_ROOT), // Dull itself is always a project
  routines: withSeeds(readJson<Routine[]>("routines", () => [])),
  tasks: readJson<Task[]>("tasks", () => []).map(migrateTask),
  /** Coordinators (derived from tasks) and sub-agents (from the SDK's task_* messages); see agents.ts. */
  agents: readJson<AgentInfo[]>("agents", () => []),
  /** Messages list rows that have had a thread row (unread, last message); see messages.ts. */
  conversations: readJson<Conversation[]>("conversations", () => []),
  settings: loadSettings(readJson<Record<string, any>>("settings", () => ({}))),
  /** The server's own login's usage (AppState.usage). */
  usage: mainUsage,
  /** The server's own Claude login (AppState.login; claudeLogin.ts checks it, setLogin). Not a file of its own: "checking" until the first check. */
  login: { login: "checking", email: null, orgName: null, plan: null, loginExpiresAt: null, error: null, checkedAt: null } as LoginStatus,
  models: [] as ModelOption[],
  // capabilities.json and guard.json are also read by scripts/creds-guard.mjs (the global Claude Code hook)
  capabilities: readJson<Capability[]>("capabilities", () => []), // a fresh install has no tools
  guard: { ...DEFAULT_GUARD, ...readJson<Partial<GuardConfig>>("guard", () => ({})) } as GuardConfig,
  /** Coordinators' pending tool delete / edit requests (toolChanges.ts). */
  toolRequests: readJson<ToolChangeRequest[]>("toolRequests", () => []),
  /** Recent guard blocks of the agents Dull runs, newest first, last 100 (guardBlocks.ts). */
  guardBlocks: readJson<GuardBlock[]>("guardBlocks", () => []),
  /** Routine reviews (daily or asked), newest first, last 365 (reviewRuns.ts). */
  reviewRuns: readJson<ReviewRun[]>("reviewRuns", () => []),
  /** Paired machines (machines.ts; this PC is implicit). No secrets: token hashes live in the secrets dir. */
  machines: readJson<Machine[]>("machines", () => []),
  /** The last task number given (Task.num, numberTasks): it never goes down, so a deleted task's number isn't reused. */
  counters: { task: 0, ...readJson<{ task?: number }>("counters", () => ({})) },
  /** Scheduled jobs (schedules.ts; PRODUCT §44). */
  schedules: loadSchedules(readJson<unknown>("schedules", () => [])),
};

// ---------- debounced persistence ----------
const dirty = new Set<keyof typeof db>();
let timer: NodeJS.Timeout | null = null;
export function persist(key: keyof typeof db) {
  dirty.add(key);
  timer ??= setTimeout(flush, 150);
}
/** A task as tasks.json keeps it: queuedInputs lives in memory only (agent.ts syncQueued). */
const storedTask = (t: Task) => (t.queuedInputs ? { ...t, queuedInputs: undefined } : t);
export function flush() {
  timer = null;
  for (const k of dirty) if (k !== "models") writeJsonAtomic(k, k === "tasks" ? db.tasks.map(storedTask) : db[k]);
  dirty.clear();
}
for (const k of ["projects", "capabilities", "guard"] as const) if (!fs.existsSync(file(k))) persist(k);
if (db.projects !== savedProjects) persist("projects"); // the Dull project was added: write back
if (migrateProjectMachines(db.projects, db.tasks)) { persist("projects"); persist("tasks"); } // one machine per project -> folders per computer
persist("settings"); // normalized on load (old fields dropped, new roles added): write back
persist("routines"); // missing seeds added, categories filled, tags normalized: write back
if (migrateCapabilities(db.capabilities)) persist("capabilities"); // tags added (seeds get their defaults once)
const numbered = numberTasks(db.tasks, db.counters.task);
if (numbered.numbered) persist("tasks");
if (numbered.last !== db.counters.task) { db.counters.task = numbered.last; persist("counters"); }
process.on("exit", flush);

// ---------- accessors ----------
export function getProject(id: string | null | undefined) {
  const p = db.projects.find((x) => x.id === id);
  if (!p) throw notFound("Project");
  return p;
}
export function getRoutine(id: string) {
  const r = db.routines.find((x) => x.id === id);
  if (!r) throw notFound("Routine");
  return r;
}
export function getTask(id: string) {
  const t = db.tasks.find((x) => x.id === id);
  if (!t) throw notFound("Task");
  return t;
}

// ---------- mutations (persist + broadcast) ----------
const taskSavedHooks: ((t: Task) => void)[] = [];
/** Run after every task save (agents.ts derives the coordinator's AgentInfo from it). */
export const onTaskSaved = (fn: (t: Task) => void) => { taskSavedHooks.push(fn); };
const taskDeletedHooks: ((t: Task) => void)[] = [];
/** Run in deleteTask before the task and its notes folder go (services.ts kills its services). */
export const onTaskDeleted = (fn: (t: Task) => void) => { taskDeletedHooks.push(fn); };
const configHooks: (() => void)[] = [];
/** Run after the guard or a capability changed (machines.ts pushes them to online runners). */
export const onGuardOrCapsChanged = (fn: () => void) => { configHooks.push(fn); };
const configChanged = () => { for (const fn of configHooks) fn(); };

/** The id of the task an agent named by id or ref ("t_…", "d-0042", owner 2026-11-23); else its text trimmed, for the caller's "No task" error. */
export const taskIdOf = (refOrId: string) => findTask(db.tasks, refOrId)?.id ?? refOrId.trim();

/** A new draft task (POST /api/tasks, the Dull agent's create_task, builds, an integration's improvements draft), with the next number. */
export function draftTask(title: string, description: string, projectId: string | null, machineId: string | null = null): Task {
  db.counters.task++;
  persist("counters");
  return {
    id: newId("t"), num: db.counters.task, title, description, projectId, folder: null, machineId, routine: null, status: "draft", permissionMode: db.settings.defaultPermissionMode,
    model: null, effort: null, sessionId: null, steps: [], reports: [], etaAt: null, pending: [], suggestions: [], routineSuggestion: null,
    optimization: null, lastText: "", error: null, costUsd: 0, sessionCostUsd: 0, turns: 0, queuedMessages: [], createdAt: now(), updatedAt: now(),
    startedAt: null, finishedAt: null,
  };
}

/** The statuses of a task whose run is over: only these keep a finishedAt. */
export const FINISHED_STATUSES: readonly Task["status"][] = ["done", "review", "failed", "stopped"];

/**
 * Field rules every task write passes through (saveTask; mutates `t`, no I/O): pausedFor only while paused, limitWait only
 * while queued, finishedAt only while done, review, failed or stopped, stepsRefresh never once stopped, failed, done or a draft
 * (shared/types.ts).
 */
export function taskInvariant(t: Task): Task {
  if (t.status !== "paused") delete t.pausedFor;
  if (t.status !== "queued") delete t.limitWait;
  if (!FINISHED_STATUSES.includes(t.status)) t.finishedAt = null;
  if (["stopped", "failed", "done", "draft"].includes(t.status)) delete t.stepsRefresh;
  return t;
}

/** touch false: keeps updatedAt, which orders the queue (queue.ts nextQueued), e.g. for an edit to a queued task's text. */
export function saveTask(t: Task, touch = true) {
  taskInvariant(t);
  if (touch) t.updatedAt = now();
  if (!db.tasks.includes(t)) db.tasks.unshift(t);
  persist("tasks");
  broadcast("task", t);
  for (const fn of taskSavedHooks) fn(t);
  return t;
}
export function updateTask(id: string, fn: (t: Task) => void) {
  const t = getTask(id);
  fn(t);
  return saveTask(t);
}
export function deleteTask(id: string) {
  const gone = db.tasks.find((t) => t.id === id);
  if (gone) for (const fn of taskDeletedHooks) fn(gone);
  db.tasks = db.tasks.filter((t) => t.id !== id);
  fs.rmSync(path.join(EVENTS_DIR, `${id}.jsonl`), { force: true });
  fs.rmSync(notesDir(id), { recursive: true, force: true });
  seqs.delete(id);
  persist("tasks");
  broadcast("task_deleted", { id });
  for (const a of db.agents.filter((a) => a.taskId === id)) broadcast("agent_deleted", { id: a.id });
  db.agents = db.agents.filter((a) => a.taskId !== id);
  persist("agents");
}
export function saveRoutine(r: Routine) {
  r.updatedAt = now();
  if (!db.routines.includes(r)) db.routines.unshift(r);
  persist("routines");
  broadcast("routine", r);
  return r;
}
export function saveProject(p: Project) {
  if (!db.projects.includes(p)) db.projects.push(p);
  persist("projects");
  broadcast("project", projectOut(p));
  return p;
}
export function deleteProject(id: string) {
  db.projects = db.projects.filter((p) => p.id !== id);
  persist("projects");
  broadcast("project_deleted", { id });
  for (const s of db.schedules.filter((x) => x.projectId === id)) deleteSchedule(s.id); // its scheduled jobs go with it
}
/** Upsert a scheduled job (schedules.ts sets updatedAt on edits; a fire or new notes keep it). */
export function saveSchedule(s: Schedule) {
  if (!db.schedules.includes(s)) {
    const at = db.schedules.findIndex((x) => x.id === s.id);
    if (at >= 0) db.schedules[at] = s;
    else db.schedules.push(s);
  }
  persist("schedules");
  broadcast("schedule", s);
  return s;
}
export function deleteSchedule(id: string) {
  db.schedules = db.schedules.filter((s) => s.id !== id);
  persist("schedules");
  broadcast("schedule_deleted", { id });
}
export function saveCapability(c: Capability) {
  c.updatedAt = now();
  if (!db.capabilities.includes(c)) db.capabilities.push(c);
  persist("capabilities");
  broadcast("capability", c);
  configChanged();
  return c;
}
export function deleteCapability(id: string) {
  db.capabilities = db.capabilities.filter((c) => c.id !== id);
  persist("capabilities");
  broadcast("capability_deleted", { id });
  configChanged();
}
export function getCapability(id: string) {
  const c = db.capabilities.find((x) => x.id === id);
  if (!c) throw notFound("Capability");
  return c;
}
/**
 * The guard config for every tool call and script of the agents this server runs here (checkToolCall): db.guard plus the
 * server's secrets folder (util.secretsDir), when no rule covers it yet: DULL_SECRETS_DIR may point outside any creds/.
 */
export function agentGuard(dir = secretsDir()): GuardConfig {
  const g = db.guard;
  return isProtectedPath(normPath(dir), g) ? g : { ...g, protectedPaths: [...g.protectedPaths, dir.replace(/\\/g, "/")] };
}
export function setGuard(g: Partial<GuardConfig>) {
  Object.assign(db.guard, g);
  persist("guard");
  flush(); // the global hook reads guard.json on every tool call: write now
  broadcast("guard", db.guard);
  configChanged();
  return db.guard;
}
const loginHooks: ((login: LoginStatus) => void)[] = [];
/** Run after every check of the server's login, changed or not. */
export const onLogin = (fn: (login: LoginStatus) => void) => { loginHooks.push(fn); };
const sameLogin = (a: LoginStatus, b: LoginStatus) =>
  a.login === b.login && a.email === b.email && a.orgName === b.orgName && a.plan === b.plan && a.loginExpiresAt === b.loginExpiresAt &&
  a.error === b.error;
/** The server's login as just read (claudeLogin.ts): SSE "login" when anything but checkedAt changed. */
export function setLogin(next: LoginStatus): LoginStatus {
  const changed = !sameLogin(db.login, next);
  db.login = next;
  if (changed) broadcast("login", next);
  for (const fn of loginHooks) fn(next);
  return next;
}
const limitHooks: (() => void)[] = [];
/**
 * Run after a login's usage or status changed: the server's own here (setUsage, recordLoginRateLimit), an extension's
 * when it calls limitsChanged. agent.ts: tasks held by a plan limit may run now.
 */
export const onLimitsChanged = (fn: () => void) => { limitHooks.push(fn); };
export const limitsChanged = () => { for (const fn of limitHooks) fn(); };
function usageChanged() {
  persist("usage");
  broadcast("usage", db.usage);
  limitsChanged();
}
/** The server's own login's usage. */
export function setUsage(u: Partial<Usage>) {
  Object.assign(db.usage, u, { updatedAt: now() });
  usageChanged();
}
let rateLimitHook = () => {};
/** Run after every rate_limit_event of the server's own login (usage.ts refetches its plan meters, throttled). */
export const onRateLimit = (fn: () => void) => { rateLimitHook = fn; };
/** A rate_limit_event of the server's own login (db.usage): the latest-event fields and that event's window. */
export function recordLoginRateLimit(info: SDKRateLimitInfo) {
  Object.assign(db.usage, mergeRateLimit(db.usage, info, now()));
  usageChanged();
  rateLimitHook();
}

// ---------- task event log (JSONL per task) ----------
const seqs = new Map<string, number>();
const eventHooks: ((e: TaskEventEnvelope) => void)[] = [];
/** Run after every task event is logged (messages.ts turns thread rows into `message` / `conversation`). */
export const onEventAdded = (fn: (e: TaskEventEnvelope) => void) => { eventHooks.push(fn); };
const eventsFile = (taskId: string) => path.join(EVENTS_DIR, `${taskId}.jsonl`);

export function readEvents(taskId: string): TaskEventEnvelope[] {
  try { return jsonLines(fs.readFileSync(eventsFile(taskId), "utf8")); } catch { return []; }
}
/** The log's rows whose JSON line contains `needle` (or one of them): filtered before parsing, for reads of a few kinds in big logs. */
export function readEventsWith(taskId: string, needle: string | readonly string[]): TaskEventEnvelope[] {
  const needles = typeof needle === "string" ? [needle] : needle;
  try {
    return jsonLines(fs.readFileSync(eventsFile(taskId), "utf8"), (l) => !!l && needles.some((n) => l.includes(n)));
  } catch { return []; }
}

/**
 * d-0129, once (index.ts boot, before agent.recover resumes sessions): a task saved before Task.sessionCostUsd gets its cost
 * recomputed from its log (cost.ts costFromEvents; never lowered) and the total a resume continues from (the last segment's
 * last total; 0 without a session). The field is the marker. No saveTask: updatedAt orders the queue.
 */
export function recostTasks(): { checked: number; raised: number } {
  let checked = 0;
  let raised = 0;
  for (const t of db.tasks) {
    if (t.sessionCostUsd !== undefined) continue;
    const { costUsd, lastTotalUsd } = costFromEvents(readEventsWith(t.id, COST_ROW_NEEDLES));
    checked++;
    if (costUsd > t.costUsd) { t.costUsd = costUsd; raised++; }
    t.sessionCostUsd = t.sessionId ? lastTotalUsd : 0;
  }
  if (checked) persist("tasks");
  return { checked, raised };
}
export function addEvent(taskId: string, event: TaskEvent) {
  if (!seqs.has(taskId)) seqs.set(taskId, lastSeq(eventsFile(taskId)));
  const env: TaskEventEnvelope = { seq: seqs.get(taskId)! + 1, taskId, at: now(), event };
  seqs.set(taskId, env.seq);
  fs.appendFileSync(eventsFile(taskId), JSON.stringify(env) + "\n");
  broadcast("event", env);
  for (const fn of eventHooks) fn(env);
  return env;
}
