import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Card } from "@/components/Card";
import { IconChip } from "@/components/IconChip";
import { List } from "@/components/List";
import type { Tone } from "@/components/status";
import { cn } from "@/lib/utils";

/** The mock's .group: a small grey title over one card of setting rows. */
export function Group({ id, title, children }: { id: string; title: ReactNode; children: ReactNode }) {
  return (
    <section aria-labelledby={id} className="flex min-w-0 flex-col gap-2">
      <h2
        id={id}
        className="flex scroll-mt-[calc(var(--safe-t)+16px)] items-center gap-2 px-1 text-[13px] font-semibold text-ink-3"
      >
        {title}
      </h2>
      <Card flush>
        <List>{children}</List>
      </Card>
    </section>
  );
}

/**
 * The mock's .setting: icon, title (+ sub line), control at the end. `stack` puts the control under the title
 * on phones (two selects, a URL field).
 */
export function SettingRow({
  icon,
  tone,
  title,
  sub,
  end,
  stack,
  className,
}: {
  icon?: LucideIcon;
  tone?: Tone;
  title: ReactNode;
  sub?: ReactNode;
  end?: ReactNode;
  stack?: boolean;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "relative flex min-h-14 min-w-0 items-center gap-3 px-4 py-2.5",
        icon && "[--row-inset:58px]",
        stack && "flex-wrap gap-y-2.5 pt-3 pb-3.5 min-[700px]:flex-nowrap min-[700px]:py-2.5",
        className,
      )}
    >
      {icon && <IconChip icon={icon} tone={tone} size="sm" />}
      <span className="flex min-w-0 flex-1 flex-col gap-px">
        <span className="flex items-center gap-1.5 text-[15px] font-[550]">{title}</span>
        {sub && <span className="truncate text-[13px] text-ink-3">{sub}</span>}
      </span>
      {end && (
        <span
          className={cn(
            "flex flex-none items-center gap-2 text-[14px] text-ink-2",
            stack && "w-full flex-wrap min-[700px]:w-auto max-[699px]:pl-[42px]",
          )}
        >
          {end}
        </span>
      )}
    </div>
  );
}
