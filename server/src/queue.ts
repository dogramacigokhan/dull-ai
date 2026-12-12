// "May this task run now?" (pure): Dull's queue (Dull's self-started tasks, one at a time per computer), exclusive
// projects (per computer), the task's machine (docs/MACHINES.md: online, not revoked, not waiting for a runner update),
// its Claude login under its plan limit (this PC's, or a paired machine's own, d-0132; planLimit.ts), Settings.maxParallel ("Tasks working at once",
// per machine) and a pending server restart (restart.ts). agent.ts queues
// a task when it may not and pumps the queue (oldest first) whenever a slot, a project or a machine frees up.
import type { Project, Task } from "../../shared/types.ts";
import { taskMachine } from "../../shared/folders.ts";
import { LOCAL_MACHINE } from "../../shared/runner.ts";
import { whenText } from "./util.ts";
import { waitDetail } from "./planLimit.ts";

/** Why a machine can't take work now (machines.ts machineGate). */
export interface MachineGate {
  name: string;
  why: "offline" | "revoked" | "update needed";
}
/** machineId -> null when it can take work (this PC always can). */
export type GateFn = (machineId: string) => MachineGate | null;
const allOnline: GateFn = () => null;

/**
 * Why a task waits for a Claude login at its plan limit (agent.ts builds it): this PC's, or on a paired machine that
 * machine's own (planLimit.ts machineWait, d-0132). Task.limitWait keeps it while the task is queued.
 */
export interface PlanGate {
  /** Whose limit it is, as the wait line names it ("Held by Mac's usage limit"); null = "the usage limit". */
  name: string | null;
  /** ISO: the earliest the login is back; null = unknown. */
  resetsAt: string | null;
  /** How often the limit check reads the login's meters (limitCheck.ts); null = it can't. */
  checkEveryMs: number | null;
  /** d-0132: the paired machine whose own login is at its limit (Machine.limit). */
  machineId?: string;
  /** An extension's own key for the login it waits for (TaskLimitWait.loginKey; the core only compares it). */
  loginKey?: string;
}
/** task -> null when it needn't wait for a Claude login (builds without a session never do). */
export type PlanGateFn = (t: Task) => PlanGate | null;
const noPlanWait: PlanGateFn = () => null;
/** A hold of the task itself that comes before every other rule (agent.ts: a migration's notes still carrying). */
export type HeldFn = (t: Task) => Blocker | null;
const notHeld: HeldFn = () => null;

/**
 * Why a task has to wait: its schedule, an earlier task in Dull's queue (line), another task holds its exclusive project
 * (or its project, for a task in Dull's queue), its machine can't take work, its Claude login is at its plan limit, the
 * working-tasks limit of its machine is reached, or a server restart is pending.
 */
export type Blocker =
  | { kind: "time"; at: string }
  | { kind: "after"; task: Task | undefined }
  | { kind: "line"; task: Task }
  | { kind: "project"; task: Task }
  | { kind: "machine"; machine: MachineGate }
  | ({ kind: "plan" } & PlanGate)
  | { kind: "limit"; working: number; max: number }
  | { kind: "restart" }
  /** A landed migration's notes are on their way from `from` (the source computer's name; notesCarry.ts carrying). */
  | { kind: "notes"; from: string };

/**
 * What wants to run: "start" = a new task (or an auto-resume of a queued one), gated by the exclusive project, its
 * machine, its login's plan limit and the limit; "message" = a message to a started task (the owner's or another agent's):
 * never held by the limit, only by another task in its exclusive project, its machine or its login's plan limit.
 */
export type RunKind = "start" | "message";

/** A task that holds its (exclusive) project: its agent turn is in progress or blocked on the owner (not "paused": its turn ended). */
export const isActive = (t: Task) => t.status === "running" || t.status === "waiting";

/** A task that holds Dull's queue: active, or started and not finished (paused, or queued again; owner, 2026-11-24). */
export const holdsDullQueue = (t: Task): boolean =>
  isActive(t) || (!!t.startedAt && (t.status === "paused" || t.status === "queued"));

/** The task works in its own git worktree (made, or made when it starts: Task.worktree), not in its project's checkout. */
export const inOwnWorktree = (t: Pick<Task, "worktree" | "worktreeAt" | "worktreeRemoved">): boolean =>
  !!t.worktreeAt || (!!t.worktree && !t.worktreeRemoved);

/**
 * The owner's start of a Dull task runs at once (owner, 2026-12-02: "Deliberate starts should always start in parallel"),
 * so it must not share Dull's checkout with another Dull task: the started Dull task on this PC that works in that checkout
 * (holdsDullQueue, not in its own worktree) when `t` would begin there too (never started, on Dull's project, on this PC,
 * no worktree of its own). agent.ts begin then gives `t` its own worktree. undefined = the checkout is free for it.
 */
export function dullCheckoutHolder(t: Task, tasks: Task[], selfProjectId: string | null): Task | undefined {
  if (selfProjectId === null || t.projectId !== selfProjectId || t.startedAt || inOwnWorktree(t) || taskMachine(t) !== LOCAL_MACHINE) return undefined;
  return tasks.find((x) =>
    x.id !== t.id && x.projectId === selfProjectId && taskMachine(x) === LOCAL_MACHINE && holdsDullQueue(x) && !inOwnWorktree(x));
}

/**
 * A task that counts toward the limit: working = turn in progress or background sub-agents (status running), not blocked
 * on the owner (no pending request; a detached question card blocks no tool call) and not waiting for another agent's
 * reply (Task.awaiting). Idle, asleep, needs-you, paused and waiting-for-reply tasks hold no slot.
 */
export const isWorking = (t: Task) => t.status === "running" && !blockedOnOwner(t) && !t.awaiting?.length;

/**
 * The owner paused it (POST /api/tasks/:id/pause, d-0133): a soft Stop that leaves it paused. Like a stopped task, nothing
 * of Dull's own (an extension's pending move, a boot, the held messages) carries it on; a message does.
 */
export const pausedByOwner = (t: Pick<Task, "status" | "pausedFor">) => t.status === "paused" && t.pausedFor === "owner";

/** A tool call waits on the owner: an open request that isn't a detached question card (PendingRequest.detached). */
export const blockedOnOwner = (t: Pick<Task, "pending">) => t.pending.some((p) => !p.detached);

/** startAfter: the task it waits for has finished in a way that lets it start (done, or ready for review). */
export const afterDone = (a: Pick<Task, "status"> | undefined) => !!a && (a.status === "done" || a.status === "review");

/**
 * Why a task waiting for another (startAfter) can never start: that one failed, was stopped (or taken off the queue: draft
 * again) or deleted. null while it may still get there.
 */
export function afterBroken(a: Pick<Task, "status"> | undefined): "failed" | "was stopped" | "was deleted" | null {
  if (!a) return "was deleted";
  return a.status === "failed" ? "failed" : a.status === "stopped" || a.status === "draft" ? "was stopped" : null;
}

/**
 * Why `t` can't run now, or null when it may. A task that hasn't started waits first for its schedule (Task.startAt in the
 * future, Task.startAfter not done or ready for review; owner, 2026-11-18). Then Dull's queue, for a start of a task that
 * never began and started by itself (autoQueuedAt; owner, 2026-11-23): it waits in line behind the owner's starts waiting
 * there, then behind an earlier auto-started one (each not waiting for its own schedule), and doesn't begin while another
 * task of its project and computer holds the queue (holdsDullQueue). The owner's own starts on Dull's project
 * (selfProjectId) run at once beside them (owner, 2026-12-02; dullCheckoutHolder gives them their own worktree), except on
 * a paired machine, where a worktree can't be made: there they wait for the holder as before (owner, 2026-11-24).
 * Messages to started tasks aren't held by it.
 * Its machine = Task.machineId (shared/folders.ts taskMachine). An exclusive
 * project is held per computer: by another active task of it on the same one (each computer has its own folder and its own
 * app, e.g. its own Unity Editor). maxParallel 0 = no limit; it counts the working tasks on `t`'s machine only (owner, 2026-11-14). restartPending: a coordinator asked for a server restart (restart.ts), so starts wait until after
 * it (the queue doesn't keep the restart from finding a quiet moment).
 */
export function blockerFor(
  t: Task, tasks: Task[], projects: Project[], maxParallel: number, kind: RunKind = "start", restartPending = false, gate: GateFn = allOnline,
  nowMs = Date.now(), planGate: PlanGateFn = noPlanWait, selfProjectId: string | null = null, held: HeldFn = notHeld,
): Blocker | null {
  const hold = held(t);
  if (hold) return hold;
  const schedule = scheduleBlocker(t, tasks, nowMs);
  if (schedule) return schedule;
  const others = tasks.filter((x) => x.id !== t.id);
  const project = projects.find((p) => p.id === t.projectId);
  const machineId = taskMachine(t);
  const ownerOnDullElsewhere = selfProjectId !== null && t.projectId === selfProjectId && machineId !== LOCAL_MACHINE;
  if (kind === "start" && !t.startedAt && (t.autoQueuedAt || ownerOnDullElsewhere)) {
    const mine = others.filter((x) => x.projectId === t.projectId && taskMachine(x) === machineId);
    if (t.autoQueuedAt) {
      const waits = (x: Task) => x.status === "queued" && !x.startedAt && !scheduleBlocker(x, tasks, nowMs);
      const owner = mine.filter((x) => waits(x) && !x.autoQueuedAt).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
      if (owner) return { kind: "line", task: owner };
      const ahead = mine
        .filter((x) => waits(x) && !!x.autoQueuedAt && x.autoQueuedAt < t.autoQueuedAt!)
        .sort((a, b) => b.autoQueuedAt!.localeCompare(a.autoQueuedAt!))[0];
      if (ahead) return { kind: "line", task: ahead };
    }
    const busy = mine.find(holdsDullQueue);
    if (busy) return { kind: "project", task: busy };
  }
  const holder = project?.exclusive
    ? others.find((x) => x.projectId === project.id && isActive(x) && taskMachine(x) === machineId) : undefined;
  if (holder) return { kind: "project", task: holder };
  const machine = gate(machineId);
  if (machine) return { kind: "machine", machine };
  const plan = planGate(t);
  if (plan) return { kind: "plan", ...plan };
  if (kind === "message") return null;
  if (restartPending) return { kind: "restart" };
  if (maxParallel <= 0) return null;
  const working = others.filter((x) => isWorking(x) && taskMachine(x) === machineId).length;
  return working >= maxParallel ? { kind: "limit", working, max: maxParallel } : null;
}

/** A task that hasn't started waits for its schedule first: Task.startAt in the future, Task.startAfter not done or ready for review. */
function scheduleBlocker(t: Task, tasks: Task[], nowMs: number): Blocker | null {
  if (t.startedAt) return null;
  if (t.startAt && Date.parse(t.startAt) > nowMs) return { kind: "time", at: t.startAt };
  if (!t.startAfter) return null;
  const after = tasks.find((x) => x.id === t.startAfter);
  return afterDone(after) ? null : { kind: "after", task: after };
}

/** The queued task to start next: the oldest queued one that may run now (a blocked one doesn't hold up the others). */
export function nextQueued(
  tasks: Task[], projects: Project[], maxParallel: number, restartPending = false, gate: GateFn = allOnline, nowMs = Date.now(),
  planGate: PlanGateFn = noPlanWait, selfProjectId: string | null = null, held: HeldFn = notHeld,
): Task | null {
  if (restartPending) return null;
  return tasks
    .filter((t) => t.status === "queued")
    .sort((a, b) => a.updatedAt.localeCompare(b.updatedAt))
    .find((t) => !blockerFor(t, tasks, projects, maxParallel, "start", false, gate, nowMs, planGate, selfProjectId, held)) ?? null;
}

/** The status row shown when a task is queued. */
export function queuedDetail(b: Blocker, projectName: string, nowMs = Date.now()): string {
  if (b.kind === "time") {
    const when = whenText(b.at, nowMs);
    return `Starts ${/^\d/.test(when) ? "at " : ""}${when}.`;
  }
  if (b.kind === "after") return `Starts when "${b.task?.title ?? "the task it waits for"}" is done or ready for review.`;
  if (b.kind === "line") return `In ${projectName}'s queue after "${b.task.title}".`;
  if (b.kind === "notes") return `Bringing its notes over from ${b.from}.`;
  const state = b.kind === "project" && (b.task.status === "paused" || b.task.status === "queued") ? ` (${b.task.status})` : "";
  return b.kind === "project" ? `Waiting for "${b.task.title}"${state} to finish in ${projectName}.`
    : b.kind === "machine" ? `Waiting for ${b.machine.name} (${b.machine.why}).`
    : b.kind === "plan" ? waitDetail(b.name, b.resetsAt, nowMs, b.checkEveryMs)
    : b.kind === "restart" ? "Waiting for the server restart."
    : `Waiting for a free slot (${b.working} working, max ${b.max}).`;
}
