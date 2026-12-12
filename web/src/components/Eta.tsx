import { eta } from "@/lib/format";
import { useNow } from "@/lib/useNow";
import { cn } from "@/lib/utils";

/**
 * The mock's .eta (DESIGN §4 rule 5): "Done: <b>14:40</b> · in 18m" — always worded, never a timer icon.
 * `compact` drops the countdown where there's no room. Finished tasks use endedLine() from lib/format.
 */
export function Eta({ at, compact, className }: { at: string; compact?: boolean; className?: string }) {
  const now = useNow();
  const { time, until } = eta(at, now);
  return (
    <span
      className={cn("inline-flex items-baseline gap-1 text-[12.5px] whitespace-nowrap text-ink-3", className)}
    >
      Done:
      <b className="font-mono text-[13px] font-semibold tracking-[-0.02em] text-ink">{time}</b>
      {!compact && (
        <small className="font-mono text-[12px] font-medium tracking-[-0.02em] text-ink-3 before:mr-1 before:text-ink-4 before:content-['·']">
          {until}
        </small>
      )}
    </span>
  );
}
