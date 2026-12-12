// Display lookups shared by the graph and the tree (the task panel's are in features/task-panel; a fleet job's state
// line is in components/labels.ts).
import type { ProjectKind, Task } from "@shared/types";
import { REQUEST_KIND } from "@/components/labels";
import { taskLabel } from "@/components/status";
import { ago, durationBetween } from "@/lib/format";

export const KIND_LABEL = {
  unity: "Unity",
  "react-native": "Expo",
  web: "Web",
  "js-game": "JS game",
  other: "Other",
} as const satisfies Record<ProjectKind, string>;

/** The quiet line under a task: "queued" or "21m" (a finished turn's duration); empty while it works. */
export function taskFootText(task: Task): string {
  if (task.status === "queued") return "queued";
  if ((task.status === "review" || task.status === "done") && task.startedAt && task.finishedAt)
    return durationBetween(task.startedAt, task.finishedAt);
  return "";
}

/**
 * The tree row's sub line: "Approval · 3m ago", "Running", "Ready for review · 21m", "Waiting for Mac" / "Held by
 * the usage limit · resets 17:00" (`wait`: lib/planLimit queuedWaitLine), "Waiting for restart".
 */
export function taskSubline(task: Task, now: Date, wait: string | null = null): string {
  const request = task.pending[0];
  if (request) return `${REQUEST_KIND[request.kind]} · ${ago(request.createdAt, now)}`;
  const foot = taskFootText(task);
  switch (task.status) {
    case "review":
      return foot ? `Ready for review · ${foot}` : "Ready for review";
    case "failed":
      return task.error ? `Failed · ${task.error.split("\n")[0]}` : "Failed";
    case "queued":
      return wait ?? "Queued";
    default:
      return foot ? `${taskLabel(task)} · ${foot}` : taskLabel(task);
  }
}
