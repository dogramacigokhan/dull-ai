// Tasks saved before integrations (docs/INTEGRATIONS.md) named their usage report, its missing flag and the improvements
// draft after one integration: `<camel id>Report`, `<camel id>ReportMissing`, `<camel id>Draft` (an id "my-tool" gave
// "myToolReport"). Once an integration with that id is found, they fold into the generic fields, and each FleetJob without
// an `integration` gets the one whose job id pattern matches it (else the first found). Pure: the caller saves.
import type { FleetJob, IntegrationReport, Task } from "../../../shared/types.ts";
import { camelId } from "./manifest.ts";

const isRecord = (v: unknown): v is Record<string, any> => !!v && typeof v === "object" && !Array.isArray(v);

/** One task's older fields folded in, for the integrations known now (ids with their whole-job-id regex). True = changed. */
export function migrateIntegrationFields(t: Task, known: readonly { id: string; jobRe: RegExp }[]): boolean {
  if (!known.length) return false;
  const raw = t as unknown as Record<string, unknown>;
  let changed = false;
  for (const { id } of known) {
    const key = camelId(id);
    const report = raw[`${key}Report`], missing = raw[`${key}ReportMissing`], draft = raw[`${key}Draft`];
    if (isRecord(report) && typeof report.at === "string") {
      if (!t.integrationReports?.[id]) t.integrationReports = { ...t.integrationReports, [id]: report as unknown as IntegrationReport };
      delete raw[`${key}Report`];
      changed = true;
    }
    if (typeof missing === "string") {
      if (!t.integrationReportMissing?.[id]) t.integrationReportMissing = { ...t.integrationReportMissing, [id]: missing };
      delete raw[`${key}ReportMissing`];
      changed = true;
    }
    if (isRecord(draft) && typeof draft.writtenAt === "string" && typeof draft.print === "string") {
      if (!t.integrationDraft)
        t.integrationDraft = { integration: id, writtenAt: draft.writtenAt, print: draft.print, kind: draft.kind === id ? "integration" : "dull" };
      delete raw[`${key}Draft`];
      changed = true;
    }
  }
  if (t.fleet?.some((j) => !j.integration || "via" in j || "queuePath" in j || "needs" in j || "model" in j || "effort" in j)) {
    t.fleet = t.fleet.map((j) => migrateJob(j, known));
    changed = true;
  }
  return changed;
}

/** A job of older data: its integration found, its send fields under `fields`, the dropped `via` / `queuePath` gone. */
function migrateJob(j: FleetJob, known: readonly { id: string; jobRe: RegExp }[]): FleetJob {
  const { via: _, queuePath: __, needs, model, effort, ...rest } = j as FleetJob & Record<string, any>;
  const fields = { ...(needs !== undefined ? { needs } : {}), ...(model !== undefined ? { model } : {}), ...(effort !== undefined ? { effort } : {}), ...rest.fields };
  return {
    ...rest,
    integration: rest.integration ?? (known.find((k) => k.jobRe.test(j.id)) ?? known[0]).id,
    ...(Object.keys(fields).length ? { fields } : {}),
  };
}
