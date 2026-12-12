import { cn } from "@/lib/utils";
import type { RailAt } from "./steps";

/**
 * The parallel rail (docs/PARALLEL.md §5): a 2px rounded line in a step list's number gutter that joins a parallel
 * group's rows — the first row's part runs from its middle down, the last row's down to its middle. Absolutely
 * placed: the row is `relative` and `className` sets `left` (and may move the middle with `top` / `bottom`).
 */
export function ParallelRail({ at, className }: { at: RailAt | undefined; className?: string }) {
  if (!at) return null;
  return (
    <span
      aria-hidden
      className={cn(
        "pointer-events-none absolute w-0.5 rounded-full bg-ink-4",
        at === "first" ? "top-1/2 bottom-0" : at === "last" ? "top-0 bottom-1/2" : "inset-y-0",
        className,
      )}
    />
  );
}
