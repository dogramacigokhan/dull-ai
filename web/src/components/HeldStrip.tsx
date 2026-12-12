import type { Machine, Task } from "@shared/types";
import { Gauge } from "lucide-react";
import type { MouseEvent } from "react";
import { Button } from "@/components/ui/button";
import { canResumeNow, heldNote } from "@/lib/planLimit";
import { remoteMachineOf } from "@/lib/machines";
import { useMachines } from "@/lib/state";
import { useResumeNow } from "@/lib/taskActions";
import { cn } from "@/lib/utils";

/**
 * The slim strip of a queued task held by a plan limit (task chat above the dock, task panel above its tabs), like
 * ScheduleStrip: "Held by the usage limit · checking every minute · resets 17:00" + Resume now. Nothing otherwise,
 * nor while its machine can't take it (the status line says "Waiting for Mac" then).
 */
export function HeldStrip({ task, now }: { task: Task; now: Date }) {
  const machine = remoteMachineOf(task, useMachines());
  const resume = useResumeNow(task.id);
  const held = canResumeNow(task, machine) ? heldNote(task, machine, now) : null;
  if (!held) return null;
  return (
    <div className="flex min-h-10 min-w-0 items-center gap-2.5 rounded-[20px] bg-fill py-1 pr-1 pl-3.5 text-[13px] leading-[1.3] text-ink-2 keyboard:hidden">
      <Gauge aria-hidden className="flex-none text-ink-3 [--icon:15px]" />
      <span role="status" className="line-clamp-3 min-w-0 flex-1">
        {held.text}
      </span>
      <Button size="sm" className="flex-none" disabled={resume.isPending} onClick={() => resume.mutate()}>
        Resume now
      </Button>
    </div>
  );
}

/**
 * One tap Resume now on dashboard tiles and graph nodes (they are links: the tap stops here), for a task held by a plan
 * limit on a machine that can take it; nothing otherwise. `machine` = the task's paired machine (remoteMachineOf).
 */
export function ResumeNowButton({
  task,
  machine,
  className,
}: {
  task: Pick<Task, "id" | "status" | "limitWait">;
  machine: Machine | null;
  className?: string;
}) {
  const resume = useResumeNow(task.id);
  if (!canResumeNow(task, machine)) return null;
  const tap = (e: MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    resume.mutate();
  };
  return (
    <Button size="sm" className={cn("flex-none", className)} disabled={resume.isPending} onClick={tap}>
      Resume now
    </Button>
  );
}
