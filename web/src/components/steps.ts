import type {
  RoutineStep,
  ScriptRun,
  StepScript,
  StepState as StepProgress,
  Task,
  TaskEventEnvelope,
} from "@shared/types";
import {
  flatSteps,
  joinedFlags,
  joinedStates,
  parentId,
  stageGroups,
  stageLabels,
  stepKind,
  type StepKind,
} from "@shared/routineTree";
import { duration, durationBetween } from "@/lib/format";
import { topLevelSteps } from "@/lib/tasks";
import { STEP_STATE, type StepState } from "./status";

/** Where a parallel group's member sits on the group's rail (docs/PARALLEL.md §5). */
export type RailAt = "first" | "mid" | "last";

/** One step as StepLines / StepsTracker draw it. Nested routine steps carry their own steps as `children`. */
export interface StepLine {
  /** stepId (unique within the task; nested steps have dotted ids, "s2.s1"). */
  id: string;
  /** Stage number among its siblings (2 for "2a" and "2b"); null for a step the coordinator added (git-branch mark). */
  n: number | null;
  /** Its own label among its siblings: "2", or "2a" in a parallel group; null for an added step. */
  label: string | null;
  /** Position for labels: "2b", or "2b.4" inside a nested routine; null for an added step. */
  num: string | null;
  /** A member of a parallel group of 2 or more siblings: its place on the group's rail and the group's size. */
  group?: { at: RailAt; size: number };
  title: string;
  state: StepState;
  /** Right column: how long it took (done) or has been going (now / wait). */
  end?: string;
  /** One line from the latest milestone report about this step. */
  report?: string;
  /** When that step last finished or started (ISO). */
  at?: string;
  diverted?: StepProgress["diverted"];
  /** The routine's instructions for the step. */
  detail?: string;
  kind: StepKind;
  /** Script steps: who did it ("agent" = the script failed and the agent took over). */
  via?: StepProgress["via"];
  /** Script steps: the latest run by the server (exit code, duration). */
  script?: StepProgress["script"];
  /** `fleet` steps: the t-Ns that did it, or why it stayed local (fleetEvidence). */
  fleet?: StepProgress["fleet"];
  /** Nested routine steps: the routine (its id when the name isn't known) and the version used or pinned. */
  nest?: { routineId: string; name: string; version?: number };
  /** Nested routine steps of a resolved tree: its steps (absent when the routine couldn't be resolved). */
  children?: StepLine[];
  /** A top-level step of archived earlier work (StepState.archivedAt): numbered among the archived ones, not current. */
  archived?: true;
}

const kindOf = (s: RoutineStep): Pick<StepLine, "kind" | "nest"> => ({
  kind: stepKind(s),
  ...(s.use
    ? {
        nest: {
          routineId: s.use.routineId,
          name: s.use.name ?? s.use.routineId,
          ...(s.use.version ? { version: s.use.version } : {}),
        },
      }
    : {}),
});

/** Each sibling's place in its parallel group (groups of 2 or more; undefined for the rest). */
export function railPlaces(joined: readonly boolean[]): (StepLine["group"] | undefined)[] {
  const out: (StepLine["group"] | undefined)[] = joined.map(() => undefined);
  for (const g of stageGroups(joined))
    if (g.length > 1)
      g.forEach((i, k) => {
        out[i] = { at: k === 0 ? "first" : k === g.length - 1 ? "last" : "mid", size: g.length };
      });
  return out;
}

/** A sibling label's stage number: "2b" → 2. */
const stageOf = (label: string) => Number.parseInt(label, 10);

/** A routine's steps before any run (routine tiles, read-only tracker): all "todo"; a resolved tree keeps its children. */
export function routineStepLines(steps: RoutineStep[], prefix = ""): StepLine[] {
  const joined = joinedFlags(steps);
  const labels = stageLabels(joined);
  const places = railPlaces(joined);
  return steps.map((s, i) => {
    const label = labels[i]!;
    const num = `${prefix}${label}`;
    const group = places[i];
    return {
      id: s.id,
      n: stageOf(label),
      label,
      num,
      ...(group ? { group } : {}),
      title: s.title,
      state: "todo",
      detail: s.detail,
      ...kindOf(s),
      ...(s.steps ? { children: routineStepLines(s.steps, `${num}.`) } : {}),
    };
  });
}

/**
 * A task's steps in run order, as a tree: the server's StepState list (which includes steps the coordinator added,
 * in place, and one state per nested step, parents rolled up) named from the routine snapshot. Top-level lines
 * only; a nested routine's steps are its line's `children`. Before the first run (no StepState yet) the
 * snapshot's steps are shown as todo. Labels follow Task.steps, so a revise that removes or reorders steps renumbers
 * them: each sibling list's routine steps by stage among themselves ("2a", "2b.1", as the snapshot's when nothing was
 * revised); added steps have none. Parallel groups (the rail) are runs of siblings as they are listed, an added step
 * joining the one before with its own `parallel` (shared joinedStates). Archived steps (Earlier work) come first,
 * marked `archived` and numbered among themselves; the current steps follow, numbered from 1.
 */
export function taskStepLines(task: Pick<Task, "routine" | "steps">, now: Date): StepLine[] {
  const routineSteps = task.routine?.steps ?? [];
  if (task.steps.length === 0) return routineStepLines(routineSteps);
  const byId = new Map(flatSteps(routineSteps).map((f) => [f.step.id, f.step]));
  const top = new Set(topLevelSteps(task.steps));
  const kids = new Map<string, StepProgress[]>();
  for (const s of task.steps) {
    const parent = parentId(s.stepId);
    if (top.has(s) || !parent) continue;
    kids.set(parent, [...(kids.get(parent) ?? []), s]);
  }

  const lines = (states: StepProgress[], prefix: string): StepLine[] => {
    const places = railPlaces(joinedStates(states, byId));
    const routine = states.filter((s) => byId.has(s.stepId) && s.diverted?.kind !== "added");
    const routineLabels = stageLabels(joinedStates(routine, byId));
    const labels = new Map(routine.map((s, i) => [s.stepId, routineLabels[i]!]));
    return states.map((s, i) => {
      const step = byId.get(s.stepId);
      const label = labels.get(s.stepId) ?? null;
      const num = label === null ? null : `${prefix}${label}`;
      const state = STEP_STATE[s.status];
      const running = state === "now" || state === "wait";
      const children = kids.get(s.stepId);
      const group = places[i];
      return {
        id: s.stepId,
        n: label === null ? null : stageOf(label),
        label,
        num,
        ...(group ? { group } : {}),
        title: s.title ?? step?.title ?? s.stepId,
        state,
        end:
          s.startedAt && s.finishedAt && state === "done"
            ? durationBetween(s.startedAt, s.finishedAt)
            : s.startedAt && running
              ? durationBetween(s.startedAt, now)
              : undefined,
        report: s.report,
        at: s.finishedAt ?? s.startedAt,
        diverted: s.diverted,
        detail: step?.detail,
        ...(step ? kindOf(step) : { kind: "agent" as const }),
        ...(s.via ? { via: s.via } : {}),
        ...(s.script ? { script: s.script } : {}),
        ...(s.fleet ? { fleet: s.fleet } : {}),
        ...(children ? { children: lines(children, num === null ? "" : `${num}.`) } : {}),
      };
    });
  };
  const tops = task.steps.filter((s) => top.has(s));
  return [
    ...lines(
      tops.filter((s) => s.archivedAt),
      "",
    ).map((l) => ({ ...l, archived: true as const })),
    ...lines(
      tops.filter((s) => !s.archivedAt),
      "",
    ),
  ];
}

/** A nested step's direct children: done (or skipped) out of all. */
export function childProgress(line: StepLine): { done: number; total: number } {
  const kids = line.children ?? [];
  return { done: kids.filter((k) => k.state === "done" || k.state === "skip").length, total: kids.length };
}

/** Lines by stage: a parallel group's members together, every other line alone. */
export function stageChunks(lines: readonly StepLine[]): StepLine[][] {
  const out: StepLine[][] = [];
  for (const line of lines) {
    const last = out.at(-1);
    if (line.group && line.group.at !== "first" && last?.[0]?.group) last.push(line);
    else out.push([line]);
  }
  return out;
}

/** The current top-level stages ("2a/3": 3); archived lines don't count. */
export const stageTotal = (lines: readonly StepLine[]) =>
  Math.max(0, ...lines.map((l) => (l.archived ? 0 : (l.n ?? 0))));

const finished = (l: StepLine) => l.state === "done" || l.state === "skip";

/**
 * What the tracker folds into its "Earlier work" row: the archived lines and, with `foldFinished`, the current lines'
 * leading stages whose every member is done or skipped; `current` is the rest, in order.
 */
export function earlierSplit(
  lines: readonly StepLine[],
  foldFinished: boolean,
): { earlier: StepLine[]; current: StepLine[] } {
  const earlier = lines.filter((l) => l.archived);
  const rest = lines.filter((l) => !l.archived);
  if (!foldFinished) return { earlier, current: rest };
  const chunks = stageChunks(rest);
  const open = chunks.findIndex((c) => !c.every(finished));
  const folded = (open === -1 ? chunks : chunks.slice(0, open)).flat();
  return { earlier: [...earlier, ...folded], current: rest.slice(folded.length) };
}

/** A line anywhere in the tree by step id. */
export function findLine(lines: readonly StepLine[], id: string): StepLine | undefined {
  for (const l of lines) {
    if (l.id === id) return l;
    const deep = l.children && findLine(l.children, id);
    if (deep) return deep;
  }
  return undefined;
}

const isCurrent = (l: StepLine) => l.state === "now" || l.state === "wait";

/** The first line `pick` matches and the other members of its parallel group that it matches (in order). */
export function pickStage(lines: readonly StepLine[], pick: (l: StepLine) => boolean): StepLine[] {
  return (
    stageChunks(lines)
      .find((c) => c.some(pick))
      ?.filter(pick) ?? []
  );
}

/**
 * The steps being worked on, as deep as they go ("2.4 Smoke test" inside "2 Release build"): the first current step
 * and every other current member of its parallel group ("2a" + "2b"); empty when none.
 */
export function currentLines(lines: readonly StepLine[]): StepLine[] {
  return pickStage(lines, isCurrent).flatMap((l) => {
    const deep = l.children ? currentLines(l.children) : [];
    return deep.length ? deep : [l];
  });
}

/** The (first) step being worked on, as deep as it goes; undefined when none. */
export const currentLine = (lines: readonly StepLine[]): StepLine | undefined => currentLines(lines)[0];

/** Current steps in a few words: "2a + 2b", the first one's title and how many more there are. */
export interface CurrentText {
  /** "2a + 2b", "2.4"; null when none of them has a number (added steps). */
  num: string | null;
  title: string;
  more: number;
}
export function currentText(current: readonly StepLine[]): CurrentText | undefined {
  const [first] = current;
  if (!first) return undefined;
  const nums = current.flatMap((l) => (l.num === null ? [] : [l.num]));
  return { num: nums.length ? nums.join(" + ") : null, title: first.title, more: current.length - 1 };
}

/** A `fleet` step's evidence in one line: "Fleet: t-14, t-15", "Kept local (quick iteration): <reason>", or both. */
export function fleetEvidence(fleet: NonNullable<StepLine["fleet"]>): string {
  return [
    fleet.jobs?.length ? `Fleet: ${fleet.jobs.join(", ")}` : "",
    fleet.keptLocal ? `Kept local (${fleet.keptLocal.category}): ${fleet.keptLocal.reason}` : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

/** A script step's facts as the routine detail and the step sheet show them. */
export function scriptFacts(script: StepScript): { label: string; value: string }[] {
  const sec = script.timeoutSec ?? 600;
  return [
    { label: "Shell", value: script.shell ?? "bash" },
    { label: "Folder", value: script.cwd?.trim() || "./" },
    { label: "Timeout", value: sec % 60 === 0 ? `${sec / 60}m` : `${sec}s` },
  ];
}

/** A step as labels name it: "2.3 Build bundle" (dotted number + title); the raw id when it isn't in the tree. */
export function stepLabel(lines: readonly StepLine[], stepId: string): string {
  const line = findLine(lines, stepId);
  if (!line) return stepId;
  return line.num ? `${line.num} ${line.title}` : line.title;
}

/** A script run that didn't pass (red): a non-zero exit, a timeout, a guard block, or it couldn't start. Stopped is neutral. */
export const scriptFailed = (outcome: ScriptRun["outcome"]) => outcome !== "ok" && outcome !== "stopped";

/** The latest run of a script step in the task's log (newest last); undefined when it has none. */
export function latestScriptRun(log: readonly TaskEventEnvelope[], stepId: string): ScriptRun | undefined {
  for (let i = log.length - 1; i >= 0; i--) {
    const e = log[i]!.event;
    if (e.kind === "script" && e.run.stepId === stepId) return e.run;
  }
  return undefined;
}

/** A script run in a few words: "exit 0 · 12s", "timed out · 10m", "blocked by the guard". */
export function scriptOutcome(run: Pick<ScriptRun, "outcome" | "exitCode" | "durationMs">): string {
  const took = duration(run.durationMs);
  switch (run.outcome) {
    case "ok":
    case "failed":
      return `exit ${run.exitCode ?? "?"} · ${took}`;
    case "timeout":
      return `timed out · ${took}`;
    case "stopped":
      return `stopped · ${took}`;
    case "blocked":
      return "blocked by the guard";
    case "error":
      return "couldn't start";
  }
}
