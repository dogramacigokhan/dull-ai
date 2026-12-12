import type { LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";

/** The mock's .seg: a pill group of mutually exclusive options (aria-pressed buttons). */
export function Segmented<T extends string>({
  value,
  options,
  onChange,
  label,
  block,
  iconOnly,
  className,
}: {
  value: T;
  options: readonly { value: T; label: string; icon?: LucideIcon }[];
  onChange: (value: T) => void;
  /** Accessible group name. */
  label: string;
  block?: boolean;
  /** Show only the icons; each option's label becomes its accessible name and tooltip. */
  iconOnly?: boolean;
  className?: string;
}) {
  return (
    <div
      role="group"
      aria-label={label}
      className={cn(
        "scrollbar-none inline-flex max-w-full gap-0.5 overflow-x-auto rounded-full bg-fill p-[3px]",
        block && "flex w-full",
        className,
      )}
    >
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          aria-pressed={o.value === value}
          aria-label={iconOnly ? o.label : undefined}
          title={iconOnly ? o.label : undefined}
          onClick={() => onChange(o.value)}
          className={cn(
            "relative inline-flex min-h-8 flex-none items-center justify-center gap-1.5 rounded-full px-3.5 text-[13px] font-[550] whitespace-nowrap text-ink-2 transition-colors duration-(--dur-1) [--icon:15px] hover:text-ink",
            "aria-pressed:bg-raised aria-pressed:text-ink aria-pressed:shadow-(--seg-shadow)",
            block && "flex-1",
            iconOnly && "px-3",
          )}
        >
          {o.icon && <o.icon aria-hidden />}
          {!iconOnly && o.label}
        </button>
      ))}
    </div>
  );
}
