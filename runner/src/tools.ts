// Tool detection (docs/MACHINES.md §1): which of the server's CLI capabilities exist on this machine, where, and which
// version. Looked up by the command's basename (then the capability id): `command -v` on POSIX, `where` on Windows; then
// `<path> --version` (3 s, first line). Nothing else is ever run.
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { RunnerCap, RunnerToolResult } from "../../shared/runner.ts";
import { firstLine, toolCandidates, versionLine } from "./pure.ts";

const win = process.platform === "win32";

/** stdout (else stderr) of a short command; "" when it fails without output. */
function output(file: string, args: string[], ms = 3000): Promise<string> {
  return new Promise((resolve) => {
    execFile(file, args, { timeout: ms, windowsHide: true, encoding: "utf8" }, (err, stdout, stderr) => {
      resolve(stdout || (err && !stderr ? "" : stderr) || "");
    });
  });
}

/** Where `name` runs from on this machine (an absolute path), or null. */
async function lookup(name: string): Promise<string | null> {
  if (win) {
    const hit = (await output("where.exe", [name])).split(/\r?\n/).map((s) => s.trim()).find((s) => s && fs.existsSync(s));
    return hit ? hit.replace(/\\/g, "/") : null;
  }
  const hit = firstLine(await output("/bin/sh", ["-c", 'command -v -- "$1"', "sh", name]));
  return hit && hit.startsWith("/") ? hit : null; // a shell builtin or alias isn't a CLI
}

async function detectOne(c: RunnerCap): Promise<RunnerToolResult> {
  const cmd = c.command.trim();
  let found: string | null = null;
  const absolute = win ? /^[A-Za-z]:[\\/]/.test(cmd) : cmd.startsWith("/");
  if (absolute && fs.existsSync(cmd)) found = path.resolve(cmd).replace(/\\/g, "/");
  for (const name of toolCandidates(cmd, c.id)) {
    if (found) break;
    found = await lookup(name);
  }
  const version = found ? versionLine(await output(found, ["--version"])) : null;
  return { id: c.id, found: !!found, path: found, version };
}

/** The enabled CLI capabilities as found here. */
export async function detectTools(caps: RunnerCap[]): Promise<RunnerToolResult[]> {
  const clis = caps.filter((c) => c.kind === "cli" && c.enabled && c.command.trim());
  return Promise.all(clis.map((c) => detectOne(c).catch(() => ({ id: c.id, found: false, path: null, version: null }))));
}

/** The CLI part of the capabilities (what detection depends on), to tell whether a `config` needs a new detection. */
export const toolsKey = (caps: RunnerCap[]) =>
  JSON.stringify(caps.filter((c) => c.kind === "cli" && c.enabled).map((c) => [c.id, c.command]));
