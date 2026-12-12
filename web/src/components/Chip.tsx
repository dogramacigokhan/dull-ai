import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import type { IconType } from "./labels";

/** The mock's .chip: a selectable pill (filters). Pressed = neutral primary fill. */
export function Chip({
  pressed,
  onClick,
  icon: Icon,
  count,
  dense,
  children,
}: {
  pressed: boolean;
  onClick: () => void;
  icon?: IconType;
  count?: number;
  /** From 1024px a small 28px chip (the Messages list pane); phones keep the regular one. */
  dense?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      onClick={onClick}
      className={cn(
        "hit-44 inline-flex min-h-[34px] flex-none items-center gap-1.5 rounded-full bg-fill px-3.5 text-[13px] font-[550] whitespace-nowrap text-ink-2 transition-colors duration-(--dur-1) [--icon:15px] hover:bg-fill-2 hover:text-ink aria-pressed:bg-primary aria-pressed:text-on-primary",
        dense && "lg:min-h-7 lg:gap-1 lg:px-2.5 lg:text-xs lg:[--icon:13px]",
      )}
    >
      {Icon && <Icon aria-hidden />}
      {children}
      {count !== undefined && <span className="num opacity-70">{count}</span>}
    </button>
  );
}

/** The mock's .chip-row: scrolls sideways edge to edge on phones, wraps from 1024px. */
export function ChipRow({
  label,
  children,
  className,
}: {
  label: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      role="group"
      aria-label={label}
      className={cn(
        // py-1.5 holds the chips' hit-44 overflow (else the row also scrolls vertically); -my-1 keeps the old spacing
        "scrollbar-none -mx-4 -my-1 flex gap-2 overflow-x-auto overflow-y-hidden px-4 py-1.5 lg:mx-0 lg:flex-wrap lg:px-0",
        className,
      )}
    >
      {children}
    </div>
  );
}
