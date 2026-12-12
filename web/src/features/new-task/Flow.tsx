import { Check, ChevronLeft, X } from "lucide-react";
import { Fragment, type ReactNode } from "react";
import { Link } from "react-router";
import { cn } from "@/lib/utils";

const STEPS = ["Describe", "Routine", "Start"] as const;

/** The mock's .stepper (new-task flow): done steps green with a check, the current one in primary. */
export function Stepper({ at }: { at: 0 | 1 | 2 }) {
  return (
    <div
      aria-label="Progress"
      className="flex items-center gap-1.5 text-[13px] text-ink-3 [view-transition-name:new-task-stepper]"
    >
      {STEPS.map((label, i) => (
        <Fragment key={label}>
          {i > 0 && <b className="h-px w-4 bg-ink-4" />}
          <span
            aria-current={i === at ? "step" : undefined}
            className={cn("inline-flex items-center gap-1.5", i === at && "font-semibold text-ink")}
          >
            <i
              className={cn(
                "inline-grid size-5 place-items-center rounded-full bg-fill-2 font-mono text-[11px] font-semibold text-ink-3 not-italic [--icon:12px]",
                i < at && "bg-[color-mix(in_oklab,var(--green)_18%,transparent)] text-green-ink",
                i === at && "bg-primary text-on-primary",
              )}
            >
              {i < at ? <Check aria-label="done" /> : i + 1}
            </i>
            {label}
          </span>
        </Fragment>
      ))}
    </div>
  );
}

/** The mock's .back-link above a page title ("Cancel", "Describe"). */
export function BackLink({
  to,
  label,
  close,
  viewTransition,
}: {
  to: string;
  label: string;
  close?: boolean;
  viewTransition?: boolean;
}) {
  const Icon = close ? X : ChevronLeft;
  return (
    <Link
      to={to}
      viewTransition={viewTransition}
      className="-ml-1.5 inline-flex min-h-8 items-center gap-1 self-start rounded-full pr-2 text-sm font-medium text-ink-2 [--icon:18px] hover:text-ink"
    >
      <Icon aria-hidden />
      {label}
    </Link>
  );
}

/**
 * The mock's .actionbar: a sticky glass pill above the tab bar (phone) / at the bottom (desktop). While typing on a
 * phone the tab bar hides, so it drops to the bottom edge.
 */
export function ActionBar({ children }: { children: ReactNode }) {
  return (
    <div className="sticky bottom-(--dock) z-15 mt-2 flex items-center gap-2 rounded-full bg-glass py-2 pr-2 pl-2.5 shadow-(--composer-shadow) backdrop-blur-[24px] backdrop-saturate-[1.8] [view-transition-name:new-task-bar] keyboard:bottom-2 lg:bottom-5">
      {children}
    </div>
  );
}
