// The task panel's Activity tab: log entries as compact timeline rows (moved from dashboard/labels.ts).
import type { ScriptRun, TaskEvent, TaskEventEnvelope } from "@shared/types";
import { REQUEST_KIND } from "@/components/labels";
import { statusInfo, type Tone } from "@/components/status";
import { scriptFailed } from "@/components/steps";
import { extRowKey } from "@/ext";
import { usd } from "@/lib/format";
import { withdrawnSeqs } from "@/lib/queued";

export interface ActivityRow {
  key: number;
  at: string;
  tone?: Tone;
  text: string;
  /** Shown as inline code after the text (a command, a path). */
  code?: string;
  /**
   * A script run (text = the step, "2.3 Build bundle"): a terminal mark instead of the dot, the outcome, a quiet
   * "autopilot" / "agent", and a tap opens its sheet.
   */
  script?: ScriptRun;
}

const DECISION: Record<string, string> = {
  allow: "Approved",
  allow_always: "Always allowed",
  deny: "Denied",
  answered: "Answered",
  cancelled: "Cancelled",
};

/** "You: <first line>", "You: <first line> · 2 files", or "You attached 2 files" for files alone (d-0096). */
function ownerLine(text: string, files: number): string {
  const count = `${files} file${files === 1 ? "" : "s"}`;
  const line = text.trim().split("\n")[0];
  if (!line) return files ? `You attached ${count}` : "You:";
  return files ? `You: ${line} · ${count}` : `You: ${line}`;
}

/**
 * One log entry as a compact timeline row; null for rows the timeline skips (streamed text, tool results).
 * `stepTitle` names a step ("2.3 Build bundle").
 */
function activityRow(env: TaskEventEnvelope, stepTitle: (stepId: string) => string): ActivityRow | null {
  const row = (text: string, tone?: Tone, code?: string): ActivityRow => ({
    key: env.seq,
    at: env.at,
    tone,
    text,
    code,
  });
  const e = env.event;
  switch (e.kind) {
    case "request":
      return row(`${REQUEST_KIND[e.request.kind]} asked`, "amber", e.request.summary || e.request.title);
    case "request_resolved":
      return row(DECISION[e.decision] ?? e.decision, e.decision === "deny" ? "red" : "green", e.note);
    case "report": {
      const title = e.report.stepId === "task" ? "Task" : stepTitle(e.report.stepId);
      const bullet = e.report.bullets[0];
      return row(
        `${title} · ${statusInfo(e.report.status).label.toLowerCase()}${bullet ? ` — ${bullet}` : ""}`,
        e.report.status === "done" ? "green" : e.report.status === "failed" ? "red" : undefined,
      );
    }
    case "step":
      return row(`${stepTitle(e.stepId)} · ${statusInfo(e.status).label.toLowerCase()}`);
    case "script":
      // the panel adds the outcome (red when it didn't pass) and autopilot / agent after the step
      return {
        ...row(
          stepTitle(e.run.stepId),
          e.run.outcome === "ok" ? "green" : scriptFailed(e.run.outcome) ? "red" : undefined,
        ),
        script: e.run,
      };
    case "status":
      return row(`${statusInfo(e.status).label}${e.detail ? ` · ${e.detail}` : ""}`);
    case "tool":
      return row(e.name, e.parentToolUseId ? undefined : "accent", e.summary || undefined);
    case "suggestion":
      return row(`Routine suggestion · ${e.suggestion.text}`);
    case "system":
    case "ext": // an extension's row: its plain text (rows with one key are one row: activityRows)
      return row(e.text);
    case "user":
      return row(ownerLine(e.text, e.attachments?.length ?? 0));
    case "user_withdrawn":
      return null;
    case "agent_message":
      return row(`${e.dir === "in" ? "From" : "To"} ${e.peerName}: ${e.text.split("\n")[0]}`, "accent");
    case "result":
      return row(e.ok ? `Turn finished · ${usd(e.costUsd)}` : "Turn failed", e.ok ? undefined : "red");
    case "error":
      return row(e.message, "red");
    case "text":
    case "tool_result":
      return null;
  }
}

/** What the rows of one thing share: an extension's ext + key (extRowKey). null = a row of its own. */
const sharedKey = (e: TaskEvent): string | null => (e.kind === "ext" ? extRowKey(e) : null);

/**
 * The timeline, newest first, at most `max` rows. An extension's rows with one key are one row at their start that
 * shows their latest state. A message the owner took back is left out.
 */
export function activityRows(
  log: readonly TaskEventEnvelope[],
  stepTitle: (stepId: string) => string,
  max: number,
): ActivityRow[] {
  const latest = new Map<string, TaskEvent>();
  for (const { event: e } of log) {
    const shared = sharedKey(e);
    if (shared !== null) latest.set(shared, e);
  }
  const withdrawn = withdrawnSeqs(log);
  const shown = new Set<string>();
  const rows: ActivityRow[] = [];
  for (const env of log) {
    const e = env.event;
    if (e.kind === "user" && withdrawn.has(env.seq)) continue;
    const shared = sharedKey(e);
    if (shared !== null) {
      if (shown.has(shared)) continue;
      shown.add(shared);
    }
    const r = activityRow(shared === null ? env : { ...env, event: latest.get(shared) ?? e }, stepTitle);
    if (r) rows.push(r);
  }
  return rows.toReversed().slice(0, max);
}
