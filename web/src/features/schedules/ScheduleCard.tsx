import { cadenceLabel } from "@shared/schedules";
import type { Machine, Routine, Schedule, Task } from "@shared/types";
import { Ellipsis, Pencil, Play, Trash2, TriangleAlert } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import { TaskStatusPill } from "@/components/StatusPill";
import { TaskRef } from "@/components/TaskRef";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Switch } from "@/components/ui/switch";
import { stamp } from "@/lib/format";
import { cn } from "@/lib/utils";
import { useDeleteSchedule, usePatchSchedule, useRunSchedule } from "./api";
import { FINDINGS_LABEL, firstLine, machineLabel, nextLine, openFollowUps } from "./model";

/**
 * One scheduled job (PRODUCT §44): name, cadence and next run, what it checks, its routine / computer / findings, the
 * last run, why the last occurrence was skipped, the open follow-ups. The on/off switch and the ⋯ menu (Run now, Edit,
 * Delete) act in place; a tap on the name or the facts opens the editor. `focused` = the job a task's tag pointed at
 * (scrolled to and outlined).
 */
export function ScheduleCard({
  schedule: s,
  routines,
  machines,
  tasks,
  now,
  focused,
  onEdit,
}: {
  schedule: Schedule;
  routines: readonly Routine[];
  machines: readonly Machine[];
  tasks: readonly Task[];
  now: Date;
  focused: boolean;
  onEdit: () => void;
}) {
  const toggle = usePatchSchedule(s.id);
  // the switch shows the new state while the PATCH is on its way
  const enabled =
    toggle.isPending && toggle.variables.enabled !== undefined ? toggle.variables.enabled : s.enabled;
  const routine = s.routineId ? routines.find((r) => r.id === s.routineId) : null;
  const lastRun = s.lastTaskId ? tasks.find((t) => t.id === s.lastTaskId) : undefined;
  const followUps = openFollowUps(tasks, s.id);
  const what = firstLine(s.description);
  // scroll to the focused card once (the ref callback runs on every render)
  const scrolled = useRef(false);

  return (
    <article
      ref={(el) => {
        if (!focused) scrolled.current = false;
        else if (el && !scrolled.current) {
          scrolled.current = true;
          el.scrollIntoView({ block: "center" });
        }
      }}
      className={cn(
        "flex min-w-0 flex-col gap-3 rounded-lg bg-surface p-4 shadow-md lg:p-5",
        focused && "ring-2 ring-accent",
      )}
    >
      <header className="flex min-w-0 items-start gap-3">
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <h3 className="flex min-w-0 text-[16px] leading-[1.3] font-[650] tracking-[-0.01em] text-ink">
            <button type="button" onClick={onEdit} className="max-w-full cursor-pointer truncate text-left">
              {s.name}
            </button>
          </h3>
          <p className="truncate text-sm text-ink-2">
            {cadenceLabel(s.cadence)}
            <span className="text-ink-4"> · </span>
            <span className={cn(!enabled && "text-ink-3")}>{nextLine({ ...s, enabled }, now)}</span>
          </p>
        </div>
        <Switch
          aria-label={enabled ? `Turn ${s.name} off` : `Turn ${s.name} on`}
          checked={enabled}
          disabled={toggle.isPending}
          onCheckedChange={(on) => toggle.mutate({ enabled: on })}
          className="mt-0.5"
        />
        <ScheduleMenu schedule={s} onEdit={onEdit} />
      </header>

      {what && <p className="-mt-1 line-clamp-2 text-[13px] text-ink-3">{what}</p>}

      <button
        type="button"
        onClick={onEdit}
        aria-label={`Edit ${s.name}`}
        className="grid cursor-pointer grid-cols-3 gap-3 rounded-md bg-fill px-3 py-2.5 text-left transition-colors duration-(--dur-1) hover:bg-fill-2"
      >
        <Fact label="Routine">{routine ? routine.name : s.routineId ? "Missing" : "Auto"}</Fact>
        <Fact label="Computer">{machineLabel(s.machine, machines)}</Fact>
        <Fact label="Findings">{FINDINGS_LABEL[s.followUps]}</Fact>
      </button>

      <div className="flex min-h-6 flex-wrap items-center gap-x-2 gap-y-1.5 text-sm text-ink-2">
        {lastRun ? (
          <>
            <span className="text-ink-3">Last run</span>
            <TaskRef task={lastRun} />
            <TaskStatusPill task={lastRun} />
            <span className="num text-ink-3">{stamp(lastRun.createdAt, now)}</span>
          </>
        ) : (
          <span className="text-ink-3">{s.lastTaskId ? "Last run deleted" : "No runs yet"}</span>
        )}
        {followUps > 0 && (
          <span className="ml-auto text-ink-2">
            <b className="num font-semibold text-ink">{followUps}</b> open follow-up
            {followUps === 1 ? "" : "s"}
          </span>
        )}
      </div>

      {s.lastSkip && (
        <p data-tone="amber" className="-mt-1 flex items-start gap-1.5 text-xs text-ink-2 [--icon:14px]">
          <TriangleAlert aria-hidden className="mt-px flex-none text-tone-ink" />
          <span className="min-w-0">{s.lastSkip}</span>
        </p>
      )}
    </article>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <span className="flex min-w-0 flex-col gap-0.5">
      <span className="text-xs text-ink-3">{label}</span>
      <span className="truncate text-[13px] font-[550] text-ink-2">{children}</span>
    </span>
  );
}

/** Run now · Edit · Delete (a second tap confirms; the menu stays open). */
function ScheduleMenu({ schedule: s, onEdit }: { schedule: Schedule; onEdit: () => void }) {
  const [confirm, setConfirm] = useState(false);
  const run = useRunSchedule(s.id);
  const remove = useDeleteSchedule(s.id);
  // Edit opens a panel that takes the focus: don't hand it back to the menu button.
  const keepFocus = useRef(false);
  return (
    <DropdownMenu onOpenChange={(open) => !open && setConfirm(false)}>
      <DropdownMenuTrigger asChild>
        <Button size="icon-sm" aria-label={`Actions for ${s.name}`} className="-mr-1.5 bg-fill">
          <Ellipsis aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        onCloseAutoFocus={(e) => {
          if (keepFocus.current) e.preventDefault();
          keepFocus.current = false;
        }}
      >
        <DropdownMenuItem disabled={run.isPending} onSelect={() => run.mutate()}>
          <Play aria-hidden />
          Run now
        </DropdownMenuItem>
        <DropdownMenuItem
          onSelect={() => {
            keepFocus.current = true;
            onEdit();
          }}
        >
          <Pencil aria-hidden />
          Edit
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          variant="destructive"
          disabled={remove.isPending}
          onSelect={(e) => {
            if (!confirm) {
              e.preventDefault();
              setConfirm(true);
            } else remove.mutate();
          }}
        >
          <Trash2 aria-hidden />
          {confirm ? "Tap again to delete" : "Delete…"}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
