import type { Machine, Task } from "@shared/types";
import { ArrowRightLeft } from "lucide-react";
import { Button } from "@/components/ui/button";
import { migrationLine } from "@/lib/migration";
import { useCancelMigration } from "@/lib/taskActions";

/**
 * The slim strip while a migration runs (task chat above the dock, task panel above its tabs): its one line + Cancel
 * while it can be called off.
 */
export function MigrationStrip({
  task,
  machines,
  now,
}: {
  task: Task;
  machines: readonly Machine[];
  now: Date;
}) {
  const cancel = useCancelMigration(task.id);
  const line = migrationLine(task, machines, now);
  if (!line) return null;
  return (
    <div
      data-tone={line.tone}
      className="flex min-h-10 min-w-0 items-center gap-2.5 rounded-[20px] bg-fill py-1 pr-1 pl-3.5 text-[13px] leading-[1.3] text-ink-2 keyboard:hidden"
    >
      <ArrowRightLeft aria-hidden className="flex-none text-tone-ink [--icon:15px]" />
      <span role="status" className="line-clamp-2 min-w-0 flex-1">
        {line.text}
      </span>
      {line.cancelable && (
        <Button size="sm" variant="ghost" disabled={cancel.isPending} onClick={() => cancel.mutate()}>
          Cancel
        </Button>
      )}
    </div>
  );
}
