// The integrations Dull found (docs/INTEGRATIONS.md): every <repo>/integrations/*/integration.json and
// <data>/integrations/*/integration.json (the data folder's wins on an id clash), their guide files, the owner's switch,
// the last `detect` and each connection's state. The switch, the detects and the per-task "told down" times are kept in
// data/integrations.json. runner.ts connects and runs them; this module only knows what exists and whether it may run.
import fs from "node:fs";
import path from "node:path";
import type { Capability, IntegrationInfo, IntegrationState } from "../../../shared/types.ts";
import { integrationMarks as marksOf, type IntegrationMarks } from "../../../shared/dullProject.ts";
import { hasOp, jobIdRegex, jobIdScan, parseManifest, returnsOf, toolMatches, toolPrefix, type Manifest } from "./manifest.ts";
import { broadcast } from "../bus.ts";
import { envVar } from "../legacy.ts";
import { SELF_ROOT } from "../seed.ts";
import { DATA_DIR, db } from "../store.ts";
import { clip, oneLine } from "../util.ts";

export interface Integration {
  id: string;
  /** Its folder (absolute). */
  dir: string;
  source: "repo" | "data";
  manifest: Manifest;
  name: string;
  /** Its tools' prefix: "<prefix>_send". */
  prefix: string;
  /** One whole job id (manifest jobId). */
  jobRe: RegExp;
  /** Job ids in a text (manifest jobId, global). */
  jobScan: RegExp;
  /** blockedCommands, compiled. */
  blocked: RegExp[];
  /** The guide files' text ("" = none). */
  guide: string;
  reportGuide: string;
  improvementsGuide: string;
  /** Its icon file (absolute), checked: inside the folder, PNG or WebP, ≤ 256 KB. */
  iconFile: string | null;
}

export interface Problem { id: string; dir: string; source: "repo" | "data"; problem: string }

const GUIDE_MAX = 8000;
export const ICON_MAX = 256 * 1024;
const MANIFEST = "integration.json";

// ---------- discovery (disk, no state) ----------
/**
 * Where adapters live: the repo's integrations/, then the data folder's. Env DULL_INTEGRATIONS=off: none; =data: only the
 * data folder's (the e2e tests, so a computer's own repo adapters stay out).
 */
export function roots(): { dir: string; source: "repo" | "data" }[] {
  const mode = envVar("INTEGRATIONS")?.trim();
  if (mode === "off") return [];
  const data = { dir: path.join(DATA_DIR, "integrations"), source: "data" as const };
  return mode === "data" ? [data] : [{ dir: path.join(SELF_ROOT, "integrations"), source: "repo" }, data];
}

const inside = (dir: string, file: string) => {
  const rel = path.relative(dir, file);
  return !!rel && !rel.startsWith("..") && !path.isAbsolute(rel);
};

/** A guide file's text ("" when none or unreadable), clipped; only inside the folder (symlinks resolved). */
function readGuide(dir: string, file: string | undefined): string {
  if (!file) return "";
  try {
    const real = fs.realpathSync(path.join(dir, file));
    if (!inside(fs.realpathSync(dir), real)) return "";
    return clip(fs.readFileSync(real, "utf8").trim(), GUIDE_MAX);
  } catch { return ""; }
}

/** The icon file when it is a PNG or WebP inside the folder and ≤ 256 KB; else null. */
export function iconOf(dir: string, file: string | undefined): string | null {
  if (!file || !/\.(png|webp)$/i.test(file)) return null;
  try {
    const real = fs.realpathSync(path.join(dir, file));
    if (!inside(fs.realpathSync(dir), real)) return null;
    const st = fs.statSync(real);
    return st.isFile() && st.size <= ICON_MAX ? real : null;
  } catch { return null; }
}

const folders = (root: string) => {
  try { return fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort(); }
  catch { return []; }
};

/** One folder's adapter: an Integration, or why its manifest isn't valid; null = no integration.json there. */
export function readFolder(dir: string, source: "repo" | "data"): Integration | Problem | null {
  let text: string;
  try { text = fs.readFileSync(path.join(dir, MANIFEST), "utf8"); } catch { return null; }
  const folder = path.basename(dir);
  const r = parseManifest(text);
  if ("problem" in r) return { id: folder.toLowerCase().replace(/[^a-z0-9-]/g, "-").slice(0, 31) || "invalid", dir, source, problem: r.problem };
  const m = r.manifest;
  return {
    id: m.id, dir, source, manifest: m, name: m.name, prefix: toolPrefix(m.id), jobRe: jobIdRegex(m), jobScan: jobIdScan(m),
    blocked: (m.blockedCommands ?? []).map((s) => new RegExp(s)),
    guide: readGuide(dir, m.guide), reportGuide: readGuide(dir, m.report?.guide), improvementsGuide: readGuide(dir, m.improvements?.guide),
    iconFile: iconOf(dir, m.icon),
  };
}

/** Every folder's adapter in the roots, valid ones by id (a later root wins: the data folder's), the rest as problems. */
export function discover(rs = roots()): { valid: Integration[]; problems: Problem[] } {
  const byId = new Map<string, Integration>();
  const problems: Problem[] = [];
  for (const root of rs) {
    const seen = new Set<string>();
    for (const name of folders(root.dir)) {
      const got = readFolder(path.join(root.dir, name), root.source);
      if (!got) continue;
      if ("problem" in got) { problems.push(got); continue; }
      if (seen.has(got.id)) {
        problems.push({ id: name, dir: got.dir, source: root.source, problem: `id "${got.id}" is taken by another folder here` });
        continue;
      }
      seen.add(got.id);
      byId.set(got.id, got);
    }
  }
  return { valid: [...byId.values()], problems };
}

/** Every manifest's and guide's path and mtime in the roots: a different one = something changed (the minute rescan). */
export function signature(rs = roots()): string {
  const parts: string[] = [];
  for (const root of rs)
    for (const name of folders(root.dir))
      for (const f of fs.readdirSync(path.join(root.dir, name), { withFileTypes: true })) {
        if (!f.isFile() || !/\.(json|md)$/i.test(f.name)) continue;
        try { parts.push(`${root.dir}/${name}/${f.name}:${fs.statSync(path.join(root.dir, name, f.name)).mtimeMs}`); } catch { /* gone */ }
      }
  return parts.join("\n");
}

// ---------- saved state: data/integrations.json ----------
interface Detected { available: boolean; line?: string; at: string }
interface Saved {
  /** The owner's switch per id (absent = the manifest's default: on unless `disabled`). */
  enabled?: Record<string, boolean>;
  /** The last detect per id: used until the next one answers (a boot gives its tools at once). */
  detected?: Record<string, Detected>;
  /** Per id, when each task last heard that integration is down (ISO), so it hears it at most every 6 hours. */
  toldDown?: Record<string, Record<string, string>>;
}
const FILE = path.join(DATA_DIR, "integrations.json");
let saved: Saved | null = null;

const isRecord = (v: unknown): v is Record<string, any> => !!v && typeof v === "object" && !Array.isArray(v);

function load(): Saved {
  if (saved) return saved;
  try {
    const v = JSON.parse(fs.readFileSync(FILE, "utf8"));
    saved = {
      enabled: isRecord(v?.enabled) ? Object.fromEntries(Object.entries(v.enabled).filter((e) => typeof e[1] === "boolean")) as Record<string, boolean> : {},
      detected: isRecord(v?.detected) ? v.detected : {},
      toldDown: isRecord(v?.toldDown) ? v.toldDown : {},
    };
  } catch { saved = {}; }
  return saved;
}

function save(next: Saved) {
  saved = next;
  try {
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    fs.writeFileSync(FILE + ".tmp", JSON.stringify(next, null, 2));
    fs.renameSync(FILE + ".tmp", FILE);
  } catch (e: any) { console.error(`Integrations: couldn't save ${FILE}: ${String(e?.message ?? e)}`); }
}

export const detectedOf = (id: string): Detected | undefined => load().detected?.[id];
export function setDetected(id: string, d: Detected) {
  const s = load();
  save({ ...s, detected: { ...s.detected, [id]: { available: d.available, ...(d.line ? { line: clip(oneLine(d.line), 300) } : {}), at: d.at } } });
  changed();
}
export const toldDownOf = (id: string): Record<string, string> => ({ ...(load().toldDown?.[id] ?? {}) });
export function setToldDown(id: string, told: Record<string, string>) {
  const s = load();
  save({ ...s, toldDown: { ...s.toldDown, [id]: told } });
}

// ---------- the registry ----------
let found: { valid: Integration[]; problems: Problem[] } = { valid: [], problems: [] };
const conn = new Map<string, { state: IntegrationState; line?: string; checkedAt?: string }>();

/** Reads every integration.json again; returns the ids that are new since the last scan. */
export function scan(): string[] {
  const before = new Set(found.valid.map((i) => i.id));
  found = discover();
  changed();
  return found.valid.map((i) => i.id).filter((id) => !before.has(id));
}

export const integrations = (): readonly Integration[] => found.valid;
export const problems = (): readonly Problem[] => found.problems;
export const getIntegration = (id: string) => found.valid.find((i) => i.id === id);

export const isEnabled = (i: Integration) => load().enabled?.[i.id] ?? !i.manifest.disabled;
const platformOk = (m: Manifest) => !m.platforms?.length || m.platforms.includes(process.platform);
/** The enabled Tools entry `requiresTool` names; undefined = none needed, null = needed and missing or off. */
export function toolOf(m: Manifest, caps: readonly Capability[] = db.capabilities): Capability | null | undefined {
  if (!m.requiresTool) return undefined;
  return caps.find((c) => c.enabled && toolMatches(c, m.requiresTool!)) ?? null;
}
/** It may run a detect here: switched on, this platform, its tool (if any) enabled. */
export const eligible = (i: Integration) => isEnabled(i) && platformOk(i.manifest) && toolOf(i.manifest) !== null;
/** It runs here: eligible and its last detect said available. */
export const isOn = (i: Integration) => eligible(i) && !!detectedOf(i.id)?.available;
export const activeIntegrations = () => found.valid.filter(isOn);

/** The integrations that need this Tools entry (requiresTool names its id or name). */
const needing = (c: Pick<Capability, "id" | "name">) =>
  found.valid.filter((i) => !!i.manifest.requiresTool && toolMatches(c, i.manifest.requiresTool));

/** A Tools entry some integration needs: Dull's own tasks never get it (they never hand work off). */
export const integrationTool = (c: Pick<Capability, "id" | "name">) => needing(c).length > 0;

const names = (list: Integration[]) => `the ${list.map((i) => i.name).join(", ")} integration${list.length > 1 ? "s" : ""}`;

/**
 * The integrations a new Tools entry `c` (enabled) would switch on, as "the Acme integration", "" when none: each one that
 * needs it and waits only on it (switched on, this platform, no enabled tool of its own in `caps` yet).
 */
export const switchedOnBy = (c: Pick<Capability, "id" | "name">, caps: readonly Capability[] = db.capabilities): string => {
  const on = needing(c).filter((i) => isEnabled(i) && platformOk(i.manifest) && toolOf(i.manifest, caps) === null);
  return on.length ? names(on) : "";
};

/**
 * The command card's line on what a tool means for the integrations (routineTools.ts toolCommandAsk), "" when nothing:
 * a new tool (add_tool) switches on what switchedOnBy names (each then detects, and runs only when available);
 * a new command (update_tool) goes to the adapter of each one that uses this tool (client.ts adapterEnv).
 */
export function toolIntegrationNote(c: Pick<Capability, "id" | "name">, change: "new tool" | "new command"): string {
  if (change === "new tool") {
    const on = switchedOnBy(c);
    return on ? `Approving also switches on ${on} (it needs this tool): the server then runs its adapter's checks in the background and, when it's available, offers it to tasks.` : "";
  }
  const fed = needing(c).filter((i) => toolOf(i.manifest)?.id === c.id);
  return fed.length ? `${names(fed).replace(/^t/, "T")} hands this command to its adapter (it uses this tool).` : "";
}

export function setEnabled(id: string, on: boolean) {
  const s = load();
  save({ ...s, enabled: { ...s.enabled, [id]: on } });
  changed();
}

export const connOf = (id: string) => conn.get(id) ?? { state: "off" as IntegrationState };
/** A connection's state changed; returns the previous one. */
export function setConn(id: string, state: IntegrationState, line?: string, checkedAt?: string) {
  const prev = connOf(id);
  const l = line ? clip(oneLine(line), 300) : "";
  conn.set(id, { state, ...(l ? { line: l } : {}), ...(checkedAt ?? prev.checkedAt ? { checkedAt: checkedAt ?? prev.checkedAt } : {}) });
  if (prev.state !== state) console.log(`Integration ${id}: ${state}${l ? ` (${l})` : ""}`);
  changed();
  return prev;
}

/** Why an integration that isn't on is off, in a few words. */
function offWhy(i: Integration): string {
  if (!isEnabled(i)) return "switched off";
  if (!platformOk(i.manifest)) return `not for ${process.platform}`;
  if (toolOf(i.manifest) === null) return `needs the ${i.manifest.requiresTool} tool (Tools), enabled`;
  const d = detectedOf(i.id);
  return !d ? "not detected yet" : d.line ? `unavailable: ${d.line}` : "unavailable";
}

export function info(i: Integration): IntegrationInfo {
  const d = detectedOf(i.id);
  const on = isOn(i);
  const c = connOf(i.id);
  const m = i.manifest;
  const line = on ? c.line : offWhy(i);
  return {
    id: i.id, name: i.name, description: m.description, hasIcon: !!i.iconFile, source: i.source,
    available: !!d?.available, ...(d?.line ? { availableLine: d.line } : {}), enabled: isEnabled(i),
    ...(m.requiresTool ? { requiresTool: m.requiresTool } : {}),
    on, state: on ? c.state : "off", ...(line ? { line } : {}), ...(c.checkedAt ? { checkedAt: c.checkedAt } : {}),
    ops: [...(["say", "drop", "reopen", "files"] as const).filter((op) => hasOp(m, op))],
    ...(m.routineTag ? { routineTag: m.routineTag } : {}),
    reportRequired: !!m.report?.required, sendRepo: !!m.send?.repo, returns: returnsOf(m),
  };
}

const problemInfo = (p: Problem): IntegrationInfo => ({
  id: p.id, name: path.basename(p.dir), description: "", hasIcon: false, source: p.source, available: false, enabled: false,
  on: false, state: "off", ops: [], reportRequired: false, sendRepo: false, returns: [], problem: p.problem,
});

/** Every integration for the app (AppState.integrations, SSE "integration"), by name. */
export const infoList = (): IntegrationInfo[] =>
  [...found.valid.map(info), ...found.problems.map(problemInfo)].sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));

let last = "";
/** Tells the app when the list changed (a state, a switch, a detect, a rescan). */
export function changed() {
  const list = infoList();
  const json = JSON.stringify(list);
  if (json === last) return;
  last = json;
  broadcast("integration", list);
}

/** The routine tags, names and ids of the integrations found (shared/dullProject.ts hides their routines and steps on Dull's own project). */
export const integrationMarks = (): IntegrationMarks =>
  marksOf(found.valid.map((i) => ({ id: i.id, name: i.name, routineTag: i.manifest.routineTag })));
