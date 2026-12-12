import type { SystemSample } from "@shared/types";
import { describe, expect, it } from "vitest";
import { rateUnit, short, systemCharts } from "./model";

const MB = 1024 ** 2;
const GB = 1024 ** 3;

const sample = (at: string, over: Partial<SystemSample> = {}): SystemSample => ({
  at,
  cpu: 40,
  cores: [40, 40],
  memUsed: 32 * GB,
  memTotal: 64 * GB,
  diskRead: 0,
  diskWrite: 0,
  netDown: 0,
  netUp: 0,
  ...over,
});

describe("rateUnit", () => {
  it("picks the unit from the peak", () => {
    expect(rateUnit(0).label).toBe("B/s");
    expect(rateUnit(500 * 1024).label).toBe("KB/s");
    expect(rateUnit(12 * MB).label).toBe("MB/s");
    expect(rateUnit(2 * GB).label).toBe("GB/s");
  });
  it("formats short numbers", () => {
    expect(short(4.24)).toBe("4.2");
    expect(short(4)).toBe("4");
    expect(short(38.4)).toBe("38");
  });
});

describe("systemCharts", () => {
  it("maps samples to chart points in the chosen units", () => {
    const charts = systemCharts([
      sample("2026-11-13T14:00:00Z", { cpu: 20, diskRead: 12 * MB, netDown: 300 * 1024 }),
      sample("2026-11-13T14:00:02Z", { cpu: 60, gpu: 22, vramUsed: 4 * GB, vramTotal: 16 * GB }),
    ]);
    expect(charts.cpu.map((p) => p.cpu)).toEqual([20, 60]);
    expect(charts.cpuAvg).toBe(40);
    expect(charts.cpuPeak).toBe(60);
    expect(charts.mem[0]!.used).toBe(32);
    expect(charts.memTotalGb).toBe(64);
    expect(charts.diskUnit.label).toBe("MB/s");
    expect(charts.disk[0]!.read).toBe(12);
    expect(charts.netUnit.label).toBe("KB/s");
    expect(charts.net[0]!.down).toBe(300);
    expect(charts.hasGpu).toBe(true);
    expect(charts.gpu).toEqual([{ t: Date.parse("2026-11-13T14:00:02Z"), util: 22, vram: 25 }]);
  });

  it("is empty and GPU-less without samples", () => {
    const charts = systemCharts([]);
    expect(charts.hasGpu).toBe(false);
    expect(charts.cpuAvg).toBeNull();
    expect(charts.cpu).toEqual([]);
  });
});
