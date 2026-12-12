// Dull runner (docs/MACHINES.md): `bun runner/src/main.ts <command>` (USAGE below). Runs as the owner's own user
// (never root): agents work with that user's CLIs, logins and projects.
// pair: the owner types the code from the app at a hidden prompt (never an argument, env var or file); the token is
// stored in <home>/creds/token. run (default): the login shell's env (shellEnv.ts), then the outbound connection.
// status: config, login-shell env (names only), paired yes/no, last connection, service. setup / init / update / login:
// ops.ts; service: service.ts. `--profile <name>` on any command (home.ts): one runner per server on one computer.
// Logs go to stdout/stderr (launchd keeps them); never the token, the code or env values.
import fs from "node:fs";
import os from "node:os";
import { DEFAULT_GUARD, scrubEnv } from "../../scripts/creds-guard.mjs";
import { RUNNER_PAIR_PATH, RUNNER_PROTOCOL, type PairRequest, type PairResponse } from "../../shared/runner.ts";
import {
  ARGS, CONFIG_FILE, ensureSharedPackageJson, HOME_LINE, HOOK_DATA_DIR, NAMES, osLine, PROFILE, readConfig, readState, readToken, VERSION, writeState,
  writeToken, type Config,
} from "./home.ts";
import { init, login, setup, update } from "./ops.ts";
import { selfUpdateLine, service, serviceLine } from "./service.ts";
import { CLAUDE_LOGIN_ENV, mergeLoginEnv, netErrorText, runnerGuard, strippedEnvNames } from "./pure.ts";
import { run } from "./run.ts";
import { applyLoginEnv, captureLoginEnv, pathDirs } from "./shellEnv.ts";

const USAGE = `Usage: ${NAMES.wrapper} <command> [--profile <name>]   (config: ${CONFIG_FILE})
  run | pair | status | init | update | service install|uninstall|status | login | setup
  init --name <name> --url <server url> [--url <another>] [--root <projects folder, default ~/Projects>] [--root <another>] [--force]
  update [--force] [--into <dir>]
  setup --url <server url> [--name <name>]   (the installer's last step: command on PATH, config, service restart)
--profile <name> (or DULL_RUNNER_PROFILE): another runner on this computer for another server, with its own home, install
folder, command and service (the installer's ?profile=<name> sets it up).
config.json also takes "credsDir" (default ~/creds), "passEnv" (secret-looking env names agents may get), "env" (non-secret overrides)
and "autoUpdate" (default true: the service updates itself from the server; false = only "update" by hand).`;

/** The code, typed by the owner: a hidden prompt in a terminal, else one line from stdin. */
function readCode(): Promise<string> {
  const stdin = process.stdin;
  if (!stdin.isTTY) {
    return new Promise((resolve) => {
      let buf = "";
      stdin.setEncoding("utf8");
      const done = (s: string) => { stdin.off("data", onData); stdin.off("end", onEnd); stdin.pause(); resolve(s.replace(/\r$/, "")); };
      const onData = (d: string) => { buf += d; const i = buf.indexOf("\n"); if (i >= 0) done(buf.slice(0, i)); };
      const onEnd = () => done(buf);
      stdin.on("data", onData);
      stdin.on("end", onEnd);
    });
  }
  return new Promise((resolve, reject) => {
    process.stdout.write("Pairing code (shown in the app, Settings › Machines): ");
    let code = "";
    stdin.setRawMode(true);
    stdin.setEncoding("utf8");
    stdin.resume();
    const stop = () => { stdin.off("data", onData); stdin.setRawMode(false); stdin.pause(); process.stdout.write("\n"); };
    const onData = (chunk: string) => {
      for (const c of chunk) {
        if (c === "\r" || c === "\n") { stop(); return resolve(code); }
        if (c === "\u0003" || c === "\u0004") { stop(); return reject(new Error("Cancelled.")); }
        if (c === "\u007f" || c === "\b") code = code.slice(0, -1);
        else if (c >= " ") code += c;
      }
    };
    stdin.on("data", onData);
  });
}

async function pair(): Promise<number> {
  const cfg = readConfig();
  const code = (await readCode()).trim();
  if (!code) { console.error("No code entered."); return 1; }
  const body: PairRequest = { code, name: cfg.name, os: osLine(), arch: os.arch(), hostname: os.hostname(), version: VERSION, protocol: RUNNER_PROTOCOL };
  for (const url of cfg.urls) {
    let r: Response;
    try {
      r = await fetch(`${url}${RUNNER_PAIR_PATH}`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(15_000),
      });
    } catch (e) {
      console.error(`Can't reach ${url}: ${netErrorText(e, process.platform)}`);
      continue;
    }
    if (r.status === 201) {
      const { machineId, token } = (await r.json()) as PairResponse;
      writeToken(token);
      writeState({ machineId, name: cfg.name, pairedAt: new Date().toISOString(), lastError: undefined, lastErrorAt: undefined });
      console.log(`Paired as ${cfg.name}.`);
      return 0;
    }
    const err = ((await r.json().catch(() => null)) as { error?: string } | null)?.error ?? r.statusText;
    console.error(`Pairing failed (${r.status}): ${err}`);
    return 1;
  }
  console.error(`Couldn't reach the server at ${cfg.urls.join(" or ")}.`);
  return 1;
}

/** Names only, never values. */
const names = (list: string[]) => (list.length ? list.join(", ") : "none");

async function status(): Promise<number> {
  console.log(`Dull runner ${VERSION} (protocol ${RUNNER_PROTOCOL})`);
  console.log(`Home:      ${HOME_LINE}`);
  if (PROFILE) console.log(`Profile:   ${PROFILE} (command ${NAMES.wrapper})`);
  let cfg: Config | null = null;
  try {
    cfg = readConfig();
    console.log(`Name:      ${cfg.name}`);
    console.log(`Server:    ${cfg.urls.join(", ")}`);
    console.log(`Roots:     ${cfg.roots.join(", ")}`);
    console.log(`Creds dir: ${cfg.credsDir} (${fs.existsSync(cfg.credsDir) ? "exists" : "not found"}; protected, named in this machine's prompts)`);
    console.log(`passEnv:   ${names(cfg.passEnv)}${process.platform === "darwin" ? " (+ SSH_AUTH_SOCK)" : ""}`);
    console.log(`env:       ${names(Object.keys(cfg.env))}${cfg.envRefused.length ? ` (ignored: ${cfg.envRefused.join(", ")})` : ""}`);
  } catch (e) {
    console.log(`Config:    ${(e as Error).message}`);
  }
  // What `run` gets: the login shell's env merged in (then the config's overrides); what agents lose of it (names only).
  const login = await captureLoginEnv();
  if (login.shell && login.vars) {
    const env = { ...mergeLoginEnv(process.env, login.vars), ...cfg?.env };
    const guard = runnerGuard(null, DEFAULT_GUARD, process.platform, cfg ?? {});
    console.log(`Login env: captured from ${login.shell} (${Object.keys(login.vars).length} variables); PATH has ${pathDirs(env.PATH)} folders`);
    console.log(`Stripped:  ${names(strippedEnvNames(login.vars, (e) => scrubEnv(e, guard)))} (secret-looking: agents and scripts don't get them; add a name to "passEnv" to pass it)`);
    const claude = Object.keys(login.vars).filter((k) => CLAUDE_LOGIN_ENV.test(k));
    if (claude.length) console.log(`Claude:    ${claude.join(", ")} set in the login shell: agents use it instead of the claude login`);
  } else if (login.shell) {
    console.log(`Login env: NOT captured (${login.shell}: ${login.error}); the service uses its own env (PATH from its definition)`);
  } else {
    console.log(`Login env: not captured (${login.error})`);
  }
  console.log(`Hook data: ${HOOK_DATA_DIR ? `${HOOK_DATA_DIR} (${fs.existsSync(`${HOOK_DATA_DIR}/guard.json`) ? "guard.json + capabilities.json written" : "written at the next connection"})` : "not written (a Dull server checkout)"}`);
  const s = readState();
  console.log(`Paired:    ${readToken() ? "yes" : "no"}${s.machineId ? ` (machine ${s.machineId}${s.name ? `, "${s.name}"` : ""})` : ""}`);
  console.log(`Connected: ${s.lastConnectedAt ? `${s.lastConnectedAt} via ${s.lastUrl}` : "never"}`);
  if (s.lastError) console.log(`Last error: ${s.lastError} (${s.lastErrorAt})`);
  console.log(`Service:   ${serviceLine()}`);
  console.log(`Self-update: ${selfUpdateLine(cfg?.autoUpdate ?? true)}`);
  const u = s.update;
  if (u) console.log(`Last update: ${u.from} → ${u.to} at ${u.at}${u.to === VERSION ? " (running it)" : u.error ? ` (failed: ${u.error})` : ""}`);
  return 0;
}

const [cmd = "run", ...args] = ARGS;
process.on("unhandledRejection", (e) => { console.error("Unhandled:", e); process.exit(1); });
if (process.getuid?.() === 0) {
  console.error("The runner never runs as root (or with sudo): run it as your own user, the one whose projects, CLIs and logins its agents use.");
  process.exit(1);
}
try {
  if (cmd === "run") {
    let cfg: Config | null = null;
    try { cfg = readConfig(); } catch { /* run() says what is missing */ }
    ensureSharedPackageJson(); // from the next start on, no module-type warning
    await applyLoginEnv(cfg); // before anything else runs: agents, scripts and tool detection see the owner's env
    await run();
  }
  else if (cmd === "pair") process.exit(await pair());
  else if (cmd === "status") process.exit(await status());
  else if (cmd === "init") process.exit(init(args));
  else if (cmd === "update") process.exit(await update(args));
  else if (cmd === "service") process.exit(await service(args[0]));
  else if (cmd === "login") process.exit(login());
  else if (cmd === "setup") process.exit(await setup(args));
  else {
    console.error(USAGE);
    process.exit(cmd === "help" || cmd === "--help" || cmd === "-h" ? 0 : 2);
  }
} catch (e) {
  console.error((e as Error)?.message ?? e);
  process.exit(1);
}
