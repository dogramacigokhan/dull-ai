// The runner's ops commands (docs/MACHINES.md §5, §6; docs/RUNNER.md): setup (the installer's last step), init, update (and
// the self-update run.ts starts), login. The service commands are in service.ts. The pure parts (args, bundle checks, the
// self-update decision, service definitions, the command wrapper, SDK binary names) are in install.ts. Nothing here reads or
// prints the token.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { RUNNER_BUNDLE_PATH, type RunnerBundle } from "../../shared/runner.ts";
import {
  CONFIG_FILE, CONSOLE, DEFAULT_CREDS_DIR, ensureSharedPackageJson, INSTALL_ROOT, LOG_OUT, log, NAMES, PROFILE, readConfig, readToken,
  SERVER_CHECKOUT, VERSION, writeConfig, type Out,
} from "./home.ts";
import {
  buildWrapper, defaultName, onPath, PACKAGE_FILES, parseInitArgs, parseSetupArgs, parseUpdateArgs, protocolOf, sdkBinaryCandidates, shQuote,
  validateBundle,
} from "./install.ts";
import { netErrorText } from "./pure.ts";
import { installedService, restartForUpdate, restartInstalled, ROOT_PROBLEM, SERVICE_KIND, stableBin } from "./service.ts";

const isWindows = process.platform === "win32";
const INSTALL_CMD = "bun install --frozen-lockfile --production";
const errText = (e: unknown) => String((e as Error)?.message ?? e);
const readText = (file: string) => { try { return fs.readFileSync(file, "utf8"); } catch { return null; } };
const fileIn = (root: string, rel: string) => path.join(root, ...rel.split("/"));

// ---------- init ----------
export function init(args: string[]): number {
  const a = parseInitArgs(args, path.isAbsolute, path.join(os.homedir(), "Projects"));
  if (fs.existsSync(CONFIG_FILE) && !a.force) {
    console.error(`${CONFIG_FILE} already exists: add --force to replace it.`);
    return 1;
  }
  for (const root of a.roots) if (!fs.existsSync(root)) console.warn(`Warning: ${root} doesn't exist yet (create it before projects go there).`);
  writeConfig({ name: a.name, urls: a.urls, roots: a.roots, credsDir: DEFAULT_CREDS_DIR, passEnv: [], env: {} });
  console.log(`Wrote ${CONFIG_FILE}: name ${a.name}, server ${a.urls.join(", ")}, roots ${a.roots.join(", ")}, credentials folder ${DEFAULT_CREDS_DIR}.`);
  return 0;
}

// ---------- update (the `update` command and the self-update share these parts) ----------

async function fetchBundle(urls: string[], out: Out): Promise<{ url: string; raw: unknown }> {
  for (const url of urls) {
    try {
      const r = await fetch(`${url}${RUNNER_BUNDLE_PATH}`, { signal: AbortSignal.timeout(20_000) });
      if (r.ok) return { url, raw: await r.json() };
      out.error(`${url}: HTTP ${r.status}`);
    } catch (e) {
      out.error(`Can't reach ${url}: ${netErrorText(e, process.platform)}`);
    }
  }
  throw new Error(`Couldn't get the runner bundle from ${urls.join(" or ")}.`);
}

/** Writes the changed files (each atomically: temp file + rename); returns how many changed. Stale files stay. */
function writeBundle(root: string, b: RunnerBundle): number {
  let changed = 0;
  for (const [rel, text] of Object.entries(b.files)) {
    const file = fileIn(root, rel);
    const inside = path.relative(root, file);
    if (!inside || inside.startsWith("..") || path.isAbsolute(inside)) throw new Error(`Refused ${rel}: outside ${root}.`);
    if (readText(file) === text) continue;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, text);
    fs.renameSync(tmp, file);
    changed++;
  }
  return changed;
}

/**
 * The bundle into `root` (changed files, shared/package.json), then bun install when runner/package.json or bun.lock
 * changed, or `reinstall` (an earlier try at this version didn't land, maybe halfway through bun install). False when bun
 * install failed (said why).
 */
function installBundle(root: string, bundle: RunnerBundle, out: Out, reinstall = false): boolean {
  const before = new Map(PACKAGE_FILES.map((rel) => [rel, readText(fileIn(root, rel))]));
  const changed = writeBundle(root, bundle);
  ensureSharedPackageJson(root);
  out.log(`Wrote ${changed} changed file(s) of ${Object.keys(bundle.files).length} into ${root}.`);
  const runnerDir = path.join(root, "runner");
  const depsChanged = PACKAGE_FILES.some((rel) => rel in bundle.files && bundle.files[rel] !== before.get(rel));
  if (depsChanged || reinstall) {
    out.log(`${depsChanged ? "Dependencies changed" : "An earlier try didn't land"}: ${INSTALL_CMD} in ${runnerDir}`);
    // On bun, this very binary; else bun from PATH through the shell (bun.exe on Windows).
    const r = process.versions.bun
      ? spawnSync(process.execPath, INSTALL_CMD.split(" ").slice(1), { cwd: runnerDir, stdio: "inherit" })
      : spawnSync(INSTALL_CMD, { cwd: runnerDir, stdio: "inherit", shell: true });
    if (r.status !== 0) {
      out.error(`bun install failed (${r.error ? errText(r.error) : `exit ${r.status}`}): run ${INSTALL_CMD} in ${runnerDir}.`);
      return false;
    }
  } else if (!fs.existsSync(path.join(runnerDir, "node_modules"))) {
    out.error(`${path.join(runnerDir, "node_modules")} is missing: run ${INSTALL_CMD} in ${runnerDir}.`);
  }
  return true;
}

export async function update(args: string[]): Promise<number> {
  const { force, into } = parseUpdateArgs(args);
  if (ROOT_PROBLEM && !into) {
    console.error(`Not updated: ${ROOT_PROBLEM}.`);
    return 1;
  }
  const root = into ? path.resolve(into) : INSTALL_ROOT;
  const { url, raw } = await fetchBundle(readConfig().urls, CONSOLE);
  const bundle = validateBundle(raw);
  let current: string | null = null;
  try { current = String(JSON.parse(readText(fileIn(root, "runner/package.json")) ?? "null")?.version ?? "") || null; } catch { /* none */ }
  const protocol = protocolOf(readText(fileIn(root, "shared/runner.ts")));
  console.log(`${current ?? "not installed"} → ${bundle.version} (protocol ${bundle.protocol}) from ${url}`);
  if (!force && current === bundle.version && protocol === bundle.protocol) {
    console.log("Already up to date.");
    return 0;
  }
  if (!installBundle(root, bundle, CONSOLE)) return 1;
  if (into) return 0;
  // The installed service runs the new code (a pre-Dull LaunchAgent keeps its label here: only `service install` replaces it).
  return (await restartInstalled(CONSOLE)) ? 0 : 1;
}

/**
 * The self-update (run.ts, between two connections, only inside its service `name`; never in a Dull server checkout): the
 * bundle from the configured URLs into the install root, bun install when needed, then the service restarts on the new
 * code (service.ts restartForUpdate: this process ends). Returns why it couldn't (run.ts logs it, connects again).
 */
export async function selfUpdate(name: string, urls: string[], reinstall: boolean): Promise<string> {
  if (SERVER_CHECKOUT) return "a Dull server checkout never updates from the bundle";
  if (ROOT_PROBLEM) return ROOT_PROBLEM;
  try {
    const { url, raw } = await fetchBundle(urls, LOG_OUT);
    const bundle = validateBundle(raw);
    log(`Update ${VERSION} → ${bundle.version} (protocol ${bundle.protocol}): writing the bundle from ${url}`);
    if (!installBundle(INSTALL_ROOT, bundle, LOG_OUT, reinstall)) return "bun install failed";
    log(`Update ${VERSION} → ${bundle.version}: restarting the service ${name}`);
    return await restartForUpdate(name, LOG_OUT);
  } catch (e) {
    return errText(e);
  }
}

// ---------- setup (the installer's last step: runner/install/bootstrap.mjs runs it) ----------
/** The command's folder: ~/.local/bin (Windows: %USERPROFILE%\.local\bin). */
const WRAPPER_DIR = path.join(os.homedir(), ".local", "bin");

/** Writes the command on PATH (~/.local/bin/dull-runner[-<profile>][.cmd]) for this install; returns its file. */
function writeWrapper(): string {
  const file = path.join(WRAPPER_DIR, `${NAMES.wrapper}${isWindows ? ".cmd" : ""}`);
  const text = buildWrapper({ windows: isWindows, bin: stableBin(), main: path.join(INSTALL_ROOT, "runner", "src", "main.ts"), profile: PROFILE });
  fs.mkdirSync(WRAPPER_DIR, { recursive: true });
  if (readText(file) !== text) fs.writeFileSync(file, text, { mode: 0o755 });
  if (!isWindows) fs.chmodSync(file, 0o755);
  return file;
}

/** How to put the command's folder on PATH, for the user's shell. */
function pathHint(): string {
  if (isWindows) return `  [Environment]::SetEnvironmentVariable('Path', [Environment]::GetEnvironmentVariable('Path', 'User') + ';${WRAPPER_DIR}', 'User')`;
  const shell = path.basename(process.env.SHELL || "");
  const rc = shell === "zsh" ? "~/.zshrc" : shell === "bash" ? (process.platform === "darwin" ? "~/.bash_profile" : "~/.bashrc") : "~/.profile";
  return `  echo 'export PATH="$HOME/.local/bin:$PATH"' >> ${rc}`;
}

/**
 * `setup --url <server url> [--name <name>]`, after the installer wrote the code and ran bun install: the command on PATH,
 * config.json (kept when there is one: running the installer again updates or repairs), the service restarted on the new
 * code when it is installed, then the next commands. Never touches the token.
 */
export async function setup(args: string[]): Promise<number> {
  const { url, name } = parseSetupArgs(args);
  if (ROOT_PROBLEM) {
    console.error(`Not set up: ${ROOT_PROBLEM}.`);
    return 1;
  }
  ensureSharedPackageJson();
  const wrapper = writeWrapper();
  const listed = onPath(WRAPPER_DIR, process.env.PATH, isWindows);
  console.log(`Wrote the command ${wrapper}.`);
  if (fs.existsSync(CONFIG_FILE)) {
    try {
      const cfg = readConfig();
      console.log(`Kept ${CONFIG_FILE}: name ${cfg.name}, server ${cfg.urls.join(", ")}.`);
      if (!cfg.urls.includes(url))
        console.log(`It doesn't list ${url}: add it to "urls" there, or replace the config: ${NAMES.wrapper} init --force --name ${shQuote(cfg.name)} --url ${url}`);
    } catch (e) {
      console.log(`Kept ${CONFIG_FILE}, but it has a problem: ${errText(e)}`);
    }
  } else if (init(["--name", name ?? defaultName(os.hostname()), "--url", url]) !== 0) {
    return 1;
  }
  const service = installedService();
  if (service) await restartInstalled(CONSOLE);
  const cmd = listed ? NAMES.wrapper : isWindows ? `& "${wrapper}"` : shQuote(wrapper);
  console.log("");
  if (!listed) {
    console.log(`${WRAPPER_DIR} isn't on your PATH yet. Add it, then open a new terminal:`);
    console.log(pathHint());
    console.log("Until then, run the command by its full path, as below.");
    console.log("");
  }
  const next = [
    ...(readToken() ? [] : [`${cmd} pair              # type the code from the app: Settings > Machines > Pair a new machine`]),
    ...(service ? [] : [`${cmd} service install   # starts the runner now and at every login (${SERVICE_KIND})`]),
  ];
  if (next.length) {
    console.log("Next:");
    for (const line of next) console.log(`  ${line}`);
  } else {
    console.log("Done: this computer is paired and its service runs the new code.");
  }
  console.log(`Claude Code: the runner uses this computer's Claude login. Not signed in here yet? Run: ${cmd} login`);
  return 0;
}

// ---------- login ----------
/** The Claude Code CLI bundled with the SDK (its platform package in the runner's node_modules), or null. */
function claudeBinary(): string | null {
  const require = createRequire(import.meta.url);
  const report = process.platform === "linux" ? (process.report?.getReport() as { header?: { glibcVersionRuntime?: string } } | undefined) : undefined;
  const musl = process.platform === "linux" && !report?.header?.glibcVersionRuntime;
  for (const spec of sdkBinaryCandidates(process.platform, process.arch, musl)) {
    try {
      const file = require.resolve(spec);
      if (fs.existsSync(file)) return file;
    } catch { /* not installed */ }
  }
  return null;
}

/** The Claude login of the runner's user (the owner's): the SDK's own CLI, interactive (the owner types /login there). */
export function login(): number {
  const bin = claudeBinary();
  if (!bin) {
    console.error(`The Agent SDK's Claude Code CLI isn't installed: run ${INSTALL_CMD} in ${path.join(INSTALL_ROOT, "runner")}.`);
    return 1;
  }
  console.log("Type /login, sign in with the Claude account for this machine, then /exit.");
  const r = spawnSync(bin, [], { stdio: "inherit", cwd: os.homedir() });
  if (r.error) {
    console.error(`Couldn't start ${bin}: ${errText(r.error)}`);
    return 1;
  }
  return r.status ?? 1;
}
