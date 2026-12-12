import path from "node:path";
import type {
  BuildBefore, Routine, RoutineBuild, RoutineCategory, RoutineChangeSuggestion, RoutineStep, ProjectKind, StepFlags, StepScript, StepUse, Task, TaskRoutine,
  VersionAuthor,
} from "../../shared/types.ts";
import { nestingError } from "../../shared/routineTree.ts";
import { withIntegrationStepsBack, withoutIntegrationSteps } from "../../shared/dullProject.ts";
import { integrationMarks } from "./integrations/registry.ts";
import { normalizeTags } from "../../shared/tags.ts";
import { folderOn } from "../../shared/folders.ts";
import { LOCAL_MACHINE } from "../../shared/runner.ts";
import { db, getRoutine, getTask, saveRoutine, updateTask } from "./store.ts";
import { holdsSelf, isSelfProject } from "./seed.ts";
import { machineName } from "./machines.ts";
import { buildStepsError, normalizeParams } from "./builds.ts";
import { HttpError, badRequest, newId, now } from "./util.ts";
import { knownCategory, toCategory } from "./categories.ts";

/** Only meaningful flags survive; {} becomes undefined. `first` (a sibling list's first step) never runs in parallel. */
function normalizeFlags(f: StepFlags | undefined, first = false): StepFlags | undefined {
  const out: StepFlags = {};
  if (f?.askBeforeContinuing === true) out.askBeforeContinuing = true;
  if (typeof f?.subAgent === "string" && f.subAgent.trim()) out.subAgent = f.subAgent.trim();
  if (f?.parallel === true && !first) out.parallel = true;
  if (f?.fleet === true) out.fleet = true;
  return Object.keys(out).length ? out : undefined;
}

/** A nested routine reference: a non-empty routineId, a positive integer version (else none); name + guidelines only in task trees. */
function normalizeUse(u: unknown, tree: boolean): StepUse | undefined {
  if (!u || typeof u !== "object") return undefined;
  const x = u as Partial<StepUse>;
  const routineId = typeof x.routineId === "string" ? x.routineId.trim() : "";
  if (!routineId) return undefined;
  const out: StepUse = { routineId };
  if (Number.isInteger(x.version) && x.version! > 0) out.version = x.version;
  if (tree && typeof x.name === "string" && x.name.trim()) out.name = x.name.trim();
  if (tree && typeof x.guidelines === "string" && x.guidelines.trim()) out.guidelines = x.guidelines.trim();
  return out;
}

/** A script's folder, relative to the task's folder ("tools/build"); undefined for none, absolute paths and ".." escapes. */
export function scriptCwd(v: unknown): string | undefined {
  if (typeof v !== "string") return undefined;
  const c = v.trim().replace(/\\/g, "/");
  if (!c || /^([a-zA-Z]:|\/|~)/.test(c)) return undefined;
  const n = path.posix.normalize(c).replace(/\/+$/, "");
  return !n || n === "." || n === ".." || n.startsWith("../") ? undefined : n;
}

/** A script step's command (trimmed, inner lines kept), shell bash | pwsh, a relative cwd, timeoutSec 1..3600. */
function normalizeScript(sc: unknown): StepScript | undefined {
  if (!sc || typeof sc !== "object") return undefined;
  const x = sc as Partial<StepScript>;
  const run = typeof x.run === "string" ? x.run.replace(/\r\n/g, "\n").trim() : "";
  if (!run) return undefined;
  const out: StepScript = { run };
  if (x.shell === "bash" || x.shell === "pwsh") out.shell = x.shell;
  const cwd = scriptCwd(x.cwd);
  if (cwd) out.cwd = cwd;
  if (typeof x.timeoutSec === "number" && Number.isFinite(x.timeoutSec)) out.timeoutSec = Math.min(3600, Math.max(1, Math.round(x.timeoutSec)));
  return out;
}

/** Routine.build.before: a command (else undefined), shell, a relative cwd, timeoutSec 1..3600 (absent = 120). */
export function normalizeBefore(v: unknown): BuildBefore | undefined {
  const sc = normalizeScript(v);
  return sc ? { ...sc } : undefined;
}

/**
 * Routine.build from a request: an existing project with a folder on that computer (machineId null / "" / "local" = this
 * PC); `before` needs a command and the project's folder on this PC. Throws a 400 with the reason.
 */
export function normalizeBuild(v: unknown): RoutineBuild {
  const b = (v && typeof v === "object" ? v : {}) as Partial<RoutineBuild> & { before?: unknown };
  const project = typeof b.projectId === "string" ? db.projects.find((p) => p.id === b.projectId) : undefined;
  if (!project) throw badRequest("build.projectId must be an existing project.");
  const raw = b.machineId == null || b.machineId === "" || b.machineId === LOCAL_MACHINE ? null : String(b.machineId);
  if (!folderOn(project, raw ?? LOCAL_MACHINE)) throw badRequest(`${project.name} has no folder on ${machineName(raw ?? LOCAL_MACHINE)}.`);
  const out: RoutineBuild = { projectId: project.id, machineId: raw };
  if (b.before != null) {
    const before = normalizeBefore(b.before);
    if (!before) throw badRequest("build.before needs a command (run).");
    if (!project.path) throw badRequest(`build.before runs on this computer, and ${project.name} has no folder here.`);
    out.before = before;
  }
  return out;
}

/** A request's routine fields: Routine.build may be null (clears it). */
export type RoutineBody = Omit<Partial<Routine>, "build"> & { build?: RoutineBuild | null };

/** 400 when a routine with `build` would have a leaf step that isn't a script. */
function checkBuildSteps(selfId: string | null, steps: RoutineStep[]) {
  const e = buildStepsError(selfId, steps, db.routines);
  if (e) throw badRequest(e);
}

const lastSegment = (id: string | undefined) => id?.slice(id.lastIndexOf(".") + 1);
const prefixed = (steps: RoutineStep[], prefix: string): RoutineStep[] =>
  steps.map((s) => ({ ...s, id: prefix + s.id, ...(s.steps ? { steps: prefixed(s.steps, prefix) } : {}) }));

/**
 * Keep known ids, give new/duplicate ones fresh s<n> ids; drop untitled steps; keep only meaningful flags. A step is a
 * nested routine (`use`) or a script (`script`), never both (use wins). `tree` (task snapshots): a nested step's resolved
 * `steps` stay, normalized the same way with ids under its own ("s2.s1"); saved routines never keep them. The first step
 * of every sibling list loses flags.parallel (nothing before it to run alongside).
 */
export function normalizeSteps(steps: Partial<RoutineStep>[], known: RoutineStep[] = [], tree = false): RoutineStep[] {
  const used = new Set<string>();
  let n = Math.max(0, ...[...known, ...steps].map((s) => Number(/^s(\d+)$/.exec(s.id ?? "")?.[1] ?? 0)));
  return steps.filter((s) => s.title?.trim()).map((s, i) => {
    let id = s.id && /^[\w-]{1,40}$/.test(s.id) && s.id !== "new" && !used.has(s.id) ? s.id : "";
    if (!id) id = `s${++n}`;
    used.add(id);
    const flags = normalizeFlags(s.flags, i === 0);
    const use = normalizeUse(s.use, tree);
    const script = use ? undefined : normalizeScript(s.script);
    const kids = tree && use && Array.isArray(s.steps)
      ? prefixed(normalizeSteps(s.steps.map((c) => ({ ...c, id: lastSegment(c.id) })), [], true), `${id}.`) : undefined;
    return {
      id, title: s.title!.trim(), detail: (s.detail ?? "").trim(),
      ...(flags ? { flags } : {}), ...(use ? { use } : {}), ...(script ? { script } : {}), ...(kids ? { steps: kids } : {}),
    };
  });
}

/**
 * A started task's resolved tree as routine steps to save: a resolved nested step keeps its version only where the saved
 * routine pinned it (resolving records the version used; a parent follows its child's latest otherwise). normalizeSteps
 * then drops the resolved steps.
 */
export function unresolved(steps: RoutineStep[], base: RoutineStep[] = []): RoutineStep[] {
  return steps.map((s) => {
    if (!s.use || !s.steps) return s;
    const pinned = base.find((b) => b.id === s.id && b.use?.routineId === s.use!.routineId)?.use?.version;
    return { ...s, use: { routineId: s.use.routineId, ...(pinned ? { version: pinned } : {}) } };
  });
}

/**
 * 400 when the steps nest an unknown or archived routine, make a cycle or nest too deep. `allowArchived` (Restore): an
 * old version may nest a routine archived since; it still runs (resolveTree), so only a missing one is refused.
 */
function checkNesting(selfId: string | null, steps: RoutineStep[], allowArchived = false) {
  const routines = allowArchived ? db.routines.map((r) => (r.archived ? { ...r, archived: false } : r)) : db.routines;
  const e = nestingError(selfId, steps, routines);
  if (e) throw badRequest(e);
}

/** The owner's versions: REST create / edit / restore, Save as routine, an accepted agent suggestion. */
export const OWNER: VersionAuthor = { by: "owner" };

export type Content = { whenToUse: string; steps: RoutineStep[]; guidelines: string };
/** What makes two steps the same content (defaults count as unset). */
export const stepKey = (s: RoutineStep) => [
  s.id, s.title.trim(), s.detail.trim(), !!s.flags?.askBeforeContinuing, s.flags?.subAgent ?? "", !!s.flags?.parallel, !!s.flags?.fleet,
  s.use ? [s.use.routineId, s.use.version ?? 0] : null,
  s.script ? [s.script.run, s.script.shell ?? "bash", s.script.cwd ?? "", s.script.timeoutSec ?? 600] : null,
];
const sameContent = (a: Content, b: Content) =>
  a.whenToUse.trim() === b.whenToUse.trim() && a.guidelines.trim() === b.guidelines.trim() &&
  JSON.stringify(a.steps.map(stepKey)) === JSON.stringify(b.steps.map(stepKey));

export function createRoutine(body: RoutineBody & { name: string }, note = "Created", author: VersionAuthor = OWNER): Routine {
  if (!body.name?.trim()) throw badRequest("Name is required.");
  const slug = body.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 32) || "routine";
  const id = db.routines.some((r) => r.id === slug) ? `${slug}-${newId("").slice(1, 5)}` : slug;
  const steps = normalizeSteps(body.steps ?? []);
  checkNesting(null, steps);
  const params = normalizeParams(body.params);
  const build = body.build ? normalizeBuild(body.build) : undefined;
  if (build) checkBuildSteps(null, steps);
  return saveRoutine({
    ...(params.length ? { params } : {}), ...(build ? { build } : {}),
    id, name: body.name.trim(), category: toCategory(body.category),
    whenToUse: body.whenToUse ?? "", steps,
    guidelines: body.guidelines ?? "", projectKinds: (body.projectKinds ?? []) as ProjectKind[], tags: normalizeTags(body.tags),
    version: 1, versionNote: note, versionAuthor: { ...author }, versionAt: now(), history: [],
    stats: { runs: 0, done: 0, failed: 0 }, archived: false, createdAt: now(), updatedAt: now(),
  });
}

/**
 * Content changes (whenToUse / steps incl. flags, nested routines and scripts / guidelines) create a new version by
 * `author`; the old one moves into history. Changed steps must nest valid routines (checkNesting). Name, category,
 * project kinds, tags, archived, favorite, params and build apply without a version. A build routine's steps stay scripts
 * only. `favorite` is the owner's (REST PATCH); save_routine never passes it.
 */
export function updateRoutine(id: string, body: RoutineBody & { note?: string }, author: VersionAuthor = OWNER): Routine {
  const r = getRoutine(id);
  const category = body.category === undefined ? undefined : knownCategory(body.category); // a legacy group maps
  if (body.category !== undefined && !category) throw badRequest("Unknown category.");
  if (body.favorite !== undefined && typeof body.favorite !== "boolean") throw badRequest("favorite must be true or false.");
  const next: Content = {
    whenToUse: body.whenToUse ?? r.whenToUse,
    steps: body.steps ? normalizeSteps(body.steps, r.steps) : r.steps,
    guidelines: body.guidelines ?? r.guidelines,
  };
  const changed = !sameContent(next, r);
  if (changed && body.steps) checkNesting(r.id, next.steps);
  const params = body.params !== undefined ? normalizeParams(body.params) : undefined;
  const build = body.build === undefined ? r.build : body.build === null ? undefined : normalizeBuild(body.build);
  if (build && (body.build || (changed && body.steps))) checkBuildSteps(r.id, next.steps);
  if (params) { if (params.length) r.params = params; else delete r.params; }
  if (build) r.build = build;
  else delete r.build;
  if (body.name !== undefined) r.name = body.name.trim() || r.name;
  if (category) r.category = category;
  if (body.projectKinds !== undefined) r.projectKinds = body.projectKinds;
  if (body.tags !== undefined) r.tags = normalizeTags(body.tags);
  if (body.archived !== undefined) r.archived = body.archived;
  if (body.favorite === true) r.favorite = true;
  else if (body.favorite === false) delete r.favorite;
  if (changed) newVersion(r, next, body.note || "Edited", author);
  return saveRoutine(r);
}

function newVersion(r: Routine, next: Content, note: string, author: VersionAuthor) {
  r.history.unshift({
    version: r.version, ...(r.versionAuthor ? { author: r.versionAuthor } : {}), whenToUse: r.whenToUse, steps: r.steps, guidelines: r.guidelines,
    note: r.versionNote ?? "", at: r.versionAt ?? r.updatedAt,
  });
  Object.assign(r, next, { version: r.version + 1, versionNote: note, versionAuthor: { ...author }, versionAt: now() });
}

/**
 * Restore (POST /api/routines/:id/restore): v(N+1) with an older version's whenToUse, steps and guidelines. 400 for an
 * unknown version, the current one, or one with the current content; a nested routine archived since is fine, a deleted
 * one is a 400 (as is a cycle made since).
 */
export function restoreRoutine(id: string, version: unknown, author: VersionAuthor = OWNER): Routine {
  const r = getRoutine(id);
  if (typeof version !== "number" || !Number.isInteger(version)) throw badRequest("version must be a version number.");
  if (version === r.version) throw badRequest(`v${version} is the current version.`);
  const old = r.history.find((h) => h.version === version);
  if (!old) throw badRequest(`${r.name} has no v${version}.`);
  const next: Content = { whenToUse: old.whenToUse, steps: normalizeSteps(old.steps, r.steps), guidelines: old.guidelines };
  if (sameContent(next, r)) throw badRequest(`v${version} is the same as the current version.`);
  checkNesting(r.id, next.steps, true);
  newVersion(r, next, `Restored v${version}`, author);
  return saveRoutine(r);
}

/**
 * Snapshot for a task, marking whether it differs from the saved routine. No saved routine behind it = custom. Nested
 * routines stay references until the task starts (agent.ts start resolves them); a tree already resolved stays. `self`
 * (a task on Dull's own project): without integration steps, compared with the saved routine without them.
 */
export function normalizeTaskRoutine(tr: TaskRoutine | null, self = false): TaskRoutine | null {
  if (!tr) return null;
  const saved = tr.routineId ? db.routines.find((r) => r.id === tr.routineId) : undefined;
  const marks = integrationMarks();
  const strip = (list: RoutineStep[]) => (self ? withoutIntegrationSteps(list, db.routines, marks) : list);
  const steps = strip(normalizeSteps(tr.steps ?? [], saved?.steps, true));
  const category = saved ? undefined : knownCategory(tr.category); // a legacy group maps
  const out: TaskRoutine = {
    routineId: saved ? saved.id : null,
    name: tr.name?.trim() || saved?.name || "Custom routine",
    whenToUse: tr.whenToUse ?? saved?.whenToUse ?? "",
    steps,
    guidelines: tr.guidelines ?? "",
    baseVersion: saved ? (tr.baseVersion ?? saved.version) : null,
    modified: false,
    custom: !saved,
    ...(category ? { category } : {}),
  };
  out.modified = !saved || saved.version !== out.baseVersion || !sameContent(out, { ...saved, steps: strip(saved.steps) });
  return out;
}

/** The task is on Dull's own project (shared/dullProject.ts: its routines run without integration steps). */
export function onSelfProject(t: Pick<Task, "projectId">): boolean {
  const p = t.projectId ? db.projects.find((x) => x.id === t.projectId) : undefined;
  return !!p && isSelfProject(p);
}

/** Dull's own work: a task on its project, or a no-project task whose folder holds this repo (it never goes to the fleet). */
export const selfTask = (t: Pick<Task, "projectId" | "folder">) => onSelfProject(t) || (!t.projectId && !!t.folder && holdsSelf(t.folder));

/**
 * Save the task's routine snapshot: as a new version of its routine, or as a brand-new routine. A new version saved from a
 * task on Dull's own project gets the routine's integration steps back, so other projects keep them.
 */
export function saveTaskRoutine(taskId: string, name?: string): Routine {
  const t = getTask(taskId);
  const tr = t.routine;
  if (!tr) throw badRequest("This task has no routine.");
  const saved = db.routines.find((x) => x.id === tr.routineId);
  let steps = unresolved(tr.steps, saved?.steps);
  let r: Routine;
  if (tr.routineId && !name) {
    if (saved && onSelfProject(t)) steps = withIntegrationStepsBack(steps, saved.steps, db.routines, integrationMarks());
    r = updateRoutine(tr.routineId, { whenToUse: tr.whenToUse, steps, guidelines: tr.guidelines, note: `Adjusted for "${t.title}"` });
  } else {
    const base = tr.routineId ? db.routines.find((x) => x.id === tr.routineId) : undefined; // a variant keeps its base's tags
    r = createRoutine({ name: name || tr.name, category: routineCategoryFor(t), whenToUse: tr.whenToUse, steps, guidelines: tr.guidelines, tags: base?.tags }, `Created from "${t.title}"`);
  }
  linkTask(t, r);
  return r;
}

/** On start: a custom routine not saved yet becomes a new Routine and the task links to it (custom stays true). */
export function saveCustomRoutine(taskId: string): Routine | null {
  const tr = getTask(taskId).routine;
  if (!tr?.custom || tr.routineId) return null;
  return saveTaskRoutine(taskId);
}

export function applyOptimization(taskId: string, asNewRoutine?: boolean, name?: string): Routine {
  const t = getTask(taskId);
  const o = t.optimization;
  if (!o) throw badRequest("Run Improve routine first.");
  const base = o.routineId ? db.routines.find((x) => x.id === o.routineId) : undefined;
  const steps = base && !asNewRoutine && onSelfProject(t) ? withIntegrationStepsBack(o.steps, base.steps, db.routines, integrationMarks()) : o.steps;
  const content = { whenToUse: o.whenToUse, steps, guidelines: o.guidelines };
  const author: VersionAuthor = { by: "optimizer", taskId };
  const r = base && !asNewRoutine
    ? updateRoutine(base.id, { ...content, note: `Improved after "${t.title}": ${o.summary}`.slice(0, 300) }, author)
    : createRoutine({ name: name || `${t.routine?.name ?? "Routine"} (improved)`, ...content, category: base?.category ?? routineCategoryFor(t), projectKinds: base?.projectKinds ?? [], tags: base?.tags }, `Created from "${t.title}"`, author);
  updateTask(taskId, (x) => {
    x.optimization = null;
    for (const s of x.suggestions) if (s.status === "open") s.status = "dismissed";
  });
  return r;
}

// ---------- agent suggestions (suggest_routine_change) ----------
const lines = (text: string) => text.split("\n").map((l) => l.trim()).filter(Boolean);

/** The step without flags.parallel (flags dropped when nothing else is left). */
function withoutParallel(s: RoutineStep): RoutineStep {
  if (!s.flags?.parallel) return s;
  const { parallel: _, ...flags } = s.flags;
  const { flags: __, ...rest } = s;
  return Object.keys(flags).length ? { ...rest, flags } : rest;
}

/**
 * Routine content with an agent's suggestion applied (pure; mirrors the web's preview in features/routines/model.ts):
 * add = a new step after stepId (or at the end), remove / edit = that step (edit replaces its title), guideline = a new
 * guideline line (a bullet when the last line is one). null when the step it names is gone or the text is empty.
 * Parallel groups stay intact (docs/PARALLEL.md §5): a step added between two members joins their group; removing a
 * group's head makes the next member the head.
 */
export function applySuggestion(
  r: Pick<Routine, "steps" | "guidelines">, s: Pick<RoutineChangeSuggestion, "change" | "stepId" | "text">,
): Pick<Routine, "steps" | "guidelines"> | null {
  const text = s.text.trim();
  const at = s.stepId ? r.steps.findIndex((x) => x.id === s.stepId) : -1;
  switch (s.change) {
    case "add": {
      if (!text) return null;
      const i = at >= 0 ? at + 1 : r.steps.length;
      const step: Partial<RoutineStep> = { title: text, detail: "", ...(r.steps[i]?.flags?.parallel ? { flags: { parallel: true } } : {}) };
      return { steps: normalizeSteps([...r.steps.slice(0, i), step, ...r.steps.slice(i)], r.steps), guidelines: r.guidelines };
    }
    case "remove": {
      if (at < 0) return null;
      const headGone = !r.steps[at].flags?.parallel;
      const steps = r.steps.filter((_, i) => i !== at).map((x, i) => (i === at && headGone ? withoutParallel(x) : x));
      return { steps, guidelines: r.guidelines };
    }
    case "edit":
      return at < 0 || !text ? null : { steps: r.steps.map((x, i) => (i === at ? { ...x, title: text } : x)), guidelines: r.guidelines };
    case "guideline": {
      if (!text) return null;
      const bullet = lines(r.guidelines).at(-1)?.startsWith("- ") && !text.startsWith("- ") ? "- " : "";
      return { steps: r.steps, guidelines: [r.guidelines.trimEnd(), `${bullet}${text}`].filter(Boolean).join("\n") };
    }
  }
}

/** PATCH …/suggestions/:sid: accepted applies the change to the task's saved routine (version N+1); not reversible. */
export function setSuggestionStatus(taskId: string, suggestionId: string, status: unknown): Task {
  if (status !== "accepted" && status !== "dismissed" && status !== "open") throw badRequest('status must be "accepted", "dismissed" or "open".');
  const t = getTask(taskId);
  const s = t.suggestions.find((x) => x.id === suggestionId);
  if (!s) throw new HttpError(404, "Suggestion not found");
  if (s.status === status) return t;
  if (s.status === "accepted") throw badRequest("This suggestion is already in the routine.");
  if (status !== "accepted") return updateTask(taskId, () => { s.status = status; });
  const routine = t.routine?.routineId ? db.routines.find((r) => r.id === t.routine!.routineId) : undefined;
  if (!routine) throw badRequest("This task's routine isn't in the library.");
  const next = applySuggestion(routine, s);
  if (!next) throw badRequest("That step isn't in the routine any more. Dismiss the suggestion instead.");
  const r = updateRoutine(routine.id, { ...next, note: `Agent suggestion from "${t.title}"`.slice(0, 300) });
  return updateTask(taskId, () => { s.status = "accepted"; s.acceptedVersion = r.version; });
}

/** Optimizer Discard: the proposal goes; the routine stays as it is. */
export function discardOptimization(taskId: string): Task {
  return updateTask(taskId, (t) => { t.optimization = null; });
}

/** Category for a routine saved from a task: the owner's pick, else the suggester's, else quick. */
function routineCategoryFor(t: Task): RoutineCategory {
  return t.routine?.category ?? t.routineSuggestion?.category ?? "quick";
}

function linkTask(t: Task, r: Routine) {
  updateTask(t.id, (x) => {
    if (x.routine) Object.assign(x.routine, { routineId: r.id, name: r.name, baseVersion: r.version, modified: false });
  });
}
