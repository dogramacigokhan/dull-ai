// Pure System-page logic: samples → chart points, rate units, averages. Unit-tested in model.test.ts.
import type { SystemSample } from "@shared/types";
import type { ChartPoint } from "@/components/charts/AreaChartCard";

const GB = 1024 ** 3;

/** A rate axis unit chosen from the window's peak, so axis labels stay short ("12", not "12582912"). */
export interface RateUnit {
  label: "B/s" | "KB/s" | "MB/s" | "GB/s";
  div: number;
}

export function rateUnit(peakBps: number): RateUnit {
  if (peakBps >= GB) return { label: "GB/s", div: GB };
  if (peakBps >= 1024 ** 2) return { label: "MB/s", div: 1024 ** 2 };
  if (peakBps >= 1024) return { label: "KB/s", div: 1024 };
  return { label: "B/s", div: 1 };
}

/** One decimal under 10, whole numbers above ("4.2", "38"). */
export const short = (v: number) =>
  Math.abs(v) < 10 ? v.toFixed(1).replace(/\.0$/, "") : Math.round(v).toString();

export interface SystemCharts {
  cpu: ChartPoint[];
  /** used GB */
  mem: ChartPoint[];
  /** util % and VRAM % */
  gpu: ChartPoint[];
  /** read / write in diskUnit */
  disk: ChartPoint[];
  /** down / up in netUnit */
  net: ChartPoint[];
  diskUnit: RateUnit;
  netUnit: RateUnit;
  /** Some sample had a readable GPU. */
  hasGpu: boolean;
  memTotalGb: number;
  cpuAvg: number | null;
  cpuPeak: number | null;
}

/** Every chart's points from one history (oldest first). */
export function systemCharts(samples: SystemSample[]): SystemCharts {
  const diskUnit = rateUnit(Math.max(0, ...samples.map((s) => Math.max(s.diskRead, s.diskWrite))));
  const netUnit = rateUnit(Math.max(0, ...samples.map((s) => Math.max(s.netDown, s.netUp))));
  const t = (s: SystemSample) => Date.parse(s.at);
  const cpus = samples.map((s) => s.cpu);
  return {
    cpu: samples.map((s) => ({ t: t(s), cpu: s.cpu })),
    mem: samples.map((s) => ({ t: t(s), used: s.memUsed / GB })),
    gpu: samples
      .filter((s) => s.gpu !== undefined)
      .map((s) => ({
        t: t(s),
        util: s.gpu ?? 0,
        vram: s.vramUsed !== undefined && s.vramTotal ? (s.vramUsed / s.vramTotal) * 100 : 0,
      })),
    disk: samples.map((s) => ({
      t: t(s),
      read: s.diskRead / diskUnit.div,
      write: s.diskWrite / diskUnit.div,
    })),
    net: samples.map((s) => ({ t: t(s), down: s.netDown / netUnit.div, up: s.netUp / netUnit.div })),
    diskUnit,
    netUnit,
    hasGpu: samples.some((s) => s.gpu !== undefined),
    memTotalGb: (samples.at(-1)?.memTotal ?? 0) / GB,
    cpuAvg: cpus.length ? cpus.reduce((a, b) => a + b, 0) / cpus.length : null,
    cpuPeak: cpus.length ? Math.max(...cpus) : null,
  };
}
