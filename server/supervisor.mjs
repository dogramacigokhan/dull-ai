// The supervisor (`bun start`): keeps the Dull server running.
// - Starts the server, and starts it again when it asks to restart (exit code 75, after its preflight passed) or
//   crashes (back-off 1s, 2s, 4s … 30s; gives up after 5 crashes within 2 minutes).
// - Ctrl+C, or SIGTERM / SIGINT / SIGHUP to the supervisor (launchd), stops both.
// The server kills what it started (agent sessions and their shells) before it exits, also when it crashes
// (server/src/restart.ts exitNow), so a resumed task never runs twice.
// Plain JS without dependencies on purpose: agents change the server, not this file, so it keeps working while they do.
import { spawn } from "node:child_process";

const RESTART_EXIT = 75; // server/src/restart.ts
const CRASH_WINDOW_MS = 120_000;
const MAX_CRASHES = 5;

let child = null;
let stopping = false;
let crashes = [];

const log = (msg) => console.log(`[supervisor ${new Date().toLocaleTimeString()}] ${msg}`);

function start() {
  if (stopping) return process.exit(0);
  child = spawn(process.execPath, ["src/index.ts"], {
    cwd: import.meta.dirname,
    env: { ...process.env, DULL_SUPERVISED: "1" },
    stdio: "inherit",
  });
  child.on("exit", (code, signal) => {
    child = null;
    if (stopping) return process.exit(0);
    if (code === RESTART_EXIT) {
      log("restarting the server");
      crashes = [];
      return start();
    }
    if (code === 0) {
      log("the server stopped");
      return process.exit(0);
    }
    const now = Date.now();
    crashes = [...crashes.filter((t) => now - t < CRASH_WINDOW_MS), now];
    if (crashes.length >= MAX_CRASHES) {
      log(`the server crashed ${crashes.length} times in 2 minutes; giving up. Fix it, then run bun start again.`);
      return process.exit(1);
    }
    const delay = Math.min(30_000, 1000 * 2 ** (crashes.length - 1));
    log(`the server exited (${signal ?? `code ${code}`}); starting it again in ${delay / 1000}s`);
    setTimeout(start, delay);
  });
}

/**
 * Stops the server, then exits once it has (the exit handler above). On Windows Ctrl+C reaches the server too (same
 * console) and it exits by itself. On macOS / Linux the signal is passed on: launchd (bootout, kickstart -k) and kill
 * signal only the supervisor; the server stops cleanly on SIGINT / SIGTERM (not SIGHUP, so that one goes on as SIGTERM).
 * A server still running after 10s is killed.
 */
function stop(sig) {
  if (stopping) return;
  stopping = true;
  if (!child) return process.exit(0);
  log("stopping the server");
  if (process.platform !== "win32") child.kill(sig === "SIGHUP" ? "SIGTERM" : sig);
  setTimeout(() => {
    log("the server didn't stop within 10s; killing it");
    child?.kill("SIGKILL");
  }, 10_000).unref();
}

for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(sig, () => stop(sig));
start();
