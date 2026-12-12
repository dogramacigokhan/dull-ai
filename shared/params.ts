// Routine params and builds (owner, 2026-11-18; docs/PRODUCT.md §18): pure helpers shared by the server and the web app.
// Server: import from "../../shared/params.ts"; web: "@shared/params".
import type { Routine, RoutineParam, Task } from "./types.ts";

/** A param key: env DULL_PARAM_<KEY>. No digits: the runner forwards only DULL_[A-Z_]+ (runner/src/script.ts). */
export const PARAM_KEY = /^[A-Z][A-Z_]*$/;
/** At most this many params per routine. */
export const MAX_PARAMS = 6;
/** A choice param has 2..8 options. */
export const MIN_OPTIONS = 2;
export const MAX_OPTIONS = 8;
/** startAt at most this far ahead. */
export const MAX_SCHEDULE_DAYS = 14;

/**
 * A branch name that is safe to hand to git as a ref: letters, digits and . _ / - only, no "..", "//" or "@{", not starting
 * with "-", "/" or ".", not ending with "/", "." or ".lock", no part starting with ".", at most 200 characters.
 */
export function isSafeBranch(name: string): boolean {
  return (
    /^[A-Za-z0-9._/-]{1,200}$/.test(name) &&
    !name.includes("..") &&
    !name.includes("//") &&
    !/^[-/.]/.test(name) &&
    !/(\/|\.|\.lock)$/.test(name) &&
    !name.split("/").some((part) => part.startsWith("."))
  );
}

/**
 * A build no agent has touched (Task.build, no session, no turns): it runs scripts only and uses 0 tokens, so nothing shows
 * it as an agent (owner, 2026-11-18): no coordinator in agent lists, Messages, avatars or chat buttons, and agents can't
 * message it. Once the owner asks an agent and a session opens, it is a normal coordinator task.
 */
export const isScriptOnly = (t: Pick<Task, "build" | "sessionId" | "turns">): boolean => !!t.build && !t.sessionId && !t.turns;

/** What shows where a script-only build's agent would: "Scripts on Mac · no agent" (+ " · 0 tokens"). */
export const scriptOnlyText = (machineName: string, tokens = false) =>
  `Scripts on ${machineName} · no agent${tokens ? " · 0 tokens" : ""}`;

/** The env name of a param: DULL_PARAM_<KEY>. */
export const paramEnvName = (key: string) => `DULL_PARAM_${key}`;

/** The env name of a branch param's pinned commit (Task.pinnedCommits): DULL_PARAM_<KEY>_COMMIT. */
export const commitEnvName = (key: string) => `${paramEnvName(key)}_COMMIT`;

/** Every param's default value, by key. */
export function paramDefaults(params: readonly RoutineParam[]): Record<string, string> {
  return Object.fromEntries(params.map((p) => [p.key, p.default]));
}

/** How a value shows: a choice's option label, a toggle's "on" / "off", a branch as it is. */
export function paramValueLabel(p: RoutineParam, value: string): string {
  if (p.kind === "choice") return p.options?.find((o) => o.value === value)?.label ?? value;
  return value;
}

/**
 * A build task's title: "<routine> · <choice labels> · <branch>", plus " · <toggle label>" for every toggle that is on
 * (e.g. "iOS build · Development · Staging · master · Build & Run"). Missing values are left out.
 */
export function buildTitle(routineName: string, params: readonly RoutineParam[], values: Record<string, string>): string {
  const has = (p: RoutineParam) => typeof values[p.key] === "string" && values[p.key] !== "";
  const choices = params.filter((p) => p.kind === "choice" && has(p)).map((p) => paramValueLabel(p, values[p.key] ?? ""));
  const branches = params.filter((p) => p.kind === "branch" && has(p)).map((p) => values[p.key] ?? "");
  const toggles = params.filter((p) => p.kind === "toggle" && values[p.key] === "on").map((p) => p.label);
  return [routineName, ...choices, ...branches, ...toggles].join(" · ");
}

/**
 * "Usually 34 min": the median duration (startedAt → finishedAt) of the last `last` done runs of this build routine that no
 * agent touched (turns 0), with the same value of its first choice param as `values` (any value when it has none). null =
 * no such run yet.
 */
export function usualBuildMs(
  tasks: readonly Pick<Task, "routine" | "status" | "startedAt" | "finishedAt" | "params" | "turns">[],
  routine: Pick<Routine, "id" | "params">,
  values: Record<string, string> = {},
  last = 5,
): number | null {
  const first = routine.params?.find((p) => p.kind === "choice")?.key;
  const ms = tasks
    .filter((t) => t.routine?.routineId === routine.id && t.status === "done" && t.turns === 0 && t.startedAt && t.finishedAt)
    .filter((t) => !first || t.params?.[first] === (values[first] ?? routine.params?.find((p) => p.key === first)?.default))
    .sort((a, b) => (b.finishedAt ?? "").localeCompare(a.finishedAt ?? ""))
    .slice(0, last)
    .map((t) => Date.parse(t.finishedAt ?? "") - Date.parse(t.startedAt ?? ""))
    .filter((d) => Number.isFinite(d) && d >= 0)
    .sort((a, b) => a - b);
  if (!ms.length) return null;
  const mid = Math.floor(ms.length / 2);
  return ms.length % 2 ? (ms[mid] ?? null) : Math.round(((ms[mid - 1] ?? 0) + (ms[mid] ?? 0)) / 2);
}
