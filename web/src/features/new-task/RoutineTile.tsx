import { withoutIntegrationSteps } from "@shared/dullProject";
import type { RoutineStep } from "@shared/types";
import { joinedFlags, resolveTree, stageLabels } from "@shared/routineTree";
import { Check, ChevronRight, Layers, Pencil, Plus, Sparkles, WandSparkles, X } from "lucide-react";
import { useState, type KeyboardEvent, type ReactNode } from "react";
import { IconChip } from "@/components/IconChip";
import { Markdown } from "@/components/Markdown";
import { ParallelRail } from "@/components/ParallelRail";
import { stepChange } from "@/components/step-editor";
import { NestedSteps, StepCountsLine, StepMarks } from "@/components/StepKind";
import { railPlaces } from "@/components/steps";
import { Tag, TagChips } from "@/components/Tag";
import { Button } from "@/components/ui/button";
import { useAppState, useIntegrationMarks } from "@/lib/state";
import { cn } from "@/lib/utils";

/**
 * A selectable routine card, one full-width row: a header row (check circle, name, vN, "AI pick" + badges, the favorite
 * star) over one meta line (step counts, `stats`, up to 2 tags) and the one-line why (the AI's reason or the best
 * match's). The selected tile's steps, "Edit for this task" and the remove (X) button open in place with a height
 * animation (closed, they stay mounted but inert). `steps` are what this task would run (the edited snapshot when selected), `original` the saved
 * ones (changed steps get the accent). A nested routine step is one row (Layers + routine + "4 steps") that expands its
 * steps in place; script steps carry the terminal badge. Parallel steps show their stage label ("2a") and the parallel
 * rail (docs/PARALLEL.md §5).
 */
export function RoutineTile({
  name,
  version,
  badges,
  tags,
  why,
  ai,
  steps,
  original,
  edited,
  selected,
  stats,
  favorite,
  withoutIntegrations,
  onSelect,
  onEdit,
  onRemove,
}: {
  name: string;
  version?: number | null;
  /** Extra tags after the name ("Best match", "default", "tailored", "new", "custom"). */
  badges?: ReactNode;
  /** The routine's own tags (Routine.tags): up to 2 on the meta line, as room allows. */
  tags?: readonly string[];
  /** One line on why it fits: the AI's reason, or the instant best match's. */
  why?: string;
  /** The AI's pick: the "AI pick" badge and an accent "Why". */
  ai?: boolean;
  steps: RoutineStep[];
  original?: readonly RoutineStep[];
  /** "Edited for this task". */
  edited?: boolean;
  selected: boolean;
  /** Meta line parts after the step counts (`<span>`s: runs, "This task only" …). */
  stats?: ReactNode;
  /** The favorite star (`FavoriteButton`); saved routines only. */
  favorite?: ReactNode;
  /** Dull's own project: nested routines open without their integration steps. */
  withoutIntegrations?: boolean;
  onSelect: () => void;
  /** Open the step editor (optionally at a step). */
  onEdit: (stepId?: string) => void;
  /** Clear the task's routine: back to "Auto" (the coordinator picks one at start). */
  onRemove: () => void;
}) {
  const [opened, setOpened] = useState(selected);
  if (selected && !opened) setOpened(true);
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.target !== e.currentTarget || (e.key !== "Enter" && e.key !== " ")) return;
    e.preventDefault();
    onSelect();
  };
  return (
    <article
      role="radio"
      aria-checked={selected}
      aria-label={name}
      tabIndex={0}
      onClick={onSelect}
      onKeyDown={onKeyDown}
      className={cn(
        "relative flex min-w-0 cursor-pointer flex-col rounded-xl bg-surface py-2.5 pl-3 shadow-md transition-shadow duration-(--dur-2) outline-none hover:shadow-lg focus-visible:ring-2 focus-visible:ring-accent",
        favorite ? "pr-1.5 lg:pr-2" : "pr-3.5",
        selected &&
          "shadow-[var(--shadow-md),0_0_0_2px_var(--accent),0_16px_40px_-18px_var(--accent-glow)] hover:shadow-[var(--shadow-md),0_0_0_2px_var(--accent),0_16px_40px_-18px_var(--accent-glow)]",
      )}
    >
      <div
        className={cn(
          "grid min-h-10 items-center gap-x-2.5 gap-y-0.5",
          favorite ? "grid-cols-[auto_minmax(0,1fr)_auto]" : "grid-cols-[auto_minmax(0,1fr)]",
        )}
      >
        <span
          aria-hidden
          className={cn(
            "row-span-2 grid size-[22px] place-items-center rounded-full text-transparent shadow-[inset_0_0_0_1.5px_var(--ink-4)] [--icon:13px]",
            selected && "bg-accent text-on-accent shadow-[0_0_12px_var(--accent-glow)]",
          )}
        >
          <Check />
        </span>
        <h3 className="flex min-w-0 items-center gap-1.5 text-[15px] leading-[1.3] font-[650] tracking-[-0.01em]">
          <span className="min-w-0 truncate">{name}</span>
          {version != null && (
            <span className="flex-none font-mono text-[11.5px] font-medium tracking-[-0.01em] text-ink-3">
              v{version}
            </span>
          )}
          {ai && (
            <Tag
              icon={Sparkles}
              className="bg-[linear-gradient(100deg,color-mix(in_oklab,var(--accent)_22%,transparent),color-mix(in_oklab,var(--chart-1)_16%,transparent))] text-accent-ink"
            >
              AI pick
            </Tag>
          )}
          {badges}
        </h3>
        {favorite && <span className="row-span-2 flex items-center">{favorite}</span>}
        <div className="col-start-2 flex min-w-0 items-center gap-2">
          {steps.length > 0 || stats ? (
            <StepCountsLine
              steps={steps}
              extra={stats}
              className="min-w-0 shrink flex-nowrap overflow-hidden text-[12px]"
            />
          ) : null}
          {tags && tags.length > 0 && (
            // tags that don't fit wrap onto a hidden second line
            <span className="flex h-5 min-w-0 flex-1 flex-wrap gap-1 overflow-hidden">
              <TagChips tags={tags} max={2} />
            </span>
          )}
        </div>
        {why && (
          <p className="col-start-2 -col-end-1 flex min-w-0 items-baseline gap-1.5 pr-2 text-[13px] text-ink-2">
            <b className={cn("flex-none font-[650]", ai ? "text-accent-ink" : "text-ink-3")}>Why</b>
            <Markdown inline noLinks className="truncate">
              {why}
            </Markdown>
          </p>
        )}
      </div>
      <div
        inert={!selected}
        aria-hidden={!selected || undefined}
        className={cn(
          "grid grid-rows-[0fr] opacity-0 transition-[grid-template-rows,opacity] duration-(--dur-3) ease-(--ease)",
          selected && "grid-rows-[1fr] opacity-100",
        )}
      >
        <div className="-ml-2 min-h-0 overflow-hidden pl-2">
          {opened && (
            <TileSteps
              steps={steps}
              original={original}
              edited={edited}
              withoutIntegrations={withoutIntegrations}
              onEdit={onEdit}
              onRemove={onRemove}
            />
          )}
        </div>
      </div>
    </article>
  );
}

/**
 * The selected tile's steps (tap one to edit it for this task), then "Edited for this task", "Edit for this task" and the
 * icon-only remove button.
 */
function TileSteps({
  steps,
  original,
  edited,
  withoutIntegrations,
  onEdit,
  onRemove,
}: {
  steps: RoutineStep[];
  original?: readonly RoutineStep[];
  edited?: boolean;
  withoutIntegrations?: boolean;
  onEdit: (stepId?: string) => void;
  onRemove: () => void;
}) {
  const routines = useAppState((s) => s.routines).data ?? [];
  const marks = useIntegrationMarks();
  const resolved = resolveTree(steps, routines);
  const tree = withoutIntegrations ? withoutIntegrationSteps(resolved, routines, marks) : resolved;
  const joined = joinedFlags(tree);
  const labels = stageLabels(joined);
  const rails = railPlaces(joined);
  const row =
    "grid min-h-(--row) grid-cols-[20px_minmax(0,1fr)_auto] items-center gap-2 rounded-[8px] px-2 text-[13px] text-ink transition-colors duration-(--dur-1) hover:bg-fill";
  return (
    <div className="flex flex-col gap-1 pt-2 pr-1.5 pb-1">
      {tree.length > 0 && (
        <ol className="-ml-1 flex flex-col [--row:32px] lg:[--row:28px]">
          {tree.map((s, i) => {
            const change = original && steps[i] ? stepChange(original, steps[i]) : null;
            const n = (
              <span
                className={cn(
                  "text-right font-mono text-[11.5px] font-medium text-ink-3",
                  change && "text-accent-ink",
                )}
              >
                {labels[i]}
              </span>
            );
            // the row's middle is half --row down (a nested routine's open steps hang below it)
            const at = rails[i]?.at;
            const rail = (
              <ParallelRail
                at={at}
                className={cn(
                  "left-0.5",
                  at === "first" && "top-[calc(var(--row)/2)]",
                  at === "last" && "bottom-auto h-[calc(var(--row)/2)]",
                )}
              />
            );
            if (s.use && s.steps)
              return (
                <li key={s.id} className="relative">
                  {rail}
                  <details>
                    <summary
                      onClick={(e) => e.stopPropagation()} // expands in place; doesn't pick the tile
                      className={cn(row, "cursor-pointer list-none [&::-webkit-details-marker]:hidden")}
                    >
                      {n}
                      <span className="flex min-w-0 items-center gap-1.5 [--icon:14px]">
                        <Layers aria-label="nested routine" className="flex-none text-ink-2" />
                        <span className="truncate font-[550]">{s.use.name ?? s.use.routineId}</span>
                        <small className="flex-none text-[12px] text-ink-3">
                          <span className="num">{s.steps.length}</span>{" "}
                          {s.steps.length === 1 ? "step" : "steps"}
                        </small>
                      </span>
                      <span className="flex items-center gap-1.5 text-ink-3 [--icon:13px]">
                        {change === "edited" && <Tag tone="accent">edited</Tag>}
                        <ChevronRight
                          aria-hidden
                          className="transition-transform duration-(--dur-2) [--icon:15px] [details[open]>summary_&]:rotate-90"
                        />
                      </span>
                    </summary>
                    <NestedSteps steps={s.steps} prefix={`${labels[i]}.`} compact />
                  </details>
                </li>
              );
            return (
              <li key={s.id} className="relative">
                {rail}
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onEdit(s.id);
                  }}
                  className={cn(row, "w-full text-left")}
                >
                  {n}
                  <span className={cn("truncate", change === "added" && "text-accent-ink")}>{s.title}</span>
                  <span className="flex items-center gap-1.5 text-ink-3 [--icon:13px]">
                    {change === "edited" && <Tag tone="accent">edited</Tag>}
                    <StepMarks step={s} />
                  </span>
                </button>
              </li>
            );
          })}
        </ol>
      )}
      <div className="flex items-center gap-2 pl-8">
        {edited && (
          <Tag tone="accent" icon={Pencil}>
            Edited for this task
          </Tag>
        )}
        <Button
          size="sm"
          variant="ghost"
          className="ml-auto min-h-7 px-2.5"
          onClick={(e) => {
            e.stopPropagation();
            onEdit();
          }}
        >
          <Pencil aria-hidden />
          Edit for this task
        </Button>
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label="Remove routine (Auto)"
          title="Remove routine (Auto)"
          className="size-7 [--icon:16px]"
          onClick={(e) => {
            e.stopPropagation();
            onRemove();
          }}
        >
          <X aria-hidden />
        </Button>
      </div>
    </div>
  );
}

/**
 * "Auto", a slim radio row first in every tab (Task.autoRoutine): Start applies no routine (no best match or AI pick)
 * and the task's coordinator picks one itself at start, or works free-form when none fits.
 */
export function AutoTile({ selected, onSelect }: { selected: boolean; onSelect: () => void }) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      onClick={onSelect}
      className={cn(
        "flex min-h-11 min-w-0 items-center gap-2.5 rounded-xl bg-surface py-2 pr-3.5 pl-3 text-left shadow-sm transition-shadow duration-(--dur-2) outline-none hover:shadow-md focus-visible:ring-2 focus-visible:ring-accent",
        selected &&
          "shadow-[var(--shadow-sm),0_0_0_2px_var(--accent),0_12px_32px_-18px_var(--accent-glow)] hover:shadow-[var(--shadow-sm),0_0_0_2px_var(--accent),0_12px_32px_-18px_var(--accent-glow)]",
      )}
    >
      <span
        aria-hidden
        className={cn(
          "grid size-[22px] flex-none place-items-center rounded-full text-transparent shadow-[inset_0_0_0_1.5px_var(--ink-4)] [--icon:13px]",
          selected && "bg-accent text-on-accent shadow-[0_0_12px_var(--accent-glow)]",
        )}
      >
        <Check />
      </span>
      <span className="flex min-w-0 items-center gap-2">
        <span className="flex flex-none items-center gap-1.5 text-[14px] font-[650] tracking-[-0.01em] [--icon:15px]">
          <WandSparkles aria-hidden className="text-ink-3" />
          Auto
        </span>
        <span className="truncate text-[13px] text-ink-3">The coordinator picks one at start</span>
      </span>
    </button>
  );
}

/** The dashed "Custom routine" tile, one row (shown in every tab): makes a new library routine. */
export function CustomTile({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex min-h-[60px] min-w-0 items-center gap-3 rounded-xl border-[1.5px] border-dashed border-ink-4 bg-[color-mix(in_oklab,var(--surface)_55%,transparent)] py-2.5 pr-3.5 pl-3 text-left transition-shadow duration-(--dur-2) hover:shadow-md"
    >
      <IconChip icon={Plus} tone="accent" size="xs" className="rounded-full" />
      <span className="flex min-w-0 items-baseline gap-2">
        <b className="flex-none text-[15px] font-[650] tracking-[-0.01em]">Custom routine</b>
        <span className="truncate text-[13px] text-ink-3">A new routine, saved to your library</span>
      </span>
    </button>
  );
}

/** A compact skeleton tile while the page loads. */
export function SkeletonTile({ width }: { width: number }) {
  return (
    <div
      aria-hidden
      className="flex min-h-[64px] items-center gap-2.5 rounded-xl bg-surface px-3 py-2.5 shadow-md"
    >
      <span className="size-[22px] flex-none animate-pulse rounded-full bg-fill" />
      <span className="flex min-w-0 flex-auto flex-col gap-2">
        <span className="h-3.5 animate-pulse rounded-[6px] bg-fill" style={{ width: `${width}%` }} />
        <span className="h-2.5 w-[46%] animate-pulse rounded-[6px] bg-fill" />
      </span>
    </div>
  );
}
