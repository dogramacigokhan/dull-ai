// Scheduled jobs (owner, 2026-12-11, d-0158; docs/PRODUCT.md §44): pure cadence maths and labels shared by the server and
// the web app. Times are the server's local time ("HH:MM"); the server's own clock decides when a job fires.
// Server: import from "../../shared/schedules.ts"; web: "@shared/schedules".
import type { Schedule, ScheduleCadence } from "./types.ts";

/** Sunday first, like Date.getDay(). */
export const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
/** Monday first: the order the app lists weekdays in. */
export const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0] as const;
/** A monthly job runs on day 1..28 (every month has it). */
export const MAX_MONTH_DAY = 28;
/** Follow-up tasks one job run may file (file_task refuses more). */
export const MAX_FOLLOW_UPS = 5;
/** The job's notes (Schedule.notes) are capped at this many characters. */
export const MAX_SCHEDULE_NOTES = 6000;

const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** Why the cadence can't be saved, or null when it is fine. */
export function cadenceError(c: ScheduleCadence | null | undefined): string | null {
  if (!c || typeof c !== "object") return "Pick when it runs.";
  if (!HHMM.test(c.at ?? "")) return "The time must be HH:MM (24-hour).";
  if (c.every === "day") return null;
  if (c.every === "week") {
    const days = c.days ?? [];
    if (!days.length) return "Pick at least one weekday.";
    if (days.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) return "Weekdays are 0 (Sunday) to 6 (Saturday).";
    return null;
  }
  if (c.every === "month") {
    const d = c.monthDay;
    if (!Number.isInteger(d) || (d as number) < 1 || (d as number) > MAX_MONTH_DAY) return `The day of the month must be 1 to ${MAX_MONTH_DAY}.`;
    return null;
  }
  return 'Every must be "day", "week" or "month".';
}

/** The cadence as stored: days sorted and unique (week only), fields of the other kinds dropped. Assumes cadenceError is null. */
export function normalizeCadence(c: ScheduleCadence): ScheduleCadence {
  if (c.every === "week") return { every: "week", at: c.at, days: [...new Set(c.days ?? [])].sort((a, b) => a - b) };
  if (c.every === "month") return { every: "month", at: c.at, monthDay: c.monthDay };
  return { every: "day", at: c.at };
}

function atOn(day: Date, at: string): Date {
  const [h = 0, m = 0] = at.split(":").map(Number);
  const d = new Date(day);
  d.setHours(h, m, 0, 0);
  return d;
}

function runsOn(c: ScheduleCadence, day: Date): boolean {
  if (c.every === "day") return true;
  if (c.every === "week") return (c.days ?? []).includes(day.getDay());
  return day.getDate() === c.monthDay;
}

/** The latest time the cadence fired at or before `now` (looks back up to 62 days), or null. */
export function lastOccurrence(c: ScheduleCadence, now: Date): Date | null {
  for (let back = 0; back <= 62; back++) {
    const day = new Date(now);
    day.setDate(now.getDate() - back);
    if (!runsOn(c, day)) continue;
    const at = atOn(day, c.at);
    if (at.getTime() <= now.getTime()) return at;
  }
  return null;
}

/** The first time the cadence fires after `after` (looks ahead up to 62 days), or null. */
export function nextOccurrence(c: ScheduleCadence, after: Date): Date | null {
  for (let ahead = 0; ahead <= 62; ahead++) {
    const day = new Date(after);
    day.setDate(after.getDate() + ahead);
    if (!runsOn(c, day)) continue;
    const at = atOn(day, c.at);
    if (at.getTime() > after.getTime()) return at;
  }
  return null;
}

/**
 * Whether the schedule should fire now: enabled, and its latest occurrence is after both its last fire and the moment it
 * was last armed (created, enabled or its cadence changed), so an edit never fires a time that has already passed, and
 * after downtime it fires once for the missed occurrence, never once per missed one.
 */
export function scheduleDue(s: Pick<Schedule, "enabled" | "cadence" | "armedAt" | "lastFiredAt">, now: Date): boolean {
  if (!s.enabled) return false;
  const last = lastOccurrence(s.cadence, now);
  if (!last) return false;
  const since = Math.max(Date.parse(s.armedAt) || 0, s.lastFiredAt ? Date.parse(s.lastFiredAt) || 0 : 0);
  return last.getTime() > since;
}

function ordinal(n: number): string {
  const s = n % 100 >= 11 && n % 100 <= 13 ? "th" : (["th", "st", "nd", "rd"][n % 10] ?? "th");
  return `${n}${s}`;
}

/** "Daily 05:00", "Mon, Wed, Fri 05:00", "Weekdays 07:30", "Monthly on the 1st, 05:30". */
export function cadenceLabel(c: ScheduleCadence): string {
  if (c.every === "day") return `Daily ${c.at}`;
  if (c.every === "month") return `Monthly on the ${ordinal(c.monthDay ?? 1)}, ${c.at}`;
  const days = [...new Set(c.days ?? [])];
  if (days.length === 7) return `Daily ${c.at}`;
  if (days.length === 5 && [1, 2, 3, 4, 5].every((d) => days.includes(d))) return `Weekdays ${c.at}`;
  const names = WEEK_ORDER.filter((d) => days.includes(d)).map((d) => WEEKDAYS[d]);
  return `${names.join(", ")} ${c.at}`;
}
