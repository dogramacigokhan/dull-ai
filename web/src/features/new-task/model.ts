// Pure new-task logic (no React): which routines a task may pick, the task's routine snapshot from a saved
// routine or the suggester's new one, the tab to open, the start bar's labels, the default folder for a task
// without a project. Unit-tested in model.test.ts.
import { isIntegrationRoutine, withoutIntegrationSteps, type IntegrationMarks } from "@shared/dullProject";
import type {
  ModelChoice,
  NewRoutineDraft,
  Project,
  Routine,
  RoutineCategory,
  RoutineStep,
  RoutineSuggestion,
  Task,
  TaskRoutine,
} from "@shared/types";
import { capitalize } from "@/lib/format";
import { atLabel } from "@/lib/schedule";

/** Not archived and fitting the project's kind (an empty projectKinds list fits any project). */
export function routinesFor(routines: readonly Routine[], project: Project | undefined): Routine[] {
  return routines.filter(
    (r) => !r.archived && (!project || r.projectKinds.length === 0 || r.projectKinds.includes(project.kind)),
  );
}

/**
 * The routines a task picks from. On Dull's own project (`self`, owner 2026-11-23) without integration work (`marks`):
 * routines tagged with an integration's routineTag hidden, steps naming an integration dropped at every level, routines
 * left with no steps hidden.
 */
export function routinesForTask(
  routines: readonly Routine[],
  self: boolean,
  marks: IntegrationMarks,
): readonly Routine[] {
  if (!self) return routines;
  return routines.flatMap((r) => {
    if (isIntegrationRoutine(r, marks)) return [];
    const steps = withoutIntegrationSteps(r.steps, routines, marks);
    if (steps === r.steps) return [r];
    return steps.length > 0 ? [{ ...r, steps }] : [];
  });
}

/**
 * The task's snapshot of a saved routine, unedited (the server derives `modified`/`custom` again). Steps go as
 * saved: nested routines stay `use` references until the task starts (the server resolves them then).
 */
export const snapshotOf = (routine: Routine): TaskRoutine => ({
  routineId: routine.id,
  name: routine.name,
  whenToUse: routine.whenToUse,
  steps: routine.steps,
  guidelines: routine.guidelines,
  baseVersion: routine.version,
  modified: false,
  custom: false,
});

/** Server-style step ids for steps that have none yet (s1, s2 …); every other field (flags, script, use) is kept. */
export const withStepIds = (steps: readonly Omit<RoutineStep, "id">[]) =>
  steps.map((s, i): RoutineStep => ({ ...s, id: `s${i + 1}` }));

/** A custom routine for this task (the suggester's new one, or the owner's): saved to the library on start. */
export const customRoutine = (draft: NewRoutineDraft, category: RoutineCategory): TaskRoutine => ({
  routineId: null,
  name: draft.name,
  whenToUse: draft.whenToUse,
  steps: withStepIds(draft.steps),
  guidelines: draft.guidelines,
  baseVersion: null,
  modified: true,
  custom: true,
  category,
});

/**
 * The AI's tailored routine (RoutineSuggestion.kind "tailored") as this task's snapshot of its base: step ids are
 * reused from the base where the title matches (so the diff shows what changed), fresh non-colliding ids otherwise.
 */
export function tailoredSnapshot(base: Routine, draft: NewRoutineDraft): TaskRoutine {
  const used = new Set<string>();
  // fresh ids count on from the base's highest s<n>, so they never collide with its ids
  let n = Math.max(0, ...base.steps.map((s) => Number(/^s(\d+)$/.exec(s.id)?.[1] ?? 0)));
  const steps = draft.steps.map((s): RoutineStep => {
    const title = s.title.trim().toLowerCase();
    const id =
      base.steps.find((b) => !used.has(b.id) && b.title.trim().toLowerCase() === title)?.id ?? `s${++n}`;
    used.add(id);
    return { ...s, id };
  });
  return {
    ...snapshotOf(base),
    whenToUse: draft.whenToUse || base.whenToUse,
    steps,
    guidelines: draft.guidelines,
    modified: true,
  };
}

/** Which tile shows a routine: a saved one as is ("r:<id>"), the AI's tailored or new one, or the owner's custom one. */
export type TileKey = `r:${string}` | "tailored" | "ai-new" | "custom";

/** The AI suggestion as this task's routine (what Start applies while the owner hasn't picked). */
export interface AiPick {
  key: TileKey;
  routine: TaskRoutine;
  /** The saved routine behind it (existing / tailored). */
  base: Routine | null;
}

/**
 * Null without a suggestion, or when the routine it names is gone. `routines` = the task's (routinesForTask). On Dull's
 * own project `library` (every routine, to tell integration steps) drops the integration steps of the tailored or new
 * routine; null when none are left.
 */
export function aiPick(
  s: RoutineSuggestion | null,
  routines: readonly Routine[],
  library: readonly Routine[] | null = null,
  marks: IntegrationMarks = { tags: [], names: [] },
): AiPick | null {
  if (!s) return null;
  const base = s.routineId ? (routines.find((r) => r.id === s.routineId && !r.archived) ?? null) : null;
  if (base && s.kind === "existing") return { key: `r:${base.id}`, routine: snapshotOf(base), base };
  const pick: AiPick | null =
    base && s.kind === "tailored" && s.newRoutine
      ? { key: "tailored", routine: tailoredSnapshot(base, s.newRoutine), base }
      : s.newRoutine
        ? { key: "ai-new", routine: customRoutine(s.newRoutine, s.category), base: null }
        : null;
  if (!pick || !library) return pick;
  const steps = withoutIntegrationSteps(pick.routine.steps, library, marks);
  if (steps === pick.routine.steps) return pick;
  return steps.length > 0 ? { ...pick, routine: { ...pick.routine, steps } } : null;
}

/** The tile of the task's chosen routine. An edited copy of the AI's tailored base shows on the tailored tile. */
export function choiceKey(chosen: TaskRoutine | null | undefined, ai: AiPick | null): TileKey | null {
  if (!chosen) return null;
  if (!chosen.routineId) return ai?.key === "ai-new" && chosen.name === ai.routine.name ? "ai-new" : "custom";
  if (ai?.key === "tailored" && chosen.routineId === ai.routine.routineId && chosen.modified)
    return "tailored";
  return `r:${chosen.routineId}`;
}

/** The "Frequently used" tab: fitting routines that have run, most runs first, then the latest run; at most 6. */
export const frequentRoutines = (fitting: readonly Routine[]) =>
  fitting
    .filter((r) => r.stats.runs > 0)
    .toSorted(
      (a, b) =>
        b.stats.runs - a.stats.runs || (b.stats.lastRunAt ?? "").localeCompare(a.stats.lastRunAt ?? ""),
    )
    .slice(0, 6);

/**
 * The category tab to open: the owner's last pick, else the AI pick's, else the chosen routine's, else the
 * quick match's, else Quick.
 */
export function openTab(
  picked: RoutineCategory | null,
  task: Pick<Task, "routine" | "routineSuggestion">,
  routines: readonly Routine[],
  quick: Routine | null = null,
): RoutineCategory {
  if (picked) return picked;
  if (task.routineSuggestion) return task.routineSuggestion.category;
  const chosen = task.routine?.routineId ? routines.find((r) => r.id === task.routine?.routineId) : undefined;
  return chosen?.category ?? task.routine?.category ?? quick?.category ?? "quick";
}

/** The coordinator this task runs with: its own override, else settings.models.coordinator. */
export const coordinatorChoice = (
  task: Pick<Task, "model" | "effort">,
  fallback: ModelChoice,
): ModelChoice => ({
  model: task.model ?? fallback.model,
  ...((task.effort ?? fallback.effort) ? { effort: task.effort ?? fallback.effort } : {}),
});

/**
 * A draft's schedule on the start bar's button (`short` on phones) and in the toast after Start: "Schedule · tonight
 * 22:00" ("Tonight 22:00") / "Task scheduled for tonight 22:00", "Start after task" / "Task waits for that task";
 * null = it starts now (a time already passed too).
 */
export function scheduledStart(
  task: Pick<Task, "startAt" | "startAfter">,
  now: Date,
): { button: string; short: string; toast: string } | null {
  if (task.startAfter)
    return { button: "Start after task", short: "Start after task", toast: "Task waits for that task" };
  if (!task.startAt || Date.parse(task.startAt) <= now.getTime()) return null;
  const label = atLabel(new Date(task.startAt), now);
  return { button: `Schedule · ${label}`, short: capitalize(label), toast: `Task scheduled for ${label}` };
}

/**
 * The default folder for a task without a project: the longest path the projects' parent folders share
 * ("D:/Projects/A" + "D:/Projects/B" -> "D:/Projects"), "/"-separated; "" without projects or a shared root.
 */
export function commonParent(paths: readonly string[]): string {
  const parents = paths.map((p) => p.replaceAll("\\", "/").replace(/\/+$/, "").split("/").slice(0, -1));
  const [first] = parents;
  if (!first) return "";
  let n = first.length;
  for (const segs of parents) {
    let i = 0;
    while (i < n && i < segs.length && segs[i]?.toLowerCase() === first[i]?.toLowerCase()) i++;
    n = i;
  }
  if (n === 0) return "";
  // a lone drive ("D:") or the POSIX root ("") still needs its slash
  return n === 1 ? `${first[0]}/` : first.slice(0, n).join("/");
}

/**
 * The title a draft is saved with while its Title field is empty: the description's first line (the server needs a
 * title; auto-save starts on whichever field is typed in first). Empty when there's no description either.
 */
export function fallbackTitle(description: string): string {
  const line = description.trim().split("\n", 1)[0]?.trim() ?? "";
  return line.length > 80 ? `${line.slice(0, 79).trimEnd()}…` : line;
}

/**
 * `?routine=<id>` on /new and /tasks/:id/routine: the routine the pick starts on (quickMatch's hint), set by the flow
 * that made the draft (Settings › Integrations › Add an integration). The draft itself stays without a routine until
 * the owner starts it: a draft on Dull's own project with a routine starts by itself 5 minutes after its last change.
 */
export const ROUTINE_PARAM = "routine";

const hintQuery = (hint: string | null | undefined) =>
  hint ? `${ROUTINE_PARAM}=${encodeURIComponent(hint)}` : "";

/** The describe form for a draft, keeping the routine hint. */
export const draftPath = (taskId: string, hint?: string | null) =>
  `/new?task=${encodeURIComponent(taskId)}${hint ? `&${hintQuery(hint)}` : ""}`;

/** The routine pick for a draft, keeping the routine hint. */
export const pickPath = (taskId: string, hint?: string | null) =>
  `/tasks/${encodeURIComponent(taskId)}/routine${hint ? `?${hintQuery(hint)}` : ""}`;
