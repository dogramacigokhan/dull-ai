import type { AgentInfo, StepStatus, Task, TaskStatus } from "@shared/types";
import { Check, CircleSlash, Eye, Pause, Square, X, type LucideIcon } from "lucide-react";

// The one status table (DESIGN §4 rules 3–4): task, step and agent statuses → label, tone and mark.
// Used by StatusPill, StatusDot, graph nodes, list rows and badges alike. Tones map to [data-tone]
// in index.css (--tone / --tone-ink). Verdict colours only for status; accent only for live work.

export type Status = TaskStatus | StepStatus | AgentInfo["status"];
export type Tone = "accent" | "amber" | "green" | "red" | "neutral";
/** live = breathing dot · hollow = outlined dot · attention = solid amber "!" · an icon. */
export type StatusMark = "live" | "hollow" | "attention" | LucideIcon;

export interface StatusInfo {
  label: string;
  tone: Tone;
  mark: StatusMark;
}

export const STATUS = {
  // tasks
  draft: { label: "Draft", tone: "neutral", mark: "hollow" },
  queued: { label: "Queued", tone: "neutral", mark: "hollow" },
  running: { label: "Running", tone: "accent", mark: "live" },
  waiting: { label: "Needs you", tone: "amber", mark: "attention" },
  paused: { label: "Paused", tone: "neutral", mark: Pause },
  review: { label: "Review", tone: "green", mark: Eye },
  done: { label: "Done", tone: "green", mark: Check },
  failed: { label: "Failed", tone: "red", mark: X },
  stopped: { label: "Stopped", tone: "neutral", mark: Square },
  // steps
  pending: { label: "To do", tone: "neutral", mark: "hollow" },
  active: { label: "Now", tone: "accent", mark: "live" },
  skipped: { label: "Skipped", tone: "neutral", mark: CircleSlash },
  // agents
  working: { label: "Working", tone: "accent", mark: "live" },
  "needs-you": { label: "Needs you", tone: "amber", mark: "attention" },
  idle: { label: "Idle", tone: "neutral", mark: "hollow" },
  asleep: { label: "Asleep", tone: "neutral", mark: "hollow" },
} as const satisfies Record<Status, StatusInfo>;

export const statusInfo = (status: Status): StatusInfo => STATUS[status];

/** The status a task's pill shows: a pending request reads "Needs you" even while the task is still running. */
export const taskPillStatus = (task: Pick<Task, "status" | "pending">): Status =>
  task.pending.length > 0 ? "waiting" : task.status;

const PAUSED_FOR_LABEL = {
  restart: "Waiting for restart",
  owner: "Paused by you",
} as const satisfies Record<NonNullable<Task["pausedFor"]>, string>;

/**
 * A task's status label (pills, rows): its pill status's, except a task paused for a server restart or by the owner's
 * Pause (Task.pausedFor).
 */
export const taskLabel = (task: Pick<Task, "status" | "pending" | "pausedFor">): string =>
  task.pending.length === 0 && task.status === "paused" && task.pausedFor
    ? PAUSED_FOR_LABEL[task.pausedFor]
    : STATUS[taskPillStatus(task)].label;

/** Step display state shared by StepLines and StepsTracker (mock data-state names). */
export type StepState = "done" | "now" | "wait" | "todo" | "fail" | "skip";

export const STEP_STATE = {
  pending: "todo",
  active: "now",
  waiting: "wait",
  done: "done",
  skipped: "skip",
  failed: "fail",
} as const satisfies Record<StepStatus, StepState>;
