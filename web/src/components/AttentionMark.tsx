import { CircleAlert } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * "Needs the owner": a solid amber exclamation (mock .attn), never a soft dot (DESIGN §4 rule 4).
 * Size comes from --icon (default 18px) or a size-* class.
 */
export function AttentionMark({ className, label }: { className?: string; label?: string }) {
  return (
    <CircleAlert
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      className={cn(
        "[&_circle]:fill-amber [&_circle]:stroke-amber [&_line]:stroke-on-amber [&_line]:[stroke-width:3] [&_path]:stroke-on-amber [&_path]:[stroke-width:3]",
        className,
      )}
    />
  );
}
