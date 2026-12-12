import type { Usage } from "@shared/types";
import { SunMoon } from "lucide-react";
import { Meter } from "@/components/Meter";
import type { Tone } from "@/components/status";
import { Button } from "@/components/ui/button";
import { Slot, type UsageFootRow } from "@/ext";
import { percent } from "@/lib/format";
import { useSystemLatest } from "@/lib/state";
import { paceHint, usageRows } from "@/lib/usage";
import { resolvedDark, useAppearance } from "@/lib/useAppearance";
import { useNow } from "@/lib/useNow";
import { cn } from "@/lib/utils";

type Row = UsageFootRow;

/**
 * The sidebar's foot: CPU, RAM and the weekly use (the "sidebar.usage" slot: the login's week, or what an extension
 * shows there: a row per plan under a caption), then the plan label and the theme toggle, outside the slot (a part that
 * throws or draws no rows keeps them). Compact (collapsed sidebar): the same rows as stacked mini rows, no caption or
 * plan label.
 */
export function SidebarFoot({ usage, compact = false }: { usage?: Usage; compact?: boolean }) {
  const sample = useSystemLatest();
  const { theme, setTheme } = useAppearance();
  const now = useNow(60_000);
  const system: Row[] = [
    { key: "cpu", label: "CPU", value: sample ? sample.cpu / 100 : null },
    { key: "ram", label: "RAM", value: sample ? sample.memUsed / sample.memTotal : null },
  ];
  const plan = planWeek(usage, now);
  const themeToggle = (
    <Button
      size="icon-sm"
      aria-label="Toggle light or dark theme"
      onClick={() => setTheme(resolvedDark(theme) ? "light" : "dark")}
    >
      <SunMoon aria-hidden />
    </Button>
  );

  if (compact) {
    const rows = (weeks: readonly Row[]) => weeks.map(({ key, ...row }) => <MiniRow key={key} {...row} />);
    return (
      <div className="mt-auto flex w-full flex-col gap-2.5 pt-3.5 pb-1">
        {system.map(({ key, ...row }) => (
          <MiniRow key={key} {...row} />
        ))}
        <Slot name="sidebar.usage" now={now} plan={plan} rows={rows} fallback={rows([plan])} />
        <div className="flex justify-center">{themeToggle}</div>
      </div>
    );
  }

  // the weekly rows, under a caption when given (the plan label then hides: the rows name the plans)
  const rows = (weeks: readonly Row[], caption?: string) => (
    <>
      {caption && (
        <span data-caption className="text-xs text-ink-3">
          {caption}
        </span>
      )}
      {weeks.map(({ key, ...row }) => (
        <FootRow key={key} {...row} />
      ))}
    </>
  );
  return (
    <div className="group/foot mt-auto flex flex-col gap-2.5 px-2.5 pt-3.5 pb-1">
      {system.map(({ key, ...row }) => (
        <FootRow key={key} {...row} />
      ))}
      <Slot name="sidebar.usage" now={now} plan={plan} rows={rows} fallback={rows([plan])} />
      <div className="flex items-center gap-2 text-xs text-ink-3">
        <span className="grow group-has-data-caption/foot:invisible">{usage?.plan}</span>
        {themeToggle}
      </div>
    </div>
  );
}

/** The plan's weekly window (S5 Usage.windows); no figure once its reset time has passed. */
function planWeek(usage: Usage | undefined, now: Date): Row {
  const week = usage ? usageRows(usage, now).find((r) => r.key === "seven_day") : undefined;
  return {
    key: "week",
    label: "Week",
    value: week?.fraction ?? null,
    tone: week && week.tone !== "neutral" ? week.tone : undefined,
    marker: week?.pace?.elapsed,
    hint: week && paceHint(week),
  };
}

const pctText = (value: number | null) => (value === null ? "–" : `${Math.round(value * 100)}%`);

/** The text takes warning tones only. */
const pctTone = (tone?: Tone) => (tone === "amber" || tone === "red" ? "text-tone-ink" : "text-ink-2");

/** A label, a meter (the weekly ones: with the plan strip's pace caret and colour) and the %. */
function FootRow({ label, name, value, tone, marker, hint }: Omit<Row, "key">) {
  return (
    <div
      data-tone={tone}
      className="flex items-center gap-2 text-xs text-ink-3"
      title={name ? [name, hint].filter(Boolean).join(" · ") : hint}
    >
      <span className="w-10 flex-none truncate">{label}</span>
      <Meter
        value={value}
        tone={tone}
        label={name ?? label}
        marker={marker}
        valueText={hint && `${percent(value)} used · ${hint}`}
        className="flex-1"
      />
      <span className={cn("num w-[34px] text-right", pctTone(tone))}>{pctText(value)}</span>
    </div>
  );
}

/** Collapsed sidebar: the short label and the % on one line, the meter under them; the full name in the tooltip. */
function MiniRow({ label, name, value, tone, marker, hint }: Omit<Row, "key">) {
  return (
    <div
      data-tone={tone}
      className="flex flex-col gap-1 text-[10px] leading-tight text-ink-3"
      title={[name ?? label, hint].filter(Boolean).join(" · ")}
    >
      <span className="flex items-baseline justify-between gap-0.5">
        <span className="min-w-0 truncate">{label}</span>
        <span className={cn("num flex-none text-[11px]", pctTone(tone))}>{pctText(value)}</span>
      </span>
      <Meter
        value={value}
        tone={tone}
        label={name ?? label}
        marker={marker}
        valueText={hint && `${percent(value)} used · ${hint}`}
      />
    </div>
  );
}
