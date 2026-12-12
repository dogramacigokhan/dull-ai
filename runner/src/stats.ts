// This machine's stats (docs/MACHINES.md §10), sampled only while the server asks (`watch_stats` on: a task of this
// machine is running and an app is open). Off = no timer, no child process, nothing scheduled, baselines forgotten. On =
// baselines read at once, then one `stats` frame every STATS_MS. Plain timers only: nothing here takes a power assertion
// or runs caffeinate / pmset, so the machine sleeps whenever it would (the connection then dies and the sampler stops).
// Sources: os.cpus() deltas and os.uptime() everywhere; on macOS vm_stat (memory), iostat -Id (disk), netstat -ib (network),
// each an absolute path with a 2 s timeout; elsewhere (the e2e's Windows stand-in) memory from os, no disk or network.
import { execFile } from "node:child_process";
import os from "node:os";
import { STATS_MS, type RunnerStats } from "../../shared/runner.ts";
import { log, logError } from "./home.ts";
import { cpuBusy, parseIostatMB, parseNetstatIb, parseVmStat, perSecond } from "./pure.ts";

const MAC = process.platform === "darwin";
const EXEC_TIMEOUT_MS = 2_000;
const SOURCES = {
  vm_stat: ["/usr/bin/vm_stat", []],
  iostat: ["/usr/sbin/iostat", ["-Id"]],
  netstat: ["/usr/sbin/netstat", ["-ib", "-n"]],
} as const satisfies Record<string, readonly [string, readonly string[]]>;
type Source = keyof typeof SOURCES;

/** A source that failed was logged once (not every tick) for this runner process. */
const warned = new Set<Source>();
const warnOnce = (src: Source, why: string) => {
  if (warned.has(src)) return;
  warned.add(src);
  logError(`Stats: ${src} ${why}; that field is left out.`);
};

/** A source's output parsed, or null (failed, timed out or unexpected output: logged once). */
function read<T>(src: Source, parse: (text: string) => T | null): Promise<T | null> {
  const [file, args] = SOURCES[src];
  return new Promise((resolve) => {
    execFile(file, args, { timeout: EXEC_TIMEOUT_MS, encoding: "utf8", env: { LC_ALL: "C" }, maxBuffer: 1 << 20 }, (err, out) => {
      if (err) { warnOnce(src, `failed (${err.message.split("\n")[0]})`); return resolve(null); }
      const v = parse(out);
      if (v === null) warnOnce(src, "printed something unexpected");
      resolve(v);
    });
  });
}

interface Reading {
  /** Date.now(): rates are per real second, so a reading right after a sleep averages over it. */
  at: number;
  cpus: os.CpuInfo[];
  /** Null on macOS when vm_stat failed (os.freemem() there counts only free pages: no fallback). */
  memUsed: number | null;
  diskBytes: number | null;
  net: { rx: number; tx: number } | null;
}

async function reading(): Promise<Reading> {
  const at = Date.now();
  const cpus = os.cpus();
  if (!MAC) return { at, cpus, memUsed: os.totalmem() - os.freemem(), diskBytes: null, net: null };
  const [mem, mb, net] = await Promise.all([read("vm_stat", parseVmStat), read("iostat", parseIostatMB), read("netstat", parseNetstatIb)]);
  return { at, cpus, memUsed: mem?.used ?? null, diskBytes: mb === null ? null : Math.round(mb * 1024 * 1024), net };
}

/** The sample between two readings; null when memory couldn't be read (that tick is skipped). */
function sampleOf(prev: Reading, next: Reading): RunnerStats | null {
  if (next.memUsed === null) return null;
  const seconds = (next.at - prev.at) / 1000;
  const disk = perSecond(prev.diskBytes, next.diskBytes, seconds);
  const down = perSecond(prev.net?.rx ?? null, next.net?.rx ?? null, seconds);
  const up = perSecond(prev.net?.tx ?? null, next.net?.tx ?? null, seconds);
  return {
    cpu: cpuBusy(prev.cpus, next.cpus), threads: next.cpus.length, memUsed: next.memUsed, memTotal: os.totalmem(),
    ...(disk !== null ? { disk } : {}), ...(down !== null && up !== null ? { netDown: down, netUp: up } : {}),
    uptimeS: Math.round(os.uptime()),
  };
}

export interface StatsSampler {
  /** On: read the baselines now, then a sample every STATS_MS. Off: stop and forget them. Same state again = nothing. */
  set(on: boolean): void;
  /** = set(false) (the connection ended). */
  stop(): void;
}

/** One per connection (a new connection starts off: the server turns it on). */
export function createSampler(send: (s: RunnerStats) => void): StatsSampler {
  /** The current "on" run; each has its own baseline and busy flag, so a tick still in flight after off changes nothing. */
  let run: { timer: NodeJS.Timeout; busy: boolean; base: Reading | null } | null = null;

  const tick = async (r: NonNullable<typeof run>) => {
    if (r.busy) return; // a slow source (2 s timeouts) never piles ticks up
    r.busy = true;
    try {
      const next = await reading();
      if (run !== r) return; // went off meanwhile
      const s = r.base ? sampleOf(r.base, next) : null;
      r.base = next; // the next rates start here (also after a counter went backwards: re-baselined)
      if (s) send(s);
    } catch (e) {
      logError(`Stats: ${(e as Error).message}`);
    } finally { r.busy = false; }
  };

  const set = (on: boolean) => {
    if (on === (run !== null)) return;
    if (on) {
      const r: NonNullable<typeof run> = { timer: setInterval(() => void tick(r), STATS_MS), busy: false, base: null };
      run = r;
      void tick(r); // the baselines: the first sample follows STATS_MS later
      log("Stats: on (a task runs here and the app is open).");
    } else {
      clearInterval(run!.timer);
      run = null;
      log("Stats: off.");
    }
  };
  return { set, stop: () => set(false) };
}
