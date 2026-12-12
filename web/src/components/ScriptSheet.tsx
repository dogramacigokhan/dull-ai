import type { ScriptRun, StepState as StepProgress, Task } from "@shared/types";
import { findStep, parentId } from "@shared/routineTree";
import { useQuery } from "@tanstack/react-query";
import { Copy, CornerDownRight, Layers, SquareTerminal } from "lucide-react";
import type { ReactNode } from "react";
import { Link } from "react-router";
import { toast } from "sonner";
import { api } from "@/lib/api";
import { clock, duration } from "@/lib/format";
import { qk } from "@/lib/queryKeys";
import { cn } from "@/lib/utils";
import { IconChip } from "./IconChip";
import { ResponsivePanel } from "./ResponsivePanel";
import { StatusPill } from "./StatusPill";
import { ScriptBadge } from "./StepKind";
import { TaskTitle } from "./TaskTitle";
import { findLine, latestScriptRun, scriptFacts, scriptFailed, type StepLine } from "./steps";
import { Button } from "./ui/button";
import { Skeleton } from "./ui/skeleton";

/** What a tap opened: a script step (tracker row: its latest run), or one run (a feed / activity row). */
export interface ScriptPick {
  stepId: string;
  run?: ScriptRun;
}

/**
 * The script step sheet (mock nested.html §4): the step's command with shell, folder and timeout, its run (outcome,
 * exit code, duration, when, autopilot or agent; "agent took over" after a fallback) and the output tail. Opened from
 * a script row in the steps tracker, the run feed or the node panel's activity. A tracker tap shows the step's latest
 * run from the task's log; until that loads, the step state's summary and the snapshot's command.
 */
export function ScriptSheet({
  task,
  lines,
  pick,
  onClose,
}: {
  task: Task;
  lines: StepLine[];
  pick: ScriptPick | null;
  onClose: () => void;
}) {
  const events = useQuery({
    queryKey: qk.taskEvents(task.id),
    queryFn: ({ signal }) => api.taskEvents(task.id, signal),
    staleTime: Infinity,
    enabled: pick !== null && !pick.run,
  });
  const stepId = pick?.stepId ?? "";
  const step = pick ? findStep(task.routine?.steps ?? [], stepId) : undefined;
  const pid = parentId(stepId);
  const parent = pid ? findStep(task.routine?.steps ?? [], pid) : undefined;
  const line = pick ? findLine(lines, stepId) : undefined;
  const state = task.steps.find((s) => s.stepId === stepId);
  const run = pick?.run ?? (events.data ? latestScriptRun(events.data, stepId) : undefined);
  const loading = Boolean(pick && !pick.run && events.isPending);
  const command = run?.command ?? step?.script?.run;
  const facts = step?.script
    ? scriptFacts(step.script)
    : run
      ? [
          { label: "Shell", value: run.shell },
          { label: "Folder", value: run.cwd },
        ]
      : [];
  const routineId = parent?.use?.routineId ?? task.routine?.routineId ?? null;
  const num = line?.num ?? null;

  return (
    <ResponsivePanel
      open={pick !== null}
      onOpenChange={(open) => !open && onClose()}
      title={
        <span className="flex min-w-0 items-center gap-2">
          <span className="truncate">{line?.title ?? step?.title ?? stepId}</span>
          <ScriptBadge />
        </span>
      }
      sub={
        pick && (
          <span className="flex flex-col gap-2">
            <span className="flex min-w-0 items-center gap-1.5 text-[13px] font-[550] text-ink-3 [--icon:14px]">
              {parent?.use && <Layers aria-hidden className="flex-none" />}
              <span className="truncate">
                {parent?.use
                  ? `${parent.use.name ?? parent.use.routineId}${parent.use.version ? ` v${parent.use.version}` : ""} · `
                  : ""}
                {num ? `step ${num}` : "added step"}
              </span>
            </span>
            <span className="flex flex-wrap items-center gap-x-3 gap-y-2">
              {state && <StatusPill status={state.status} />}
              <span className="truncate text-[13px] text-ink-3">
                <TaskTitle task={task} />
              </span>
            </span>
          </span>
        )
      }
      footer={
        pick && (
          <>
            {command && (
              <Button variant="ghost" onClick={() => void copy(command, "Command copied")}>
                <Copy aria-hidden />
                Copy command
              </Button>
            )}
            {routineId && (
              <Button asChild className="flex-1">
                <Link to={`/routines/${encodeURIComponent(routineId)}`}>
                  <Layers aria-hidden />
                  Open routine
                </Link>
              </Button>
            )}
          </>
        )
      }
    >
      {pick && (
        <div className="flex flex-col gap-5">
          {command && (
            <Block label="Command">
              <pre className="m-0 rounded-sm bg-fill px-3.5 py-2.5 font-mono text-[12.5px] leading-normal font-medium tracking-[-0.01em] break-all whitespace-pre-wrap text-ink">
                {command}
              </pre>
              {facts.length > 0 && (
                <div className="mt-1 grid grid-cols-3 gap-3">
                  {facts.map((f) => (
                    <span key={f.label} className="flex min-w-0 flex-col gap-px text-[12px] text-ink-3">
                      {f.label}
                      <b
                        title={f.label === "Folder" && run ? run.cwd : f.value}
                        className="truncate font-mono text-[14px] leading-[1.3] font-semibold tracking-[-0.02em] text-ink"
                      >
                        {f.value}
                      </b>
                    </span>
                  ))}
                </div>
              )}
            </Block>
          )}
          <Block label={pick.run ? "This run" : "Last run"} className="gap-0.5">
            {run || state?.script ? (
              <ol className="flex flex-col">
                <RunRow run={run ?? state!.script!} />
                {!pick.run && state?.via === "agent" && <FallbackRow state={state} end={line?.end} />}
              </ol>
            ) : loading ? (
              <Skeleton className="h-10 rounded-sm" />
            ) : (
              <p className="text-[14px] text-ink-3">Not run yet</p>
            )}
          </Block>
          {run ? (
            <OutputBlock run={run} />
          ) : (
            loading && state?.script && <Skeleton className="h-24 rounded-sm" />
          )}
        </div>
      )}
    </ResponsivePanel>
  );
}

async function copy(text: string, done: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast.success(done);
  } catch {
    toast.error("Couldn't copy (the browser blocked it)");
  }
}

function Block({
  label,
  action,
  className,
  children,
}: {
  label: ReactNode;
  action?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={cn("flex flex-col gap-1.5", className)}>
      <p className="flex min-h-6 items-center justify-between gap-2 text-[13px] font-semibold text-ink-3">
        <span>{label}</span>
        {action}
      </p>
      {children}
    </div>
  );
}

const TRY_ROW =
  "grid min-h-12 grid-cols-[24px_minmax(0,1fr)_auto] items-center gap-2.5 text-[14px] text-ink-2";
const TRY_TIME = "font-mono text-[12px] font-medium tracking-[-0.02em] whitespace-nowrap text-ink-3";

const OUTCOME_TEXT: Record<ScriptRun["outcome"], string> = {
  ok: "passed",
  failed: "failed",
  timeout: "timed out",
  blocked: "blocked by the guard",
  error: "couldn't start",
  stopped: "stopped",
};

/** The server's run: Script · exit 1 · autopilot … 2m 41s · 14:02. */
function RunRow({
  run,
}: {
  run: Pick<ScriptRun, "outcome" | "exitCode" | "durationMs" | "at"> & { by?: ScriptRun["by"] };
}) {
  const bad = scriptFailed(run.outcome);
  const exit = run.outcome === "ok" || run.outcome === "failed";
  return (
    <li className={TRY_ROW}>
      <IconChip
        icon={SquareTerminal}
        size="xs"
        tone={run.outcome === "ok" ? "green" : bad ? "red" : "neutral"}
      />
      <span className="flex min-w-0 flex-col leading-[1.35]">
        <b className="font-semibold text-ink">Script</b>
        <small className="truncate text-[12.5px] text-ink-3">
          {exit ? (
            <span
              className={cn(
                "font-mono text-[11.5px] font-semibold tracking-[-0.02em]",
                bad ? "text-red-ink" : "text-ink-2",
              )}
            >
              exit {run.exitCode ?? "?"}
            </span>
          ) : (
            <span className={cn(bad && "text-red-ink")}>{OUTCOME_TEXT[run.outcome]}</span>
          )}
          {run.by && ` · ${run.by === "autopilot" ? "autopilot" : "run by the agent"}`}
        </small>
      </span>
      <span className={TRY_TIME}>
        {duration(run.durationMs)} · {clock(run.at)}
      </span>
    </li>
  );
}

/** The script failed and the agent did the step itself (StepState.via "agent"). */
function FallbackRow({ state, end }: { state: StepProgress; end: string | undefined }) {
  const done = state.status === "done";
  return (
    <li className={TRY_ROW}>
      <IconChip
        icon={CornerDownRight}
        size="xs"
        tone={done ? "green" : state.status === "failed" ? "red" : "accent"}
      />
      <span className="flex min-w-0 flex-col leading-[1.35]">
        <b className="font-semibold text-ink">Agent took over</b>
        {(state.report ?? state.note) && (
          <small className="truncate text-[12.5px] text-ink-3">{state.report ?? state.note}</small>
        )}
      </span>
      <span className={TRY_TIME}>
        {[end, state.finishedAt && clock(state.finishedAt)].filter(Boolean).join(" · ")}
      </span>
    </li>
  );
}

/** Lines that read as errors are red in the tail (as in the mock); a light heuristic, nothing parses the output. */
const ERROR_LINE = /\b(error|fatal|failed|exception)\b|ERR!/i;

function OutputBlock({ run }: { run: ScriptRun }) {
  const text = run.output.replace(/\s+$/, "");
  const lines = text ? text.split("\n") : [];
  const reason = run.outcome === "blocked" || run.outcome === "error";
  return (
    <Block
      label={
        reason ? (
          "Why"
        ) : (
          <>
            Output · last <span className="num">{lines.length}</span> {lines.length === 1 ? "line" : "lines"}
          </>
        )
      }
      action={
        text && (
          <Button size="icon-sm" aria-label="Copy output" onClick={() => void copy(text, "Output copied")}>
            <Copy aria-hidden />
          </Button>
        )
      }
    >
      {text ? (
        <pre className="m-0 max-h-[min(400px,50dvh)] overflow-auto overscroll-contain rounded-sm bg-fill px-3.5 py-2.5 font-mono text-[12px] leading-[1.6] font-medium tracking-[-0.01em] break-words whitespace-pre-wrap text-ink-2">
          {lines.map((l, i) => (
            <span key={i} className={cn(ERROR_LINE.test(l) && "text-red-ink")}>
              {l}
              {i < lines.length - 1 && "\n"}
            </span>
          ))}
        </pre>
      ) : (
        <p className="text-[14px] text-ink-3">No output</p>
      )}
    </Block>
  );
}
