// Short display forms of a capability (Tools rows, project tool chips, the guard's exception tip). A CLI's
// `command` may be an absolute path to a versioned release binary, and `--version` may print commit and date;
// the full strings stay in the Tools row's details.
import type { Capability } from "@shared/types";

/**
 * What the owner calls the CLI: "gplay", or the file name of an absolute path without its extension and a
 * release suffix ("…/asc_6.6.1_windows_amd64.exe" → "asc"). Notes (and empty commands) use their name.
 */
export function commandName(c: Pick<Capability, "kind" | "command" | "name">): string {
  if (c.kind !== "cli" || !c.command.trim()) return c.name;
  const file = c.command.trim().split(/[\\/]/).pop() ?? c.command;
  const bare = file.replace(/\.(exe|cmd|bat|ps1)$/i, "");
  return bare.replace(/[_-]v?\d+(\.\d+)+.*$/, "") || bare;
}

/** The version number from a `--version` line: "v6.6.1 (commit: d8ccc60, …)" → "6.6.1"; else its first word. */
export function shortVersion(version: string): string {
  return /\d+(?:\.\d+)+(?:-[0-9A-Za-z.]+)?/.exec(version)?.[0] ?? version.trim().split(/\s+/)[0] ?? version;
}
