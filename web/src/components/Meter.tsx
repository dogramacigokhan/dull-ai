import { cn } from "@/lib/utils";
import type { Tone } from "./status";

const pctOf = (v: number) => Math.round(Math.min(1, Math.max(0, v)) * 100);

/**
 * The mock's .meter: a thin bar, value 0..1 (null = unknown → empty). `marker` (0..1) adds a caret: a tick a bit
 * taller than the bar (e.g. the share of the plan's week gone), outlined in the card colour so it reads on the fill.
 * `tickAt` (0..1) adds a thinner neutral tick under the caret.
 */
export function Meter({
  value,
  tone,
  size = "md",
  label,
  marker,
  tickAt,
  valueText,
  className,
}: {
  value: number | null;
  tone?: Tone;
  size?: "md" | "lg";
  /** Accessible name, e.g. "CPU". */
  label?: string;
  marker?: number | null;
  tickAt?: number | null;
  /** Read out instead of the bare percentage, e.g. "13% used · 4% of the week gone". */
  valueText?: string;
  className?: string;
}) {
  return (
    <span
      role="meter"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={value === null ? undefined : pctOf(value)}
      aria-valuetext={valueText}
      data-tone={tone}
      className={cn("relative block rounded-full bg-fill-2", size === "lg" ? "h-2" : "h-1.5", className)}
    >
      <i
        className="absolute inset-y-0 left-0 rounded-[inherit] bg-[var(--tone,var(--ink-2))]"
        style={{ width: `${value === null ? 0 : pctOf(value)}%` }}
      />
      {tickAt != null && (
        <i
          aria-hidden
          className="absolute -inset-y-0.5 w-px bg-ink-3"
          style={{ left: `${pctOf(tickAt)}%` }}
        />
      )}
      {marker != null && (
        <i
          aria-hidden
          className="absolute -inset-y-[3px] w-0.5 -translate-x-1/2 rounded-full bg-ink shadow-[0_0_0_1px_var(--surface)]"
          style={{ left: `${pctOf(marker)}%` }}
        />
      )}
    </span>
  );
}
