import type { Routine } from "@shared/types";
import { Star } from "lucide-react";
import { Link } from "react-router";
import { cn } from "@/lib/utils";
import { favoritesOf } from "./model";

/** The Chip look (components/Chip), as a button or a link. */
const CHIP =
  "hit-44 inline-flex min-h-[34px] max-w-[16rem] flex-none items-center gap-1.5 rounded-full bg-fill px-3.5 text-[13px] font-[550] whitespace-nowrap text-ink-2 transition-colors duration-(--dur-1) [--icon:15px] hover:bg-fill-2 hover:text-ink aria-pressed:bg-primary aria-pressed:text-on-primary";

/**
 * The favorites row (owner, 2026-11-18): ONE line of star chips right above the routine groups, scrolling sideways
 * (edge to edge on phones), never wrapping; nothing without favorites. With `onPick` (pick a routine) a tap picks that
 * routine and the chip of `selectedId` shows pressed; without it (the library) the chips open the routine.
 */
export function FavoritesRow({
  routines,
  onPick,
  selectedId,
  className,
}: {
  routines: readonly Routine[];
  onPick?: (routine: Routine) => void;
  selectedId?: string | null;
  className?: string;
}) {
  const favorites = favoritesOf(routines);
  if (favorites.length === 0) return null;
  return (
    <div
      role="group"
      aria-label="Favorite routines"
      className={cn(
        // py-1.5: room for the chips' 44px hit area inside the scroller
        "scrollbar-none -mx-4 flex gap-2 overflow-x-auto px-4 py-1.5 lg:mx-0 lg:px-0",
        className,
      )}
    >
      {favorites.map((r) => {
        const content = (
          <>
            <Star aria-hidden className="flex-none fill-amber text-amber-ink" />
            <span className="truncate">{r.name}</span>
          </>
        );
        return onPick ? (
          <button
            key={r.id}
            type="button"
            aria-pressed={selectedId === r.id}
            onClick={() => onPick(r)}
            className={CHIP}
          >
            {content}
          </button>
        ) : (
          <Link key={r.id} to={`/routines/${encodeURIComponent(r.id)}`} className={CHIP}>
            {content}
          </Link>
        );
      })}
    </div>
  );
}
