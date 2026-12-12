import type { Routine } from "@shared/types";
import { stepCounts } from "@shared/routineTree";
import { GitPullRequest } from "lucide-react";
import { Link } from "react-router";
import { IconChip } from "@/components/IconChip";
import { StatusPill } from "@/components/StatusPill";
import { Tag, TagChips } from "@/components/Tag";
import { stamp } from "@/lib/format";
import { FavoriteButton } from "./FavoriteButton";
import { CATEGORY_ICON } from "./icons";
import { CATEGORY_LABEL, type RoutineNumbers } from "./model";

/**
 * The mock's .routine-card, compact (owner, 2026-11-18: no description, easy to scan): one row (group icon, name + vN,
 * the favorite star) over one meta line (steps · parallel · runs · success · last run, then the status pills and up to 2 tags as
 * room allows). The name is the link, stretched over the card; the star sits above it.
 */
export function RoutineCard({
  routine,
  numbers,
  now,
}: {
  routine: Routine;
  numbers: RoutineNumbers;
  now: Date;
}) {
  const { steps, parallel } = stepCounts(routine.steps);
  const runs = routine.stats.runs;
  return (
    <article className="relative grid min-h-10 min-w-0 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-2.5 gap-y-0.5 rounded-lg bg-surface py-2.5 pr-1.5 pl-3 shadow-md transition-shadow duration-(--dur-2) hover:shadow-lg lg:pr-2">
      <span className="row-span-2" title={CATEGORY_LABEL[routine.category]}>
        <IconChip icon={CATEGORY_ICON[routine.category]} size="sm" />
        <span className="sr-only">{CATEGORY_LABEL[routine.category]}</span>
      </span>
      <h2 className="flex min-w-0 items-baseline gap-1.5 text-[15px] leading-[1.3] font-[650] tracking-[-0.01em]">
        <Link
          to={`/routines/${encodeURIComponent(routine.id)}`}
          className="truncate decoration-ink-4 underline-offset-3 after:absolute after:inset-0 after:rounded-lg after:content-[''] hover:underline"
        >
          {routine.name}
        </Link>
        <span className="flex-none font-mono text-[11.5px] font-medium tracking-[-0.01em] text-ink-3">
          v{routine.version}
        </span>
      </h2>
      <FavoriteButton routine={routine} className="z-[1] row-span-2" />
      <div className="col-start-2 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <p className="min-w-0 truncate text-[12px] text-ink-3 [&_b]:font-semibold [&_b]:text-ink-2">
          <b className="num">{steps}</b> {steps === 1 ? "step" : "steps"}
          {parallel > 0 && (
            <>
              {" "}
              · <b className="num">{parallel}</b> parallel
            </>
          )}{" "}
          · <b className="num">{runs}</b> {runs === 1 ? "run" : "runs"}
          {numbers.success !== null && (
            <>
              {" "}
              · <b className="num">{Math.round(numbers.success * 100)}%</b> success
            </>
          )}
          {routine.stats.lastRunAt && <> · last {stamp(routine.stats.lastRunAt, now)}</>}
        </p>
        {numbers.needsYou > 0 && (
          <StatusPill status="waiting">
            {numbers.needsYou} {numbers.needsYou === 1 ? "needs" : "need"} you
          </StatusPill>
        )}
        {numbers.running > 0 && <StatusPill status="running">{numbers.running} running</StatusPill>}
        {numbers.suggestions > 0 && (
          <Tag icon={GitPullRequest}>
            {numbers.suggestions} {numbers.suggestions === 1 ? "suggestion" : "suggestions"}
          </Tag>
        )}
        {routine.tags?.length > 0 && (
          // tags that don't fit wrap onto a hidden second line
          <span className="flex h-5 min-w-0 flex-1 flex-wrap gap-1 overflow-hidden">
            <TagChips tags={routine.tags} max={2} />
          </span>
        )}
      </div>
    </article>
  );
}
