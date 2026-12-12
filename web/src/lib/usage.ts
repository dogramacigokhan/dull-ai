// The Claude plan usage card's rows: one per plan meter (the server's usage call: windows, per-model weekly, extra usage
// credit), or before the first fetch one per rate-limit window from the latest event of its type (S5), each with its
// pace (how much of the window or month is gone) and a tone from usage against that pace. Pure; unit-tested in
// usage.test.ts.
import type { RateLimitWindow, Usage, UsageMeter, UsageWindow } from "@shared/types";
import type { Tone } from "@/components/status";
import { percent } from "./format";

/** Display order. Main rows always show ("No data yet" when absent); compact ones only once reported. */
const WINDOWS = [
  { key: "five_hour", label: "5-hour window", compact: false },
  { key: "seven_day", label: "Weekly", compact: false },
  { key: "seven_day_opus", label: "Weekly · Opus", compact: true },
  { key: "seven_day_sonnet", label: "Weekly · Sonnet", compact: true },
  { key: "seven_day_overage_included", label: "Weekly · with extra usage", compact: true },
  { key: "overage", label: "Extra usage", compact: true },
] as const satisfies readonly { key: RateLimitWindow; label: string; compact: boolean }[];

/** Meter labels; per-model meters read "Weekly · <model>". 5-hour and weekly are the main rows. */
const METER_LABELS = {
  five_hour: "5-hour window",
  seven_day: "Weekly",
  seven_day_opus: "Weekly · Opus",
  seven_day_sonnet: "Weekly · Sonnet",
  extra_usage: "Usage credit",
} as const satisfies Record<Exclude<UsageMeter["window"], "model">, string>;

const HOUR_MS = 3_600_000;
type Period = { ms: number; of: string };
const FIVE_HOURS: Period = { ms: 5 * HOUR_MS, of: "the 5 hours" };
const WEEK: Period = { ms: 7 * 24 * HOUR_MS, of: "the week" };
/** Window lengths for the pace caret; overage has no fixed window, so no pace; extra usage paces by the month. */
const PERIODS: Partial<Record<RateLimitWindow | UsageMeter["window"], Period>> = {
  five_hour: FIVE_HOURS,
  seven_day: WEEK,
  seven_day_opus: WEEK,
  seven_day_sonnet: WEEK,
  seven_day_overage_included: WEEK,
  model: WEEK,
};

/** Pace tones: amber when usage is this close under the share of the window gone (0.1 = 10 points). */
export const PACE_CLOSE = 0.1;
/** Without a pace (no reset time, overage): amber from this much usage. */
export const HIGH_USAGE = 0.8;

export type Pace = {
  /** The share of the window gone, 0..1: where the caret sits on the meter. */
  elapsed: number;
  /** "the week", "the 5 hours": what `elapsed` is a share of. */
  of: string;
};

export type UsageRow = {
  /** The window ("five_hour", "seven_day" …) or "model:<name>" for a per-model meter. */
  key: string;
  label: string;
  compact: boolean;
  /**
   * none = no event for this window yet; reset = its reset time has passed since the last event (the
   * window started over, so the old figure no longer applies); live = the latest figure.
   */
  state: "none" | "reset" | "live";
  /** 0..1; null when unknown. */
  fraction: number | null;
  resetsAt: Date | null;
  /** null when unknown: no reset time, the window reset, or overage (no fixed window). */
  pace: Pace | null;
  /** usageTone (red when rejected): a colour only, models are never switched. */
  tone: Tone;
  /** The usage credit's spend and limit (extra_usage meter only; dropped once it reset, like `fraction`). */
  credits?: UsageMeter["credits"];
};

/** The SDK's resetsAt (Unix seconds; milliseconds tolerated) as a Date. */
export const resetDate = (resetsAt: number | null): Date | null =>
  resetsAt === null ? null : new Date(resetsAt < 1e12 ? resetsAt * 1000 : resetsAt);

/** The share of a window gone, 1 − time left / window length, clamped 0..1. */
export const windowElapsed = (windowMs: number, resetsAt: Date, now: Date): number =>
  Math.min(1, Math.max(0, 1 - (resetsAt.getTime() - now.getTime()) / windowMs));

/** The share of the calendar month gone, the month ending at `resetsAt` (the 1st, UTC). */
function monthElapsed(resetsAt: Date, now: Date): number {
  const start = new Date(resetsAt);
  start.setUTCMonth(start.getUTCMonth() - 1);
  const length = resetsAt.getTime() - start.getTime();
  return Math.min(1, Math.max(0, (now.getTime() - start.getTime()) / length));
}

function paceOf(
  window: RateLimitWindow | UsageMeter["window"],
  resetsAt: Date | null,
  now: Date,
): Pace | null {
  if (window === "extra_usage")
    return resetsAt ? { elapsed: monthElapsed(resetsAt, now), of: "the month" } : null;
  const period = PERIODS[window];
  return period && resetsAt ? { elapsed: windowElapsed(period.ms, resetsAt, now), of: period.of } : null;
}

/**
 * With a pace: red when usage is ahead of it (more used than the share of the window gone) or at 100%, amber within
 * PACE_CLOSE under it, green otherwise (nothing used yet is always green). Without one: red at 100%, amber from
 * HIGH_USAGE. Unknown usage: neutral.
 */
export function usageTone(fraction: number | null, elapsed: number | null): Tone {
  if (fraction === null) return "neutral";
  if (fraction >= 1) return "red";
  if (elapsed === null) return fraction >= HIGH_USAGE ? "amber" : "neutral";
  if (fraction > elapsed) return "red";
  if (fraction > 0 && fraction >= elapsed - PACE_CLOSE) return "amber";
  return "green";
}

/** A rate-limit window: red when it rejected a request, at least amber when the server warns, else usageTone. */
export function windowTone(w: UsageWindow, elapsed: number | null): Tone {
  if (w.status === "rejected") return "red";
  const tone = usageTone(w.utilization, elapsed);
  return w.status === "allowed_warning" && tone !== "red" ? "amber" : tone;
}

const VERDICT: Partial<Record<Tone, string>> = {
  green: "On track",
  amber: "Close to pace",
  red: "Ahead of pace",
};

/** The meter's hint, e.g. "On track · 4% of the week gone"; undefined without a pace. */
export function paceHint(row: UsageRow): string | undefined {
  if (!row.pace) return undefined;
  const gone = `${percent(row.pace.elapsed)} of ${row.pace.of} gone`;
  const verdict = row.fraction !== null && row.fraction >= 1 ? "Limit reached" : VERDICT[row.tone];
  return verdict ? `${verdict} · ${gone}` : gone;
}

const MINUTE_MS = 60_000;

function meterRow(m: UsageMeter, now: Date): UsageRow {
  // to the nearest minute: the usage call says 17:59:59.550 for an 18:00 reset (it read "19:59" next to "20:00")
  const resetsAt = m.resetsAt ? new Date(Math.round(Date.parse(m.resetsAt) / MINUTE_MS) * MINUTE_MS) : null;
  const reset = resetsAt !== null && resetsAt.getTime() <= now.getTime();
  const pace = reset ? null : paceOf(m.window, resetsAt, now);
  return {
    key: m.window === "model" ? `model:${m.model ?? ""}` : m.window,
    label: m.window === "model" ? `Weekly · ${m.model ?? "model"}` : METER_LABELS[m.window],
    compact: m.window !== "five_hour" && m.window !== "seven_day",
    state: reset ? "reset" : "live",
    fraction: reset ? null : m.utilization,
    resetsAt,
    pace,
    tone: reset ? "neutral" : usageTone(m.utilization, pace?.elapsed ?? null),
    ...(m.credits && !reset ? { credits: m.credits } : {}),
  };
}

export function usageRows(usage: Usage, now: Date): UsageRow[] {
  // `?? null`: an older server process sends Usage without meters. No meters yet and the usage call failing (claude.ai
  // limits how often it's asked): the windows from Dull's own requests stand in.
  const meters = usage.meters ?? null;
  if (meters && (meters.length > 0 || !usage.metersError)) return meters.map((m) => meterRow(m, now));
  // `?? {}`: an older server process (pre-S5) sends Usage without windows
  const windows: Usage["windows"] = usage.windows ?? {};
  const rows: UsageRow[] = [];
  for (const { key, label, compact } of WINDOWS) {
    const w = windows[key];
    if (!w) {
      if (!compact)
        rows.push({
          key,
          label,
          compact,
          state: "none",
          fraction: null,
          resetsAt: null,
          pace: null,
          tone: "neutral",
        });
      continue;
    }
    const resetsAt = resetDate(w.resetsAt);
    const reset = resetsAt !== null && resetsAt.getTime() <= now.getTime();
    const pace = reset ? null : paceOf(key, resetsAt, now);
    rows.push({
      key,
      label,
      compact,
      state: reset ? "reset" : "live",
      fraction: reset ? null : w.utilization,
      resetsAt,
      pace,
      tone: reset ? "neutral" : windowTone(w, pace?.elapsed ?? null),
    });
  }
  return rows;
}
