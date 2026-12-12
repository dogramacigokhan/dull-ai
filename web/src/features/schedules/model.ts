// Pure scheduled-jobs logic (no React; PRODUCT §44): the page's sections and lines, the editor's draft and what it
// sends, the routine and computer choices. Cadence maths and labels are shared with the server (@shared/schedules).
// Unit-tested in model.test.ts.
import { isIntegrationRoutine, type IntegrationMarks } from "@shared/dullProject";
import { folderMachines } from "@shared/folders";
import { cadenceError, normalizeCadence } from "@shared/schedules";
import type {
  Project,
  Routine,
  Schedule,
  ScheduleCadence,
  ScheduleCreate,
  SchedulePatch,
  Task,
  TaskStatus,
} from "@shared/types";
import { clock, dayStart } from "@/lib/format";

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

// ---------- the page ----------

/** Schedules by project (projects by name, a gone project last), each project's by name. */
export function scheduleSections(schedules: readonly Schedule[], projects: readonly Project[]) {
  const byProject = new Map<string, Schedule[]>();
  for (const s of schedules.toSorted((a, b) => a.name.localeCompare(b.name))) {
    byProject.set(s.projectId, [...(byProject.get(s.projectId) ?? []), s]);
  }
  return [...byProject.entries()]
    .map(([projectId, list]) => ({
      projectId,
      project: projects.find((p) => p.id === projectId),
      schedules: list,
    }))
    .toSorted(
      (a, b) =>
        Number(!a.project) - Number(!b.project) ||
        (a.project?.name ?? "").localeCompare(b.project?.name ?? ""),
    );
}

const FINISHED: readonly TaskStatus[] = ["done", "failed", "stopped"];

/** The follow-ups a schedule's runs filed that are still open (not done, failed or stopped). */
export const openFollowUps = (tasks: readonly Task[], scheduleId: string) =>
  tasks.filter((t) => t.filedBy?.scheduleId === scheduleId && !FINISHED.includes(t.status)).length;

/** "Today 05:00", "Tomorrow 05:00", else "Mon 15 Dec 05:00". */
export function whenLabel(at: Date, now: Date): string {
  const days = Math.round((dayStart(at) - dayStart(now)) / 86_400_000);
  if (days === 0) return `Today ${clock(at)}`;
  if (days === 1) return `Tomorrow ${clock(at)}`;
  return `${WEEKDAYS[at.getDay()]} ${at.getDate()} ${MONTHS[at.getMonth()]} ${clock(at)}`;
}

/** The card's next run: "Off" when disabled, the server's nextAt otherwise (null = none in the next two months). */
export function nextLine(s: Pick<Schedule, "enabled" | "nextAt">, now: Date): string {
  if (!s.enabled) return "Off";
  return s.nextAt ? `Next: ${whenLabel(new Date(s.nextAt), now)}` : "No run ahead";
}

/** The card's "Computer" value: Auto, This PC (the server's name for it) or the machine's name. */
export function machineLabel(machine: string, machines: readonly { id: string; name: string }[]): string {
  if (machine === "auto") return "Auto";
  return machines.find((m) => m.id === machine)?.name ?? "Unknown computer";
}

export const FINDINGS_LABEL = { queue: "Queues tasks", draft: "Drafts" } as const satisfies Record<
  Schedule["followUps"],
  string
>;

/** The first line of the job's description without its markdown lead ("# ", "- ", "1. "), for the card. */
export function firstLine(markdown: string): string {
  const line = markdown.split("\n").find((l) => l.trim()) ?? "";
  return line
    .trim()
    .replace(/^(#{1,6}\s+|[-*+]\s+(\[[ xX]\]\s+)?|\d+[.)]\s+|>\s*)/, "")
    .replace(/\*\*|__|`/g, "");
}

// ---------- the editor ----------

/** The editor's state: the cadence's fields kept apart, so switching Daily / Weekly / Monthly loses nothing. */
export interface ScheduleDraft {
  name: string;
  projectId: string;
  description: string;
  /** "" = Auto. */
  routineId: string;
  every: ScheduleCadence["every"];
  at: string;
  days: number[];
  monthDay: number;
  machine: string;
  followUps: Schedule["followUps"];
  enabled: boolean;
  notes: string;
}

/** A new schedule's draft: daily at 05:00, Auto computer, findings queued, on. */
export const newDraft = (projectId = ""): ScheduleDraft => ({
  name: "",
  projectId,
  description: "",
  routineId: "",
  every: "day",
  at: "05:00",
  days: [1],
  monthDay: 1,
  machine: "auto",
  followUps: "queue",
  enabled: true,
  notes: "",
});

export const draftOf = (s: Schedule): ScheduleDraft => ({
  name: s.name,
  projectId: s.projectId,
  description: s.description,
  routineId: s.routineId ?? "",
  every: s.cadence.every,
  at: s.cadence.at,
  days: s.cadence.days?.length ? s.cadence.days : [1],
  monthDay: s.cadence.monthDay ?? 1,
  machine: s.machine,
  followUps: s.followUps,
  enabled: s.enabled,
  notes: s.notes,
});

/** The draft's cadence (only the fields its kind uses). */
export function cadenceOf(d: Pick<ScheduleDraft, "every" | "at" | "days" | "monthDay">): ScheduleCadence {
  if (d.every === "week") return { every: "week", at: d.at, days: d.days };
  if (d.every === "month") return { every: "month", at: d.at, monthDay: d.monthDay };
  return { every: "day", at: d.at };
}

/** Why the draft can't be saved yet, or null. */
export function draftProblem(d: ScheduleDraft): string | null {
  if (!d.name.trim()) return "Give it a name.";
  if (!d.projectId) return "Pick a project.";
  if (!d.description.trim()) return "Say what it checks.";
  return cadenceError(cadenceOf(d));
}

export function toCreate(d: ScheduleDraft): ScheduleCreate {
  return {
    name: d.name.trim(),
    projectId: d.projectId,
    description: d.description.trim(),
    routineId: d.routineId || null,
    cadence: normalizeCadence(cadenceOf(d)),
    machine: d.machine,
    followUps: d.followUps,
    enabled: d.enabled,
    notes: d.notes,
  };
}

/**
 * Only what the owner changed since the editor opened (`opened`: draftOf the schedule then), so a change made meanwhile
 * (a run's notes, an agent's edit) is never overwritten and an unchanged cadence isn't sent (a cadence change re-arms the
 * schedule on the server). Empty = nothing to save.
 */
export function toPatch(d: ScheduleDraft, opened: ScheduleDraft): SchedulePatch {
  const next = toCreate(d);
  const s = toCreate(opened);
  const patch: SchedulePatch = {};
  if (next.name !== s.name) patch.name = next.name;
  if (next.projectId !== s.projectId) patch.projectId = next.projectId;
  if (next.description !== s.description) patch.description = next.description;
  if (next.routineId !== s.routineId) patch.routineId = next.routineId;
  if (JSON.stringify(next.cadence) !== JSON.stringify(s.cadence)) patch.cadence = next.cadence;
  if (next.machine !== s.machine) patch.machine = next.machine;
  if (next.followUps !== s.followUps) patch.followUps = next.followUps;
  if (next.enabled !== s.enabled) patch.enabled = next.enabled;
  if (next.notes !== s.notes) patch.notes = next.notes;
  return patch;
}

/** Weekday chips toggle; the list stays sorted (Sunday = 0) and never goes empty by a tap on the last one. */
export function toggleDay(days: readonly number[], day: number): number[] {
  if (!days.includes(day)) return [...days, day].toSorted((a, b) => a - b);
  return days.length > 1 ? days.filter((d) => d !== day) : [...days];
}

/**
 * The routines a job may start with (the server's routineForTask): not archived, not a build, on Dull's own project
 * (`project.self`) none of an integration's. The ones tagged with the project (its id or name) first, then by name.
 */
export function routineChoices(
  routines: readonly Routine[],
  project: Pick<Project, "id" | "name" | "self"> | undefined,
  marks: IntegrationMarks,
): { mine: Routine[]; rest: Routine[] } {
  const usable = routines
    .filter((r) => !r.archived && !r.build && !(project?.self && isIntegrationRoutine(r, marks)))
    .toSorted((a, b) => a.name.localeCompare(b.name));
  const keys = project ? [project.id.toLowerCase(), project.name.toLowerCase()] : [];
  const tagged = (r: Routine) => r.tags.some((t) => keys.includes(t.toLowerCase()));
  return { mine: usable.filter(tagged), rest: usable.filter((r) => !tagged(r)) };
}

/** The computers a job of the project may run on: the ones with its folder ("local" = this PC first). */
export const machineChoices = (project: Pick<Project, "path" | "machinePaths"> | undefined): string[] =>
  project ? folderMachines(project) : [];
