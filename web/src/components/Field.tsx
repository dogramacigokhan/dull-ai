import { ChevronDown } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";
import { cn } from "@/lib/utils";
import { fieldControlClass } from "./ui/input";

/** The mock's .field: a label over its control (Input, Textarea, NativeSelect …), optional hint under it. */
export function Field({
  label,
  htmlFor,
  optional,
  hint,
  children,
  className,
}: {
  label: ReactNode;
  /** The control's id (omit when the label wraps nothing focusable, e.g. a group). */
  htmlFor?: string;
  optional?: boolean;
  hint?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("flex min-w-0 flex-col gap-1.5", className)}>
      <label htmlFor={htmlFor} className="flex items-center gap-1.5 text-sm font-[550] text-ink-2">
        {label}
        {optional && <span className="font-normal text-ink-3">optional</span>}
      </label>
      {children}
      {hint && <p className="text-xs text-ink-3">{hint}</p>}
    </div>
  );
}

/**
 * The mock's .select / .select-pill: a native <select> (the phone's own picker) in the field tone.
 * pill = the compact rounded one used at the end of setting rows.
 */
export function NativeSelect({ pill, className, ...props }: ComponentProps<"select"> & { pill?: boolean }) {
  return (
    <span className={cn("relative min-w-0", pill ? "inline-flex flex-none" : "flex w-full")}>
      <select
        className={cn(
          fieldControlClass,
          "cursor-pointer appearance-none pr-9",
          pill && "min-h-9 w-auto rounded-full py-0 pr-[34px] pl-3.5 text-[13px] font-[550]",
          className,
        )}
        {...props}
      />
      <ChevronDown
        aria-hidden
        className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-ink-3 [--icon:15px]"
      />
    </span>
  );
}
