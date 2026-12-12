// The boot's port check (d-0070, after the 2026-11-25 incident): the server counts as up only once it answers on its own
// port. Two ways it didn't:
// - Express 5 hands a failed bind (the port is taken) to app.listen's callback, which printed "Dull server on" anyway.
// - On Windows, Bun creates its listening socket inheritable, so every child process (agent sessions, their shells and
//   whatever those start) holds a copy, and one that outlives the server keeps the port LISTENING: connections are
//   accepted and never answered. keepPortFromChildren clears that flag right after the bind.
// After the bind the server asks itself for this boot's nonce on its own port (index.ts serves NONCE_PATH before anything
// else); only that nonce counts. Otherwise it logs why and who listens there, pushes the owner (the supervised server
// only, at most once per 30 minutes) and exits 1, so the supervisor's crash back-off takes over. index.ts boots (resumes
// tasks, starts timers) only after the check passed.
import { syncSpawn } from "./syncSpawn.ts";
import crypto from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { DATA_DIR } from "./store.ts";
import { pushOwner } from "./notify.ts";
import { exitNow, supervised } from "./restart.ts";
import { now } from "./util.ts";

/** This boot's nonce: GET NONCE_PATH answers it (public; nothing secret, a new one every boot). */
export const BOOT_NONCE = crypto.randomBytes(16).toString("hex");
export const NONCE_PATH = "/api/boot-nonce";
const CHECK_MS = 15_000;
const PROBE_MS = 2_000;
/** Fresh connections in a row that must reach this server. */
const OKS = 2;
const ALERT_EVERY_MS = 30 * 60_000;
const ALERT_FILE = path.join(DATA_DIR, "port-alert.json");

// ---------- pure ----------
/** One probe: this boot's nonce came back, another answer came back, or none did (timeout, refused, reset). */
export type Probe = "ok" | "other" | "none";
/** null = probe again. */
export type Verdict = { ok: true } | { ok: false; why: string } | null;

/**
 * The check's decision after `probes` (oldest first), `elapsedMs` into it. Another answer fails at once (someone else
 * serves the port); OKS answers with the nonce in a row pass; no answer is retried until `limitMs`.
 */
export function portVerdict(probes: Probe[], elapsedMs: number, port: number, limitMs = CHECK_MS): Verdict {
  if (probes.includes("other")) return { ok: false, why: `another process answers on port ${port}` };
  if (probes.length >= OKS && probes.slice(-OKS).every((p) => p === "ok")) return { ok: true };
  if (elapsedMs < limitMs) return null;
  return {
    ok: false,
    why: probes.includes("ok")
      ? `only some connections to port ${port} reach this server (another socket listens there too)`
      : `nothing answers on port ${port} within ${limitMs / 1000}s (connections hang or are refused)`,
  };
}

/** Whether a "can't serve the port" push may go out: none yet (or an unreadable time), or the last one is `everyMs` old. */
export function alertDue(lastAt: string | null | undefined, nowMs: number, everyMs = ALERT_EVERY_MS): boolean {
  const last = lastAt ? Date.parse(lastAt) : NaN;
  return Number.isNaN(last) || nowMs - last >= everyMs;
}

/** Where to ask for the nonce: loopback for "all interfaces", brackets for IPv6. */
export const probeHost = (host: string) =>
  !host || host === "0.0.0.0" ? "127.0.0.1" : host === "::" ? "[::1]" : host.includes(":") ? `[${host}]` : host;

// ---------- the check ----------
/** Asks this server for its nonce on its own port until portVerdict decides: null = it answers, else why not. */
export async function checkOwnPort(port: number, host: string): Promise<string | null> {
  const url = `http://${probeHost(host)}:${port}${NONCE_PATH}`;
  const t0 = Date.now();
  const probes: Probe[] = [];
  for (;;) {
    probes.push(await probe(url));
    const v = portVerdict(probes, Date.now() - t0, port);
    if (v) return v.ok ? null : v.why;
    if (probes.at(-1) !== "ok") await new Promise((r) => setTimeout(r, 500));
  }
}

/** One fresh connection (no keep-alive: each probe must find whoever accepts on the port now). */
async function probe(url: string): Promise<Probe> {
  try {
    const r = await fetch(url, { keepalive: false, headers: { Connection: "close" }, signal: AbortSignal.timeout(PROBE_MS) });
    return (await r.text()).trim() === BOOT_NONCE ? "ok" : "other";
  } catch {
    return "none";
  }
}

/**
 * The bind or the check failed: log why and who listens on the port, push the owner (rate-limited), exit 1 (the
 * supervisor starts it again after its back-off, and gives up after repeated crashes). Nothing was booted yet.
 */
export async function portFailed(port: number, why: string): Promise<never> {
  const who = listeners(port);
  const line = `Dull can't serve port ${port}: ${why}.${who ? ` Listening there: ${who}.` : ""}`;
  console.error(`${line} Exiting.`);
  if (supervised) await alert(line); // an unsupervised server (a dev or test run) is not the owner's Dull
  return exitNow(1);
}

async function alert(line: string) {
  let last: string | null = null;
  try { last = JSON.parse(fs.readFileSync(ALERT_FILE, "utf8")).at ?? null; } catch { /* none yet */ }
  if (!alertDue(last, Date.now())) return;
  const sent = await Promise.race([pushOwner("Dull is down", line), new Promise<false>((r) => setTimeout(() => r(false), 10_000))]);
  if (sent) try { fs.writeFileSync(ALERT_FILE, JSON.stringify({ at: now() })); } catch { /* the next crash pushes again */ }
}

/** The other processes listening on `port`, e.g. "PID 2220 (no longer running: …)". Best effort, for the log and the push. */
function listeners(port: number): string {
  const r = process.platform === "win32"
    ? syncSpawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
      `Get-NetTCPConnection -LocalPort ${port} -State Listen -ErrorAction SilentlyContinue | ForEach-Object { $_.OwningProcess }`],
    { encoding: "utf8", timeout: 15_000 })
    : syncSpawn("lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-t"], { encoding: "utf8", timeout: 15_000 });
  const pids = [...new Set(String(r.stdout ?? "").split(/\s+/).map(Number).filter((p) => p > 0 && p !== process.pid))];
  return pids.map((pid) => `PID ${pid}${alive(pid) ? "" : " (no longer running: a process it started still holds its socket)"}`).join(", ");
}

function alive(pid: number) {
  try { process.kill(pid, 0); return true; } catch (e: any) { return e?.code === "EPERM"; }
}

// ---------- Windows: children don't inherit the listening socket ----------
/**
 * Clears HANDLE_FLAG_INHERIT on this process's listening socket(s) on `port`, so a child process that outlives the
 * server can't keep the port. Bun exposes no handle for an http server and spawns children with handle inheritance, so
 * this looks through the process's handle values for a socket listening on `port` (getsockname + SO_ACCEPTCONN). Call
 * it right after the bind, before anything is spawned. Windows under Bun only; returns how many sockets it changed.
 */
export function keepPortFromChildren(port: number): number {
  if (process.platform !== "win32" || !process.versions.bun) return 0;
  try {
    const { dlopen, ptr } = createRequire(import.meta.url)("bun:ffi");
    const k32 = dlopen("kernel32.dll", {
      GetHandleInformation: { args: ["u64", "ptr"], returns: "i32" },
      SetHandleInformation: { args: ["u64", "u32", "u32"], returns: "i32" },
    });
    const ws = dlopen("ws2_32.dll", {
      getsockname: { args: ["u64", "ptr", "ptr"], returns: "i32" },
      getsockopt: { args: ["u64", "i32", "i32", "ptr", "ptr"], returns: "i32" },
    });
    const flags = new Uint32Array(1), addr = new Uint8Array(128), len = new Int32Array(1), opt = new Int32Array(1), optLen = new Int32Array(1);
    let changed = 0;
    try {
      for (let h = 4; h < 1 << 20; h += 4) { // handle values are multiples of 4
        if (!k32.symbols.GetHandleInformation(h, ptr(flags)) || !(flags[0] & 1)) continue; // not a handle, or not inheritable
        len[0] = addr.length;
        if (ws.symbols.getsockname(h, ptr(addr), ptr(len)) !== 0) continue; // not a socket
        const family = addr[0] | (addr[1] << 8);
        if ((family !== 2 && family !== 23) || ((addr[2] << 8) | addr[3]) !== port) continue; // AF_INET / AF_INET6, port in network order
        optLen[0] = 4;
        if (ws.symbols.getsockopt(h, 0xffff, 0x0002, ptr(opt), ptr(optLen)) !== 0 || !opt[0]) continue; // SOL_SOCKET, SO_ACCEPTCONN
        if (k32.symbols.SetHandleInformation(h, 1, 0)) changed++; // HANDLE_FLAG_INHERIT off
      }
    } finally {
      k32.close();
      ws.close();
    }
    if (!changed) console.warn(`  Warning: found no listening socket on port ${port} to keep from child processes.`);
    return changed;
  } catch (e: any) {
    console.warn(`  Warning: couldn't keep port ${port}'s socket from child processes: ${e?.message ?? e}`);
    return 0;
  }
}
