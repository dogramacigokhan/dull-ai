// Pure dashboard logic (no React): which tasks the dashboard shows, grouped by project with their
// sub-agents, integration jobs and the computers working on them; the LiveGraph layout (columns: computers →
// projects → tasks → sub-agents and fleet jobs); each computer's load (hub nodes, System rows) (the Needs-you list
// and the step helpers live in lib/tasks.ts, plan usage in lib/usage.ts). Unit-tested in model.test.ts.
import { machineWorking, taskMachine } from "@shared/folders";
import { isScriptOnly } from "@shared/params";
import type { AgentInfo, FleetJob, FleetStep, Machine, ModelOption, Project, Task } from "@shared/types";
import { LOCAL_ID } from "@/lib/machines";
import { isLive, showsStepLines, stepLineCount } from "@/lib/tasks";

// ---------- what the dashboard shows ----------

/** Look of a node or edge: needs = waiting on the owner. */
export type LiveTone = "needs" | "running" | "failed" | "review" | "queued" | "idle" | "done";

/** Most urgent first (project order, task order, a project's own tone). */
const RANK: Record<LiveTone, number> = {
  needs: 0,
  running: 1,
  failed: 2,
  review: 3,
  queued: 4,
  idle: 5,
  done: 6,
};

export function taskTone(task: Task): LiveTone {
  if (task.pending.length > 0 || task.status === "waiting") return "needs";
  switch (task.status) {
    case "running":
      return "running";
    case "queued":
      return "queued";
    case "review":
      return "review";
    case "failed":
      return "failed";
    case "done":
      return "done";
    default:
      return "idle"; // paused, draft, stopped
  }
}

export function agentTone(agent: AgentInfo): LiveTone {
  switch (agent.status) {
    case "working":
      return "running";
    case "needs-you":
      return "needs";
    case "done":
      return "done";
    case "failed":
      return "failed";
    default:
      return "idle"; // idle, asleep
  }
}

/** Failed / stopped tasks stay on the dashboard this long after their last change. */
export const RECENT_MS = 24 * 60 * 60_000;

/** Live and paused work, anything waiting on the owner, recent failures or stops. Done and draft tasks stay off. */
export function onDashboard(task: Task, now: Date): boolean {
  if (isLive(task) || task.status === "paused" || task.status === "review" || task.pending.length > 0)
    return true;
  if (task.status === "failed" || task.status === "stopped")
    return now.getTime() - Date.parse(task.updatedAt) < RECENT_MS;
  return false;
}

/** Sub-agents drawn per task; the rest are counted. */
export const MAX_AGENTS = 4;

const AGENT_ORDER: Record<AgentInfo["status"], number> = {
  "needs-you": 0,
  working: 1,
  idle: 2,
  asleep: 3,
  failed: 4,
  done: 5,
};

/** A task's sub-agents to draw: open ones first (newest first); finished ones only while the task is live. */
export function taskSubAgents(task: Task, agents: AgentInfo[]): { shown: AgentInfo[]; hidden: number } {
  const live = isLive(task);
  const mine = agents
    .filter((a) => a.role === "subagent" && a.taskId === task.id)
    .filter((a) => live || (a.status !== "done" && a.status !== "failed"))
    .toSorted(
      (a, b) =>
        AGENT_ORDER[a.status] - AGENT_ORDER[b.status] || Date.parse(b.startedAt) - Date.parse(a.startedAt),
    );
  return { shown: mine.slice(0, MAX_AGENTS), hidden: Math.max(0, mine.length - MAX_AGENTS) };
}

/** Integration jobs drawn per task; the rest are counted. */
export const MAX_FLEET = 4;

/** Unknown states ("other", or ones an integration adds) sort after review and count as unfinished. */
const FLEET_ORDER: Record<string, number> = { doing: 0, waiting: 1, open: 2, review: 3, done: 5, dropped: 6 };
const fleetRank = (job: FleetJob) => FLEET_ORDER[job.state] ?? 4;

export const fleetFinished = (job: FleetJob) => job.state === "done" || job.state === "dropped";

/** A task's fleet jobs to draw: unfinished ones first (newest first); finished ones only while the task is live. */
export function taskFleet(task: Task): { shown: FleetJob[]; hidden: number } {
  const live = isLive(task);
  const jobs = (task.fleet ?? [])
    .filter((j) => live || !fleetFinished(j))
    .toSorted((a, b) => fleetRank(a) - fleetRank(b) || Date.parse(b.sentAt) - Date.parse(a.sentAt));
  return { shown: jobs.slice(0, MAX_FLEET), hidden: Math.max(0, jobs.length - MAX_FLEET) };
}

export function fleetTone(job: FleetJob): LiveTone {
  switch (job.state) {
    case "open":
      return "queued";
    case "doing":
      return "running";
    case "review":
      return "review";
    case "done":
    case "dropped":
      return "done";
    default:
      return "idle"; // waiting, unknown states
  }
}

/** A job's steps: done = passed or skipped; current = the first running, else the last past todo, else the first. */
export function fleetProgress(job: FleetJob): {
  done: number;
  total: number;
  current: FleetStep | undefined;
} {
  const steps = job.steps ?? [];
  return {
    done: steps.filter((s) => s.status === "passed" || s.status === "skipped").length,
    total: steps.length,
    current:
      steps.find((s) => s.status === "running") ?? steps.findLast((s) => s.status !== "todo") ?? steps[0],
  };
}

export interface LiveTask {
  task: Task;
  tone: LiveTone;
  /** Absent before the task starts and on a build no agent touched (isScriptOnly: scripts only). */
  coordinator: AgentInfo | undefined;
  agents: AgentInfo[];
  /** Sub-agents not drawn (over MAX_AGENTS). */
  hiddenAgents: number;
  /** Integration jobs to draw (taskFleet); empty without Task.fleet. */
  fleet: FleetJob[];
  /** Fleet jobs not drawn (over MAX_FLEET). */
  hiddenFleet: number;
}

/** A computer working on a project: its machine id ("local" = this PC) and the most urgent tone of its tasks there. */
export interface LiveMachine {
  id: string;
  tone: LiveTone;
}

export interface LiveProject {
  /** Project id, or null for tasks without a project. */
  id: string | null;
  project: Project | null;
  name: string;
  tone: LiveTone;
  tasks: LiveTask[];
  /** The computers its dashboard tasks run on: this PC first, then the paired machines in the app's order. */
  machines: LiveMachine[];
}

export interface LiveGroups {
  /** Projects with dashboard tasks, most urgent first. */
  active: LiveProject[];
  /** Projects with nothing on the dashboard, by name (the tree's "idle" line; the graph leaves them out). */
  idle: Project[];
}

const byStart = (t: Task) => Date.parse(t.startedAt ?? t.createdAt);

const mostUrgent = (tones: readonly LiveTone[]) =>
  tones.reduce<LiveTone>((best, t) => (RANK[t] < RANK[best] ? t : best), "idle");

/** The computers a group's tasks run on: this PC first, then in `machineOrder` (unknown ids last). */
function groupMachines(items: readonly LiveTask[], machineOrder: readonly string[]): LiveMachine[] {
  const rank = (id: string) => {
    if (id === LOCAL_ID) return -1;
    const i = machineOrder.indexOf(id);
    return i < 0 ? machineOrder.length : i;
  };
  const ids = [...new Set(items.map((i) => taskMachine(i.task)))].toSorted(
    (a, b) => rank(a) - rank(b) || a.localeCompare(b),
  );
  return ids.map((id) => ({
    id,
    tone: mostUrgent(items.filter((i) => taskMachine(i.task) === id).map((i) => i.tone)),
  }));
}

/**
 * Projects → their dashboard tasks → sub-agents, in the order the graph and the tree draw them, each with the
 * computers working on it. `machineOrder` = the app's machine ids (lib/machines machinesOf order).
 */
export function groupLive(
  projects: Project[],
  tasks: Task[],
  agents: AgentInfo[],
  now: Date,
  machineOrder: readonly string[] = [],
): LiveGroups {
  const shownTasks = tasks.filter((t) => onDashboard(t, now));
  const known = new Set(projects.map((p) => p.id));
  const keyOf = (t: Task) => (t.projectId && known.has(t.projectId) ? t.projectId : null);

  const liveTask = (task: Task): LiveTask => {
    const { shown, hidden } = taskSubAgents(task, agents);
    const fleet = taskFleet(task);
    return {
      task,
      tone: taskTone(task),
      coordinator: isScriptOnly(task) ? undefined : agents.find((a) => a.id === `task:${task.id}`),
      agents: shown,
      hiddenAgents: hidden,
      fleet: fleet.shown,
      hiddenFleet: fleet.hidden,
    };
  };
  const group = (id: string | null, project: Project | null, name: string): LiveProject | null => {
    const mine = shownTasks
      .filter((t) => keyOf(t) === id)
      .map(liveTask)
      .toSorted((a, b) => RANK[a.tone] - RANK[b.tone] || byStart(a.task) - byStart(b.task));
    if (mine.length === 0) return null;
    const tone = mostUrgent(mine.map((t) => t.tone));
    return { id, project, name, tone, tasks: mine, machines: groupMachines(mine, machineOrder) };
  };

  const active = [...projects.map((p) => group(p.id, p, p.name)), group(null, null, "No project")].filter(
    (g): g is LiveProject => g !== null,
  );
  active.sort((a, b) => RANK[a.tone] - RANK[b.tone] || a.name.localeCompare(b.name));

  const activeIds = new Set(active.map((g) => g.id));
  const idle = projects.filter((p) => !activeIds.has(p.id)).toSorted((a, b) => a.name.localeCompare(b.name));
  return { active, idle };
}

// ---------- graph layout ----------

export type GraphNodeType = "hub" | "machine" | "project" | "task" | "agent" | "fleet";

/**
 * Column x and node box sizes (px at zoom 1), as in the mock's graph. Paired machines stack under the hub; fleet jobs
 * go in the agent column under the task's sub-agents.
 */
export const COLUMN = { hub: 0, project: 310, task: 556, agent: 926 } as const;
export const NODE_W = { hub: 200, project: 176, task: 300, agent: 180, fleet: 240 } as const;
/** This PC's hub and every paired machine's node (GraphNodes gives both this min-height). */
export const HUB_H = 186;
export const PROJECT_H = 60;
export const AGENT_H = 44;
export const FLEET_H = 68;
/** Between stacked computers: room for the PC → machine edge. */
export const MACHINE_GAP = 56;
const AGENT_GAP = 10;
const TASK_GAP = 24;
const GROUP_GAP = 40;

/**
 * Estimated task node height (the graph measures the real one; this only spaces the column): padding,
 * title (two lines when long), step lines (19px each, an "Earlier work" line included) or the one-line summary,
 * an extension's notice line (`notice`: its taskParts says so), a plan-limit hold's lines (up to three beside Resume now)
 * and the status foot.
 */
export function taskNodeHeight(task: Task, notice = false): number {
  const title = task.title.length > 24 ? 40 : 20;
  const lines = showsStepLines(task) ? stepLineCount(task) : 0;
  const body = lines > 0 ? lines * 19 + 10 : showsStepLines(task) ? 0 : 28;
  const noticeLine = notice ? 28 : 0;
  const limitWait = task.status === "queued" && task.limitWait ? 52 : 0;
  return 24 + title + 10 + body + noticeLine + limitWait + 24;
}

/** The task's sub-agents stacked over its fleet jobs. */
const sideHeight = ({ agents, fleet }: LiveTask) => {
  const n = agents.length + fleet.length;
  return n === 0 ? 0 : agents.length * AGENT_H + fleet.length * FLEET_H + (n - 1) * AGENT_GAP;
};

export type LayoutNode =
  | { id: string; type: "hub"; x: number; y: number }
  | { id: string; type: "machine"; x: number; y: number; machineId: string }
  | { id: string; type: "project"; x: number; y: number; group: LiveProject }
  | { id: string; type: "task"; x: number; y: number; item: LiveTask }
  | { id: string; type: "agent"; x: number; y: number; agent: AgentInfo }
  | { id: string; type: "fleet"; x: number; y: number; job: FleetJob; taskId: string };

/** Handle ids (GraphNodes): the hub's "right" (to projects) and "bottom" (to machines); a machine's "top" and "right". */
export type HandleId = "right" | "bottom" | "top";

export interface LayoutEdge {
  id: string;
  source: string;
  target: string;
  sourceHandle?: HandleId;
  targetHandle?: HandleId;
  tone: LiveTone;
  /** Work flows on it (a running task, a working agent or computer): the edge animates. */
  live: boolean;
}

export interface GraphLayout {
  nodes: LayoutNode[];
  edges: LayoutEdge[];
  width: number;
  height: number;
}

/** This PC is the hub; a paired machine is "machine:<id>". */
export const machineNodeId = (machineId: string) => (machineId === LOCAL_ID ? "hub" : `machine:${machineId}`);
export const projectNodeId = (id: string | null) => `project:${id ?? "none"}`;
export const taskNodeId = (taskId: string) => `task:${taskId}`;
export const agentNodeId = (agentId: string) => `agent:${agentId}`;
export const fleetNodeId = (taskId: string, jobId: string) => `fleet:${taskId}:${jobId}`;

const edge = (
  source: string,
  target: string,
  tone: LiveTone,
  handles: Pick<LayoutEdge, "sourceHandle" | "targetHandle"> = {},
): LayoutEdge => ({
  id: `${source}->${target}`,
  source,
  target,
  ...handles,
  tone,
  live: tone === "running",
});

/**
 * The computers column, top to bottom: this PC, then each paired machine that isn't revoked, in the app's order (a
 * revoked or unknown one only while dashboard tasks run on it, so every project edge has its source).
 */
export function columnMachines(
  groups: LiveGroups,
  machines: readonly Pick<Machine, "id" | "status">[],
): string[] {
  const used = new Set(groups.active.flatMap((g) => g.machines.map((m) => m.id)));
  const paired = machines
    .filter((m) => m.id !== LOCAL_ID && (m.status !== "revoked" || used.has(m.id)))
    .map((m) => m.id);
  const unknown = [...used].filter((id) => id !== LOCAL_ID && !paired.includes(id));
  return [LOCAL_ID, ...paired, ...unknown];
}

/**
 * Columns left to right. Computers: this PC's hub with the paired machines stacked under it and an edge from the
 * PC to each (it drives them; live while that machine works). Projects: only those with dashboard tasks, with an
 * edge from each computer working on them. Each task gets a block as tall as its node or its stacked sub-agents and
 * fleet jobs; a project is centred on its tasks; the computers' stack and the rest are centred on each other. Stable
 * ids, so the canvas keeps its nodes across SSE updates. `noticed`: the ids of the tasks an extension shows a notice
 * line on (taskNodeHeight).
 */
export function layoutGraph(
  groups: LiveGroups,
  machines: readonly Pick<Machine, "id" | "status">[] = [],
  noticed: readonly string[] = [],
): GraphLayout {
  const content: LayoutNode[] = [];
  const edges: LayoutEdge[] = [];
  let y = 0;
  let hasAgents = false;
  let hasFleet = false;

  for (const group of groups.active) {
    const top = y;
    const projectId = projectNodeId(group.id);
    for (const item of group.tasks) {
      const taskH = taskNodeHeight(item.task, noticed.includes(item.task.id));
      const sideH = sideHeight(item);
      const blockH = Math.max(taskH, sideH);
      const taskId = taskNodeId(item.task.id);
      content.push({ id: taskId, type: "task", x: COLUMN.task, y: y + (blockH - taskH) / 2, item });
      edges.push(edge(projectId, taskId, item.tone));
      let sideY = y + (blockH - sideH) / 2;
      for (const agent of item.agents) {
        const agentId = agentNodeId(agent.id);
        content.push({ id: agentId, type: "agent", x: COLUMN.agent, y: sideY, agent });
        edges.push(edge(taskId, agentId, agentTone(agent)));
        sideY += AGENT_H + AGENT_GAP;
        hasAgents = true;
      }
      for (const job of item.fleet) {
        const jobId = fleetNodeId(item.task.id, job.id);
        content.push({ id: jobId, type: "fleet", x: COLUMN.agent, y: sideY, job, taskId: item.task.id });
        edges.push(edge(taskId, jobId, fleetTone(job)));
        sideY += FLEET_H + AGENT_GAP;
        hasFleet = true;
      }
      y += blockH + TASK_GAP;
    }
    const bottom = y - TASK_GAP;
    content.push({
      id: projectId,
      type: "project",
      x: COLUMN.project,
      y: (top + bottom) / 2 - PROJECT_H / 2,
      group,
    });
    for (const m of group.machines)
      edges.push(edge(machineNodeId(m.id), projectId, m.tone, { sourceHandle: "right" }));
    y = bottom + GROUP_GAP;
  }

  const column = columnMachines(groups, machines);
  const contentH = groups.active.length ? y - GROUP_GAP : 0;
  const stackH = column.length * HUB_H + (column.length - 1) * MACHINE_GAP;
  const height = Math.max(contentH, stackH);
  const shift = (height - contentH) / 2;
  const stackTop = (height - stackH) / 2;

  const computers = column.map((machineId, i): LayoutNode => {
    const at = { x: COLUMN.hub, y: stackTop + i * (HUB_H + MACHINE_GAP) };
    return machineId === LOCAL_ID
      ? { id: "hub", type: "hub", ...at }
      : { id: machineNodeId(machineId), type: "machine", ...at, machineId };
  });
  // The PC drives every paired machine. Running tasks are always on the dashboard, so its tasks tell who works.
  const tasks = groups.active.flatMap((g) => g.tasks.map((t) => t.task));
  for (const machineId of column.slice(1)) {
    const tone = machineWorking(machineId, tasks) ? "running" : "idle";
    edges.push(edge("hub", machineNodeId(machineId), tone, { sourceHandle: "bottom", targetHandle: "top" }));
  }

  const sideW = Math.max(hasAgents ? NODE_W.agent : 0, hasFleet ? NODE_W.fleet : 0);
  const width = sideW ? COLUMN.agent + sideW : groups.active.length ? COLUMN.task + NODE_W.task : NODE_W.hub;
  return {
    nodes: [...computers, ...content.map((n) => (shift ? { ...n, y: n.y + shift } : n))],
    edges,
    width,
    height,
  };
}

// ---------- each computer's load (hub nodes, System rows) ----------

/** Agents with a process (idle = awake between turns), as the hub and the System rows count them. */
const isAwake = (a: AgentInfo) => a.status === "working" || a.status === "needs-you" || a.status === "idle";

export interface MachineLoad {
  /** Awake agents of the tasks on that computer (this PC also counts the Dull agent). */
  agents: number;
  coordinators: number;
  sub: number;
  /** Tasks queued for that computer. */
  queued: number;
  /** A task on it is running (shared/folders.ts machineWorking). */
  working: boolean;
}

/** One computer's agents, queue and whether it works. An agent whose task the app no longer has counts on this PC. */
export function machineLoad(
  machineId: string,
  tasks: readonly Task[],
  agents: readonly AgentInfo[],
): MachineLoad {
  const machineOf = new Map(tasks.map((t) => [t.id, taskMachine(t)]));
  const where = (a: AgentInfo) => (a.taskId && machineOf.get(a.taskId)) || LOCAL_ID;
  const mine = agents.filter((a) => isAwake(a) && where(a) === machineId);
  return {
    agents: mine.length,
    coordinators: mine.filter((a) => a.role === "coordinator").length,
    sub: mine.filter((a) => a.role === "subagent").length,
    queued: tasks.filter((t) => t.status === "queued" && taskMachine(t) === machineId).length,
    working: machineWorking(machineId, tasks),
  };
}

// ---------- labels ----------

/** "Opus 5.5" from the model list when known, else the alias capitalised ("opus" → "Opus"). */
export function modelLabel(model: string, options: ModelOption[]): string {
  const known = options.find((o) => o.value === model)?.label;
  if (known) return known;
  return model ? model[0]!.toUpperCase() + model.slice(1) : "";
}
