import { ChevronRight, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Link } from "react-router";
import { cn } from "@/lib/utils";
import { IconChip } from "./IconChip";

/**
 * The mock's .list / .row: rows inside one Card (flush), split by inset hairlines.
 * A row with `to` is a whole-row link with a chevron, one with `onClick` a whole-row button with a chevron (it opens a
 * panel); otherwise a plain row (put controls in `end`).
 */
export function List({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div
      className={cn(
        "flex flex-col [&>*+*]:before:absolute [&>*+*]:before:top-0 [&>*+*]:before:right-0 [&>*+*]:before:left-(--row-inset,16px) [&>*+*]:before:h-px [&>*+*]:before:bg-hairline [&>*+*]:before:content-['']",
        className,
      )}
    >
      {children}
    </div>
  );
}

export function Row({
  to,
  onClick,
  icon,
  title,
  sub,
  end,
  className,
}: {
  to?: string;
  onClick?: () => void;
  icon?: LucideIcon;
  title: ReactNode;
  sub?: ReactNode;
  /** Right side: counts, tags, a control. */
  end?: ReactNode;
  className?: string;
}) {
  const body = (
    <>
      {icon && <IconChip icon={icon} />}
      <span className="flex min-w-0 flex-auto flex-col gap-0.5">
        <span className="truncate font-[550] text-ink">{title}</span>
        {sub && <span className="truncate text-sm text-ink-3">{sub}</span>}
      </span>
      {(end || to || onClick) && (
        <span className="flex flex-none items-center gap-2 text-sm text-ink-3">
          {end}
          {(to || onClick) && <ChevronRight aria-hidden className="text-ink-4" />}
        </span>
      )}
    </>
  );
  const cls = cn(
    "relative flex min-h-14 min-w-0 items-center gap-3 px-4 py-2.5",
    icon && "[--row-inset:60px]",
    className,
  );
  const hover = "transition-colors duration-(--dur-1) hover:bg-fill";
  if (to)
    return (
      <Link to={to} className={cn(cls, hover)}>
        {body}
      </Link>
    );
  if (onClick)
    return (
      <button type="button" onClick={onClick} className={cn(cls, hover, "w-full text-left")}>
        {body}
      </button>
    );
  return <div className={cls}>{body}</div>;
}
