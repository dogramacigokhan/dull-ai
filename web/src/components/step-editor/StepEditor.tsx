import type { RoutineStep } from "@shared/types";
import {
  closestCenter,
  DndContext,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import { SortableContext, sortableKeyboardCoordinates, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { Plus } from "lucide-react";
import { useRef, useState, type KeyboardEvent } from "react";
import { usePref } from "@/lib/usePref";
import { cn } from "@/lib/utils";
import { Segmented } from "../Segmented";
import { Button } from "../ui/button";
import { stepChange, stepPlaces, stepsReducer, type StepAction } from "./model";
import type { Nesting } from "./StepDetail";
import { StepRow } from "./StepRow";
import { StepText } from "./StepText";

export interface StepEditorProps {
  steps: RoutineStep[];
  /** Every edit hands the host the new list (the host decides when and how to save; see cleanSteps). */
  onChange: (steps: RoutineStep[]) => void;
  /** The saved steps: new steps get the accent tint, changed ones an "edited" tag. */
  original?: readonly RoutineStep[];
  /** A "Type a step, press Enter" field under the list (quick entry, e.g. the custom routine popup; List mode). */
  quickAdd?: boolean;
  /** Accessible name of the list. */
  label?: string;
  /**
   * Steps may nest routines (the routine detail's editor; `selfId` = the routine being edited, left out of the
   * picker). Without it (the task-only editors: the owner doesn't nest while setting up a task) the Routine kind is
   * hidden and a nested step is opaque: move or delete only.
   */
  nesting?: Nesting;
}

const UNDO_MS = 8000;

type EditorMode = "text" | "list";
const isEditorMode = (v: unknown): v is EditorMode => v === "text" || v === "list";

/**
 * The shared step editor (routine detail, new routine, the task's routine popups), controlled. Two modes, remembered
 * per device: Text (default; owner 2026-11-18: usable on a phone) = the steps as one numbered list (StepText,
 * ./text.ts); List = the structured editor (StepList).
 */
export function StepEditor(props: StepEditorProps) {
  const [mode, setMode] = usePref<EditorMode>("steps.editor", "text", isEditorMode);
  return (
    <div className="flex min-w-0 flex-col gap-2.5">
      <Segmented
        label="Edit steps as"
        value={mode}
        onChange={setMode}
        options={[
          { value: "text", label: "Text" },
          { value: "list", label: "List" },
        ]}
        className="self-start [&>button]:px-3"
      />
      {mode === "text" ? (
        <StepText
          steps={props.steps}
          onChange={props.onChange}
          original={props.original}
          label={props.label ?? "Steps"}
          nesting={props.nesting}
        />
      ) : (
        <StepList {...props} />
      )}
    </div>
  );
}

/**
 * List mode (mock .step-editor): reorder by drag (handle; keyboard too) or Move up / down, delete with undo, "+"
 * between every two steps and at both ends, tap a title to edit it in place: its kind (agent, script or nested
 * routine) and that kind's fields. Logic in ./model.ts.
 */
function StepList({ steps, onChange, original, quickAdd, label = "Steps", nesting }: StepEditorProps) {
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [insertAt, setInsertAt] = useState<number | null>(null);
  const [removed, setRemoved] = useState<{ step: RoutineStep; index: number; ledNext: boolean } | null>(null);
  const undoTimer = useRef<number | undefined>(undefined);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const dispatch = (action: StepAction) => onChange(stepsReducer(steps, action));
  // stage labels ("2a"), the parallel rail and the switch's hint per step (docs/PARALLEL.md §5)
  const places = stepPlaces(steps);

  function onDragEnd({ active, over }: DragEndEvent) {
    if (!over || active.id === over.id) return;
    const from = steps.findIndex((s) => s.id === active.id);
    const to = steps.findIndex((s) => s.id === over.id);
    dispatch({ type: "move", from, to });
  }

  function remove(step: RoutineStep, index: number) {
    dispatch({ type: "remove", id: step.id });
    if (expandedId === step.id) setExpandedId(null);
    // undo puts back a parallel group's head as its head
    setRemoved({ step, index, ledNext: !!steps[index + 1]?.flags?.parallel });
    window.clearTimeout(undoTimer.current);
    undoTimer.current = window.setTimeout(() => setRemoved(null), UNDO_MS);
  }

  function undo() {
    if (!removed) return;
    dispatch({ type: "restore", ...removed });
    setRemoved(null);
    window.clearTimeout(undoTimer.current);
  }

  /** Enter adds and keeps a field open right after the new step, for quick entry. */
  function insert(index: number, title: string, keepOpen: boolean) {
    dispatch({ type: "insert", index, title });
    setInsertAt(keepOpen ? index + 1 : null);
  }

  const gap = (index: number) => (
    <InsertGap
      index={index}
      count={steps.length}
      after={places[index - 1]?.label}
      active={insertAt === index}
      onOpen={() => setInsertAt(index)}
      onAdd={(title, keepOpen) => insert(index, title, keepOpen)}
      onClose={() => setInsertAt(null)}
    />
  );

  return (
    <div className="flex flex-col">
      <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
        <SortableContext items={steps.map((s) => s.id)} strategy={verticalListSortingStrategy}>
          <ol aria-label={label} className="flex flex-col">
            <li className="list-none">{gap(0)}</li>
            {steps.map((step, i) => (
              <StepRow
                key={step.id}
                step={step}
                index={i}
                count={steps.length}
                place={places[i]!}
                change={original ? stepChange(original, step) : null}
                expanded={expandedId === step.id}
                onToggle={() => setExpandedId(expandedId === step.id ? null : step.id)}
                onRemove={() => remove(step, i)}
                dispatch={dispatch}
                after={gap(i + 1)}
                nesting={nesting}
              />
            ))}
          </ol>
        </SortableContext>
      </DndContext>
      {quickAdd && <QuickAdd onAdd={(title) => dispatch({ type: "insert", index: steps.length, title })} />}
      {removed && (
        <div
          role="status"
          className="sticky bottom-2 z-10 mx-auto mt-3 flex w-fit max-w-full items-center gap-3 rounded-full bg-primary py-1.5 pr-1.5 pl-[18px] text-[14px] font-medium text-on-primary shadow-lg"
        >
          <span className="min-w-0 truncate">Removed “{removed.step.title.trim() || "Untitled step"}”</span>
          <Button
            size="sm"
            onClick={undo}
            className="bg-[color-mix(in_oklab,var(--on-primary)_12%,transparent)] text-on-primary hover:bg-[color-mix(in_oklab,var(--on-primary)_20%,transparent)]"
          >
            Undo
          </Button>
        </div>
      )}
    </div>
  );
}

/** The "+" between two steps (mock .step-insert); open = the new-step field (mock .insert-field). */
function InsertGap({
  index,
  count,
  after,
  active,
  onOpen,
  onAdd,
  onClose,
}: {
  index: number;
  count: number;
  /** The label of the step before the gap ("2a"). */
  after?: string;
  active: boolean;
  onOpen: () => void;
  onAdd: (title: string, keepOpen: boolean) => void;
  onClose: () => void;
}) {
  if (active) return <InsertField onAdd={onAdd} onClose={onClose} />;
  const where =
    index === 0 ? "at the start" : index === count ? "at the end" : `after step ${after ?? index}`;
  return (
    <div className="relative flex h-[22px] items-center justify-center before:absolute before:inset-x-[50px] before:top-1/2 before:h-[1.5px] before:rounded-[2px] before:transition-colors before:duration-(--dur-1) before:content-[''] hover:before:bg-accent-soft">
      <button
        type="button"
        aria-label={`Add a step ${where}`}
        onClick={onOpen}
        className="relative z-[1] grid size-6 place-items-center rounded-full bg-pop text-ink-3 shadow-[0_0_0_1px_var(--hairline),0_1px_3px_rgba(0,0,0,0.12)] transition-[color,background,transform] duration-(--dur-1) [--icon:14px] after:absolute after:-inset-x-6 after:-inset-y-2.5 after:content-[''] hover:scale-110 hover:bg-accent hover:text-on-accent"
      >
        <Plus aria-hidden />
      </button>
    </div>
  );
}

function InsertField({
  onAdd,
  onClose,
}: {
  onAdd: (title: string, keepOpen: boolean) => void;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState("");
  // The field unmounts right after Enter / Escape (it moves or closes): don't act on that blur too.
  const settled = useRef(false);

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Enter") {
      e.preventDefault();
      settled.current = true;
      if (draft.trim()) onAdd(draft, true);
      else onClose();
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation(); // close the field, not the sheet around the editor
      settled.current = true;
      onClose();
    }
  }

  return (
    <div className="py-1.5">
      <label className="flex min-h-[52px] w-full items-center gap-2 rounded-md bg-accent-soft py-1 pr-1.5 pl-3.5 text-accent-ink shadow-[inset_0_0_0_1.5px_var(--accent)] [--icon:16px]">
        <Plus aria-hidden />
        <span className="sr-only">New step title</span>
        <input
          autoFocus
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={onKeyDown}
          onBlur={() => {
            if (settled.current) return;
            settled.current = true;
            if (draft.trim()) onAdd(draft, false);
            else onClose();
          }}
          placeholder="New step title"
          enterKeyHint="done"
          className="h-10 min-w-0 flex-1 border-0 bg-transparent text-[15px] font-[550] text-ink outline-none placeholder:font-normal placeholder:text-ink-3"
        />
        <kbd className="hidden rounded-[6px] bg-fill px-1.5 py-px font-mono text-[11px] text-ink-3 sm:inline-block">
          ↵
        </kbd>
      </label>
    </div>
  );
}

/** Mock .step-add-end: type a step, press Enter; it lands at the end and the field stays ready. */
function QuickAdd({ onAdd }: { onAdd: (title: string) => void }) {
  const [draft, setDraft] = useState("");
  return (
    <label
      className={cn(
        "mt-1 flex min-h-12 items-center gap-2.5 rounded-md px-3.5 text-[14px] text-ink-3 shadow-[inset_0_0_0_1.5px_var(--hairline)] [--icon:16px]",
        "focus-within:shadow-[inset_0_0_0_1.5px_var(--accent),0_0_0_4px_var(--accent-soft)]",
      )}
    >
      <Plus aria-hidden />
      <span className="sr-only">New step</span>
      <input
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== "Enter") return;
          e.preventDefault();
          if (!draft.trim()) return;
          onAdd(draft);
          setDraft("");
        }}
        placeholder="Type a step, press Enter"
        enterKeyHint="done"
        className="h-10 min-w-0 flex-1 border-0 bg-transparent text-[15px] text-ink outline-none placeholder:text-ink-3"
      />
      <kbd className="hidden rounded-[6px] bg-fill px-1.5 py-px font-mono text-[11px] text-ink-3 sm:inline-block">
        ↵
      </kbd>
    </label>
  );
}
