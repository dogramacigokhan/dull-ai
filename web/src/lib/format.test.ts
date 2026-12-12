import { describe, expect, it } from "vitest";
import {
  ago,
  bytes,
  bytesOf,
  clock,
  dayClock,
  duration,
  endedLine,
  eta,
  money,
  percent,
  stamp,
  until,
  usd,
} from "./format";

// Local-time dates, so the tests hold in any timezone. 2026-11-13 is a Friday.
const at = (day: number, h: number, m = 0, s = 0, month = 10, year = 2026) =>
  new Date(year, month, day, h, m, s);
const NOW = at(13, 14, 22);

describe("clock + day", () => {
  it("uses a 24h clock", () => {
    expect(clock(at(13, 9, 5))).toBe("09:05");
    expect(clock(at(13, 16, 20).toISOString())).toBe("16:20");
  });

  it("adds the day when it isn't today", () => {
    expect(dayClock(at(13, 16, 20), NOW)).toBe("16:20");
    expect(dayClock(at(9, 16, 20), NOW)).toBe("Mon 16:20");
    expect(dayClock(at(14, 9, 10), NOW)).toBe("Sat 09:10");
    expect(dayClock(at(30, 8, 0, 0, 9), NOW)).toBe("Oct 30 08:00");
  });

  it("stamps list rows: time today, weekday this week, date before", () => {
    expect(stamp(at(13, 14, 21), NOW)).toBe("14:21");
    expect(stamp(at(11, 10, 0), NOW)).toBe("Wed");
    expect(stamp(at(30, 10, 0, 0, 9), NOW)).toBe("Oct 30");
    expect(stamp(at(30, 10, 0, 0, 9, 2025), NOW)).toBe("Oct 30 2025");
  });
});

describe("duration", () => {
  it("is precise when short and coarse when long", () => {
    expect(duration(42_000)).toBe("42s");
    expect(duration(250_000)).toBe("4m 10s");
    expect(duration(240_000)).toBe("4m");
    expect(duration(13 * 60_000 + 5_000)).toBe("13m");
    expect(duration(65 * 60_000)).toBe("1h 5m");
    expect(duration(2 * 86_400_000 + 4 * 3_600_000)).toBe("2d 4h");
    expect(duration(-5)).toBe("0s");
  });
});

describe("ETA", () => {
  it('reads "Done: 14:40" with a countdown', () => {
    expect(eta(at(13, 14, 40), NOW)).toEqual({ time: "14:40", until: "in 18m" });
    expect(eta(at(13, 15, 27), NOW)).toEqual({ time: "15:27", until: "in 1h 5m" });
  });

  it("handles the last minute and overruns", () => {
    expect(until(at(13, 14, 22, 30), NOW)).toBe("in <1m");
    expect(until(at(13, 14, 21, 50), NOW)).toBe("now");
    expect(until(at(13, 14, 10), NOW)).toBe("12m late");
  });

  it("words finished, failed, stopped and paused tasks", () => {
    expect(endedLine("done", at(13, 14, 4), NOW)).toBe("Finished: 14:04");
    expect(endedLine("review", at(13, 14, 4), NOW)).toBe("Finished: 14:04");
    expect(endedLine("failed", at(9, 16, 20), NOW)).toBe("Failed: Mon 16:20");
    expect(endedLine("stopped", at(13, 13, 10), NOW)).toBe("Stopped: 13:10");
    expect(endedLine("paused", at(13, 13, 58), NOW)).toBe("Paused: 13:58");
  });
});

describe("ago", () => {
  it("counts up in minutes, hours, then days", () => {
    expect(ago(at(13, 14, 21, 40), NOW)).toBe("just now");
    expect(ago(at(13, 14, 18), NOW)).toBe("4m ago");
    expect(ago(at(13, 11, 0), NOW)).toBe("3h ago");
    expect(ago(at(12, 9, 0), NOW)).toBe("yesterday");
    expect(ago(at(10, 9, 0), NOW)).toBe("3d ago");
    expect(ago(at(30, 9, 0, 0, 9), NOW)).toBe("Oct 30");
  });
});

describe("numbers", () => {
  it("formats sizes, percentages and cost", () => {
    expect(bytes(512)).toBe("512 B");
    expect(bytes(1536)).toBe("1.5 KB");
    expect(bytes(12 * 1024 * 1024)).toBe("12 MB");
    expect(bytes(3.4 * 1024 ** 3)).toBe("3.4 GB");
    expect(bytesOf(9.5 * 1024 ** 3, 32 * 1024 ** 3)).toBe("9.5 of 32 GB");
    expect(bytesOf(2 * 1024 ** 3, 4 * 1024 ** 3)).toBe("2 of 4 GB");
    expect(bytesOf(370 * 1024 ** 2, 8 * 1024 ** 3)).toBe("0.4 of 8 GB");
    expect(percent(0.876)).toBe("88%");
    expect(percent(null)).toBe("–");
    expect(usd(0.4237)).toBe("$0.42");
    expect(usd(0.004)).toBe("<$0.01");
    expect(usd(0)).toBe("$0");
    expect(money(44.38, "EUR")).toBe("€44.38");
    expect(money(100, "EUR")).toBe("€100.00");
    expect(money(44.38, null)).toBe("44.38");
    expect(money(44.38, "not a code")).toBe("44.38");
  });
});
