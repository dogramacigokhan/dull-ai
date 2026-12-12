// Pure helpers of the runner's ops commands (setup, init, update, service, login): the runner's names per profile (home,
// install folder, command, service), arg parsing, bundle validation, the self-update decision, the service definitions
// (macOS LaunchAgent plist, Linux systemd user unit, Windows scheduled task) and their status parsers, the command
// wrapper, the SDK's CLI binary. No effects (ops.ts and service.ts have them); the server's tests import it. Pre-Dull
// installs: legacy.ts.
import path from "node:path";
import { isBundlePath, type RunnerBundle, type RunnerUpdateState, type RunnerVersionInfo } from "../../shared/runner.ts";

// ---------- names ----------
/** The runner's home folder (~/<this>) and the env var that overrides it (legacy.ts picks the home). */
export const HOME_DIR = ".dull-runner";
export const HOME_ENV = "DULL_RUNNER_HOME";
/** The LaunchAgent's label and its logs folder (~/Library/Logs/<this>). */
export const SERVICE_LABEL = "com.dull.runner";
export const LOGS_DIR = "dull-runner";
/** A profile (one runner per server on one computer): `--profile <name>` on any command, else this env var. */
export const PROFILE_ENV = "DULL_RUNNER_PROFILE";
export const PROFILE_RE = /^[a-z0-9-]{1,20}$/;
/** Set by the runner's systemd unit and scheduled task to their name: it runs as its service (it may update itself). */
export const SERVICE_ENV = "DULL_RUNNER_SERVICE";

/**
 * `--profile <name>` / `--profile=<name>` anywhere in the args (taken out of them), else DULL_RUNNER_PROFILE; null = the
 * default runner. Throws on a bad name.
 */
export function pickProfile(args: string[], env: Record<string, string | undefined>): { profile: string | null; args: string[] } {
  let given: string | undefined;
  const rest: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === "--profile") given = args[++i] ?? "";
    else if (a.startsWith("--profile=")) given = a.slice("--profile=".length);
    else rest.push(a);
  }
  if (given !== undefined && !given.trim()) throw new Error("--profile needs a name.");
  const name = (given ?? env[PROFILE_ENV] ?? "").trim();
  if (!name) return { profile: null, args: rest };
  if (!PROFILE_RE.test(name)) throw new Error(`A profile name is 1 to 20 lowercase letters, digits or hyphens: ${JSON.stringify(name)}.`);
  return { profile: name, args: rest };
}

/** The runner's names for a profile; no profile = the names every install had before profiles. */
export interface RunnerNames {
  profile: string | null;
  /** ~/<home>: config.json, creds/token, state.json. */
  home: string;
  /** ~/<install>: where the installer writes the code. */
  install: string;
  /** The command on PATH (~/.local/bin/<wrapper>, Windows: <wrapper>.cmd). */
  wrapper: string;
  /** macOS LaunchAgent label. */
  label: string;
  /** macOS logs folder (~/Library/Logs/<logs>). */
  logs: string;
  /** Linux systemd user unit (<unit>.service). */
  unit: string;
  /** Windows scheduled task. */
  task: string;
}
export function runnerNames(profile: string | null): RunnerNames {
  const dash = profile ? `-${profile}` : "";
  return {
    profile, home: `${HOME_DIR}${dash}`, install: `dull-runner${dash}`, wrapper: `dull-runner${dash}`,
    label: profile ? `${SERVICE_LABEL}.${profile}` : SERVICE_LABEL, logs: `${LOGS_DIR}${dash}`, unit: `dull-runner${dash}`,
    task: profile ? `Dull Runner (${profile})` : "Dull Runner",
  };
}

/** The service's name on a platform: the LaunchAgent label, the systemd unit or the scheduled task. */
export const serviceNameOn = (platform: string, n: RunnerNames) => (platform === "darwin" ? n.label : platform === "win32" ? n.task : n.unit);

/**
 * The service this process runs as (one of `names`), or null: the systemd unit and the scheduled task set DULL_RUNNER_SERVICE;
 * launchd sets XPC_SERVICE_NAME to the job's label (LaunchAgents written before DULL_RUNNER_SERVICE existed have only that).
 */
export function runningService(env: Record<string, string | undefined>, platform: string, names: readonly string[]): string | null {
  const own = env[SERVICE_ENV];
  if (own && names.includes(own)) return own;
  const xpc = env.XPC_SERVICE_NAME;
  return platform === "darwin" && xpc && names.includes(xpc) ? xpc : null;
}

// ---------- init ----------
export interface InitArgs {
  name: string;
  urls: string[];
  roots: string[];
  force: boolean;
}

/**
 * `init --name <n> --url <u> [--url <u2>] [--root <dir> …] [--force]` (also --flag=value); no --root = `defaultRoot`
 * (~/Projects) when given. Throws on bad input.
 */
export function parseInitArgs(args: string[], isAbsolute: (p: string) => boolean = path.isAbsolute, defaultRoot?: string): InitArgs {
  let name = "";
  const urls: string[] = [];
  const roots: string[] = [];
  let force = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    const eq = arg.indexOf("=");
    const flag = arg.startsWith("--") && eq > 0 ? arg.slice(0, eq) : arg;
    if (flag === "--force") { force = true; continue; }
    if (flag !== "--name" && flag !== "--url" && flag !== "--root") throw new Error(`Unknown argument: ${arg}`);
    const value = (eq > 0 && arg.startsWith("--") ? arg.slice(eq + 1) : args[++i])?.trim();
    if (!value) throw new Error(`${flag} needs a value.`);
    if (flag === "--name") name = value;
    else if (flag === "--url") urls.push(serverUrl(value));
    else {
      if (!isAbsolute(value)) throw new Error(`--root must be an absolute folder: ${value}`);
      roots.push(value.replace(/[\\/]+$/, "") || value);
    }
  }
  if (!name) throw new Error("--name is required (shown in the app, e.g. Mac).");
  if (!urls.length) throw new Error("At least one --url is required (e.g. http://192.0.2.245:4280).");
  if (!roots.length && defaultRoot) roots.push(defaultRoot);
  if (!roots.length) throw new Error("At least one --root is required (the folder holding this machine's projects).");
  return { name, urls: [...new Set(urls)], roots: [...new Set(roots)], force };
}

/** An http(s) base URL without trailing slashes. */
function serverUrl(raw: string): string {
  let u: URL;
  try { u = new URL(raw); } catch { throw new Error(`Not a URL: ${raw}`); }
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error(`Only http(s) URLs: ${raw}`);
  return raw.replace(/\/+$/, "");
}

// ---------- update ----------
/** `update [--force] [--into <dir>]`. */
export function parseUpdateArgs(args: string[]): { force: boolean; into: string | null } {
  let force = false;
  let into: string | null = null;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--force") force = true;
    else if (args[i] === "--into" && args[i + 1]?.trim()) into = args[++i]!.trim();
    else throw new Error(args[i] === "--into" ? "--into needs a folder." : `Unknown argument: ${args[i]}`);
  }
  return { force, into };
}

/** Required files of a bundle (without them it isn't a runner). */
export const BUNDLE_REQUIRED = ["runner/package.json", "runner/src/main.ts"] as const;

/** A fetched bundle, checked before anything is written. Throws with the first problem. */
export function validateBundle(raw: unknown): RunnerBundle {
  const b = raw as Partial<RunnerBundle> | null;
  if (!b || typeof b !== "object") throw new Error("Bundle: not a JSON object.");
  if (typeof b.version !== "string" || !b.version.trim()) throw new Error("Bundle: no version.");
  if (typeof b.protocol !== "number" || !Number.isInteger(b.protocol)) throw new Error("Bundle: no protocol.");
  if (!b.files || typeof b.files !== "object" || Array.isArray(b.files)) throw new Error("Bundle: no files.");
  for (const [rel, text] of Object.entries(b.files)) {
    if (!isBundlePath(rel)) throw new Error(`Bundle: refused path ${JSON.stringify(rel)}.`);
    if (typeof text !== "string") throw new Error(`Bundle: ${rel} is not text.`);
  }
  for (const rel of BUNDLE_REQUIRED) if (!(rel in b.files)) throw new Error(`Bundle: ${rel} is missing.`);
  return { version: b.version, protocol: b.protocol, files: b.files };
}

/** RUNNER_PROTOCOL as written in a shared/runner.ts (the installed one), or null. */
export function protocolOf(sharedRunnerTs: string | null): number | null {
  const m = sharedRunnerTs?.match(/export const RUNNER_PROTOCOL\s*=\s*(\d+)/);
  return m ? Number(m[1]) : null;
}

/** The package files whose change means `bun install`. */
export const PACKAGE_FILES = ["runner/package.json", "runner/bun.lock"] as const;

// ---------- self-update (d-0084; run.ts decides, ops.ts selfUpdate does it) ----------
/** No new self-update attempt for the same target version within this long (anti-loop). */
export const UPDATE_RETRY_MS = 30 * 60_000;
const MANUAL = "update with `dull-runner update` in Terminal";

/**
 * Why this runner can't update itself, or null: it must run from its install root (not a Dull server checkout, the e2e's
 * runner; for a profile, that profile's own install folder: `elsewhere` names the problem), as its service (`service`: the
 * one it runs under, or for `status` the installed one; a LaunchAgent, systemd user unit or scheduled task), and
 * config.json `autoUpdate` isn't false.
 */
export function selfUpdateOff(o: { service: string | null; checkout: boolean; autoUpdate: boolean; elsewhere?: string | null }): string | null {
  if (o.checkout) return "it runs from a Dull server checkout, which updates with git";
  if (o.elsewhere) return o.elsewhere;
  if (!o.service) return `not running as its service: ${MANUAL}, or install the service with \`dull-runner service install\``;
  if (!o.autoUpdate) return `"autoUpdate" is false in config.json: ${MANUAL}`;
  return null;
}

/**
 * A profile's runner runs from that profile's install folder (`expected`), or it would update another install's code
 * (and the two servers would flip it between their versions). The problem, or null. No profile: any folder (older installs).
 */
export function profileRootProblem(o: { profile: string | null; root: string; expected: string; checkout: boolean; same: (a: string, b: string) => boolean }): string | null {
  if (!o.profile || o.checkout || o.same(o.root, o.expected)) return null;
  return `profile ${o.profile} runs from ${o.root}, not its own install folder ${o.expected}: install it there with its installer (?profile=${o.profile})`;
}

/** "2 task sessions and 1 script". */
const busyList = (b: { sessions: number; scripts: number }) =>
  ([[b.sessions, "task session"], [b.scripts, "script"]] as const).filter(([n]) => n).map(([n, what]) => `${n} ${what}${n === 1 ? "" : "s"}`).join(" and ");

export interface UpdateAttempt {
  from: string;
  to: string;
  /** ISO time. */
  at: string;
  /** Why it failed (none: it went or is going). */
  error?: string;
}

export interface UpdateInput {
  /** The server's bundle (RUNNER_VERSION_PATH). */
  offered: RunnerVersionInfo;
  /** This running process's VERSION and RUNNER_PROTOCOL (not the disk's). */
  running: RunnerVersionInfo;
  /** selfUpdateOff for this process (null = it may update itself). */
  off: string | null;
  busy: { sessions: number; scripts: number };
  /** An `update` frame's now: don't wait for the sessions and scripts. */
  now: boolean;
  /** state.json's last attempt. */
  last: UpdateAttempt | null;
  nowMs: number;
}

/** Whether to update now (go: close the connection and update between connections), and the update_status to report. */
export function decideUpdate(i: UpdateInput): { state: RunnerUpdateState; detail: string; go: boolean } {
  const { offered, running } = i;
  const say = (state: RunnerUpdateState, detail: string, go = false) => ({ state, detail, go });
  if (offered.version === running.version && offered.protocol === running.protocol)
    return say("current", `Already on ${running.version} (protocol ${running.protocol}), the server's version.`);
  const target = `${running.version} → ${offered.version}${offered.protocol === running.protocol ? "" : ` (protocol ${running.protocol} → ${offered.protocol})`}`;
  if (i.off) return say("off", `Can't update ${target} by itself: ${i.off}.`);
  const ago = i.last ? i.nowMs - Date.parse(i.last.at) : NaN;
  if (i.last?.to === offered.version && ago >= 0 && ago < UPDATE_RETRY_MS) {
    const why = i.last.error ? `it failed: ${i.last.error}` : `it came back on ${running.version}`;
    const mins = (ms: number) => Math.max(1, Math.ceil(ms / 60_000));
    return say("failed", `Tried ${target} ${ago < 60_000 ? "just now" : `${mins(ago)} min ago`} and ${why}. It tries again in ${mins(UPDATE_RETRY_MS - ago)} min, or ${MANUAL}.`);
  }
  const n = i.busy.sessions + i.busy.scripts;
  if (n && !i.now) return say("waiting", `Update ${target}: ${busyList(i.busy)} ${n === 1 ? "runs: it updates once it ends" : "run: it updates once they end"}.`);
  const ends = n ? `; ends ${busyList(i.busy)} (${n === 1 ? "its task resumes" : "their tasks resume"} after)` : "";
  return say("updating", `Updating ${target}: closing the connection${ends}.`, true);
}

// ---------- service (macOS LaunchAgent) ----------
/**
 * launchd's PATH for the runner when the login shell's couldn't be read (`service install` writes the login shell's PATH
 * into the plist; the runner reads the full login env again at every start).
 */
export const SERVICE_PATH = "/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin";

export interface PlistInput {
  /** SERVICE_LABEL (a pre-Dull LaunchAgent keeps its own: legacy.ts). */
  label: string;
  /** The runtime binary (bun). */
  bin: string;
  /** Absolute path of runner/src/main.ts. */
  main: string;
  /** The folder holding runner/ (WorkingDirectory). */
  root: string;
  /** ~/Library/Logs/dull-runner (absolute). */
  logs: string;
  /** The user's home (HOME). */
  home: string;
  /** The home when an env var set it at install time (written as DULL_RUNNER_HOME). */
  runnerHome?: string;
  /** PATH (the login shell's), else SERVICE_PATH. */
  path?: string;
  /** The runner's profile (written as DULL_RUNNER_PROFILE); none = the default runner. */
  profile?: string | null;
}

export const xmlEscape = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");

/** The LaunchAgent: `bun main.ts run` at login, restarted when it exits (not faster than every 10 s), logs to files. */
export function buildPlist(p: PlistInput): string {
  const str = (s: string) => `<string>${xmlEscape(s)}</string>`;
  const env: [string, string][] = [["HOME", p.home], ["PATH", p.path?.trim() || SERVICE_PATH]];
  if (p.runnerHome) env.push([HOME_ENV, p.runnerHome]);
  if (p.profile) env.push([PROFILE_ENV, p.profile]);
  const lines = [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">`,
    `<plist version="1.0">`,
    `<dict>`,
    `  <key>Label</key>`, `  ${str(p.label)}`,
    `  <key>ProgramArguments</key>`, `  <array>`, ...[p.bin, p.main, "run"].map((a) => `    ${str(a)}`), `  </array>`,
    `  <key>WorkingDirectory</key>`, `  ${str(p.root)}`,
    `  <key>EnvironmentVariables</key>`, `  <dict>`, ...env.flatMap(([k, v]) => [`    <key>${xmlEscape(k)}</key>`, `    ${str(v)}`]), `  </dict>`,
    `  <key>RunAtLoad</key>`, `  <true/>`,
    `  <key>KeepAlive</key>`, `  <true/>`,
    `  <key>ThrottleInterval</key>`, `  <integer>10</integer>`,
    `  <key>StandardOutPath</key>`, `  ${str(`${p.logs}/out.log`)}`,
    `  <key>StandardErrorPath</key>`, `  ${str(`${p.logs}/err.log`)}`,
    `</dict>`,
    `</plist>`,
  ];
  return `${lines.join("\n")}\n`;
}

export interface ServiceState {
  /** launchd's state, e.g. "running", "not running". */
  state: string | null;
  pid: number | null;
  /** e.g. "0", "1", "(never exited)", "78: EX_CONFIG". */
  lastExit: string | null;
}

/** The top-level fields of `launchctl print gui/<uid>/<label>` (nested blocks skipped: they repeat key names). */
export function parseLaunchctlPrint(text: string): ServiceState {
  const top = new Map<string, string>();
  let depth = 0;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === "}") { depth = Math.max(0, depth - 1); continue; }
    const m = line.match(/^([^=]+?)\s*=\s*(.*)$/);
    if (m && depth === 1 && !top.has(m[1]!)) top.set(m[1]!, m[2]!.replace(/\s*\{$/, ""));
    if (line.endsWith("{")) depth++;
  }
  const pid = Number(top.get("pid"));
  return { state: top.get("state") || null, pid: Number.isInteger(pid) && pid > 0 ? pid : null, lastExit: top.get("last exit code") || null };
}

/** One line for `status` / `service status`. */
export function serviceSummary(s: ServiceState | "not installed" | "not loaded"): string {
  if (typeof s === "string") return s === "not loaded" ? "installed, not loaded (run: dull-runner service install)" : "not installed";
  const parts = [s.state ?? "unknown"];
  if (s.pid) parts.push(`pid ${s.pid}`);
  if (s.lastExit) parts.push(`last exit code ${s.lastExit}`);
  return parts.join(", ");
}

// ---------- service (Linux systemd user unit, Windows scheduled task) ----------
/** What the systemd unit and the scheduled task run (the LaunchAgent has PlistInput). */
export interface ServiceInput {
  /** The service's name (unit or task), written as DULL_RUNNER_SERVICE: the runner then knows it may update itself. */
  name: string;
  /** The runtime binary (bun). */
  bin: string;
  /** Absolute path of runner/src/main.ts. */
  main: string;
  /** The folder holding runner/ (working directory). */
  root: string;
  profile: string | null;
  /** The home when an env var set it at install time (written as DULL_RUNNER_HOME). */
  runnerHome?: string;
  /** PATH (the login shell's; systemd only). */
  path?: string;
}

const serviceEnv = (u: ServiceInput): [string, string][] => [
  [SERVICE_ENV, u.name],
  ...(u.profile ? [[PROFILE_ENV, u.profile] as [string, string]] : []),
  ...(u.runnerHome ? [[HOME_ENV, u.runnerHome] as [string, string]] : []),
];

const noLineBreak = (s: string) => {
  if (/[\r\n]/.test(s)) throw new Error(`A line break can't go in a service definition: ${JSON.stringify(s)}`);
  return s;
};

/** A systemd unit value: double-quoted with \ and " escaped and % doubled (specifiers); `exec` doubles $ too (ExecStart expands variables). */
export function systemdQuote(s: string, exec = false): string {
  const v = noLineBreak(s).replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/%/g, "%%");
  return `"${exec ? v.replace(/\$/g, "$$$$") : v}"`;
}

/** The systemd user unit: `bun main.ts run` at login (at boot with lingering), started again 10 s after it exits (a self-update exits). */
export function buildSystemdUnit(u: ServiceInput): string {
  const env = [...serviceEnv(u), ...(u.path?.trim() ? [["PATH", u.path.trim()] as [string, string]] : [])];
  return [
    "[Unit]",
    `Description=Dull runner${u.profile ? ` (${u.profile})` : ""}`,
    "",
    "[Service]",
    "Type=simple",
    `WorkingDirectory=${noLineBreak(u.root).replace(/%/g, "%%")}`,
    ...env.map(([k, v]) => `Environment=${systemdQuote(`${k}=${v}`)}`),
    `ExecStart=${systemdQuote(u.bin, true)} ${systemdQuote(u.main, true)} run`,
    "Restart=always",
    "RestartSec=10",
    "",
    "[Install]",
    "WantedBy=default.target",
    "",
  ].join("\n");
}

/** `systemctl --user show <unit> -p LoadState,ActiveState,SubState,MainPID,ExecMainStatus` as a status. */
export function parseSystemctlShow(text: string): ServiceState | "not installed" {
  const kv = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^(\w+)=(.*)$/);
    if (m) kv.set(m[1]!, m[2]!.trim());
  }
  if (!kv.size || kv.get("LoadState") === "not-found") return "not installed";
  const active = kv.get("ActiveState") || null;
  const sub = kv.get("SubState");
  const pid = Number(kv.get("MainPID"));
  return {
    state: active && sub && sub !== active ? `${active} (${sub})` : active,
    pid: Number.isInteger(pid) && pid > 0 ? pid : null,
    lastExit: active !== "active" ? kv.get("ExecMainStatus") || null : null,
  };
}

/** A PowerShell single-quoted string. */
export const psQuote = (s: string) => `'${s.replace(/'/g, "''")}'`;
const noDoubleQuote = (...paths: string[]) => {
  for (const p of paths) if (p.includes('"')) throw new Error(`A path with a double quote: ${p}`);
};

export interface TaskInput extends ServiceInput {
  /** The runner's log file (appended). */
  log: string;
  /** Where the loop writes the runner's process id (its cmd.exe). */
  pidFile: string;
}

/**
 * The scheduled task's script (<home>/service.ps1, run hidden by powershell.exe at logon): starts the runner with its log
 * appended, and starts it again 10 s after it exits (a self-update exits so the new code starts); the process id goes in
 * `pidFile` so update, install and uninstall can end that runner (an update ends only the runner: the loop starts it again).
 */
export function buildTaskScript(t: TaskInput): string {
  noDoubleQuote(t.bin, t.main, t.log);
  const cmd = `/d /s /c ""${t.bin}" "${t.main}" run >> "${t.log}" 2>&1"`;
  return [
    "# Dull runner service (written by `dull-runner service install`; the scheduled task runs it hidden at logon).",
    "# Starts the runner and starts it again 10 s after it exits: a self-update exits so the new code starts.",
    ...serviceEnv(t).map(([k, v]) => `$env:${k} = ${psQuote(v)}`),
    "while ($true) {",
    `  $p = Start-Process -FilePath $env:ComSpec -ArgumentList ${psQuote(cmd)} -WorkingDirectory ${psQuote(t.root)} -NoNewWindow -PassThru`,
    `  Set-Content -LiteralPath ${psQuote(t.pidFile)} -Value $p.Id`,
    "  $p.WaitForExit()",
    "  Start-Sleep -Seconds 10",
    "}",
    "",
  ].join("\r\n");
}

/** PowerShell: registers the task (at logon, hidden, restarted on failure) that runs `script`, and starts it. */
export function taskRegisterScript(t: { task: string; script: string; root: string }): string {
  noDoubleQuote(t.script);
  const args = `-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "${t.script}"`;
  return [
    "$ErrorActionPreference = 'Stop'",
    `$action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument ${psQuote(args)} -WorkingDirectory ${psQuote(t.root)}`,
    "$trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME",
    "$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) " +
      "-RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -StartWhenAvailable -MultipleInstances IgnoreNew",
    `Register-ScheduledTask -TaskName ${psQuote(t.task)} -Action $action -Trigger $trigger -Settings $settings -Description 'Dull runner' -Force | Out-Null`,
    `Start-ScheduledTask -TaskName ${psQuote(t.task)}`,
  ].join("\n");
}

/** PowerShell lines: $id = the process id in `pidFile`, $alive = that process is this install's runner (its command line names `main`). */
const taskRunnerAlive = (pidFile: string, main: string) => [
  `$id = Get-Content -LiteralPath ${psQuote(pidFile)} | Select-Object -First 1`,
  "$alive = $false",
  `if ($id) { $c = Get-CimInstance Win32_Process -Filter "ProcessId = $([int]$id)"; $alive = [bool]($c -and $c.CommandLine -and $c.CommandLine.Contains(${psQuote(main)})) }`,
];

/**
 * PowerShell: ends the task's runner (its process tree; only when the recorded process is this install's runner). With
 * `stopTask` the task's loop stops first (install, uninstall); without it the loop starts the runner again (update).
 */
export function taskStopScript(t: { task: string; pidFile: string; main: string; stopTask: boolean }): string {
  return [
    "$ErrorActionPreference = 'SilentlyContinue'",
    ...(t.stopTask ? [`Stop-ScheduledTask -TaskName ${psQuote(t.task)}`] : []),
    ...taskRunnerAlive(t.pidFile, t.main),
    "if ($alive) { taskkill.exe /PID ([int]$id) /T /F | Out-Null; 'ended' }",
  ].join("\n");
}

/** PowerShell: unregisters the task (after taskStopScript with stopTask). */
export const taskRemoveScript = (task: string) =>
  `$ErrorActionPreference = 'SilentlyContinue'\nUnregister-ScheduledTask -TaskName ${psQuote(task)} -Confirm:$false`;

/** PowerShell that prints "none", or "<task state>|<runner alive: True/False>|<pid>". */
export function taskQueryScript(t: { task: string; pidFile: string; main: string }): string {
  return [
    "$ErrorActionPreference = 'SilentlyContinue'",
    `$t = Get-ScheduledTask -TaskName ${psQuote(t.task)}`,
    "if (-not $t) { 'none'; return }",
    ...taskRunnerAlive(t.pidFile, t.main),
    "'{0}|{1}|{2}' -f $t.State, $alive, $id",
  ].join("\n");
}

/** taskQueryScript's answer as a status. */
export function parseTaskQuery(text: string): ServiceState | "not installed" {
  const line = text.trim().split(/\r?\n/).at(-1)?.trim() ?? "";
  if (!line || line === "none") return "not installed";
  const [task = "", alive, id] = line.split("|");
  const pid = Number(id);
  if (alive === "True") return { state: "running", pid: Number.isInteger(pid) && pid > 0 ? pid : null, lastExit: null };
  const state = task === "Running" ? "starting (the task runs, the runner isn't up yet)" : `not running (task ${task.toLowerCase() || "unknown"})`;
  return { state, pid: null, lastExit: null };
}

// ---------- setup (the installer's last step) ----------
/** A POSIX shell single-quoted string. */
export const shQuote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/** `setup --url <server url> [--name <name>]` (also --flag=value). */
export function parseSetupArgs(args: string[]): { url: string; name: string | null } {
  let url = "";
  let name: string | null = null;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    const eq = arg.indexOf("=");
    const flag = arg.startsWith("--") && eq > 0 ? arg.slice(0, eq) : arg;
    if (flag !== "--url" && flag !== "--name") throw new Error(`Unknown argument: ${arg}`);
    const value = (eq > 0 && arg.startsWith("--") ? arg.slice(eq + 1) : args[++i])?.trim();
    if (!value) throw new Error(`${flag} needs a value.`);
    if (flag === "--url") url = serverUrl(value);
    else name = value;
  }
  if (!url) throw new Error("--url is required (the server's address, e.g. http://192.0.2.245:4280).");
  return { url, name };
}

/** The machine's name in the app by default: the host name without ".local". */
export const defaultName = (hostname: string) => hostname.trim().replace(/\.local$/i, "") || "Runner";

/** The command on PATH: an sh script (~/.local/bin/dull-runner[-<profile>]), or on Windows a .cmd (%USERPROFILE%\.local\bin). */
export function buildWrapper(o: { windows: boolean; bin: string; main: string; profile: string | null }): string {
  const note = "Dull runner command (written by its installer: run the installer again to update or repair it).";
  if (o.windows) {
    noDoubleQuote(o.bin, o.main);
    const bat = (s: string) => s.replace(/%/g, "%%");
    return ["@echo off", `rem ${note}`, "setlocal", `set "${PROFILE_ENV}=${o.profile ?? ""}"`, `"${bat(o.bin)}" "${bat(o.main)}" %*`, ""].join("\r\n");
  }
  return [
    "#!/bin/sh", `# ${note}`, o.profile ? `export ${PROFILE_ENV}=${shQuote(o.profile)}` : `unset ${PROFILE_ENV}`,
    `exec ${shQuote(o.bin)} ${shQuote(o.main)} "$@"`, "",
  ].join("\n");
}

/** `dir` is one of PATH's folders (Windows: any case, either slash, a trailing one). */
export function onPath(dir: string, pathEnv: string | undefined, windows: boolean): boolean {
  const norm = (p: string) => (windows ? p.replace(/\//g, "\\").replace(/\\+$/, "").toLowerCase() : p.replace(/\/+$/, ""));
  return (pathEnv ?? "").split(windows ? ";" : ":").some((p) => !!p.trim() && norm(p.trim()) === norm(dir));
}

// ---------- login ----------
/**
 * The Claude Code CLI bundled with the SDK, as package-relative specifiers to resolve from the runner's node_modules, in
 * the SDK's own order (linux: glibc first, musl first on a musl system).
 */
export function sdkBinaryCandidates(platform: string, arch: string, musl = false): string[] {
  const pkg = "@anthropic-ai/claude-agent-sdk";
  const exe = platform === "win32" ? "claude.exe" : "claude";
  const names = platform === "linux"
    ? (musl ? [`${pkg}-linux-${arch}-musl`, `${pkg}-linux-${arch}`] : [`${pkg}-linux-${arch}`, `${pkg}-linux-${arch}-musl`])
    : [`${pkg}-${platform}-${arch}`];
  return names.map((n) => `${n}/${exe}`);
}
