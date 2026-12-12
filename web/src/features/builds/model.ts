// Pure Builds-page logic (no React): the launcher's values and commit picks, the start words (the Start field's own logic
// is in lib/schedule.ts), the branch groups and the builds list rows. Unit-tested in model.test.ts.
import { paramValueLabel } from "@shared/params";
import type { BuildBranch, BuildBranches, Routine, RoutineParam, Task } from "@shared/types";
import { clock } from "@/lib/format";
import { atLabel } from "@/lib/schedule";

const MIN = 60_000;

// ---------- launcher values ----------

/**
 * A stored value of a param that still fits it: an option that still exists, "on" / "off", any branch text (a half-typed
 * one stays while typing; the launcher won't start until it is a safe branch name, isSafeBranch).
 */
export function fitsParam(p: RoutineParam, value: unknown): value is string {
  if (typeof value !== "string") return false;
  if (p.kind === "choice") return Boolean(p.options?.some((o) => o.value === value));
  if (p.kind === "toggle") return value === "on" || value === "off";
  return true;
}

/** localStorage guard for the remembered picks: a flat object of strings. */
export const isStringRecord = (value: unknown): value is Record<string, string> =>
  typeof value === "object" &&
  value !== null &&
  !Array.isArray(value) &&
  Object.values(value).every((v) => typeof v === "string");

/** The launcher's values: the remembered picks that still fit the routine's params, each param's default for the rest. */
export function launcherValues(
  params: readonly RoutineParam[],
  stored: Readonly<Record<string, string>> | undefined,
): Record<string, string> {
  return Object.fromEntries(
    params.map((p) => {
      const v = stored?.[p.key];
      return [p.key, fitsParam(p, v) ? v : p.default];
    }),
  );
}

/**
 * What a build is, in words: the choice labels ("Development · Staging"), the branch, the commit it builds at (7
 * characters; from `commits`, branch param key → sha) and the toggles that are on.
 */
export function buildWhat(
  params: readonly RoutineParam[],
  values: Readonly<Record<string, string>>,
  commits?: Readonly<Record<string, string>>,
): { choices: string; branch: string | null; commit: string | null; toggles: string[] } {
  const value = (p: RoutineParam) => values[p.key] ?? "";
  const branch = params.find((p) => p.kind === "branch");
  const commit = branch && commits?.[branch.key];
  return {
    choices: params
      .filter((p) => p.kind === "choice" && value(p))
      .map((p) => paramValueLabel(p, value(p)))
      .join(" · "),
    branch: branch && value(branch) ? value(branch) : null,
    commit: commit ? commit.slice(0, 7) : null,
    toggles: params.filter((p) => p.kind === "toggle" && value(p) === "on").map((p) => p.label),
  };
}

// ---------- which commit ----------

/** A commit picked under a branch param, with the branch it was picked on (another branch = the latest again). */
export interface CommitPick {
  branch: string;
  /** Full sha (BuildCommit.sha). */
  sha: string;
}

const isCommitPick = (value: unknown): value is CommitPick =>
  typeof value === "object" &&
  value !== null &&
  typeof (value as CommitPick).branch === "string" &&
  typeof (value as CommitPick).sha === "string" &&
  /^[0-9a-f]{7,64}$/.test((value as CommitPick).sha);

/** localStorage guard for the remembered commit picks: branch param key → CommitPick. */
export const isCommitPicks = (value: unknown): value is Record<string, CommitPick> =>
  typeof value === "object" &&
  value !== null &&
  !Array.isArray(value) &&
  Object.values(value).every(isCommitPick);

/** The picks with `key` set to `pick`; null = back to "Latest when it starts". */
export function withPick(
  picks: Readonly<Record<string, CommitPick>>,
  key: string,
  pick: CommitPick | null,
): Record<string, CommitPick> {
  const rest = Object.fromEntries(Object.entries(picks).filter(([k]) => k !== key));
  return pick ? { ...rest, [key]: pick } : rest;
}

/**
 * The commits the launcher builds (StartBuildBody.commits: branch param key → sha): the picks of branch params still set
 * to the branch they were picked on. The others build their branch's latest when the build starts.
 */
export function pickedCommits(
  params: readonly RoutineParam[],
  values: Readonly<Record<string, string>>,
  picks: Readonly<Record<string, CommitPick>>,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const p of params) {
    const pick = p.kind === "branch" ? picks[p.key] : undefined;
    if (pick && pick.branch === values[p.key]) out[p.key] = pick.sha;
  }
  return out;
}

/** "34 min" from usualBuildMs; at least 1 min. */
export const minutes = (ms: number) => `${Math.max(1, Math.round(ms / MIN))} min`;

// ---------- when it starts ----------

/** The summary's start words and the button's label for the picked start. */
export function startCopy(
  choice:
    | { when: "now"; readyAt: Date | null }
    | { when: "after"; afterTitle: string | null }
    | { when: "at"; at: Date | null },
  now: Date,
): { start: string; ready: string | null; button: string } {
  switch (choice.when) {
    case "now":
      return {
        start: "starting now",
        ready: choice.readyAt ? clock(choice.readyAt) : null,
        button: "Start build",
      };
    case "after":
      return {
        start: choice.afterTitle
          ? `starting after "${choice.afterTitle}"`
          : "starting after the task you pick",
        ready: null,
        button: "Start after that task",
      };
    case "at": {
      const label = choice.at ? atLabel(choice.at, now) : null;
      return {
        start: label ? `starting ${label}` : "starting at the time you pick",
        ready: null,
        button: label ? `Schedule for ${label}` : "Schedule",
      };
    }
  }
}

// ---------- branches ----------

/**
 * The branches query says this PC can't list the branches (git failed, or no folder here: an empty list): branch params
 * are typed as free text then, and build their latest commit.
 */
export const noBranchList = (query: { isError: boolean; data?: BuildBranches | undefined }) =>
  query.isError || query.data?.branches.length === 0;

export interface BranchGroup {
  id: "main" | "releases" | "others";
  title: string;
  branches: BuildBranch[];
}

/**
 * The branch sheet's groups, newest commit first: Main (the param's default branch), Releases (rc/*), Others. A query
 * keeps the branches whose name contains it (any case); empty groups are left out.
 */
export function groupBranches(branches: readonly BuildBranch[], mainName: string, query = ""): BranchGroup[] {
  const q = query.trim().toLowerCase();
  const shown = branches
    .filter((b) => !q || b.name.toLowerCase().includes(q))
    .toSorted((a, b) => b.at.localeCompare(a.at));
  const groups: BranchGroup[] = [
    { id: "main", title: "Main", branches: shown.filter((b) => b.name === mainName) },
    {
      id: "releases",
      title: "Releases",
      branches: shown.filter((b) => b.name !== mainName && b.name.startsWith("rc/")),
    },
    {
      id: "others",
      title: "Others",
      branches: shown.filter((b) => b.name !== mainName && !b.name.startsWith("rc/")),
    },
  ];
  return groups.filter((g) => g.branches.length > 0);
}

// ---------- the builds list ----------

/**
 * A build task's row state: building (its scripts run; an agent asked to look into it keeps it here too), after a task,
 * scheduled, queued (waits for its computer or a free slot), ready, failed, cancelled (stopped before a step ran) or
 * stopped.
 */
export type BuildState =
  "building" | "after" | "scheduled" | "queued" | "ready" | "failed" | "cancelled" | "stopped";

export function buildState(task: Pick<Task, "status" | "startAt" | "startAfter" | "steps">): BuildState {
  switch (task.status) {
    case "draft":
    case "queued":
      return task.startAfter ? "after" : task.startAt ? "scheduled" : "queued";
    case "running":
    case "waiting":
    case "paused":
      return "building";
    case "review":
    case "done":
      return "ready";
    case "failed":
      return "failed";
    case "stopped":
      return task.steps.some((s) => s.startedAt || s.status !== "pending") ? "stopped" : "cancelled";
  }
}

/** A build routine's tasks (not drafts), newest first, at most `max`. */
export function routineBuilds(tasks: readonly Task[], routineId: string, max = 10): Task[] {
  return tasks
    .filter((t) => t.routine?.routineId === routineId && t.status !== "draft")
    .toSorted((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, max);
}

/** The page header's counts over every build task: building now, waiting to start (after a task, scheduled, queued). */
export function buildCounts(tasks: readonly Task[], buildRoutineIds: ReadonlySet<string>) {
  let building = 0;
  let waiting = 0;
  for (const t of tasks) {
    if (!t.routine?.routineId || !buildRoutineIds.has(t.routine.routineId)) continue;
    const state = buildState(t);
    if (state === "building") building++;
    else if (state === "after" || state === "scheduled" || state === "queued") waiting++;
  }
  return { building, waiting };
}

/** A failure as the row shows it: the first line (mono) and the rest. */
export function failureText(error: string | null): { first: string; rest: string } {
  const [first = "", ...rest] = (error ?? "").trim().split("\n");
  return { first: first.trim(), rest: rest.join(" ").trim() };
}

/** Where a failed build stopped: its failed step's title ("Unity build"), if one is marked failed. */
export function failedStepTitle(task: Pick<Task, "steps" | "routine">): string | null {
  const failed = task.steps.find((s) => s.status === "failed");
  if (!failed) return null;
  return failed.title ?? task.routine?.steps.find((s) => s.id === failed.stepId)?.title ?? null;
}

/** The launcher card's element id ("Build again" scrolls to it). */
export const launcherId = (routineId: string) => `launcher-${routineId}`;

/** The launcher's remembered picks per routine on this device (lib/usePref; "Build again" writes it too). */
export const paramsPrefKey = (routineId: string) => `builds.params.${routineId}`;

/** The launcher's commit picks per routine on this device (branch param key → CommitPick); Start clears them. */
export const commitPrefKey = (routineId: string) => `builds.commit.${routineId}`;

/** "Build again": the task's params that still fit the routine (the launcher fills the rest with defaults). */
export function againValues(routine: Pick<Routine, "params">, task: Pick<Task, "params">) {
  return launcherValues(routine.params ?? [], task.params);
}

/** "Build again": the commits the task built at (Task.pinnedCommits) as picks on its branches, for branch params still there. */
export function againCommits(
  routine: Pick<Routine, "params">,
  task: Pick<Task, "params" | "pinnedCommits">,
): Record<string, CommitPick> {
  const out: Record<string, CommitPick> = {};
  for (const p of routine.params ?? []) {
    const sha = task.pinnedCommits?.[p.key];
    const branch = task.params?.[p.key];
    if (p.kind === "branch" && sha && branch) out[p.key] = { branch, sha };
  }
  return out;
}

/** The message "Ask an agent" sends to a failed build (it opens a coordinator with the build's script results). */
export const ASK_AGENT_TEXT =
  "This build failed. Please look into the failure: read the failing step's output in the log, find the cause and tell me what to change.";
