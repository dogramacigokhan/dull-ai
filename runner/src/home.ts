// The runner's profile (`--profile <name>` or DULL_RUNNER_PROFILE: one runner per server on one computer; none = the default
// runner) and its home: DULL_RUNNER_HOME ?? ~/.dull-runner[-<profile>] (a pre-Dull install's: legacy.ts). config.json { name, urls,
// roots, credsDir, passEnv, env }, creds/token (0600 in a 0700 folder: only the owner's user reads it, and the guard keeps
// every agent out of creds/), state.json (last connection, last self-update attempt). config.json may add "autoUpdate"
// (default true). Also <install root>/data/{guard,capabilities}.json for the global Claude Code hook.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { scrubEnv } from "../../scripts/creds-guard.mjs";
import type { RunnerCap, RunnerGuard } from "../../shared/runner.ts";
import { pickProfile, runnerNames, type UpdateAttempt } from "./install.ts";
import { pickHome } from "./legacy.ts";
import { envOverrides, expandHome } from "./pure.ts";

const picked = (() => {
  try { return pickProfile(process.argv.slice(2), process.env); } catch (e) { console.error((e as Error).message); process.exit(2); }
})();
/** This runner's profile, or null (the default runner). */
export const PROFILE = picked.profile;
/** The command line without `--profile <name>`. */
export const ARGS = picked.args;
/** The profile's names: home, install folder, command, service. */
export const NAMES = runnerNames(PROFILE);
const homePick = pickHome(process.env, os.homedir(), fs.existsSync, PROFILE);
export const HOME = path.resolve(homePick.dir);
/** HOME came from an env var (`service install` writes it into the plist). */
export const HOME_FROM_ENV = homePick.fromEnv;
/** "<HOME>" or "<HOME> (why)": the home in run's and status's logs. */
export const HOME_LINE = homePick.note ? `${HOME} (${homePick.note})` : HOME;
export const CONFIG_FILE = path.join(HOME, "config.json");
const CREDS_DIR = path.join(HOME, "creds");
const TOKEN_FILE = path.join(CREDS_DIR, "token");
const STATE_FILE = path.join(HOME, "state.json");

export const VERSION: string = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
/** The folder holding runner/ (and shared/, scripts/): where `update` writes the bundle. */
export const INSTALL_ROOT = path.resolve(import.meta.dirname, "../..");
/** A runner started from a Dull server checkout (the e2e): it never updates itself and never writes the hook's data/. */
export const SERVER_CHECKOUT = fs.existsSync(path.join(INSTALL_ROOT, "server"));

export interface Config {
  /** Shown in the app, e.g. "Mac". */
  name: string;
  /** The server's base URLs, tried in order (LAN first, then a VPN, e.g. Twingate or Tailscale). */
  urls: string[];
  /** Folders tasks may run in (a project's folder must be inside one). */
  roots: string[];
  /** This machine's credentials folder, absolute (config "credsDir", default ~/creds): protected, named in prompts. */
  credsDir: string;
  /** Secret-looking env names this machine's owner lets through to agents and scripts (config "passEnv"). */
  passEnv: string[];
  /** Explicit non-secret env overrides (config "env"), applied after the login shell's env. */
  env: Record<string, string>;
  /** config "env" names refused (not a plain name, not a string, or secret-looking). */
  envRefused: string[];
  /** config "autoUpdate" (default true): its LaunchAgent updates itself from the server's bundle (run.ts). */
  autoUpdate: boolean;
}
/** config.json as written by `init` (credsDir may start with ~). */
export interface ConfigFile {
  name: string;
  urls: string[];
  roots: string[];
  credsDir: string;
  passEnv: string[];
  env: Record<string, string>;
  autoUpdate?: boolean;
}
export const DEFAULT_CREDS_DIR = "~/creds";

/** A secret-looking env name: one the guard's scrubEnv strips. */
export const secretEnvName = (name: string) => !(name in scrubEnv({ [name]: "x" }));
const slashes = (p: string) => (process.platform === "win32" ? p.replace(/\\/g, "/") : p);

export function readConfig(): Config {
  let raw: any;
  try { raw = JSON.parse(fs.readFileSync(CONFIG_FILE, "utf8")); }
  catch { throw new Error(`No config: create ${CONFIG_FILE} with { "name": "Mac", "urls": ["http://<server>:4280"], "roots": ["<projects folder>"] } (or run init).`); }
  const list = (v: unknown) => (Array.isArray(v) ? v.map((x) => String(x).trim()).filter(Boolean) : []);
  const creds = slashes(expandHome(typeof raw?.credsDir === "string" && raw.credsDir.trim() ? raw.credsDir.trim() : DEFAULT_CREDS_DIR, os.homedir()));
  const { env, refused } = envOverrides(raw?.env, secretEnvName);
  const cfg = {
    name: String(raw?.name ?? "").trim() || os.hostname(), urls: list(raw?.urls).map((u) => u.replace(/\/+$/, "")), roots: list(raw?.roots),
    credsDir: creds.replace(/[\\/]+$/, "") || creds, passEnv: list(raw?.passEnv), env, envRefused: refused,
    autoUpdate: raw?.autoUpdate !== false,
  };
  if (!cfg.urls.length) throw new Error(`${CONFIG_FILE}: "urls" needs at least one server URL.`);
  if (!cfg.roots.length) throw new Error(`${CONFIG_FILE}: "roots" needs at least one folder.`);
  if (!path.isAbsolute(cfg.credsDir)) throw new Error(`${CONFIG_FILE}: "credsDir" must be an absolute folder (or start with ~/).`);
  return cfg;
}

/** `init`: config.json (not secret) in the home folder (0700). */
export function writeConfig(cfg: ConfigFile) {
  fs.mkdirSync(HOME, { recursive: true, mode: 0o700 });
  fs.chmodSync(HOME, 0o700);
  const tmp = `${CONFIG_FILE}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(cfg, null, 2)}\n`);
  fs.renameSync(tmp, CONFIG_FILE);
}

/** The token from pairing, or null. Never printed or logged. */
export function readToken(): string | null {
  try { return fs.readFileSync(TOKEN_FILE, "utf8").trim() || null; } catch { return null; }
}
export function writeToken(token: string) {
  fs.mkdirSync(CREDS_DIR, { recursive: true, mode: 0o700 });
  fs.chmodSync(CREDS_DIR, 0o700);
  const tmp = `${TOKEN_FILE}.tmp`;
  fs.writeFileSync(tmp, token, { mode: 0o600 });
  fs.chmodSync(tmp, 0o600);
  fs.renameSync(tmp, TOKEN_FILE);
}

export interface State {
  machineId?: string; name?: string; pairedAt?: string; lastConnectedAt?: string; lastUrl?: string; lastError?: string; lastErrorAt?: string;
  /** The last self-update attempt (the anti-loop of install.ts decideUpdate). */
  update?: UpdateAttempt;
}
export function readState(): State {
  try { return JSON.parse(fs.readFileSync(STATE_FILE, "utf8")); } catch { return {}; }
}
export function writeState(patch: State) {
  try {
    fs.mkdirSync(HOME, { recursive: true });
    fs.writeFileSync(STATE_FILE, JSON.stringify({ ...readState(), ...patch }, null, 2));
  } catch { /* status info only */ }
}

/** "macOS 15.1 (arm64)", "Windows 11 Pro (x64)". */
export function osLine(): string {
  if (process.platform === "darwin") {
    try { return `macOS ${execFileSync("sw_vers", ["-productVersion"], { encoding: "utf8" }).trim()} (${os.arch()})`; } catch { /* fall through */ }
  }
  return `${os.version()} (${os.arch()})`;
}

export const log = (text: string) => console.log(`${new Date().toISOString()} ${text}`);
export const logError = (text: string) => console.error(`${new Date().toISOString()} ${text}`);
/** Where the ops commands report: the console for a command, the runner's timestamped log lines for the self-update. */
export interface Out { log(text: string): void; error(text: string): void }
export const CONSOLE: Out = { log: (t) => console.log(t), error: (t) => console.error(t) };
export const LOG_OUT: Out = { log, error: logError };

/**
 * <root>/shared/package.json = {"type":"module"} when it is missing, so Node loads shared/runner.ts as ESM without its
 * MODULE_TYPELESS warning at every start. A bundle can't carry it yet (runner ≤ 0.2.0 refuses the path in `update`), so
 * the runner writes it: after `update` writes a bundle, and at `run`. Never replaces one (a server checkout has its own).
 */
export function ensureSharedPackageJson(root = INSTALL_ROOT): void {
  const file = path.join(root, "shared", "package.json");
  if (fs.existsSync(file) || !fs.existsSync(path.dirname(file))) return;
  try {
    fs.writeFileSync(file, `${JSON.stringify({ type: "module" })}\n`, { flag: "wx" });
  } catch (e) {
    logError(`Couldn't write ${file}: ${(e as Error).message}`);
  }
}

// ---------- the global hook's files ----------
/**
 * <install root>/data: the machine's global Claude Code hook (`bun <install root>/scripts/creds-guard.mjs`) reads
 * guard.json and capabilities.json there, so the owner's own sessions follow the runner's rules. Null in a Dull
 * server checkout (a runner started from the repo, e.g. the e2e): that data/ is the server's own. `update` never writes
 * data/ (no bundle path is under it).
 */
export const HOOK_DATA_DIR = SERVER_CHECKOUT ? null : path.join(INSTALL_ROOT, "data");

/** The runner's effective guard and its capabilities (with this machine's paths) for the global hook; only changed files are written (atomically). */
export function writeHookFiles(guard: RunnerGuard, caps: RunnerCap[]): void {
  if (!HOOK_DATA_DIR) return;
  try {
    fs.mkdirSync(HOOK_DATA_DIR, { recursive: true });
    for (const [file, value] of [["guard.json", guard], ["capabilities.json", caps]] as const) {
      const target = path.join(HOOK_DATA_DIR, file);
      const text = `${JSON.stringify(value, null, 2)}\n`;
      try { if (fs.readFileSync(target, "utf8") === text) continue; } catch { /* not there yet */ }
      const tmp = `${target}.tmp-${process.pid}`;
      fs.writeFileSync(tmp, text);
      fs.renameSync(tmp, target);
    }
  } catch (e) {
    logError(`Couldn't write the global hook's files in ${HOOK_DATA_DIR}: ${(e as Error).message}`);
  }
}
