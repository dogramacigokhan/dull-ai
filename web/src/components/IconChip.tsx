import { cn } from "@/lib/utils";
import type { IconType } from "./labels";
import type { Tone } from "./status";

const SIZES = {
  xs: "size-6 rounded-[8px] [--icon:14px]",
  sm: "size-[30px] rounded-[10px] [--icon:16px]",
  md: "size-9 rounded-[12px] [--icon:18px]",
  lg: "size-11 rounded-[14px] [--icon:22px]",
} as const;

/** The mock's .icon-chip: a tinted rounded square holding one icon (rows, empty states, feed). */
export function IconChip({
  icon: Icon,
  tone,
  size = "md",
  className,
}: {
  icon: IconType;
  tone?: Tone;
  size?: keyof typeof SIZES;
  className?: string;
}) {
  return (
    <span
      data-tone={tone}
      className={cn(
        "inline-grid flex-none place-items-center bg-[color-mix(in_oklab,var(--tone,var(--ink-3))_15%,transparent)] text-tone-ink",
        SIZES[size],
        className,
      )}
    >
      <Icon aria-hidden />
    </span>
  );
}
