import type { RoutineStep } from "@shared/types";
import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  ArrowDown,
  ArrowUp,
  Copy,
  EllipsisVertical,
  GripVertical,
  Layers,
  Split,
  Trash2,
} from "lucide-react";
import type { ReactNode } from "react";
import { useAppState } from "@/lib/state";
import { cn } from "@/lib/utils";
import { ParallelRail } from "../ParallelRail";
import { ScriptBadge } from "../StepKind";
import { Button } from "../ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../ui/dropdown-menu";
import type { StepAction, StepPlace } from "./model";
import { StepDetail, type Nesting } from "./StepDetail";
import { flagMarks } from "./subAgents";

/**
 * One sortable step (mock .step-row): drag handle, number, title with its kind and flag marks (tap = expand in
 * place), actions menu, delete. `after` renders below the row inside the same sortable item (the "+" gap that
 * follows it), so the gap travels with its step while dragging. Without `nesting` (the task-only editors) a nested
 * routine step is opaque: it moves and goes, but doesn't expand. A parallel group's members (docs/PARALLEL.md §5) show
 * their stage label ("2a") and the parallel rail beside it, across the "+" gaps between them; the menu's "Run with the
 * step above" (and the expanded step's switch) sets or clears the step's own flag.
 */
export function StepRow({
  step,
  index,
  count,
  place,
  change,
  expanded,
  onToggle,
  onRemove,
  dispatch,
  after,
  nesting,
}: {
  step: RoutineStep;
  index: number;
  count: number;
  /** Its stage label, rail and parallel hint (model.ts stepPlaces). */
  place: StepPlace;
  change: "added" | "edited" | null;
  expanded: boolean;
  onToggle: () => void;
  onRemove: () => void;
  dispatch: (action: StepAction) => void;
  after: ReactNode;
  nesting?: Nesting;
}) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } =
    useSortable({ id: step.id });
  const routines = useAppState((s) => s.routines).data;
  const title = step.title.trim();
  const opaque = Boolean(step.use) && !nesting;
  const open = expanded && !opaque;
  const parallel = !!step.flags?.parallel;
  const setParallel = (on: boolean) =>
    dispatch({ type: "update", id: step.id, patch: { flags: { ...step.flags, parallel: on } } });
  const nestName = step.use
    ? (routines?.find((r) => r.id === step.use?.routineId)?.name ?? step.use.name ?? step.use.routineId)
    : "";

  const head = (
    <>
      <span className={cn("min-w-0 truncate", !title && "font-normal text-ink-3")}>
        {title || "Untitled step"}
      </span>
      {!open && step.script && <ScriptBadge size="sm" />}
      {!open && step.use && (
        <span
          title={nestName ? `Nests ${nestName}` : "Nests a routine"}
          className="flex min-w-0 items-center gap-1 text-[13px] font-medium text-ink-3 [--icon:14px]"
        >
          <Layers aria-label="nested routine" className="flex-none" />
          <span className="truncate">
            {nestName}
            {step.use.version ? ` v${step.use.version}` : ""}
          </span>
        </span>
      )}
      {!open &&
        flagMarks(step.flags).map(({ icon: Icon, title: tip }) => (
          <span key={tip} title={tip} className="flex-none text-ink-3 [--icon:14px]">
            <Icon aria-label={tip} />
          </span>
        ))}
      {change === "edited" && (
        <span
          data-tone="accent"
          className="inline-flex h-5 flex-none items-center rounded-full bg-[color-mix(in_oklab,var(--tone)_14%,transparent)] px-2 text-[11px] font-semibold text-tone-ink"
        >
          edited
        </span>
      )}
    </>
  );
  const headClass = "flex min-h-11 min-w-0 items-center gap-2 px-1 text-left text-[15px] font-[550] text-ink";

  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={cn("relative list-none", isDragging && "z-10")}
    >
      {/* between the grip and the number; the badge's middle is 26px down, the gap below belongs to the row. Over a
          closed row; an open row's opaque surface covers it (its fields span the row on phones). */}
      <ParallelRail
        at={place.rail}
        className={cn(
          "left-8",
          !open && "z-[1]",
          place.rail === "first" && "top-[26px]",
          place.rail === "last" && "bottom-auto h-[26px]",
        )}
      />
      <div
        className={cn(
          "relative grid min-h-[52px] grid-cols-[22px_22px_minmax(0,1fr)_auto_auto] items-center gap-1.5 rounded-md bg-fill py-1 pr-1 pl-2 transition-[background,box-shadow] duration-(--dur-2) hover:bg-fill-2",
          change === "added" && "bg-accent-soft hover:bg-accent-soft",
          open &&
            "items-start bg-pop shadow-[inset_0_0_0_1.5px_var(--accent),0_0_0_4px_var(--accent-soft),var(--shadow-md)] hover:bg-pop",
          isDragging && "bg-pop shadow-lg",
        )}
      >
        <button
          ref={setActivatorNodeRef}
          type="button"
          data-vaul-no-drag // dragging a step must not drag the phone sheet around the editor
          aria-label={`Drag to reorder step ${place.label}`}
          className="grid h-11 w-[22px] cursor-grab touch-none place-items-center text-ink-3 [--icon:16px] active:cursor-grabbing"
          {...attributes}
          {...listeners}
        >
          <GripVertical aria-hidden />
        </button>
        <span
          className={cn(
            "grid h-11 place-items-center font-mono text-[12px] font-semibold text-ink-3",
            change === "added" && "text-accent-ink",
          )}
        >
          {place.label}
        </span>
        {opaque ? (
          <span className={headClass}>{head}</span>
        ) : (
          <button type="button" aria-expanded={open} onClick={onToggle} className={headClass}>
            {head}
          </button>
        )}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button size="icon" className="size-9 [--icon:17px]" aria-label="Step actions">
              <EllipsisVertical aria-hidden />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem
              disabled={index === 0}
              onSelect={() => dispatch({ type: "move", from: index, to: index - 1 })}
            >
              <ArrowUp aria-hidden />
              Move up
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={index === count - 1}
              onSelect={() => dispatch({ type: "move", from: index, to: index + 1 })}
            >
              <ArrowDown aria-hidden />
              Move down
            </DropdownMenuItem>
            {!opaque && (
              <DropdownMenuItem onSelect={() => dispatch({ type: "duplicate", id: step.id })}>
                <Copy aria-hidden />
                Duplicate
              </DropdownMenuItem>
            )}
            <DropdownMenuCheckboxItem
              disabled={index === 0}
              checked={parallel}
              onCheckedChange={(on) => setParallel(on === true)}
            >
              <Split aria-hidden />
              Run with the step above
            </DropdownMenuCheckboxItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <Button size="icon" className="size-9 [--icon:17px]" aria-label="Delete step" onClick={onRemove}>
          <Trash2 aria-hidden />
        </Button>
        {open && (
          <StepDetail
            step={step}
            nesting={nesting}
            parallel={index > 0 ? { on: parallel, hint: place.hint, onChange: setParallel } : undefined}
            onPatch={(patch) => dispatch({ type: "update", id: step.id, patch })}
            onKind={(kind, routineId) => dispatch({ type: "kind", id: step.id, kind, routineId })}
          />
        )}
      </div>
      {after}
    </li>
  );
}
