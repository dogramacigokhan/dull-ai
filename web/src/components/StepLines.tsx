import {
  Circle,
  CircleCheck,
  CircleDot,
  CircleSlash,
  CircleX,
  GitBranch,
  History,
  Layers,
  SquareTerminal,
  type LucideIcon,
} from "lucide-react";
import type { CSSProperties } from "react";
import { cn } from "@/lib/utils";
import { AttentionMark } from "./AttentionMark";
import { ParallelRail } from "./ParallelRail";
import type { StepState } from "./status";
import { childProgress, type StepLine } from "./steps";
import { LinkedText } from "./TaskRef";

const ICONS: Record<Exclude<StepState, "wait">, LucideIcon> = {
  done: CircleCheck,
  now: CircleDot,
  todo: Circle,
  fail: CircleX,
  skip: CircleSlash,
};

const ROW: Record<StepState, string> = {
  done: "text-ink-2 [&>svg]:text-green-ink [&_.n]:text-green-ink",
  now: "bg-accent-soft font-semibold text-ink [&>svg]:animate-breathe-ring [&>svg]:text-accent-ink [&_.end]:text-accent-ink [&_.n]:text-accent-ink",
  wait: "bg-[color-mix(in_oklab,var(--amber)_15%,transparent)] font-semibold text-ink [&_.end]:text-amber-ink [&_.n]:text-amber-ink",
  todo: "",
  fail: "bg-[color-mix(in_oklab,var(--red)_12%,transparent)] font-semibold text-ink [&>svg]:text-red-ink [&_.end]:text-red-ink [&_.n]:text-red-ink",
  skip: "line-through decoration-ink-4",
};

/**
 * The mock's .step-lines (DESIGN §4 rule 6): a task's steps as compact colour-coded lines — done green
 * check, current accent, waiting on the owner amber "!", pending muted, failed red, added = git-branch.
 * Used by graph nodes, the phone tree and task rows (sm; lg = the larger rows). Build `steps` with
 * taskStepLines() / routineStepLines() from ./steps. One line per top-level step (docs/NESTED.md §4): a nested
 * routine's line has its rolled-up state and Layers + done/total of its steps at the end; a script step a terminal
 * glyph before its time. Nothing expands here (a tap opens the task). Parallel groups (docs/PARALLEL.md §5): members
 * show their letter label ("2a") and the parallel rail in the number column's left gutter; several may be "now". The
 * number column fits the list's longest label, so titles stay aligned. Archived steps are one muted first line,
 * "Earlier work" with "N steps" at the end.
 */
export function StepLines({
  steps,
  size = "sm",
  className,
}: {
  steps: StepLine[];
  size?: "sm" | "lg";
  className?: string;
}) {
  const lg = size === "lg";
  const archived = steps.filter((s) => s.archived).length;
  const current = archived ? steps.filter((s) => !s.archived) : steps;
  // mono digits: ~6.4px (sm, 11px) / ~7px (lg, 12px) per character; the git-branch mark needs the minimum
  const longest = Math.max(1, ...current.map((s) => s.label?.length ?? 0));
  const numW = lg ? Math.max(18, Math.ceil(longest * 7) + 1) : Math.max(14, Math.ceil(longest * 6.4) + 1);
  const row = lg
    ? "-mx-2.5 h-[38px] grid-cols-[17px_var(--num-w)_minmax(0,1fr)_auto] gap-x-2.5 rounded-sm px-2.5 [--icon:17px]"
    : "-mx-1.5 h-[19px] grid-cols-[13px_var(--num-w)_minmax(0,1fr)_auto] gap-x-1.5 rounded-[6px] px-1.5 [--icon:13px]";
  const endText = lg ? "gap-1 text-[12.5px] [--icon:14px]" : "gap-[3px] text-[11px] [--icon:12px]";
  return (
    <ol
      aria-label="Steps"
      style={{ "--num-w": `${numW}px` } as CSSProperties}
      className={cn(
        "flex min-w-0 flex-col leading-none tracking-[-0.003em]",
        lg ? "text-[14px]" : "text-[12.5px]",
        className,
      )}
    >
      {archived > 0 && (
        <li
          className={cn(
            "relative grid items-center text-ink-3 [&>svg]:[stroke-width:2.2] [&>svg]:text-ink-4",
            row,
          )}
        >
          <History aria-hidden />
          <span />
          <span className="truncate">Earlier work</span>
          <span className={cn("end font-mono font-medium tracking-[-0.02em] text-ink-3", endText)}>
            {archived} {archived === 1 ? "step" : "steps"}
          </span>
        </li>
      )}
      {current.map((step) => {
        const Icon = step.state === "wait" ? null : ICONS[step.state];
        const progress = step.children ? childProgress(step) : null;
        const tip = [
          step.nest &&
            `${step.nest.name}${step.nest.version ? ` v${step.nest.version}` : ""}${progress ? ` · ${progress.done} of ${progress.total} done` : ""}`,
          step.diverted && `Diverted (${step.diverted.kind}): ${step.diverted.reason}`,
        ].filter(Boolean);
        return (
          <li
            key={step.id}
            data-state={step.state}
            title={tip.length ? tip.join("\n") : undefined}
            className={cn(
              "relative grid items-center text-ink-3 [&>svg]:[stroke-width:2.2] [&>svg]:text-ink-4",
              row,
              ROW[step.state],
            )}
          >
            {Icon ? <Icon aria-hidden /> : <AttentionMark />}
            {/* in the gap between the state icon and the number */}
            <ParallelRail at={step.group?.at} className={lg ? "left-[31px]" : "left-[21px]"} />
            <span
              className={cn(
                "n grid place-items-center font-mono font-medium tracking-[-0.02em] text-ink-3",
                lg ? "text-[12px] [--icon:15px]" : "text-[11px] [--icon:12px]",
                step.label === null && "text-accent-ink",
              )}
            >
              {step.label ?? (
                <>
                  <GitBranch aria-hidden />
                  <span className="sr-only">added</span>
                </>
              )}
            </span>
            <span className="truncate">
              <LinkedText text={step.title} />
            </span>
            {step.kind !== "agent" || step.end ? (
              <span
                className={cn(
                  "end inline-flex items-center justify-end font-mono font-medium tracking-[-0.02em] text-ink-3 [&>svg]:[stroke-width:2.2]",
                  endText,
                )}
              >
                {step.kind === "routine" ? (
                  <>
                    <Layers aria-label="nested routine" />
                    {progress && `${progress.done}/${progress.total}`}
                  </>
                ) : (
                  <>
                    {step.kind === "script" && <SquareTerminal aria-label="script" />}
                    {step.end}
                  </>
                )}
              </span>
            ) : (
              <span />
            )}
          </li>
        );
      })}
    </ol>
  );
}
