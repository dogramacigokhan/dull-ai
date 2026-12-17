import { fileName, mainJobText } from "@shared/extensions/accounts/mainJobs";
import type { MainJob, MainJobKind, MainJobStatus } from "@shared/extensions/accounts/types";
import { AppWindow, FileText, Plug, Square, type LucideIcon } from "lucide-react";
import { toast } from "sonner";
import { clock } from "@/lib/format";
import { useStopMainJob } from "./api";
import { cn } from "@/lib/utils";
import { IconChip } from "@/components/IconChip";
import type { Tone } from "@/components/status";
import { StatusDot } from "@/components/StatusDot";
import { Button } from "@/components/ui/button";

const KIND_ICON = { page: AppWindow, connector: Plug } as const satisfies Record<MainJobKind, LucideIcon>;
const KIND_LABEL = { page: "Page", connector: "Connector" } as const satisfies Record<MainJobKind, string>;
/** Accent while it runs (live work), red when it failed; done and stopped stay neutral. */
const MAIN_JOB_TONE = {
  running: "accent",
  done: undefined,
  failed: "red",
  stopped: undefined,
} as const satisfies Record<MainJobStatus, Tone | undefined>;

/**
 * One job on the Main account (thread and run feed): a neutral kind chip, "Main job: …" (red when it failed), a working
 * dot and Stop while it runs, else its start time; a connector job's result file under it (a tap copies the full path).
 */
export function MainJobRow({
  job,
  at,
  taskId,
  className,
}: {
  job: MainJob;
  at: string;
  /** null = no Stop button. */
  taskId: string | null;
  className?: string;
}) {
  const running = job.status === "running";
  const tone = MAIN_JOB_TONE[job.status];
  const text = mainJobText(job);
  return (
    <div
      className={cn(
        "grid min-h-11 grid-cols-[28px_minmax(0,1fr)_auto] items-center gap-3 rounded-md px-2.5 py-1.5 text-[13px] text-ink-3",
        className,
      )}
    >
      <span title={`${KIND_LABEL[job.kind]} job on Main`} className="grid">
        <IconChip icon={KIND_ICON[job.kind]} size="xs" className="size-7 rounded-[9px] [--icon:15px]" />
      </span>
      <span className="flex min-w-0 flex-col items-start gap-0.5">
        <span className="flex max-w-full min-w-0 items-center gap-2">
          {running && <StatusDot status="working" />}
          <span
            data-tone={tone === "red" ? tone : undefined}
            title={text}
            className={cn(
              "line-clamp-3 min-w-0 break-words",
              tone === "red" ? "text-tone-ink" : "text-ink-2",
            )}
          >
            {text}
          </span>
        </span>
        {job.status === "done" && job.resultPath && <ResultFile path={job.resultPath} />}
      </span>
      {running && taskId ? (
        <StopJob taskId={taskId} jobId={job.id} />
      ) : (
        <span className="font-mono text-[12px] font-medium tracking-[-0.02em] text-ink-3">{clock(at)}</span>
      )}
    </div>
  );
}

function StopJob({ taskId, jobId }: { taskId: string; jobId: string }) {
  const stop = useStopMainJob(taskId);
  return (
    <Button
      size="sm"
      disabled={stop.isPending}
      onClick={() => stop.mutate(jobId)}
      aria-label="Stop the Main job"
    >
      <Square aria-hidden />
      Stop
    </Button>
  );
}

/** The connector job's full result in the task's notes folder: its file name; hover shows the path, a tap copies it. */
function ResultFile({ path }: { path: string }) {
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(path);
      toast("Path copied");
    } catch {
      toast("Couldn't copy the path", { description: path });
    }
  };
  return (
    <button
      type="button"
      title={path}
      onClick={() => void copy()}
      aria-label={`Copy the result file path: ${path}`}
      className="hit-44 flex max-w-full min-w-0 items-center gap-1.5 rounded-sm text-ink-3 transition-colors duration-(--dur-1) [--icon:13px] hover:text-ink"
    >
      <FileText aria-hidden className="flex-none" />
      <span className="min-w-0 truncate font-mono text-[12px] tracking-[-0.02em]">{fileName(path)}</span>
    </button>
  );
}
