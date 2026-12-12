import { Check } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** One numbered step of a panel's `<ol>`: `done` swaps the number for a check, `muted` greys a step not reached yet. */
export function Step({
  n,
  done,
  muted,
  children,
}: {
  n: number;
  done?: boolean;
  muted?: boolean;
  children: ReactNode;
}) {
  return (
    <li className="grid grid-cols-[24px_minmax(0,1fr)] gap-3">
      {done ? (
        <span
          data-tone="green"
          className="grid size-6 place-items-center rounded-full bg-[color-mix(in_oklab,var(--tone)_15%,transparent)] text-tone-ink [--icon:14px]"
        >
          <Check aria-hidden />
          <span className="sr-only">Step {n}, done</span>
        </span>
      ) : (
        <span className="num grid size-6 place-items-center rounded-full bg-fill text-xs font-semibold text-ink-2">
          {n}
        </span>
      )}
      <div className={cn("flex min-w-0 flex-col pt-0.5 text-[15px] leading-[1.45]", muted && "text-ink-3")}>
        {children}
      </div>
    </li>
  );
}
