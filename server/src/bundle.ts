// GET /runner/bundle.json (public, nothing secret; docs/MACHINES.md §2): the runner's code for its install, `dull-runner
// update` and the runner's self-update (d-0084). runner/'s files git tracks (no node_modules, no dot entries; a stray
// untracked file, a log or a dump, is never served), shared/runner.ts and scripts/creds-guard.mjs as UTF-8 text keyed by
// repo-relative paths. Every path passes isBundlePath and none is one the
// credentials guard protects. GET /runner/version.json: { version, protocol } of that same bundle.
// A snapshot taken once at boot (index.ts boot → runnerBundle()): a task's half-edited runner/ files in the live working
// tree are never shipped, and the bundle matches LATEST_RUNNER_VERSION (machines.ts, read at boot). A restart takes a new one.
import fs from "node:fs";
import path from "node:path";
import { Router } from "express";
import { syncSpawn } from "./syncSpawn.ts";
import {
  isBundlePath, RUNNER_BUNDLE_PATH, RUNNER_PROTOCOL, RUNNER_VERSION_PATH, type RunnerBundle, type RunnerVersionInfo,
} from "../../shared/runner.ts";
import { DEFAULT_GUARD, isProtectedPath, normPath } from "../../scripts/creds-guard.mjs";

const REPO = path.resolve(import.meta.dirname, "../..");
const EXTRA = ["shared/runner.ts", "scripts/creds-guard.mjs"];

/** The repo-relative paths that may go in a bundle (sorted): isBundlePath, and nothing the credentials guard protects. */
export function bundlePaths(rels: string[], repo = REPO): string[] {
  return rels.filter((rel) => isBundlePath(rel) && !isProtectedPath(normPath(path.join(repo, rel)), DEFAULT_GUARD)).sort();
}

/** runner/'s files in git's index (`git ls-files`, repo-relative), or null outside a git checkout or when git fails. */
function trackedRunnerFiles(repo: string): string[] | null {
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: "0" };
  for (const k of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR"]) delete env[k];
  const r = syncSpawn("git", ["-C", repo, "ls-files", "-z", "--", "runner"], {
    encoding: "utf8", env, timeout: 10_000, stdio: ["ignore", "pipe", "ignore"], windowsHide: true,
  });
  const list = r.status === 0 ? r.stdout.split("\0").filter(Boolean) : [];
  return list.length ? list : null; // none: not a checkout of its own (a downloaded copy inside another repo)
}

/**
 * The runner's files (repo-relative): the ones git tracks that are regular files on disk (not deleted, no symlink on the
 * way: a tracked runner/a/b whose folder runner/a became a link would be read from outside runner/); outside a git
 * checkout (a downloaded zip) every file under runner/ without node_modules, dot entries, credentials folders or symlinks.
 */
export function runnerFiles(repo = REPO): string[] {
  const tracked = trackedRunnerFiles(repo);
  if (tracked) {
    const real = fs.realpathSync(repo);
    return tracked.filter((rel) => {
      const file = path.join(real, rel);
      try {
        return fs.lstatSync(file).isFile() && fs.realpathSync(file) === file;
      } catch {
        return false;
      }
    });
  }
  const out: string[] = [];
  const walk = (rel: string) => {
    for (const d of fs.readdirSync(path.join(repo, rel), { withFileTypes: true })) {
      if (d.name.startsWith(".") || d.name === "node_modules" || /^creds$/i.test(d.name)) continue;
      const child = `${rel}/${d.name}`;
      if (d.isDirectory()) walk(child);
      else if (d.isFile()) out.push(child);
    }
  };
  walk("runner");
  return out;
}

function buildBundle(): RunnerBundle {
  const files: Record<string, string> = {};
  for (const rel of bundlePaths([...runnerFiles(), ...EXTRA])) files[rel] = fs.readFileSync(path.join(REPO, rel), "utf8");
  const version = String(JSON.parse(files["runner/package.json"] ?? "{}").version ?? "0.0.0");
  return { version, protocol: RUNNER_PROTOCOL, files };
}

let snapshot: RunnerBundle | null = null;
/** The bundle this server serves: built from the working tree on the first call (boot), the same one afterwards. */
export function runnerBundle(): RunnerBundle {
  return (snapshot ??= buildBundle());
}

export const bundleRoutes = Router();
bundleRoutes.get(RUNNER_BUNDLE_PATH, (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.json(runnerBundle());
});
bundleRoutes.get(RUNNER_VERSION_PATH, (_req, res) => {
  const { version, protocol } = runnerBundle();
  res.setHeader("Cache-Control", "no-store");
  res.json({ version, protocol } satisfies RunnerVersionInfo);
});
