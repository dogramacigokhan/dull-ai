// The owner's login-shell environment (docs/MACHINES.md §5): launchd starts the runner with a bare env, so at start (POSIX
// only) the runner asks the user's login + interactive shell for its env (`<shell> -l -i -c` printing markers around
// `env -0`; stdin ignored, its own session so it never touches a terminal, 15 s) and merges it into process.env before
// anything else runs: agents, script steps and tool detection then see the same PATH and tool settings as the owner's
// Terminal. Session variables stay out and launchd's HOME / USER / LOGNAME / TMPDIR / SSH_AUTH_SOCK stay. config.json
// `env` overrides go last. Agents still get scrubEnv at the boundary. Never logs values.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import { log, logError, type Config } from "./home.ts";
import { LOGIN_ENV_COMMAND, mergeLoginEnv, parseEnvDump } from "./pure.ts";

const TIMEOUT_MS = 15_000;

export interface LoginEnv {
  /** The shell asked (null: not on this platform). */
  shell: string | null;
  /** Its variables, or null when the capture didn't work. */
  vars: Record<string, string> | null;
  /** Why it didn't (or "Windows"). */
  error?: string;
}

/** The user's login shell: their account's shell, else /bin/zsh (else /bin/sh). */
function loginShell(): string {
  let shell: string | null = null;
  try { shell = os.userInfo().shell; } catch { /* no passwd entry */ }
  if (shell && shell.startsWith("/") && fs.existsSync(shell)) return shell;
  return fs.existsSync("/bin/zsh") ? "/bin/zsh" : "/bin/sh";
}

/** Asks the login shell for its environment (POSIX only). Never throws. */
export function captureLoginEnv(): Promise<LoginEnv> {
  if (process.platform === "win32") return Promise.resolve({ shell: null, vars: null, error: "not on Windows" });
  const shell = loginShell();
  return new Promise((resolve) => {
    let out = "";
    let done = false;
    const finish = (error?: string) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      child.stdout?.destroy();
      child.stderr?.destroy();
      const vars = error ? null : parseEnvDump(out);
      resolve({ shell, vars, ...(vars ? {} : { error: error ?? "no environment in its output (markers or env -0 missing)" }) });
    };
    // detached = its own session: an interactive shell can't grab the terminal `status` runs in (or wait on it).
    const child = spawn(shell, ["-l", "-i", "-c", LOGIN_ENV_COMMAND], { stdio: ["ignore", "pipe", "pipe"], detached: true, env: process.env });
    const kill = () => { try { process.kill(-child.pid!, "SIGKILL"); } catch { try { child.kill("SIGKILL"); } catch { /* gone */ } } };
    const timer = setTimeout(() => { kill(); finish(`no answer in ${TIMEOUT_MS / 1000} s`); }, TIMEOUT_MS);
    let exitCode: number | null | undefined;
    let closed = false;
    const end = () => finish(parseEnvDump(out) ? undefined : `exit ${exitCode}`);
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (d: string) => { out += d; if (out.length > 4_000_000) { kill(); finish("too much output"); } });
    child.stdout.on("close", () => { closed = true; if (exitCode !== undefined) end(); });
    child.stderr.resume(); // rc-file noise: ignored
    child.on("error", (e) => finish(e.message));
    // A background process an rc file started may hold the pipe open: don't wait for it long after the shell exits.
    child.on("exit", (code) => {
      exitCode = code;
      if (closed) end();
      else setTimeout(end, 500);
    });
  });
}

/**
 * `run`: the login shell's env into process.env (one log line, never values), then config.json `env` overrides. On
 * failure the launchd env stays. Returns the capture (status shows it).
 */
export async function applyLoginEnv(cfg: Config | null): Promise<LoginEnv> {
  const login = await captureLoginEnv();
  if (login.vars) {
    const merged = mergeLoginEnv(process.env, login.vars);
    for (const [k, v] of Object.entries(merged)) if (v !== undefined && process.env[k] !== v) process.env[k] = v;
    log(`Login shell environment (${login.shell}): ${Object.keys(login.vars).length} variables, PATH has ${pathDirs(process.env.PATH)} folders.`);
  } else if (login.shell) {
    logError(`Couldn't read the login shell's environment (${login.shell}: ${login.error}); using launchd's (PATH has ${pathDirs(process.env.PATH)} folders).`);
  }
  if (cfg) {
    Object.assign(process.env, cfg.env);
    if (Object.keys(cfg.env).length) log(`Env overrides from config.json: ${Object.keys(cfg.env).join(", ")}`);
    if (cfg.envRefused.length) logError(`Ignored in config.json "env" (secret-looking or not a plain name = string): ${cfg.envRefused.join(", ")}`);
  }
  return login;
}

/** How many folders a PATH holds. */
export const pathDirs = (p: string | undefined) => (p ?? "").split(process.platform === "win32" ? ";" : ":").filter(Boolean).length;
