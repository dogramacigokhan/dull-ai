// Scheduling a task's start (Task.startAt / startAfter; owner, 2026-11-18): the Start field's choices (Now / After a
// task / At a time) and their words, shared by the Builds launcher and the New task page (components/StartField), and
// how a waiting task's rows, pill and strip say so. Pure; unit-tested in schedule.test.ts.
import { autoStartAt } from "@shared/dullProject";
import { MAX_SCHEDULE_DAYS } from "@shared/params";
import type { Task, Usage } from "@shared/types";
import type { Tone } from "@/components/status";
import { clock, dayClock, dayStart, until } from "./format";
import { stepProgress } from "./tasks";
import { usageRows } from "./usage";

const MIN = 60_000;
const DAY = 24 * 60 * MIN;

// ---------- a waiting task ----------

export interface ScheduleNote {
  kind: "at" | "after";
  /** "Starts at 22:00 · in 7h 12m", 'Starts after "Login fixes"'. */
  text: string;
  /** The pill: "Starts 22:00", "After a task". */
  short: string;
}

/**
 * What a queued task waits for before it starts; null when it waits for nothing (or isn't queued). `afterTitle` = the
 * title of the task it waits for (the caller looks it up).
 */
export function scheduleNote(
  task: Pick<Task, "status" | "startAt" | "startAfter">,
  afterTitle: string | undefined,
  now: Date,
): ScheduleNote | null {
  if (task.status !== "queued") return null;
  if (task.startAfter)
    return { kind: "after", text: `Starts after "${afterTitle ?? "another task"}"`, short: "After a task" };
  if (task.startAt) {
    const time = dayClock(task.startAt, now);
    return { kind: "at", text: `Starts at ${time} · ${until(task.startAt, now)}`, short: `Starts ${time}` };
  }
  return null;
}

/**
 * When a draft on Dull's own project starts by itself (`self`; shared/dullProject.ts): "Starts by itself in 4 min"
 * (minutes rounded up), "Starts by itself in under a minute", "Starting…" once due; null when it never does.
 */
export function autoStartNote(
  task: Pick<Task, "status" | "routine" | "updatedAt" | "filedBy">,
  self: boolean,
  now: Date,
): string | null {
  const at = autoStartAt(task, self);
  if (at === null) return null;
  const ms = at - now.getTime();
  if (ms <= 0) return "Starting…";
  return ms < MIN ? "Starts by itself in under a minute" : `Starts by itself in ${Math.ceil(ms / MIN)} min`;
}

// ---------- at a time ----------

export type StartWhen = "now" | "after" | "at";

/** A chip under "At a time"; "reset" = when the plan's 5-hour window resets (new tasks, usageResetChip). */
export type AtChipId = "hour" | "tonight" | "morning" | "reset";

export interface AtChip {
  id: AtChipId;
  label: string;
  at: Date;
}

const at = (base: Date, dayOffset: number, hours: number) =>
  new Date(base.getFullYear(), base.getMonth(), base.getDate() + dayOffset, hours, 0, 0, 0);

/** The chips under "At a time": In 1 hour, Tonight 22:00 (Tomorrow 22:00 from 22:00 on), Tomorrow 07:00. */
export function atChips(now: Date): AtChip[] {
  const minute = new Date(now);
  minute.setSeconds(0, 0);
  const tonight = at(now, 0, 22);
  const late = now.getTime() >= tonight.getTime();
  return [
    { id: "hour", label: "In 1 hour", at: new Date(minute.getTime() + 60 * MIN) },
    { id: "tonight", label: late ? "Tomorrow 22:00" : "Tonight 22:00", at: late ? at(now, 1, 22) : tonight },
    { id: "morning", label: "Tomorrow 07:00", at: at(now, 1, 7) },
  ];
}

/**
 * New tasks: "Usage resets 17:00" ("Team resets 17:00" given the plan's name) while the plan's 5-hour window has a known
 * reset time ahead (lib/usage rows), rounded up to the minute; null otherwise.
 */
export function usageResetChip(usage: Usage, now: Date, name = "Usage"): AtChip | null {
  const row = usageRows(usage, now).find((r) => r.key === "five_hour");
  if (row?.state !== "live" || !row.resetsAt) return null;
  const at = new Date(Math.ceil(row.resetsAt.getTime() / MIN) * MIN);
  return atProblem(at, now) ? null : { id: "reset", label: `${name} resets ${clock(at)}`, at };
}

/** A start time in words: "tonight 22:00" (today from 18:00), "today 16:00", "tomorrow 07:00", else "Thu 14:00". */
export function atLabel(when: Date, now: Date): string {
  const days = Math.round((dayStart(when) - dayStart(now)) / DAY);
  if (days === 0) return `${when.getHours() >= 18 ? "tonight" : "today"} ${clock(when)}`;
  if (days === 1) return `tomorrow ${clock(when)}`;
  return dayClock(when, now);
}

const pad = (n: number) => String(n).padStart(2, "0");

/** A <input type="datetime-local"> value in local time: "2026-11-18T22:00". */
export const toLocalInput = (d: Date) =>
  `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;

/** A datetime-local value back to a Date (local time); null when empty or not a time. */
export function fromLocalInput(value: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(value);
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]));
  return Number.isNaN(d.getTime()) ? null : d;
}

/** Why a start time can't be used (the server's rule: in the future, at most 14 days ahead); null = fine. */
export function atProblem(when: Date, now: Date): string | null {
  if (when.getTime() <= now.getTime()) return "That time has passed.";
  if (when.getTime() - now.getTime() > MAX_SCHEDULE_DAYS * DAY)
    return `At most ${MAX_SCHEDULE_DAYS} days ahead.`;
  return null;
}

// ---------- the Start field's picks ----------

/** At a time: the pressed chip (null = a time typed in) and its time (null = the chip's time as of now). */
export interface AtPick {
  chip: AtChipId | null;
  at: Date | null;
}

/** What the Start field holds: the choice, the picked task (null = the first candidate) and the At a time pick. */
export interface StartPick {
  when: StartWhen;
  afterId: string | null;
  at: AtPick;
}

/** Start now; At a time would offer Tonight 22:00. */
export const START_NOW: StartPick = { when: "now", afterId: null, at: { chip: "tonight", at: null } };

/** A draft's picks: the task it waits for, else its time, else now. */
export function startPickOf(task: Pick<Task, "startAt" | "startAfter"> | undefined): StartPick {
  if (task?.startAfter) return { ...START_NOW, when: "after", afterId: task.startAfter };
  if (task?.startAt) return { ...START_NOW, when: "at", at: { chip: null, at: new Date(task.startAt) } };
  return START_NOW;
}

/** What the picks come to. */
export interface StartChoice {
  /** The task to wait for: the picked one while it is a candidate, else the first candidate; null when there is none. */
  after: Task | null;
  /** The time to start at: the one typed in or the chip's; null when none. */
  atDate: Date | null;
  /** The picks can be sent (After: a task to wait for; At a time: a time atProblem accepts). */
  ok: boolean;
  /** Task.startAt / startAfter for them (null = not this way). */
  startAt: string | null;
  startAfter: string | null;
}

export function resolveStart(pick: StartPick, candidates: readonly Task[], now: Date): StartChoice {
  const after = candidates.find((t) => t.id === pick.afterId) ?? candidates[0] ?? null;
  const atDate = pick.at.at ?? atChips(now).find((c) => c.id === pick.at.chip)?.at ?? null;
  const ok =
    pick.when === "now" ||
    (pick.when === "after" ? after !== null : atDate !== null && !atProblem(atDate, now));
  return {
    after,
    atDate,
    ok,
    startAt: pick.when === "at" && atDate ? atDate.toISOString() : null,
    startAfter: pick.when === "after" && after ? after.id : null,
  };
}

// ---------- after a task ----------

/** A task another can wait for: started and not finished (the server refuses a draft or a finished one). */
export const isUnfinished = (t: Pick<Task, "status">) =>
  t.status === "queued" || t.status === "running" || t.status === "waiting" || t.status === "paused";

/** Unfinished tasks, this project's first, each part with the latest activity first. */
export function afterCandidates(tasks: readonly Task[], projectId: string): Task[] {
  const open = tasks.filter(isUnfinished).toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return [...open.filter((t) => t.projectId === projectId), ...open.filter((t) => t.projectId !== projectId)];
}

/** A candidate's line: "Working · step 3 of 5 · done ~14:40 · This PC" and its dot's tone. */
export function progressLine(task: Task, machineName: string): { text: string; tone: Tone } {
  const needs = task.pending.length > 0 || task.status === "waiting";
  const word = needs
    ? "Needs you"
    : task.status === "running"
      ? "Working"
      : task.status === "paused"
        ? "Paused"
        : task.startAt || task.startAfter
          ? "Waiting to start"
          : "Queued";
  const tone: Tone = needs ? "amber" : task.status === "running" ? "accent" : "neutral";
  const { done, total } = stepProgress(task);
  const started = task.status !== "queued";
  const parts = [
    word,
    started && total > 0 ? `step ${Math.min(done + 1, total)} of ${total}` : null,
    task.status === "running" && task.etaAt ? `done ~${clock(task.etaAt)}` : null,
    machineName,
  ];
  return { text: parts.filter(Boolean).join(" · "), tone };
}
