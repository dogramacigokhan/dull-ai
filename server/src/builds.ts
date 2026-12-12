// Builds (owner, 2026-11-18; docs/PRODUCT.md §18): a routine with `build` runs its script steps on one computer with no
// agent; the owner picks its params (Routine.params) on Library › Builds, or an agent calls start_build. This module is
// pure (validation and texts); buildStart.ts starts builds and lists branches, agent.ts runs them (autopilot, no session).
import type { Routine, RoutineParam, RoutineParamOption, RoutineStep, Task, TaskStatus } from "../../shared/types.ts";
import {
  commitEnvName, isSafeBranch, MAX_OPTIONS, MAX_PARAMS, MAX_SCHEDULE_DAYS, MIN_OPTIONS, PARAM_KEY, paramDefaults, paramEnvName,
} from "../../shared/params.ts";
import { flatSteps, resolveTree, stepKind } from "../../shared/routineTree.ts";
import { badRequest, clip, oneLine } from "./util.ts";
import { RESULT_PREFIXES } from "./legacy.ts";

const CONTROL = /[\u0000-\u001f\u007f]/;
const text = (v: unknown, max: number) => (typeof v === "string" ? clip(oneLine(v), max) : "");

// ---------- params ----------
/**
 * Routine.params from a request (REST, save_routine): ≤ 6, keys ^[A-Z][A-Z_]*$ (lower case is upper-cased) and unique, a
 * label, kind choice (2-8 options with unique values, no control characters; default = one of them, absent = the first),
 * toggle (default "on" | "off", absent = "off") or branch (default a safe branch name, required); no key may be a branch
 * param's key + "_COMMIT" (that env is the branch's pinned commit). Throws a 400 with the reason.
 */
export function normalizeParams(v: unknown): RoutineParam[] {
  if (v == null) return [];
  if (!Array.isArray(v)) throw badRequest("params must be a list.");
  if (v.length > MAX_PARAMS) throw badRequest(`A routine takes at most ${MAX_PARAMS} params.`);
  const keys = new Set<string>();
  const out = v.map((raw, i): RoutineParam => {
    const p = (raw && typeof raw === "object" ? raw : {}) as Partial<RoutineParam>;
    const key = typeof p.key === "string" ? p.key.trim().toUpperCase() : "";
    if (!PARAM_KEY.test(key) || key.length > 40)
      throw badRequest(`Param ${key || `#${i + 1}`}: the key is capital letters and _ only, starting with a letter (e.g. BUILD).`);
    if (keys.has(key)) throw badRequest(`Param ${key} is there twice.`);
    keys.add(key);
    const label = text(p.label, 60);
    if (!label) throw badRequest(`Param ${key} needs a label.`);
    const hint = text(p.hint, 200);
    const base = { key, label, ...(hint ? { hint } : {}) };
    const given = typeof p.default === "string" ? p.default.trim() : p.default == null ? "" : String(p.default);
    if (p.kind === "choice") {
      const list = Array.isArray(p.options) ? p.options : [];
      if (list.length < MIN_OPTIONS || list.length > MAX_OPTIONS) throw badRequest(`Param ${key}: a choice has ${MIN_OPTIONS} to ${MAX_OPTIONS} options.`);
      const options = list.map((o): RoutineParamOption => {
        const x = (o && typeof o === "object" ? o : {}) as Partial<RoutineParamOption>;
        const value = typeof x.value === "string" ? x.value.trim() : "";
        if (!value || value.length > 100 || CONTROL.test(value)) throw badRequest(`Param ${key}: every option needs a value (one line, ≤ 100 characters).`);
        const hintText = text(x.hint, 200);
        return { value, label: text(x.label, 60) || value, ...(hintText ? { hint: hintText } : {}) };
      });
      if (new Set(options.map((o) => o.value)).size !== options.length) throw badRequest(`Param ${key}: two options have the same value.`);
      const def = given || options[0]!.value;
      if (!options.some((o) => o.value === def)) throw badRequest(`Param ${key}: the default "${clip(def, 40)}" isn't one of its options.`);
      return { ...base, kind: "choice", options, default: def };
    }
    if (p.kind === "toggle") {
      const def = given || "off";
      if (def !== "on" && def !== "off") throw badRequest(`Param ${key}: a toggle's default is "on" or "off".`);
      return { ...base, kind: "toggle", default: def };
    }
    if (p.kind === "branch") {
      if (!isSafeBranch(given)) throw badRequest(`Param ${key}: a branch needs a default branch name (letters, digits, . _ / -), e.g. master.`);
      return { ...base, kind: "branch", default: given };
    }
    throw badRequest(`Param ${key}: kind is "choice", "branch" or "toggle".`);
  });
  for (const branch of out.filter((x) => x.kind === "branch")) {
    const taken = out.find((x) => x.key === `${branch.key}_COMMIT`);
    if (taken) throw badRequest(`Param ${taken.key}: scripts get ${commitEnvName(branch.key)} as branch ${branch.key}'s pinned commit, so pick another key.`);
  }
  return out;
}

/** One value for a param: a choice by value (or, ignoring case, by value or label), toggles on/off/true/false/yes/no, branches checked. */
function paramValue(p: RoutineParam, v: unknown): string {
  const s = typeof v === "boolean" ? (v ? "on" : "off") : String(v).trim();
  if (p.kind === "choice") {
    const options = p.options ?? [];
    const o = options.find((x) => x.value === s) ?? options.find((x) => x.value.toLowerCase() === s.toLowerCase() || x.label.toLowerCase() === s.toLowerCase());
    if (!o) throw badRequest(`${p.label} (${p.key}) is one of: ${options.map((x) => x.value).join(", ")}.`);
    return o.value;
  }
  if (p.kind === "toggle") {
    const l = s.toLowerCase();
    if (["on", "true", "yes", "1"].includes(l)) return "on";
    if (["off", "false", "no", "0"].includes(l)) return "off";
    throw badRequest(`${p.label} (${p.key}) is "on" or "off".`);
  }
  if (!isSafeBranch(s)) throw badRequest(`${p.label} (${p.key}): "${clip(s, 60)}" isn't a branch name git takes safely (letters, digits, . _ / -).`);
  return s;
}

/**
 * A run's values: every param's default, then the given ones (keys in any case; "" / null = the default). Unknown keys and
 * bad values are a 400 with the reason.
 */
export function paramValues(params: readonly RoutineParam[], given: unknown): Record<string, string> {
  const raw = given ?? {};
  if (typeof raw !== "object" || Array.isArray(raw)) throw badRequest("params is an object of key: value.");
  const byKey = new Map(params.map((p) => [p.key, p]));
  const out = paramDefaults(params);
  for (const [k, v] of Object.entries(raw)) {
    const p = byKey.get(k.trim().toUpperCase());
    if (!p) throw badRequest(`Unknown param "${clip(k, 40)}". Params: ${params.map((x) => x.key).join(", ") || "none"}.`);
    if (v == null || v === "") continue;
    out[p.key] = paramValue(p, v);
  }
  return out;
}

const branchKeys = (params: readonly RoutineParam[]) => params.filter((p) => p.kind === "branch").map((p) => p.key);
/** pin's / commits' 400 for a key that isn't a branch param. */
const notBranch = (field: string, key: string, branches: string[]) =>
  `${field}: "${clip(key, 40)}" isn't a branch param (${branches.length ? `branch params: ${branches.join(", ")}` : "this routine has none"}): ` +
  "only a branch builds at a commit.";

/**
 * StartBuildBody.pin → the branch param keys to build at origin's commit now (any case, each once); absent = none. Anything
 * that isn't a branch param's key is a 400.
 */
export function pinKeys(params: readonly RoutineParam[], given: unknown): string[] {
  if (given == null) return [];
  if (!Array.isArray(given)) throw badRequest("pin is a list of branch param keys, e.g. [\"BRANCH\"].");
  const branches = branchKeys(params);
  const keys = [...new Set(given.map((k) => String(k).trim().toUpperCase()))];
  const bad = keys.find((k) => !branches.includes(k));
  if (bad !== undefined) throw badRequest(notBranch("pin", bad, branches));
  return keys;
}

/** A commit sha as the owner may pick it (StartBuildBody.commits): 7-64 hex characters, lower case. */
const PICKED_SHA = /^[0-9a-f]{7,64}$/;

/**
 * StartBuildBody.commits → branch param key (any case) → the picked sha (lower case); absent = none. A key that isn't a
 * branch param, or a sha that isn't 7-64 hex characters, is a 400. Whether it is a commit on the branch is buildStart's.
 */
export function commitPicks(params: readonly RoutineParam[], given: unknown): Record<string, string> {
  if (given == null) return {};
  if (typeof given !== "object" || Array.isArray(given))
    throw badRequest("commits is branch param key → commit sha, e.g. { \"BRANCH\": \"abc1234\" }.");
  const branches = branchKeys(params);
  const out: Record<string, string> = {};
  for (const [raw, value] of Object.entries(given)) {
    const key = raw.trim().toUpperCase();
    if (!branches.includes(key)) throw badRequest(notBranch("commits", key, branches));
    const sha = typeof value === "string" ? value.trim().toLowerCase() : "";
    if (!PICKED_SHA.test(sha)) throw badRequest(`commits.${key}: "${clip(String(value), 70)}" isn't a commit sha (7-64 hex characters).`);
    out[key] = sha;
  }
  return out;
}

/** A full commit sha (SHA-1 or SHA-256), lower case. */
export const FULL_SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

/**
 * The env a task's scripts get for its params: DULL_PARAM_<KEY>=<value>, and for each pinned branch (Task.pinnedCommits)
 * DULL_PARAM_<KEY>_COMMIT=<sha> (only valid keys, string values and full shas).
 */
export function paramEnv(values: Record<string, string> | undefined, commits?: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(values ?? {})) if (PARAM_KEY.test(k) && typeof v === "string") out[paramEnvName(k)] = v;
  for (const [k, sha] of Object.entries(commits ?? {}))
    if (PARAM_KEY.test(k) && typeof sha === "string" && FULL_SHA.test(sha)) out[commitEnvName(k)] = sha;
  return out;
}

// ---------- build routines ----------
/**
 * Why these steps can't be a build routine's (null when they can): every leaf of the resolved tree must be a script step
 * (a nested routine that doesn't resolve counts as an agent step), and there must be one.
 */
export function buildStepsError(selfId: string | null, steps: RoutineStep[], routines: Routine[]): string | null {
  const leaves = flatSteps(resolveTree(steps, routines, selfId)).filter((f) => !f.step.steps?.length);
  if (!leaves.length) return "A build routine needs at least one script step.";
  const agent = leaves.find((f) => stepKind(f.step) !== "script");
  return agent ? `Step ${agent.number} "${clip(agent.step.title, 60)}" isn't a script step: a build routine runs scripts only (no agent).` : null;
}

// ---------- scheduling (generic: Task.startAt / startAfter) ----------
const FINISHED: TaskStatus[] = ["done", "review", "failed", "stopped"];

/**
 * Task.startAt from a request: null for none; an ISO time, or "HH:MM" (this PC's local time, the next one), in the future and
 * at most 14 days ahead; else a 400.
 */
export function parseStartAt(v: unknown, nowMs: number): string | null {
  if (v == null || v === "") return null;
  if (typeof v !== "string") throw badRequest("startAt is an ISO time, e.g. 2026-11-18T22:00:00+02:00.");
  const s = v.trim();
  let ms = NaN;
  const hm = /^(\d{1,2}):(\d{2})$/.exec(s);
  if (hm && +hm[1]! < 24 && +hm[2]! < 60) {
    const d = new Date(nowMs);
    d.setHours(+hm[1]!, +hm[2]!, 0, 0);
    if (d.getTime() <= nowMs) d.setDate(d.getDate() + 1);
    ms = d.getTime();
  } else if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(s)) ms = Date.parse(s);
  if (!Number.isFinite(ms)) throw badRequest(`startAt "${clip(s, 40)}" isn't a time: use ISO, e.g. 2026-11-18T22:00:00+02:00.`);
  if (ms <= nowMs) throw badRequest("startAt is in the past: leave it out to start now.");
  if (ms > nowMs + MAX_SCHEDULE_DAYS * 86_400_000) throw badRequest(`startAt is more than ${MAX_SCHEDULE_DAYS} days ahead.`);
  return new Date(ms).toISOString();
}

/**
 * Why a task can't wait for `afterId` (null when it can): it must exist, not be `selfId`, have started (not a draft) and not
 * be finished, and waiting for it must not make a loop.
 */
export function startAfterError(afterId: string, tasks: readonly Task[], selfId?: string): string | null {
  const a = tasks.find((t) => t.id === afterId);
  if (!a) return `No task "${clip(afterId, 40)}".`;
  if (a.id === selfId) return "A task can't wait for itself.";
  if (a.status === "draft") return `"${clip(a.title, 60)}" hasn't started yet: start it first, or start now.`;
  if (FINISHED.includes(a.status))
    return `"${clip(a.title, 60)}" is already ${a.status === "review" ? "ready for review" : a.status}: start now instead.`;
  for (let x: Task | undefined = a, n = 0; x?.startAfter && n < 50; n++) {
    if (x.startAfter === selfId) return `"${clip(a.title, 60)}" waits for this task: that would be a loop.`;
    const next: string = x.startAfter;
    x = tasks.find((t) => t.id === next);
  }
  return null;
}

// ---------- script output ----------
/** What one script run printed that matters: its result lines and the line that best says why it failed. */
export interface OutputScan {
  /** The last DULL_SUMMARY=… line's text (clipped to 300). */
  summary?: string;
  /** The last DULL_URL=… line's url (http / https only). */
  url?: string;
  /** The last DULL_COMMIT=… line's sha (7-40 hex characters, lower-cased). */
  commit?: string;
  /** The last line mentioning an error ("0 errors" lines left out), else the last non-empty line (clipped to 300). */
  line?: string;
}

const isHttpUrl = (s: string) => {
  try { return s.length <= 2000 && ["http:", "https:"].includes(new URL(s).protocol); } catch { return false; }
};
const RESULT_LINE = new RegExp(`^(?:${RESULT_PREFIXES.join("|")})(SUMMARY|URL|COMMIT)=(.*)$`); // DULL_ (and pre-Dull ROUTINES_) lines

/** Scan a run's whole output (colour codes, CRLF and progress-bar redraws dropped). */
export function scanOutput(output: string): OutputScan {
  const lines = output
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "")
    .split("\n")
    .map((l) => { const s = l.replace(/\r+$/, ""); return s.slice(s.lastIndexOf("\r") + 1).trim(); });
  const out: OutputScan = {};
  const plain: string[] = [];
  for (const l of lines) {
    const m = RESULT_LINE.exec(l);
    if (!m) { if (l) plain.push(l); continue; }
    const v = m[2]!.trim();
    if (m[1] === "SUMMARY" && v) out.summary = clip(oneLine(v), 300);
    if (m[1] === "URL" && isHttpUrl(v)) out.url = v;
    if (m[1] === "COMMIT" && /^[0-9a-f]{7,40}$/i.test(v)) out.commit = v.toLowerCase();
  }
  const line = [...plain].reverse().find((l) => /error/i.test(l) && !/\b0 errors?\b/i.test(l)) ?? plain.at(-1);
  if (line) out.line = clip(line, 300);
  return out;
}

/** A failed build's Task.error: "<what>: <outcome>" and, on a second line, the output line that says the most. */
export function buildFailure(what: string, outcome: string, line?: string): string {
  return line ? `${what}: ${outcome}\n${line}` : `${what}: ${outcome}`;
}

/**
 * The first message a coordinator gets when someone writes to a build that no agent has touched (before the continuation
 * note's task / steps sections): what ran where, how it ended, the script results.
 */
export function buildLead(t: Pick<Task, "status" | "error" | "result">, machine: string, runs: string): string {
  const ended = t.status === "failed" && t.error ? `It failed: ${oneLine(t.error)}`
    : t.status === "done" ? `It finished${t.result?.summary ? `: ${t.result.summary}` : "."}`
    : `Its status: ${t.status}.`;
  return [
    `This task is a build: its steps ran as scripts on ${machine} with no agent, and no agent has looked at it yet. ${ended}`,
    runs ? `Script runs (the latest of each):\n${runs}` : "",
    "The message below is why you're here: answer it. Run a step again only with run_script, and only when the message asks for it.",
  ].filter(Boolean).join("\n\n");
}
