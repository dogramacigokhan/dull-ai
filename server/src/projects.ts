// Project rules shared by the REST routes (index.ts) and the Dull agent's create_project / set_project_folder
// (dullAgent.ts): a folder per computer (docs/MACHINES.md §7), one project per folder on each computer, the computer a
// task runs on.
import fs from "node:fs";
import path from "node:path";
import type { Project, ProjectKind, StoredInspection } from "../../shared/types.ts";
import { LOCAL_MACHINE } from "../../shared/runner.ts";
import { defaultMachine, folderOn, taskMachine } from "../../shared/folders.ts";
import { claudeProjectId } from "../../shared/projects.ts";
import { db, isPullEvery, saveProject, saveTask } from "./store.ts";
import { isSelfProject } from "./seed.ts";
import { pumpQueue, reopenProjectSessions } from "./agent.ts";
import { findMachine, machineFolder, machineName } from "./machines.ts";
import { badRequest, newId, now, pick } from "./util.ts";

export const KINDS: [ProjectKind, ...ProjectKind[]] = ["unity", "react-native", "web", "js-game", "other"];

/** The latest Inspect per folder (lower-case path): stored on that project, or on the project added right after it. */
export const inspections = new Map<string, StoredInspection>();

/** A project's kind from its folder's files (Unity's ProjectSettings, package.json dependencies). */
export function guessKind(dir: string): ProjectKind {
  if (fs.existsSync(path.join(dir, "ProjectSettings", "ProjectVersion.txt"))) return "unity";
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
    const deps = { ...pkg.dependencies, ...pkg.devDependencies };
    if (deps["react-native"] || deps.expo) return "react-native";
    if (deps.three || deps.phaser || deps["pixi.js"] || deps.excalibur || deps.kaboom || deps.babylonjs || deps["@babylonjs/core"]) return "js-game";
    if (deps.react || deps.vite || deps.next || deps.vue || deps.svelte) return "web";
  } catch { /* no package.json */ }
  return "other";
}

/** This PC's folder of a project (Project.path): "" = none, else an existing folder (resolved, forward slashes). */
export function pcFolder(raw: unknown): string {
  const s = String(raw ?? "").trim();
  if (!s) return "";
  const p = path.resolve(s).replace(/\\/g, "/");
  if (!fs.existsSync(p) || !fs.statSync(p).isDirectory()) throw badRequest("Folder not found on this computer.");
  return p;
}
/**
 * Project.machinePaths from a request, merged onto `prev` per machine: a path sets that machine's folder (machineFolder:
 * absolute, inside its roots), "" / null removes it. 400 for This PC (its folder is `path`) or an unknown machine.
 */
export function machinePathsOf(raw: unknown, prev: Record<string, string> = {}): Record<string, string> {
  if (raw === null || raw === undefined) return { ...prev };
  if (typeof raw !== "object" || Array.isArray(raw)) throw badRequest("machinePaths must be an object: { <machineId>: <folder> }.");
  const next = { ...prev };
  for (const [id, v] of Object.entries(raw)) {
    const m = id === LOCAL_MACHINE ? undefined : findMachine(id);
    if (!m) throw badRequest(id === LOCAL_MACHINE ? "This computer's folder is the project's path." : "Unknown machine.");
    if (v === null || v === "" || (typeof v === "string" && !v.trim())) delete next[id];
    else next[id] = machineFolder(v, m);
  }
  return next;
}
/** One project per folder on each computer. */
export function assertNewFolders(pc: string, paths: Record<string, string>, selfId?: string) {
  const same = (a: string | null, b: string) => !!a && a.toLowerCase() === b.toLowerCase();
  for (const x of db.projects.filter((x) => x.id !== selfId)) {
    if (pc && same(folderOn(x, LOCAL_MACHINE), pc)) throw badRequest(`That folder on this computer is already ${x.name}.`);
    for (const [id, f] of Object.entries(paths))
      if (same(folderOn(x, id), f)) throw badRequest(`That folder on ${machineName(id)} is already ${x.name}.`);
  }
}

/**
 * Task.machineId from a request for a task of `project`: undefined = the project's default computer, null / "" / "local" =
 * this PC; it must be one the project has a folder on (400 otherwise). Without a project only this PC. null = this PC.
 */
export function taskMachineOf(project: Project | null, v: unknown): string | null {
  if (!project) {
    if (v !== undefined && v !== null && v !== "" && v !== LOCAL_MACHINE) throw badRequest("A task without a project runs on this computer.");
    return null;
  }
  const id = v === undefined ? (defaultMachine(project) ?? LOCAL_MACHINE) : !v ? LOCAL_MACHINE : String(v);
  if (!folderOn(project, id)) throw badRequest(`${project.name} has no folder on ${machineName(id)}.`);
  return id === LOCAL_MACHINE ? null : id;
}

/** null / "" = none; otherwise an existing routine id. */
export function defaultRoutine(v: unknown): string | null {
  if (v === null || v === "") return null;
  if (typeof v !== "string" || !db.routines.some((r) => r.id === v)) throw badRequest("Unknown routine.");
  return v;
}

/**
 * POST /api/projects, and the Dull agent's create_project: a folder on this PC (path, existing) and / or on paired
 * machines (machinePaths), one project per folder on each computer. Defaults: name = the folder's name, kind = a guess from
 * this PC's folder (an unknown kind is guessed too), exclusive = Unity only, no default routine. The id is the name slugged
 * (a random suffix when taken). This PC's latest Inspect of the folder is kept on it.
 */
export function createProject(body: unknown): Project {
  const b = (body ?? {}) as Record<string, any>;
  const pc = pcFolder(b.path);
  const paths = machinePathsOf(b.machinePaths);
  const first = pc || Object.values(paths)[0];
  if (!first) throw badRequest("Add the project's folder on this computer or on a paired machine.");
  assertNewFolders(pc, paths);
  const name = String(b.name || path.posix.basename(first)).trim();
  let id = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "project";
  if (db.projects.some((x) => x.id === id)) id = `${id}-${newId("").slice(1, 5)}`;
  const kind: ProjectKind = KINDS.includes(b.kind) ? b.kind : pc ? guessKind(pc) : "other";
  const inspection = pc ? inspections.get(pc.toLowerCase()) : undefined;
  const routineId = b.defaultRoutineId === undefined ? null : defaultRoutine(b.defaultRoutineId);
  return saveProject({
    id, name, path: pc, ...(Object.keys(paths).length ? { machinePaths: paths } : {}), kind, description: String(b.description ?? ""),
    exclusive: typeof b.exclusive === "boolean" ? b.exclusive : kind === "unity", ...(routineId ? { defaultRoutineId: routineId } : {}),
    ...(inspection ? { inspection } : {}), createdAt: now(),
  });
}

/** Project.machineCheck from a request (d-0070): a command, trimmed, ≤ 300 chars; "" / null = none (undefined). */
export function machineCheckOf(raw: unknown): string | undefined {
  if (raw === null) return undefined;
  if (typeof raw !== "string") throw badRequest('machineCheck must be a command, or "" to clear it.');
  const s = raw.trim();
  if (s.length > 300) throw badRequest("The machine check is longer than 300 characters: commit a script and call that.");
  return s || undefined;
}

/** Project.claudeProject from a request (d-0172): a claude.ai project link or bare uuid -> the uuid; "" / null = none (undefined). */
export function claudeProjectOf(raw: unknown): string | undefined {
  if (raw === null || (typeof raw === "string" && !raw.trim())) return undefined;
  const id = typeof raw === "string" ? claudeProjectId(raw) : null;
  if (!id) throw badRequest('claudeProject must be a claude.ai project link (https://claude.ai/project/<id>), or "" to clear it.');
  return id;
}

/**
 * A coordinator's set_claude_project (d-0172, scoped in d-0197's audit): the uuid to store (null clears it) or why not.
 * Linking, any project: the Project's uuid must be in one of the owner's messages on the calling task (ownerTexts), so an
 * agent can't link a Project of its own choosing. Clearing: the task's own project only (another one's in Edit project).
 */
export function coordinatorClaudeLink(p: Pick<Project, "id" | "name">, taskProjectId: string | null, link: string,
  ownerTexts: readonly string[]): { uuid: string | null } | { refused: string } {
  if (!link.trim()) {
    return p.id === taskProjectId ? { uuid: null }
      : { refused: `Only this task's own project's link can be cleared here; the owner clears ${p.name}'s in Edit project.` };
  }
  const uuid = claudeProjectId(link);
  if (!uuid) return { refused: 'Not a claude.ai Project link (https://claude.ai/project/<id>) or id; "" clears the link.' };
  if (!ownerTexts.some((t) => t.toLowerCase().includes(uuid)))
    return { refused: "The owner has to give this Project's link in this task's thread: ask them to paste it there, then call again." };
  return { uuid };
}

/**
 * PATCH /api/projects/:id, and the Dull agent's set_project_folder / set_project_pull / set_project_check /
 * set_claude_project: name, description, exclusive, kind, defaultRoutineId, path (this PC's folder), machinePaths (merged
 * per machine), autoPull { every }, machineCheck and claudeProject ("" / null clears either; the rest stays the
 * server's). 400 (nothing saved) when no folder is left, for Dull's own project, when a computer whose folder goes or
 * changes has a running / waiting / queued task of the project, for a pull without a folder on this PC, or for a
 * claudeProject that is no claude.ai project link. Drafts on a computer that lost its folder move to the project's
 * default one.
 */
export function updateProject(p: Project, body: unknown): Project {
  const { path: newPath, machinePaths: newPaths, autoPull, machineCheck, claudeProject, ...b } = pick<Project>(body,
    ["name", "description", "exclusive", "kind", "path", "machinePaths", "defaultRoutineId", "autoPull", "machineCheck", "claudeProject"]);
  if (b.kind && !KINDS.includes(b.kind)) throw badRequest("Unknown kind.");
  const check = machineCheck !== undefined ? machineCheckOf(machineCheck) : p.machineCheck;
  const linked = claudeProject !== undefined ? claudeProjectOf(claudeProject) : p.claudeProject;
  if (b.defaultRoutineId !== undefined) b.defaultRoutineId = defaultRoutine(b.defaultRoutineId);
  if (autoPull !== undefined && isSelfProject(p)) throw badRequest("Dull's own pull setting is in Settings › About.");
  if (autoPull !== undefined && !isPullEvery(autoPull?.every)) throw badRequest('autoPull.every must be "hourly", "2h", "12h", "daily" or "never".');
  const pc = newPath !== undefined ? pcFolder(newPath) : p.path;
  if (autoPull && autoPull.every !== "never" && !pc) throw badRequest("Pull updates needs the project's folder on this computer.");
  const paths = newPaths !== undefined ? machinePathsOf(newPaths, p.machinePaths) : { ...p.machinePaths };
  if (!pc && !Object.keys(paths).length) throw badRequest("A project needs a folder on at least one computer.");
  if (isSelfProject(p) && (pc !== p.path || Object.keys(paths).length)) throw badRequest("Dull itself runs on this computer, in this folder.");
  const next = { path: pc, machinePaths: paths };
  // a computer whose folder goes or changes: none of the project's tasks may run or wait there (they'd lose their folder)
  const moved = [LOCAL_MACHINE, ...Object.keys(p.machinePaths ?? {})].filter((id) => folderOn(p, id) && folderOn(p, id) !== folderOn(next, id));
  for (const id of moved)
    if (db.tasks.some((t) => t.projectId === p.id && taskMachine(t) === id && ["running", "waiting", "queued"].includes(t.status)))
      throw badRequest(`Stop this project's tasks on ${machineName(id)} first.`);
  assertNewFolders(pc, paths, p.id);
  if (pc.toLowerCase() !== p.path.toLowerCase()) { // another folder: the old facts and pull status don't apply
    delete p.inspection;
    if (p.autoPull) p.autoPull = { every: p.autoPull.every };
  }
  if (autoPull) p.autoPull = { ...p.autoPull, every: autoPull.every };
  p.path = pc;
  if (Object.keys(paths).length) p.machinePaths = paths;
  else delete p.machinePaths;
  if (check) p.machineCheck = check;
  else delete p.machineCheck;
  const relinked = (linked ?? undefined) !== p.claudeProject;
  if (linked) p.claudeProject = linked;
  else delete p.claudeProject;
  Object.assign(p, b);
  saveProject(p);
  if (relinked) reopenProjectSessions(p.id); // live sessions keep their start env: they reopen when idle (d-0172)
  // drafts on a computer that lost its folder move to the project's default one
  for (const t of db.tasks.filter((t) => t.projectId === p.id && t.status === "draft" && !folderOn(p, taskMachine(t)))) {
    t.machineId = taskMachineOf(p, undefined);
    saveTask(t);
  }
  if (b.exclusive === false) pumpQueue(); // its queued tasks may run now
  return p;
}
