import type { AgentInfo, PendingRequest, StepState, Task } from "@shared/types";
import { isScriptOnly } from "@shared/params";
import { parentId } from "@shared/routineTree";

/** The task needs the owner: an approval / question / plan is pending, or it stopped for review (open/failed steps, or no "task" done report). */
export const needsYou = (task: Task) =>
  task.pending.length > 0 || task.status === "waiting" || task.status === "review";

/**
 * Paused with nothing to answer and not for a server restart: the coordinator ended its turn with steps still open (one
 * may be reported waiting on the owner). It waits for the owner's instructions; a message carries it on.
 */
export const isPlainPause = (task: Task) =>
  task.status === "paused" && !task.pausedFor && task.pending.length === 0;

/** The task's agent is (or will be) working: running, waiting on the owner, or queued. */
export const isLive = (task: Task) =>
  task.status === "running" || task.status === "waiting" || task.status === "queued";

/** The task has a description to show: text or files (callers skip the empty frame around TaskDescription). */
export const hasDescription = (task: Pick<Task, "description" | "attachments">) =>
  task.description.trim() !== "" || !!task.attachments?.length;

/** The task has integration work to show (IntegrationBlock): jobs it sent, a usage report, or it ended without one. */
export const hasIntegrationWork = (
  task: Pick<Task, "fleet" | "integrationReports" | "integrationReportMissing">,
) =>
  Boolean(
    task.fleet?.length ||
    Object.keys(task.integrationReports ?? {}).length ||
    Object.keys(task.integrationReportMissing ?? {}).length,
  );

// ---------- steps and summaries (task rows, graph, tree, needs-you cards) ----------

/** The owner may ask the coordinator to refresh the steps: started, not done, and not a build no agent touched. */
export const canRefreshSteps = (task: Task) =>
  Boolean(task.startedAt) && task.status !== "done" && task.status !== "draft" && !isScriptOnly(task);

/** Review / done tasks show a one-line summary instead of step lines (DESIGN §4 rule 6); paused ones keep them. */
export const showsStepLines = (task: Task) => task.status !== "review" && task.status !== "done";

/**
 * A task's top-level step states: a nested routine's steps ("s2.s1") sit under their parent ("s2"); a state whose
 * parent isn't in the list counts as top level.
 */
export function topLevelSteps(steps: readonly StepState[]): StepState[] {
  const ids = new Set(steps.map((s) => s.stepId));
  return steps.filter((s) => {
    const parent = parentId(s.stepId);
    return !parent || !ids.has(parent);
  });
}

/** Step states that are current work: not archived (StepState.archivedAt, the "Earlier work" row). */
export const unarchived = (steps: readonly StepState[]): StepState[] => steps.filter((s) => !s.archivedAt);

/** Archived top-level steps: what the "Earlier work (N steps)" row holds. */
export const archivedCount = (task: Pick<Task, "steps">) =>
  topLevelSteps(task.steps).filter((s) => s.archivedAt).length;

/**
 * Current top-level steps: its top-level StepStates that aren't archived once it has any (0 when all are archived),
 * else the routine snapshot's steps.
 */
export const stepCount = (task: Pick<Task, "steps" | "routine">) =>
  task.steps.length > 0 ? unarchived(topLevelSteps(task.steps)).length : (task.routine?.steps.length ?? 0);

/** Lines StepLines draws: the current steps, plus one "Earlier work" line when some are archived. */
export const stepLineCount = (task: Pick<Task, "steps" | "routine">) =>
  stepCount(task) + (archivedCount(task) > 0 ? 1 : 0);

/** Done (or skipped) current top-level steps out of all current ones, for the tree's ring and "2/5". */
export function stepProgress(task: Pick<Task, "steps" | "routine">): { done: number; total: number } {
  const total = stepCount(task);
  const done = unarchived(topLevelSteps(task.steps)).filter(
    (s) => s.status === "done" || s.status === "skipped",
  ).length;
  return { done: Math.min(done, total), total };
}

/**
 * The steps bar's "3/5": the step at work (done + 1) while a current top-level step is active, waiting or failed, else
 * the done count (between steps; 5/5 once all are done). Rings and rows keep stepProgress's done count.
 */
export function stepPosition(task: Pick<Task, "steps" | "routine">): { at: number; total: number } {
  const { done, total } = stepProgress(task);
  const going = unarchived(topLevelSteps(task.steps)).some(
    (s) => s.status === "active" || s.status === "waiting" || s.status === "failed",
  );
  return { at: going ? Math.min(done + 1, total) : done, total };
}

/** The one-line summary of a finished turn: the latest report's first bullet, else the last assistant text. */
export function summaryLine(task: Task): string {
  return task.reports.at(-1)?.bullets[0] ?? task.lastText.split("\n")[0] ?? "";
}

// ---------- needs you (dashboard cards, the Needs-you tray) ----------

export type NeedsItem =
  | { key: string; kind: "request"; task: Task; request: PendingRequest }
  /** Waiting without a request the dashboard can answer (the task chat shows why). */
  | { key: string; kind: "waiting"; task: Task }
  /** A plain pause (isPlainPause): waits for the owner's instructions; the card only opens the task chat. */
  | { key: string; kind: "paused"; task: Task }
  | { key: string; kind: "review"; task: Task };

const newestFirst = (a: Task, b: Task) =>
  Date.parse(b.finishedAt ?? b.updatedAt) - Date.parse(a.finishedAt ?? a.updatedAt);

/**
 * One card per pending request (oldest first), then tasks waiting without one, then plain pauses and reviews (each
 * newest first).
 */
export function needsItems(tasks: Task[]): NeedsItem[] {
  const requests = tasks
    .flatMap((task) => task.pending.map((request) => ({ task, request })))
    .toSorted((a, b) => Date.parse(a.request.createdAt) - Date.parse(b.request.createdAt))
    .map(({ task, request }): NeedsItem => ({ key: `req:${request.id}`, kind: "request", task, request }));
  const waiting = tasks
    .filter((t) => t.status === "waiting" && t.pending.length === 0)
    .map((task): NeedsItem => ({ key: `wait:${task.id}`, kind: "waiting", task }));
  const paused = tasks
    .filter(isPlainPause)
    .toSorted(newestFirst)
    .map((task): NeedsItem => ({ key: `paused:${task.id}`, kind: "paused", task }));
  const reviews = tasks
    .filter((t) => t.status === "review" && t.pending.length === 0)
    .toSorted(newestFirst)
    .map((task): NeedsItem => ({ key: `review:${task.id}`, kind: "review", task }));
  return [...requests, ...waiting, ...paused, ...reviews];
}

/**
 * What a Needs-you tray shows: the task's needs-you items, oldest request first ("waiting" without a request only
 * links to the task chat, so it isn't one). The task chat and the task panel show all of them (the chat drops a plain
 * pause: it ends with its own paused line), a Tasks row only the requests; a sub-agent's thread passes its id
 * (`asker`) and shows only the requests it asked.
 */
export function trayItems(task: Task, asker?: string): NeedsItem[] {
  const items = needsItems([task]).filter((i) => i.kind !== "waiting");
  return asker ? items.filter((i) => i.kind === "request" && i.request.agentId === asker) : items;
}

/** The sub-agent that asks (a coordinator's own requests have no name: the screen or card names its task). */
export function askerName(item: NeedsItem, agents: readonly AgentInfo[]): string | undefined {
  const asker = item.kind === "request" ? item.request.agentId : undefined;
  return asker?.startsWith("sub:") ? agents.find((a) => a.id === asker)?.name : undefined;
}

/** The first lines of a plan (markdown) for the needs-you card: headings, bullets and numbers stripped. */
export function planLines(plan: string | undefined, max = 5): { lines: string[]; total: number } {
  const all = (plan ?? "")
    .split("\n")
    .map((l) => l.replace(/^\s*(#{1,6}\s+|[-*+]\s+|\d+[.)]\s+|>\s*)/, "").trim())
    .filter((l) => l !== "" && !/^(-{3,}|`{3})/.test(l));
  return { lines: all.slice(0, max), total: all.length };
}
