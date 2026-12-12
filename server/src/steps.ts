// A task's steps for display (nested routines, docs/NESTED.md; parallel steps, docs/PARALLEL.md): titles by id anywhere in
// the routine tree, stage numbers ("2", "2b", "2b.1"), the steps being worked on. Pure.
import type { StepState, StepStatus, Task } from "../../shared/types.ts";
import { findStep, flatSteps, joinedStates, parentId, stageLabels } from "../../shared/routineTree.ts";

/** A step's title: an added step's own, else the routine snapshot's (nested steps too); undefined when unknown. */
export const stepTitle = (t: Pick<Task, "steps" | "routine">, stepId: string): string | undefined =>
  t.steps.find((s) => s.stepId === stepId)?.title ?? (t.routine ? findStep(t.routine.steps, stepId)?.title : undefined);

/**
 * Display numbers in Task.steps order, by stage among siblings: top-level 1, 2a, 2b, 3…, a nested step its parent's number
 * + its own ("2b.1"). A step joins the one before it when it runs in parallel (an added step's own `parallel`, else its
 * snapshot step's flag). Without parallel steps a top-level number is the step's position (i + 1), as before.
 * Current and archived steps (Earlier work, d-0062) are numbered apart, so the current work starts at 1.
 */
export function stepNumbers(t: Pick<Task, "steps" | "routine">): Map<string, string> {
  const byId = new Map(flatSteps(t.routine?.steps ?? []).map((f) => [f.step.id, f.step]));
  const numbers = (steps: StepState[]) => {
    const parentOf = new Map<string, string>(); // step id -> its parent's ("" = top level)
    const lists = new Map<string, StepState[]>(); // parent id -> its steps, in order
    for (const s of steps) {
      const p = parentId(s.stepId);
      const parent = p !== null && parentOf.has(p) ? p : "";
      parentOf.set(s.stepId, parent);
      lists.set(parent, [...(lists.get(parent) ?? []), s]);
    }
    const label = new Map<string, string>();
    for (const list of lists.values()) {
      const labels = stageLabels(joinedStates(list, byId));
      list.forEach((s, i) => label.set(s.stepId, labels[i]));
    }
    const out = new Map<string, string>();
    for (const s of steps) {
      const parent = parentOf.get(s.stepId)!;
      out.set(s.stepId, parent ? `${out.get(parent)}.${label.get(s.stepId)}` : label.get(s.stepId)!);
    }
    return out;
  };
  const all = new Map([...numbers(t.steps.filter((s) => s.archivedAt)), ...numbers(t.steps.filter((s) => !s.archivedAt))]);
  return new Map(t.steps.map((s) => [s.stepId, all.get(s.stepId)!]));
}

/** The archived top-level steps: one per unit of Earlier work (a step with every step under it). */
export function archivedTops(steps: StepState[]): StepState[] {
  const ids = new Set(steps.filter((s) => s.archivedAt).map((s) => s.stepId));
  return steps.filter((s) => { const p = parentId(s.stepId); return s.archivedAt && (p === null || !ids.has(p)); });
}

/** "2b.1" → "2b": the stage a number is in (its letters dropped), so "2a" and "2b" share stage "2". */
const stageOf = (n: string) => n.replace(/[a-z]+$/, "");

/** The steps in `statuses` with none in `statuses` below them (a nested routine's steps, not the parent they roll up into). */
export function deepest(steps: StepState[], statuses: StepStatus[]): StepState[] {
  const open = steps.filter((s) => statuses.includes(s.status));
  return open.filter((s) => !open.some((c) => c.stepId.startsWith(`${s.stepId}.`)));
}

/** The step being worked on: the first deepest active or waiting one. */
export const currentState = (steps: StepState[], statuses: StepStatus[] = ["active", "waiting"]): StepState | undefined =>
  deepest(steps, statuses)[0];

/**
 * ` · step 2.1/3 "Title"` for the step being worked on (total = top-level stages of the current, not archived, steps), or
 * "". Several current members of one parallel group: ` · steps 2a + 2b/3 "Title A" +1 more`.
 */
export function currentStepText(t: Pick<Task, "steps" | "routine">): string {
  const current = deepest(t.steps, ["active", "waiting"]);
  if (!current.length) return "";
  const numbers = stepNumbers(t);
  const tops = t.steps.filter((s) => !s.archivedAt).map((s) => numbers.get(s.stepId)!).filter((n) => !n.includes("."));
  const total = new Set(tops.map((n) => stageOf(n))).size;
  const first = numbers.get(current[0].stepId)!;
  const peers = current.filter((s) => stageOf(numbers.get(s.stepId)!) === stageOf(first));
  const title = `"${stepTitle(t, current[0].stepId) ?? current[0].stepId}"`;
  return peers.length > 1
    ? ` · steps ${peers.map((s) => numbers.get(s.stepId)).join(" + ")}/${total} ${title} +${peers.length - 1} more`
    : ` · step ${first}/${total} ${title}`;
}

/**
 * One line per step state, nested ones indented under their parent: `2.1. Title (stepId s2.s1): done · report`. Archived
 * steps are one line first: `Earlier work (archived, 3 steps): s1, s2, x1` (top-level ids), without ids `Earlier work: 3 archived steps`.
 */
export function stepStateLines(t: Pick<Task, "steps" | "routine">, withIds: boolean): string[] {
  const numbers = stepNumbers(t);
  const earlier = archivedTops(t.steps);
  const count = `${earlier.length} ${withIds ? "" : "archived "}step${earlier.length === 1 ? "" : "s"}`;
  const head = !earlier.length ? [] : withIds
    ? [`Earlier work (archived, ${count}): ${earlier.map((s) => s.stepId).join(", ")}`]
    : [`Earlier work: ${count}`];
  return [...head, ...t.steps.filter((s) => !s.archivedAt).map((s) => {
    const n = numbers.get(s.stepId)!;
    const pad = "   ".repeat(n.split(".").length - 1);
    return `${pad}${n}. ${stepTitle(t, s.stepId) ?? s.stepId}${withIds ? ` (stepId ${s.stepId})` : ""}: ${s.status}${s.report ? ` · ${s.report}` : ""}`;
  })];
}
