import {
  ListChecks,
  Pause,
  PencilLine,
  Play,
  RotateCcw,
  Square,
  Trash2,
  type LucideIcon,
} from "lucide-react";
import { DESTRUCTIVE, type Control } from "@/lib/taskControls";
import type { TaskControls } from "@/lib/useTaskControls";
import { DropdownMenuItem, DropdownMenuSeparator } from "./ui/dropdown-menu";

const CONTINUE = "Sends “Continue” to the coordinator.";

const ITEM = {
  pause: { icon: Pause, label: "Pause", sub: "Stops now. Resume carries on." },
  resume: { icon: Play, label: "Resume", sub: CONTINUE },
  retry: { icon: RotateCcw, label: "Retry", sub: CONTINUE },
  markDone: { icon: ListChecks, label: "Mark done" },
  moveToDraft: { icon: PencilLine, label: "Move to draft" },
  stop: { icon: Square, label: "Stop", sub: "Ends the run and its session." },
  removeFromQueue: { icon: Square, label: "Remove from queue" },
  delete: { icon: Trash2, label: "Delete" },
} as const satisfies Record<Control, { icon: LucideIcon; label: string; sub?: string }>;

/**
 * The task controls inside a host's DropdownMenuContent (d-0133; state and actions: lib/useTaskControls.ts). Each acts
 * at once, with no model call; the destructive ones (Stop, Remove from queue, Delete) go after a separator, drawn when
 * anything sits above them (`hostItems`: the host's own items come first). Sub-lines are always shown (phones: no hover).
 */
export function TaskControlItems({ controls, hostItems }: { controls: TaskControls; hostItems?: boolean }) {
  const safe = controls.items.filter((c) => !DESTRUCTIVE.has(c));
  const destructive = controls.items.filter((c) => DESTRUCTIVE.has(c));
  return (
    <>
      {safe.map((c) => (
        <ControlItem key={c} control={c} controls={controls} />
      ))}
      {destructive.length > 0 && (safe.length > 0 || hostItems) && <DropdownMenuSeparator />}
      {destructive.map((c) => (
        <ControlItem key={c} control={c} controls={controls} />
      ))}
    </>
  );
}

function ControlItem({ control, controls }: { control: Control; controls: TaskControls }) {
  const item: { icon: LucideIcon; label: string; sub?: string } = ITEM[control];
  const Icon = item.icon;
  const label = control === "delete" && controls.confirmDelete ? "Tap again to delete" : item.label;
  return (
    <DropdownMenuItem
      variant={DESTRUCTIVE.has(control) ? "destructive" : "default"}
      disabled={controls.busy}
      className={item.sub ? "items-start py-2" : undefined}
      onSelect={(e) => {
        if (!controls.act(control)) e.preventDefault();
      }}
    >
      <Icon aria-hidden className={item.sub ? "mt-0.5" : undefined} />
      {item.sub ? (
        <span className="flex min-w-0 flex-col gap-0.5">
          {label}
          <span className="text-xs leading-tight font-normal text-ink-3">{item.sub}</span>
        </span>
      ) : (
        label
      )}
    </DropdownMenuItem>
  );
}
