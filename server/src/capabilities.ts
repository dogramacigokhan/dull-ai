import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import type { Capability, Project } from "../../shared/types.ts";
import { normalizeTags } from "../../shared/tags.ts";
import { newId, now } from "./util.ts";

/**
 * Default tags of the tools older installs were seeded with (owner, 2026-11-14), backfilled once into capabilities saved
 * before tags existed. A fresh install has no tools: the owner adds their CLIs in Tools (owner, 2026-11-20).
 */
const SEED_TAGS: Record<string, string[]> = { asc: ["ios", "app-store", "testflight"], gplay: ["android", "google-play"] };

/**
 * capabilities.json as loaded (mutated in place): tags normalized; a seed saved before tags existed (tags undefined) gets
 * its default tags, others []. Returns whether anything was filled (write it back).
 */
export function migrateCapabilities(caps: Capability[]): boolean {
  let filled = false;
  for (const c of caps) {
    const raw = (c as Partial<Capability>).tags;
    if (raw === undefined) filled = true;
    c.tags = raw === undefined && SEED_TAGS[c.id] ? [...SEED_TAGS[c.id]] : normalizeTags(raw);
  }
  return filled;
}

/** A new tool, not saved or detected yet (the Tools page's POST and agents' add_tool): id from the name, unique among `existing`. */
export function newCapability(b: Partial<Capability> & { name: string }, existing: Capability[]): Capability {
  let id = b.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 32) || "tool";
  if (existing.some((c) => c.id === id)) id = `${id}-${newId("").slice(1, 5)}`;
  return {
    id, name: b.name.trim(), kind: b.kind === "note" ? "note" : "cli", command: (b.command ?? "").trim(), description: b.description ?? "", usage: b.usage ?? "",
    projectIds: b.projectIds ?? [], tags: normalizeTags(b.tags), usesCreds: !!b.usesCreds, autoApprove: !!b.autoApprove, enabled: b.enabled ?? true,
    detected: null, createdAt: now(), updatedAt: now(),
  };
}

function run(file: string, args: string[], ms = 10_000) {
  return new Promise<string>((resolve) => {
    execFile(file, args, { timeout: ms, windowsHide: true }, (err, stdout, stderr) => resolve(err && !stdout ? "" : String(stdout || stderr)));
  });
}

/** Where `name` runs from (an absolute path), or null: `where` on Windows, `command -v` elsewhere (like the runner's tools.ts). */
async function lookup(name: string): Promise<string | null> {
  const hits = process.platform === "win32" ? await run("where.exe", [name]) : await run("/bin/sh", ["-c", 'command -v -- "$1"', "sh", name]);
  return hits.split(/\r?\n/).map((s) => s.trim()).find((s) => path.isAbsolute(s) && fs.existsSync(s)) ?? null; // not a builtin or alias
}

/** Find the command on disk and read its version (never runs anything but the lookup and `--version`). */
export async function detect(c: Capability): Promise<Capability["detected"]> {
  if (c.kind !== "cli" || !c.command.trim()) return null;
  let p: string | null = null;
  if (/[\\/]/.test(c.command)) p = fs.existsSync(c.command) ? c.command : null;
  else p = await lookup(c.command.trim());
  const version = p ? (await run(p, ["--version"])).split(/\r?\n/).find((s) => s.trim())?.trim().slice(0, 80) ?? null : null;
  return { found: !!p, path: p?.replace(/\\/g, "/") ?? null, version, checkedAt: now() };
}

export const capsForProject = (caps: Capability[], project: Project | null) =>
  caps.filter((c) => c.enabled && (!c.projectIds.length || (project && c.projectIds.includes(project.id))));

