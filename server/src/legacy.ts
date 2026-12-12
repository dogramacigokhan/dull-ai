// Pre-Dull compatibility: the app was called "Routines" until 2026-11-20 (owner). Everything the server keeps for
// installs, data and scripts from before the rename lives here: the ROUTINES_* env fallbacks, the ROUTINES_* script env
// aliases and result lines, the old default secrets folder, the old "[Routines app]" marker in stored texts, and the
// one-time data migration (agent id "routines" → "dull", the self project's name, mcp__routines__ → mcp__dull__ in
// stored routine texts).
// Delete this file (and its few callers' fallbacks) once no pre-Dull install, data folder or script remains.
// Elsewhere: scripts/creds-guard.mjs (both MCP prefixes, ROUTINES_DATA), shared/runner.ts + runner/src/legacy.ts
// (the runner's pre-Dull names), web/index.html (the "routines." localStorage keys).
import fs from "node:fs";
import path from "node:path";

// ---------- env ----------
const LEGACY_ENV = "ROUTINES_";

/** A config env var by its Dull name (DULL_<name>), else its pre-Dull one (ROUTINES_<name>). An empty DULL_ value wins. */
export const envVar = (name: string, env: Record<string, string | undefined> = process.env): string | undefined =>
  env[`DULL_${name}`] ?? env[`${LEGACY_ENV}${name}`];

/** Removes a config env var under both names (e.g. SUPERVISED: only the supervisor's own child is supervised). */
export function deleteEnvVar(name: string, env: Record<string, string | undefined> = process.env) {
  delete env[`DULL_${name}`];
  delete env[`${LEGACY_ENV}${name}`];
}

/** A script's env plus every DULL_* variable again under its pre-Dull name (existing build scripts read ROUTINES_*). */
export function withLegacyEnv<T extends Record<string, string | undefined>>(env: T): T {
  const out: Record<string, string | undefined> = { ...env };
  for (const [k, v] of Object.entries(env)) if (k.startsWith("DULL_")) out[`${LEGACY_ENV}${k.slice(5)}`] = v;
  return out as T;
}

/** The result-line prefixes a script may print (DULL_SUMMARY=…, and the pre-Dull ROUTINES_SUMMARY=…). */
export const RESULT_PREFIXES = ["DULL_", LEGACY_ENV] as const;

// ---------- secrets folder ----------
// Installs from before the rename kept their secrets (auth.json, pushover.json, runner tokens) in `creds/routines` at the
// root of the Windows drive the app ran from, the old default. util.secretsDir still takes it when DULL_SECRETS_DIR isn't
// set and the folder holds a password.
const driveRoot = path.parse(import.meta.dirname).root;

/** The pre-Dull secrets folder (`<drive>/creds/routines`): only on Windows and only when it holds auth.json; else null. */
export const preDullSecretsDir = (
  platform: string = process.platform, exists: (file: string) => boolean = fs.existsSync, root: string = driveRoot,
) => {
  const dir = path.join(root, "creds", "routines");
  return platform === "win32" && exists(path.join(dir, "auth.json")) ? path.resolve(dir) : null;
};

let legacySecrets: string | null | undefined;
/** preDullSecretsDir, checked once per process (secretsDir runs on every request). */
export function legacySecretsDir(): string | null {
  if (legacySecrets === undefined) legacySecrets = preDullSecretsDir();
  return legacySecrets;
}

// ---------- stored texts ----------
const LEGACY_MARKER = "[Routines app]";

/** `s` starts with `head` (which starts with "[Dull]"), or with the pre-Dull "[Routines app]" form of it (queued notes). */
export const startsWithMarked = (s: string, head: string) =>
  s.startsWith(head) || (head.startsWith("[Dull]") && s.startsWith(LEGACY_MARKER + head.slice("[Dull]".length)));

// ---------- the one-time data migration ----------
const OLD_ID = "routines";
const NEW_ID = "dull";
const OLD_TOOLS = "mcp__routines__";
const NEW_TOOLS = "mcp__dull__";

/** What a migration did (null from migratePreDull = nothing to do). */
export interface PreDullMigration { backupDir: string; changed: string[] }

const samePath = (a: string, b: string) => a.replace(/\\/g, "/").toLowerCase() === b.replace(/\\/g, "/").toLowerCase();
const readText = (file: string) => { try { return fs.readFileSync(file, "utf8"); } catch { return null; } };
const parse = (text: string | null): any => { try { return text === null ? null : JSON.parse(text); } catch { return null; } };

/** Rewrites, in place, every agent-id field holding the old id (agentId, peer, awaiting[]) and old tool names in strings. */
function rewrite(v: any, tools: boolean): any {
  if (typeof v === "string") return tools && v.includes(OLD_TOOLS) ? v.replaceAll(OLD_TOOLS, NEW_TOOLS) : v;
  if (Array.isArray(v)) { for (let i = 0; i < v.length; i++) v[i] = rewrite(v[i], tools); return v; }
  if (v && typeof v === "object") {
    if (v.peer === OLD_ID && v.peerName === "Routines agent") v.peerName = "Dull agent";
    for (const [k, x] of Object.entries(v)) {
      if ((k === "agentId" || k === "peer") && x === OLD_ID) v[k] = NEW_ID;
      else if (k === "awaiting" && Array.isArray(x)) v[k] = x.map((id) => (id === OLD_ID ? NEW_ID : id));
      else v[k] = rewrite(x, tools);
    }
  }
  return v;
}

/** A JSON data file's new text, or null when it doesn't change. */
function jsonChange(file: string, fn: (v: any) => void): string | null {
  const text = readText(file);
  const v = parse(text);
  if (v === null) return null;
  fn(v);
  const next = JSON.stringify(v, null, 2);
  return next === JSON.stringify(parse(text), null, 2) ? null : next;
}

/** A JSONL log's new text (only lines naming the old id are parsed), or null when it doesn't change. */
function jsonlChange(text: string | null): string | null {
  if (text === null || !text.includes(`"${OLD_ID}"`)) return null;
  let changed = false;
  const out = text.split("\n").map((line) => {
    if (!line.includes(`"${OLD_ID}"`)) return line;
    const v = parse(line);
    if (v === null) return line;
    const next = JSON.stringify(rewrite(v, false));
    if (next !== line) changed = true;
    return next;
  });
  return changed ? out.join("\n") : null;
}

/** Pre-Dull data: the old agent's state, brief or thread log, or an agent / conversation with its id. */
export function isPreDull(dataDir: string): boolean {
  const has = (rel: string) => fs.existsSync(path.join(dataDir, rel));
  if (has("routines-agent.json") || has("briefs/routines.md") || has("messages/routines.jsonl")) return true;
  const ids = (rel: string, key: string) => (parse(readText(path.join(dataDir, rel))) ?? []).map?.((x: any) => x?.[key]) ?? [];
  return ids("agents.json", "id").includes(OLD_ID) || ids("conversations.json", "agentId").includes(OLD_ID);
}

/**
 * The one-time migration of a pre-Dull data folder, at boot before the store loads (store.ts). No-op (null) on a fresh or
 * already migrated folder. Every file it changes, renames or deletes is first copied to data/backup-pre-dull-<time>/;
 * then: agent "routines" → "dull" everywhere it is stored (agents, conversations, tasks, routine authors, guard blocks,
 * review runs, task event logs, its thread log, brief and state file; its sessionId is kept, so it resumes), the self
 * project (path = selfRoot) named "Routines" → "Dull" (its id stays: tasks reference it), mcp__routines__ → mcp__dull__ in
 * stored routines and tasks (no version bump). Renames happen last, so a crash midway runs it again on the next boot.
 */
export function migratePreDull(dataDir: string, selfRoot: string, at = new Date()): PreDullMigration | null {
  if (!isPreDull(dataDir)) return null;
  const abs = (rel: string) => path.join(dataDir, ...rel.split("/"));
  const writes = new Map<string, string>(); // rel → new text
  const moves: [from: string, to: string, text: string][] = []; // rel → rel (the old file is deleted)

  const json = (rel: string, fn: (v: any) => void) => { const next = jsonChange(abs(rel), fn); if (next !== null) writes.set(rel, next); };
  json("agents.json", (list: any[]) => {
    for (const a of Array.isArray(list) ? list : []) {
      if (a?.id !== OLD_ID) continue;
      a.id = NEW_ID;
      if (a.role === OLD_ID) a.role = NEW_ID;
      if (a.name === "Routines") a.name = "Dull";
    }
  });
  json("conversations.json", (list: any[]) => {
    for (const c of Array.isArray(list) ? list : []) if (c?.agentId === OLD_ID && c.title === "Routines") c.title = "Dull";
    rewrite(list, false);
  });
  json("routines.json", (v) => rewrite(v, true));
  json("tasks.json", (v) => rewrite(v, true));
  for (const rel of ["guardBlocks.json", "reviewRuns.json"]) json(rel, (v) => rewrite(v, false));
  json("projects.json", (list: any[]) => {
    for (const p of Array.isArray(list) ? list : [])
      if (typeof p?.path === "string" && samePath(p.path, selfRoot) && p.name === "Routines") p.name = "Dull";
  });

  const eventsDir = abs("events");
  for (const f of fs.existsSync(eventsDir) ? fs.readdirSync(eventsDir) : []) {
    if (!f.endsWith(".jsonl")) continue;
    const next = jsonlChange(readText(path.join(eventsDir, f)));
    if (next !== null) writes.set(`events/${f}`, next);
  }
  const move = (from: string, to: string, text: string | null) => { if (text !== null) moves.push([from, to, text]); };
  const log = readText(abs("messages/routines.jsonl"));
  move("messages/routines.jsonl", "messages/dull.jsonl", log === null ? null : (jsonlChange(log) ?? log));
  move("briefs/routines.md", "briefs/dull.md", readText(abs("briefs/routines.md")));
  move("routines-agent.json", "dull-agent.json", readText(abs("routines-agent.json")));

  const backupDir = path.join(dataDir, `backup-pre-dull-${at.toISOString().replace(/[:.]/g, "-")}`);
  const touched = [...writes.keys(), ...moves.map(([from]) => from)];
  for (const rel of touched) {
    const dest = path.join(backupDir, ...rel.split("/"));
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(abs(rel), dest);
  }
  const write = (rel: string, text: string) => {
    fs.mkdirSync(path.dirname(abs(rel)), { recursive: true });
    fs.writeFileSync(abs(rel) + ".tmp", text);
    fs.renameSync(abs(rel) + ".tmp", abs(rel));
  };
  for (const [rel, text] of writes) write(rel, text);
  for (const [from, to, text] of moves) { write(to, text); fs.rmSync(abs(from), { force: true }); }
  return { backupDir, changed: touched };
}

/** Added to the boot's resume messages when this boot migrated pre-Dull data (agent.ts recover). */
export const RENAMED_TOOLS = "(The app is now called Dull: its tools are mcp__dull__*, formerly mcp__routines__*.)";
