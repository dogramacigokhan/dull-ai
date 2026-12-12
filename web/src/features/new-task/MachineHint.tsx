import { defaultMachine } from "@shared/folders";
import type { Machine, Project } from "@shared/types";
import { Laptop, Monitor } from "lucide-react";
import { Segmented } from "@/components/Segmented";
import { isPaired, machineById, waitHint } from "@/lib/machines";

/** The task's machine can't take it now: "Mac is offline: the task will wait for it". */
export function MachineHint({ machine }: { machine: Machine | null }) {
  const hint = machine && waitHint(machine);
  if (!hint) return null;
  return (
    <p className="flex items-center gap-1.5 text-sm text-amber-ink [--icon:15px]">
      <Laptop aria-hidden className="flex-none" />
      {hint}
    </p>
  );
}

/** A project chip's "· Mac" when the project has no folder on this PC (its tasks run on that machine by default). */
export function MachineSuffix({ project, machines }: { project: Project; machines: readonly Machine[] }) {
  const id = project.path ? null : defaultMachine(project);
  return id ? <span className="font-normal opacity-70">· {machineById(id, machines).name}</span> : null;
}

/**
 * Which computer the task runs on (Task.machineId): a "This PC | Mac" switch when the project has a folder on more than
 * one, else the one it has, as a quiet line.
 */
export function MachineSwitch({
  options,
  value,
  onChange,
}: {
  /** The project's computers, This PC first. */
  options: readonly Machine[];
  value: string;
  onChange: (machineId: string) => void;
}) {
  if (options.length > 1)
    return (
      <div className="mt-1.5 flex min-w-0 items-center gap-3">
        <span className="flex-none text-sm text-ink-3">Runs on</span>
        <Segmented
          label="Runs on"
          value={value}
          onChange={onChange}
          options={options.map((m) => ({ value: m.id, label: m.name, icon: isPaired(m) ? Laptop : Monitor }))}
        />
      </div>
    );
  const only = options[0];
  // an offline / revoked one: MachineHint says it ("Mac is offline: the task will wait for it")
  if (!only || waitHint(only)) return null;
  const Icon = isPaired(only) ? Laptop : Monitor;
  return (
    <p className="flex items-center gap-1.5 text-sm text-ink-3 [--icon:15px]">
      <Icon aria-hidden className="flex-none" />
      Runs on {only.name}
    </p>
  );
}
