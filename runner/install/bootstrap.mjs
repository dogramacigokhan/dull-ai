// The runner installer's first step (docs/RUNNER.md). A Dull server serves it at /runner/bootstrap.mjs; its install.sh and
// install.ps1 download it and run it with Bun:
//   bun bootstrap.mjs --url <server url> [--profile <name>]
// It writes the runner's code from <url>/runner/bundle.json into ~/dull-runner (a profile: ~/dull-runner-<name>), installs
// its dependencies, then hands over to the runner's own `setup` (runner/src/ops.ts): the command on PATH, the config (kept
// when there is one), a restart of an installed service, and the next steps. Running it again updates or repairs an install.
// Plain JS with nothing but node: imports, as no runner code is on disk yet; every later update uses the runner's own code
// (ops.ts update and the self-update), which checks the bundle the same way (shared/runner.ts isBundlePath).
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const fail = (text) => {
  console.error(text);
  process.exit(1);
};
const arg = (name) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? (process.argv[i + 1] ?? "") : "";
};

const url = arg("url").trim().replace(/\/+$/, "");
const profile = arg("profile").trim();
if (!/^https?:\/\/[^\s/]+/.test(url)) fail("Usage: bun bootstrap.mjs --url <server url, e.g. http://192.0.2.10:4280> [--profile <name>]");
if (profile && !/^[a-z0-9-]{1,20}$/.test(profile)) fail(`A profile name is 1 to 20 lowercase letters, digits or hyphens: ${profile}`);
if (process.getuid?.() === 0) fail("Run the installer as your own user, not as root or with sudo: the runner works with your projects, CLIs and logins.");
if (!process.versions.bun) fail("Run this with Bun (https://bun.sh).");

const root = path.join(os.homedir(), profile ? `dull-runner-${profile}` : "dull-runner");

/** shared/runner.ts isBundlePath: relative, forward slashes, no dot or credentials folders, only the runner's own files. */
function bundlePath(rel) {
  if (typeof rel !== "string" || !rel || rel.includes("\\") || rel.startsWith("/") || /^[A-Za-z]:/.test(rel)) return false;
  const parts = rel.split("/");
  if (parts.some((p) => !p || p.startsWith(".") || p === "node_modules" || /^creds$/i.test(p))) return false;
  return rel === "shared/runner.ts" || rel === "shared/package.json" || rel === "scripts/creds-guard.mjs" || (parts[0] === "runner" && parts.length > 1);
}

let bundle;
try {
  const r = await fetch(`${url}/runner/bundle.json`, { signal: AbortSignal.timeout(60_000) });
  if (!r.ok) fail(`${url}/runner/bundle.json answered HTTP ${r.status}.`);
  bundle = await r.json();
} catch (e) {
  fail(`Can't get the runner from ${url}: ${e?.message ?? e}. Is the Dull server running, and is this its address?`);
}
const files = bundle?.files;
if (!files || typeof files !== "object" || typeof bundle.version !== "string") fail("The server's answer isn't a runner bundle.");
for (const [rel, text] of Object.entries(files))
  if (!bundlePath(rel) || typeof text !== "string") fail(`Refused the bundle: ${JSON.stringify(rel)} isn't a runner file.`);
for (const rel of ["runner/package.json", "runner/src/main.ts"]) if (!(rel in files)) fail(`Refused the bundle: ${rel} is missing.`);

let changed = 0;
for (const [rel, text] of Object.entries(files)) {
  const file = path.join(root, ...rel.split("/"));
  try { if (fs.readFileSync(file, "utf8") === text) continue; } catch { /* new */ }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
  changed++;
}
console.log(`Dull runner ${bundle.version}: ${changed} changed file(s) of ${Object.keys(files).length} in ${root}`);

const runnerDir = path.join(root, "runner");
console.log(`bun install --frozen-lockfile --production in ${runnerDir}`);
const install = spawnSync(process.execPath, ["install", "--frozen-lockfile", "--production"], { cwd: runnerDir, stdio: ["ignore", "inherit", "inherit"] });
if (install.status !== 0) fail(`bun install failed: run it again in ${runnerDir}, then this installer again.`);

const env = { ...process.env };
if (profile) env.DULL_RUNNER_PROFILE = profile;
else delete env.DULL_RUNNER_PROFILE;
const setup = spawnSync(process.execPath, [path.join(runnerDir, "src", "main.ts"), "setup", "--url", url], { cwd: root, env, stdio: ["ignore", "inherit", "inherit"] });
process.exit(setup.status ?? 1);
