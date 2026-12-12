// The task ⋯ menu's controls (task panel footer, task chat header; d-0133). Pure rules, no React: each control acts at
// once through the API, and none asks a model for anything (Resume / Retry send the coordinator "Continue").
import { isScriptOnly } from "@shared/params";
import type { Task } from "@shared/types";

export type Control =
  "pause" | "resume" | "retry" | "markDone" | "moveToDraft" | "stop" | "removeFromQueue" | "delete";

/** These go last, after a separator. */
export const DESTRUCTIVE: ReadonlySet<Control> = new Set(["stop", "removeFromQueue", "delete"]);

/** Keeps the controls a rule switched on (`false` = off), in order. */
const on = (...controls: (Control | false)[]) => controls.filter((c): c is Control => c !== false);

/**
 * What the task's ⋯ menu offers, in display order (the destructive ones last). Pause / Resume / Retry need an agent, so
 * a build no agent touched (isScriptOnly) has none; a task paused for a server restart has no Resume (the restart wakes
 * it); a build can't move back to draft.
 */
export function taskControls(
  task: Pick<Task, "status" | "pausedFor" | "build" | "sessionId" | "turns">,
): Control[] {
  const agent = !isScriptOnly(task);
  switch (task.status) {
    case "running":
    case "waiting":
      return on(agent && "pause", "stop");
    case "queued":
      return ["removeFromQueue"];
    case "paused":
      return on(agent && task.pausedFor !== "restart" && "resume", "markDone", "stop", "delete");
    case "review":
      return ["markDone", "delete"];
    case "failed":
      return on(agent && "retry", "markDone", "delete");
    case "stopped":
      return on(agent && "resume", "markDone", !task.build && "moveToDraft", "delete");
    case "done":
      return ["delete"];
    case "draft":
      return [];
  }
}
