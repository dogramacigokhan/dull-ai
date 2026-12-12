import type { Task } from "@shared/types";
import { Clock, Link2 } from "lucide-react";
import { scheduleNote, type ScheduleNote } from "@/lib/schedule";
import { useTaskTitle } from "@/lib/state";
import { useCancelWaiting, useStartNow } from "@/lib/taskActions";
import { TaskTitle } from "./TaskTitle";
import { Button } from "./ui/button";

/**
 * The slim strip of a queued task that waits for a time or another task (task chat above the dock, task panel above its
 * tabs): "Starts at 22:00 · in 7h" / 'Starts after "X"' + Start now + Cancel. Nothing otherwise.
 */
export function ScheduleStrip({ task, now }: { task: Task; now: Date }) {
  const after = useTaskTitle(task.startAfter);
  const startNow = useStartNow(task.id);
  const cancel = useCancelWaiting(task.id);
  const note = scheduleNote(task, after?.title, now);
  if (!note) return null;
  const Icon = note.kind === "at" ? Clock : Link2;
  const busy = startNow.isPending || cancel.isPending;
  return (
    <div className="flex min-h-10 min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1 rounded-[20px] bg-fill py-1 pr-1 pl-3.5 text-[13px] leading-[1.3] text-ink-2 keyboard:hidden">
      <Icon aria-hidden className="flex-none text-ink-3 [--icon:15px]" />
      <span role="status" className="line-clamp-2 min-w-0 flex-1">
        <ScheduleText note={note} after={after} />
      </span>
      <span className="flex flex-none items-center gap-1">
        <Button size="sm" disabled={busy} onClick={() => startNow.mutate()}>
          Start now
        </Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => cancel.mutate()}>
          Cancel
        </Button>
      </span>
    </div>
  );
}

/** A schedule note's text, with the task it waits for shown by TaskTitle: 'Starts after "App[logo]: Login fixes"'. */
export function ScheduleText({
  note,
  after,
}: {
  note: ScheduleNote;
  after: Pick<Task, "title" | "projectId"> | undefined;
}) {
  if (note.kind !== "after" || !after) return note.text;
  return (
    <>
      Starts after &quot;
      <TaskTitle task={after} />
      &quot;
    </>
  );
}
