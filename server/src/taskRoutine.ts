// The Dull agent picks a saved routine for a task (owner, 2026-11-23: every task it creates on Dull's own project carries the
// routine it chose): create_task routineId, set_task_routine, save_<integration>_draft. The same snapshot as the owner's pick.
// A task on Auto (d-0134): its coordinator picks one itself once started (pick_routine).
import type { Routine, Task, TaskRoutine } from "../../shared/types.ts";
import { flatSteps, resolveTree } from "../../shared/routineTree.ts";
import { isIntegrationRoutine, withoutIntegrationSteps } from "../../shared/dullProject.ts";
import { integrationMarks } from "./integrations/registry.ts";
import { db, saveRoutine, saveTask } from "./store.ts";
import { now } from "./util.ts";
import { normalizeTaskRoutine, onSelfProject } from "./routines.ts";

/** The routine the Dull agent picks when it gives none: improvements drafts (save_<integration>_draft). */
export const DEFAULT_ROUTINE = "small-feature";

/** A saved routine as a task's unedited snapshot (web new-task/model.ts snapshotOf); normalizeTaskRoutine derives the rest. */
export const snapshotOf = (r: Routine): TaskRoutine => ({
  routineId: r.id, name: r.name, whenToUse: r.whenToUse, steps: r.steps, guidelines: r.guidelines, baseVersion: r.version,
  modified: false, custom: false,
});

/** The saved routine `ref` (its id, or its name) for a task on `projectId`. Throws a message for the agent. */
export function routineForTask(ref: string, t: Pick<Task, "projectId">): Routine {
  const key = ref.trim();
  const r = db.routines.find((x) => x.id === key) ?? db.routines.find((x) => x.name.toLowerCase() === key.toLowerCase());
  if (!key || !r || r.archived) throw new Error(`No routine "${key}". Use list_routines for the ids (e.g. ${DEFAULT_ROUTINE}).`);
  if (r.build) throw new Error(`${r.name} is a build routine: it runs with start_build, not as a task's routine.`);
  const marks = integrationMarks();
  if (onSelfProject(t) && (isIntegrationRoutine(r, marks) || !withoutIntegrationSteps(r.steps, db.routines, marks).length))
    throw new Error(`${r.name} is work for an integration, which Dull's own tasks don't run: pick another routine.`);
  return r;
}

/** Gives the task `r` as if the owner picked it. Saves nothing: create_task and save_<integration>_draft save the draft. */
export function applyRoutine(t: Task, r: Routine) {
  t.routine = normalizeTaskRoutine(snapshotOf(r), onSelfProject(t));
  delete t.autoRoutine;
}

/** A started task's routine, ready to run: nested routines resolved, integration steps dropped on Dull's own project; its step states. */
export function resolveForRun(t: Task) {
  if (t.routine) {
    t.routine.steps = resolveTree(t.routine.steps, db.routines, t.routine.routineId);
    if (!t.build && onSelfProject(t)) t.routine.steps = withoutIntegrationSteps(t.routine.steps, db.routines, integrationMarks());
  }
  t.steps = flatSteps(t.routine?.steps ?? []).map((f) => ({ stepId: f.step.id, status: "pending" as const }));
}

const countRun = (id: string | null | undefined, by: 1 | -1) => {
  const r = db.routines.find((x) => x.id === id);
  if (!r) return;
  r.stats.runs = Math.max(0, r.stats.runs + by);
  if (by > 0) r.stats.lastRunAt = now();
  saveRoutine(r);
};

/** Auto (owner, 2026-12-07; d-0134): a task without a routine (no build) whose coordinator picks one itself (pick_routine). */
export const picksRoutine = (t: Pick<Task, "routine" | "build">) => !t.routine && !t.build;

/**
 * pick_routine: a started task on Auto adopts the saved routine `ref` (routineForTask) as the owner's pick would, resolved
 * as at start (resolveForRun). The steps it already has (ones its coordinator added) stay first as they are, the routine's
 * follow as pending; Auto is cleared and the run counts for the routine. Throws a message for the agent.
 */
export function pickRoutine(t: Task, ref: string): Routine {
  if (t.routine) throw new Error(`This task already has routine "${t.routine.name}": a task's routine is picked once.`);
  const r = routineForTask(ref, t);
  const kept = t.steps;
  applyRoutine(t, r);
  resolveForRun(t);
  const ids = new Set(kept.map((s) => s.stepId));
  t.steps = [...kept, ...t.steps.filter((s) => !ids.has(s.stepId))];
  countRun(r.id, 1);
  saveTask(t);
  return r;
}

/**
 * set_task_routine: a draft, or a queued task that never ran, gets the saved routine `ref` (routineForTask). A queued task's
 * routine is resolved again and its run counts for the new routine instead (agent.ts start). Throws for any other task.
 */
export function setTaskRoutine(t: Task, ref: string): Task {
  const queued = t.status === "queued" && !t.startedAt && !t.sessionId && !t.build;
  if (t.status !== "draft" && !queued)
    throw new Error(`"${t.title}" is ${t.status === "queued" ? "queued after it ran" : t.status}: only a draft's or a queued, never-started task's routine can change.`);
  const r = routineForTask(ref, t);
  const before = t.routine?.routineId;
  applyRoutine(t, r);
  if (queued) {
    resolveForRun(t);
    if (before !== r.id) { countRun(before, -1); countRun(r.id, 1); }
  }
  return saveTask(t);
}
