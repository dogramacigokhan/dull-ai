// Tasks on Dull's own project (owner, 2026-11-23, "Auto implement"): a draft with a routine starts by itself 5 minutes after
// its last change and joins Dull's queue, where tasks that started by themselves run one at a time in the order they joined;
// routines show and run without their integration steps. Pure helpers shared by the server and the web app.
// Server: import from "../../shared/dullProject.ts"; web: "@shared/dullProject".
import type { Routine, RoutineStep, Task } from "./types.ts";

/** How long a draft on Dull's own project waits after its last change before it starts by itself. */
export const AUTO_START_MS = 5 * 60_000;

/**
 * When a draft starts by itself (epoch ms), or null when it never does: only a draft on Dull's own project (`self`) with a
 * routine. Counted from its last change (updatedAt), so every change, the owner's or an agent's, restarts the wait. A draft
 * taken out of the queue is a change too: it joins the queue again 5 minutes later unless its routine is cleared.
 * A scheduled job's follow-up (filedBy) never does: a draft one is the owner's to start (PRODUCT §44 "Drafts for me").
 */
export function autoStartAt(t: Pick<Task, "status" | "routine" | "updatedAt" | "filedBy">, self: boolean): number | null {
  if (!self || t.status !== "draft" || !t.routine || t.filedBy) return null;
  const at = Date.parse(t.updatedAt);
  return Number.isFinite(at) ? at + AUTO_START_MS : null;
}

// ---------- integration steps ----------
/**
 * What marks a routine or step as an integration's work (docs/INTEGRATIONS.md routineTag): the integrations' routine tags
 * (Routine.tags are stored lowercase) and their names and ids (a step naming one in its title, as a whole word).
 */
export interface IntegrationMarks { tags: readonly string[]; names: readonly string[] }

/** The marks of the integrations found (AppState.integrations; invalid ones left out). */
export const integrationMarks = (list: readonly { id: string; name: string; routineTag?: string; problem?: string }[]): IntegrationMarks => ({
  tags: [...new Set(list.flatMap((i) => (!i.problem && i.routineTag ? [i.routineTag.toLowerCase()] : [])))],
  names: [...new Set(list.flatMap((i) => (i.problem ? [] : [i.name, i.id])))],
});

type RoutineTags = Pick<Routine, "id" | "tags">;

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const namesIn = (title: string, names: readonly string[]) => names.some((n) => !!n.trim() && new RegExp(`\\b${escape(n.trim())}\\b`, "i").test(title));

/** A routine that is an integration's work as a whole (tagged with its routineTag): Dull's own tasks don't offer it. */
export const isIntegrationRoutine = (r: Pick<Routine, "tags">, marks: IntegrationMarks) => r.tags.some((t) => marks.tags.includes(t));

/** An integration's step: it names an integration in its title, or nests a routine tagged with a routineTag. */
export function isIntegrationStep(s: Pick<RoutineStep, "title" | "use">, routines: readonly RoutineTags[], marks: IntegrationMarks): boolean {
  if (namesIn(s.title, marks.names)) return true;
  const id = s.use?.routineId;
  return !!id && !!routines.find((r) => r.id === id && isIntegrationRoutine(r, marks));
}

/**
 * `steps` without their integration steps, at every nesting level (resolved `steps` too). A kept step stays joined
 * (flags.parallel) only to the step it was joined to: when its group's earlier steps went, it heads the group. Returns the
 * same array when nothing changes.
 */
export function withoutIntegrationSteps(steps: RoutineStep[], routines: readonly RoutineTags[], marks: IntegrationMarks): RoutineStep[] {
  if (!marks.tags.length && !marks.names.length) return steps;
  const walk = (list: RoutineStep[]): { list: RoutineStep[]; changed: boolean } => {
    const out: RoutineStep[] = [];
    let changed = false;
    let group = -1;
    let keptGroup = -1;
    list.forEach((s, i) => {
      if (i === 0 || !s.flags?.parallel) group++;
      if (isIntegrationStep(s, routines, marks)) {
        changed = true;
        return;
      }
      let step = s;
      if (s.steps) {
        const inner = walk(s.steps);
        if (inner.changed) { step = { ...step, steps: inner.list }; changed = true; }
      }
      if (step.flags?.parallel && group !== keptGroup) {
        const { parallel: _, ...flags } = step.flags;
        const { flags: __, ...rest } = step;
        step = Object.keys(flags).length ? { ...rest, flags } : rest;
        changed = true;
      }
      out.push(step);
      keptGroup = group;
    });
    return { list: out, changed };
  };
  const r = walk(steps);
  return r.changed ? r.list : steps;
}

/**
 * An edit of `withoutIntegrationSteps(full)` with the integration steps of `full` (a saved routine's own steps) put back, for
 * saving it to the library: an edit made on a Dull task must not drop them for every other project. Each goes back right
 * after the last step before it in `full` that is still in `edited` (or first, when none is); one whose id an added step
 * took gets a fresh "s<n>" id.
 */
export function withIntegrationStepsBack(
  edited: RoutineStep[], full: RoutineStep[], routines: readonly RoutineTags[], marks: IntegrationMarks,
): RoutineStep[] {
  const out = [...edited];
  let n = Math.max(0, ...[...edited, ...full].map((s) => Number(/^s(\d+)$/.exec(s.id)?.[1] ?? 0)));
  let at = -1; // where the latest anchor (a kept step, or a step put back) sits in `out`
  for (const s of full) {
    if (!isIntegrationStep(s, routines, marks)) {
      const i = out.findIndex((x) => x.id === s.id);
      if (i >= 0) at = i;
      continue;
    }
    const same = out.findIndex((x) => x.id === s.id);
    if (same >= 0 && isIntegrationStep(out[same]!, routines, marks)) { at = same; continue; } // never taken out
    const step = same >= 0 ? { ...s, id: `s${++n}` } : s;
    out.splice(at + 1, 0, step);
    at++;
  }
  return out;
}
