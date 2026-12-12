// Pure functions that apply one server-sent event to cached query data. lib/sse.ts calls them inside
// queryClient.setQueryData updaters. They never mutate their input, and they return `undefined` for a
// cache that doesn't exist yet (so nobody gets a log cache they didn't open).
import type {
  AppState,
  MachineSample,
  SseEventMap,
  SseEventName,
  SystemHistory,
  SystemSample,
  TaskEventEnvelope,
  ThreadEntry,
} from "@shared/types";
import { LOCAL_ID, sortMachines } from "./machines";

/** Every SSE event the server sends (a Record, so a new event in shared/types.ts fails the typecheck here). */
const SSE_EVENT_SET: Record<SseEventName, true> = {
  task: true,
  task_deleted: true,
  event: true,
  delta: true,
  routine: true,
  routine_deleted: true,
  project: true,
  project_deleted: true,
  machine: true,
  machine_deleted: true,
  usage: true,
  settings: true,
  capability: true,
  capability_deleted: true,
  schedule: true,
  schedule_deleted: true,
  guard: true,
  guard_block: true,
  models: true,
  report: true,
  agent: true,
  agent_deleted: true,
  conversation: true,
  message: true,
  brief: true,
  system: true,
  machine_system: true,
  integration: true,
  ext: true,
  login: true,
  ping: true,
};
export const SSE_EVENTS = Object.keys(SSE_EVENT_SET) as SseEventName[];

// ---------- list helpers ----------

/** Replace the item with the same key in place, or insert it (at the start or the end). */
export function upsert<T>(list: T[], item: T, key: (x: T) => string, insertAt: "start" | "end"): T[] {
  const k = key(item);
  const i = list.findIndex((x) => key(x) === k);
  if (i >= 0) return list.with(i, item);
  return insertAt === "start" ? [item, ...list] : [...list, item];
}

/** Drop the item with this key; the same array when there is none. */
export function removeKey<T>(list: T[], k: string, key: (x: T) => string): T[] {
  return list.some((x) => key(x) === k) ? list.filter((x) => key(x) !== k) : list;
}

const byId = (x: { id: string }) => x.id;
const byAgent = (x: { agentId: string }) => x.agentId;

// ---------- AppState ----------

/** Swap one collection; the same state object when it didn't change. */
function withList<K extends keyof AppState>(s: AppState, key: K, next: AppState[K]): AppState {
  return next === s[key] ? s : { ...s, [key]: next };
}

/** The server keeps the last 100 guard blocks (server/src/guardBlocks.ts). */
const MAX_GUARD_BLOCKS = 100;

type StatePatches = { [K in SseEventName]?: (state: AppState, data: SseEventMap[K]) => AppState };

/** Server order: tasks and routines newest first (the server unshifts); the rest are appended. */
const statePatches = {
  task: (s, task) => ({ ...s, tasks: upsert(s.tasks, task, byId, "start") }),
  task_deleted: (s, { id }) => withList(s, "tasks", removeKey(s.tasks, id, byId)),
  routine: (s, routine) => ({ ...s, routines: upsert(s.routines, routine, byId, "start") }),
  routine_deleted: (s, { id }) => withList(s, "routines", removeKey(s.routines, id, byId)),
  project: (s, project) => ({ ...s, projects: upsert(s.projects, project, byId, "end") }),
  project_deleted: (s, { id }) => withList(s, "projects", removeKey(s.projects, id, byId)),
  // This PC first, the rest by name (a rename re-sorts). Older servers send no machines: start from none.
  machine: (s, machine) => ({ ...s, machines: sortMachines(upsert(s.machines ?? [], machine, byId, "end")) }),
  machine_deleted: (s, { id }) =>
    s.machines && id !== LOCAL_ID ? withList(s, "machines", removeKey(s.machines, id, byId)) : s,
  capability: (s, cap) => ({ ...s, capabilities: upsert(s.capabilities, cap, byId, "end") }),
  capability_deleted: (s, { id }) => withList(s, "capabilities", removeKey(s.capabilities, id, byId)),
  // Pages sort them (by project, then name). Older servers send no schedules: start from none.
  schedule: (s, schedule) => ({ ...s, schedules: upsert(s.schedules ?? [], schedule, byId, "end") }),
  schedule_deleted: (s, { id }) =>
    s.schedules ? withList(s, "schedules", removeKey(s.schedules, id, byId)) : s,
  agent: (s, agent) => ({ ...s, agents: upsert(s.agents, agent, byId, "end") }),
  agent_deleted: (s, { id }) => {
    // A deleted task's agents leave Messages too (the server sends one agent_deleted per agent).
    const next = withList(s, "agents", removeKey(s.agents, id, byId));
    return withList(next, "conversations", removeKey(next.conversations, id, byAgent));
  },
  conversation: (s, conv) => ({ ...s, conversations: upsert(s.conversations, conv, byAgent, "start") }),
  usage: (s, usage) => ({ ...s, usage }),
  login: (s, login) => ({ ...s, login }),
  settings: (s, settings) => ({ ...s, settings }),
  guard: (s, guard) => ({ ...s, guard }),
  guard_block: (s, block) => ({ ...s, guardBlocks: [block, ...s.guardBlocks].slice(0, MAX_GUARD_BLOCKS) }),
  models: (s, models) => ({ ...s, models }),
  // One extension's state (docs/EXTENSIONS.md); the others stay. Older servers send no ext.
  ext: (s, { id, data }) => ({ ...s, ext: { ...s.ext, [id]: data } }),
  report: (s, { taskId, report }) => {
    // The task snapshot that follows carries the report too; this keeps the order of the two irrelevant.
    const i = s.tasks.findIndex((t) => t.id === taskId);
    const task = s.tasks[i];
    if (!task || task.reports.some((r) => r.at === report.at && r.stepId === report.stepId)) return s;
    return { ...s, tasks: s.tasks.with(i, { ...task, reports: [...task.reports, report] }) };
  },
} satisfies StatePatches;

export type StateEventName = keyof typeof statePatches;

export const isStateEvent = (name: string): name is StateEventName => name in statePatches;

/** Apply one AppState event; returns the same object when nothing changed. */
export function patchState<K extends StateEventName>(
  state: AppState,
  name: K,
  data: SseEventMap[K],
): AppState {
  const patch = statePatches[name] as (s: AppState, d: SseEventMap[K]) => AppState;
  return patch(state, data);
}

// ---------- per-view caches ----------

/** Client-side cap for task logs and threads (oldest dropped). */
export const MAX_LOG = 2000;

function appendBySeq<T extends { seq: number }>(list: T[] | undefined, entry: T): T[] | undefined {
  if (!list) return undefined;
  if (list.some((e) => e.seq === entry.seq)) return list;
  const late = entry.seq < (list.at(-1)?.seq ?? -Infinity);
  const next = late ? [...list, entry].toSorted((a, b) => a.seq - b.seq) : [...list, entry];
  return next.length > MAX_LOG ? next.slice(next.length - MAX_LOG) : next;
}

/** SSE "event" → qk.taskEvents(taskId), only when that log is open. */
export const appendTaskEvent = (list: TaskEventEnvelope[] | undefined, env: TaskEventEnvelope) =>
  appendBySeq(list, env);

/** SSE "message" → qk.thread(agentId), only when that thread is open. */
export const appendThreadEntry = (list: ThreadEntry[] | undefined, entry: ThreadEntry) =>
  appendBySeq(list, entry);

/** SSE "delta" → qk.taskLive(taskId): the streaming text of the current turn, only when someone shows it. */
export const appendDelta = (live: string | undefined, text: string) =>
  live === undefined ? undefined : live + text;

/** A persisted assistant text or a turn result ends the streamed text, so the live buffer resets. */
export const endsLiveText = (env: TaskEventEnvelope) =>
  env.event.kind === "text" || env.event.kind === "result";

/** The 10-minute window the dashboard's System rows keep (GET /api/system?range=10m). */
const WINDOW_MS = 10 * 60_000;

/** A time series with `sample` appended and everything older than the window dropped; null when it isn't newer. */
function appendWindow<T extends { at: string }>(list: readonly T[], sample: T, windowMs: number): T[] | null {
  const at = Date.parse(sample.at);
  const last = list.at(-1);
  if (last && Date.parse(last.at) >= at) return null;
  const from = at - windowMs;
  return [...list.filter((s) => Date.parse(s.at) > from), sample];
}

/** SSE "system" → the open 10-minute history: append and keep only the window. */
export function appendSample(
  history: SystemHistory | undefined,
  sample: SystemSample,
  windowMs = WINDOW_MS,
): SystemHistory | undefined {
  if (!history) return undefined;
  const samples = appendWindow(history.samples, sample, windowMs);
  return samples ? { ...history, samples } : history;
}

/** SSE "machine_system" → the open 10-minute history's `machines[machineId]` (a paired machine's stats): append, keep the window. */
export function appendMachineSample(
  history: SystemHistory | undefined,
  machineId: string,
  sample: MachineSample,
  windowMs = WINDOW_MS,
): SystemHistory | undefined {
  if (!history) return undefined;
  const list = appendWindow(history.machines?.[machineId] ?? [], sample, windowMs);
  return list ? { ...history, machines: { ...history.machines, [machineId]: list } } : history;
}
