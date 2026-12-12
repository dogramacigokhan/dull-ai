// Pure Tasks-page logic (no React): which group a task sits in, the filtered + grouped list, the project
// chip counts and the one-line notes a row shows. Unit-tested in model.test.ts.
import type { PendingRequest, Task } from "@shared/types";
import type { Tone } from "@/components/status";

/** Groups in page order (PRODUCT §4 Tasks). Paused, drafts and stopped tasks get their own quiet groups. */
export type TaskGroupId =
  "needs" | "running" | "queued" | "paused" | "review" | "failed" | "stopped" | "draft" | "done";

export interface TaskGroup {
  id: TaskGroupId;
  title: string;
  /** Count badge tone. */
  tone: Tone;
  tasks: Task[];
  /** Starts collapsed (Done this week). */
  collapsed: boolean;
}

const GROUPS: readonly { id: TaskGroupId; title: string; tone: Tone }[] = [
  { id: "needs", title: "Needs you", tone: "amber" },
  { id: "running", title: "Running", tone: "accent" },
  { id: "queued", title: "Queued", tone: "neutral" },
  { id: "paused", title: "Paused", tone: "neutral" },
  { id: "review", title: "Review", tone: "green" },
  { id: "failed", title: "Failed", tone: "red" },
  { id: "stopped", title: "Stopped", tone: "neutral" },
  { id: "draft", title: "Drafts", tone: "neutral" },
  { id: "done", title: "Done this week", tone: "neutral" },
];

const WEEK_MS = 7 * 24 * 60 * 60_000;

/** A pending request wins over the status: a running task with a sub-agent's approval needs the owner. */
export function taskGroup(task: Task): TaskGroupId {
  if (task.pending.length > 0 || task.status === "waiting") return "needs";
  return task.status === "draft" ? "draft" : task.status;
}

/** Where a task links to: drafts go back to picking their routine, everything else to its chat. */
export const taskHref = (task: Pick<Task, "id" | "status">) =>
  task.status === "draft"
    ? `/tasks/${encodeURIComponent(task.id)}/routine`
    : `/messages/${encodeURIComponent(`task:${task.id}`)}`;

const endedAt = (task: Task) => task.finishedAt ?? task.updatedAt;

/** Done tasks older than a week leave the page (a search still finds them). */
function listed(task: Task, now: Date, searching: boolean): boolean {
  if (task.status !== "done" || searching) return true;
  return now.getTime() - Date.parse(endedAt(task)) <= WEEK_MS;
}

/** Case-insensitive match on title and description; every word must appear. */
export function matchesQuery(task: Task, query: string): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const text = `${task.title}\n${task.description}`.toLowerCase();
  return words.every((w) => text.includes(w));
}

const oldestPending = (task: Task) => task.pending[0]?.createdAt ?? task.updatedAt;

/** Within a group: what waits longest on the owner first; everything else newest first. */
function sortGroup(id: TaskGroupId, tasks: Task[]): Task[] {
  if (id === "needs") return tasks.toSorted((a, b) => oldestPending(a).localeCompare(oldestPending(b)));
  if (id === "review" || id === "done" || id === "failed" || id === "stopped")
    return tasks.toSorted((a, b) => endedAt(b).localeCompare(endedAt(a)));
  return tasks.toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export interface TaskFilter {
  /** null = all projects. */
  projectId: string | null;
  query: string;
}

/** The page's groups (empty ones left out), filtered by project and search. */
export function groupTasks(tasks: readonly Task[], filter: TaskFilter, now: Date): TaskGroup[] {
  const searching = filter.query.trim() !== "";
  const shown = tasks.filter(
    (t) =>
      listed(t, now, searching) &&
      (filter.projectId === null || t.projectId === filter.projectId) &&
      matchesQuery(t, filter.query),
  );
  return GROUPS.flatMap((g) => {
    const mine = shown.filter((t) => taskGroup(t) === g.id);
    if (mine.length === 0) return [];
    const title = g.id === "done" && searching ? "Done" : g.title;
    return [{ ...g, title, tasks: sortGroup(g.id, mine), collapsed: g.id === "done" && !searching }];
  });
}

/** Project chip counts over the listed tasks (search ignored, so the chips stay put while typing). */
export function projectCounts(
  tasks: readonly Task[],
  now: Date,
): { all: number; byProject: Map<string, number> } {
  const byProject = new Map<string, number>();
  let all = 0;
  for (const t of tasks) {
    if (!listed(t, now, false)) continue;
    all++;
    if (t.projectId) byProject.set(t.projectId, (byProject.get(t.projectId) ?? 0) + 1);
  }
  return { all, byProject };
}

const firstLine = (text: string) => text.trim().split("\n")[0]?.trim() ?? "";

const REQUEST_LABEL = { approval: "Approval", question: "Question", plan: "Plan" } as const;

/** A question request in one line: the headers of several questions ("ATT · Unlimited"), else the first line. */
function questionNote(request: PendingRequest): string {
  const questions = request.questions ?? [];
  const headers = questions.map((q) => q.header.trim()).filter(Boolean);
  if (questions.length > 1 && headers.length > 0) return headers.join(" · ");
  return firstLine(questions[0]?.question ?? "") || request.title;
}

/**
 * The row's one-line note (mock .task-note): what the owner must answer, why it failed, what a queued task waits for
 * (`schedule` = the time or task it waits for, lib/schedule.ts; `wait` = "Waiting for Mac" / "Held by the usage limit ·
 * resets 17:00", lib/planLimit queuedWaitLine; else the server's Task.queuedWhy), that a paused task waits for a server restart
 * or for the owner's instructions, or the latest one-line summary (DESIGN §7: review/done rows show it instead of step lines).
 * `plain` = the running task's tool-call line or the error line (not markdown).
 */
export function taskNote(
  task: Task,
  wait: string | null = null,
  schedule: string | null = null,
): { label?: string; text: string; plain?: boolean } | null {
  const request = task.pending[0];
  if (request) {
    const text = request.kind === "question" ? questionNote(request) : request.summary || request.title;
    return { label: REQUEST_LABEL[request.kind], text };
  }
  if (task.status === "failed")
    return { label: "Failed", text: firstLine(task.error ?? "") || "The run errored", plain: true };
  if (task.status === "queued") return { text: schedule ?? wait ?? task.queuedWhy ?? "Waiting in the queue" };
  if (task.status === "running" && task.now) return { text: task.now.text, plain: true };
  const summary = task.reports.at(-1)?.bullets[0] ?? firstLine(task.lastText);
  if (task.status === "paused") {
    const label =
      task.pausedFor === "restart"
        ? "Waiting for restart"
        : task.pausedFor === "owner"
          ? "Paused by you"
          : "Waiting for your instructions";
    return summary ? { label, text: summary } : { text: label };
  }
  return summary ? { text: summary } : null;
}
