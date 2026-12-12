// The runner's service (docs/RUNNER.md): `dull-runner service install|uninstall|status` and the restarts after an update, on
// macOS (LaunchAgent com.dull.runner[.<profile>]), Linux (systemd user unit dull-runner[-<profile>]) and Windows (scheduled
// task "Dull Runner[ (<profile>)]" at logon, hidden, running <home>/service.ps1). Each restarts the runner when it exits, so
// the self-update ends the process on every OS and the service starts the new code (macOS: KeepAlive; never launchctl from
// inside its own job, d-0136). The service definitions and status parsers are pure (install.ts). A pre-Dull
// LaunchAgent (legacy.ts) is restarted by `update` and replaced by `service install`.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { CONSOLE, HOME, HOME_FROM_ENV, INSTALL_ROOT, NAMES, PROFILE, readConfig, SERVER_CHECKOUT, type Out } from "./home.ts";
import {
  buildPlist, buildSystemdUnit, buildTaskScript, parseLaunchctlPrint, parseSystemctlShow, parseTaskQuery, profileRootProblem, runningService,
  selfUpdateOff, serviceNameOn, serviceSummary, taskQueryScript, taskRegisterScript, taskRemoveScript, taskStopScript, type ServiceState,
} from "./install.ts";
import { installedLabel, labelsFor, serviceFiles, serviceNote } from "./legacy.ts";
import { mergeLoginEnv } from "./pure.ts";
import { captureLoginEnv, pathDirs } from "./shellEnv.ts";

const isMac = process.platform === "darwin";
const isWindows = process.platform === "win32";
const errText = (e: unknown) => String((e as Error)?.message ?? e);
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const readText = (file: string) => { try { return fs.readFileSync(file, "utf8"); } catch { return null; } };
const MAIN = path.join(INSTALL_ROOT, "runner", "src", "main.ts");

/** What the service is called on this OS. */
export const SERVICE_KIND = isMac ? "LaunchAgent" : isWindows ? "scheduled task" : "systemd user service";
/** This profile's LaunchAgent labels (the default runner may still have the pre-Dull one). */
const LABELS = labelsFor(NAMES.label, PROFILE);
/** This profile's service name on this OS (label, unit or task). */
const OWN_NAME = serviceNameOn(process.platform, NAMES);
/** The service this process runs as (it may update itself), or null. */
export const RUNNING_SERVICE = runningService(process.env, process.platform, isMac ? LABELS : [OWN_NAME]);

/** A profile's runner must run from that profile's install folder (else it would update another install's code). */
const sameDir = (a: string, b: string) => {
  const norm = (p: string) => {
    let r = p;
    try { r = fs.realpathSync(p); } catch { /* not there */ }
    r = path.resolve(r);
    return isWindows || isMac ? r.toLowerCase() : r;
  };
  return norm(a) === norm(b);
};
export const ROOT_PROBLEM = profileRootProblem({
  profile: PROFILE, root: INSTALL_ROOT, expected: path.join(os.homedir(), NAMES.install), checkout: SERVER_CHECKOUT, same: sameDir,
});

/** process.execPath (bun), or a stable link to the same binary (Homebrew's Cellar path changes with every upgrade). */
export function stableBin(): string {
  const real = fs.realpathSync(process.execPath);
  if (isWindows) return real;
  for (const p of ["/usr/local/bin", "/opt/homebrew/bin"].map((dir) => path.join(dir, path.basename(real)))) {
    try { if (fs.realpathSync(p) === real) return p; } catch { /* not there */ }
  }
  return process.execPath;
}

/** The service's PATH: config.json "env" PATH, else the login shell's (merged like `run` does), else undefined (the default). */
async function servicePath(out: Out): Promise<string | undefined> {
  let override: string | undefined;
  try { override = readConfig().env.PATH; } catch { /* no config yet */ }
  if (override) return override;
  const login = await captureLoginEnv();
  const pathEnv = login.vars ? mergeLoginEnv({ ...process.env }, login.vars).PATH : undefined;
  out.log(login.vars
    ? `Login shell PATH (${login.shell}): ${pathDirs(pathEnv)} folders.`
    : `Couldn't read the login shell's environment (${login.shell}: ${login.error}): the service gets the default PATH.`);
  return pathEnv;
}

function run(cmd: string, args: string[]): { ok: boolean; out: string } {
  const r = spawnSync(cmd, args, { encoding: "utf8", windowsHide: true });
  return { ok: r.status === 0, out: (r.status === 0 ? r.stdout : `${r.stderr ?? ""}${r.stdout ?? ""}`.trim()) || (r.error ? errText(r.error) : "") };
}

// ---------- macOS: LaunchAgent ----------
const files = (label: string) => serviceFiles(label, os.homedir(), NAMES.logs);
const hasPlist = (label: string) => fs.existsSync(files(label).plist);
const launchctl = (args: string[]) => run("launchctl", args);
const guiDomain = () => `gui/${process.getuid?.() ?? 0}`;

/** The LaunchAgent `label` of this install, with the service PATH. */
async function servicePlist(label: string, out: Out): Promise<string> {
  return buildPlist({
    label, bin: stableBin(), main: MAIN, root: INSTALL_ROOT, logs: files(label).logs, home: os.homedir(),
    runnerHome: HOME_FROM_ENV ? HOME : undefined, path: await servicePath(out), profile: PROFILE,
  });
}

/** bootout (not loaded = fine), then bootstrap the label's plist. */
async function loadAgent(label: string): Promise<{ ok: boolean; out: string }> {
  launchctl(["bootout", `${guiDomain()}/${label}`]);
  // launchd may still be unloading the old one ("Bootstrap failed: 5: Input/output error"): try a few times.
  let r = { ok: false, out: "" };
  for (let i = 0; i < 5 && !r.ok; i++) {
    if (i) await sleep(1000);
    r = launchctl(["bootstrap", guiDomain(), files(label).plist]);
  }
  return r;
}

/** The label's plist removed (first: a bootout from inside that service ends this process), then bootout (not loaded = fine). */
function removeAgent(label: string): void {
  fs.rmSync(files(label).plist, { force: true });
  const r = launchctl(["bootout", `${guiDomain()}/${label}`]);
  if (!r.ok && !/not find|no such|not loaded/i.test(r.out)) console.warn(`launchctl bootout ${label}: ${r.out}`);
}

/** The LaunchAgent `label`'s plist with the login shell's PATH now (the fallback when the runner can't read it at start); true = it changed and was written. */
async function refreshPlist(label: string, out: Out): Promise<boolean> {
  const plistFile = files(label).plist;
  if (!fs.existsSync(plistFile)) return false;
  const plist = await servicePlist(label, out);
  if (plist === readText(plistFile)) return false;
  fs.writeFileSync(plistFile, plist, { mode: 0o644 });
  return true;
}

/**
 * `update` in a terminal: restarts the LaunchAgent `label` on the new code, its plist refreshed first. Reloading the plist
 * needs bootout + bootstrap, which would end this very process when it runs inside that service (the bootout kills it
 * before the bootstrap, and the agent stays unloaded): there, only `kickstart -k`. Inside = RUNNING_SERVICE, read from
 * the env this process started with (d-0136: process.env changes after the start, so it is never read here).
 */
async function restartAgent(label: string, out: Out): Promise<boolean> {
  if (await refreshPlist(label, out)) {
    if (RUNNING_SERVICE !== label) {
      const loaded = await loadAgent(label);
      if (!loaded.ok) {
        out.error(`launchctl bootstrap failed (${loaded.out}): run dull-runner service install.`);
        return false;
      }
      out.log("Updated the LaunchAgent's PATH and restarted the runner service.");
      return true;
    }
    out.log("Updated the LaunchAgent's PATH (launchd uses it from the service's next load).");
  }
  const r = launchctl(["kickstart", "-k", `${guiDomain()}/${label}`]);
  if (!r.ok) {
    out.error(`Couldn't restart the service (${r.out}). ${RESTART_HINT}`);
    return false;
  }
  out.log("Restarted the runner service.");
  return true;
}

async function installAgent(): Promise<number> {
  // One runner per profile: an older LaunchAgent (pre-Dull label) goes first.
  for (const old of LABELS) {
    if (old === NAMES.label || !hasPlist(old)) continue;
    removeAgent(old);
    console.log(`Removed the LaunchAgent ${old} (its logs stay in ${files(old).logs}).`);
  }
  const { plist, logs } = files(NAMES.label);
  fs.mkdirSync(path.dirname(plist), { recursive: true });
  fs.mkdirSync(logs, { recursive: true });
  fs.writeFileSync(plist, await servicePlist(NAMES.label, CONSOLE), { mode: 0o644 });
  const r = await loadAgent(NAMES.label);
  if (!r.ok) {
    console.error(`launchctl bootstrap failed: ${r.out}`);
    return 1;
  }
  console.log(`Installed ${plist} (logs in ${logs}).`);
  return 0;
}

/** Removes the LaunchAgent, and an older one (pre-Dull label) when it is there. */
function uninstallAgent(): number {
  const labels = LABELS.filter((label) => label === NAMES.label || hasPlist(label));
  for (const label of labels) removeAgent(label);
  console.log(`Uninstalled (${labels.map((l) => files(l).plist).join(", ")} removed). Logs stay in ${labels.map((l) => files(l).logs).join(", ")}.`);
  return 0;
}

function agentLine(): string {
  const label = installedLabel(hasPlist, LABELS) ?? NAMES.label;
  const r = launchctl(["print", `${guiDomain()}/${label}`]);
  if (!r.ok) return `${serviceSummary(hasPlist(label) ? "not loaded" : "not installed")}${serviceNote(label)}`;
  return `${serviceSummary(parseLaunchctlPrint(r.out))}${serviceNote(label)}`;
}

// ---------- Linux: systemd user unit ----------
const unitFile = () => path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config"), "systemd", "user", `${NAMES.unit}.service`);
const systemctl = (...args: string[]) => run("systemctl", ["--user", ...args]);

function unitState(): ServiceState | "not installed" | string {
  const r = systemctl("show", NAMES.unit, "-p", "LoadState,ActiveState,SubState,MainPID,ExecMainStatus");
  if (!r.ok) return fs.existsSync(unitFile()) ? `installed; systemctl --user doesn't answer (${r.out})` : "not installed";
  return parseSystemctlShow(r.out);
}

async function installUnit(): Promise<number> {
  const file = unitFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, buildSystemdUnit({
    name: NAMES.unit, bin: stableBin(), main: MAIN, root: INSTALL_ROOT, profile: PROFILE, runnerHome: HOME_FROM_ENV ? HOME : undefined,
    path: await servicePath(CONSOLE),
  }));
  for (const args of [["daemon-reload"], ["enable", NAMES.unit], ["restart", NAMES.unit]]) {
    const r = systemctl(...args);
    if (!r.ok) {
      console.error(`systemctl --user ${args.join(" ")} failed: ${r.out}`);
      return 1;
    }
  }
  console.log(`Installed ${file} (logs: journalctl --user -u ${NAMES.unit} -f).`);
  const linger = run("loginctl", ["show-user", os.userInfo().username, "-p", "Linger"]);
  if (!/Linger=yes/.test(linger.out))
    console.log(`It runs while you are logged in. To keep it running after you log out, and start it at boot: loginctl enable-linger ${os.userInfo().username} (may need sudo).`);
  return 0;
}

function uninstallUnit(): number {
  const file = unitFile();
  systemctl("disable", "--now", NAMES.unit);
  fs.rmSync(file, { force: true });
  systemctl("daemon-reload");
  console.log(`Uninstalled (${file} removed).`);
  return 0;
}

// ---------- Windows: scheduled task ----------
const taskFiles = () => ({ script: path.join(HOME, "service.ps1"), pidFile: path.join(HOME, "service.pid"), log: path.join(HOME, "logs", "runner.log") });
/** Runs a PowerShell script (encoded: no quoting through cmd.exe). */
const ps = (script: string) =>
  run("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")]);
const taskState = () => {
  const r = ps(taskQueryScript({ task: NAMES.task, pidFile: taskFiles().pidFile, main: MAIN }));
  return r.ok ? parseTaskQuery(r.out) : `unknown (${r.out})`;
};
const endTaskRunner = (stopTask: boolean) => ps(taskStopScript({ task: NAMES.task, pidFile: taskFiles().pidFile, main: MAIN, stopTask }));

async function installTask(): Promise<number> {
  const f = taskFiles();
  fs.mkdirSync(path.dirname(f.log), { recursive: true });
  fs.writeFileSync(f.script, buildTaskScript({
    name: NAMES.task, bin: stableBin(), main: MAIN, root: INSTALL_ROOT, profile: PROFILE, runnerHome: HOME_FROM_ENV ? HOME : undefined,
    log: f.log, pidFile: f.pidFile,
  }));
  endTaskRunner(true);
  const r = ps(taskRegisterScript({ task: NAMES.task, script: f.script, root: INSTALL_ROOT }));
  if (!r.ok) {
    console.error(`Couldn't register the scheduled task "${NAMES.task}": ${r.out}`);
    return 1;
  }
  console.log(`Installed the scheduled task "${NAMES.task}" (at logon, hidden; it runs ${f.script}). Log: ${f.log}`);
  await sleep(3000);
  return 0;
}

function uninstallTask(): number {
  const f = taskFiles();
  endTaskRunner(true);
  ps(taskRemoveScript(NAMES.task));
  fs.rmSync(f.script, { force: true });
  fs.rmSync(f.pidFile, { force: true });
  console.log(`Uninstalled the scheduled task "${NAMES.task}". The log stays in ${f.log}.`);
  return 0;
}

// ---------- every OS ----------
const RESTART_HINT = "Restart the runner to use it: `dull-runner service install`, or restart `bun …/runner/src/main.ts run`.";

/** The installed service's name (for a LaunchAgent the installed label, maybe the pre-Dull one), or null. */
export function installedService(): string | null {
  if (isMac) return installedLabel(hasPlist, LABELS);
  if (isWindows) return typeof taskState() === "object" ? NAMES.task : null;
  return fs.existsSync(unitFile()) ? NAMES.unit : null;
}

/** "running, pid 123, …", "not installed", "installed, not loaded …" (+ a pre-Dull LaunchAgent's note). */
export function serviceLine(): string {
  if (isMac) return agentLine();
  const s = isWindows ? taskState() : unitState();
  return typeof s === "string" && s !== "not installed" ? s : serviceSummary(s as ServiceState | "not installed");
}

/** `status`: whether the service updates itself: "on (<kind> <name>)" or "off (<why>)". */
export function selfUpdateLine(autoUpdate: boolean): string {
  const name = installedService();
  const off = selfUpdateOff({ service: name, checkout: SERVER_CHECKOUT, autoUpdate, elsewhere: ROOT_PROBLEM });
  return off ? `off (${off})` : `on (${SERVICE_KIND} ${name})`;
}

/** After `update` in a terminal: the installed service runs the new code (or says how to restart by hand). */
export async function restartInstalled(out: Out): Promise<boolean> {
  const name = installedService();
  if (!name) {
    out.log(RESTART_HINT);
    return true;
  }
  if (isMac) return restartAgent(name, out);
  if (isWindows) {
    const r = endTaskRunner(false);
    out.log(/ended/.test(r.out) ? `Ended the runner: its scheduled task starts the new code in about 10 s.` : `The runner wasn't running: it starts at the next logon (or run dull-runner service install).`);
    return true;
  }
  const r = systemctl("restart", name);
  if (!r.ok) out.error(`systemctl --user restart ${name} failed: ${r.out}`);
  else out.log("Restarted the runner service.");
  return r.ok;
}

/**
 * The self-update's restart, inside the service `name`: this process ends and its service starts the new code (systemd
 * Restart=, the scheduled task's loop, launchd's KeepAlive after ThrottleInterval). macOS first refreshes the plist
 * (launchd reads it at the next load). Never launchctl from inside its own job (d-0136): bootout ends this process before
 * its bootstrap and leaves the agent unloaded until someone runs `service install`.
 */
export async function restartForUpdate(name: string, out: Out): Promise<never> {
  if (isMac) {
    try {
      if (await refreshPlist(name, out)) out.log("Updated the LaunchAgent's PATH (launchd uses it from the service's next load).");
    } catch (e) {
      out.error(`Couldn't refresh the LaunchAgent's plist (${errText(e)}); restarting on the new code anyway.`);
    }
  }
  out.log(`Exiting: the ${SERVICE_KIND} ${name} starts the new code.`);
  process.exit(0);
}

export async function service(sub: string | undefined): Promise<number> {
  if (sub !== "install" && sub !== "uninstall" && sub !== "status") {
    console.error("Usage: dull-runner service install|uninstall|status");
    return 2;
  }
  if (sub === "status") {
    console.log(`Service:   ${serviceLine()} (${SERVICE_KIND} ${OWN_NAME})`);
    return 0;
  }
  // From inside the runner's own service (an agent on this machine), replacing or removing it would end it first.
  if (RUNNING_SERVICE) {
    console.error(`This runs inside the runner's service, which \`service ${sub}\` restarts: run it in a terminal.`);
    return 1;
  }
  if (sub === "install" && ROOT_PROBLEM) {
    console.error(`Not installed: ${ROOT_PROBLEM}.`);
    return 1;
  }
  if (sub === "uninstall") return isMac ? uninstallAgent() : isWindows ? uninstallTask() : uninstallUnit();
  const code = await (isMac ? installAgent() : isWindows ? installTask() : installUnit());
  if (code === 0) {
    await sleep(1000);
    console.log(`Service: ${serviceLine()}`);
  }
  return code;
}
