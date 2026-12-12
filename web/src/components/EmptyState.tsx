import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { IconChip } from "./IconChip";

/**
 * The mock's .empty: icon chip, bold title, one short line, optional next action.
 * Every list / page uses it for its empty state (and for errors, with tone="red" + a retry action).
 */
export function EmptyState({
  icon,
  title,
  children,
  action,
  tone,
  className,
}: {
  icon?: LucideIcon;
  title: string;
  /** One short line under the title. */
  children?: ReactNode;
  /** A Button (the next action). */
  action?: ReactNode;
  tone?: "neutral" | "red" | "amber" | "accent" | "green";
  className?: string;
}) {
  return (
    <div
      className={cn("flex flex-col items-center gap-2 px-4 py-7 text-center text-sm text-ink-3", className)}
    >
      {icon && <IconChip icon={icon} tone={tone} size="lg" className="mb-1" />}
      <b className="text-[15px] font-semibold text-ink">{title}</b>
      {children && <p className="max-w-sm">{children}</p>}
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}
