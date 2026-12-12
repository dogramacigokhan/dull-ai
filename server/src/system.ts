// PC stats for the Dashboard tiles and the System page: one sample every 2s (CPU, memory, GPU, disk, network) into
// ring buffers (10m@2s, 1h@10s, 24h@2min). Cheap sources only (the PC runs Unity): CPU from systeminformation
// (os.cpus deltas), memory from os, GPU from one nvidia-smi call per sample, disk + network from one long-lived
// typeperf stream (systeminformation's fsStats/disksIO are null on Windows and its networkStats spawns PowerShell).
// On macOS, memory, disk and network come from vm_stat, ioreg and netstat (one short call each per sample; the vm_stat
// and netstat parsers are the runner's, runner/src/pure.ts); no GPU there.
// Paired machines (runner 0.3.0+, docs/MACHINES.md §10): their `stats` frames (every 5 s, only while one works and an app
// is open) into a 10-minute ring per machine, `machine_system` SSE while someone watches.
import os from "node:os";
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { Router } from "express";
import si from "systeminformation";
import type { MachineSample, SystemHistory, SystemRange, SystemSample, SystemSnapshot } from "../../shared/types.ts";
import { taskFolder, taskMachine } from "../../shared/folders.ts";
import { LOCAL_MACHINE } from "../../shared/runner.ts";
import { db } from "./store.ts";
import { broadcast, clientCount } from "./bus.ts";
import { badRequest } from "./util.ts";
import { parseNetstatIb, parseVmStat, perSecond } from "../../runner/src/pure.ts";

export const SAMPLE_MS = 2000;

// ---------- ring buffers + downsampling (pure) ----------
/** Samples per point and points kept per range: 10m = 300 × 2s, 1h = 360 × 10s, 24h = 720 × 2min. */
export const RANGES: Record<SystemRange, { every: number; keep: number }> = {
  "10m": { every: 1, keep: 300 },
  "1h": { every: 5, keep: 360 },
  "24h": { every: 60, keep: 720 },
};

const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
const round = (n: number, digits = 0) => { const f = 10 ** digits; return Math.round(n * f) / f; };

/** One point from several samples: numbers averaged (cores per index), GPU fields over the samples that have them; at = the last one's. */
export function averageSamples(xs: SystemSample[]): SystemSample {
  if (xs.length === 1) return xs[0];
  const avg = (k: "cpu" | "memUsed" | "memTotal" | "diskRead" | "diskWrite" | "netDown" | "netUp", digits = 0) => round(mean(xs.map((x) => x[k])), digits);
  const cores = Array.from({ length: Math.max(...xs.map((x) => x.cores.length)) }, (_, i) =>
    round(mean(xs.filter((x) => i < x.cores.length).map((x) => x.cores[i])), 1));
  const opt = (k: "gpu" | "vramUsed" | "vramTotal", digits = 0) => {
    const vs = xs.map((x) => x[k]).filter((v): v is number => typeof v === "number");
    return vs.length ? { [k]: round(mean(vs), digits) } : {};
  };
  return {
    at: xs[xs.length - 1].at, cpu: avg("cpu", 1), cores, memUsed: avg("memUsed"), memTotal: avg("memTotal"),
    ...opt("gpu", 1), ...opt("vramUsed"), ...opt("vramTotal"),
    diskRead: avg("diskRead"), diskWrite: avg("diskWrite"), netDown: avg("netDown"), netUp: avg("netUp"),
    ...(xs[xs.length - 1].uptimeS !== undefined ? { uptimeS: xs[xs.length - 1].uptimeS } : {}),
  };
}

/** The three ranges fed from one stream of 2s samples; each coarser point is the average of its raw samples. */
export function createHistory(ranges = RANGES) {
  const keys = Object.keys(ranges) as SystemRange[];
  const points = Object.fromEntries(keys.map((k) => [k, [] as SystemSample[]])) as Record<SystemRange, SystemSample[]>;
  const pending = Object.fromEntries(keys.map((k) => [k, [] as SystemSample[]])) as Record<SystemRange, SystemSample[]>;
  return {
    add(s: SystemSample) {
      for (const k of keys) {
        pending[k].push(s);
        if (pending[k].length < ranges[k].every) continue;
        points[k].push(averageSamples(pending[k]));
        pending[k] = [];
        if (points[k].length > ranges[k].keep) points[k].splice(0, points[k].length - ranges[k].keep);
      }
    },
    get: (range: SystemRange): SystemSample[] => points[range].slice(),
  };
}

// ---------- sources ----------
let gpuMissing = false;
/** nvidia-smi once (≈16ms CPU). No NVIDIA GPU / no driver -> {} for good; a slow or failed call -> {} this time. */
function readGpu(): Promise<Pick<SystemSample, "gpu" | "vramUsed" | "vramTotal">> {
  if (gpuMissing) return Promise.resolve({});
  return new Promise((resolve) => {
    execFile("nvidia-smi", ["--query-gpu=utilization.gpu,memory.used,memory.total", "--format=csv,noheader,nounits"],
      { timeout: 1500, windowsHide: true }, (err, out) => {
        if (err) { if ((err as NodeJS.ErrnoException).code === "ENOENT") gpuMissing = true; return resolve({}); }
        const [gpu, used, total] = out.split(/\r?\n/)[0].split(",").map((x) => Number(x.trim())); // first GPU
        if (![gpu, used, total].every(Number.isFinite)) return resolve({});
        resolve({ gpu, vramUsed: used * 1024 * 1024, vramTotal: total * 1024 * 1024 });
      });
  });
}

/** Latest disk + network rates (bytes/s) from typeperf; 0 when typeperf is unavailable. */
const io = { diskRead: 0, diskWrite: 0, netDown: 0, netUp: 0 };
const COUNTERS = [
  "\\PhysicalDisk(_Total)\\Disk Read Bytes/sec", "\\PhysicalDisk(_Total)\\Disk Write Bytes/sec",
  "\\Network Interface(*)\\Bytes Received/sec", "\\Network Interface(*)\\Bytes Sent/sec",
];
const csv = (line: string) => line.trim().replace(/^"|"$/g, "").split('","');

/** typeperf CSV columns -> which io field each one adds to (by counter name; network columns are summed over adapters). */
export function typeperfColumns(header: string): (keyof typeof io | null)[] {
  return csv(header).map((h) =>
    h.endsWith("\\Disk Read Bytes/sec") ? "diskRead" : h.endsWith("\\Disk Write Bytes/sec") ? "diskWrite"
      : h.endsWith("\\Bytes Received/sec") ? "netDown" : h.endsWith("\\Bytes Sent/sec") ? "netUp" : null);
}

let typeperf: ChildProcess | null = null;
let stopped = false;
/** One typeperf process streams a CSV line per 2s (bounded to 1h, then respawned, so an orphan can't live long). */
function startTypeperf() {
  if (stopped || process.platform !== "win32") return;
  const startedAt = Date.now();
  const child = spawn("typeperf", [...COUNTERS, "-si", String(SAMPLE_MS / 1000), "-sc", "1800"], { windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
  typeperf = child;
  let columns: ReturnType<typeof typeperfColumns> | null = null;
  let buf = "";
  child.stdout!.setEncoding("utf8").on("data", (chunk: string) => {
    buf += chunk;
    const lines = buf.split(/\r?\n/);
    buf = lines.pop() ?? "";
    for (const line of lines) {
      if (!line.startsWith('"')) continue;
      if (!columns) { columns = typeperfColumns(line); continue; }
      const next = { diskRead: 0, diskWrite: 0, netDown: 0, netUp: 0 };
      csv(line).forEach((v, i) => { const k = columns![i]; const n = Number(v); if (k && Number.isFinite(n)) next[k] += n; });
      Object.assign(io, next);
    }
  });
  child.on("error", () => { /* not installed: io stays 0 */ });
  child.on("exit", () => {
    if (typeperf === child) typeperf = null;
    // Ran its full hour -> respawn now; died early (bad counters, locale) -> retry in a minute.
    if (!stopped) setTimeout(startTypeperf, Date.now() - startedAt > 60_000 ? 0 : 60_000).unref();
  });
}

// ---------- macOS: vm_stat, ioreg, netstat ----------
const MAC = process.platform === "darwin";
/** A macOS tool's output (absolute path, C locale, 1.5 s), or null when it failed. */
const macOutput = (file: string, args: string[]) => new Promise<string | null>((resolve) => {
  execFile(file, args, { timeout: 1500, encoding: "utf8", env: { LC_ALL: "C" }, maxBuffer: 1 << 20 }, (err, out) => resolve(err ? null : out));
});

/**
 * macOS `ioreg -c IOBlockStorageDriver -r -w 0 -k Statistics` → bytes read and written since boot over every disk: the sum of
 * each driver's "Bytes (Read)" / "Bytes (Write)" in its Statistics. Null without any.
 */
export function parseIoregDiskBytes(text: string): { read: number; write: number } | null {
  let read = 0, write = 0, found = false;
  for (const m of text.matchAll(/"Bytes \((Read|Write)\)"\s*=\s*(\d+)/g)) {
    found = true;
    if (m[1] === "Read") read += Number(m[2]);
    else write += Number(m[2]);
  }
  return found ? { read, write } : null;
}

let macPrev: { at: number; disk: { read: number; write: number } | null; net: { rx: number; tx: number } | null } | null = null;
/** A Mac's memory in use, and its disk and network rates since the previous sample (0 without one or when a source failed). */
async function macSample(): Promise<Pick<SystemSample, "memUsed" | "diskRead" | "diskWrite" | "netDown" | "netUp">> {
  const at = Date.now();
  const [vm, ioreg, netstat] = await Promise.all([
    macOutput("/usr/bin/vm_stat", []),
    macOutput("/usr/sbin/ioreg", ["-c", "IOBlockStorageDriver", "-r", "-w", "0", "-k", "Statistics"]),
    macOutput("/usr/sbin/netstat", ["-ib", "-n"]),
  ]);
  const disk = ioreg === null ? null : parseIoregDiskBytes(ioreg);
  const net = netstat === null ? null : parseNetstatIb(netstat);
  const prev = macPrev;
  macPrev = { at, disk, net };
  const seconds = prev ? (at - prev.at) / 1000 : 0;
  const rate = (a: number | undefined, b: number | undefined) => perSecond(a ?? null, b ?? null, seconds) ?? 0;
  const used = vm === null ? null : parseVmStat(vm)?.used; // os.freemem() on macOS counts only free pages: a fallback only
  return {
    memUsed: used ?? os.totalmem() - os.freemem(),
    diskRead: rate(prev?.disk?.read, disk?.read), diskWrite: rate(prev?.disk?.write, disk?.write),
    netDown: rate(prev?.net?.rx, net?.rx), netUp: rate(prev?.net?.tx, net?.tx),
  };
}

async function sample(): Promise<SystemSample> {
  const [load, gpu, mac] = await Promise.all([si.currentLoad(), readGpu(), MAC ? macSample() : null]);
  const memTotal = os.totalmem();
  return {
    at: new Date().toISOString(), cpu: round(load.currentLoad, 1), cores: load.cpus.map((c) => round(c.load, 1)),
    memUsed: Math.min(mac?.memUsed ?? memTotal - os.freemem(), memTotal), memTotal, ...gpu,
    ...(mac
      ? { diskRead: mac.diskRead, diskWrite: mac.diskWrite, netDown: mac.netDown, netUp: mac.netUp }
      : { diskRead: Math.round(io.diskRead), diskWrite: Math.round(io.diskWrite), netDown: Math.round(io.netDown), netUp: Math.round(io.netUp) }),
    uptimeS: Math.round(os.uptime()),
  };
}

// ---------- processes -> tasks (best effort) ----------
export interface Proc { pid: number; parentPid: number; name: string; command: string; cpu: number; mem: number }
export interface LiveTaskRef { id: string; projectPath: string | null; sessionId: string | null }
const norm = (s: string) => s.replace(/\\/g, "/").toLowerCase();

/**
 * pid -> taskId. Pure. A claude/node process whose command line holds a live task's project path or session id belongs
 * to that task; with exactly one live task, the server's own claude/node children (the SDK's agent processes) belong
 * to it; every descendant of an attributed process (shells, builds) inherits its task. The rest is "other".
 */
export function attributeProcesses(procs: Proc[], tasks: LiveTaskRef[], serverPid: number): Map<number, string> {
  const out = new Map<number, string>();
  const agentLike = (p: Proc) => /^(claude|node)(\.exe)?$/i.test(p.name);
  const longestFirst = [...tasks].sort((a, b) => (b.projectPath?.length ?? 0) - (a.projectPath?.length ?? 0)); // a worktree sits inside its main checkout
  for (const p of procs) {
    if (!agentLike(p)) continue;
    const cmd = norm(p.command);
    const t = longestFirst.find((t) => (t.projectPath && cmd.includes(norm(t.projectPath).replace(/\/$/, ""))) || (t.sessionId && cmd.includes(t.sessionId.toLowerCase())));
    if (t) out.set(p.pid, t.id);
    else if (tasks.length === 1 && p.parentPid === serverPid) out.set(p.pid, tasks[0].id);
  }
  const children = new Map<number, Proc[]>();
  for (const p of procs) children.set(p.parentPid, [...(children.get(p.parentPid) ?? []), p]);
  const todo = [...out.keys()];
  while (todo.length) {
    const pid = todo.shift()!;
    for (const c of children.get(pid) ?? []) if (!out.has(c.pid) && c.pid !== pid) { out.set(c.pid, out.get(pid)!); todo.push(c.pid); }
  }
  return out;
}

/** This PC's tasks with a live agent process (coordinator awake) or a turn in progress (a paired machine's run there). */
function liveTasks(): LiveTaskRef[] {
  const awake = new Set(db.agents.filter((a) => a.role === "coordinator" && a.taskId && ["working", "needs-you", "idle"].includes(a.status)).map((a) => a.taskId));
  return db.tasks.filter((t) => (awake.has(t.id) || t.status === "running" || t.status === "waiting") && taskMachine(t) === LOCAL_MACHINE).map((t) => {
    return { id: t.id, sessionId: t.sessionId, projectPath: taskFolder(t, db.projects.find((p) => p.id === t.projectId)) };
  });
}

const TOP_PROCESSES = 12;
let processes: SystemSnapshot["processes"] = [];
let processesAt = 0;
let processesRun: Promise<void> | null = null;
/**
 * Process list (one PowerShell call inside systeminformation, ≈0.5s): every 10s while an SSE client is connected, and
 * on GET /api/system when older than 15s. CPU % is the delta since the previous call, so a long-idle list is primed
 * with an extra call first. Keeps the top processes by CPU plus every attributed one.
 */
function refreshProcesses(): Promise<void> {
  processesRun ??= (async () => {
    try {
      if (Date.now() - processesAt > 60_000) { await si.processes(); await new Promise((r) => setTimeout(r, 1000)); }
      const list: Proc[] = (await si.processes()).list.filter((p) => p.pid > 0).map((p) => ({
        pid: p.pid, parentPid: p.parentPid, name: p.name, command: `${p.path ?? ""} ${p.command ?? ""} ${p.params ?? ""}`, cpu: p.cpu, mem: p.memRss * 1024,
      }));
      const owner = attributeProcesses(list, liveTasks(), process.pid);
      const top = new Set(list.slice().sort((a, b) => b.cpu - a.cpu).slice(0, TOP_PROCESSES).map((p) => p.pid));
      processes = list.filter((p) => top.has(p.pid) || owner.has(p.pid)).sort((a, b) => b.cpu - a.cpu).map((p) => ({
        pid: p.pid, name: p.name, cpu: round(p.cpu, 1), mem: p.mem, ...(owner.has(p.pid) ? { taskId: owner.get(p.pid)! } : {}),
      }));
      processesAt = Date.now();
    } catch (e: any) {
      console.error("process list failed:", e?.message ?? e);
    } finally { processesRun = null; }
  })();
  return processesRun;
}

async function snapshot(): Promise<SystemSnapshot> {
  if (Date.now() - processesAt > 15_000) await refreshProcesses();
  return {
    uptimeS: Math.round(os.uptime()), serverUptimeS: Math.round(process.uptime()),
    agents: db.agents.filter((a) => a.role !== "subagent" && ["working", "needs-you", "idle"].includes(a.status)).length,
    queue: db.tasks.filter((t) => t.status === "queued").length,
    processes,
  };
}

// ---------- the sampler ----------
export const history = createHistory();

/** Boot: sample every 2s into the history; the `system` SSE (one per sample) and the process list only while someone watches. */
export function startSampler() {
  startTypeperf();
  let busy = false;
  const tick = async () => {
    if (busy) return; // a slow tick (nvidia-smi timeout) never piles up
    busy = true;
    try {
      const s = await sample();
      history.add(s);
      if (clientCount() > 0) broadcast("system", s);
    } catch (e: any) {
      console.error("system sample failed:", e?.message ?? e);
    } finally { busy = false; }
  };
  void tick();
  setInterval(tick, SAMPLE_MS).unref();
  setInterval(() => { if (clientCount() > 0) void refreshProcesses(); }, 10_000).unref();
  process.on("exit", stopSampler);
}

export function stopSampler() {
  stopped = true;
  typeperf?.kill();
}

// ---------- paired machines' samples ----------
/** 10 minutes of a paired machine's samples (120 at its 5 s), whatever the range asked. */
export const MACHINE_WINDOW_MS = 10 * 60_000;
export const MACHINE_KEEP = 120;

/**
 * A runner's `stats` frame (untrusted) → a MachineSample received `at`, or null: finite numbers only, cpu clamped to
 * 0..100 (one decimal), sizes and rates non-negative integers (memUsed ≤ memTotal > 0), threads a whole number ≥ 1,
 * disk / netDown / netUp only when valid, nothing else kept.
 */
export function toMachineSample(raw: unknown, at: string): MachineSample | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  const size = (v: unknown) => { const n = num(v); return n !== null && n >= 0 ? Math.round(n) : null; };
  const cpu = num(r.cpu), threads = num(r.threads), memUsed = size(r.memUsed), memTotal = size(r.memTotal), uptimeS = size(r.uptimeS);
  if (cpu === null || threads === null || !Number.isInteger(threads) || threads < 1 || threads > 4096) return null;
  if (memUsed === null || memTotal === null || memTotal === 0 || uptimeS === null) return null;
  const opt = (k: "disk" | "netDown" | "netUp") => { const n = size(r[k]); return n === null ? {} : { [k]: n }; };
  return {
    at, cpu: round(Math.min(100, Math.max(0, cpu)), 1), threads, memUsed: Math.min(memUsed, memTotal), memTotal,
    ...opt("disk"), ...opt("netDown"), ...opt("netUp"), uptimeS,
  };
}

const machineRings = new Map<string, MachineSample[]>();
const recent = (ring: MachineSample[], at: number) => ring.filter((s) => at - Date.parse(s.at) <= MACHINE_WINDOW_MS);

/** A paired machine's `stats` frame (machines.ts): kept (the last 10 minutes), streamed while an app is open. Invalid = dropped. */
export function recordMachineSample(machineId: string, raw: unknown, at = Date.now()): MachineSample | null {
  const s = toMachineSample(raw, new Date(at).toISOString());
  if (!s) return null;
  const ring = recent(machineRings.get(machineId) ?? [], at);
  ring.push(s);
  machineRings.set(machineId, ring.slice(-MACHINE_KEEP));
  if (clientCount() > 0) broadcast("machine_system", { machineId, sample: s });
  return s;
}

/** SystemHistory.machines: each paired machine's samples of the last 10 minutes; machines without any left out. */
export function machineHistories(at = Date.now()): Record<string, MachineSample[]> {
  const out: Record<string, MachineSample[]> = {};
  for (const [id, ring] of machineRings) {
    const xs = recent(ring, at);
    if (xs.length) out[id] = xs;
    else machineRings.delete(id);
  }
  return out;
}

/** The machine was removed (machines.ts removeMachine). */
export const forgetMachineSamples = (machineId: string) => { machineRings.delete(machineId); };

// ---------- REST ----------
export const systemRoutes = Router();
const RANGE_KEYS = Object.keys(RANGES) as SystemRange[];
systemRoutes.get("/system", async (req, res) => {
  const range = (req.query.range ?? "10m") as SystemRange;
  if (!RANGE_KEYS.includes(range)) throw badRequest(`range must be one of ${RANGE_KEYS.join(", ")}.`);
  const body: SystemHistory = { range, samples: history.get(range), snapshot: await snapshot(), machines: machineHistories() };
  res.json(body);
});
