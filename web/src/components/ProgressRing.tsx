import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * The mock's .ring: a 40px progress circle with a mono label in the middle (tree rows: "3/5", hub:
 * CPU / RAM). `value` 0..1; `color` defaults to the accent.
 */
export function ProgressRing({
  value,
  label,
  color = "var(--accent)",
  title,
  className,
}: {
  value: number | null;
  label: ReactNode;
  color?: string;
  /** Accessible description, e.g. "3 of 5 steps done". */
  title?: string;
  className?: string;
}) {
  const pct = value === null ? 0 : Math.round(Math.min(1, Math.max(0, value)) * 100);
  return (
    <span
      role={title ? "img" : undefined}
      aria-label={title}
      className={cn("relative inline-grid flex-none place-items-center", className)}
    >
      <svg viewBox="0 0 40 40" className="size-10 -rotate-90" aria-hidden>
        <circle cx="20" cy="20" r="16" fill="none" strokeWidth={3.5} className="stroke-fill-2" />
        {pct > 0 && (
          <circle
            cx="20"
            cy="20"
            r="16"
            fill="none"
            strokeWidth={3.5}
            strokeLinecap="round"
            pathLength={100}
            strokeDasharray={`${pct} 100`}
            style={{ stroke: color }}
          />
        )}
      </svg>
      <span className="absolute font-mono text-[11px] font-semibold tracking-[-0.03em] text-ink" aria-hidden>
        {label}
      </span>
    </span>
  );
}
