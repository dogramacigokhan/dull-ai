// Nested routines and step kinds (docs/NESTED.md §1): pure helpers shared by the server and the web app.
// Server: import from "../../shared/routineTree.ts"; web: "@shared/routineTree".
import type { Routine, RoutineStep, StepFlags, StepState, StepStatus } from "./types.ts";

export type StepKind = "agent" | "script" | "routine";
/** A step's kind, derived from its fields: a nested routine (`use`), a script (`script`), else an agent step. */
export const stepKind = (s: Pick<RoutineStep, "use" | "script">): StepKind => (s.use ? "routine" : s.script ? "script" : "agent");

/** Nested routines may go this many levels deep below a routine's own steps (a → b → c → d). */
export const MAX_NESTING = 3;

/** The parent's id of a resolved step ("s2.s1" → "s2"); null at the top level. */
export const parentId = (id: string): string | null => (id.includes(".") ? id.slice(0, id.lastIndexOf(".")) : null);

/** The steps and guidelines of a routine at a version (current when absent or unknown). */
export function routineAt(r: Routine, version?: number): { version: number; steps: RoutineStep[]; guidelines: string } {
  const old = version && version !== r.version ? r.history.find((h) => h.version === version) : undefined;
  return old ? { version: old.version, steps: old.steps, guidelines: old.guidelines } : { version: r.version, steps: r.steps, guidelines: r.guidelines };
}

/**
 * Why these steps can't be saved as routine `selfId` (null for a routine not saved yet), or null when fine: a nested
 * routine that doesn't exist, is archived, contains `selfId` (a cycle), or nests deeper than MAX_NESTING.
 */
export function nestingError(selfId: string | null, steps: RoutineStep[], routines: Routine[]): string | null {
  const byId = new Map(routines.map((r) => [r.id, r]));
  const walk = (list: RoutineStep[], chain: string[]): string | null => {
    for (const s of list) {
      if (!s.use) continue;
      const r = byId.get(s.use.routineId);
      if (!r) return `Step "${s.title}" nests an unknown routine "${s.use.routineId}".`;
      if (chain.length === 1 && r.archived) return `Step "${s.title}" nests the archived routine "${r.name}".`;
      if (r.id === selfId || chain.includes(r.id)) return `Step "${s.title}" makes a cycle: ${[...chain, r.id].filter(Boolean).join(" → ")}.`;
      if (chain.length > MAX_NESTING) return `Step "${s.title}" nests routines more than ${MAX_NESTING} levels deep.`;
      const e = walk(routineAt(r, s.use.version).steps, [...chain, r.id]);
      if (e) return e;
    }
    return null;
  };
  return walk(steps, [selfId ?? ""]);
}

/**
 * The tree a task runs: every nested step gets its routine's steps (at the pinned version, else the latest) as
 * `steps`, with ids prefixed by the parent's ("s2" → "s2.s1"), and `use` records the version, name and guidelines.
 * A nested routine that is missing, part of a cycle or too deep stays unresolved (no `steps`): the agent does it as a
 * plain step. Already resolved steps (with `steps`) are kept as they are.
 */
export function resolveTree(steps: RoutineStep[], routines: Routine[], selfId: string | null = null): RoutineStep[] {
  const byId = new Map(routines.map((r) => [r.id, r]));
  const walk = (list: RoutineStep[], prefix: string, chain: string[]): RoutineStep[] =>
    list.map((s) => {
      const id = prefix + s.id;
      if (!s.use || s.steps) return { ...s, id, ...(s.steps ? { steps: walk(s.steps.map((c) => ({ ...c, id: c.id.slice(c.id.lastIndexOf(".") + 1) })), `${id}.`, chain) } : {}) };
      const r = byId.get(s.use.routineId);
      if (!r || chain.includes(r.id) || chain.length > MAX_NESTING) return { ...s, id };
      const at = routineAt(r, s.use.version);
      return {
        ...s, id,
        use: { routineId: r.id, version: at.version, name: r.name, ...(at.guidelines.trim() ? { guidelines: at.guidelines.trim() } : {}) },
        steps: walk(at.steps, `${id}.`, [...chain, r.id]),
      };
    });
  return walk(steps, "", [selfId ?? ""]);
}

// ---------- parallel groups (docs/PARALLEL.md §1-2) ----------
// A parallel group is a maximal run of siblings: a head without flags.parallel, then every following step with it. A group
// of one is an ordinary sequential step. Siblings are numbered by stage (each step or group takes the next number), group
// members get letters: 1, 2a, 2b, 3.

/** Per sibling: joined to the one before it (flags.parallel); the first never is. */
export const joinedFlags = (steps: readonly { flags?: Pick<StepFlags, "parallel"> }[]): boolean[] =>
  steps.map((s, i) => i > 0 && !!s.flags?.parallel);

/**
 * Per sibling in Task.steps (one sibling list): an added step's own `parallel`, else its snapshot step's flags.parallel
 * (`byId`: the snapshot's steps by id, e.g. from flatSteps). The first never is joined.
 */
export const joinedStates = (states: readonly Pick<StepState, "stepId" | "parallel">[], byId: ReadonlyMap<string, Pick<RoutineStep, "flags">>): boolean[] =>
  states.map((s, i) => i > 0 && (s.parallel ?? !!byId.get(s.stepId)?.flags?.parallel));

/** Sibling indexes by stage: [false, false, true, false] → [[0], [1, 2], [3]]. */
export function stageGroups(joined: readonly boolean[]): number[][] {
  const out: number[][] = [];
  joined.forEach((j, i) => {
    const last = out.at(-1);
    if (j && last) last.push(i);
    else out.push([i]);
  });
  return out;
}

/** a…z, then aa, ab… (0 → "a", 26 → "aa"). */
const letters = (i: number): string => (i >= 26 ? letters(Math.floor(i / 26) - 1) : "") + String.fromCharCode(97 + (i % 26));

/** Stage labels per sibling: [false, false, true, false] → ["1", "2a", "2b", "3"]. */
export function stageLabels(joined: readonly boolean[]): string[] {
  const out: string[] = [];
  stageGroups(joined).forEach((g, n) => g.forEach((i, k) => (out[i] = `${n + 1}${g.length > 1 ? letters(k) : ""}`)));
  return out;
}

export interface FlatStep {
  step: RoutineStep;
  /** 0 = the routine's own steps. */
  depth: number;
  /** Stage label for display: "2", "2b" (a parallel group's member), nested "2b.1". */
  number: string;
  /** A member of a parallel group of 2 or more: the ids of every member of its group (itself included), in order. */
  group?: string[];
}
/** Every node of a (resolved) tree, depth first, parents before their children. */
export function flatSteps(steps: RoutineStep[]): FlatStep[] {
  const out: FlatStep[] = [];
  const walk = (list: RoutineStep[], depth: number, prefix: string) => {
    const joined = joinedFlags(list);
    const labels = stageLabels(joined);
    const groupOf = new Map<number, string[]>();
    for (const g of stageGroups(joined)) if (g.length > 1) g.forEach((i) => groupOf.set(i, g.map((k) => list[k]!.id)));
    list.forEach((s, i) => {
      const number = `${prefix}${labels[i]}`;
      const group = groupOf.get(i);
      out.push({ step: s, depth, number, ...(group ? { group } : {}) });
      if (s.steps?.length) walk(s.steps, depth + 1, `${number}.`);
    });
  };
  walk(steps, 0, "");
  return out;
}

/** Find a step anywhere in a tree by id. */
export const findStep = (steps: RoutineStep[], id: string): RoutineStep | undefined => flatSteps(steps).find((f) => f.step.id === id)?.step;

/**
 * The routine's own steps by kind (top level only): "6 steps · 2 parallel · 2 scripted · 1 nested". parallel = members of
 * parallel groups of 2 or more; stages = top-level stages (the total of "step 2a/3").
 */
export function stepCounts(steps: RoutineStep[]): { steps: number; parallel: number; scripted: number; nested: number; stages: number } {
  const groups = stageGroups(joinedFlags(steps));
  return {
    steps: steps.length,
    parallel: groups.filter((g) => g.length > 1).reduce((n, g) => n + g.length, 0),
    scripted: steps.filter((s) => stepKind(s) === "script").length,
    nested: steps.filter((s) => stepKind(s) === "routine").length,
    stages: groups.length,
  };
}

/** Saved routines whose current steps nest `routineId`, with the pinned version if any. */
export function usedIn(routineId: string, routines: Routine[]): { routine: Routine; version?: number }[] {
  return routines
    .filter((r) => !r.archived && r.id !== routineId)
    .flatMap((r) => {
      const s = r.steps.find((x) => x.use?.routineId === routineId);
      return s ? [{ routine: r, ...(s.use?.version ? { version: s.use.version } : {}) }] : [];
    });
}

const OPEN: StepStatus[] = ["pending", "active", "waiting"];
const FINISHED: StepStatus[] = ["done", "skipped", "failed"];

/**
 * A parent's status from its direct children's: waiting if one waits, active if one is active or some are finished
 * and others still pending, failed if one failed and none is open, done when all are done or skipped (skipped when
 * all were skipped). All pending → null (the parent keeps its own status).
 */
export function rollUpStatus(children: StepStatus[]): StepStatus | null {
  if (!children.length || children.every((s) => s === "pending")) return null;
  if (children.includes("waiting")) return "waiting";
  if (children.some((s) => OPEN.includes(s))) return "active";
  if (children.includes("failed")) return "failed";
  return children.every((s) => s === "skipped") ? "skipped" : "done";
}

/**
 * Step states after `changedId` changed: each ancestor's status rolls up from its direct children (nearest first),
 * with startedAt = its first child's start and finishedAt set only while finished. Pure.
 */
export function rollUpAncestors(states: StepState[], changedId: string, at: string): StepState[] {
  let out = states;
  for (let p = parentId(changedId); p; p = parentId(p)) {
    const pid = p;
    const children = out.filter((s) => parentId(s.stepId) === pid);
    const status = rollUpStatus(children.map((c) => c.status));
    if (!status) continue;
    out = out.map((s) => {
      if (s.stepId !== pid) return s;
      const next: StepState = { ...s, status };
      const started = children.map((c) => c.startedAt).filter(Boolean).sort()[0];
      if (started && !next.startedAt) next.startedAt = started;
      if (FINISHED.includes(status)) next.finishedAt = next.finishedAt ?? at;
      else delete next.finishedAt;
      return next;
    });
  }
  return out;
}

/** True when `id` is `ancestorId` or below it. */
export const isWithin = (id: string, ancestorId: string) => id === ancestorId || id.startsWith(`${ancestorId}.`);
