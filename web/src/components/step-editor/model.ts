import type { RoutineStep, StepFlags, StepScript, StepUse } from "@shared/types";
import { joinedFlags, stageGroups, stageLabels, stepKind, type StepKind } from "@shared/routineTree";

// The StepEditor's pure logic (no React): one reducer over a routine's step list plus the helpers the hosts
// need to save (cleanSteps) and to label changes (stepChange, countChanges). The editor is controlled: the
// host keeps `steps` and gets the reducer's result through onChange.

export type StepPatch = Partial<Pick<RoutineStep, "title" | "detail">> & {
  /** Replaces the step's flags; meaningless flags are dropped. */
  flags?: StepFlags;
  /** Replaces the step's script (it becomes a script step, docs/NESTED.md §1). */
  script?: StepScript;
  /** Replaces the routine it nests (it becomes a nested routine step). */
  use?: StepUse;
};

export type StepAction =
  /** Insert a new step before `index` (0 = at the start, steps.length = at the end); inside a parallel group it joins it. */
  | { type: "insert"; index: number; title: string }
  /** Patch a step; `flags.parallel` sets or clears its own "runs with the step above". */
  | { type: "update"; id: string; patch: StepPatch }
  /** Move the step at `from` to `to` (drag and drop, Move up / Move down). Out-of-range = no change. */
  | { type: "move"; from: number; to: number }
  | { type: "remove"; id: string }
  /**
   * Undo a remove: put the step back at its old index (clamped) with its own flags; a reused id gets a fresh one.
   * `ledNext` = it was the head of a parallel group (the step after it ran with it): it leads that group again.
   */
  | { type: "restore"; step: RoutineStep; index: number; ledNext?: boolean }
  /** Copy a step right after itself (into its parallel group, if it is in one). */
  | { type: "duplicate"; id: string }
  /**
   * Make the step an agent, script or nested routine step (the editor's kind switch). The other kind's field is
   * cleared, and so are a sub-agent and the fleet flag (agent steps only); a new routine step nests `routineId` ("" =
   * not picked yet).
   */
  | { type: "kind"; id: string; kind: StepKind; routineId?: string };

/**
 * A fresh id in the server's own style ("s<n>", see server/src/routines.ts normalizeSteps), one above every
 * numbered id in `steps` and `taken`.
 */
export function nextStepId(steps: readonly RoutineStep[], taken: readonly string[] = []): string {
  let max = 0;
  for (const id of [...steps.map((s) => s.id), ...taken]) {
    const n = Number(/^s(\d+)$/.exec(id)?.[1] ?? 0);
    if (n > max) max = n;
  }
  return `s${max + 1}`;
}

/** Only meaningful flags survive; nothing left = undefined (as the server stores them). */
export function normalizeFlags(flags: StepFlags | undefined): StepFlags | undefined {
  const out: StepFlags = {};
  if (flags?.askBeforeContinuing) out.askBeforeContinuing = true;
  const sub = flags?.subAgent?.trim();
  if (sub) out.subAgent = sub;
  if (flags?.parallel) out.parallel = true;
  if (flags?.fleet) out.fleet = true;
  return out.askBeforeContinuing || out.subAgent || out.parallel || out.fleet ? out : undefined;
}

function withFlags(step: RoutineStep, flags: StepFlags | undefined): RoutineStep {
  const { flags: _old, ...rest } = step;
  const clean = normalizeFlags(flags);
  return clean ? { ...rest, flags: clean } : rest;
}

/** The step as an agent step: no script, no nested routine (nor its resolved steps). */
function withoutKind(step: RoutineStep): RoutineStep {
  const { script: _script, use: _use, steps: _steps, ...rest } = step;
  return rest;
}

const clamp = (n: number, max: number) => Math.max(0, Math.min(max, n));

// ---- parallel groups (docs/PARALLEL.md §5) ----
// Edits work on group keys instead of flags: each step's key names its parallel group (the head's id), so a group
// stays intact whatever moves around it, and the flags are written again from the keys after every edit.

/** Each step's parallel group, as the id of the group's first step. */
function groupKeys(steps: readonly RoutineStep[]): string[] {
  const joined = joinedFlags(steps);
  let key = "";
  return steps.map((s, i) => (key = joined[i] ? key : s.id));
}

/** A key no other step has: the step runs on its own. */
const ownKey = (id: string) => `\u0000${id}`;

/** The steps with flags.parallel set from `keys` (joined = same key as the step before); the first never has it. */
function regroup(steps: readonly RoutineStep[], keys: readonly string[]): RoutineStep[] {
  return steps.map((s, i) => {
    const parallel = i > 0 && keys[i] === keys[i - 1];
    return !!s.flags?.parallel === parallel ? s : withFlags(s, { ...s.flags, parallel });
  });
}

/** The group a step put at `index` (between keys[index - 1] and keys[index]) lands in: the one around it, else its own. */
const gapKey = (keys: readonly string[], index: number, own: string) =>
  index > 0 && index < keys.length && keys[index - 1] === keys[index] ? keys[index]! : own;

export function stepsReducer(steps: RoutineStep[], action: StepAction): RoutineStep[] {
  const keys = groupKeys(steps);
  switch (action.type) {
    case "insert": {
      const title = action.title.trim();
      if (!title) return steps;
      const step: RoutineStep = { id: nextStepId(steps), title, detail: "" };
      const index = clamp(action.index, steps.length);
      return regroup(
        steps.toSpliced(index, 0, step),
        keys.toSpliced(index, 0, gapKey(keys, index, ownKey(step.id))),
      );
    }
    case "update": {
      const next = steps.map((s) => {
        if (s.id !== action.id) return s;
        const { flags, script, use, ...text } = action.patch;
        let next: RoutineStep = { ...s, ...text };
        if (script) next = { ...withoutKind(next), script };
        if (use) next = { ...withoutKind(next), use };
        return "flags" in action.patch ? withFlags(next, flags) : next;
      });
      // the flags say it: the step joins the group above it, or leads its own from here on
      return regroup(next, groupKeys(next));
    }
    case "kind":
      return steps.map((s) => {
        if (s.id !== action.id || stepKind(s) === action.kind) return s;
        const agent = withoutKind(s);
        if (action.kind === "agent") return agent;
        const plain = withFlags(agent, { ...agent.flags, subAgent: undefined, fleet: undefined });
        return action.kind === "script"
          ? { ...plain, script: { run: "" } }
          : { ...plain, use: { routineId: action.routineId ?? "" } };
      });
    case "move": {
      const { from, to } = action;
      const last = steps.length - 1;
      if (from === to || from < 0 || from > last || to < 0 || to > last) return steps;
      const moved = steps[from]!;
      const own = keys[from]!;
      const rest = keys.toSpliced(from, 1);
      // between two members of a group: it joins that group; next to one of its own group's: it stays; else alone
      const around = gapKey(rest, to, "");
      const key = around || (rest[to - 1] === own || rest[to] === own ? own : ownKey(moved.id));
      return regroup(steps.toSpliced(from, 1).toSpliced(to, 0, moved), rest.toSpliced(to, 0, key));
    }
    case "remove": {
      const index = steps.findIndex((s) => s.id === action.id);
      if (index < 0) return steps;
      // the head's group goes on without it: the next member leads it
      return regroup(steps.toSpliced(index, 1), keys.toSpliced(index, 1));
    }
    case "restore": {
      const reused = steps.some((s) => s.id === action.step.id);
      const step = reused ? { ...action.step, id: nextStepId(steps, [action.step.id]) } : action.step;
      const index = clamp(action.index, steps.length);
      const key = action.step.flags?.parallel && index > 0 ? keys[index - 1]! : ownKey(step.id);
      const next = keys.toSpliced(index, 0, key);
      if (action.ledNext) {
        const led = next[index + 1];
        for (let i = index + 1; i < next.length && next[i] === led; i++) next[i] = key;
      }
      return regroup(steps.toSpliced(index, 0, step), next);
    }
    case "duplicate": {
      const index = steps.findIndex((s) => s.id === action.id);
      if (index < 0) return steps;
      const copy = { ...steps[index]!, id: nextStepId(steps) };
      const key = keys[index]!;
      const grouped = keys[index - 1] === key || keys[index + 1] === key;
      return regroup(
        steps.toSpliced(index + 1, 0, copy),
        keys.toSpliced(index + 1, 0, grouped ? key : ownKey(copy.id)),
      );
    }
  }
}

/** The step's parallel group in the editor: its number badge, its place on the rail and the hint under its switch. */
export interface StepPlace {
  /** "2a" (stage label). */
  label: string;
  /** In a group of 2 or more: first / mid / last on the rail. */
  rail?: "first" | "mid" | "last";
  /** Joined to the step above: "Starts together with step 2a; step 3 waits for the whole group." */
  hint?: string;
}

const list = (labels: string[]) =>
  labels.length < 2 ? labels.join("") : `${labels.slice(0, -1).join(", ")} and ${labels.at(-1)}`;

/** Every step's StepPlace, from the current flags. */
export function stepPlaces(steps: readonly RoutineStep[]): StepPlace[] {
  const joined = joinedFlags(steps);
  const labels = stageLabels(joined);
  const out: StepPlace[] = labels.map((label) => ({ label }));
  const groups = stageGroups(joined);
  groups.forEach((g, n) => {
    if (g.length < 2) return;
    const after = groups[n + 1]?.[0];
    g.forEach((i, k) => {
      const others = g.filter((j) => j !== i).map((j) => labels[j]!);
      out[i]!.rail = k === 0 ? "first" : k === g.length - 1 ? "last" : "mid";
      if (k > 0)
        out[i]!.hint =
          `Starts together with ${others.length > 1 ? "steps" : "step"} ${list(others)}` +
          (after === undefined ? "." : `; step ${labels[after]} waits for the whole group.`);
    });
  });
  return out;
}

export const DEFAULT_TIMEOUT_SEC = 600;

/**
 * A script or nested routine as saved: a script keeps its trimmed command and only the options that differ from
 * the defaults (bash, the task's folder, 10 minutes); a nested routine its id and pinned version. A script without
 * a command or a routine step without a routine becomes an agent step.
 */
function cleanKind(step: RoutineStep): RoutineStep {
  const { script, use } = step;
  const agent = withoutKind(step);
  if (use?.routineId)
    return { ...agent, use: { routineId: use.routineId, ...(use.version ? { version: use.version } : {}) } };
  const run = script?.run.trim();
  if (!script || !run) return agent;
  const cwd = script.cwd?.trim();
  return {
    ...agent,
    script: {
      run,
      ...(script.shell && script.shell !== "bash" ? { shell: script.shell } : {}),
      ...(cwd ? { cwd } : {}),
      ...(script.timeoutSec && script.timeoutSec !== DEFAULT_TIMEOUT_SEC
        ? { timeoutSec: script.timeoutSec }
        : {}),
    },
  };
}

/**
 * Ready to save: trimmed text, untitled steps dropped (the server drops them too; parallel groups stay as they
 * were, without them), flags normalized, scripts and nested routines kept (cleanKind).
 */
export function cleanSteps(steps: readonly RoutineStep[]): RoutineStep[] {
  const keys = groupKeys(steps);
  const kept = steps.flatMap((s, i) => (s.title.trim() ? [{ s, key: keys[i]! }] : []));
  return regroup(
    kept.map(({ s }) =>
      cleanKind(withFlags({ ...s, title: s.title.trim(), detail: s.detail.trim() }, s.flags)),
    ),
    kept.map(({ key }) => key),
  );
}

/** Can't be saved as it is: no title, a script without a command, or a routine step without a routine. */
export const isIncomplete = (s: RoutineStep) =>
  !s.title.trim() ||
  (s.script !== undefined && !s.script.run.trim()) ||
  (s.use !== undefined && !s.use.routineId);

/** What a step says, for comparing two versions of it: text, flags, script and nested routine (defaults filled in). */
export const stepKey = (s: RoutineStep) =>
  JSON.stringify([
    s.title.trim(),
    s.detail.trim(),
    !!s.flags?.askBeforeContinuing,
    s.flags?.subAgent?.trim() ?? "",
    !!s.flags?.parallel,
    !!s.flags?.fleet,
    s.use ? [s.use.routineId, s.use.version ?? null] : null,
    s.script
      ? [
          s.script.run.trim(),
          s.script.shell ?? "bash",
          s.script.cwd?.trim() ?? "",
          s.script.timeoutSec ?? DEFAULT_TIMEOUT_SEC,
        ]
      : null,
  ]);

/** How a step differs from the saved list: new (id not in it), edited (same id, other content) or not at all. */
export function stepChange(original: readonly RoutineStep[], step: RoutineStep): "added" | "edited" | null {
  const before = original.find((s) => s.id === step.id);
  if (!before) return "added";
  return stepKey(before) === stepKey(step) ? null : "edited";
}

/** Unsaved changes for the sheet's sub line: added + removed + edited steps, + 1 when the order changed. */
export function countChanges(original: readonly RoutineStep[], steps: readonly RoutineStep[]): number {
  const ids = new Set(steps.map((s) => s.id));
  const removed = original.filter((s) => !ids.has(s.id)).length;
  const changed = steps.filter((s) => stepChange(original, s) !== null).length;
  const kept = new Set(original.map((s) => s.id));
  const orderBefore = original.filter((s) => ids.has(s.id)).map((s) => s.id);
  const orderNow = steps.filter((s) => kept.has(s.id)).map((s) => s.id);
  const reordered = orderBefore.some((id, i) => orderNow[i] !== id);
  return removed + changed + (reordered ? 1 : 0);
}
