// Pre-Dull installs: the app was called Routines until 2026-11-20, and a runner installed before Dull (≤ 0.4.0) has its
// home in ~/.routines-runner (config.json + creds/token), its LaunchAgent com.routines.runner (plist in
// ~/Library/LaunchAgents, logs in ~/Library/Logs/routines-runner) and maybe ROUTINES_RUNNER_HOME in that plist. Everything
// that keeps such an install working after its `update` is here; other files only call into it. DELETE this file (and
// its call sites) once no pre-Dull runner install remains.
//
// How an old install moves over, with no manual step:
// 1. Its `update` (the OLD code) writes the new bundle into its install root (unchanged) and kickstarts
//    com.routines.runner: the new code runs under the old label and plist.
// 2. The new code's home: DULL_RUNNER_HOME ?? ROUTINES_RUNNER_HOME ?? ~/.dull-runner if it exists ?? ~/.routines-runner if
//    it exists ?? ~/.dull-runner. The token is never moved or copied.
// 3. The new code's `update` restarts whichever LaunchAgent is installed (com.dull.runner first); it never moves the
//    label (it may run inside that very service).
// 4. `service install` (in Terminal) removes com.routines.runner and installs com.dull.runner; `uninstall` removes both.
// Pure (the server's tests import it): no effects, the env and the file checks are passed in.
import path from "node:path";
import { HOME_DIR, HOME_ENV, LOGS_DIR, SERVICE_LABEL } from "./install.ts";

const LEGACY_HOME_ENV = "ROUTINES_RUNNER_HOME";
const LEGACY_HOME_DIR = ".routines-runner";
export const LEGACY_LABEL = "com.routines.runner";
const LEGACY_LOGS_DIR = "routines-runner";

export interface HomePick {
  /** The home folder (not resolved yet). */
  dir: string;
  /** Set by an env var (either name): `service install` writes it into the plist. */
  fromEnv: boolean;
  /** Why this folder, for run's and status's logs ("" = the default). */
  note: string;
}

/**
 * The runner's home: DULL_RUNNER_HOME, a profile's own home (~/.dull-runner-<profile>; profiles never had a pre-Dull one),
 * the pre-Dull env name, ~/.dull-runner, the pre-Dull home while ~/.dull-runner doesn't exist.
 */
export function pickHome(env: Record<string, string | undefined>, userHome: string, exists: (dir: string) => boolean, profile: string | null = null): HomePick {
  if (env[HOME_ENV]) return { dir: env[HOME_ENV], fromEnv: true, note: `from ${HOME_ENV}` };
  if (profile) return { dir: path.join(userHome, `${HOME_DIR}-${profile}`), fromEnv: false, note: `profile ${profile}` };
  if (env[LEGACY_HOME_ENV]) return { dir: env[LEGACY_HOME_ENV], fromEnv: true, note: `from ${LEGACY_HOME_ENV}, the pre-Dull name` };
  const own = path.join(userHome, HOME_DIR);
  const old = path.join(userHome, LEGACY_HOME_DIR);
  if (!exists(own) && exists(old)) return { dir: old, fromEnv: false, note: `the pre-Dull home: ~/${HOME_DIR} doesn't exist` };
  return { dir: own, fromEnv: false, note: "" };
}

/** The labels a runner's LaunchAgent may have, the current one first. */
export const SERVICE_LABELS = [SERVICE_LABEL, LEGACY_LABEL] as const;
/** The labels of a profile's LaunchAgent: the default runner may still have the pre-Dull one, a profile only its own. */
export const labelsFor = (label: string, profile: string | null): readonly string[] => (profile ? [label] : SERVICE_LABELS);

/** The LaunchAgent `update` and `status` mean: the first of `labels` whose plist exists, or null (no service). */
export function installedLabel(hasPlist: (label: string) => boolean, labels: readonly string[] = SERVICE_LABELS): string | null {
  return labels.find((label) => hasPlist(label)) ?? null;
}

/** A label's plist and logs folder (the pre-Dull LaunchAgent keeps its own logs folder; a profile's is dull-runner-<profile>). */
export function serviceFiles(label: string, userHome: string, logsDir: string = LOGS_DIR): { plist: string; logs: string } {
  return {
    plist: path.join(userHome, "Library", "LaunchAgents", `${label}.plist`),
    logs: path.join(userHome, "Library", "Logs", label === LEGACY_LABEL ? LEGACY_LOGS_DIR : logsDir),
  };
}

/** What `status` / `service status` add after the service line of `label`. */
export const serviceNote = (label: string) =>
  label === LEGACY_LABEL ? ` (the pre-Dull LaunchAgent ${LEGACY_LABEL}: run \`dull-runner service install\` to replace it)` : "";
