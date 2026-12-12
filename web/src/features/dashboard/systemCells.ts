// The dashboard's System rows (pure): a computer's samples of the last 10 minutes → its metric cells (label, value,
// one sub-line, a sparkline of the last 3 minutes). This PC: CPU, memory, disk, network, then GPU when one is readable;
// a paired machine (MachineSample, runner 0.3.0+): CPU, memory, disk (read + write together), network.
import type { MachineSample, SystemSample } from "@shared/types";
import { bytesOf, rate } from "@/lib/format";

/** The sparklines' window. */
export const SPARK_MS = 3 * 60_000;

export interface MetricCell {
  key: "cpu" | "mem" | "disk" | "net" | "gpu";
  label: string;
  /** "–" before the first sample (or when the machine can't read it). */
  value: string;
  /** Shown small after the value (not after "–"): "%", "MB/s", "MB/s ↓". */
  unit: string;
  sub: string;
  values: number[];
  /** Rates scale to the window's peak; percentages to 0–100. */
  rate: boolean;
}

/** Both kinds of sample in one shape; absent = not readable there. */
interface Point {
  at: string;
  cpu: number;
  threads: number;
  memUsed: number;
  memTotal: number;
  /** Read + write, bytes/s. */
  disk?: number;
  /** This PC only: the read part. */
  diskRead?: number;
  down?: number;
  up?: number;
}

const fromPc = (s: SystemSample): Point => ({
  at: s.at,
  cpu: s.cpu,
  threads: s.cores.length,
  memUsed: s.memUsed,
  memTotal: s.memTotal,
  disk: s.diskRead + s.diskWrite,
  diskRead: s.diskRead,
  down: s.netDown,
  up: s.netUp,
});

const fromMachine = (s: MachineSample): Point => ({
  at: s.at,
  cpu: s.cpu,
  threads: s.threads,
  memUsed: s.memUsed,
  memTotal: s.memTotal,
  disk: s.disk,
  down: s.netDown,
  up: s.netUp,
});

/** The samples of the last SPARK_MS, counted back from the newest. */
function recent<T extends { at: string }>(samples: readonly T[]): T[] {
  const last = samples.at(-1);
  if (!last) return [];
  const from = Date.parse(last.at) - SPARK_MS;
  return samples.filter((s) => Date.parse(s.at) > from);
}

/** "12 MB/s" → ["12", "MB/s"]; undefined → ["–", ""]. */
function splitRate(bytesPerSecond: number | undefined): [string, string] {
  if (bytesPerSecond === undefined) return ["–", ""];
  const [value = "0", unit = ""] = rate(bytesPerSecond).split(" ");
  return [value, unit];
}

const memPct = (p: Point) => (p.memTotal ? (p.memUsed / p.memTotal) * 100 : 0);
const pct = (v: number | undefined) => (v === undefined ? "–" : String(Math.round(v)));

function cells(win: readonly Point[]): MetricCell[] {
  const last = win.at(-1);
  const [diskValue, diskUnit] = splitRate(last?.disk);
  const [netValue, netUnit] = splitRate(last?.down);
  const diskSub = !last ? "" : last.diskRead === undefined ? "read + write" : `read ${rate(last.diskRead)}`;
  return [
    {
      key: "cpu",
      label: "CPU",
      value: pct(last?.cpu),
      unit: "%",
      sub: last ? `${last.threads} threads` : "Waiting for data",
      values: win.map((p) => p.cpu),
      rate: false,
    },
    {
      key: "mem",
      label: "Memory",
      value: last ? pct(memPct(last)) : "–",
      unit: "%",
      sub: last ? bytesOf(last.memUsed, last.memTotal) : "",
      values: win.map(memPct),
      rate: false,
    },
    {
      key: "disk",
      label: "Disk",
      value: diskValue,
      unit: diskUnit,
      sub: diskSub,
      values: win.map((p) => p.disk ?? 0),
      rate: true,
    },
    {
      key: "net",
      label: "Network",
      value: netValue,
      unit: netUnit && `${netUnit} ↓`,
      sub: last?.up === undefined ? "" : `↑ ${rate(last.up)}`,
      values: win.map((p) => p.down ?? 0),
      rate: true,
    },
  ];
}

/** This PC's cells (SSE "system" every 2 s); GPU last and only when one is readable. */
export function pcCells(samples: readonly SystemSample[]): MetricCell[] {
  const win = recent(samples);
  const list = cells(win.map(fromPc));
  const last = win.at(-1);
  if (last?.gpu !== undefined) {
    list.push({
      key: "gpu",
      label: "GPU",
      value: pct(last.gpu),
      unit: "%",
      sub:
        last.vramUsed !== undefined && last.vramTotal ? `VRAM ${bytesOf(last.vramUsed, last.vramTotal)}` : "",
      values: win.map((s) => s.gpu ?? 0),
      rate: false,
    });
  }
  return list;
}

/** A paired machine's cells (SSE "machine_system" every 5 s while it works). */
export const machineCells = (samples: readonly MachineSample[]): MetricCell[] =>
  cells(recent(samples).map(fromMachine));
