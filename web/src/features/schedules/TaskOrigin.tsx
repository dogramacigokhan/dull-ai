import { taskRef } from "@shared/taskRef";
import type { Task } from "@shared/types";
import { FilePlus2 } from "lucide-react";
import type { MouseEvent } from "react";
import { useLocation, useNavigate } from "react-router";
import { Tag } from "@/components/Tag";
import { NAV, taskPanelTarget } from "@/lib/nav";
import { useAppState } from "@/lib/state";
import { cn } from "@/lib/utils";

/**
 * Where a task came from (PRODUCT §44): "Scheduled · <job>" on a scheduled job's run (a tap opens Schedules at that job),
 * "Filed by d-0160" on a follow-up a job's run filed (a tap opens that run's panel). Buttons that stop the click, so they
 * sit inside row links. `compact` (task rows, whose title already names the job) = just "Scheduled". Nothing otherwise.
 */
export function TaskOrigin({
  task,
  compact,
  className,
}: {
  task: Pick<Task, "scheduleId" | "filedBy">;
  compact?: boolean;
  className?: string;
}) {
  if (task.scheduleId)
    return <ScheduleTag scheduleId={task.scheduleId} compact={compact} className={className} />;
  if (task.filedBy) return <FiledByTag taskId={task.filedBy.taskId} className={className} />;
  return null;
}

const BUTTON =
  "hit-44 relative inline-flex max-w-full cursor-pointer rounded-full align-middle transition-opacity duration-(--dur-1) hover:opacity-80";

function ScheduleTag({
  scheduleId,
  compact,
  className,
}: {
  scheduleId: string;
  compact?: boolean;
  className?: string;
}) {
  const navigate = useNavigate();
  const name = useAppState((s) => s.schedules?.find((x) => x.id === scheduleId)?.name).data;
  const label = compact || !name ? "Scheduled" : `Scheduled · ${name}`;
  const open = (e: MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    void navigate(`${NAV.schedules.to}?job=${encodeURIComponent(scheduleId)}`);
  };
  return (
    <button
      type="button"
      onClick={open}
      title={name ? `Scheduled job "${name}"` : "A scheduled job's run"}
      className={cn(BUTTON, className)}
    >
      <Tag icon={NAV.schedules.icon} className="min-w-0">
        <span className="truncate">{label}</span>
      </Tag>
    </button>
  );
}

function FiledByTag({ taskId, className }: { taskId: string; className?: string }) {
  const navigate = useNavigate();
  const { pathname, search } = useLocation();
  const num = useAppState((s) => s.tasks.find((t) => t.id === taskId)?.num).data;
  // the run was deleted: say so without a link
  if (!num)
    return (
      <Tag icon={FilePlus2} className={className}>
        Filed by a job
      </Tag>
    );
  const open = (e: MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    void navigate(taskPanelTarget(pathname, search, taskId), { preventScrollReset: true });
  };
  return (
    <button type="button" onClick={open} title={`Open ${taskRef(num)}`} className={cn(BUTTON, className)}>
      <Tag icon={FilePlus2}>
        Filed by <span className="font-mono tracking-[-0.02em] tabular-nums">{taskRef(num)}</span>
      </Tag>
    </button>
  );
}
