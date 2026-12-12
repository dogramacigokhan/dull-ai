import type { RoutineStep } from "@shared/types";
import { joinedFlags, stageLabels, stepCounts } from "@shared/routineTree";
import { Layers, SquareTerminal } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { ParallelRail } from "./ParallelRail";
import { flagMarks } from "./step-editor/subAgents";
import { railPlaces } from "./steps";

// Step kinds (docs/NESTED.md §4): a script step carries a terminal badge after its title, a nested routine the
// lucide Layers icon + the routine's name; agent steps have no mark.

/** The mock's .kind badge: a script step's terminal mark (sm = .kind-sm, in tiles, cards and editor rows). */
export function ScriptBadge({ size = "md", className }: { size?: "sm" | "md"; className?: string }) {
  return (
    <span
      title="Script"
      className={cn(
        "inline-grid flex-none place-items-center bg-fill-2 text-ink-2 [&>svg]:[stroke-width:2.1]",
        size === "sm" ? "size-[17px] rounded-[5px] [--icon:11px]" : "size-5 rounded-[6px] [--icon:13px]",
        className,
      )}
    >
      <SquareTerminal aria-label="script" />
    </span>
  );
}

/**
 * The mock's .nest-meta: "6 steps · 2 parallel · 1 scripted · 1 nested" (zero parts left out; parallel = members of
 * parallel groups, docs/PARALLEL.md §2), plus any `extra` parts.
 */
export function StepCountsLine({
  steps,
  extra,
  className,
}: {
  steps: readonly RoutineStep[];
  extra?: ReactNode;
  className?: string;
}) {
  const c = stepCounts([...steps]);
  return (
    <p
      className={cn(
        "flex flex-wrap items-center gap-y-0.5 text-[12.5px] text-ink-3 [&_b]:font-semibold [&_b]:text-ink-2",
        "[&>span]:inline-flex [&>span]:items-center [&>span]:gap-1 [&>span]:whitespace-nowrap",
        "[&>span+span]:before:mr-0.5 [&>span+span]:before:ml-1.5 [&>span+span]:before:text-ink-4 [&>span+span]:before:content-['·']",
        className,
      )}
    >
      <span>
        <b className="num">{c.steps}</b> {c.steps === 1 ? "step" : "steps"}
      </span>
      {c.parallel > 0 && (
        <span>
          <b className="num">{c.parallel}</b> parallel
        </span>
      )}
      {c.scripted > 0 && (
        <span>
          <b className="num">{c.scripted}</b> scripted
        </span>
      )}
      {c.nested > 0 && (
        <span>
          <b className="num">{c.nested}</b> nested
        </span>
      )}
      {extra}
    </p>
  );
}

/** A step's marks after its title in tiles and cards: the script badge, Layers for a nested routine, its flags. */
export function StepMarks({ step }: { step: RoutineStep }) {
  return (
    <>
      {step.script && <ScriptBadge size="sm" />}
      {step.use && <Layers aria-label="nested routine" className="flex-none" />}
      {flagMarks(step.flags).map(({ icon: Icon, title }) => (
        <span key={title} title={title} className="flex-none">
          <Icon aria-label={title} />
        </span>
      ))}
    </>
  );
}

/**
 * A nested routine's steps, expanded in place inside a routine tile or library card (mock .nest-kids): "2.1"
 * numbers (by stage: "2.3a") on a guide line, parallel members on the parallel rail; a step nesting yet another
 * routine is one line with a Layers mark. compact = the card.
 */
export function NestedSteps({
  steps,
  prefix,
  compact,
}: {
  steps: readonly RoutineStep[];
  /** "2." */
  prefix: string;
  compact?: boolean;
}) {
  const joined = joinedFlags(steps);
  const labels = stageLabels(joined);
  const rails = railPlaces(joined);
  return (
    <ol
      className={cn(
        "relative flex flex-col before:absolute before:top-0.5 before:bottom-1.5 before:left-[7px] before:w-0.5 before:rounded-[2px] before:bg-fill-2 before:content-['']",
        compact ? "mb-0.5 ml-6" : "mb-1 ml-[38px]",
      )}
    >
      {steps.map((s, i) => (
        <li
          key={s.id}
          className={cn(
            "relative grid items-center gap-1.5 pr-2 text-ink-2",
            compact
              ? "min-h-[22px] grid-cols-[22px_minmax(0,1fr)_auto] pl-4 text-[12.5px]"
              : "min-h-[30px] grid-cols-[26px_minmax(0,1fr)_auto] pl-[18px] text-[13.5px]",
          )}
        >
          <ParallelRail at={rails[i]?.at} className={compact ? "left-[11px]" : "left-3"} />
          <span className="font-mono text-[11px] font-medium tracking-[-0.02em] text-ink-3">
            {prefix}
            {labels[i]}
          </span>
          <span className="truncate">{s.title}</span>
          <span className="flex items-center gap-1.5 text-ink-3 [--icon:13px]">
            <StepMarks step={s} />
          </span>
        </li>
      ))}
    </ol>
  );
}
