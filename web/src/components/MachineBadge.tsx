import type { Machine } from "@shared/types";
import { Laptop, Monitor } from "lucide-react";
import { isPaired, machineBlock, STATUS_WORD } from "@/lib/machines";
import { Tag } from "./Tag";

/**
 * A computer as a small tag: Laptop + a paired machine's name, amber while it can't take tasks (offline, revoked, runner
 * update needed); Monitor + "This PC" for this PC. Task badges render it only for tasks off this PC; project cards list
 * every computer the project has a folder on.
 */
export function MachineBadge({ machine, className }: { machine: Machine; className?: string }) {
  const block = machineBlock(machine);
  const state = block === "update" ? "Update needed" : STATUS_WORD[machine.status];
  return (
    <Tag
      icon={isPaired(machine) ? Laptop : Monitor}
      tone={block ? "amber" : undefined}
      title={`${machine.name} · ${state}`}
      className={className}
    >
      {machine.name}
    </Tag>
  );
}
