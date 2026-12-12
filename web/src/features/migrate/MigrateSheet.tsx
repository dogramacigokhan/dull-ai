import type { MigrationWhen, TaskMigration } from "@shared/types";
import { Check, Laptop, Monitor } from "lucide-react";
import { RadioGroup } from "radix-ui";
import { useState } from "react";
import { Field } from "@/components/Field";
import { IconChip } from "@/components/IconChip";
import { ResponsivePanel } from "@/components/ResponsivePanel";
import { Segmented } from "@/components/Segmented";
import { StatusDot } from "@/components/StatusDot";
import { TaskTitle } from "@/components/TaskTitle";
import { currentLines, currentText, taskStepLines } from "@/components/steps";
import { Button } from "@/components/ui/button";
import { isPaired, machinesOf } from "@/lib/machines";
import {
  defaultTarget,
  isWorking,
  migrateItem,
  migrationTargets,
  targetStatus,
  untilHint,
  untilOptions,
  whenHint,
  whenOptions,
  type MigrationTarget,
} from "@/lib/migration";
import { useAppState } from "@/lib/state";
import { useMigrateTask } from "@/lib/taskActions";
import { stepCount } from "@/lib/tasks";
import { useNow } from "@/lib/useNow";
import { cn } from "@/lib/utils";

/**
 * When's options in rows: two per row on phones (an odd last one spans the row); from 640px four fit one row, five go
 * three + two.
 */
const whenGrid = (count: number) =>
  cn(
    "grid grid-cols-2 rounded-[20px] [&>:last-child:nth-child(odd)]:col-span-2",
    count > 4 ? "sm:grid-cols-3" : "sm:flex sm:rounded-full",
  );

/**
 * Migrate task (docs/MACHINES.md §11.5): To (the project's other computers), When (only while the coordinator works),
 * Until <X> is online (only while the picked computer is offline; live from the machine SSE, its value kept when it
 * hides). Mount it with a fresh key per opening.
 */
export function MigrateSheet({
  taskId,
  open,
  onOpenChange,
}: {
  taskId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const now = useNow();
  const state = useAppState((s) => {
    const task = s.tasks.find((t) => t.id === taskId);
    const project = task?.projectId ? s.projects.find((p) => p.id === task.projectId) : undefined;
    const machines = machinesOf(s);
    return {
      task,
      project,
      machines,
      targets: task && project ? migrationTargets(task, project, machines, s.tasks) : [],
    };
  }).data;
  const targets = state?.targets ?? [];
  const [to, setTo] = useState(() => defaultTarget(targets)?.machine.id ?? "");
  const [when, setWhen] = useState<MigrationWhen>("now");
  const [whileOffline, setWhileOffline] = useState<TaskMigration["whileOffline"]>("keep");
  const migrate = useMigrateTask(taskId);

  const task = state?.task;
  if (!task || !state.project) return null;
  const target = targets.find((t) => t.machine.id === to);
  const name = target?.machine.name ?? "";
  const working = isWorking(task);
  const offline = target?.state.kind === "offline";
  const current = when === "step" ? currentText(currentLines(taskStepLines(task, now))) : undefined;
  const whenChoices = whenOptions(stepCount(task) > 0);
  const ready =
    !!target && !target.disabled && migrateItem(task, state.project, state.machines)?.kind === "move";

  const submit = () => {
    if (!ready) return;
    migrate.mutate(
      { to, ...(working ? { when } : {}), ...(offline ? { whileOffline } : {}) },
      { onSuccess: () => onOpenChange(false) },
    );
  };

  return (
    <ResponsivePanel
      open={open}
      onOpenChange={onOpenChange}
      title="Migrate task"
      sub={<TaskTitle task={task} />}
      footer={
        <>
          <Button variant="ghost" className="sm:ml-auto" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            variant="primary"
            className="max-sm:flex-1"
            disabled={!ready || migrate.isPending}
            onClick={submit}
          >
            {name ? `Migrate to ${name}` : "Migrate"}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-5">
        <Field label="To">
          <RadioGroup.Root aria-label="To" value={to} onValueChange={setTo} className="flex flex-col gap-0.5">
            {targets.map((t) => (
              <TargetRow key={t.machine.id} target={t} now={now} />
            ))}
          </RadioGroup.Root>
        </Field>

        {working && (
          <Field label="When" hint={whenHint(when, current?.title, current?.more)}>
            <Segmented
              label="When"
              block
              className={whenGrid(whenChoices.length)}
              value={when}
              onChange={setWhen}
              options={whenChoices}
            />
          </Field>
        )}

        {offline && (
          <Field label={`Until ${name} is online`} hint={untilHint(whileOffline, { name, when, working })}>
            <Segmented
              label={`Until ${name} is online`}
              block
              value={whileOffline}
              onChange={setWhileOffline}
              options={untilOptions(working, name)}
            />
          </Field>
        )}
      </div>
    </ResponsivePanel>
  );
}

/** One computer: icon, name, status dot + line; revoked / update needed are shown but can't be picked. */
function TargetRow({ target, now }: { target: MigrationTarget; now: Date }) {
  const { machine, state, disabled } = target;
  const status = targetStatus(state, now);
  return (
    <RadioGroup.Item
      value={machine.id}
      disabled={disabled}
      className={cn(
        "grid min-h-[52px] w-full grid-cols-[auto_minmax(0,1fr)_16px] items-center gap-3 rounded-lg px-3 py-2 text-left transition-colors duration-(--dur-1) hover:bg-fill",
        "data-[state=checked]:bg-[color-mix(in_oklab,var(--accent)_12%,var(--pop))]",
        "data-disabled:cursor-not-allowed data-disabled:opacity-55 data-disabled:hover:bg-transparent",
      )}
    >
      <IconChip icon={isPaired(machine) ? Laptop : Monitor} size="sm" />
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="truncate text-[15px] leading-tight font-[550] text-ink">{machine.name}</span>
        <span className="flex min-w-0 items-center gap-1.5 text-[13px] leading-tight text-ink-3">
          <StatusDot tone={status.tone} className="size-[7px]" />
          <span className="truncate">{status.label}</span>
        </span>
      </span>
      <RadioGroup.Indicator className="text-accent-ink [--icon:16px]">
        <Check aria-hidden />
      </RadioGroup.Indicator>
    </RadioGroup.Item>
  );
}
