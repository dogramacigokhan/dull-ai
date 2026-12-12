import type { Task } from "@shared/types";
import { useQuery } from "@tanstack/react-query";
import { SquareTerminal } from "lucide-react";
import { EmptyState } from "@/components/EmptyState";
import type { ScriptPick } from "@/components/ScriptSheet";
import { scriptFailed, scriptOutcome, stepLabel, type StepLine } from "@/components/steps";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { api, errorMessage } from "@/lib/api";
import { clock } from "@/lib/format";
import { qk } from "@/lib/queryKeys";
import { cn } from "@/lib/utils";
import { activityRows } from "./activity";

const MAX_ROWS = 40;
const TONE_DOT: Record<string, string> = {
  accent: "shadow-[inset_0_0_0_2px_var(--accent)]",
  amber: "shadow-[inset_0_0_0_2px_var(--amber)]",
  green: "shadow-[inset_0_0_0_2px_var(--green)]",
  red: "shadow-[inset_0_0_0_2px_var(--red)]",
};

/** The task panel's timeline: the newest log entries as compact rows; a script run opens its sheet. */
export function ActivityTab({
  task,
  lines,
  onScript,
}: {
  task: Task;
  lines: StepLine[];
  onScript: (pick: ScriptPick) => void;
}) {
  const events = useQuery({
    queryKey: qk.taskEvents(task.id),
    queryFn: ({ signal }) => api.taskEvents(task.id, signal),
    staleTime: Infinity,
  });
  if (events.isPending)
    return (
      <div className="flex flex-col gap-3">
        {[0, 1, 2, 3].map((i) => (
          <Skeleton key={i} className="h-6 rounded-sm" />
        ))}
      </div>
    );
  if (events.isError)
    return (
      <EmptyState
        tone="red"
        title="Couldn't load the activity"
        action={<Button onClick={() => void events.refetch()}>Retry</Button>}
      >
        {errorMessage(events.error)}
      </EmptyState>
    );
  const title = (stepId: string) => stepLabel(lines, stepId);
  const rows = activityRows(events.data, title, MAX_ROWS);
  if (rows.length === 0) return <EmptyState title="No activity yet" />;
  return (
    <ol className="flex flex-col">
      {rows.map((r, i) => {
        const body = (
          <>
            <span aria-hidden className="grid size-5 place-items-center">
              {r.script ? (
                <SquareTerminal
                  data-tone={r.tone}
                  className={cn("[--icon:15px]", r.tone ? "text-tone-ink" : "text-ink-3")}
                />
              ) : (
                <span
                  className={cn(
                    "size-2.5 rounded-full bg-surface shadow-[inset_0_0_0_2px_var(--ink-4)]",
                    r.tone && TONE_DOT[r.tone],
                  )}
                />
              )}
            </span>
            <span className="min-w-0 text-[14px] break-words">
              {r.text}
              {r.script && (
                <>
                  {" · "}
                  <span
                    className={cn(
                      "font-mono text-[0.9em] tracking-[-0.02em]",
                      scriptFailed(r.script.outcome) && "text-red-ink",
                    )}
                  >
                    {scriptOutcome(r.script)}
                  </span>
                  <span className="text-ink-3"> · {r.script.by === "autopilot" ? "autopilot" : "agent"}</span>
                </>
              )}
              {r.code && (
                <>
                  {" "}
                  <code className="rounded-[6px] bg-fill px-1.5 py-px text-[0.88em] text-ink">{r.code}</code>
                </>
              )}
            </span>
            <span className="pt-0.5 font-mono text-xs font-medium text-ink-3">{clock(r.at)}</span>
          </>
        );
        const run = r.script;
        return (
          <li
            key={r.key}
            className={cn(
              "relative grid grid-cols-[20px_minmax(0,1fr)_auto] items-start gap-3",
              !run && "py-2",
            )}
          >
            {i < rows.length - 1 && (
              <span
                aria-hidden
                className="absolute top-[26px] -bottom-1.5 left-[9px] w-0.5 rounded-[2px] bg-fill-2"
              />
            )}
            {run ? (
              <button
                type="button"
                aria-haspopup="dialog"
                onClick={() => onScript({ stepId: run.stepId, run })}
                className="col-span-3 grid grid-cols-subgrid items-start rounded-sm py-2 text-left transition-colors duration-(--dur-1) hover:bg-fill"
              >
                {body}
              </button>
            ) : (
              body
            )}
          </li>
        );
      })}
    </ol>
  );
}
