import { Gauge } from "lucide-react";
import { IconChip } from "@/components/IconChip";
import { NEEDS_SURFACE } from "@/components/NeedsYouCard";
import { resetTime } from "@/lib/planLimit";
import { cn } from "@/lib/utils";

/**
 * The Needs-you card of a plan limit that holds tasks, in NeedsYouCard's layout (red; no action, the tasks continue by
 * themselves). `until`: the reset, when known.
 */
export function PlanLimitCard({
  title = "Claude is at its plan limit",
  waiting,
  until,
  now,
}: {
  title?: string;
  /** How many tasks it holds. */
  waiting: number;
  until: Date | null;
  now: Date;
}) {
  const at = until && resetTime(until, now);
  // d-0132: held tasks resume as soon as the limit clears (Dull checks the plan meters), not only at the reset
  const resets = !at
    ? ""
    : at.startsWith("tomorrow ")
      ? ` (resets tomorrow at ${at.slice("tomorrow ".length)})`
      : ` (resets at ${at})`;
  return (
    <article
      data-tone="red"
      aria-label="Needs you: plan limit"
      className={cn(
        "relative flex min-w-0 flex-col gap-3 rounded-lg p-4 lg:flex-row lg:gap-6",
        NEEDS_SURFACE,
      )}
    >
      <div className="flex min-w-0 flex-col gap-3 lg:w-64 lg:flex-none">
        <header className="flex min-h-[30px] min-w-0 items-center gap-2.5">
          <IconChip icon={Gauge} size="sm" tone="red" />
          <span className="truncate text-sm font-[650] text-tone-ink">Plan limit</span>
        </header>
        <h3 className="text-base leading-[1.3] font-[650] tracking-[-0.01em] [overflow-wrap:anywhere]">
          {title}
        </h3>
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-3">
        <p className="text-sm text-ink-2 [overflow-wrap:anywhere]">
          {waiting} {waiting === 1 ? "task is held and continues" : "tasks are held and continue"} as soon as
          the limit clears{resets}.
        </p>
      </div>
    </article>
  );
}
