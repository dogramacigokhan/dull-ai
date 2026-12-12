// Who is working on what (AppState.agents, the `agent` SSE): each task's coordinator, derived from the task, and its
// sub-agents, from the SDK's task_started / task_progress / task_updated / task_notification system messages.
import type {
  SDKTaskNotificationMessage, SDKTaskProgressMessage, SDKTaskStartedMessage, SDKTaskUpdatedMessage,
} from "@anthropic-ai/claude-agent-sdk";
import type { AgentContext, AgentInfo, EffortLevel, ModelChoice, ModelRole, Settings, Task } from "../../shared/types.ts";
import { isScriptOnly } from "../../shared/params.ts";
import { db, persist, EFFORTS } from "./store.ts";
import { broadcast } from "./bus.ts";
import { clip, now, oneLine, summarizeTool } from "./util.ts";
import { currentState, stepTitle as titleOf } from "./steps.ts";
import { splitAwait } from "./integrations/manifest.ts";
import { getIntegration } from "./integrations/registry.ts";

export type TaskMessage = SDKTaskStartedMessage | SDKTaskProgressMessage | SDKTaskUpdatedMessage | SDKTaskNotificationMessage;
type Status = AgentInfo["status"];

export const coordinatorId = (taskId: string) => `task:${taskId}`;
/** sdkTaskId = the SDK's task_id of the sub-agent (also canUseTool's agentID inside it). */
export const subAgentId = (taskId: string, sdkTaskId: string) => `sub:${taskId}:${sdkTaskId}`;

const line = (s: string | null | undefined, n = 140) => (s?.trim() ? clip(oneLine(s), n) : undefined);
const FINAL: Status[] = ["done", "failed"];

/** The "Now" row text for a tool call: tool + summarized target, one line. */
export function nowText(name: string, input: unknown): string {
  const tool = name.startsWith("mcp__") ? name.split("__").slice(1).join(" ") : name;
  return clip(oneLine(`${tool} ${summarizeTool(name, input)}`), 140);
}

// ---------- pure mappings ----------
/** The coordinator's AgentInfo from its task and whether its process is live. */
export function coordinatorInfo(t: Task, alive: boolean, coordinator: ModelChoice): AgentInfo {
  const own = t.pending.find((p) => !p.agentId || p.agentId === coordinatorId(t.id));
  const status: Status =
    t.status === "done" ? "done" : t.status === "failed" ? "failed" : own ? "needs-you"
    : t.status === "running" || t.status === "waiting" ? "working" : alive ? "idle" : "asleep";
  const step = currentState(t.steps, ["active"]);
  const stepTitle = step && titleOf(t, step.stepId);
  const waits = (t.awaiting ?? []).map(splitAwait); // <id>_wait entries "<id>:<job>" (integrations/manifest.ts)
  const fleetOnly = !!waits.length && waits.every((w) => !!w);
  const names = [...new Set(waits.flatMap((w) => (w ? [getIntegration(w.id)?.name ?? w.id] : [])))];
  const working = t.awaiting?.length ? (fleetOnly ? `Waiting for ${names.join(", ")}` : "Waiting for another agent's reply") : stepTitle;
  const activity = line(status === "needs-you" ? own!.title : status === "working" ? working : status === "failed" ? t.error : undefined);
  const effort = t.effort ?? coordinator.effort;
  return {
    id: coordinatorId(t.id), taskId: t.id, role: "coordinator", name: "Coordinator",
    model: t.model || coordinator.model, ...(effort ? { effort } : {}), status,
    ...(activity ? { activity } : {}), startedAt: t.startedAt ?? t.createdAt,
  };
}

const ROLE_OF: Record<string, ModelRole> = { coder: "coding", researcher: "research", mechanic: "mechanical" };

/** Model shown for a sub-agent: the Agent call's own model/effort, else its definition's (coder/researcher/mechanic), else the coordinator's. */
export function subAgentModel(
  type: string | undefined, call: Record<string, unknown> | undefined, models: Settings["models"], coordinator: ModelChoice,
): ModelChoice {
  const def = (type && ROLE_OF[type] ? models[ROLE_OF[type]] : null) ?? coordinator;
  const model = typeof call?.model === "string" && call.model ? call.model : def.model;
  const effort = EFFORTS.includes(call?.effort as EffortLevel) ? (call!.effort as EffortLevel) : def.effort;
  return { model, ...(effort ? { effort } : {}) };
}

/** What a task_started needs besides the message. */
export interface SubAgentContext {
  taskId: string;
  at: string;
  choice: ModelChoice;
  /** AgentInfo id of the agent that spawned it. */
  parentId: string;
}

const SDK_STATUS: Record<string, Status> = { pending: "working", running: "working", paused: "idle", completed: "done", killed: "done", failed: "failed" };

/** Sub-agent after one SDK task_* message. null = not a tracked sub-agent (no task_started seen). */
export function subAgentUpdate(prev: AgentInfo | undefined, m: TaskMessage, ctx: SubAgentContext): AgentInfo | null {
  switch (m.subtype) {
    case "task_started": {
      const activity = line(m.description);
      if (prev) return { ...prev, status: "working", ...(activity ? { activity } : {}) }; // resumed: same task_id, new run
      const type = m.subagent_type || undefined;
      return {
        id: subAgentId(ctx.taskId, m.task_id), taskId: ctx.taskId, role: "subagent", name: type ?? "Sub-agent",
        ...(type ? { subagentType: type } : {}), model: ctx.choice.model, ...(ctx.choice.effort ? { effort: ctx.choice.effort } : {}),
        status: "working", ...(activity ? { activity } : {}), startedAt: ctx.at, parentId: ctx.parentId,
      };
    }
    case "task_progress": {
      if (!prev) return null;
      const status: Status = FINAL.includes(prev.status) || prev.status === "needs-you" ? prev.status : "working";
      const activity = line(m.summary);
      return { ...prev, status, ...(activity ? { activity } : {}), tokens: m.usage.total_tokens };
    }
    case "task_updated": {
      if (!prev) return null;
      const s = m.patch.status ? SDK_STATUS[m.patch.status] : undefined;
      const status: Status = !s ? prev.status : s === "working" && prev.status === "needs-you" ? "needs-you" : s;
      const activity = line(m.patch.error);
      return { ...prev, status, ...(activity ? { activity } : {}) };
    }
    case "task_notification": {
      if (!prev) return null;
      const activity = line(m.summary) ?? (m.status === "stopped" ? "Stopped" : prev.activity);
      return {
        ...prev, status: m.status === "failed" ? "failed" : "done", ...(activity ? { activity } : {}),
        ...(m.usage ? { tokens: m.usage.total_tokens } : {}),
      };
    }
  }
}

/**
 * `next` with statusSince: kept from `prev` while the status stays (absent if prev had none), `at` when the status
 * changes or the agent is new. The derivations above don't carry it; putAgent stamps every write with this.
 */
export function withStatusSince(prev: AgentInfo | undefined, next: AgentInfo, at: string): AgentInfo {
  const { statusSince: _, ...rest } = next;
  if (prev && prev.status === next.status) return prev.statusSince ? { ...rest, statusSince: prev.statusSince } : rest;
  return { ...rest, statusSince: at };
}

/** A sub-agent's status given whether one of the task's pending requests is its own. */
export const withPending = (s: Status, asking: boolean): Status =>
  asking && (s === "working" || s === "idle") ? "needs-you" : !asking && s === "needs-you" ? "working" : s;

// ---------- registry (db.agents, persisted; `agent` SSE) ----------
const THROTTLE_MS = 2000;
const sentAt = new Map<string, number>();
const timers = new Map<string, NodeJS.Timeout>();

export const getAgent = (id: string) => db.agents.find((a) => a.id === id);

const savedHooks: ((a: AgentInfo) => void)[] = [];
/** Run after every AgentInfo change (dullAgent.ts: a sub-agent finishing can free a pending server restart). */
export const onAgentSaved = (fn: (a: AgentInfo) => void) => { savedHooks.push(fn); };

/** Store an AgentInfo and emit `agent` when it changed: status and approval card (pending) changes at once, activity/tokens at most every 2s. */
export function putAgent(next: AgentInfo) {
  const i = db.agents.findIndex((x) => x.id === next.id);
  const prev = i >= 0 ? db.agents[i] : undefined;
  const a = withStatusSince(prev, next, now());
  if (prev && JSON.stringify(prev) === JSON.stringify(a)) return;
  if (i >= 0) db.agents[i] = a;
  else db.agents.push(a);
  persist("agents");
  for (const fn of savedHooks) fn(a);
  const urgent = !prev || prev.status !== a.status || JSON.stringify(prev.pending ?? []) !== JSON.stringify(a.pending ?? []);
  const wait = urgent ? 0 : (sentAt.get(a.id) ?? 0) + THROTTLE_MS - Date.now();
  if (wait <= 0) emit(a.id);
  else if (!timers.has(a.id)) timers.set(a.id, setTimeout(() => emit(a.id), wait).unref());
}

function emit(id: string) {
  const timer = timers.get(id);
  if (timer) { clearTimeout(timer); timers.delete(id); }
  const a = getAgent(id);
  if (!a) return;
  sentAt.set(id, Date.now());
  broadcast("agent", a);
}

/** Set (or clear, null) an agent's context window use (coordinators, the Dull agent); throttled like activity. */
export function setContext(id: string, context: AgentContext | null) {
  const a = getAgent(id);
  if (!a) return;
  const { context: _, ...rest } = a;
  putAgent(context ? { ...rest, context } : rest);
}

/**
 * After every task save: refresh the coordinator, and its sub-agents' needs-you from Task.pending. A build running scripts
 * with no agent (isScriptOnly, no session opening) has no coordinator: it is dropped (agent_deleted) until one opens.
 */
export function syncTask(t: Task, alive: boolean) {
  if (!t.startedAt) return; // never ran: no coordinator yet
  if (isScriptOnly(t) && !alive) return dropAgent(coordinatorId(t.id));
  const context = getAgent(coordinatorId(t.id))?.context; // not derived from the task: carried over
  putAgent({ ...coordinatorInfo(t, alive, db.settings.models.coordinator), ...(context ? { context } : {}) });
  const asking = new Set(t.pending.map((p) => p.agentId));
  for (const a of db.agents) {
    if (a.taskId !== t.id || a.role !== "subagent") continue;
    const status = withPending(a.status, asking.has(a.id));
    if (status !== a.status) putAgent({ ...a, status });
  }
}

function dropAgent(id: string) {
  const i = db.agents.findIndex((a) => a.id === id);
  if (i < 0) return;
  db.agents.splice(i, 1);
  persist("agents");
  clearTimeout(timers.get(id));
  timers.delete(id);
  sentAt.delete(id);
  broadcast("agent_deleted", { id });
}

/** Whether any of the task's sub-agents is still working or waiting on the owner. */
export const subAgentsBusy = (taskId: string) =>
  db.agents.some((a) => a.taskId === taskId && a.role === "subagent" && (a.status === "working" || a.status === "needs-you"));

/** A coordinator's process closed (taskId) or the server restarted (all): sub-agents still running have no process now. */
export function settleSubAgents(taskId?: string) {
  for (const a of db.agents)
    if (a.role === "subagent" && (!taskId || a.taskId === taskId) && !FINAL.includes(a.status) && a.status !== "asleep")
      putAgent({ ...a, status: "asleep" });
}

/** On boot: drop agents of deleted tasks, rebuild coordinators from tasks (no process is live), settle sub-agents. */
export function syncAll() {
  const ids = new Set(db.tasks.map((t) => t.id));
  db.agents = db.agents.filter((a) => !a.taskId || ids.has(a.taskId));
  persist("agents");
  for (const t of db.tasks) syncTask(t, false);
  settleSubAgents();
}
