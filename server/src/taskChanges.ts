// The Dull agent's edits and deletes of tasks that never ran (owner, 2026-11-24: "Just do the changes for Dull tasks without
// even asking a question. For the rest, just ask a question by putting the task back to Draft state."): a draft, or a
// queued task on Dull's own project; another project's queued task goes back to a draft first (move_to_draft), and the
// Dull agent asks the owner. Anything that started stays as it is. Tools in dullAgent.ts.
import type { Task } from "../../shared/types.ts";
import { taskRef } from "../../shared/taskRef.ts";
import { withProjectPrefix } from "../../shared/projects.ts";

/** Nothing of it ran: no session, no start, no step that moved. */
export const neverRan = (t: Task) => !t.sessionId && !t.startedAt && t.steps.every((s) => s.status === "pending" && !s.startedAt);

const name = (t: Task) => `"${t.title}" (${taskRef(t.num)})`;

/** Why `t` can't go back to a draft, or null: only a queued task that never ran. */
export function unqueueError(t: Task): string | null {
  if (t.status === "queued" && neverRan(t) && !t.build) return null;
  if (t.status === "draft") return `${name(t)} is a draft already.`;
  return `${name(t)} ${t.status === "queued" ? (t.build ? "is a build" : "already started") : `is ${state(t)}`}: only a queued task ` +
    "that never started goes back to a draft.";
}

/**
 * Why the Dull agent can't edit or delete `t`, or null: a draft or (self: on Dull's own project) a queued task, that never
 * ran. Another project's queued task goes back to a draft first.
 */
export function changeError(t: Task, self: boolean): string | null {
  const waiting = t.status === "draft" || t.status === "queued";
  if (waiting && neverRan(t)) {
    if (t.status === "draft" || self) return null;
    return `${name(t)} is queued on another project: take it back to a draft first (move_to_draft), then ask the owner ` +
      "about the change and make it once they answer.";
  }
  return `${name(t)} ${waiting ? "already started (it has a session or a step that ran)" : `is ${state(t)}`}: only a task ` +
    "that never started can be edited or deleted. A started task stays as it is: message its coordinator instead (message_agent).";
}

const state = (t: Task) => (t.status === "review" ? "ready for review" : t.status);

export interface TaskTextEdit { title?: string; description?: string }

/**
 * The title and description `t` gets from `e`, or throws Error with the reason (an empty title, nothing that changes). A
 * queued task keeps its project's "<name>: " prefix, the way a draft gets it when it starts (builds get none).
 */
export function editedText(t: Task, e: TaskTextEdit, projectName: string | null): { title: string; description: string } {
  let title = t.title;
  if (e.title !== undefined) {
    title = e.title.trim();
    if (!title) throw new Error("title can't be empty.");
    if (t.status !== "draft" && projectName && !t.build) title = withProjectPrefix(title, projectName);
  }
  const description = e.description !== undefined ? e.description.trim() : t.description;
  if (title === t.title && description === t.description) throw new Error(`Nothing to change on ${name(t)}: give a new title or description.`);
  return { title, description };
}
