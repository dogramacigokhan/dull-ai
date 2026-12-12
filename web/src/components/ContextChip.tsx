import type { AgentContext } from "@shared/types";
import type { MouseEvent } from "react";
import { contextLines, contextPercent, contextTone } from "@/lib/context";
import { useAppState } from "@/lib/state";
import { cn } from "@/lib/utils";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover";

/**
 * A coordinator's / the Dull agent's context window use as a small "31%" chip; a tap opens the absolute values
 * ("312k / 1M tokens · approx · updated 14:02") and the reset threshold. Nothing when the agent has no context yet.
 */
export function ContextChip({
  context,
  className,
}: {
  context: AgentContext | undefined;
  className?: string;
}) {
  const reset = useAppState((s) => s.settings.contextReset.tokens).data ?? 0;
  if (!context) return null;
  const pct = contextPercent(context);
  const tone = contextTone(context, reset);
  const lines = contextLines(context, reset);
  // Chips sit inside links (task nodes, list rows): a tap opens the popover, never the link (portal clicks bubble here too).
  const stop = (e: MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
  };
  return (
    <span className="contents" onClick={stop}>
      <Popover>
        <PopoverTrigger
          aria-label={`Context ${pct}% used`}
          data-tone={tone}
          className={cn(
            "relative inline-flex h-5 flex-none items-center rounded-full bg-[color-mix(in_oklab,var(--tone,var(--ink-3))_12%,transparent)] px-1.5 text-[11px] font-semibold whitespace-nowrap text-tone-ink num after:absolute after:-inset-2 after:content-['']",
            !tone && "text-ink-3",
            className,
          )}
        >
          {pct}%
        </PopoverTrigger>
        <PopoverContent
          side="top"
          sideOffset={8}
          className="z-70 w-max max-w-72 gap-0.5 rounded-sm bg-primary px-3 py-2 text-[12.5px] leading-[1.4] font-medium text-on-primary shadow-lg ring-0"
        >
          <span className="num">Context · {lines.usage}</span>
          <span className="opacity-75">{lines.reset}</span>
        </PopoverContent>
      </Popover>
    </span>
  );
}
