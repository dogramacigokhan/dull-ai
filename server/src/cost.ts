/**
 * A task's cost (d-0129): Task.costUsd is the sum of all its sessions plus what its extensions' rows say their work cost
 * (TaskEvent kind "ext"). A result's `total_cost_usd` is cumulative per query() process; a resumed session's first result
 * may carry the session's earlier total over (HANDOFF §5), but that isn't guaranteed (another session in the same folder,
 * another Claude folder). A fresh session (context reset, a move) starts at $0. Pure: agent.ts applies costStep at every result,
 * store.ts recomputes old tasks once.
 */
import type { TaskEventEnvelope } from "../../shared/types.ts";

/** What one result adds to the task, and the session's total from now on (Task.sessionCostUsd). */
export interface CostStep { deltaUsd: number; sessionCostUsd: number }

const usd = (n: unknown) => (typeof n === "number" && Number.isFinite(n) && n > 0 ? n : 0);

/**
 * One result's share. chainUsd: Task.sessionCostUsd; seenUsd: this process's previous result total (null before its
 * first); resumed: the process was opened with `resume`; totalUsd: the result's total_cost_usd.
 * - Later results in a process: the rise since the previous one.
 * - A process's first result: a resume whose total is at least the chain carried it over, so only the rise counts; else
 *   (a fresh session, or a resume that started from $0) all of it.
 * - A total below the one it is measured from started over: all of it (the recompute splits there too). Never negative.
 */
export function costStep(chainUsd: number, seenUsd: number | null, resumed: boolean, totalUsd: number): CostStep {
  const total = usd(totalUsd);
  const from = seenUsd !== null ? usd(seenUsd) : resumed ? usd(chainUsd) : 0;
  return { deltaUsd: total >= from ? total - from : total, sessionCostUsd: total };
}

/** The rows costFromEvents reads: a log filtered by these substrings before parsing loses none of them. */
export const COST_ROW_NEEDLES = ['"kind":"result"', '"kind":"ext"', "Context reset"] as const;

/**
 * A task's cost recomputed from its log (tasks saved before costStep): result rows in order make segments, split at a
 * "Context reset" system row (a fresh session) or a total below the previous one (a new process that didn't carry it
 * over); each segment counts its highest total. Extensions' rows add their costUsd: the latest row's per ext + key (the
 * row replaces the earlier ones, so one without a cost counts 0), and every row's that has no key. lastTotalUsd: the last
 * segment's last total (0 when it has no result yet), the chain a resume continues from.
 */
export function costFromEvents(rows: TaskEventEnvelope[]): { costUsd: number; lastTotalUsd: number } {
  let done = 0; // closed segments' maxima
  let max = 0;
  let last = 0;
  const extRows = new Map<string, number>(); // ext + key → its latest row's cost
  let loose = 0; // extensions' rows without a key
  for (const { event: e } of rows) {
    if (e.kind === "ext") { if (e.key === undefined) loose += usd(e.costUsd); else extRows.set(`${e.ext}\n${e.key}`, usd(e.costUsd)); }
    else if (e.kind === "system" && e.text.startsWith("Context reset")) { done += max; max = 0; last = 0; }
    else if (e.kind === "result") {
      const total = usd(e.costUsd);
      if (total < last) { done += max; max = 0; }
      max = Math.max(max, total);
      last = total;
    }
  }
  const extras = [...extRows.values()].reduce((s, n) => s + n, loose);
  return { costUsd: done + max + extras, lastTotalUsd: last };
}
