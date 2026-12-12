import type { Task } from "@shared/types";
import { ChevronDown, ChevronsDownUp, ChevronsUpDown } from "lucide-react";
import { useId, useState } from "react";
import { CurrentStepText } from "@/components/CurrentStep";
import { RefreshStepsButton } from "@/components/RefreshStepsButton";
import { currentText, earlierSplit, type StepLine } from "@/components/steps";
import { StepsTracker } from "@/components/StepsTracker";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { canRefreshSteps, stepPosition } from "@/lib/tasks";
import { usePref } from "@/lib/usePref";
import { cn } from "@/lib/utils";
import { currentSteps } from "./model";

const isBool = (v: unknown): v is boolean => typeof v === "boolean";

type StepsProps = { task: Task; lines: StepLine[]; onScript: (stepId: string) => void };

/**
 * Phones: under the header, outside the scroller: the segmented progress bar, "3/5 · 3 Build bundle" and a chevron,
 * all from the current (not archived) steps; a tap opens the Collapse finished toggle, the Refresh steps button and
 * the StepsTracker (own max height + scroll; open and fold states remembered per device; hidden while typing).
 */
export function StepsStrip({ task, lines, onScript }: StepsProps) {
  const [open, setOpen] = usePref("run.steps-open", false, isBool);
  const id = useId();
  return (
    <div className="flex flex-col">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen(!open)}
        className="flex min-h-11 w-full min-w-0 items-center gap-3 rounded-full bg-fill pr-3 pl-4 text-left text-[13px] transition-colors duration-(--dur-1) hover:bg-fill-2"
      >
        <StepsBar task={task} lines={lines} open={open} />
      </button>
      <div
        id={id}
        hidden={!open}
        className="mt-2 max-h-[calc(var(--vvh,100dvh)*0.4)] overflow-y-auto overscroll-contain rounded-lg bg-surface px-2 py-2 shadow-md keyboard:hidden"
      >
        <StepsPanel task={task} lines={lines} onScript={onScript} />
      </div>
    </div>
  );
}

/**
 * Desktop: the same bar, slimmer, in the task header's second row; a click opens the panel as a popover (a peek:
 * outside click and Esc close it, nothing remembered but the fold state). Picking a script step closes it first.
 */
export function StepsPeek({ task, lines, onScript }: StepsProps) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger className="flex h-7 w-full min-w-0 items-center gap-2.5 rounded-full bg-fill pr-2 pl-3 text-left text-[12.5px] transition-colors duration-(--dur-1) hover:bg-fill-2 data-[state=open]:bg-fill-2">
        <StepsBar task={task} lines={lines} open={open} compact />
      </PopoverTrigger>
      <PopoverContent
        align="end"
        sideOffset={6}
        className="max-h-[min(70vh,var(--radix-popover-content-available-height))] w-[min(480px,calc(100vw-32px))] gap-0 overflow-y-auto overscroll-contain rounded-lg px-2 py-2 shadow-md ring-0"
      >
        <StepsPanel
          task={task}
          lines={lines}
          onScript={(stepId) => {
            setOpen(false);
            onScript(stepId);
          }}
        />
      </PopoverContent>
    </Popover>
  );
}

/** The bar's content: segments, "3/5" (the step at work, stepPosition), the current step's name, the chevron. */
function StepsBar({
  task,
  lines,
  open,
  compact,
}: {
  task: Task;
  lines: StepLine[];
  open: boolean;
  compact?: boolean;
}) {
  const { at, total } = stepPosition(task);
  const active = lines.filter((l) => !l.archived);
  const archived = lines.length - active.length;
  const current = currentText(currentSteps(active));
  return (
    <>
      <span className="sr-only">Steps</span>
      <span
        data-tone={task.pending.length > 0 || task.status === "waiting" ? "amber" : "accent"}
        className={cn(
          "flex flex-none gap-[3px]",
          compact ? "w-24" : "w-[72px] sm:w-[140px]",
          active.length === 0 && "hidden",
        )}
        aria-hidden
      >
        {active.map((l) => (
          <i
            key={l.id}
            className={cn(
              "h-1 flex-1 rounded-[2px] bg-fill-2",
              (l.state === "done" || l.state === "skip") &&
                "bg-[color-mix(in_oklab,var(--ink)_55%,transparent)]",
              (l.state === "now" || l.state === "wait") &&
                "bg-tone shadow-[0_0_8px_color-mix(in_oklab,var(--tone)_70%,transparent)]",
              l.state === "fail" && "bg-red",
            )}
          />
        ))}
      </span>
      {total > 0 && (
        <span className="num flex-none font-semibold text-ink">
          {at}/{total}
        </span>
      )}
      <span className="min-w-0 flex-1 truncate text-ink-2">
        {current ? (
          <CurrentStepText text={current} />
        ) : (
          archived > 0 && (
            <>
              Earlier work · <span className="num">{archived}</span> {archived === 1 ? "step" : "steps"}
            </>
          )
        )}
      </span>
      <ChevronDown
        aria-hidden
        className={cn(
          "flex-none text-ink-3 transition-transform duration-(--dur-2)",
          compact ? "[--icon:14px]" : "[--icon:16px]",
          open && "rotate-180",
        )}
      />
    </>
  );
}

/** Collapse finished (remembered per device, shared by both bars) + Refresh steps, then the compact tracker. */
function StepsPanel({ task, lines, onScript }: StepsProps) {
  const [fold, setFold] = usePref("run.fold-finished", false, isBool);
  const archived = lines.filter((l) => l.archived).length;
  const canFold = fold || earlierSplit(lines, true).earlier.length > archived;
  return (
    <>
      {(canFold || canRefreshSteps(task)) && (
        <div className="flex items-center gap-2 px-1 pt-0.5 pb-1.5">
          {canFold && (
            <Button size="sm" variant="ghost" onClick={() => setFold(!fold)}>
              {fold ? <ChevronsUpDown aria-hidden /> : <ChevronsDownUp aria-hidden />}
              {fold ? "Show finished" : "Collapse finished"}
            </Button>
          )}
          <RefreshStepsButton task={task} className="ml-auto" />
        </div>
      )}
      <StepsTracker steps={lines} compact foldFinished={fold} onScript={onScript} />
    </>
  );
}
