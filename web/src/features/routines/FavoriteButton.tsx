import type { Routine } from "@shared/types";
import { Star } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useUpdateRoutine } from "./api";

/**
 * A routine's favorite star (owner, 2026-11-18): pick tiles, library cards, the routine detail header. Shows the new
 * state while the PATCH is pending (the result arrives by SSE "routine"); a failed save toasts (the app's mutation
 * error handler) and the star goes back. Never selects or opens the tile / card it sits on (a stretched link needs
 * `z-[1]` on it via `className`). 40px on phones, 32px from 1024px.
 */
export function FavoriteButton({
  routine,
  className,
}: {
  routine: Pick<Routine, "id" | "favorite">;
  className?: string;
}) {
  const update = useUpdateRoutine(routine.id);
  const on = update.isPending ? Boolean(update.variables.favorite) : Boolean(routine.favorite);
  return (
    <Button
      variant="ghost"
      size="icon"
      aria-pressed={on}
      aria-label={on ? "Remove from favorites" : "Add to favorites"}
      onClick={(e) => {
        e.stopPropagation();
        update.mutate({ favorite: !on });
      }}
      className={cn(
        "flex-none lg:size-8 lg:[--icon:17px]",
        on ? "text-amber-ink hover:text-amber-ink" : "text-ink-3",
        className,
      )}
    >
      <Star aria-hidden className={cn(on && "fill-amber")} />
    </Button>
  );
}
