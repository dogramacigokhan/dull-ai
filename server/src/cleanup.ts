// Task worktree cleanup (owner, 2026-11-21; PRODUCT §20): when the server removes a task's worktree by itself, and what
// the coordinator is told. Pure: agent.ts does it (worktree.ts removeWorktree, on the one git chain).
import path from "node:path";
import type { Task, TaskStatus, TaskWorktree } from "../../shared/types.ts";
import { envVar } from "./legacy.ts";

/** How long a done task keeps its "auto" worktree before it goes (owner: 12 h; a message reopens it). DULL_WORKTREE_SETTLE_MS for e2e. */
export function settleMs(env: Record<string, string | undefined> = process.env): number {
  const v = envVar("WORKTREE_SETTLE_MS", env)?.trim();
  return v && Number(v) >= 0 ? Number(v) : 12 * 60 * 60_000;
}

/** Time left of a done task's settle, counted from when it last finished (each follow-up sets that again), so a restart keeps it. */
export const settleDelay = (finishedAt: string | null, nowMs: number, ms = settleMs()) =>
  finishedAt ? Math.max(0, Date.parse(finishedAt) + ms - nowMs) : ms;

/** The settle fired while something still worked: try again this much later. */
export const settleRetryMs = (ms = settleMs()) => Math.min(ms, 60_000);

/**
 * What finished the task: done = its status became done (after the settle); stopped = Force stop; cancelled = a started task
 * removed from the queue; deleted = the task is gone. A plain Stop, paused, review, failed or waiting finish nothing.
 */
export type CleanupTrigger = "done" | "stopped" | "cancelled" | "deleted";

/** The server removes this worktree by itself on that trigger: an "auto" one on any, any one on delete. Its safety checks still apply. */
export const removesItself = (wt: TaskWorktree | undefined, trigger: CleanupTrigger): wt is TaskWorktree =>
  !!wt && (trigger === "deleted" || wt.cleanup === "auto");

/** A stop that finishes the task: a started task removed from the queue, or Force stop. A plain Stop is an interrupt (resumable). */
export const stopTrigger = (status: TaskStatus, started: boolean, hard: boolean): CleanupTrigger | null =>
  status === "queued" ? (started ? "cancelled" : null) : hard ? "stopped" : null;

/** A done task with an "auto" worktree: its settle timer runs. */
export const settles = (t: Pick<Task, "status" | "worktreeAt">) => t.status === "done" && t.worktreeAt?.cleanup === "auto";

/** What agent.ts knows of the task when its settle fires. */
export interface SettleView {
  /** The coordinator's turn is in progress, background sub-agents or scripts run, or autopilot holds it. */
  busy: boolean;
  /** A removal or a session move runs already. */
  cleaning: boolean;
}

/** The task's live session still works, or will: a turn, background sub-agents, or input no turn took yet (a turn starts on it). */
export const sessionBusy = (l: { turnActive: boolean; background: ReadonlySet<unknown>; inputs: readonly unknown[] } | undefined) =>
  !!l && (l.turnActive || l.background.size > 0 || l.inputs.length > 0);

/** The settle fired: remove now, try again after another settle (something still works), or drop it (no longer due). */
export function settleAction(t: Pick<Task, "status" | "worktreeAt">, v: SettleView): "remove" | "later" | "drop" {
  if (!settles(t) || v.cleaning) return "drop";
  return v.busy ? "later" : "remove";
}

/** The coordinator hasn't been told yet that its worktree was removed (it is told once, on its next session's first message). */
export const removedNoteDue = (t: Pick<Task, "worktreeAt" | "worktreeRemoved">) => !!t.worktreeRemoved && !t.worktreeRemoved.told && !t.worktreeAt;

const where = (worktreePath: string) => `.claude/worktrees/${path.basename(worktreePath)}`;

const askRule = (subject: string) =>
  `${subject} is not removed by itself: before you finish, ask the owner with AskUserQuestion whether to remove it, and on ` +
  "yes call mcp__dull__remove_worktree.";

/** After a removal: the coordinator's follow-up rule (the hidden note's text, and the prompt's Working folder section). */
export const removedNote = (r: NonNullable<Task["worktreeRemoved"]>, folder: string) =>
  `Your worktree ${where(r.path)} (branch ${r.branch}) was removed when the task finished. You are in the main checkout now: ` +
  `${folder}. Decide from the request: for code changes call mcp__dull__new_worktree first (base: a pushed branch to continue ` +
  `it, e.g. origin/feature/x); for a question or nothing to change, no worktree. ${askRule("A worktree you make now")}`;

/** The prompt's line on what happens to the task's worktree. */
export const cleanupLine = (wt: TaskWorktree) =>
  wt.cleanup === "auto"
    ? "When the task finishes (12 hours after it is done, at once when force-stopped or cancelled), Dull removes this worktree " +
      "and its branch, unless something in it is uncommitted or on no remote: then it is kept."
    : askRule("This worktree");

/** While the session moves into a new worktree: every tool but Dull's own is refused. */
export const MOVING_DENIAL = "Your session is moving into the worktree: end your turn now.";

/** new_worktree's result. */
export const movingResult = (wt: TaskWorktree) =>
  `Worktree made: ${wt.folder} on branch ${wt.branch} (from ${wt.base}). Your session moves there when this turn ends: end ` +
  "your turn now with one short line (other tools are refused until then). You then carry on there, same conversation.";

/** The moved session's first message. */
export const movedNote = (wt: TaskWorktree) =>
  `[Dull] Your session moved into the worktree ${wt.folder} on branch ${wt.branch} (from ${wt.base}). Work and commit there, ` +
  `not in the main checkout. ${askRule("It")} Carry on with the task.`;

/** remove_worktree's result when it is safe now. */
export const removingResult = (folder: string) =>
  "Safe to remove: it goes when this turn ends (checked again then). A follow-up then works in the main checkout " +
  `${folder}. Finish your turn as usual.`;

/** The removal didn't run: the session (or a script) in it didn't end in time. */
export const notEndedRow = (wt: TaskWorktree) => `Worktree kept: ${where(wt.path)} · its session didn't end`;
