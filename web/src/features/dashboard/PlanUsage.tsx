import type { Usage } from "@shared/types";
import { Gauge, TriangleAlert } from "lucide-react";
import { Card } from "@/components/Card";
import { IconChip } from "@/components/IconChip";
import { Meter } from "@/components/Meter";
import { limitText } from "@/lib/planLimit";
import { ago, dayClock, money, percent, until } from "@/lib/format";
import { cn } from "@/lib/utils";
import { paceHint, usageRows, type UsageRow } from "@/lib/usage";

/**
 * The plan strip at the top of the dashboard (a compact take on the mock's .usage card): one item per window the
 * plan reports (5-hour, weekly, per-model weekly) with its %, a thin meter and the reset time, then the usage credit
 * with its spend instead of the %. The meter's caret marks how much of the window (the credit: the month) is gone;
 * the fill's colour is usage against that pace (lib/usage.ts usageTone: green on track, amber close, red ahead), the
 * hint is the item's tooltip. The server keeps the figures fresh by itself
 * (server/src/usage.ts), so there is no refresh button; a failed fetch shows its error in amber under the meters.
 * Desktop: the head beside the meters (one row for up to two from 1360px); phones: a one-line head over a 2-column
 * grid. Usage only changes the colour — models are never switched (PRODUCT §5).
 * At its plan limit: a red "At its limit · resets 17:00" line over the meters. An extension may show its own card here
 * (the "dashboard.usage" slot), built from PlanHead and PlanMeters.
 */
export function PlanUsage({ usage, now }: { usage: Usage; now: Date }) {
  return (
    <Card
      aria-label="Claude plan usage"
      className="flex flex-col gap-2.5 px-4 py-3 lg:flex-row lg:items-center lg:gap-6 lg:px-4 lg:py-3"
    >
      <PlanHead name="Claude plan" plan={usage.plan} metersAt={usage.metersAt} now={now} />
      <PlanMeters usage={usage} now={now} limit={limitText({ usage }, now)} />
    </Card>
  );
}

/** The card's head: the plan's name, its plan label, "2 tasks" when tasks work on it. */
export function PlanHead({
  name,
  plan,
  tasks = 0,
  metersAt,
  now,
}: {
  name: string;
  plan: string | null;
  tasks?: number;
  metersAt: string | null;
  now: Date;
}) {
  return (
    <div
      className="flex min-w-0 shrink-0 items-center gap-2.5"
      title={metersAt ? `Updated ${ago(metersAt, now)}` : undefined}
    >
      <IconChip icon={Gauge} size="sm" tone="accent" />
      <b className="min-w-0 truncate text-[15px] font-[650]">{name}</b>
      {plan && (
        <span className="inline-flex h-5 min-w-0 items-center truncate rounded-full bg-fill px-2 text-[11px] font-semibold tracking-[0.01em] text-ink-2 capitalize">
          {plan}
        </span>
      )}
      {tasks > 0 && (
        <span className="num shrink-0 text-[13px] whitespace-nowrap text-ink-3">
          {tasks} {tasks === 1 ? "task" : "tasks"}
        </span>
      )}
    </div>
  );
}

/** A neutral tick on the meters of some windows (their UsageRow keys), with the note their tooltip adds. */
export interface MeterTick {
  at: number;
  note: string;
  windows: ReadonlySet<string>;
}

/**
 * inList: a row of a list of plans ("No usage yet" instead of empty meters). trimOnPhone: on phones only the
 * 5-hour and weekly meters, plus any amber or red one. tick: see MeterTick. limit: the "At its limit · resets 17:00"
 * line.
 */
export function PlanMeters({
  usage,
  now,
  inList = false,
  trimOnPhone: trim = false,
  tick = null,
  limit = null,
}: {
  usage: Usage;
  now: Date;
  inList?: boolean;
  trimOnPhone?: boolean;
  tick?: MeterTick | null;
  limit?: string | null;
}) {
  const rows = usageRows(usage, now);
  const noneReported = usage.meters?.length === 0 && !usage.metersError;
  const noUsageYet = inList && rows.length > 0 && rows.every((r) => r.state === "none");
  const trimOnPhone = trim && rows.some((r) => !r.compact);
  return (
    <div className="flex min-w-0 flex-col gap-2.5 lg:flex-1 lg:gap-1.5">
      {limit && (
        <p
          data-tone="red"
          className="flex min-w-0 items-center gap-1.5 text-[13px] font-[550] text-tone-ink [--icon:14px]"
        >
          <TriangleAlert aria-hidden className="shrink-0" />
          <span className="truncate">{limit}</span>
        </p>
      )}
      {noneReported && <p className="text-sm text-ink-3">No plan limits reported</p>}
      {noUsageYet ? (
        <p className="text-sm text-ink-3">No usage yet</p>
      ) : (
        rows.length > 0 && (
          // Desktop: one grid, four tracks per meter (label, %, meter, reset) so wrapped rows line up; two meters
          // per row from 1360px, where two fit beside the head. px breakpoints for both templates: Tailwind puts
          // min-[1360px] rules before lg (rem) ones, so an lg template would win at every width.
          <ul
            className={cn(
              "grid grid-cols-[repeat(auto-fill,minmax(136px,1fr))] gap-x-4 gap-y-3 min-[1024px]:grid-cols-[repeat(1,max-content_max-content_5rem_max-content)] lg:items-center lg:gap-x-2 lg:gap-y-1.5",
              rows.length > 1 &&
                "min-[1360px]:grid-cols-[repeat(2,max-content_max-content_5rem_max-content)]",
            )}
          >
            {rows.map((r) => (
              <MeterItem
                key={r.key}
                row={r}
                now={now}
                hideOnPhone={trimOnPhone && r.compact && r.tone !== "amber" && r.tone !== "red"}
                tick={tick?.windows.has(r.key) ? tick : null}
              />
            ))}
          </ul>
        )
      )}
      {usage.metersError && (
        <p
          data-tone="amber"
          title={usage.metersError}
          className="flex min-w-0 items-center gap-1.5 text-xs text-tone-ink [--icon:14px]"
        >
          <TriangleAlert aria-hidden className="shrink-0" />
          <span className="truncate">{usage.metersError}</span>
        </p>
      )}
    </div>
  );
}

/**
 * Label and % (the credit: "€44.38 / €100.00", spanning the phone grid's row), a thin meter with the pace caret, then
 * "resets Fri 20:00": stacked in a grid cell on phones; on desktop its four parts are cells of the list's grid (every
 * part always renders, so the tracks never shift).
 */
function MeterItem({
  row,
  now,
  hideOnPhone,
  tick,
}: {
  row: UsageRow;
  now: Date;
  hideOnPhone: boolean;
  tick: MeterTick | null;
}) {
  // the bar takes every tone; the text only the warning ones (green stays ink)
  const warn = row.tone === "amber" || row.tone === "red";
  const hint = paceHint(row);
  const credits = row.credits && {
    used: money(row.credits.used, row.credits.currency),
    limit: money(row.credits.limit, row.credits.currency),
  };
  const used = `${percent(row.fraction)} used`;
  const tip = credits && hint ? `${used} · ${hint}` : hint;
  const readout =
    hint && (credits ? `${credits.used} of ${credits.limit} used · ${hint}` : `${used} · ${hint}`);
  const tickNote = tick?.note ?? null;
  return (
    // the hint is the whole item's tooltip (a title on a display: contents element still applies to its children)
    <li
      className={cn(
        "flex min-w-0 flex-col gap-1 lg:contents",
        credits && "col-span-full",
        hideOnPhone && "max-sm:hidden",
      )}
      data-tone={warn ? row.tone : undefined}
      title={tickNote ? [tip, tickNote].filter(Boolean).join("\n") : tip}
    >
      <span className="flex min-w-0 items-baseline gap-2 text-[13px] font-[550] lg:contents">
        <span className="min-w-0 truncate lg:whitespace-nowrap">{row.label}</span>
        <span
          className={cn("num ml-auto shrink-0 font-[650] lg:ml-0 lg:text-right", warn && "text-tone-ink")}
        >
          {row.state === "none" ? "" : credits ? `${credits.used} / ${credits.limit}` : percent(row.fraction)}
        </span>
      </span>
      <Meter
        value={row.fraction}
        tone={row.tone === "neutral" ? undefined : row.tone}
        label={row.label}
        marker={row.pace?.elapsed}
        tickAt={tick?.at}
        valueText={tickNote ? `${readout || used} · ${tickNote}` : readout}
      />
      <ResetText row={row} now={now} high={warn} />
    </li>
  );
}

function ResetText({ row, now, high }: { row: UsageRow; now: Date; high: boolean }) {
  const cls = cn("truncate text-xs lg:pr-4", high ? "text-tone-ink" : "text-ink-3");
  if (row.state === "none") return <span className={cls}>No data yet</span>;
  if (!row.resetsAt) return <span className={cls} />;
  const live = row.state === "live";
  return (
    <span className={cls} title={live ? `Resets ${until(row.resetsAt, now)}` : "No data since"}>
      {live ? "resets" : "reset"} <span className="num">{dayClock(row.resetsAt, now)}</span>
    </span>
  );
}
