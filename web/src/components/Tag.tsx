import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import type { Tone } from "./status";

/** The mock's .tag: a small tinted label (category, "Exclusive", "Never shown", "proposed" …). */
export function Tag({
  tone,
  icon: Icon,
  children,
  className,
  title,
}: {
  tone?: Tone;
  icon?: LucideIcon;
  children: ReactNode;
  className?: string;
  title?: string;
}) {
  return (
    <span
      data-tone={tone}
      title={title}
      className={cn(
        "inline-flex h-5 max-w-full flex-none items-center gap-1 rounded-full bg-[color-mix(in_oklab,var(--tone,var(--ink-3))_14%,transparent)] px-2 text-[11px] font-semibold tracking-[0.01em] whitespace-nowrap text-tone-ink [--icon:12px]",
        className,
      )}
    >
      {Icon && <Icon aria-hidden />}
      {children}
    </span>
  );
}

/**
 * A routine's or tool's tags (Routine.tags, Capability.tags) as small tags in the parent's flex row: the first `max`,
 * then "+N" (the rest in its tooltip). Nothing when there are none (old data may lack the field).
 */
export function TagChips({ tags, max = 3 }: { tags: readonly string[] | undefined; max?: number }) {
  if (!tags?.length) return null;
  const rest = tags.slice(max);
  return (
    <>
      {tags.slice(0, max).map((tag) => (
        <Tag key={tag} className="font-medium">
          {tag}
        </Tag>
      ))}
      {rest.length > 0 && (
        <Tag title={rest.join(", ")} className="font-medium">
          +{rest.length}
        </Tag>
      )}
    </>
  );
}
