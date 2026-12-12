// This machine's battery (docs/MACHINES.md §10b), read only while the server asks (`watch_battery` on: the machine is
// online and an app is open, at work or idle). Off = no timer, no child process, nothing scheduled. On = one reading at
// once, then one every BATTERY_MS; a `battery` frame only when percent, state or minutes changed since the last one sent
// in this "on" run (the first reading always goes). Source: `/usr/bin/pmset -g batt` (a cheap IOKit read, no root), absolute
// path, 2 s timeout, LC_ALL=C; ticks never overlap; a failed pmset is logged once and that tick skipped. No battery (a
// desktop Mac) or not macOS (the e2e's Windows stand-in): `battery { b: null }` once, nothing more read in that run. Plain
// timers only: no power assertion, caffeinate or pmset setting, so the machine sleeps whenever it would.
import { execFile } from "node:child_process";
import { BATTERY_MS, type RunnerBattery } from "../../shared/runner.ts";
import { log, logError } from "./home.ts";
import { parsePmsetBatt } from "./pure.ts";

const MAC = process.platform === "darwin";
const PMSET = "/usr/bin/pmset";
const EXEC_TIMEOUT_MS = 2_000;

/** pmset failed or printed something unexpected: logged once (not every minute) for this runner process. */
let warned = false;
const warnOnce = (why: string) => {
  if (warned) return;
  warned = true;
  logError(`Battery: pmset ${why}; that reading is skipped.`);
};

/** The battery now: a reading, null (no battery) or undefined (pmset failed / unexpected output: logged once). */
function readBattery(): Promise<RunnerBattery | null | undefined> {
  return new Promise((resolve) => {
    execFile(PMSET, ["-g", "batt"], { timeout: EXEC_TIMEOUT_MS, encoding: "utf8", env: { LC_ALL: "C" }, maxBuffer: 64 * 1024 }, (err, out) => {
      if (err) { warnOnce(`failed (${err.message.split("\n")[0]})`); return resolve(undefined); }
      const b = parsePmsetBatt(out);
      if (b === undefined) warnOnce("printed something unexpected");
      resolve(b);
    });
  });
}

export interface BatteryWatcher {
  /** On: read now, then every BATTERY_MS, sending changes. Off: stop. Same state again = nothing. */
  set(on: boolean): void;
  /** = set(false) (the connection ended). */
  stop(): void;
}

/** One per connection (a new connection starts off: the server turns it on). */
export function createBatteryWatcher(send: (b: RunnerBattery | null) => void): BatteryWatcher {
  /** The current "on" run; a tick still in flight after off (or a new run) changes nothing. timer null = nothing to read. */
  let run: { timer: NodeJS.Timeout | null; busy: boolean; last: string | null } | null = null;

  const noBattery = (r: NonNullable<typeof run>) => {
    if (r.timer) clearInterval(r.timer);
    r.timer = null;
    send(null);
  };

  const tick = async (r: NonNullable<typeof run>) => {
    if (r.busy) return; // a slow pmset (2 s timeout) never piles ticks up
    r.busy = true;
    try {
      const b = await readBattery();
      if (run !== r || b === undefined) return; // went off meanwhile, or a failed reading: skipped
      if (b === null) return noBattery(r);
      const key = `${b.percent}|${b.state}|${b.minutesLeft}`;
      if (key === r.last) return;
      r.last = key;
      send(b);
    } catch (e) {
      logError(`Battery: ${(e as Error).message}`);
    } finally { r.busy = false; }
  };

  const set = (on: boolean) => {
    if (on === (run !== null)) return;
    if (on) {
      const r: NonNullable<typeof run> = { timer: null, busy: false, last: null };
      run = r;
      if (!MAC) return noBattery(r);
      r.timer = setInterval(() => void tick(r), BATTERY_MS);
      void tick(r);
      log("Battery: on (the app is open).");
    } else {
      if (run!.timer) clearInterval(run!.timer);
      run = null;
      if (MAC) log("Battery: off.");
    }
  };
  return { set, stop: () => set(false) };
}
