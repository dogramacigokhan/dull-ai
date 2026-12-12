import type { Task } from "@shared/types";
import { Eta } from "@/components/Eta";
import { endedLine } from "@/lib/format";
import { cn } from "@/lib/utils";

/**
 * A task's time (DESIGN §4 rule 5): "Done: 14:40" (+ "in 18m" unless compact) while it runs, "Finished:
 * 14:04" / "Failed: Mon 16:20" / "Stopped: 13:10" once it ended, "Paused: 13:58" while paused (never its old
 * ETA; its pill or row says why it waits). Nothing when there is no estimate.
 */
export function TaskTime({
  task,
  now,
  compact,
  className,
}: {
  task: Task;
  now: Date;
  compact?: boolean;
  className?: string;
}) {
  const { status } = task;
  if (
    status === "review" ||
    status === "done" ||
    status === "failed" ||
    status === "stopped" ||
    status === "paused"
  ) {
    // a paused task has no finishedAt: its last change is when its turn ended
    const [word, time] = endedLine(status, task.finishedAt ?? task.updatedAt, now).split(": ");
    return (
      <span
        className={cn(
          "inline-flex items-baseline gap-1 text-[12.5px] whitespace-nowrap text-ink-3",
          className,
        )}
      >
        {word}:<b className="font-mono text-[13px] font-semibold tracking-[-0.02em] text-ink">{time}</b>
      </span>
    );
  }
  return task.etaAt ? <Eta at={task.etaAt} compact={compact} className={className} /> : null;
}
