// Routine review stats (owner, 2026-11-14): one ReviewRun per review (daily or "Review now"): time, tokens + cost per
// model·effort, routines reviewed, versions saved, skipped days. Settings → Routine review → Stats reads
// GET /api/routines/review/runs. data/reviewRuns.json, newest first, last 365.
// curation.ts starts a run; dullAgent.ts tags the review message with a uuid and finishes the run at the result of
// the turn that consumed it (the SDK echoes user_message_uuids). SDK totals are cumulative per query() and carry over on
// resume (docs/HANDOFF.md §5), so a turn's usage = the result's modelUsage minus the totals before it.
import type { ModelUsage } from "@anthropic-ai/claude-agent-sdk";
import type { EffortLevel, ReviewModelUsage, ReviewRun, Routine } from "../../shared/types.ts";
import { db, persist } from "./store.ts";
import { DULL_AGENT } from "./messages.ts";
import { clip, newId, now, oneLine } from "./util.ts";

export const KEEP_RUNS = 365;
export const INTERRUPTED = "Interrupted (server restart)";

/** Cumulative per-model figures (a trimmed SDK modelUsage), kept between results and in dull-agent.json. */
export type UsageTotals = Record<string, { inputTokens: number; outputTokens: number; cacheReadInputTokens: number; cacheCreationInputTokens: number; costUSD: number }>;

// ---------- pure ----------
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const usd = (v: number) => Math.round(v * 1e6) / 1e6;

/** The SDK's modelUsage trimmed to what the deltas need. */
export function usageTotals(mu: Record<string, Partial<ModelUsage>> | undefined): UsageTotals {
  const out: UsageTotals = {};
  for (const [model, u] of Object.entries(mu ?? {})) {
    out[model] = {
      inputTokens: num(u.inputTokens), outputTokens: num(u.outputTokens), cacheReadInputTokens: num(u.cacheReadInputTokens),
      cacheCreationInputTokens: num(u.cacheCreationInputTokens), costUSD: num(u.costUSD),
    };
  }
  return out;
}

/** The session's main model among modelUsage keys (full ids; tolerant of suffixes, like context.ts contextMax). */
const isMain = (key: string, main: string | undefined) => {
  if (!main) return false;
  const k = key.toLowerCase(), m = main.toLowerCase();
  return k === m || k.includes(m) || m.includes(k);
};

/**
 * One turn's usage per model: the cumulative totals after it minus those before it. A model whose total is below its
 * baseline (the totals were reset) counts its current total; models without a change are left out. Effort goes on the
 * session's main model only.
 */
export function usageDelta(current: UsageTotals, baseline: UsageTotals, main: { model?: string; effort?: EffortLevel } = {}): ReviewModelUsage[] {
  const out: ReviewModelUsage[] = [];
  for (const [model, cur] of Object.entries(current)) {
    const base = baseline[model];
    const keys = Object.keys(cur) as (keyof typeof cur)[];
    const reset = !base || keys.some((k) => cur[k] < base[k]);
    const d = (k: keyof typeof cur) => (reset ? cur[k] : cur[k] - base[k]);
    const u: ReviewModelUsage = {
      model, ...(main.effort && isMain(model, main.model) ? { effort: main.effort } : {}),
      inputTokens: d("inputTokens"), outputTokens: d("outputTokens"), cacheReadTokens: d("cacheReadInputTokens"),
      cacheCreationTokens: d("cacheCreationInputTokens"), costUsd: usd(d("costUSD")),
    };
    if (u.inputTokens || u.outputTokens || u.cacheReadTokens || u.cacheCreationTokens || u.costUsd) out.push(u);
  }
  return out;
}

/** Routine versions `agentId` saved in (from, to]: current versions and history entries. */
export function agentVersions(routines: Routine[], from: string, to: string, agentId = DULL_AGENT): number {
  const t0 = Date.parse(from), t1 = Date.parse(to);
  const inRange = (at: string | undefined) => !!at && Date.parse(at) > t0 && Date.parse(at) <= t1;
  return routines.reduce((n, r) =>
    n + (r.versionAuthor?.agentId === agentId && inRange(r.versionAt) ? 1 : 0)
      + r.history.filter((h) => h.author?.agentId === agentId && inRange(h.at)).length, 0);
}

export interface TurnEnd {
  ok: boolean;
  error?: string;
  at: string;
  durationMs: number;
  turns: number;
  model?: string;
  effort?: EffortLevel;
  usage: ReviewModelUsage[];
  changes: number;
}

/** A running run, finished with its turn's figures. */
export function finishedRun(run: ReviewRun, t: TurnEnd): ReviewRun {
  return {
    ...run, status: t.ok ? "done" : "failed", finishedAt: t.at, durationMs: t.durationMs, turns: t.turns,
    ...(t.model ? { model: t.model } : {}), ...(t.effort ? { effort: t.effort } : {}),
    usage: t.usage, costUsd: usd(t.usage.reduce((s, u) => s + u.costUsd, 0)), changes: t.changes,
    ...(t.ok ? {} : { error: clip(oneLine(t.error || "Failed"), 300) }),
  };
}

/** Runs still running (or those of `ids`) → failed with `error`. */
export function failedRuns(runs: ReviewRun[], error: string, at: string, ids?: string[]): ReviewRun[] {
  return runs.map((r) => r.status === "running" && (!ids || ids.includes(r.id))
    ? { ...r, status: "failed", finishedAt: at, error: clip(oneLine(error), 300) } : r);
}

/** A run added (newest first, at most KEEP_RUNS) or replaced in place. */
export function withRun(runs: ReviewRun[], run: ReviewRun): ReviewRun[] {
  return runs.some((r) => r.id === run.id) ? runs.map((r) => (r.id === run.id ? run : r)) : [run, ...runs].slice(0, KEEP_RUNS);
}

/**
 * The pushed messages a result answers: those whose uuid the SDK echoes (user_message_uuids: every message the turn
 * consumed; else user_message_uuid), or, when the result carries neither, the oldest one (FIFO), unless the CLI still
 * reports it queued (queuedInputs.ts): then none, as for a turn the CLI started itself. Returns [answered, rest].
 */
export function answered<T extends { uuid: string; queued?: boolean }>(sent: T[], r: { user_message_uuid?: string; user_message_uuids?: string[] }): [T[], T[]] {
  const ids = r.user_message_uuids ?? (r.user_message_uuid ? [r.user_message_uuid] : null);
  if (!ids) return sent[0]?.queued ? [[], sent] : [sent.slice(0, 1), sent.slice(1)];
  return [sent.filter((s) => ids.includes(s.uuid)), sent.filter((s) => !ids.includes(s.uuid))];
}

/**
 * answered for a coordinator's result (d-0161). A successful one whose model never ran (num_turns 0: e.g. a resumed CLI
 * ending a turn for a closed session's background-task notification) can't have answered the owner: the inputs it took
 * that carry owner messages (seqs) stay in rest, marked echoed (and not queued: the CLI has them), for the turn that runs
 * next; housekeeping ones are taken. Any other result takes every echoed one too, whether it echoes them again or not.
 * Marks the inputs in place (Live.inputs' own). Returns [took, rest], each in push order.
 */
export function resultTook<T extends { uuid: string; queued?: boolean; seqs?: number[]; echoed?: boolean }>(
  sent: T[], r: { subtype: string; num_turns: number; user_message_uuid?: string; user_message_uuids?: string[] },
): [T[], T[]] {
  const [took] = answered(sent, r);
  if (r.subtype === "success" && r.num_turns === 0) {
    const held = took.filter((x) => x.seqs?.length);
    for (const x of held) { x.echoed = true; x.queued = false; }
    return [took.filter((x) => !held.includes(x)), sent.filter((x) => !took.includes(x) || held.includes(x))];
  }
  const all = sent.filter((x) => took.includes(x) || x.echoed);
  return [all, sent.filter((x) => !all.includes(x))];
}

// ---------- store ----------
function save(runs: ReviewRun[]) {
  db.reviewRuns = runs;
  persist("reviewRuns");
}

/** A review delivered (running) or skipped (nothing to review). */
export function addRun(r: Pick<ReviewRun, "asked" | "status" | "routines" | "at">): ReviewRun {
  const run: ReviewRun = { id: newId("rv"), ...r };
  save(withRun(db.reviewRuns, run));
  return run;
}

/** The review's turn ended; changes = versions the Dull agent saved since the run started. */
export function finishRun(id: string, t: Omit<TurnEnd, "changes">) {
  const run = db.reviewRuns.find((r) => r.id === id && r.status === "running");
  if (run) save(withRun(db.reviewRuns, finishedRun(run, { ...t, changes: agentVersions(db.routines, run.at, t.at) })));
}

/** Runs whose turn will never come (the session ended, the delivery failed). */
export function failRuns(ids: string[], error: string) {
  if (ids.length) save(failedRuns(db.reviewRuns, error, now(), ids));
}

/** On boot: a run still running was cut off by the restart. */
export function initReviewRuns() {
  if (db.reviewRuns.some((r) => r.status === "running")) save(failedRuns(db.reviewRuns, INTERRUPTED, now()));
}
