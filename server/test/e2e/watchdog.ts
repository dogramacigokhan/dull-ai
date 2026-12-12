// Preloaded into every Bun process the e2e starts (`bun --preload watchdog.ts ...`: harness.ts spawnTracked) and only
// there, so none of it is in the product. DULL_E2E_PARENT is the pid of the e2e process that started this one. Once that
// process is gone (killed hard: `timeout`, TaskStop, a crash, so its own exit handlers never ran), this one stops by
// itself with everything it started: nothing of an e2e run outlives it (a server that holds a port, or a copy of
// another process's listening socket).
import { spawnSync } from "node:child_process";

const parent = Number(process.env.DULL_E2E_PARENT);
delete process.env.DULL_E2E_PARENT; // its own children don't watch it: it takes them along

function alive(pid: number) {
  try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === "EPERM"; }
}

/** Everything this process started, each child's whole tree (Windows), or its process group (POSIX: spawned detached). */
function killOwnTree() {
  if (process.platform === "win32")
    spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
      `Get-CimInstance Win32_Process -Filter "ParentProcessId=${process.pid}" | Where-Object { $_.ProcessId -ne $PID } | ForEach-Object { taskkill /PID $_.ProcessId /T /F *> $null }`],
    { stdio: "ignore", windowsHide: true });
  else try { process.kill(-process.pid, "SIGKILL"); } catch { /* not a group leader */ }
}

if (parent > 0) setInterval(() => {
  if (alive(parent)) return;
  process.on("exit", killOwnTree); // registered last: runs after its own shutdown, for whatever still runs
  // Its own shutdown first, as on a stop signal: the server's exitNow, a group's killAll, the runner's closeAll.
  if (process.listenerCount("SIGTERM")) process.emit("SIGTERM", "SIGTERM");
  process.exit(1);
}, 1000).unref();
