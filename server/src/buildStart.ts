// Starting builds (owner, 2026-11-18; docs/PRODUCT.md §18): startBuild (REST POST /api/builds/:routineId/start, the MCP tool
// start_build for coordinators and the Dull agent) creates the task from a build routine and starts it through the
// normal queue (agent.ts start: schedule, exclusive project, machine); GET /api/builds/:routineId/branches lists origin's
// branches of the build project's folder on this PC for the branch picker, GET /api/builds/:routineId/commits?branch= the
// newest commits on one of them for the commit picker. A pinned branch param (StartBuildInput.pin: origin's commit now) or a
// picked commit (StartBuildInput.commits: checked to be on origin/<branch>) is resolved when the build is created
// (Task.pinnedCommits), from that same folder.
import { execFile } from "node:child_process";
import { Router } from "express";
import { tool } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import type { BuildBranch, BuildBranches, BuildCommit, BuildCommits, Project, Routine, RoutineParam, Task } from "../../shared/types.ts";
import { buildTitle, isSafeBranch, paramValueLabel } from "../../shared/params.ts";
import { folderOn, taskMachine } from "../../shared/folders.ts";
import { LOCAL_MACHINE } from "../../shared/runner.ts";
import { db, deleteTask, draftTask, readEvents, saveTask, taskIdOf } from "./store.ts";
import { addCoordinatorTools, start } from "./agent.ts";
import { coordinatorId } from "./agents.ts";
import { machineName } from "./machines.ts";
import { normalizeTaskRoutine } from "./routines.ts";
import { snapshotOf } from "./taskRoutine.ts";
import { buildStepsError, commitPicks, FULL_SHA, paramValues, parseStartAt, pinKeys, startAfterError } from "./builds.ts";
import { badRequest, clip, HttpError, LOCAL_NAME_LOWER, now, oneLine } from "./util.ts";

// ---------- start ----------
export interface StartBuildInput {
  /** A routine id (or, for agents, its name). */
  routine: string;
  params?: unknown;
  startAt?: unknown;
  startAfter?: unknown;
  /** StartBuildBody.pin: branch param keys to build at origin's commit now. */
  pin?: unknown;
  /** StartBuildBody.commits: branch param key → a commit the owner picked on that branch. */
  commits?: unknown;
}

/** The build routine by id, else (agents) by name; 404 when there is none. */
function buildRoutine(idOrName: string): Routine {
  const key = String(idOrName ?? "").trim();
  const r = db.routines.find((x) => x.id === key) ?? db.routines.find((x) => x.name.toLowerCase() === key.toLowerCase());
  if (!r) throw new HttpError(404, `No routine "${clip(key, 60)}".`);
  return r;
}

/**
 * One line per param for the task's description: "Build type: Development"; a branch says which commit it builds, "Branch:
 * master @ abc1234 (this commit)" or "Branch: master (latest when it starts)".
 */
const paramLines = (r: Routine, values: Record<string, string>, pinned: Record<string, string>) =>
  (r.params ?? []).map((p) => {
    const line = `${p.label}: ${paramValueLabel(p, values[p.key] ?? "")}`;
    if (p.kind !== "branch") return line;
    const sha = pinned[p.key];
    return sha ? `${line} @ ${sha.slice(0, 7)} (this commit)` : `${line} (latest when it starts)`;
  });

/**
 * Create a build task and start it (agent.ts start: it waits queued for startAt / startAfter, its exclusive project and its
 * machine, else its scripts run at once with no agent). Pinned branches and picked commits are resolved first (it may
 * fetch). 400 with the reason for anything that can't run; the task is removed again when start refuses it.
 */
export async function startBuild(input: StartBuildInput, by: NonNullable<Task["build"]>): Promise<Task> {
  const r = buildRoutine(input.routine);
  if (!r.build) throw badRequest(`${r.name} isn't a build routine.`);
  if (r.archived) throw badRequest(`${r.name} is archived.`);
  const project = db.projects.find((p) => p.id === r.build!.projectId);
  if (!project) throw badRequest(`${r.name}'s project is gone: set its build project again.`);
  const machineId = r.build.machineId ?? LOCAL_MACHINE;
  if (!folderOn(project, machineId)) throw badRequest(`${project.name} has no folder on ${machineName(machineId)}.`);
  if (r.build.before && !project.path) throw badRequest(`${r.name} runs a script on this computer first, and ${project.name} has no folder here.`);
  const stepsError = buildStepsError(r.id, r.steps, db.routines);
  if (stepsError) throw badRequest(stepsError);
  const values = paramValues(r.params ?? [], input.params);
  const startAt = parseStartAt(input.startAt, Date.now());
  const startAfter = input.startAfter == null || input.startAfter === "" ? null : String(input.startAfter).trim();
  if (startAfter) {
    const e = startAfterError(startAfter, db.tasks);
    if (e) throw badRequest(e);
  }
  const pinnedCommits = await commitsToBuild(project, r.params ?? [], values, input);
  const who = by.by === "agent" ? `Started by an agent (${by.agentId ?? "?"}) with start_build.` : "Started from Library › Builds.";
  const description = [...paramLines(r, values, pinnedCommits), "", `Runs as scripts on ${machineName(machineId)}, no agent. ${who}`].join("\n").trim();
  const t = draftTask(buildTitle(r.name, r.params ?? [], values), description, project.id, r.build.machineId);
  t.routine = normalizeTaskRoutine(snapshotOf(r));
  t.params = values;
  if (Object.keys(pinnedCommits).length) t.pinnedCommits = pinnedCommits;
  t.build = { ...by };
  if (startAt) t.startAt = startAt;
  if (startAfter) t.startAfter = startAfter;
  saveTask(t);
  try {
    return start(t.id);
  } catch (e) {
    deleteTask(t.id);
    throw e;
  }
}

/** The latest queued status row's detail ("Starts at 22:00."), for the tool's answer. */
function waitText(t: Task): string {
  const row = readEvents(t.id).reverse().find((e) => e.event.kind === "status");
  return row?.event.kind === "status" && row.event.status === "queued" && row.event.detail ? row.event.detail : "It waits in the queue.";
}

/** start_build's answer: the task, when it starts, and that nobody needs to wait for it. */
export function startedText(t: Task): string {
  const when = t.status === "queued" ? waitText(t) : t.status === "running" ? "It started now." : `Status: ${t.status}.`;
  const pinned = Object.entries(t.pinnedCommits ?? {}).map(([k, sha]) => `${t.params?.[k] ?? k} @ ${sha.slice(0, 7)}`);
  const at = pinned.length ? ` It builds ${pinned.join(", ")}.` : "";
  return `Build ${t.id} "${t.title}". ${when}${at} It runs on ${machineName(taskMachine(t))} with no agent; the owner gets a push ` +
    "when it is in the lab or fails — don't wait or poll.";
}

const reply = (text: string) => ({ content: [{ type: "text" as const, text }] });
const failed = (text: string) => ({ content: [{ type: "text" as const, text }], isError: true });

/**
 * mcp__dull__start_build for one caller: a coordinator (its task id: "this task" = that task) or the Dull agent
 * (taskId null). Nothing after the call uses tokens: the scripts run with no agent and the owner gets the push.
 */
export function startBuildTool(caller: { agentId: string; taskId: string | null }) {
  return tool("start_build",
    "Start a build routine (list_routines marks them \"build:\"): its script steps run on its computer with NO agent and no tokens, " +
    "and the owner gets a push when it is ready (in the lab) or failed. It returns at once: don't wait for it or poll it. " +
    "params: key → value (a choice by its value or label, a toggle on/off, a branch = a git branch on origin, so push first); " +
    `missing ones take their defaults. startAt: an ISO time or HH:MM (${LOCAL_NAME_LOWER}'s local time, the next one), ≤ 14 days ahead. ` +
    "startAfter: a task id, or \"this task\" for yours: it starts when that task is done or ready for review, and is cancelled " +
    "(the owner gets a push) if that task fails or is stopped. A branch builds its latest commit when the build starts; " +
    "pinCommit: true builds the commit that is on origin now instead.",
    {
      routine: z.string().describe("The build routine's id or name"),
      params: z.record(z.string(), z.union([z.string(), z.boolean()])).optional().describe("e.g. { \"BUILD\": \"release\", \"BRANCH\": \"rc/1.2\" }"),
      startAt: z.string().optional().describe("When to start: ISO time or HH:MM; omit = now"),
      startAfter: z.string().optional().describe("A task id or ref (d-0042), or \"this task\"; omit = no wait"),
      pinCommit: z.boolean().optional().describe(
        "true: build each branch param at its commit on origin now, not the latest when the build starts (matters with startAt / startAfter)",
      ),
    },
    async (a) => {
      try {
        const own = a.startAfter?.trim().toLowerCase() === "this task";
        if (own && !caller.taskId) return failed("You have no task of your own: pass a task id (list_tasks).");
        const pin = a.pinCommit ? (buildRoutine(a.routine).params ?? []).filter((p) => p.kind === "branch").map((p) => p.key) : undefined;
        const t = await startBuild(
          { routine: a.routine, params: a.params, startAt: a.startAt, startAfter: own ? caller.taskId : a.startAfter && taskIdOf(a.startAfter), pin },
          { by: "agent", agentId: caller.agentId },
        );
        return reply(startedText(t));
      } catch (e: any) {
        return failed(clip(oneLine(String(e?.message ?? e)), 500));
      }
    });
}

// Every coordinator gets start_build (agent.ts dullServer), with "this task" = its own task.
addCoordinatorTools((taskId) => [startBuildTool({ agentId: coordinatorId(taskId), taskId })]);

// ---------- branches and commits (this PC's folder of the build's project) ----------
const FETCH_EVERY_MS = 60_000;
const FETCH_TIMEOUT_MS = 20_000;
const GIT_TIMEOUT_MS = 10_000;
const MAX_BRANCHES = 200;
const MAX_UNPUSHED_CHECKS = 30;
const MAX_COMMITS = 50;

/**
 * Run git in `dir` (no shell, no prompts); resolves stdout, rejects with stderr's last line (or "timed out") and git's exit
 * code as `exitCode` (null when it didn't exit by itself).
 */
function git(dir: string, args: string[], timeout = GIT_TIMEOUT_MS): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile("git", args, {
      cwd: dir, timeout, windowsHide: true, maxBuffer: 8 * 1024 * 1024,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never" },
    }, (err, stdout, stderr) => {
      if (!err) return resolve(stdout);
      const timedOut = (err as { killed?: boolean }).killed;
      const why = timedOut ? `git ${args[0]} timed out after ${Math.round(timeout / 1000)} s` : String(stderr || err.message).trim().split("\n").at(-1) ?? "git failed";
      const code = (err as { code?: unknown }).code;
      reject(Object.assign(new Error(clip(oneLine(why), 300)), { exitCode: !timedOut && typeof code === "number" ? code : null }));
    });
  });
}

/** git said "no" by exiting 1 (rev-parse --verify --quiet: no such object; merge-base --is-ancestor: not an ancestor). */
const saidNo = (e: unknown) => (e as { exitCode?: unknown } | null)?.exitCode === 1;

/**
 * `git for-each-ref` lines of refs/remotes/origin/ ("<refname>\0<sha>\0<short>\0<iso date>\0<subject>") → branches, in the
 * given order, without origin/HEAD. Pure.
 */
export function parseRemoteRefs(out: string): (BuildBranch & { full: string })[] {
  return out.split("\n").flatMap((line) => {
    const [ref, full, sha, at, ...subject] = line.split("\0");
    if (!ref?.startsWith("refs/remotes/origin/") || !full || !sha) return [];
    const name = ref.slice("refs/remotes/origin/".length);
    return name && name !== "HEAD" ? [{ name, sha, subject: subject.join("\0").trim(), at: at ?? "", full }] : [];
  });
}

/** `git log --format=%H%x00%cI%x00%an%x00%s` lines → commits, in the given order; a line without a full sha is skipped. Pure. */
export function parseCommitLog(out: string): BuildCommit[] {
  return out.split("\n").flatMap((line) => {
    const [sha = "", at = "", author = "", ...subject] = line.split("\0");
    const full = sha.trim().toLowerCase();
    return FULL_SHA.test(full) ? [{ sha: full, subject: subject.join("\0").trim(), at, author }] : [];
  });
}

interface FetchState { lastTry: number; fetchedAt: string | null; error?: string; running?: Promise<void> }
const fetches = new Map<string, FetchState>();

/** `git fetch --prune origin` in `dir`, at most once a minute (callers meanwhile share the running one). */
function fetchOrigin(dir: string): Promise<void> {
  const s = fetches.get(dir) ?? { lastTry: 0, fetchedAt: null };
  fetches.set(dir, s);
  if (s.running) return s.running;
  if (Date.now() - s.lastTry < FETCH_EVERY_MS) return Promise.resolve();
  s.lastTry = Date.now();
  s.running = git(dir, ["fetch", "--prune", "--quiet", "origin"], FETCH_TIMEOUT_MS)
    .then(() => { s.fetchedAt = now(); delete s.error; }, (e: Error) => { s.error = e.message; })
    .finally(() => { delete s.running; });
  return s.running;
}

/** fetchOrigin, then what the lists say about it: the last good fetch and the last error. */
async function fetchedOrigin(dir: string): Promise<{ fetchedAt: string | null; fetchError?: string }> {
  await fetchOrigin(dir);
  const state = fetches.get(dir)!;
  return { fetchedAt: state.fetchedAt, ...(state.error ? { fetchError: state.error } : {}) };
}

/** origin/<branch>'s full sha in `dir` (as fetched), null when origin has no such branch; git's other failures throw. */
async function originHead(dir: string, branch: string): Promise<string | null> {
  try {
    const sha = (await git(dir, ["rev-parse", "--verify", "--quiet", `refs/remotes/origin/${branch}^{commit}`])).trim().toLowerCase();
    return FULL_SHA.test(sha) ? sha : null;
  } catch (e) {
    if (saidNo(e)) return null;
    throw e;
  }
}

/** This PC's folder of the project, to read origin's commits in; 400 when there is none. */
function folderHere(project: Project, branch: string): string {
  if (!project.path) throw badRequest(`${project.name} has no folder on this computer to read ${branch}'s commits from: build the latest instead.`);
  return project.path;
}

/**
 * The full sha of origin/<branch> in this PC's folder of the project, after the once-a-minute fetch (so it is the commit the
 * branch picker showed). 400 when there is no folder here, the branch isn't on origin, or git fails.
 */
async function originCommit(project: Project, branch: string): Promise<string> {
  const dir = folderHere(project, branch);
  await fetchOrigin(dir);
  const sha = await originHead(dir, branch).catch((e: Error) => {
    throw badRequest(`Couldn't read ${branch}'s commit in ${project.name}'s folder: ${e.message}`);
  });
  if (!sha) throw badRequest(`${branch} isn't on GitHub: push it first, or build the latest.`);
  return sha;
}

/**
 * A commit the owner picked on a branch (StartBuildBody.commits, 7-64 hex) → its full sha, after the once-a-minute fetch:
 * it must be a commit in this PC's folder and on origin/<branch> (the branch's head or a commit before it). 400 otherwise.
 */
async function pickedCommit(project: Project, branch: string, sha: string): Promise<string> {
  const head = await originCommit(project, branch);
  const dir = folderHere(project, branch);
  const short = sha.slice(0, 7);
  const failed = (e: unknown) => badRequest(`Couldn't check ${short} in ${project.name}'s folder: ${(e as Error).message}`);
  let full: string;
  try {
    full = (await git(dir, ["rev-parse", "--verify", "--quiet", `${sha}^{commit}`])).trim().toLowerCase();
  } catch (e) {
    if (!saidNo(e)) throw failed(e);
    full = "";
  }
  if (!FULL_SHA.test(full)) throw badRequest(`${short} isn't a commit in ${project.name}'s folder: refresh the list.`);
  if (full === head) return full;
  try {
    await git(dir, ["merge-base", "--is-ancestor", full, `refs/remotes/origin/${branch}`]);
    return full;
  } catch (e) {
    throw saidNo(e) ? badRequest(`${short} isn't on ${branch} on GitHub: push it first, or build the latest.`) : failed(e);
  }
}

/**
 * Task.pinnedCommits for a start: each picked commit (StartBuildInput.commits) checked to be on its branch on origin, each
 * pinned key (StartBuildInput.pin) resolved to origin's commit now; a key in both = the pick. Both are validated before git runs.
 */
async function commitsToBuild(
  project: Project, params: readonly RoutineParam[], values: Record<string, string>, input: StartBuildInput,
): Promise<Record<string, string>> {
  const picks = commitPicks(params, input.commits);
  const pins = pinKeys(params, input.pin).filter((key) => !(key in picks));
  const out: Record<string, string> = {};
  for (const [key, sha] of Object.entries(picks)) out[key] = await pickedCommit(project, values[key] ?? "", sha);
  for (const key of pins) out[key] = await originCommit(project, values[key] ?? "");
  return out;
}

/** A build routine's project folder on this PC (the lists read origin there); undefined = none. 404 / 400 for a bad routine. */
function listFolder(routineId: string): string | undefined {
  const r = db.routines.find((x) => x.id === routineId);
  if (!r) throw new HttpError(404, "Routine not found");
  if (!r.build) throw badRequest(`${r.name} isn't a build routine.`);
  return db.projects.find((p) => p.id === r.build!.projectId)?.path || undefined;
}

/** GET /api/builds/:routineId/branches. */
export async function buildBranches(routineId: string): Promise<BuildBranches> {
  const dir = listFolder(routineId);
  if (!dir) return { branches: [], unpushed: {}, fetchedAt: null };
  const base = await fetchedOrigin(dir);
  let remote: ReturnType<typeof parseRemoteRefs>;
  try {
    remote = parseRemoteRefs(await git(dir, [
      "for-each-ref", "--sort=-committerdate", `--count=${MAX_BRANCHES + 1}`,
      "--format=%(refname)%00%(objectname)%00%(objectname:short)%00%(committerdate:iso-strict)%00%(subject)", "refs/remotes/origin/",
    ])).slice(0, MAX_BRANCHES);
  } catch (e: any) {
    return { branches: [], unpushed: {}, ...base, fetchError: base.fetchError ?? e.message };
  }
  const unpushed: Record<string, number> = {};
  try {
    const remoteSha = new Map(remote.map((b) => [b.name, b.full]));
    const locals = (await git(dir, ["for-each-ref", "--format=%(refname:short)%00%(objectname)", "refs/heads/"]))
      .split("\n").map((l) => l.split("\0")).filter(([name, sha]) => name && sha && remoteSha.has(name) && remoteSha.get(name) !== sha);
    for (const [name] of locals.slice(0, MAX_UNPUSHED_CHECKS)) {
      const n = Number((await git(dir, ["rev-list", "--count", `refs/remotes/origin/${name}..refs/heads/${name}`])).trim());
      if (n > 0) unpushed[name!] = n;
    }
  } catch { /* the counts are a hint; the list stands without them */ }
  return { branches: remote.map(({ full: _full, ...b }) => b), unpushed, ...base };
}

/** GET /api/builds/:routineId/commits?branch=<name>: the newest 50 commits on origin/<name>, newest first. */
export async function buildCommits(routineId: string, branch: unknown): Promise<BuildCommits> {
  const dir = listFolder(routineId);
  if (typeof branch !== "string" || !isSafeBranch(branch)) throw badRequest("branch must be a branch name git takes, e.g. ?branch=master.");
  if (!dir) return { commits: [], fetchedAt: null };
  const base = await fetchedOrigin(dir);
  try {
    if (!(await originHead(dir, branch))) return { commits: [], ...base };
    const out = await git(dir, ["log", `-n${MAX_COMMITS}`, "--format=%H%x00%cI%x00%an%x00%s", `refs/remotes/origin/${branch}`, "--"]);
    return { commits: parseCommitLog(out), ...base };
  } catch (e: any) {
    return { commits: [], ...base, fetchError: base.fetchError ?? e.message };
  }
}

// ---------- REST ----------
export const buildRoutes = Router();
buildRoutes.post("/builds/:routineId/start", async (req, res) => {
  const b = req.body ?? {};
  const input = { routine: req.params.routineId, params: b.params, startAt: b.startAt, startAfter: b.startAfter, pin: b.pin, commits: b.commits };
  res.status(201).json(await startBuild(input, { by: "owner" }));
});
buildRoutes.get("/builds/:routineId/branches", async (req, res) => { res.json(await buildBranches(req.params.routineId)); });
buildRoutes.get("/builds/:routineId/commits", async (req, res) => { res.json(await buildCommits(req.params.routineId, req.query.branch)); });
