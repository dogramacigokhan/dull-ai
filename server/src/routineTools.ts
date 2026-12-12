// Routine tools for agents (docs/NESTED.md §3): coordinators (agent.ts) and the Dull agent (dullAgent.ts) read the
// library and save routines themselves. Owner, 2026-11-14: fully automatic: every save applies at once as a new version
// (author = the agent), scripts included, and the owner undoes it with Restore; since d-0103 (owner, 2026-12-02) a save that
// makes the server run a new command, and add_tool's CLI, are reviewed by a reviewer sub-agent and approved by the owner
// first, with the agent's `why` (CommandGate, commandReview.ts). Tags (owner, 2026-11-14): agents read and
// keep the tags of routines (save_routine) and tools (list_tools, get_tool; set_tool_tags).
// add_tool (owner, 2026-11-17): agents register a missing CLI or note; uses-creds and auto-approve stay off (the owner's).
// Deleting or editing a tool needs the owner's OK (owner, 2026-11-22; toolChanges.ts): coordinators ask with
// request_tool_change, the Dull agent applies it with delete_tool / update_tool.
import { tool } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import type {
  ApprovalCommand, Capability, CommandApproval, Machine, Project, ProjectKind, Routine, RoutineBuild, RoutineCategory, RoutineParam, RoutineStep, Task,
  VersionAuthor,
} from "../../shared/types.ts";
import { LOCAL_MACHINE } from "../../shared/runner.ts";
import { joinedFlags, resolveTree, stageLabels, stepCounts, usedIn } from "../../shared/routineTree.ts";
import { normalizeTags } from "../../shared/tags.ts";
import { findProject } from "../../shared/projects.ts";
import { db, saveCapability } from "./store.ts";
import { detect, newCapability } from "./capabilities.ts";
import { listMachines } from "./machines.ts";
import { createRoutine, normalizeBefore, normalizeSteps, stepKey, updateRoutine, type Content } from "./routines.ts";
import { CATEGORIES } from "./categories.ts";
import { normalizeParams } from "./builds.ts";
import { machineName } from "./machines.ts";
import { clip, LOCAL_NAME_LOWER, oneLine } from "./util.ts";
import { DULL_AGENT } from "./messages.ts";
import { switchedOnBy, toolIntegrationNote } from "./integrations/registry.ts";

const PROJECT_KINDS = ["unity", "react-native", "web", "js-game", "other"] as const satisfies readonly ProjectKind[];

// ---------- text (pure) ----------
const nameOf = (id: string, routines: Routine[]) => routines.find((r) => r.id === id)?.name ?? id;
const minute = (iso: string) => `${iso.slice(0, 16).replace("T", " ")} UTC`;
/** "a, b", or "none" (general-purpose) */
export const tagsText = (tags: string[]) => tags.join(", ") || "none";

/** A step on a list line: a nested routine `Title → name`, a script `Title [script]`. */
function stepLabel(s: RoutineStep, routines: Routine[]): string {
  if (s.use) return `${s.title} → ${nameOf(s.use.routineId, routines)}${s.use.version ? ` v${s.use.version}` : ""}`;
  return s.script ? `${s.title} [script]` : s.title;
}

/** "1. Plan; 2a. iOS [script]; 2b. Android [script]; 3. Ship": stage numbers, a parallel group's members lettered. */
const stepsLine = (steps: RoutineStep[], routines: Routine[]) => {
  const labels = stageLabels(joinedFlags(steps));
  return steps.map((s, i) => `${labels[i]}. ${stepLabel(s, routines)}`).join("; ");
};

/** "3 steps (1 script, 1 nested)", "4 steps (2 parallel)" */
export function countsText(steps: RoutineStep[]): string {
  const c = stepCounts(steps);
  const kinds = [c.parallel && `${c.parallel} parallel`, c.scripted && `${c.scripted} script${c.scripted === 1 ? "" : "s"}`, c.nested && `${c.nested} nested`].filter(Boolean);
  return `${c.steps} step${c.steps === 1 ? "" : "s"}${kinds.length ? ` (${kinds.join(", ")})` : ""}`;
}

/** Who made a version, for agents: absent = the owner (versions from before authors were recorded). */
export function authorText(a: VersionAuthor | undefined, tasks: Pick<Task, "id" | "title">[] = []): string {
  const task = a?.taskId ? tasks.find((t) => t.id === a.taskId) : undefined;
  const from = a?.taskId ? ` from task ${a.taskId}${task ? ` "${clip(task.title, 60)}"` : ""}` : "";
  if (!a || a.by === "owner") return "the owner";
  if (a.by === "optimizer") return `the optimizer${from}`;
  return `${a.agentId === DULL_AGENT ? "the Dull agent" : `agent ${a.agentId ?? "?"}`}${from}`;
}

/** "BUILD (choice development|release, default development)", "RUN (toggle, default off)", "BRANCH (branch, default master)". */
export function paramText(p: RoutineParam): string {
  const values = p.kind === "choice" ? ` ${(p.options ?? []).map((o) => o.value).join("|")}` : "";
  return `${p.key} "${p.label}" (${p.kind}${values}, default ${p.default})`;
}

/** "build: MyGame on Mac (first a script on this PC)" — a build routine's line for agents. */
export function buildText(b: RoutineBuild, projects: Pick<Project, "id" | "name">[]): string {
  const project = projects.find((p) => p.id === b.projectId)?.name ?? b.projectId;
  return `build: ${project} on ${machineName(b.machineId ?? LOCAL_MACHINE)}${b.before ? ` (first a script on ${LOCAL_NAME_LOWER})` : ""}, scripts only, start it with start_build`;
}

/** list_routines: one line per routine in use (archived ones left out); tags only when it has some. */
export function listRoutinesText(routines: Routine[], projects: Pick<Project, "id" | "name">[] = []): string {
  return routines.filter((r) => !r.archived).map((r) => [
    `- ${r.name} (${r.id})`, r.category, `v${r.version}`, r.tags.length ? `tags: ${tagsText(r.tags)}` : "",
    r.build ? buildText(r.build, projects) : "",
    r.params?.length ? `params: ${r.params.map(paramText).join(", ")}` : "",
    `runs ${r.stats.runs}${r.stats.lastRunAt ? `, last ${r.stats.lastRunAt.slice(0, 10)}` : ""}`,
    `When: ${clip(oneLine(r.whenToUse), 160) || "-"}`,
    `Steps: ${stepsLine(r.steps, routines) || "-"}`,
  ].filter(Boolean).join(" · ")).join("\n") || "(no routines yet)";
}

/** A step as save_routine takes it: id, title, detail, flags, use, script (no resolved steps). */
const stepJson = (s: RoutineStep) =>
  JSON.stringify({ id: s.id, title: s.title, ...(s.detail ? { detail: s.detail } : {}), ...(s.flags ? { flags: s.flags } : {}), ...(s.use ? { use: s.use } : {}), ...(s.script ? { script: s.script } : {}) });

/** get_routine: a version in full (current by default; null = no such version) + recent versions + where it is nested. */
export function routineDetailText(
  r: Routine, routines: Routine[], tasks: Pick<Task, "id" | "title">[], version?: number, projects: Pick<Project, "id" | "name">[] = [],
): string | null {
  const old = version !== undefined && version !== r.version ? r.history.find((h) => h.version === version) : undefined;
  if (version !== undefined && version !== r.version && !old) return null;
  const v = old
    ? { version: old.version, whenToUse: old.whenToUse, steps: old.steps, guidelines: old.guidelines, note: old.note, author: old.author, at: old.at }
    : { version: r.version, whenToUse: r.whenToUse, steps: r.steps, guidelines: r.guidelines, note: r.versionNote ?? "", author: r.versionAuthor, at: r.versionAt ?? r.updatedAt };
  const s = r.stats;
  const versions = [
    { version: r.version, note: r.versionNote ?? "", author: r.versionAuthor, at: r.versionAt ?? r.updatedAt },
    ...r.history,
  ].slice(0, 6).map((h) => `- v${h.version} by ${authorText(h.author, tasks)}, ${minute(h.at)}${h.note ? `: ${clip(oneLine(h.note), 160)}` : ""}`);
  const parents = usedIn(r.id, routines);
  return [
    `# ${r.name} (${r.id}) · v${v.version}${old ? ` (an older version; current v${r.version})` : " (current)"} · ${r.category}` +
      ` · projects: ${r.projectKinds.join(", ") || "any"} · tags: ${tagsText(r.tags)}${r.archived ? " · ARCHIVED" : ""}`,
    `Runs ${s.runs} (${s.done} done, ${s.failed} failed${s.lastRunAt ? `, last ${s.lastRunAt.slice(0, 10)}` : ""})`,
    r.build ? `${buildText(r.build, projects)}. As JSON (save_routine's build): ${JSON.stringify(r.build)}` : "",
    r.params?.length ? `Params (env DULL_PARAM_<KEY> in every script step; save_routine's params): ${JSON.stringify(r.params)}` : "",
    `When to use: ${v.whenToUse.trim() || "-"}`,
    "Steps (JSON, the shape save_routine takes; a step with `script` is run by the server, one with `use` nests that routine):",
    `[\n${v.steps.map(stepJson).join(",\n")}\n]`,
    `Guidelines:${v.guidelines.trim() ? `\n${v.guidelines.trim()}` : " -"}`,
    `Versions (newest first):\n${versions.join("\n")}`,
    `Nested in: ${parents.map((p) => `${p.routine.name} (${p.routine.id})${p.version ? ` pinned v${p.version}` : ""}`).join(", ") || "-"}`,
  ].filter(Boolean).join("\n");
}

const stepList = (steps: RoutineStep[]) => steps.map((s) => `${s.id} "${clip(s.title, 40)}"`).join(", ");

/** One line on what a save changed: steps added / removed / changed / reordered, new scripts and nests, text fields. */
export function diffSummary(before: Content, after: Content, routines: Routine[]): string {
  const old = new Map(before.steps.map((s) => [s.id, s]));
  const kept = new Set(after.steps.map((s) => s.id));
  const same = (a: RoutineStep, b: RoutineStep) => JSON.stringify(stepKey(a)) === JSON.stringify(stepKey(b));
  const added = after.steps.filter((s) => !old.has(s.id));
  const removed = before.steps.filter((s) => !kept.has(s.id));
  const changed = after.steps.filter((s) => old.has(s.id) && !same(s, old.get(s.id)!));
  const order = (steps: RoutineStep[]) => steps.filter((s) => old.has(s.id) && kept.has(s.id)).map((s) => s.id).join();
  const scripts = after.steps.filter((s) => s.script && !old.get(s.id)?.script);
  const nests = after.steps.filter((s) => s.use && old.get(s.id)?.use?.routineId !== s.use.routineId);
  const parts = [
    added.length && `added ${stepList(added)}`,
    removed.length && `removed ${stepList(removed)}`,
    changed.length && `changed ${stepList(changed)}`,
    order(before.steps) !== order(after.steps) && "reordered",
    scripts.length && `now scripts: ${scripts.map((s) => s.id).join(", ")}`,
    nests.length && `nests: ${nests.map((s) => `${s.id} → ${nameOf(s.use!.routineId, routines)}`).join(", ")}`,
    before.whenToUse.trim() !== after.whenToUse.trim() && "when to use changed",
    before.guidelines.trim() !== after.guidelines.trim() && "guidelines changed",
  ].filter(Boolean);
  return parts.length ? `${parts.join("; ")}.` : "Content changed.";
}

// ---------- save_routine (core; throws Error with the reason) ----------
export interface SaveRoutineInput {
  id?: string;
  name?: string;
  whenToUse?: string;
  category?: RoutineCategory;
  projectKinds?: ProjectKind[];
  tags?: string[];
  steps?: Partial<RoutineStep>[];
  guidelines?: string;
  archived?: boolean;
  /** Not versioned; [] clears. */
  params?: Partial<RoutineParam>[];
  /** Not versioned; null clears. */
  build?: RoutineBuild | null;
  note: string;
}

// ---------- the commands a save makes the server run (pure; CommandGate) ----------
// Owner, 2026-12-02: every command an agent adds for the server to run unattended is reviewed by a reviewer sub-agent,
// then approved by the owner (agent.ts commandGate, dullApprovals.ts). Judged on the routine as the save leaves it
// (normalizeSteps, the resolved tree), so the gate and the save can't disagree: a command is new unless the routine runs
// the same text, in the same shell and folder, at the same place, under the same conditions (timeout, the owner's
// checkpoint right before it, the routine's params) now.

/**
 * Where a command runs: in the tasks that run a routine (their project folder, their computer), in a build routine's
 * project on its machine, build.before (this PC, the build project's folder), on every machine (a CLI's version check), or
 * on each computer a project's task migrates to (its machine check).
 */
export type CommandTarget =
  | { kind: "task" }
  | { kind: "build"; projectId: string; machineId: string | null }
  | { kind: "before"; projectId: string }
  | { kind: "machines" }
  | { kind: "check"; projectId: string };

/**
 * A command the server runs unattended. from = the resolved step id ("s2", "s3.s1"), "build.before", "version check" or
 * "machine check". timeoutSec: the script's own (absent = the default); stopBefore: the run stops for the owner right before
 * it (the step before asks before continuing); params: the routine's params as its scripts get them (paramsText).
 */
export interface RunCommand {
  run: string; shell: "bash" | "pwsh"; cwd?: string; target: CommandTarget; from: string;
  timeoutSec?: number; stopBefore?: boolean; params?: string;
}

/** A command a save adds; replaces = the command at the same place it takes over from; was = the same command there before, when only its conditions change. */
interface NewCommand extends RunCommand { replaces?: string; was?: RunCommand }

const targetKey = (t: CommandTarget) =>
  t.kind === "build" ? `build:${t.projectId}@${t.machineId ?? LOCAL_MACHINE}`
    : t.kind === "before" || t.kind === "check" ? `${t.kind}:${t.projectId}` : t.kind;
/** A script's timeout when it sets none (scripts.ts: steps 600 s, build.before 120 s). */
const defaultTimeout = (t: CommandTarget) => (t.kind === "before" ? 120 : t.kind === "task" || t.kind === "build" ? 600 : null);
/** Same text, shell, folder, target, timeout, checkpoint and params = the same command. */
export const commandKey = (c: RunCommand) =>
  JSON.stringify([c.run, c.shell, c.cwd ?? "", targetKey(c.target), c.timeoutSec ?? defaultTimeout(c.target), !!c.stopBefore, c.params ?? ""]);

/** What runs: a routine's steps (as saved), build and params. */
export type RoutineRun = { steps: RoutineStep[]; build?: RoutineBuild; params?: RoutineParam[] };

/** "BUILD=development|release (default development); RUN=on|off (default off)": what a routine's scripts get as DULL_PARAM_*. */
function paramsText(params: RoutineParam[] | undefined): string {
  return (params ?? []).map((p) => {
    const values = p.kind === "choice" ? (p.options ?? []).map((o) => o.value).join("|") : p.kind === "toggle" ? "on|off" : "a branch";
    return `${p.key}=${values} (default ${p.default})`;
  }).join("; ");
}

/**
 * Every command a routine's runs make the server run: each script in its resolved tree (nested routines at their pinned
 * version, else their latest; any node with a script counts) and build.before. selfId: the routine's id (null = new).
 */
export function routineCommands(r: RoutineRun, routines: Routine[], selfId: string | null): RunCommand[] {
  const out: RunCommand[] = [];
  const target: CommandTarget = r.build ? { kind: "build", projectId: r.build.projectId, machineId: r.build.machineId ?? null } : { kind: "task" };
  const params = paramsText(r.params);
  const cmd = (sc: { run: string; shell?: "bash" | "pwsh"; cwd?: string; timeoutSec?: number }, t: CommandTarget, from: string, more: Partial<RunCommand> = {}): RunCommand =>
    ({ run: sc.run, shell: sc.shell ?? "bash", ...(sc.cwd ? { cwd: sc.cwd } : {}), target: t, from, ...(sc.timeoutSec ? { timeoutSec: sc.timeoutSec } : {}), ...more });
  // stop: the run stops for the owner before the next step (scripts.ts nextBatch: a step that asks before continuing, a
  // nested routine that asks, left). A parallel group's members start together with their head; the group stops after
  // it when any member asks.
  let stop = false;
  const walk = (steps: RoutineStep[]) => {
    let groupStop = false;
    steps.forEach((s) => {
      const prev = stop;
      const before = s.flags?.parallel ? groupStop : stop;
      if (!s.flags?.parallel) groupStop = before;
      if (s.script) out.push(cmd(s.script, target, s.id, { ...(before ? { stopBefore: true } : {}), ...(params ? { params } : {}) }));
      stop = before; // a nested routine's first step starts as it does
      if (s.steps) walk(s.steps);
      else stop = false;
      stop = stop || !!s.flags?.askBeforeContinuing || (!!s.flags?.parallel && prev);
    });
  };
  walk(resolveTree(r.steps, routines, selfId));
  if (r.build?.before) out.push(cmd(r.build.before, { kind: "before", projectId: r.build.projectId }, "build.before"));
  return out;
}

/** A save's build as normalizeBuild leaves it, without its checks (the save refuses a bad one): machine "" / "local" = null. */
function buildAfter(b: RoutineBuild): RoutineBuild {
  const machineId = b.machineId == null || b.machineId === "" || b.machineId === LOCAL_MACHINE ? null : String(b.machineId);
  const before = b.before != null ? normalizeBefore(b.before) : undefined;
  return { projectId: String(b.projectId ?? ""), machineId, ...(before ? { before } : {}) };
}

/**
 * The steps, build and params a save leaves (createRoutine / updateRoutine: fields left out keep theirs; build null
 * clears; params [] clears). Throws on params the save refuses too.
 */
export function afterSave(current: RoutineRun | undefined, a: Pick<SaveRoutineInput, "steps" | "build" | "params">): RoutineRun {
  const steps = a.steps ? normalizeSteps(a.steps, current?.steps ?? []) : (current?.steps ?? []);
  const build = a.build === undefined ? current?.build : a.build === null ? undefined : buildAfter(a.build);
  const params = a.params === undefined ? current?.params : normalizeParams(a.params);
  return { steps, ...(build ? { build } : {}), ...(params?.length ? { params } : {}) };
}

/**
 * The commands a save would make the server run that the routine doesn't run now (current: undefined = a new routine),
 * deduped: a new or changed script, the same script in another shell, folder, project or machine (a build retargeted),
 * with another timeout, without the owner's checkpoint before it, with other params, a nested routine at another version,
 * a newly nested routine's scripts (asked again: conservative), build.before.
 */
export function saveCommands(
  current: (RoutineRun & { id: string }) | undefined, a: Pick<SaveRoutineInput, "steps" | "build" | "params">, routines: Routine[],
): NewCommand[] {
  const selfId = current?.id ?? null;
  const before = current ? routineCommands(current, routines, selfId) : [];
  const had = new Set(before.map(commandKey));
  const seen = new Set<string>();
  return routineCommands(afterSave(current, a), routines, selfId).flatMap((c) => {
    const k = commandKey(c);
    if (had.has(k) || seen.has(k)) return [];
    seen.add(k);
    const old = before.find((b) => b.from === c.from);
    return [{ ...c, ...(old && old.run !== c.run ? { replaces: old.run } : {}), ...(old && old.run === c.run ? { was: old } : {}) }];
  });
}

/**
 * Where and how a command runs, for the owner's card: "on Mac in MyGame's folder (each build run), folder tools, pwsh,
 * timeout 900 s, after the owner's OK at the step before, params BUILD=…".
 */
export function commandWhere(c: RunCommand, projects: Pick<Project, "id" | "name">[]): string {
  const project = (id: string) => projects.find((p) => p.id === id)?.name ?? id;
  const t = c.target;
  const place = t.kind === "task" ? "in each task that runs this routine (the task's project folder, on that task's computer)"
    : t.kind === "build" ? `on ${t.machineId && t.machineId !== LOCAL_MACHINE ? machineName(t.machineId) : LOCAL_NAME_LOWER} in ${project(t.projectId)}'s folder (each build run)`
    : t.kind === "before" ? `on ${LOCAL_NAME_LOWER} in ${project(t.projectId)}'s folder, before each build run`
    : t.kind === "check" ? `in ${project(t.projectId)}'s folder on each computer one of its tasks moves to (the machine check)`
    : `on ${LOCAL_NAME_LOWER} and each paired machine (the tool check, now and on later checks)`;
  const timeout = c.timeoutSec && c.timeoutSec !== defaultTimeout(t) ? `timeout ${c.timeoutSec} s` : "";
  return [
    place, c.cwd ? `folder ${c.cwd}` : "", c.shell === "pwsh" ? "pwsh" : "", timeout,
    c.stopBefore ? "after the owner's OK at the step before" : "", c.params ? `params ${c.params}` : "",
  ].filter(Boolean).join(", ");
}

/** One command on the approval card (shared/types.ts ApprovalCommand, before commandReview.ts makes its text visible). */
type AskedCommand = ApprovalCommand;

/** The tools whose calls can ask (CommandApproval.tool), and what "nothing was …" says for each. */
export type AskTool = CommandApproval["tool"];
const DONE: Record<AskTool, string> = { save_routine: "saved", add_tool: "added", update_tool: "changed", set_project_check: "saved" };
export const isAskTool = (t: unknown): t is AskTool => typeof t === "string" && Object.hasOwn(DONE, t);
/** "nothing was saved" / "nothing was added" / "nothing was changed". */
export const nothingDone = (tool: AskTool) => `nothing was ${DONE[tool]}`;

/** What the gate asks about: one call (save_routine, add_tool, update_tool, set_project_check) that makes the server run new commands. */
export interface CommandAsk {
  tool: AskTool;
  /** The routine's, tool's or project's name. */
  name: string;
  /** The agent's reason (the tool's `why`). */
  why: string;
  /** One line on the whole change: what the save changes, the tool's description, the tool or project changed. */
  change: string;
  commands: AskedCommand[];
  /** commandKey of each new command: applying it later (the Dull agent's card) checks they are still the ones asked about. */
  keys: string[];
  /** The tool's arguments without `why`, to apply it again later (the Dull agent's card). */
  input: Record<string, unknown>;
}

/**
 * Asked before a call makes the server run commands it didn't run before: the gate has them reviewed and asks the owner,
 * then calls `apply` (approved) or says why not (nothing saved; error). Coordinators wait on a card (agent.ts
 * commandGate); `apply` checks the ask again first (thenIfSame). The Dull agent gets a card the owner answers later
 * (dullApprovals.ts dullCommandGate, which checks again with recheck).
 */
export type CommandGate = (ask: CommandAsk, apply: () => Promise<string>, signal?: AbortSignal) => Promise<{ text: string; error?: boolean }>;

/**
 * Why an approved ask isn't applied, or null (apply it): its new commands worked out again now (`now`: the ask from the
 * routines, tools and projects as they are) must be the ones on the card; a change meanwhile can change them.
 */
export function askChanged(card: Pick<CommandAsk, "tool" | "keys">, now: CommandAsk | null): string | null {
  const sorted = (keys: string[]) => JSON.stringify([...keys].sort());
  if (now && sorted(now.keys) === sorted(card.keys)) return null;
  return `The commands it would add changed since the card (a routine, tool or project changed meanwhile), so ${nothingDone(card.tool)}. ` +
    `Call ${card.tool} again for a new card.`;
}

/** The gate's `apply`: the ask worked out again (`askNow`) after the owner's OK, then `save` only while askChanged finds no change (else throws Error with why). */
const thenIfSame = (ask: CommandAsk, askNow: () => CommandAsk | null, save: () => string | Promise<string>) => async () => {
  const changed = askChanged(ask, askNow());
  if (changed) throw new Error(changed);
  return save();
};

const asked = (cmds: NewCommand[], projects: Pick<Project, "id" | "name">[]): AskedCommand[] => cmds.map((c) => {
  const where = commandWhere(c, projects);
  const was = c.was ? commandWhere(c.was, projects) : "";
  return { run: c.run, shell: c.shell, where, ...(c.replaces ? { replaces: c.replaces } : {}), ...(was && was !== where ? { wasWhere: was } : {}) };
});

/** The build line of a change: "build: MyGame on Mac" / "build cleared" / "" (unchanged). */
const buildChange = (before: RoutineBuild | undefined, after: RoutineBuild | undefined, projects: Pick<Project, "id" | "name">[]) =>
  JSON.stringify(before ?? null) === JSON.stringify(after ?? null) ? "" : after ? `${buildText(after, projects).split(", scripts only")[0]}.` : "build cleared.";

/**
 * save_routine's ask: null when the save makes the server run no new command (or names an unknown routine: the save
 * refuses it). The change line says what the save changes and which routines nest this one (their runs run it too).
 */
export function saveRoutineAsk(a: SaveRoutineInput, why: string, routines: Routine[], projects: Pick<Project, "id" | "name">[]): CommandAsk | null {
  const r = a.id ? routines.find((x) => x.id === a.id) : undefined;
  if (a.id && !r) return null;
  const cmds = saveCommands(r, a, routines);
  if (!cmds.length) return null;
  const after = afterSave(r, a);
  const content = r ? diffSummary(r, { whenToUse: a.whenToUse ?? r.whenToUse, steps: after.steps, guidelines: a.guidelines ?? r.guidelines }, routines)
    : `New routine: ${countsText(after.steps)}.`;
  const params = JSON.stringify(r?.params ?? []) !== JSON.stringify(after.params ?? []) ? "params changed." : "";
  const parents = r ? usedIn(r.id, routines).filter((p) => !p.version).map((p) => p.routine.name) : [];
  const change = [content, buildChange(r?.build, after.build, projects), params, parents.length ? `Nested in ${parents.join(", ")} (their runs run it too).` : ""]
    .filter(Boolean).join(" ");
  return { tool: "save_routine", name: a.name?.trim() || r?.name || "", why: clip(why.trim(), 2000), change, commands: asked(cmds, projects), keys: cmds.map(commandKey), input: { ...a } };
}

/** A CLI's version check as a shell line, the way detect runs it. */
const versionCommand = (command: string) => `${/\s/.test(command) ? `"${command}"` : command} --version`;

/**
 * Why an agent's CLI command is refused (add_tool, update_tool), or null: `*` and `?`, or a `:` in a bare name, make
 * Windows' where.exe search by pattern or in another folder, so what runs wouldn't be the command on the owner's card.
 */
export const cliCommandError = (command: string): string | null =>
  /[*?]/.test(command) || (!/[\\/]/.test(command) && command.includes(":"))
    ? "A CLI's command can't hold * or ?, or a : without a folder (Windows' where.exe reads them as a search pattern): give its name on PATH or its absolute path."
    : null;

/** The name a paired machine looks a CLI up by first (runner/src/pure.ts toolCandidates): its file name, no .exe/.cmd/.bat/.ps1. */
const fileName = (command: string) =>
  (command.trim().replace(/^["']|["']$/g, "").replace(/\\/g, "/").split("/").pop() ?? "").replace(/\.(exe|cmd|bat|ps1)$/i, "");

/**
 * A CLI's version check that add_tool (a new CLI) or update_tool (a new command: `old` is the one it replaces) makes
 * the server run, on every machine. The change line starts with what else it does: an integration it switches on or
 * feeds (toolIntegrationNote), and the tool's id a paired machine tries when the command isn't found there (never clipped
 * off by a long description).
 */
export function toolCommandAsk(
  tool: "add_tool" | "update_tool", c: Pick<Capability, "id" | "name" | "description">, command: string, why: string, input: Record<string, unknown>, old?: string,
): CommandAsk {
  const cmd: RunCommand = { run: versionCommand(command), shell: "bash", target: { kind: "machines" }, from: "version check" };
  const change = [
    toolIntegrationNote(c, tool === "add_tool" ? "new tool" : "new command"),
    c.id !== fileName(command) ? `Paired machines that don't find it also try its id "${c.id}" (on PATH).` : "",
    tool === "add_tool" ? clip(oneLine(c.description), 300) || "A new CLI." : `Changes ${c.name}'s command (agents run it too).`,
  ].filter(Boolean).join(" ");
  const replaces = old ? versionCommand(old) : undefined;
  return {
    tool, name: c.name, why: clip(why.trim(), 2000), change,
    commands: asked([{ ...cmd, ...(replaces ? { replaces } : {}) }], []), keys: [commandKey(cmd)], input: { ...input },
  };
}

/** add_tool's ask for a new CLI (null for a note: it runs nothing): its version check, on every machine. */
export const addToolAsk = (c: Capability, a: AddToolInput, why: string): CommandAsk | null =>
  c.kind === "cli" ? toolCommandAsk("add_tool", c, c.command, why, { ...a }) : null;

/**
 * set_project_check's ask: the machine check (`command`, as machineCheckOf leaves it) runs with bash in the project's
 * folder on each computer a task migrates to. null when it runs nothing new (cleared, or the same command).
 */
export function checkAsk(p: Pick<Project, "id" | "name" | "machineCheck">, command: string | undefined, why: string, input: Record<string, unknown>): CommandAsk | null {
  if (!command || command === p.machineCheck) return null;
  const cmd: RunCommand = { run: command, shell: "bash", target: { kind: "check", projectId: p.id }, from: "machine check" };
  return {
    tool: "set_project_check", name: p.name, why: clip(why.trim(), 2000), change: `Sets ${p.name}'s machine check.`,
    commands: asked([{ ...cmd, ...(p.machineCheck ? { replaces: p.machineCheck } : {}) }], [p]), keys: [commandKey(cmd)], input: { ...input },
  };
}

/** The tool's answer when an ask has no `why`: nothing is saved until the agent gives one. */
export const whyMissing = (ask: CommandAsk) =>
  `${nothingDone(ask.tool).replace(/^n/, "N")}: this makes the server run commands it doesn't run now ` +
  `(${ask.commands.map((c) => clip(oneLine(c.run), 80)).join("; ")}). Call it again with \`why\`: one or two sentences for ` +
  "the owner on why they're needed. A reviewer sub-agent checks the commands, then the owner approves or declines them.";

/** Checks save_routine makes before anything else: throws Error with the reason. */
function checkSaveInput(a: SaveRoutineInput) {
  if (!clip(oneLine(a.note ?? ""), 300)) throw new Error("note is required: one line on what changed and why.");
  if (a.steps && !a.steps.length) throw new Error("steps can't be empty: pass the full step list, or omit steps to keep them.");
  if (!a.id && !a.name?.trim()) throw new Error("name is required to create a routine. To change one, pass its id (list_routines).");
  if (!a.id && !a.steps?.length) throw new Error("steps are required to create a routine.");
  if (a.id && !db.routines.some((x) => x.id === a.id)) throw new Error(`No routine "${a.id}". Use list_routines for the ids.`);
}

/**
 * Create a routine (no id) or save a new version of one, by `author`. Steps go through normalizeSteps and the nesting
 * rules (createRoutine / updateRoutine). Returns "Saved <name> v<N> (<id>). <diff>" or "No content change. …".
 */
export function saveRoutineAs(author: VersionAuthor, a: SaveRoutineInput): string {
  checkSaveInput(a);
  const note = clip(oneLine(a.note ?? ""), 300);
  const fields = {
    ...(a.name !== undefined ? { name: a.name } : {}), ...(a.whenToUse !== undefined ? { whenToUse: a.whenToUse } : {}),
    ...(a.category !== undefined ? { category: a.category } : {}), ...(a.projectKinds !== undefined ? { projectKinds: a.projectKinds } : {}),
    ...(a.tags !== undefined ? { tags: a.tags } : {}),
    ...(a.steps !== undefined ? { steps: a.steps as RoutineStep[] } : {}), ...(a.guidelines !== undefined ? { guidelines: a.guidelines } : {}),
    ...(a.params !== undefined ? { params: a.params as RoutineParam[] } : {}), ...(a.build !== undefined ? { build: a.build } : {}),
  };
  if (!a.id) {
    const r = createRoutine({ ...fields, name: a.name! }, note, author);
    if (a.archived) updateRoutine(r.id, { archived: true }, author);
    return `Saved ${r.name} v${r.version} (${r.id}). New routine: ${countsText(r.steps)}.`;
  }
  const r = db.routines.find((x) => x.id === a.id)!;
  const before: Content = { whenToUse: r.whenToUse, steps: r.steps, guidelines: r.guidelines };
  const meta = (x: Routine) => ({
    name: x.name, category: x.category, "project kinds": x.projectKinds.join(), tags: x.tags.join(), archived: x.archived,
    params: JSON.stringify(x.params ?? []), build: JSON.stringify(x.build ?? null),
  });
  const metaBefore = meta(r);
  const version = r.version;
  updateRoutine(r.id, { ...fields, ...(a.archived !== undefined ? { archived: a.archived } : {}), note }, author);
  const metaAfter = meta(r);
  const updated = (Object.keys(metaBefore) as (keyof typeof metaBefore)[]).filter((k) => metaBefore[k] !== metaAfter[k]);
  const metaText = updated.length ? ` Updated ${updated.map((k) => (k === "archived" ? (r.archived ? "archived" : "unarchived") : k)).join(", ")}.` : "";
  if (r.version === version) return `No content change.${metaText}`;
  return `Saved ${r.name} v${r.version} (${r.id}). ${diffSummary(before, r, db.routines)}${metaText}`;
}

// ---------- tools (capabilities) ----------
/** Where a CLI is found, per machine that isn't revoked (this PC first): "this PC ✓ 6.6.1 · Mac ✗ · Air ?" (? = not reported yet). */
export function availabilityText(capabilityId: string, machines: Machine[]): string {
  return machines.filter((m) => m.status !== "revoked").map((m) => {
    const name = m.id === LOCAL_MACHINE ? LOCAL_NAME_LOWER : m.name;
    const t = m.tools.find((x) => x.capabilityId === capabilityId);
    if (!t) return `${name} ?`;
    if (!t.found) return `${name} ✗`;
    const v = t.version?.match(/\d+(?:\.\d+)+/)?.[0] ?? (t.version ? clip(t.version, 20) : "");
    return `${name} ✓${v ? ` ${v}` : ""}`;
  }).join(" · ");
}

/**
 * list_tools: one line per tool (CLIs and notes): name (id), kind, command, tags, project scope, disabled, description; once a
 * machine is paired, where each CLI is found (availabilityText).
 */
export function listToolsText(caps: Capability[], projects: Pick<Project, "id" | "name">[], machines: Machine[] = []): string {
  const paired = machines.some((m) => m.id !== LOCAL_MACHINE && m.status !== "revoked");
  return caps.map((c) => [
    `- ${c.name} (${c.id})`, c.kind, c.kind === "cli" && c.command.trim() ? `\`${c.command.trim()}\`` : "",
    `tags: ${tagsText(c.tags)}`,
    `projects: ${c.projectIds.map((id) => projects.find((p) => p.id === id)?.name ?? id).join(", ") || "all"}`,
    c.enabled ? "" : "disabled",
    clip(oneLine(c.description), 160),
    paired && c.kind === "cli" ? availabilityText(c.id, machines) : "",
  ].filter(Boolean).join(" · ")).join("\n") || "(no tools registered)";
}

/** get_tool: one tool in full, usage notes included. */
export function toolDetailText(c: Capability, projects: Pick<Project, "id" | "name">[], machines: Machine[] = []): string {
  const yes = (b: boolean) => (b ? "yes" : "no");
  return [
    `# ${c.name} (${c.id}) · ${c.kind} · ${c.enabled ? "enabled" : "disabled"}`,
    c.kind === "cli" ? `Command: \`${c.command}\`` : "",
    `Tags: ${tagsText(c.tags)}`,
    `Projects: ${c.projectIds.map((id) => projects.find((p) => p.id === id)?.name ?? id).join(", ") || "all"}`,
    `Uses credential paths: ${yes(c.usesCreds)} · Auto-approve: ${yes(c.autoApprove)}`,
    c.kind === "cli" && machines.length ? `Found: ${availabilityText(c.id, machines)}` : "",
    `Description: ${c.description.trim() || "-"}`,
    `Usage:${c.usage.trim() ? `\n${c.usage.trim()}` : " -"}`,
  ].filter(Boolean).join("\n");
}

/** set_tool_tags: a tool's tags (the full set; [] clears) and nothing else of it. Throws Error with the reason. */
export function setToolTags(id: string, tags: unknown): string {
  const c = db.capabilities.find((x) => x.id === id);
  if (!c) throw new Error(`No tool "${id}". Use list_tools for the ids.`);
  const next = normalizeTags(tags);
  if (next.join() !== c.tags.join()) { c.tags = next; saveCapability(c); }
  return `Tags of ${c.id}: ${tagsText(c.tags)}`;
}

export interface AddToolInput {
  name: string; kind?: "cli" | "note"; command?: string; description: string; usage?: string; tags?: string[];
  /** Project ids or names; none = every project. */
  projects?: string[];
}

/**
 * add_tool: a new tool from an agent, not saved or detected yet. Enabled, uses-creds and auto-approve off (only the owner turns
 * them on, on the Tools page). Throws Error with the reason: a CLI without a command or with one cliCommandError refuses, a
 * name or CLI command already registered, an unknown project, a note that would switch an integration on (switchedOnBy:
 * a note gets no card, so only the owner adds that one; a CLI's card says it).
 */
export function newToolFromAgent(a: AddToolInput, caps: Capability[], projects: Pick<Project, "id" | "name">[]): Capability {
  const name = a.name.trim(), command = (a.command ?? "").trim(), kind = a.kind ?? "cli";
  if (!name) throw new Error("A name is required.");
  if (kind === "cli" && !command) throw new Error("A CLI needs its command (a name on PATH or an absolute path).");
  const bad = kind === "cli" ? cliCommandError(command) : null;
  if (bad) throw new Error(bad);
  const same = caps.find((c) => c.name.toLowerCase() === name.toLowerCase() || (kind === "cli" && c.kind === "cli" && c.command.toLowerCase() === command.toLowerCase()));
  if (same) throw new Error(`Already registered: ${same.name} (${same.id}). Use list_tools; set_tool_tags changes its tags.`);
  const projectIds = (a.projects ?? []).map((x) => {
    const p = findProject(projects, x);
    if (!p) throw new Error(`No project "${x}". Projects: ${projects.map((q) => q.name).join(", ") || "none"}.`);
    return p.id;
  });
  const c = newCapability({ name, kind, command, description: a.description.trim(), usage: a.usage ?? "", tags: a.tags ?? [], projectIds: [...new Set(projectIds)] }, caps);
  const on = kind === "note" ? switchedOnBy(c, caps) : "";
  if (on) throw new Error(`Adding ${name} would switch on ${on} (it needs this tool), so only the owner can add it (Tools page).`);
  return c;
}

// ---------- tools ----------
const reply =(text: string) => ({ content: [{ type: "text" as const, text }] });
const failed = (text: string) => ({ content: [{ type: "text" as const, text }], isError: true });
const signalOf = (extra: unknown) => (extra as { signal?: AbortSignal } | undefined)?.signal;

const stepSchema = z.object({
  id: z.string().optional().describe("Keep a step's id when you keep or change it; omit for a new step"),
  title: z.string(),
  detail: z.string().optional().describe("Instructions. For a script step: what it does and how to do it by hand (the fallback)"),
  flags: z.object({
    askBeforeContinuing: z.boolean().optional(), subAgent: z.string().optional(),
    parallel: z.boolean().optional().describe("Runs at the same time as the step before it (joins its parallel group; never on the first step)"),
    fleet: z.boolean().optional().describe("A piece for an integration (where one is on for the task): the coordinator sends it " +
      "with <integration>_send and reports it done with its job id, or why it stayed local"),
  }).optional(),
  use: z.object({ routineId: z.string().trim().min(1), version: z.number().int().positive().optional() }).optional()
    .describe("Nest another routine (its id): this step runs its steps. No version = always its latest"),
  script: z.object({
    run: z.string().describe("The exact command(s), multi-line allowed"),
    shell: z.enum(["bash", "pwsh"]).optional().describe("Default bash (Git Bash)"),
    cwd: z.string().optional().describe("Folder relative to the project's"),
    timeoutSec: z.number().optional().describe("Default 600, max 3600"),
  }).optional().describe("Make it a script step: the server runs the command unattended, no agent"),
});

const WHY = z.string().optional().describe("Required when this makes the server run a command it doesn't run now (a new or " +
  "changed script, build.before, a script moved to another project or machine, a nested routine with scripts, a new CLI's " +
  "version check): one or two sentences for the owner on why it's needed. A reviewer sub-agent checks the commands, then " +
  "the owner approves or declines them; nothing is saved before that");

/**
 * add_tool once approved (or with nothing to approve): the tool checked again (another one may have come in meanwhile),
 * detected on this PC and saved. Throws Error with the reason.
 */
export async function addToolAs(a: AddToolInput): Promise<string> {
  const c = newToolFromAgent(a, db.capabilities, db.projects);
  c.detected = await detect(c);
  saveCapability(c);
  const found = c.kind !== "cli" ? "" : c.detected?.found ? ` · ${LOCAL_NAME_LOWER} ✓${c.detected.version ? ` ${clip(c.detected.version, 40)}` : ""}` : ` · ${LOCAL_NAME_LOWER} ✗ (not found)`;
  return `Added ${c.name} (${c.id}) · ${c.kind} · tags: ${tagsText(c.tags)}${found}. Paired machines report theirs shortly (list_tools).`;
}

/**
 * list_routines, get_routine, save_routine, list_tools, get_tool, set_tool_tags and add_tool for one agent; its saves are versions by `author`.
 * Shared by coordinators and the Dull agent (both allow every mcp__dull__ tool); `gate` guards the commands they add.
 */
export function routineTools(author: VersionAuthor, gate: CommandGate) {
  return [
    tool("list_routines",
      "The routine library, one line per routine (archived ones left out): name (id), category, version, tags (the projects and " +
      "specializations it's tied to; no tags = general-purpose), runs, when to use, steps (\"[script]\" = a script step the server " +
      "runs, \"→ name\" = a nested routine, 2a / 2b = steps that run in parallel).",
      {},
      async () => reply(listRoutinesText(db.routines, db.projects))),
    tool("get_routine",
      "One routine in full: its steps as JSON in the shape save_routine takes (ids, detail, flags, use, script), guidelines, " +
      "project kinds, tags, stats, recent versions (who made them and why) and the routines that nest it. version: an older version's content.",
      { id: z.string(), version: z.number().int().optional() },
      async ({ id, version }) => {
        const r = db.routines.find((x) => x.id === id);
        if (!r) return failed(`No routine "${id}". Use list_routines for the ids.`);
        const text = routineDetailText(r, db.routines, db.tasks, version, db.projects);
        return text ? reply(text) : failed(`${r.name} has no v${version}; it is at v${r.version} (get_routine without version lists recent versions).`);
      }),
    tool("save_routine",
      "Create a routine (no id; name and steps required) or save a new version of one (its id). steps = the FULL list in order " +
      "(a step you leave out is removed; keep the ids of steps you keep). Three kinds of step: an agent step { title, detail }; a script " +
      "step { title, detail, script: { run } } that the server runs unattended (detail = how to do it by hand when it fails); a nested " +
      "routine { title, use: { routineId } }. Independent steps that can run at the same time (e.g. iOS and Android builds): flags.parallel " +
      "on every one after the first of the group (they get numbers 2a, 2b…; the next step waits for the whole group). " +
      "whenToUse / guidelines / name / category / projectKinds / tags / archived change only when given " +
      "(name, category, projectKinds, tags, archived, params and build alone make no new version). A build routine (build set) runs " +
      "scripts only: every step must be a script step (nested routines too). " +
      "It applies at once to future tasks as a new version (the owner can restore an older one); a running task keeps the steps it " +
      "started with, yours included. A save that makes the server run a command it doesn't run now (a new or changed script, " +
      "build.before, scripts moved to another project or machine, a nested routine with scripts) needs `why`: a reviewer sub-agent " +
      "checks the commands, then the owner approves; declined, nothing is saved. Returns the version saved and what changed, or \"No content change.\"",
      {
        id: z.string().optional().describe("The routine to change (list_routines); omit to create one"),
        name: z.string().optional().describe("Required to create; renames otherwise"),
        whenToUse: z.string().optional().describe("Which tasks it fits (the suggester matches on it)"),
        category: z.enum(CATEGORIES as [RoutineCategory, ...RoutineCategory[]]).optional().describe("The group: quick = one contained " +
          "change in one session; feature = multi-step build with a plan and milestones (quick vs feature is size); design = mocks and " +
          "visual directions before code; research = investigate / measure, nothing shipped; release = builds, store uploads, store " +
          "assets, App Review; content = marketing, outreach, copy, translations"),
        projectKinds: z.array(z.enum(PROJECT_KINDS)).optional().describe("Empty = any project"),
        tags: z.array(z.string()).optional().describe("The FULL tag set (replaces it; [] clears): lowercase projects and specializations " +
          "it's tied to, e.g. [\"mygame\", \"unity\"]; none = general-purpose. Not versioned; applies at once"),
        steps: z.array(stepSchema).optional(),
        guidelines: z.string().optional().describe("Markdown rules for the agent"),
        archived: z.boolean().optional().describe("true archives it (superseded or unused), false brings it back"),
        params: z.array(z.object({
          key: z.string().describe("Capital letters and _ only, e.g. BUILD: scripts get env DULL_PARAM_BUILD"),
          label: z.string(),
          kind: z.enum(["choice", "branch", "toggle"]),
          hint: z.string().optional(),
          options: z.array(z.object({ value: z.string(), label: z.string(), hint: z.string().optional() })).optional().describe("choice only: 2-8"),
          default: z.string().optional().describe("choice: an option value (default the first); toggle: on/off (default off); branch: required"),
        })).optional().describe("The FULL param list (≤ 6; [] clears): the choices a run takes, e.g. on the Builds page. Not versioned. " +
          "A run built at a fixed commit also gets DULL_PARAM_<KEY>_COMMIT=<full sha> for that branch param: check it out " +
          "when set, else the branch's latest"),
        build: z.object({
          projectId: z.string(),
          machineId: z.string().nullable().describe(`A paired machine id (list_projects); null = ${LOCAL_NAME_LOWER}`),
          before: z.object({
            run: z.string(), shell: z.enum(["bash", "pwsh"]).optional(), cwd: z.string().optional().describe(`Relative to the project's folder on ${LOCAL_NAME_LOWER}`),
            timeoutSec: z.number().optional().describe("Default 120"),
          }).optional().describe(`A script that always runs on ${LOCAL_NAME_LOWER}, before each build run (e.g. make sure a local service is up); failing it fails the build`),
        }).nullable().optional().describe("Make it a build routine (Library › Builds; scripts only, no agent; started with start_build); null clears. Not versioned"),
        note: z.string().describe("One line: what changed and why (shown in the version history)"),
        why: WHY,
      },
      async ({ why, ...a }, extra) => {
        try {
          checkSaveInput(a); // refused before any review or card
          const askNow = () => saveRoutineAsk(a, why ?? "", db.routines, db.projects);
          const ask = askNow();
          if (!ask) return reply(saveRoutineAs(author, a));
          if (!ask.why) return failed(whyMissing(ask));
          const out = await gate(ask, thenIfSame(ask, askNow, () => saveRoutineAs(author, a)), signalOf(extra));
          return out.error ? failed(out.text) : reply(out.text);
        } catch (e: any) { return failed(clip(oneLine(String(e?.message ?? e)), 500)); }
      }),
    tool("list_tools",
      "The tools (CLIs and notes), one line each: name (id), kind, command, tags (the projects and specializations it " +
      "serves; none = general-purpose), the projects it's limited to (all = every project), disabled ones marked, what it does; " +
      `with paired machines, where each CLI is found ("${LOCAL_NAME_LOWER} ✓ 6.6.1 · Mac ✗", ? = not reported yet).`,
      {},
      async () => reply(listToolsText(db.capabilities, db.projects, listMachines()))),
    tool("get_tool",
      "One tool in full (its id from list_tools): kind, command, enabled, tags, projects, whether it takes credential paths or " +
      "is auto-approved, description and usage notes.",
      { id: z.string() },
      async ({ id }) => {
        const c = db.capabilities.find((x) => x.id === id.trim());
        return c ? reply(toolDetailText(c, db.projects, listMachines())) : failed(`No tool "${id}". Use list_tools for the ids.`);
      }),
    tool("set_tool_tags",
      "Set a tool's tags (its id from list_tools): the FULL set, replacing the old one ([] clears), lowercase projects and " +
      "specializations it serves, e.g. [\"ios\", \"app-store\"]. Deleting a tool or changing its description, usage or command " +
      "needs the owner's OK: coordinators ask with request_tool_change, the Dull agent uses delete_tool / update_tool when the owner asks.",
      { id: z.string(), tags: z.array(z.string()) },
      async ({ id, tags }) => {
        try { return reply(setToolTags(id, tags)); } catch (e: any) { return failed(String(e?.message ?? e)); }
      }),
    tool("add_tool",
      "Register a tool that list_tools lacks: a CLI agents run (its command: a name on PATH or an absolute path) or a note. It's " +
      "added enabled, without credential paths and without auto-approve (only the owner turns those on, on the Tools page). Later " +
      "deletes and edits need the owner's OK, like for any tool (set_tool_tags says how). The server checks where it's found on " +
      "each machine (it runs `<command> --version`), so a CLI needs `why`: a reviewer sub-agent checks that command, then the owner " +
      "approves; declined, nothing is added. Never read its config or credentials.",
      {
        name: z.string().describe("Display name, e.g. \"Acme CLI\" (the id is made from it)"),
        kind: z.enum(["cli", "note"]).optional().describe("Default cli"),
        command: z.string().optional().describe("Required for a CLI: how agents run it, e.g. \"acme\""),
        description: z.string().describe("One or two sentences: what it can do"),
        usage: z.string().optional().describe("Markdown for agents: key commands, how auth works, cautions"),
        tags: z.array(z.string()).optional().describe("Lowercase projects and specializations it serves; none = general-purpose"),
        projects: z.array(z.string()).optional().describe("Project ids or names it's limited to; omit = every project"),
        why: WHY,
      },
      async ({ why, ...a }, extra) => {
        try {
          const askNow = () => addToolAsk(newToolFromAgent(a, db.capabilities, db.projects), a, why ?? "");
          const ask = askNow(); // refused before any review or card
          if (!ask) return reply(await addToolAs(a));
          if (!ask.why) return failed(whyMissing(ask));
          const out = await gate(ask, thenIfSame(ask, askNow, () => addToolAs(a)), signalOf(extra));
          return out.error ? failed(out.text) : reply(out.text);
        } catch (e: any) { return failed(clip(oneLine(String(e?.message ?? e)), 500)); }
      }),
  ];
}
