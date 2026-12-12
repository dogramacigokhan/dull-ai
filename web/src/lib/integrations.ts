// The integrations Dull found (AppState.integrations, docs/INTEGRATIONS.md) as the app shows them: a task's work per
// integration (its jobs, usage report, or the report it ended without), names with their article, the dashboard's job
// count, a job's send fields in one line, an integration's status in Settings. Pure (no React).
import type { FleetJob, IntegrationInfo, IntegrationReport, IntegrationState, Task } from "@shared/types";
import type { Tone } from "@/components/status";

/** GET /api/integrations/:id/icon (only when IntegrationInfo.hasIcon). */
export const integrationIconUrl = (integrationId: string) =>
  `/api/integrations/${encodeURIComponent(integrationId)}/icon`;

type Named = Pick<IntegrationInfo, "id" | "name">;

/** An integration's name; a job saved before integrations (no id) or one whose adapter went away reads by its id. */
export const integrationName = (integrationId: string | undefined, list: readonly Named[]) =>
  (integrationId && list.find((i) => i.id === integrationId)?.name) || integrationId || "Integration";

/** "an Example fleet", "a Cursor": the article by the name's first letter. */
export const withArticle = (name: string) => `${/^[aeiou]/i.test(name) ? "an" : "a"} ${name}`;

/** One integration's part of a task: the jobs it got, the coordinator's usage report, or when it ended without one. */
export interface IntegrationWork {
  /** IntegrationInfo.id ("" for jobs saved before integrations). */
  id: string;
  name: string;
  jobs: FleetJob[];
  report?: IntegrationReport;
  /** Task.integrationReportMissing: when the task ended without this integration's report (ISO). */
  missing?: string;
}

/**
 * A task's integration work, one entry per integration: in the order of its first job, then the ones with only a report
 * or a missing report. Empty for a task without any (Dull's own project, nothing installed).
 */
export function integrationWork(
  task: Pick<Task, "fleet" | "integrationReports" | "integrationReportMissing">,
  list: readonly Named[],
): IntegrationWork[] {
  const byId = new Map<string, IntegrationWork>();
  const entry = (id: string) => {
    let w = byId.get(id);
    if (!w) {
      w = { id, name: integrationName(id, list), jobs: [] };
      byId.set(id, w);
    }
    return w;
  };
  for (const job of task.fleet ?? []) entry(job.integration ?? "").jobs.push(job);
  for (const [id, report] of Object.entries(task.integrationReports ?? {})) entry(id).report = report;
  for (const [id, at] of Object.entries(task.integrationReportMissing ?? {})) {
    if (!task.integrationReports?.[id]) entry(id).missing = at;
  }
  return [...byId.values()];
}

/** The task panel / run rail heading: the one integration's name, else "Integrations". */
export const integrationWorkTitle = (work: readonly IntegrationWork[]) =>
  work.length === 1 ? work[0]!.name : "Integrations";

/** "Ended without an Example fleet report". */
export const reportMissingLine = (name: string) => `Ended without ${withArticle(name)} report`;

/**
 * The dashboard's count of unfinished jobs: "3 on Example fleet" while they all went to one integration, else "5 jobs";
 * null without any.
 */
export function jobsCount(
  jobs: readonly Pick<FleetJob, "integration">[],
  list: readonly Named[],
): { n: number; label: string } | null {
  if (!jobs.length) return null;
  const ids = new Set(jobs.map((j) => j.integration ?? ""));
  if (ids.size === 1) return { n: jobs.length, label: `on ${integrationName(jobs[0]!.integration, list)}` };
  return { n: jobs.length, label: jobs.length === 1 ? "job" : "jobs" };
}

const MAX_FIELD = 60;

const fieldValue = (v: unknown): string | null => {
  if (typeof v === "string") return v.trim() ? v.trim() : null;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  if (Array.isArray(v)) {
    const parts = v.map(fieldValue).filter((p): p is string => p !== null);
    return parts.length ? parts.join(", ") : null;
  }
  return null;
};

/**
 * A job's send fields (FleetJob.fields, the manifest's send.fields) in one line: "needs: android, ios · priority: high".
 * Objects and empty values are left out; a long value is cut. Null when nothing is left.
 */
export function fieldsLine(fields: Record<string, unknown> | undefined): string | null {
  const parts = Object.entries(fields ?? {}).flatMap(([key, v]) => {
    const value = fieldValue(v);
    if (value === null) return [];
    return [`${key}: ${value.length > MAX_FIELD ? `${value.slice(0, MAX_FIELD - 1)}…` : value}`];
  });
  return parts.length ? parts.join(" · ") : null;
}

const STATE = {
  off: { label: "Off", tone: "neutral" },
  connecting: { label: "Connecting…", tone: "accent" },
  ready: { label: "Ready", tone: "green" },
  refused: { label: "Refused", tone: "amber" },
  error: { label: "Error", tone: "red" },
} as const satisfies Record<IntegrationState, { label: string; tone: Tone }>;

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * An integration's status in Settings: invalid (the manifest's problem), off (the server's why: switched off, another
 * platform, its tool missing, not available), or its connection state with the adapter's last line.
 */
export function integrationStatus(i: IntegrationInfo): { label: string; tone: Tone; line?: string } {
  if (i.problem) return { label: "Invalid integration.json", tone: "red", line: i.problem };
  const line = i.line ? capital(i.line) : undefined;
  if (!i.on) return { label: "Off", tone: i.enabled ? "amber" : "neutral", ...(line ? { line } : {}) };
  return { ...STATE[i.state], ...(line ? { line } : {}) };
}

/** Retry shows while it is on and not ready (a connect that isn't ready is retried every 5 minutes anyway). */
export const canRetry = (i: Pick<IntegrationInfo, "on" | "state">) => i.on && i.state !== "ready";

/** Where the owner's adapters go: `<data folder>/integrations`, with the data folder's own separator. */
export function dataAdapterFolder(dataDir: string): string {
  const sep = dataDir.includes("\\") && !dataDir.includes("/") ? "\\" : "/";
  return `${dataDir.replace(/[\\/]+$/, "")}${sep}integrations`;
}
