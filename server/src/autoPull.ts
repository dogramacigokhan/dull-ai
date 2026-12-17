// Auto-pull of Dull's own repo (owner, 2026-11-21; PRODUCT §11). Every Settings.autoPull.every the server fetches.
// New upstream commits that fast-forward are pulled with no agent once no task is working (the restart's safe moment;
// new starts wait meanwhile), then dependencies are installed and the web app built as the changed files need, and the
// server restarts through the preflight when server code changed. Follow-ups that didn't go through stay owed
// (AutoPullSettings.owed) and are tried again. A branch that can't fast-forward goes to the Dull agent once per upstream
// commit: it starts a task to merge. Never pushes, never resets. Only under the supervisor. Other projects: projectPull.ts.
// Also here: the Dull agent's pull_and_restart (pullNow) and restart_server's decision (restartServer: a worktree task's
// merged commit (restart.ts RestartRequest.pull) is pulled into this checkout first), and a worktree task's request_restart
// checks (landedState: merged and live yet?, mainBlocker: can the checkout take main now?; d-0174). recordBootHead runs in
// index.ts's boot, before agent.recover.
import { spawn, spawnSync } from "node:child_process";
import { syncSpawn } from "./syncSpawn.ts";
import fs from "node:fs";
import path from "node:path";
import type { AutoPullSettings, AutoPullStatus, PullEvery } from "../../shared/types.ts";
import { taskRef } from "../../shared/taskRef.ts";
import { addEvent, db, flush, persist } from "./store.ts";
import { broadcast } from "./bus.ts";
import { getAgent } from "./agents.ts";
import { DULL_AGENT } from "./messages.ts";
import {
  busyForRestart, dropRestartRequests, killTree, pullInProgress, restart, restarting, restartPending, restartRequests, setPulledRestart,
  setPullInProgress, supervised, type RestartRequest,
} from "./restart.ts";
import { envVar } from "./legacy.ts";
import { isSelfProject } from "./seed.ts";
import { DEFAULT_ROUTINE } from "./taskRoutine.ts";
import { clip, now, oneLine } from "./util.ts";

export const REPO_ROOT = path.resolve(import.meta.dirname, "../..");
const HOUR = 3_600_000;
const GIT_TIMEOUT_MS = 30_000;
const NET_TIMEOUT_MS = 120_000;
const INSTALL_TIMEOUT_MS = 5 * 60_000;
const BUILD_TIMEOUT_MS = 10 * 60_000;

// ---------- pure ----------
/** Time between fetches; null = never. */
export const PULL_INTERVAL_MS: Record<PullEvery, number | null> = { hourly: HOUR, "2h": 2 * HOUR, "12h": 12 * HOUR, daily: 24 * HOUR, never: null };

/** A fetch is due: `every` has passed since the last one (none yet, or a clock that went back: at once). */
export function pullDue(every: PullEvery, lastCheckAt: string | undefined, nowMs: number): boolean {
  const ms = PULL_INTERVAL_MS[every];
  if (ms == null) return false;
  const last = lastCheckAt ? Date.parse(lastCheckAt) : NaN;
  return !Number.isFinite(last) || nowMs < last || nowMs - last >= ms;
}

export interface FollowUps { installServer: boolean; installWeb: boolean; build: boolean; restart: boolean }

/**
 * What a pull that changed `paths` (repo-relative, `git diff --name-only`) needs after it. `sinceBuild`: the files changed
 * since the commit web/dist was built from (null = unknown): a web/ or shared/ change there needs the build too, also when
 * the checkout's previous HEAD already had it (a merged task branch that never built).
 */
export function pullFollowUps(paths: string[], sinceBuild: string[] | null = null): FollowUps {
  const under = (dir: string, ps = paths) => ps.some((p) => p.startsWith(`${dir}/`));
  const deps = (dir: string) => paths.some((p) => p === `${dir}/package.json` || p === `${dir}/bun.lock`);
  const web = (ps: string[]) => under("web", ps) || under("shared", ps);
  return {
    installServer: deps("server"),
    installWeb: deps("web"),
    build: web(paths) || (!!sinceBuild && web(sinceBuild)),
    restart: under("server") || under("shared") || under("scripts") || under("runner"),
  };
}

export type PullAction = "current" | "wait" | "pull" | "handover";

/** Nothing new; new commits but a task is working; fast-forward; or hand a merge to the Dull agent. */
export function pullAction(s: { behind: number; ahead: number; idle: boolean }): PullAction {
  if (s.behind === 0) return "current";
  if (!s.idle) return "wait";
  return s.ahead === 0 ? "pull" : "handover";
}

/** git refused the fast-forward because local changes or untracked files are in the way (a merge task's job), not for a passing reason (a lock, a timeout). */
export const inTheWay = (gitOutput: string) => /would be overwritten/.test(gitOutput);

// ---------- git ----------
export interface RunResult { code: number | null; stdout: string; stderr: string }

/** `cmd` in `cwd`, no stdin and no prompts (ssh in batch mode); after `timeoutMs` the tree is killed and it resolves at once. code null = it didn't start or timed out. */
function run(cmd: string, args: string[], cwd: string, timeoutMs: number): Promise<RunResult> {
  return new Promise((resolve) => {
    const env: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_SSH_COMMAND: process.env.GIT_SSH_COMMAND ?? "ssh -o BatchMode=yes" };
    for (const k of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"]) delete env[k];
    const p = spawn(cmd, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    let stdout = "", stderr = "";
    p.stdout.on("data", (d) => (stdout += d));
    p.stderr.on("data", (d) => (stderr += d));
    // Not waiting for "close": a grandchild that outlives the kill keeps the pipes open.
    const timer = setTimeout(() => {
      killTree(p.pid);
      p.stdout.destroy();
      p.stderr.destroy();
      resolve({ code: null, stdout, stderr: `${stderr}\nTimed out after ${Math.round(timeoutMs / 1000)} s` });
    }, timeoutMs);
    p.on("error", (e) => { clearTimeout(timer); resolve({ code: null, stdout, stderr: `${stderr}${e.message}` }); });
    p.on("close", (code) => { clearTimeout(timer); resolve({ code, stdout, stderr }); });
  });
}

export const git = (root: string, args: string[], timeoutMs = GIT_TIMEOUT_MS) => run("git", ["-C", root, ...args], root, timeoutMs);
const output = (r: RunResult) => `${r.stderr}\n${r.stdout}`.trim();
export const errorLine = (out: string) => {
  const lines = out.split(/\r?\n/);
  return clip(oneLine(lines.find((l) => /^(fatal|error):|^! \[/.test(l.trim())) ?? lines[0] ?? ""), 200);
};
export const firstLine = (r: RunResult) => errorLine(output(r)) || `exit ${r.code}`;
export const tail = (s: string, lines = 30) => s.trim().split(/\r?\n/).slice(-lines).join("\n");
const fileList = (s: string) => s.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
const headOf = async (root: string) => (await git(root, ["rev-parse", "HEAD"])).stdout.trim();
const diffFiles = async (root: string, a: string, b: string) => {
  const r = await git(root, ["diff", "--name-only", a, b]);
  return r.code === 0 ? fileList(r.stdout) : null;
};

/** web/dist's build stamp: the commit it was built from (written by web/vite.config.ts at each build). */
export const BUILT_FROM = ".built-from";
/** The commit `root`'s web/dist was built from, or null: no stamp (no build yet, built without git), unreadable or odd. */
export function builtFrom(root: string): string | null {
  try {
    const sha = fs.readFileSync(path.join(root, "web", "dist", BUILT_FROM), "utf8").trim();
    return /^[0-9a-f]{40}([0-9a-f]{24})?$/.test(sha) ? sha : null;
  } catch {
    return null;
  }
}

/**
 * apply's and pullNow's follow-ups: pullFollowUps of `files` (what changed up to `head`) and of what changed since
 * web/dist's stamp. No stamp, or one git doesn't know: `files` only (the diff fails: null).
 */
async function followUps(root: string, files: string[], head: string): Promise<FollowUps> {
  const stamp = builtFrom(root);
  return pullFollowUps(files, stamp && stamp !== head ? await diffFiles(root, stamp, head) : null);
}

let lock: Promise<unknown> = Promise.resolve();
/** One git lock for the server's pulls (auto-pull, project pulls, pull_and_restart, merge sync): `fn` runs once the previous holder is done. */
export function withPullLock<T>(fn: () => Promise<T>): Promise<T> {
  const next = lock.then(fn);
  lock = next.catch(() => undefined);
  return next;
}

let boot: { root: string; head: string } | null = null;
/** The commit the running server booted from (index.ts boot, before agent.recover: its liveWait check needs it). */
export function recordBootHead(root = REPO_ROOT): string | null {
  const r = syncSpawn("git", ["-C", root, "rev-parse", "HEAD"], { encoding: "utf8", timeout: GIT_TIMEOUT_MS, windowsHide: true });
  const head = r.status === 0 ? r.stdout.trim() : "";
  boot = head ? { root, head } : null;
  return liveHead();
}
export const liveHead = () => boot?.head ?? null;

const SHA = /^[0-9a-f]{7,64}$/;
/** `sha` is `of` or one of its ancestors in `root`'s repo (worktrees share the object store). An unknown commit: false. */
export const isAncestor = async (root: string, sha: string, of: string) =>
  SHA.test(sha) && (await git(root, ["merge-base", "--is-ancestor", sha, of])).code === 0;

/** isAncestor, sync (agent.recover at boot: each task's Task.liveWait against the boot commit). */
export function isAncestorSync(sha: string, of: string, root = REPO_ROOT): boolean {
  if (!SHA.test(sha) || !SHA.test(of)) return false;
  const r = syncSpawn("git", ["-C", root, "merge-base", "--is-ancestor", sha, of], { encoding: "utf8", timeout: GIT_TIMEOUT_MS, windowsHide: true });
  return r.status === 0;
}

/** The live code (the boot commit, else `from`) differs from `head` where a restart is needed; `files` = from..head. */
async function liveCodeChanged(root: string, from: string, head: string, files: string[]): Promise<boolean> {
  const base = boot?.root === root ? boot.head : null;
  const live = base && base !== from ? await diffFiles(root, base, head) : null;
  return pullFollowUps(live ?? files).restart;
}

/** `git fetch` of the current branch's remote: null when it worked, else what went wrong (one line). */
export async function fetchUpstream(root = REPO_ROOT, timeoutMs = NET_TIMEOUT_MS): Promise<string | null> {
  const r = await git(root, ["fetch", "--quiet"], timeoutMs);
  return r.code === 0 ? null : firstLine(r);
}

export type BranchState =
  | { ok: true; branch: string; upstream: string; upstreamSha: string; ahead: number; behind: number }
  | { ok: false; reason: string };

/** The checked-out branch against its upstream (as last fetched). A detached HEAD or no upstream: a reason. */
export async function branchState(root = REPO_ROOT): Promise<BranchState> {
  const b = await git(root, ["symbolic-ref", "--short", "-q", "HEAD"]);
  const branch = b.stdout.trim();
  if (b.code === null) return { ok: false, reason: firstLine(b) };
  if (b.code !== 0 || !branch) return { ok: false, reason: "HEAD is detached (no branch checked out)" };
  const u = await git(root, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]);
  const upstream = u.stdout.trim();
  if (u.code !== 0 || !upstream) return { ok: false, reason: `${branch} has no upstream branch` };
  const sha = await git(root, ["rev-parse", "@{u}"]);
  const counts = await git(root, ["rev-list", "--left-right", "--count", "HEAD...@{u}"]);
  const [ahead, behind] = counts.stdout.trim().split(/\s+/).map(Number);
  if (sha.code !== 0 || counts.code !== 0 || !Number.isInteger(ahead) || !Number.isInteger(behind))
    return { ok: false, reason: `Couldn't compare ${branch} with ${upstream}: ${firstLine(sha.code !== 0 ? sha : counts)}` };
  return { ok: true, branch, upstream, upstreamSha: sha.stdout.trim(), ahead, behind };
}

export type FastForward =
  | { ok: true; from: string; to: string; commits: number; changed: string[] }
  | { ok: false; output: string };

/** `git merge --ff-only @{u}`: what it moved and the files it changed, or git's output when it refused (e.g. local changes in the way). */
export async function fastForward(root = REPO_ROOT, timeoutMs = NET_TIMEOUT_MS): Promise<FastForward> {
  const head = () => git(root, ["rev-parse", "HEAD"]).then((r) => r.stdout.trim());
  const from = await head();
  const merge = await git(root, ["merge", "--ff-only", "--quiet", "@{u}"], timeoutMs);
  if (merge.code !== 0) return { ok: false, output: output(merge) || `git merge exited with ${merge.code}` };
  const to = await head();
  const diff = await git(root, ["diff", "--name-only", from, to]);
  const count = await git(root, ["rev-list", "--count", `${from}..${to}`]);
  return { ok: true, from, to, commits: Number(count.stdout.trim()) || 0, changed: fileList(diff.stdout) };
}

// ---------- create_task start pass ----------
const START_PASS_MS = 6 * HOUR;
const startPasses = new Map<string, number>();
/** create_task { start: true } (dullAgent.ts) may start one task on `projectId`: auto-pull asked the Dull agent for one there in the last 6 hours. */
export const startPassOpen = (projectId: string | undefined) => !!projectId && (startPasses.get(projectId) ?? 0) > Date.now();
/** That start went through: the pass is used. */
export const takeStartPass = (projectId: string) => { startPasses.delete(projectId); };
/** Auto-pull asks the Dull agent for a task on `projectId`. */
export const openStartPass = (projectId: string | undefined) => { if (projectId) startPasses.set(projectId, Date.now() + START_PASS_MS); };

// ---------- the tick ----------
/** The Dull agent, injected (index.ts) so this module stays testable. */
export interface AutoPullHooks {
  /** A system row in the Dull agent's thread plus a hidden message that wakes it (dullAgent.ts wakeDullAgent). */
  wake: (row: string, text: string) => void;
  /** A system row in the Dull agent's thread, no wake. */
  note: (text: string) => void;
  /** Starts the tasks held while the pull ran (agent.ts pumpQueue). */
  pumpQueue: () => void;
}

type Branch = Extract<BranchState, { ok: true }>;
export const short = (sha: string) => sha.slice(0, 7);
export const plural = (n: number, what: string) => `${n} ${what}${n === 1 ? "" : "s"}`;
const selfProjectId = () => db.projects.find(isSelfProject)?.id ?? "(list_projects: the Dull project)";
/** The routine a task create_task makes on Dull's own project carries (required there): `id` while the library has it. */
const routineOr = (id: string) => (db.routines.some((r) => r.id === id && !r.archived) ? id : DEFAULT_ROUTINE);

function save(patch: Partial<AutoPullSettings>) {
  db.settings.autoPull = { ...db.settings.autoPull, ...patch };
  persist("settings");
  broadcast("settings", db.settings);
}

/** Writes `last` only when its kind or text changes. */
function setStatus(kind: AutoPullStatus["kind"], text: string) {
  const prev = db.settings.autoPull.last;
  text = clip(oneLine(text), 300);
  if (prev?.kind === kind && prev.text === text) return;
  save({ last: { at: now(), kind, text } });
}

/** The restart's safe moment: no task working (busyForRestart), the Dull agent not working, no restart under way. */
const tasksIdle = () => !db.tasks.some((t) => busyForRestart(t, db.agents)) && !restarting();
const idle = () => tasksIdle() && getAgent(DULL_AGENT)?.status !== "working";

let inFlight = false;

/** One check (every minute): fetch when due, then pull, finish owed follow-ups, wait or hand over. Never overlaps; errors are logged. */
export async function autoPullTick(h: AutoPullHooks, root = REPO_ROOT) {
  if (inFlight) return;
  inFlight = true;
  try {
    await withPullLock(() => check(h, root));
  } catch (e: any) {
    console.error(`Auto-pull failed: ${e?.message ?? e}`);
  } finally {
    inFlight = false;
  }
}

async function check(h: AutoPullHooks, root: string) {
  const s = db.settings.autoPull;
  if (s.every === "never") {
    const owed = s.owed;
    if (!owed || owed.failedAt || !idle()) return;
    const st = await branchState(root);
    return held(h, () => apply(h, root, owed.from, st.ok ? st.upstream : "origin"));
  }
  const fetched = pullDue(s.every, s.lastCheckAt, Date.now());
  if (fetched) {
    const failed = await fetchUpstream(root);
    save({ lastCheckAt: now() });
    if (failed) return setStatus("failed", `Couldn't fetch: ${failed}`);
  }
  const st = await branchState(root);
  if (!st.ok) return setStatus("failed", `Can't pull: ${st.reason}`);
  const { owed, handedOver, last } = db.settings.autoPull;
  const handed = st.behind > 0 && handedOver === st.upstreamSha; // the Dull agent has this one
  const free = idle();
  const action = pullAction({ ...st, idle: free });
  if (action === "pull" && !handed) return held(h, () => pull(h, root, st));
  if (owed && free && (!owed.failedAt || fetched)) return held(h, () => apply(h, root, owed.from, st.upstream));
  if (handed) return;
  const remote = st.upstream.split("/")[0];
  if (action === "handover")
    return handOver(h, st, `${plural(st.ahead, "local commit")} not on ${remote}, ${plural(st.behind, "new commit")} on ${st.upstream}`);
  // Between fetches, "current" / "waiting" don't hide what the last pull or failure said, and never while follow-ups are
  // owed; a merge that caught up does.
  const quiet = !owed && (fetched || !last || ["current", "waiting"].includes(last.kind) || (action === "current" && last.kind === "handed-over"));
  if (!quiet) return;
  if (action === "current") setStatus("current", `Up to date with ${st.upstream}${st.ahead ? ` (${plural(st.ahead, "local commit")} not on ${remote})` : ""}`);
  else setStatus("waiting", `${plural(st.behind, "new commit")} on ${st.upstream}` +
    (st.ahead ? ` and ${st.ahead} local; asking the Dull agent to merge once no task is working` : "; pulling once no task is working"));
}

/** New starts wait while `work` runs (pullInProgress); they go ahead after it unless it restarted the server. */
async function held(h: AutoPullHooks, work: () => Promise<boolean>) {
  setPullInProgress(true);
  let restarts = false;
  try {
    restarts = await work();
  } finally {
    if (!restarts) {
      setPullInProgress(false);
      h.pumpQueue();
    }
  }
}

/** Fast-forward, then the follow-ups of everything owed (a pull while owed keeps owed.from). true = the server restarts. */
async function pull(h: AutoPullHooks, root: string, st: Branch): Promise<boolean> {
  const ff = await fastForward(root);
  if (!ff.ok) {
    if (inTheWay(ff.output)) handOver(h, st, `git merge --ff-only refused:\n${tail(ff.output, 15)}`);
    else setStatus("failed", `Couldn't fast-forward (trying again in a minute): ${errorLine(ff.output)}`);
    return false;
  }
  const from = db.settings.autoPull.owed?.from ?? ff.from;
  save({ owed: { from } });
  return apply(h, root, from, st.upstream);
}

/** The installs and the web build `f` asks for, in `root`, in order; `failed` = the first that didn't go through. */
async function install(root: string, f: FollowUps) {
  const done: { installed: string[]; built: boolean; failed?: { what: string; out: string } } = { installed: [], built: false };
  const steps: [boolean, string, string, string[], number][] = [
    [f.installServer, "bun install failed in server/", "server", ["install"], INSTALL_TIMEOUT_MS],
    [f.installWeb, "bun install failed in web/", "web", ["install"], INSTALL_TIMEOUT_MS],
    [f.build, "the web build failed", "web", ["run", "build"], BUILD_TIMEOUT_MS],
  ];
  for (const [needed, what, dir, args, timeout] of steps) {
    if (!needed) continue;
    const r = await run(process.execPath, args, path.join(root, dir), timeout);
    if (r.code !== 0) return { ...done, failed: { what, out: output(r) } };
    if (args[0] === "install") done.installed.push(dir);
    else done.built = true;
  }
  return done;
}

/**
 * The follow-ups of the commits from `from` to HEAD: install and build as the changed files need (the build also when web/
 * or shared/ changed since web/dist's stamp: `followUps`), then restart when the live server's code (its boot commit)
 * differs where it matters or a restart is pending (it rides along), if still no task is working; else owed until then. A
 * failure stays owed too, retried at each fetch. true = the server restarts.
 */
async function apply(h: AutoPullHooks, root: string, from: string, upstream: string): Promise<boolean> {
  const head = await headOf(root);
  const diff = await git(root, ["diff", "--name-only", from, head]);
  if (!head || diff.code !== 0) return fail(h, from, head, `Couldn't list what changed since ${short(from)}`, output(diff));
  const moved = from !== head;
  const n = moved ? Number((await git(root, ["rev-list", "--count", `${from}..${head}`])).stdout.trim()) || 0 : 0;
  const pulled = moved ? `Pulled ${plural(n, "commit")} (${short(from)} → ${short(head)})` : `${short(head)} (checked out, not live yet)`;
  const files = fileList(diff.stdout);
  const f = await followUps(root, files, head);
  const done = await install(root, f);
  if (done.failed) return fail(h, from, head, `${pulled} but ${done.failed.what}`, done.failed.out);
  if (!(await liveCodeChanged(root, from, head, files)) && !restartPending()) {
    save({ owed: undefined });
    if (!moved) return false;
    const rebuilt = [f.installWeb && "web dependencies installed", f.build && "web app rebuilt"].filter(Boolean).join(", ") || "nothing to rebuild";
    setStatus("pulled", `${pulled}; ${rebuilt}`);
    h.note(`Auto-pull: ${pulled.toLowerCase()} from ${upstream}; ${rebuilt}`);
    return false;
  }
  if (!idle()) {
    save({ owed: { from } });
    setStatus("pulled", `${pulled}; restarting once no task is working`);
    return false;
  }
  save({ owed: undefined });
  setStatus("pulled", `${pulled}; restarting`);
  h.note(`Auto-pull: ${moved ? `${pulled.toLowerCase()} from ${upstream}` : pulled}; restarting`);
  flush(); // persist is debounced and the restart exits
  try {
    await restart(moved ? `pulled ${plural(n, "commit")} from ${upstream}` : `to run ${short(head)}`, 1000, "auto-pull");
    return true;
  } catch (e: any) {
    return fail(h, from, head, `${pulled} but the new code failed the preflight; the server keeps running the old code`, String(e?.message ?? e));
  }
}

/** Follow-ups failed at `head`: owed, retried at each fetch. The Dull agent hears once per HEAD. */
function fail(h: AutoPullHooks, from: string, head: string, what: string, out: string): false {
  const told = db.settings.autoPull.owed?.failedAt === head;
  save({ owed: { from, failedAt: head } });
  setStatus("failed", what);
  if (told) return false;
  openStartPass(db.projects.find(isSelfProject)?.id);
  h.wake(`Auto-pull: ${what}`, [
    `[Dull] Auto-pull: ${what}. The server keeps running the code it has; auto-pull tries again at each fetch.`,
    `Output (last lines):\n${tail(out) || "(none)"}`,
    ...(restartPending() ? ["Restart requests are pending: they are yours again (restart_server)."] : []),
    "Tell the owner in one line. If it needs a fix, you may create and start a task on the Dull project for it " +
    `(create_task { projectId: "${selfProjectId()}", routineId: "${routineOr("bug-fix")}", start: true }).`,
  ].join("\n\n"));
  return false;
}

/** Once per upstream commit: the Dull agent creates and starts a merge task on the Dull project. */
function handOver(h: AutoPullHooks, st: Branch, why: string) {
  if (db.settings.autoPull.handedOver === st.upstreamSha) return;
  save({ handedOver: st.upstreamSha });
  setStatus("handed-over", `${st.branch} can't fast-forward to ${st.upstream}; the Dull agent was asked for a merge task`);
  openStartPass(db.projects.find(isSelfProject)?.id);
  const description = `Pull ${st.upstream} and merge it into ${st.branch}, resolving conflicts so both sides' intent is kept. ` +
    "Never reset, rebase or force-push. Never stash, discard or commit changes you didn't make: if local changes are in the " +
    "way, ask the owner. Run bun install where package.json or bun.lock changed, then the checks (type-check, lint, unit " +
    "tests), then bun run build when web/ or shared/ changed. Follow CLAUDE.md for commits and pushes. If server code " +
    "changed, call request_restart once it is committed.";
  h.wake(`Auto-pull: ${st.branch} can't fast-forward to ${st.upstream}`, [
    `[Dull] Auto-pull: ${st.branch} can't fast-forward to ${st.upstream} (${short(st.upstreamSha)}).`,
    `Why: ${why}`,
    `Create AND start a task on the Dull project to merge it: create_task { projectId: "${selfProjectId()}", title: "Merge ${st.upstream}", ` +
    `routineId: "${routineOr("quick-task")}", start: true, description: ${JSON.stringify(description)} }. Then tell the owner in one line.`,
  ].join("\n\n"));
}

/**
 * Dull's checkout moved outside the tick (a merge landed): the next tick installs and builds what from..HEAD and web/dist's
 * stamp need, and restarts once idle when the live code differs. An older owed `from` is kept. restart = a restart will be
 * needed.
 */
export async function oweFollowUps(from: string, root = REPO_ROOT): Promise<{ restart: boolean }> {
  save({ owed: { from: db.settings.autoPull.owed?.from ?? from } });
  const head = await headOf(root);
  return { restart: !!head && (await liveCodeChanged(root, from, head, (await diffFiles(root, from, head)) ?? [])) };
}

// ---------- pull_and_restart (the Dull agent, dullAgent.ts) ----------
type Moved = { ok: true; from: string; to: string; commits: number; branch: string; switchedFrom?: string };
export type PullNow =
  | { ok: false; reason: string }
  | Moved & { installed: string[]; built: boolean; restart: "none" | "now" | "pending" | "failed"; restartError?: string; detail: string };
export type PullNowHooks = AutoPullHooks & { busyIn: (root: string) => string | null };

export interface PullNowOptions {
  root?: string;
  supervised?: boolean;
  restartFn?: (reason: string, delayMs: number) => Promise<void>;
  idleFn?: () => boolean;
  /** The Dull agent's one-line why, added to the restart's reason. */
  reason?: string;
}

export const branchNameOk = (b: string) => /^[A-Za-z0-9][\w./-]*$/.test(b) && !b.includes("..") && !b.endsWith(".lock") && !b.endsWith("/");

const pullBusy = () =>
  restarting() ? "A restart is already under way." : pullInProgress() ? "Auto-pull is pulling; it restarts the server itself when done." : null;

/** A merge, rebase, cherry-pick or revert under way in `root` ("A merge"), else null. */
export async function underWay(root: string): Promise<string | null> {
  const marks: [string, string][] = [["MERGE_HEAD", "A merge"], ["rebase-merge", "A rebase"], ["rebase-apply", "A rebase"], ["CHERRY_PICK_HEAD", "A cherry-pick"], ["REVERT_HEAD", "A revert"]];
  const r = await git(root, ["rev-parse", ...marks.flatMap(([m]) => ["--git-path", m])]);
  const paths = r.stdout.split(/\r?\n/).filter(Boolean);
  return marks.find((_, i) => paths[i] && fs.existsSync(path.resolve(root, paths[i])))?.[1] ?? null;
}

/**
 * The Dull agent's pull_and_restart: fetch origin/<branch>, fast-forward the checkout to it (switching to it when another
 * branch is checked out), then install and build what changed and restart when the live code changed: now when no task is
 * working, else pending (restart.ts setPulledRestart). Refusals change nothing. busyIn = a task working in that checkout.
 */
export async function pullNow(branch: string, h: PullNowHooks, o: PullNowOptions = {}): Promise<PullNow> {
  if (!(o.supervised ?? supervised)) return { ok: false, reason: "The server wasn't started with bun start: it can't restart itself." };
  if (!branchNameOk(branch)) return { ok: false, reason: `"${branch}" isn't a branch name.` };
  const busy = pullBusy();
  if (busy) return { ok: false, reason: busy };
  return withPullLock(async () => {
    const busy = pullBusy();
    return busy ? { ok: false, reason: busy } : pullBranch(branch, h, o.root ?? REPO_ROOT, o);
  });
}

async function pullBranch(b: string, h: PullNowHooks, root: string, o: PullNowOptions): Promise<PullNow> {
  const refuse = (reason: string): PullNow => ({ ok: false, reason });
  const remote = `origin/${b}`, tracking = `refs/remotes/origin/${b}`;
  const fetched = await git(root, ["fetch", "--quiet", "--no-tags", "origin", `+refs/heads/${b}:${tracking}`], NET_TIMEOUT_MS);
  if (fetched.code !== 0) return refuse(`Couldn't fetch ${remote}: ${firstLine(fetched)}`);
  const doing = await underWay(root);
  if (doing) return refuse(`${doing} is in progress in the checkout.`);
  const cur = (await git(root, ["symbolic-ref", "--short", "-q", "HEAD"])).stdout.trim();
  if (!cur) return refuse("HEAD is detached (no branch checked out).");
  const status = await git(root, ["status", "--porcelain", "--untracked-files=no"]);
  if (status.code !== 0) return refuse(`Couldn't read the checkout's status: ${firstLine(status)}`);
  const dirty = status.stdout.split(/\r?\n/).filter(Boolean).map((l) => l.slice(3));
  if (dirty.length) return refuse(`uncommitted changes in: ${dirty.slice(0, 3).join(", ")}${dirty.length > 3 ? ` (+${dirty.length - 3} more)` : ""}.`);
  const local = (await git(root, ["rev-parse", "-q", "--verify", `refs/heads/${b}`])).code === 0;
  let ahead = 0, behind = 0;
  if (local) {
    const c = await git(root, ["rev-list", "--left-right", "--count", `refs/heads/${b}...${tracking}`]);
    [ahead, behind] = c.stdout.trim().split(/\s+/).map(Number);
    if (c.code !== 0 || !Number.isInteger(ahead) || !Number.isInteger(behind)) return refuse(`Couldn't compare ${b} with ${remote}: ${firstLine(c)}`);
    if (ahead && behind)
      return refuse(`${b} has diverged: ${plural(ahead, "local commit")} not on origin, ${plural(behind, "new commit")} on ${remote}: needs a merge task.`);
  }
  const from = await headOf(root);
  let switchedFrom: string | undefined;
  if (cur !== b) {
    const label = h.busyIn(root);
    if (label) return refuse(`${label} works in the checkout on ${cur}; switching to ${b} would change its files under it.`);
    // the ref moves first (fetch . refuses a non-fast-forward), so a switch git refuses leaves HEAD where it was
    if (behind > 0) {
      const up = await git(root, ["fetch", "--no-tags", ".", `${tracking}:refs/heads/${b}`]);
      if (up.code !== 0) return refuse(`Couldn't fast-forward the local ${b} to ${remote}: ${firstLine(up)}`);
    }
    const sw = await git(root, local ? ["switch", "--quiet", b] : ["switch", "--quiet", "--track", "-c", b, tracking], NET_TIMEOUT_MS);
    if (sw.code !== 0 && (await git(root, ["symbolic-ref", "--short", "-q", "HEAD"])).stdout.trim() !== b)
      return refuse(`Couldn't switch from ${cur} to ${b}: ${firstLine(sw).replace(/[.:\s]+$/, "")}. ` +
        (behind > 0 ? `Changed nothing but the local ${b} ref (fast-forwarded to ${remote}).` : "Changed nothing."));
    switchedFrom = cur;
  } else if (behind > 0) {
    const ff = await git(root, ["merge", "--ff-only", "--quiet", tracking], NET_TIMEOUT_MS);
    if (ff.code !== 0) return refuse(`Couldn't fast-forward ${b} to ${remote}: ${firstLine(ff)}`);
  }
  const to = await headOf(root);
  const commits = from === to ? 0 : Number((await git(root, ["rev-list", "--count", `${from}..${to}`])).stdout.trim()) || 0;
  const text = switchedFrom
    ? `Switched from ${switchedFrom} to ${b} (${short(from)} → ${short(to)})`
    : from !== to ? `Pulled ${plural(commits, "commit")} into ${b} (${short(from)} → ${short(to)})`
    : `Nothing to pull: ${b} is at ${short(to)}${ahead ? `, ${plural(ahead, "local commit")} ahead of ${remote}` : `, the same as ${remote}`}`;
  const moved: Moved = { ok: true, from, to, commits, branch: b, ...(switchedFrom ? { switchedFrom } : {}) };
  let result!: PullNow;
  await held(h, async () => {
    result = await afterPull(root, moved, text, o);
    return result.ok && result.restart === "now";
  });
  return result;
}

/** pullNow's follow-ups, inside `held`: installs, build, then the restart now, pending or not needed. */
async function afterPull(root: string, base: Moved, moved: string, o: PullNowOptions): Promise<PullNow> {
  const { from, to, commits } = base, remote = `origin/${base.branch}`;
  let since = db.settings.autoPull.owed?.from ?? from;
  let files = await diffFiles(root, since, to);
  if (!files && since !== from) files = await diffFiles(root, (since = from), to);
  const stays = `The checkout stays at ${short(to)}; the server keeps running its code.`;
  if (!files) {
    save({ owed: { from: since, failedAt: to } });
    return { ...base, installed: [], built: false, restart: "failed", detail: `${moved}, but git couldn't list what changed since ${short(since)}. ${stays}` };
  }
  const done = await install(root, await followUps(root, files, to));
  const r = { ...base, installed: done.installed, built: done.built };
  const did = [done.installed.length && `installed the ${done.installed.join(" and ")} dependencies`, done.built && "rebuilt the web app"].filter(Boolean);
  const head = `${moved}${did.length ? `; ${did.join(", ")}` : ""}.`;
  if (done.failed) {
    save({ owed: { from: since, failedAt: to } });
    setStatus("failed", `${moved} but ${done.failed.what}`);
    return { ...r, restart: "failed", detail: `${head} But ${done.failed.what}. ${stays}\nOutput (last lines):\n${tail(done.failed.out, 15) || "(none)"}` };
  }
  if (!(await liveCodeChanged(root, since, to, files)) && !restartPending()) {
    save({ owed: undefined });
    if (from !== to) setStatus("pulled", `${moved}; no restart needed`);
    return { ...r, restart: "none", detail: `${head} The live server already runs this code${done.built ? "; open pages need a reload" : ""}.` };
  }
  const why = o.reason ? ` (${oneLine(o.reason)})` : "";
  save({ owed: undefined });
  if (!(o.idleFn ?? tasksIdle)()) {
    setPulledRestart(`${from !== to ? `${plural(commits, "commit")} from ${remote} to` : `${remote} at`} ${short(to)}${why}`);
    setStatus("pulled", `${moved}; restarting once no task is working`);
    return { ...r, restart: "pending", detail: `${head} Tasks are working, so the restart is pending: new tasks wait, and you're messaged once none is working.` };
  }
  setStatus("pulled", `${moved}; restarting`);
  flush(); // persist is debounced and the restart exits
  try {
    await (o.restartFn ?? ((reason, delayMs) => restart(reason, delayMs, true)))(
      `${from !== to ? `pulled ${plural(commits, "commit")} from ${remote}` : `to run ${short(to)}`}${why}`, 5000);
    return { ...r, restart: "now", detail: `${head} The server restarts in about 5 seconds.` };
  } catch (e: any) {
    const error = String(e?.message ?? e);
    save({ owed: { from: since, failedAt: to } });
    setStatus("failed", `${moved} but the new code failed the preflight; the server keeps running the old code`);
    return { ...r, restart: "failed", restartError: error, detail: `${head} But the restart failed: ${error}` };
  }
}

// ---------- a worktree task's merged change goes live (d-0174) ----------
export type Landed = { state: "unmerged" | "live" | "waits"; sha: string } | { state: "error"; reason: string };

/**
 * request_restart from a Dull task in its own worktree (agent.ts): fetches origin's main there, then says whether the
 * worktree's HEAD is still off origin/main ("unmerged": land it first), already in the live server's boot commit ("live":
 * verify now) or waits for a restart that brings it in ("waits"). Moves no checkout. live = the boot commit (liveHead).
 */
export async function landedState(worktree: string, o: { root?: string; live?: string | null } = {}): Promise<Landed> {
  const fetched = await git(worktree, ["fetch", "--quiet", "--no-tags", "origin", "+refs/heads/main:refs/remotes/origin/main"], NET_TIMEOUT_MS);
  if (fetched.code !== 0) return { state: "error", reason: `Couldn't fetch origin/main: ${firstLine(fetched)}` };
  const sha = await headOf(worktree);
  if (!SHA.test(sha)) return { state: "error", reason: "Couldn't read your worktree's HEAD." };
  if (!(await isAncestor(worktree, sha, "refs/remotes/origin/main"))) return { state: "unmerged", sha };
  const live = o.live === undefined ? liveHead() : o.live;
  return { state: live && (await isAncestor(o.root ?? REPO_ROOT, sha, live)) ? "live" : "waits", sha };
}

/**
 * Whether the server's checkout can take main now for a worktree task's merged commit (restart_server then pulls it): null
 * when it is on main or no task holds it (busyIn: a task in that checkout, projectPull.ts repoWorker), else who holds it on
 * which branch (the change goes live once that task lands and merge sync moves the checkout back to main).
 */
export async function mainBlocker(root: string, busyIn: (root: string) => string | null): Promise<{ holder: string; branch: string } | null> {
  const cur = (await git(root, ["symbolic-ref", "--short", "-q", "HEAD"])).stdout.trim();
  if (cur === "main") return null;
  const holder = busyIn(root);
  return holder ? { holder, branch: cur || "a detached HEAD" } : null;
}

export type RestartServer =
  | { ok: true; restart: "now" | "pending"; detail: string; dropped: string[] }
  | { ok: false; failed: boolean; why: string; detail: string; dropped: string[] };

export type RestartServerOptions = Omit<PullNowOptions, "reason">;

const titled = (id: string) => {
  const t = db.tasks.find((x) => x.id === id);
  return t ? `${taskRef(t.num)} "${t.title}"` : id;
};

/**
 * The owner turned pulling Dull's own repo off: Settings › About › Pull updates "never", or DULL_AUTO_PULL=off. Then nothing
 * on Dull's behalf fetches origin into its checkout (d-0197 audit): a worktree task's merged change waits for the owner.
 */
export const pullsOff = () => db.settings.autoPull.every === "never" || envVar("AUTO_PULL") === "off";

/**
 * restart_server's decision (dullAgent.ts wraps it). A pending pull request (RestartRequest.pull) whose commit the server's
 * checkout lacks: pullNow("main") first (its refusals change nothing; it installs, builds and restarts now when idle, else
 * pending), else the plain restart. A refused pull, or pulling turned off (pullsOff: no fetch at all), drops those pull
 * requests (each gets a row; their Task.liveWait stays, so the restart that brings main in wakes them) and restarts for
 * the rest when any is pending; with none left it is refused.
 * failed: the restart (or the pull's install or build) went wrong, so the caller clears the requests (restartFailed).
 * dropped: the dropped requesters (they lose pausedFor: agent.ts releaseFromRestart / restartCalledOff).
 */
export async function restartServer(reason: string, h: PullNowHooks, o: RestartServerOptions = {}): Promise<RestartServer> {
  const root = o.root ?? REPO_ROOT;
  const head = await headOf(root);
  const owed: RestartRequest[] = [];
  for (const r of restartRequests()) if (r.pull && !(head && (await isAncestor(root, r.pull, head)))) owed.push(r);
  let lead = "", dropped: string[] = [];
  if (owed.length) {
    const p = pullsOff() ? null : await pullNow("main", h, { ...o, root, reason }); // null: pulling is off, nothing fetched
    if (p?.ok) {
      if (p.restartError) return { ok: false, failed: true, why: p.restartError, detail: p.detail, dropped };
      if (p.restart === "failed") return { ok: false, failed: true, why: p.detail, detail: p.detail, dropped };
      if (p.restart !== "none") return { ok: true, restart: p.restart, detail: p.detail, dropped };
      lead = `${p.detail} `;
    } else {
      dropped = owed.map((r) => r.taskId);
      dropRestartRequests(dropped);
      const row = !p
        ? "Pulling updates is off on this Dull, so the server's checkout doesn't take main: your merged change waits until the " +
          "owner updates Dull, and the restart that brings it live wakes you to verify it."
        : `The server's checkout can't take main now (${clip(oneLine(p.reason), 200)}): your merged change waits, and the ` +
          "restart that brings it live wakes you to verify it.";
      for (const id of dropped) addEvent(id, { kind: "system", text: row });
      const who = dropped.map(titled).join(", ");
      const why = !p
        ? `Pulling updates is off (Settings › About › Pull updates "never", or DULL_AUTO_PULL=off), so restart_server doesn't ` +
          `fetch origin/main for ${who}: the owner has to update Dull (pull_and_restart when they ask for it, or by hand)`
        : `Couldn't bring origin/main into the server's checkout for ${who}: ${p.reason}`;
      const waits = !p
        ? "Their merged changes wait; the restart that runs them (after the owner updates Dull) wakes them to verify."
        : "Their merged changes wait for the checkout; the restart that brings main in (auto-pull's, or a later restart_server) wakes them to verify.";
      if (!restartPending()) return { ok: false, failed: false, why, detail: `Not restarted. ${why} ${waits}`, dropped };
      lead = `${why} ${waits} Restarting for the other requests. `;
    }
  }
  try {
    await (o.restartFn ?? ((r, d) => restart(r, d)))(reason, 5000);
  } catch (e: any) {
    const why = String(e?.message ?? e);
    return { ok: false, failed: true, why, detail: `${lead}${why}`, dropped };
  }
  return { ok: true, restart: "now", detail: `${lead}Preflight passed.`, dropped };
}

/**
 * On boot: checks Dull's repo, then `then` (projectPull.ts: the other projects' repos), every minute, one after the other.
 * Only under the supervisor (it restarts the server) and unless DULL_AUTO_PULL=off.
 */
export function startAutoPull(h: AutoPullHooks, then: () => Promise<void>) {
  if (!supervised || envVar("AUTO_PULL") === "off") {
    console.log(`Auto-pull is off (${!supervised ? "not started with bun start" : "DULL_AUTO_PULL=off"}).`);
    return;
  }
  let ticking = false;
  setInterval(() => {
    if (ticking) return;
    ticking = true;
    void autoPullTick(h).then(then).finally(() => { ticking = false; });
  }, 60_000).unref();
}
