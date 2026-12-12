// Time, ETA, size and money formatting (DESIGN §4 rule 5: an ETA reads "Done: 14:40" + "in 18m";
// finished "Finished: 14:04"; failed "Failed: Mon 16:20"; never a timer icon). Local time, 24h clock.
// Every function that depends on "now" takes it as a parameter (tests, and one clock per render).

type When = string | number | Date;

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

const toDate = (when: When) => (when instanceof Date ? when : new Date(when));
const pad = (n: number) => String(n).padStart(2, "0");

/** Local midnight of `d` (ms). Also a memo key: "Today" / "Yesterday" labels change only when it does. */
export const dayStart = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

/** Whole calendar days from `a` to `b` (local time). */
function dayDiff(a: Date, b: Date) {
  return Math.round((dayStart(b) - dayStart(a)) / DAY);
}

function monthDay(d: Date, now: Date) {
  const md = `${MONTHS[d.getMonth()]} ${d.getDate()}`;
  return d.getFullYear() === now.getFullYear() ? md : `${md} ${d.getFullYear()}`;
}

/** "tonight 22:00" → "Tonight 22:00". */
export const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** "14:40" */
export function clock(when: When): string {
  const d = toDate(when);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** A moment with its day when it isn't today: "16:20", "Mon 16:20" (within 6 days either way), "Oct 30 16:20". */
export function dayClock(when: When, now: Date): string {
  const d = toDate(when);
  const days = Math.abs(dayDiff(d, now));
  if (days === 0) return clock(d);
  if (days < 7) return `${WEEKDAYS[d.getDay()]} ${clock(d)}`;
  return `${monthDay(d, now)} ${clock(d)}`;
}

/** List stamps (conversations, versions): today "14:21", this week "Wed", older "Oct 30". */
export function stamp(when: When, now: Date): string {
  const d = toDate(when);
  const days = dayDiff(d, now);
  if (days === 0) return clock(d);
  if (days > 0 && days < 7) return WEEKDAYS[d.getDay()]!;
  return monthDay(d, now);
}

/** Elapsed time: "42s", "4m 10s" (under 10 min), "13m", "1h 5m", "2d 4h". */
export function duration(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 10) return s % 60 ? `${m}m ${s % 60}s` : `${m}m`;
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return m % 60 ? `${h}h ${m % 60}m` : `${h}h`;
  const d = Math.floor(h / 24);
  return h % 24 ? `${d}d ${h % 24}h` : `${d}d`;
}

/** Time between two ISO stamps (end defaults to now), e.g. a step's "4m 10s". */
export const durationBetween = (from: When, to: When) =>
  duration(toDate(to).getTime() - toDate(from).getTime());

/** Minutes-granular span for countdowns: "18m", "1h 5m", "2d 4h". */
function span(ms: number) {
  const m = Math.ceil(ms / MIN);
  if (m < 60) return `${m}m`;
  return duration(m * MIN);
}

/** Countdown to an ETA: "in 18m", "in <1m", "now", "12m late". */
export function until(etaAt: When, now: Date): string {
  const ms = toDate(etaAt).getTime() - now.getTime();
  if (ms >= MIN) return `in ${span(ms)}`;
  if (ms > 0) return "in <1m";
  if (ms > -MIN) return "now";
  return `${span(-ms)} late`;
}

/** The ETA chip: "Done:" + time (with its day when not today) + countdown. Render as Done: <b>{time}</b> · {until}. */
export function eta(etaAt: When, now: Date): { time: string; until: string } {
  return { time: dayClock(etaAt, now), until: until(etaAt, now) };
}

/** A finished (or paused) task's line: "Finished: 14:04", "Failed: Mon 16:20", "Stopped: 13:10", "Paused: 13:58". */
export function endedLine(
  status: "done" | "review" | "failed" | "stopped" | "paused",
  endedAt: When,
  now: Date,
): string {
  const word = {
    failed: "Failed",
    stopped: "Stopped",
    paused: "Paused",
    done: "Finished",
    review: "Finished",
  }[status];
  return `${word}: ${dayClock(endedAt, now)}`;
}

/** Relative age: "just now", "4m ago", "3h ago", "yesterday", "3d ago", then "Oct 30". */
export function ago(when: When, now: Date): string {
  const d = toDate(when);
  const ms = now.getTime() - d.getTime();
  if (ms < 45_000) return "just now";
  if (ms < HOUR) return `${Math.max(1, Math.round(ms / MIN))}m ago`;
  if (ms < DAY) return `${Math.floor(ms / HOUR)}h ago`;
  const days = dayDiff(d, now);
  if (days <= 1) return "yesterday";
  if (days < 7) return `${days}d ago`;
  return monthDay(d, now);
}

/** Sizes (binary): "512 B", "1.5 KB", "12 MB", "3.4 GB". */
export function bytes(n: number): string {
  let v = Math.max(0, n);
  let i = 0;
  while (v >= 1024 && i < UNITS.length - 1) {
    v /= 1024;
    i++;
  }
  const digits = i === 0 || v >= 10 ? 0 : 1;
  return `${v.toFixed(digits)} ${UNITS[i]}`;
}

const UNITS = ["B", "KB", "MB", "GB", "TB"] as const;

/** Used of total in the total's unit, short for small cells: "9.5 of 32 GB", "0.4 of 8 GB" (no trailing ".0"). */
export function bytesOf(used: number, total: number): string {
  const [t = "0", unit = "B"] = bytes(total).split(" ");
  const v = Math.max(0, used) / 1024 ** Math.max(0, UNITS.indexOf(unit as (typeof UNITS)[number]));
  const short = (n: string) => n.replace(/\.0$/, "");
  return `${short(v.toFixed(unit === "B" || v >= 10 ? 0 : 1))} of ${short(t)} ${unit}`;
}

/** Throughput: "3.4 MB/s". */
export const rate = (bytesPerSecond: number) => `${bytes(bytesPerSecond)}/s`;

/** 0..1 → "88%"; null → "–". */
export const percent = (fraction: number | null) =>
  fraction === null ? "–" : `${Math.round(fraction * 100)}%`;

/** Cost: "$0.42", "<$0.01", "$0". */
export function usd(amount: number): string {
  if (amount <= 0) return "$0";
  if (amount < 0.01) return "<$0.01";
  return `$${amount.toFixed(2)}`;
}

/** An amount in an ISO currency: "€44.38"; no or an invalid currency code → "44.38". */
export function money(amount: number, currency: string | null): string {
  if (currency) {
    try {
      return new Intl.NumberFormat("en", {
        style: "currency",
        currency,
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      }).format(amount);
    } catch {
      // an invalid currency code throws a RangeError
    }
  }
  return amount.toFixed(2);
}
