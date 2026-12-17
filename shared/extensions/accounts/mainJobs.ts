// Main jobs (types.ts MainJob): how a job reads, the same words on both sides: the server's ext row text (what a feed
// without the web part and the task panel's Activity tab show) and the web's job row. Server: import from
// "<…>/shared/extensions/accounts/mainJobs.ts"; web: "@shared/extensions/accounts/mainJobs".
import type { MainJob } from "./types.ts";

/** A Main job's log rows' type (TaskEvent kind "ext"): key = the job's id, data = the job (its latest row wins). */
export const MAIN_JOB_ROW = "main_job";

/** "Main job: <title>" while it runs, "Main job: published a page", "Main job failed: …", "Main job stopped · …". */
export function mainJobText(job: Pick<MainJob, "status" | "title" | "outcome">): string {
  switch (job.status) {
    case "running":
      return `Main job: ${job.title}`;
    case "done":
      return `Main job: ${job.outcome || job.title}`;
    case "failed":
      return job.outcome ? `Main job failed: ${job.outcome}` : "Main job failed";
    case "stopped":
      return job.outcome ? `Main job stopped · ${job.outcome}` : "Main job stopped";
  }
}

/** "/notes/t1/main-jobs/mj_1.md" → "mj_1.md" (Windows paths too). */
export const fileName = (path: string) => path.split(/[\\/]/).at(-1) || path;

/** The job as one plain line: its text, then a finished connector job's result file ("… · mj_1.md"). */
export const mainJobLine = (job: Pick<MainJob, "status" | "title" | "outcome" | "resultPath">): string =>
  job.status === "done" && job.resultPath ? `${mainJobText(job)} · ${fileName(job.resultPath)}` : mainJobText(job);
