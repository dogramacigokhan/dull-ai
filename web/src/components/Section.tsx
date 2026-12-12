import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** The mock's .section: a titled block (.section-head with an optional .count and an action on the right). */
export function Section({
  id,
  title,
  count,
  action,
  children,
  className,
}: {
  /** The heading's id (the section is labelled by it). */
  id: string;
  title: ReactNode;
  count?: number;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section aria-labelledby={id} className={cn("flex min-w-0 flex-col gap-3", className)}>
      <div className="flex min-h-8 items-center justify-between gap-3">
        <h2 id={id} className="flex items-center gap-2 text-lg font-[650] tracking-[-0.015em]">
          {title}
          {count !== undefined && (
            <span className="inline-grid h-[22px] min-w-[22px] place-items-center rounded-full bg-fill-2 px-[7px] font-mono text-[12px] font-semibold text-ink-2">
              {count}
            </span>
          )}
        </h2>
        {action}
      </div>
      {children}
    </section>
  );
}
