import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** The mock's .page: centred column (max 1180px; narrow = 760px) with the page's sections. */
export function Page({
  narrow,
  className,
  children,
}: {
  narrow?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div
      className={cn(
        "mx-auto flex w-full flex-col gap-8",
        narrow ? "max-w-[760px]" : "max-w-[1180px]",
        className,
      )}
    >
      {children}
    </div>
  );
}

/** The mock's .page-header: big title, optional meta line and actions on the right. */
export function PageHeader({
  title,
  eyebrow,
  meta,
  actions,
  stack,
}: {
  title: ReactNode;
  /** Small line above the title (e.g. a back link). */
  eyebrow?: ReactNode;
  /** One line of facts under the title (counts, times). */
  meta?: ReactNode;
  actions?: ReactNode;
  /** Mock .page-header-stack: on phones the actions go under the title (the first one grows); side by side from 1024px. */
  stack?: boolean;
}) {
  return (
    <header
      className={cn(
        "flex items-start justify-between gap-4",
        stack && "flex-col items-stretch lg:flex-row lg:items-end",
      )}
    >
      <div className="flex min-w-0 flex-col gap-2">
        {eyebrow}
        <h1 className="text-title font-bold tracking-[-0.028em]">{title}</h1>
        {meta && (
          <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1.5 text-sm text-ink-2 [--icon:14px]">
            {meta}
          </div>
        )}
      </div>
      {actions && (
        <div
          className={cn(
            "flex flex-none items-center gap-2",
            stack && "*:first:flex-auto lg:*:first:flex-none",
          )}
        >
          {actions}
        </div>
      )}
    </header>
  );
}
