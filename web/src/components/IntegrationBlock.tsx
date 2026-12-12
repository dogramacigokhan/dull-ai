import type { FleetJob, IntegrationReport, Task } from "@shared/types";
import { ExternalLink, TriangleAlert } from "lucide-react";
import { ago } from "@/lib/format";
import { fieldsLine, integrationWork, reportMissingLine, type IntegrationWork } from "@/lib/integrations";
import { useIntegrations } from "@/lib/state";
import { cn } from "@/lib/utils";
import { ClampedMarkdown } from "./ClampedMarkdown";
import { IntegrationIcon } from "./IntegrationIcon";
import { fleetStateLine } from "./labels";

const REPORT_PARTS = [
  ["used", "Sent / kept local"],
  ["worked", "What worked"],
  ["didnt", "Friction"],
  ["improve", "Next time"],
] as const satisfies readonly (readonly [keyof IntegrationReport, string])[];

/**
 * A task's integration work (task panel Overview, run rail), per integration: the jobs its agents sent (icon, job id,
 * title, state line, send fields, the latest line, the job's page), then the coordinator's usage report in four parts,
 * or a warning when the task ended without one. With two or more integrations each gets a small heading (icon + name).
 * Nothing without any of these (Dull's own project, no integration on).
 */
export function IntegrationBlock({ task, now }: { task: Task; now: Date }) {
  const work = integrationWork(task, useIntegrations());
  if (!work.length) return null;
  const headed = work.length > 1;
  return (
    <div className="flex min-w-0 flex-col gap-5">
      {work.map((w) => (
        <WorkPart key={w.id} work={w} headed={headed} now={now} />
      ))}
    </div>
  );
}

function WorkPart({ work, headed, now }: { work: IntegrationWork; headed: boolean; now: Date }) {
  const { report } = work;
  return (
    <section aria-label={work.name} className="flex min-w-0 flex-col gap-3">
      {headed && (
        <p className="flex min-w-0 items-center gap-2 text-xs font-[550] text-ink-3">
          <IntegrationIcon integrationId={work.id} size="sm" alt="" />
          <span className="truncate">{work.name}</span>
        </p>
      )}
      {work.jobs.length > 0 && (
        <ul className="flex flex-col gap-1">
          {work.jobs.map((job) => (
            <JobRow key={job.id} job={job} />
          ))}
        </ul>
      )}
      {report ? (
        <div className="flex flex-col gap-3">
          <dl className="flex flex-col gap-3 text-[14px] leading-[1.45]">
            {REPORT_PARTS.map(([key, label]) => (
              <div key={key} className="flex min-w-0 flex-col gap-0.5">
                <dt className="text-xs font-[550] text-ink-3">{label}</dt>
                <dd className="[overflow-wrap:anywhere]">
                  <ClampedMarkdown text={report[key]} />
                </dd>
              </div>
            ))}
          </dl>
          <p className="text-xs text-ink-3">
            {work.name} report · {ago(report.at, now)}
          </p>
        </div>
      ) : (
        work.missing && (
          <p
            data-tone="amber"
            className="grid grid-cols-[18px_minmax(0,1fr)] gap-2 text-[14px] leading-[1.45] [--icon:16px]"
          >
            <TriangleAlert aria-hidden className="mt-0.5 text-tone-ink" />
            <span>{reportMissingLine(work.name)}</span>
          </p>
        )
      )}
    </section>
  );
}

/** One job: its integration's icon (breathing while it runs), "j-4 · title" (its page when known), state, fields, line. */
function JobRow({ job }: { job: FleetJob }) {
  const href = job.url?.startsWith("https://") ? job.url : undefined;
  const state = fleetStateLine(job);
  // the doing line already holds the fields
  const fields = job.state === "doing" ? null : fieldsLine(job.fields);
  // fleetStateLine already ends with the line for waiting / done jobs
  const line = job.line && !state.includes(job.line) ? job.line : undefined;
  const finished = job.state === "done" || job.state === "dropped";
  const title = (
    <>
      <span className="font-mono text-[13px] tracking-[-0.02em]">{job.id}</span> · {job.title}
    </>
  );
  return (
    <li className={cn("grid grid-cols-[28px_minmax(0,1fr)] gap-x-2.5 py-1.5", finished && "opacity-70")}>
      <IntegrationIcon integrationId={job.integration} live={job.state === "doing"} className="mt-0.5" />
      <span className="flex min-w-0 flex-col gap-0.5">
        {href ? (
          <a
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            className="text-[14px] leading-[1.35] font-semibold [overflow-wrap:anywhere] decoration-ink-4 underline-offset-2 hover:underline"
          >
            {title}
            <ExternalLink
              aria-hidden
              className="ml-1.5 inline-block size-[0.8em] align-[-0.05em] text-ink-3"
            />
          </a>
        ) : (
          <b className="text-[14px] leading-[1.35] font-semibold [overflow-wrap:anywhere]">{title}</b>
        )}
        <span className="text-[13px] text-ink-3 [overflow-wrap:anywhere]">{state}</span>
        {fields && <span className="text-[13px] text-ink-3 [overflow-wrap:anywhere]">{fields}</span>}
        {line && <span className="line-clamp-3 text-[13px] text-ink-2 [overflow-wrap:anywhere]">{line}</span>}
      </span>
    </li>
  );
}
