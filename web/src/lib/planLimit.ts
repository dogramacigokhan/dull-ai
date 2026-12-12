// The Claude login's plan limit, pure (no React): a held task's line and Resume now (Task.limitWait), a reset time,
// the dashboard's plan-limit card.
import type { Machine, Task, Usage } from "@shared/types";
import { clock, dayClock, dayStart } from "./format";
import { waitingFor } from "./machines";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DAY_MS = 24 * 60 * 60 * 1000;

/** A reset time: "17:00" today, "tomorrow 17:00", "Mon 17:00" within a week, else "25 Nov 17:00". */
export function resetTime(when: Date, now: Date): string {
  const days = Math.round((dayStart(when) - dayStart(now)) / DAY_MS);
  if (days === 0) return clock(when);
  if (days === 1) return `tomorrow ${clock(when)}`;
  if (days > 1 && days < 7) return dayClock(when, now);
  return `${when.getDate()} ${MONTHS[when.getMonth()]} ${clock(when)}`;
}

/** Whether a login is at its plan limit (Usage.limitedUntil still ahead), and until when. */
export function atLimit(x: { usage: Pick<Usage, "limitedUntil"> }, now: Date): { until: Date } | null {
  const until = x.usage.limitedUntil ? new Date(x.usage.limitedUntil) : null;
  return until && until.getTime() > now.getTime() ? { until } : null;
}

/** A login's limit line: "At its limit · resets 17:00"; null when it isn't out. */
export function limitText(x: { usage: Pick<Usage, "limitedUntil"> }, now: Date): string | null {
  const out = atLimit(x, now);
  return out && `At its limit · resets ${resetTime(out.until, now)}`;
}

/** How often Dull checks a held task's limit (TaskLimitWait.checkEveryMs): "every minute", "every 4 min". */
function checkEvery(ms: number): string {
  const min = Math.max(1, Math.round(ms / 60_000));
  return min === 1 ? "every minute" : `every ${min} min`;
}

/**
 * A queued task held by a plan limit (Task.limitWait). text: "Held by the usage limit · checking every minute · resets
 * 17:00", "Held by Mac's usage limit · checking every 4 min · …" (a paired machine's own login; `machine` = the task's
 * machine; a removed machine reads "the usage limit"; else the wait's name). No checking
 * part when Dull can't check (null) or the server didn't say (an older wait); no reset part when the time is unknown or
 * past. short = "Held by Mac's usage limit" (status pills). null when the task isn't held.
 */
export function heldNote(
  task: Pick<Task, "status" | "limitWait">,
  machine: Pick<Machine, "id" | "name"> | null,
  now: Date,
): { text: string; short: string } | null {
  const wait = task.status === "queued" ? task.limitWait : undefined;
  if (!wait) return null;
  const name = wait.machineId ? machine?.id === wait.machineId && machine.name : wait.name;
  const short = `Held by ${name ? `${name}'s` : "the"} usage limit`;
  const resets = wait.resetsAt ? new Date(wait.resetsAt) : null;
  const text = [
    short,
    wait.checkEveryMs != null && `checking ${checkEvery(wait.checkEveryMs)}`,
    resets && resets.getTime() > now.getTime() && `resets ${resetTime(resets, now)}`,
  ]
    .filter(Boolean)
    .join(" · ");
  return { text, short };
}

/**
 * What a queued task waits for, in one line: a machine that can't take it first ("Waiting for Mac": it can't run there
 * anyway), then a plan limit (heldNote); null when it just waits its turn. `machine` = the task's paired machine.
 */
export function queuedWaitLine(
  task: Pick<Task, "status" | "limitWait">,
  machine: Machine | null,
  now: Date,
): string | null {
  if (task.status !== "queued") return null;
  const name = waitingFor(machine);
  return name ? `Waiting for ${name}` : (heldNote(task, machine, now)?.text ?? null);
}

/**
 * Whether the owner's Resume now applies (POST /api/tasks/:id/resume-now): queued and held by a plan limit, on a machine
 * that can take it (one that can't is waited for first).
 */
export const canResumeNow = (task: Pick<Task, "status" | "limitWait">, machine: Machine | null): boolean =>
  task.status === "queued" && task.limitWait !== undefined && waitingFor(machine) === null;

/** How many queued tasks this computer's plan limit holds (a paired machine's own login, limitWait.machineId, isn't it). */
export const heldHere = (tasks: readonly Pick<Task, "status" | "limitWait">[]): number =>
  tasks.filter((t) => t.status === "queued" && t.limitWait && !t.limitWait.machineId).length;

/** The dashboard's plan-limit card: the server's own login at its limit while it holds a task; null otherwise. */
export function loginLimit(
  usage: Pick<Usage, "limitedUntil">,
  tasks: readonly Pick<Task, "status" | "limitWait">[],
  now: Date,
): { until: Date; waiting: number } | null {
  const out = atLimit({ usage }, now);
  const waiting = heldHere(tasks);
  return out && waiting > 0 ? { until: out.until, waiting } : null;
}
