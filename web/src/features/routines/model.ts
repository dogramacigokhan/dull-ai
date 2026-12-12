import type {
  Routine,
  RoutineCategory,
  RoutineChangeSuggestion,
  RoutineOptimization,
  RoutineStep,
  Task,
  VersionAuthor,
} from "@shared/types";
import { joinedFlags, stageLabels } from "@shared/routineTree";
import { stepKey, stepsReducer } from "@/components/step-editor";
import { needsYou } from "@/lib/tasks";

// Pure logic of the Routines library and routine detail: labels, per-routine numbers from the tasks,
// the line diffs behind suggestion and optimizer cards, and what accepting a suggestion does.

/** The routine groups in their tab / filter order (owner, 2026-11-18; meanings in shared/types.ts RoutineCategory). */
export const CATEGORIES = [
  "quick",
  "feature",
  "design",
  "research",
  "release",
  "content",
] as const satisfies readonly RoutineCategory[];

export const CATEGORY_LABEL = {
  quick: "Quick",
  feature: "Features",
  design: "Design",
  research: "Research",
  release: "Release",
  content: "Content",
} as const satisfies Record<RoutineCategory, string>;

/** The favorites row (owner, 2026-11-18): favorite routines that aren't archived, by name. */
export const favoritesOf = (routines: readonly Routine[]) =>
  routines
    .filter((r) => r.favorite && !r.archived)
    .toSorted((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base", numeric: true }));

// ---------- numbers per routine ----------

const usesRoutine = (task: Task, routineId: string) => task.routine?.routineId === routineId;

export interface RoutineNumbers {
  /** Started tasks on this routine that are still going (queued / running / waiting). */
  running: number;
  needsYou: number;
  /** Open agent suggestions across its tasks. */
  suggestions: number;
  /** done / (done + failed) from the server's stats; null before any finished run. */
  success: number | null;
  /** Mean / min / max duration (ms) of its done tasks that have both times; null when none. */
  avgMs: number | null;
  minMs: number | null;
  maxMs: number | null;
}

export function routineNumbers(routine: Routine, tasks: readonly Task[]): RoutineNumbers {
  const mine = tasks.filter((t) => usesRoutine(t, routine.id));
  const durations = mine
    .filter((t) => t.status === "done" && t.startedAt && t.finishedAt)
    .map((t) => new Date(t.finishedAt!).getTime() - new Date(t.startedAt!).getTime())
    .filter((ms) => ms > 0);
  const finished = routine.stats.done + routine.stats.failed;
  return {
    running: mine.filter((t) => t.status === "queued" || t.status === "running" || t.status === "waiting")
      .length,
    needsYou: mine.filter(needsYou).length,
    suggestions: mine.reduce((n, t) => n + t.suggestions.filter((s) => s.status === "open").length, 0),
    success: finished ? routine.stats.done / finished : null,
    avgMs: durations.length ? durations.reduce((a, b) => a + b, 0) / durations.length : null,
    minMs: durations.length ? Math.min(...durations) : null,
    maxMs: durations.length ? Math.max(...durations) : null,
  };
}

/** Open agent suggestions for a routine, newest first, with the task they came from. */
export function openSuggestions(routineId: string, tasks: readonly Task[]) {
  return tasks
    .filter((t) => usesRoutine(t, routineId))
    .flatMap((task) =>
      task.suggestions.filter((s) => s.status === "open").map((suggestion) => ({ task, suggestion })),
    )
    .toSorted((a, b) => b.suggestion.at.localeCompare(a.suggestion.at));
}

/** Optimizer proposals waiting on a routine (Task.optimization aimed at it), newest first. */
export function optimizationsFor(routineId: string, tasks: readonly Task[]) {
  return tasks
    .filter((t): t is Task & { optimization: RoutineOptimization } => t.optimization?.routineId === routineId)
    .map((task) => ({ task, optimization: task.optimization }))
    .toSorted((a, b) => b.optimization.at.localeCompare(a.optimization.at));
}

/** Finished runs the optimizer can learn from (review / done / failed), newest first. */
export function finishedRuns(routineId: string, tasks: readonly Task[]) {
  return tasks
    .filter(
      (t) =>
        usesRoutine(t, routineId) && (t.status === "review" || t.status === "done" || t.status === "failed"),
    )
    .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

// ---------- versions by agents (docs/NESTED.md §3) ----------

/** How a version's author reads in the timeline and the library's recent changes. */
export interface AuthorLine {
  /** An agent or the optimizer made it: the sparkle. */
  ai: boolean;
  /** "by agent · from", "Improved after", "by the Dull agent", "by you"; null = say nothing (old versions). */
  text: string | null;
  /** The task it came from, named after `text` (a link). */
  task?: Pick<Task, "id" | "title" | "projectId">;
}

/** Absent = the owner, from before authors were recorded: nothing is said. The Dull agent's id is "dull". */
export function authorLine(author: VersionAuthor | undefined, tasks: readonly Task[]): AuthorLine {
  if (!author) return { ai: false, text: null };
  const task = author.taskId ? tasks.find((t) => t.id === author.taskId) : undefined;
  const from = task && { task: { id: task.id, title: task.title, projectId: task.projectId } };
  switch (author.by) {
    case "owner":
      return { ai: false, text: "by you" };
    case "optimizer":
      return from ? { ai: true, text: "Improved after", ...from } : { ai: true, text: "by the optimizer" };
    case "agent":
      if (from) return { ai: true, text: "by agent · from", ...from };
      return { ai: true, text: author.agentId === "dull" ? "by the Dull agent" : "by agent" };
  }
}

export interface AgentChange {
  routine: Routine;
  version: number;
  note: string;
  at: string;
  author: VersionAuthor;
  /** Restore target: the version before it; null when there is none (a routine an agent created). */
  restore: number | null;
}

const RECENT_DAYS = 7;

/**
 * The library's "Recent changes by agents": versions an agent or the optimizer made in the last 7 days across the
 * library (archived routines left out), newest first, at most `max`. The current version's time is the routine's
 * versionAt (older data: updatedAt).
 */
export function recentAgentChanges(routines: readonly Routine[], now: Date, max = 5): AgentChange[] {
  const since = now.getTime() - RECENT_DAYS * 86_400_000;
  return routines
    .filter((r) => !r.archived)
    .flatMap((routine) =>
      [
        {
          version: routine.version,
          note: routine.versionNote ?? "",
          at: routine.versionAt ?? routine.updatedAt,
          author: routine.versionAuthor,
        },
        ...routine.history.map((h) => ({ version: h.version, note: h.note, at: h.at, author: h.author })),
      ].flatMap(({ author, ...v }) =>
        author && author.by !== "owner" && Date.parse(v.at) >= since
          ? [
              {
                routine,
                ...v,
                author,
                restore: routine.history.some((h) => h.version === v.version - 1) ? v.version - 1 : null,
              },
            ]
          : [],
      ),
    )
    .toSorted((a, b) => b.at.localeCompare(a.at))
    .slice(0, max);
}

// ---------- diffs ----------

export type DiffOp<T> =
  | { kind: "same"; item: T; index: number }
  | { kind: "del"; item: T; index: number }
  | { kind: "add"; item: T; index: number };

/**
 * Longest-common-subsequence diff of two lists by key. `index` = position in the old list (del) or the new
 * list (same / add). Within a changed run, deletions come before additions.
 */
export function diff<T>(a: readonly T[], b: readonly T[], key: (item: T) => string): DiffOp<T>[] {
  const ka = a.map(key);
  const kb = b.map(key);
  // lcs[i][j] = LCS length of a[i..] and b[j..]
  const lcs = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      lcs[i]![j] = ka[i] === kb[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
  const ops: DiffOp<T>[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && ka[i] === kb[j]) {
      ops.push({ kind: "same", item: b[j]!, index: j });
      i++;
      j++;
    } else if (i < a.length && (j >= b.length || lcs[i + 1]![j]! >= lcs[i]![j + 1]!)) {
      ops.push({ kind: "del", item: a[i]!, index: i });
      i++;
    } else {
      ops.push({ kind: "add", item: b[j]!, index: j });
      j++;
    }
  }
  return ops;
}

export interface DiffLine {
  kind: "same" | "add" | "del";
  text: string;
  /** The step's stage label ("3", "2b") in the list the line belongs to; absent for guideline lines. */
  n?: string;
}

const nestName = (s: RoutineStep) => s.use?.name ?? s.use?.routineId ?? "";

/**
 * How a step changed kind or kind fields (docs/NESTED.md §1), in words: "now a script", "nests verify", "pins v2",
 * "script changed" …; "now parallel" / "no longer parallel" when only that flag did (docs/PARALLEL.md); "details
 * changed" when only text or other flags did.
 */
export function stepChangeText(before: RoutineStep, after: RoutineStep): string {
  const parallel = !!after.flags?.parallel;
  if (
    parallel !== !!before.flags?.parallel &&
    stepKey({ ...after, flags: { ...after.flags, parallel: !parallel } }) === stepKey(before)
  )
    return parallel ? "now parallel" : "no longer parallel";
  if (after.script && !before.script) return "now a script";
  if (after.use && before.use?.routineId !== after.use.routineId) return `nests ${nestName(after)}`;
  if (!after.script && before.script) return "no longer a script";
  if (!after.use && before.use) return "no longer nested";
  if (kindKey(before) === kindKey(after)) return "details changed";
  if (after.script) return "script changed";
  return after.use?.version ? `pins v${after.use.version}` : "follows the latest";
}

/** A step's script / nested routine alone, for comparing. */
const kindKey = (s: RoutineStep) => stepKey({ id: "", title: "", detail: "", script: s.script, use: s.use });

/** A new step's kind in words: " · script", " · nests verify"; nothing for an agent step. */
const kindSuffix = (s: RoutineStep) => (s.script ? " · script" : s.use ? ` · nests ${nestName(s)}` : "");

/**
 * Step list diff by title + instructions + flags + script + nested routine; a step whose title stayed but whose
 * details or kind changed is marked ("· details changed", "· now a script", "· nests verify").
 */
export function stepDiff(before: readonly RoutineStep[], after: readonly RoutineStep[]): DiffLine[] {
  const ops = diff(before, after, stepKey);
  const labelsBefore = stageLabels(joinedFlags(before));
  const labelsAfter = stageLabels(joinedFlags(after));
  const deleted = new Map(
    ops.filter((o) => o.kind === "del").map((o) => [o.item.title.trim(), o.item] as const),
  );
  return ops.map((o) => {
    const title = o.item.title.trim();
    const old = o.kind === "add" ? deleted.get(title) : undefined;
    return {
      kind: o.kind,
      n: (o.kind === "del" ? labelsBefore : labelsAfter)[o.index],
      text: old
        ? `${title} · ${stepChangeText(old, o.item)}`
        : o.kind === "add"
          ? `${title}${kindSuffix(o.item)}`
          : title,
    };
  });
}

const textLines = (text: string) =>
  text
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);

/** Guidelines (markdown) diff, line by line, ignoring blank lines and indentation. */
export function textDiff(before: string, after: string): DiffLine[] {
  return diff(textLines(before), textLines(after), (l) => l).map((o) => ({ kind: o.kind, text: o.item }));
}

export const hasChanges = (lines: readonly DiffLine[]) => lines.some((l) => l.kind !== "same");

/** The changed lines with `context` unchanged lines around each change; skipped runs become one "gap". */
export function withContext(lines: readonly DiffLine[], context = 1): (DiffLine | { kind: "gap" })[] {
  const keep = lines.map((_, i) =>
    lines.slice(Math.max(0, i - context), i + context + 1).some((l) => l.kind !== "same"),
  );
  const out: (DiffLine | { kind: "gap" })[] = [];
  lines.forEach((line, i) => {
    if (keep[i]) out.push(line);
    else if (out.at(-1)?.kind !== "gap" && i > 0) out.push({ kind: "gap" });
  });
  while (out.at(-1)?.kind === "gap") out.pop();
  return out;
}

// ---------- accepting an agent suggestion ----------

/**
 * The routine content after applying an agent's suggestion: add = a new step after `stepId` (or at the end),
 * remove / edit = that step (edit replaces its title), guideline = a new guideline line. null when the step it
 * names isn't in the routine any more (the owner can still dismiss it). Parallel groups stay intact like on the server
 * (the step editor's reducer): a step added between two members joins their group, removing a group's first step makes
 * the next member its head.
 */
export function applySuggestion(
  routine: Pick<Routine, "steps" | "guidelines">,
  suggestion: Pick<RoutineChangeSuggestion, "change" | "stepId" | "text">,
): { steps: RoutineStep[]; guidelines: string } | null {
  const text = suggestion.text.trim();
  const { steps, guidelines } = routine;
  const at = suggestion.stepId ? steps.findIndex((s) => s.id === suggestion.stepId) : -1;
  switch (suggestion.change) {
    case "add":
      if (!text) return null;
      return {
        steps: stepsReducer(steps, { type: "insert", index: at >= 0 ? at + 1 : steps.length, title: text }),
        guidelines,
      };
    case "remove":
      return at < 0
        ? null
        : { steps: stepsReducer(steps, { type: "remove", id: steps[at]!.id }), guidelines };
    case "edit":
      return at < 0 || !text
        ? null
        : {
            steps: stepsReducer(steps, { type: "update", id: steps[at]!.id, patch: { title: text } }),
            guidelines,
          };
    case "guideline": {
      if (!text) return null;
      const lines = textLines(guidelines);
      const bullet = lines.at(-1)?.startsWith("- ") && !text.startsWith("- ") ? "- " : "";
      return { steps, guidelines: [guidelines.trimEnd(), `${bullet}${text}`].filter(Boolean).join("\n") };
    }
  }
}
