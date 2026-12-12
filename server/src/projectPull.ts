// Auto-pull of the other projects' repos (owner, 2026-11-22; PRODUCT §11). Every Project.autoPull.every the server fetches
// the repo of the project's folder on this PC, once per repo root (projects sharing one form a group). When the checked-out
// branch tracks the remote's default branch and no task is active in that repo's main checkout, new upstream commits are
// fast-forwarded with no agent and no model call (a system row only); no install, build or restart. A branch that can't
// fast-forward goes to the Dull agent once per upstream commit: it creates and starts a merge task on the project.
// Anything else is status only, retried at the next check. Dull's own repo is autoPull.ts's.
import fs from "node:fs";
import path from "node:path";
import type { AgentInfo, AutoPullStatus, Project, ProjectPullSettings, Task, TaskStatus } from "../../shared/types.ts";
import { LOCAL_MACHINE } from "../../shared/runner.ts";
import { taskFolder, taskMachine } from "../../shared/folders.ts";
import { taskRef } from "../../shared/taskRef.ts";
import { db, saveProject } from "./store.ts";
import { busyForRestart, restarting } from "./restart.ts";
import { isSelfProject } from "./seed.ts";
import { clip, now, oneLine } from "./util.ts";
import {
  branchState, errorLine, fastForward, fetchUpstream, firstLine, git, inTheWay, openStartPass, plural, PULL_INTERVAL_MS, pullAction,
  pullDue, REPO_ROOT, short, tail, withPullLock, type AutoPullHooks, type BranchState,
} from "./autoPull.ts";

// ---------- pure ----------
const norm = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
const inside = (dir: string, root: string) => norm(dir) === norm(root) || norm(dir).startsWith(`${norm(root)}/`);

/** A group's fetch is due: its shortest interval has passed since the latest fetch of any of its projects. */
export function groupDue(pulls: ProjectPullSettings[], nowMs: number): boolean {
  const on = pulls.filter((s) => PULL_INTERVAL_MS[s.every] != null);
  if (!on.length) return false;
  const every = on.reduce((a, s) => (PULL_INTERVAL_MS[s.every]! < PULL_INTERVAL_MS[a.every]! ? s : a)).every;
  const last = on.reduce<string | undefined>((a, s) => (s.lastCheckAt && (!a || Date.parse(s.lastCheckAt) > Date.parse(a)) ? s.lastCheckAt : a), undefined);
  return pullDue(every, last, nowMs);
}

const HOLDS_CHECKOUT: TaskStatus[] = ["running", "waiting", "paused", "queued"];

/**
 * The task that makes it no moment to pull the repo at `root`: one on this PC running, waiting, paused or queued (or a
 * sub-agent of it works) in its main checkout, or in a folder that holds it. Tasks in their own worktree or on a paired
 * machine don't share that working tree.
 */
export function repoWorker(root: string, tasks: Task[], projects: Project[], agents: AgentInfo[]): Task | undefined {
  return tasks.find((t) => {
    const active = HOLDS_CHECKOUT.includes(t.status) || busyForRestart(t, agents);
    if (t.worktreeAt || taskMachine(t) !== LOCAL_MACHINE || !active) return false;
    const folder = taskFolder(t, projects.find((p) => p.id === t.projectId));
    return !!folder && (inside(folder, root) || inside(root, folder));
  });
}

export const repoBusy = (root: string, tasks: Task[], projects: Project[], agents: AgentInfo[]) => !!repoWorker(root, tasks, projects, agents);

/** A task working in a checkout, as the label refusals and notes name it: d-0074 "title". */
export const workerLabel = (t: Pick<Task, "num" | "title">) => `${taskRef(t.num)} "${t.title}"`;

/**
 * Why the checked-out `branch` (tracking `upstream` of `remote`) isn't pulled; null = its upstream is the remote's default
 * branch: `defaultUpstream` (refs/remotes/<remote>/HEAD, e.g. origin/main), or main / master when the remote has none.
 */
export function notDefaultBranch(branch: string, upstream: string, remote: string, defaultUpstream: string | null): string | null {
  if (!remote || !upstream.startsWith(`${remote}/`)) return `Not pulling: ${branch} tracks ${upstream}, not a remote branch`;
  const ok = defaultUpstream ? [defaultUpstream] : [`${remote}/main`, `${remote}/master`];
  if (ok.includes(upstream)) return null;
  const names = ok.map((u) => u.slice(remote.length + 1));
  return names.includes(branch)
    ? `Not pulling: ${branch} tracks ${upstream}, not ${ok.join(" or ")}`
    : `Not pulling: ${branch} is checked out, not ${names.join(" or ")}`;
}

export interface PullGroup { root: string; projects: Project[] }

/** The project a merge task goes to: the group's one whose folder is the repo root, else its first. */
export const leadProject = (g: PullGroup) => g.projects.find((p) => norm(p.path) === norm(g.root)) ?? g.projects[0];

// ---------- the tick ----------
export type ProjectPullHooks = Pick<AutoPullHooks, "wake" | "note">;
type Branch = Extract<BranchState, { ok: true }>;
const FETCH_FAILED = "Couldn't fetch:";
/** A fetch, and a merge or switch of a big checkout (LFS, hooks): git killed mid-checkout leaves index.lock and half the files. */
export const FETCH_TIMEOUT_MS = 10 * 60_000;
export const MERGE_TIMEOUT_MS = 15 * 60_000;
const FETCH_RETRY_MS = 15 * 60_000;
/** Repo root (norm) -> when a failed fetch is tried again (sooner than a whole interval: a Mac may wake offline). */
const fetchRetryAt = new Map<string, number>();

const enabled = () => db.projects.filter((p) => p.path && p.autoPull && p.autoPull.every !== "never" && !isSelfProject(p));
const pullsOf = (projects: Project[]) => projects.flatMap((p) => (p.autoPull ? [p.autoPull] : []));

/** `g` keeping only the projects still there, still pulled and at the folder it was built from (the owner may edit them during a fetch). */
const still = (g: PullGroup, paths: Map<Project, string>): PullGroup => ({
  ...g,
  projects: g.projects.filter((p) => db.projects.includes(p) && !!p.autoPull && p.autoPull.every !== "never" && p.path === paths.get(p)),
});

/** Writes `patch` on each of `projects` still there. */
function save(projects: Project[], patch: Partial<ProjectPullSettings>) {
  for (const p of projects) {
    if (!p.autoPull || !db.projects.includes(p)) continue;
    p.autoPull = { ...p.autoPull, ...patch };
    saveProject(p);
  }
}

/** Writes `last` on those of `projects` whose kind or text differs. */
function setStatus(projects: Project[], kind: AutoPullStatus["kind"], text: string) {
  text = clip(oneLine(text), 300);
  save(projects.filter((p) => p.autoPull?.last?.kind !== kind || p.autoPull.last.text !== text), { last: { at: now(), kind, text } });
}

/** The repo root of `dir`, spelled from it (git's --show-cdup keeps a symlinked path's spelling), or why it has none. */
async function repoRoot(dir: string): Promise<{ root: string } | { reason: string }> {
  if (!fs.existsSync(dir)) return { reason: `the folder ${dir} is missing` };
  const r = await git(dir, ["rev-parse", "--show-cdup"]);
  if (r.code !== 0) return { reason: `${dir} isn't a git checkout (${firstLine(r)})` };
  return { root: path.resolve(dir, r.stdout.trim() || ".").replace(/\\/g, "/") };
}

let inFlight = false;

/**
 * One check of every enabled project's repo (every minute, after Dull's own): fetch when due, then pull, wait or hand over.
 * Never overlaps, never while the server restarts; errors are logged.
 */
export async function projectPullTick(h: ProjectPullHooks) {
  if (inFlight || restarting()) return;
  inFlight = true;
  try {
    const groups = new Map<string, PullGroup>();
    const paths = new Map<Project, string>();
    for (const p of enabled()) {
      paths.set(p, p.path);
      const r = await repoRoot(p.path);
      if ("reason" in r) setStatus([p], "failed", `Can't pull: ${r.reason}`);
      else if (norm(r.root) === norm(REPO_ROOT)) setStatus([p], "failed", "Not pulling: this is Dull's own repo (Settings › About › Pull updates)");
      else {
        const g = groups.get(norm(r.root)) ?? { root: r.root, projects: [] };
        g.projects.push(p);
        groups.set(norm(r.root), g);
      }
    }
    for (const g of groups.values()) {
      try {
        await withPullLock(async () => { if (!restarting()) await check(h, g, paths); });
      } catch (e: any) {
        console.error(`Auto-pull of ${g.root} failed: ${e?.message ?? e}`);
      }
    }
  } catch (e: any) {
    console.error(`Auto-pull of projects failed: ${e?.message ?? e}`);
  } finally {
    inFlight = false;
  }
}

async function check(h: ProjectPullHooks, built: PullGroup, paths: Map<Project, string>) {
  const key = norm(built.root);
  const fetched = groupDue(pullsOf(built.projects), Date.now()) && Date.now() >= (fetchRetryAt.get(key) ?? 0);
  const failed = fetched ? await fetchUpstream(built.root, FETCH_TIMEOUT_MS) : null;
  if (failed) fetchRetryAt.set(key, Date.now() + FETCH_RETRY_MS);
  else if (fetched) fetchRetryAt.delete(key);
  const g = still(built, paths);
  if (!g.projects.length) return;
  if (failed) return setStatus(g.projects, "failed", `${FETCH_FAILED} ${failed}`);
  if (fetched) save(g.projects, { lastCheckAt: now() });
  if ((await git(g.root, ["rev-parse", "-q", "--verify", "MERGE_HEAD"])).code === 0)
    return setStatus(g.projects, "failed", "Not pulling: a merge is in progress in this checkout");
  const st = await branchState(g.root);
  if (!st.ok) return setStatus(g.projects, "failed", `Can't pull: ${st.reason}`);
  const remote = (await git(g.root, ["config", "--get", `branch.${st.branch}.remote`])).stdout.trim();
  const head = remote ? await git(g.root, ["symbolic-ref", "-q", "--short", `refs/remotes/${remote}/HEAD`]) : null;
  const off = notDefaultBranch(st.branch, st.upstream, remote, (head?.code === 0 && head.stdout.trim()) || null);
  if (off) return setStatus(g.projects, "failed", off);
  const pulls = pullsOf(g.projects);
  if (st.behind > 0 && st.ahead > 0 && pulls.some((s) => s.handedOver === st.upstreamSha)) return; // the Dull agent has this one
  const action = pullAction({ ...st, idle: !restarting() && !repoBusy(g.root, db.tasks, db.projects, db.agents) });
  if (action === "pull") return pull(h, g, st);
  if (action === "handover")
    return handOver(h, g, st, `${plural(st.ahead, "local commit")} not on ${remote}, ${plural(st.behind, "new commit")} on ${st.upstream}`);
  // Between fetches, "current" / "waiting" don't hide the last pull or fetch failure; a merge that caught up does.
  const last = pulls.map((s) => s.last).filter((x): x is AutoPullStatus => !!x).sort((a, b) => Date.parse(b.at) - Date.parse(a.at))[0];
  const sticky = last && (last.kind === "pulled" || (last.kind === "failed" && last.text.startsWith(FETCH_FAILED)) ||
    (last.kind === "handed-over" && action !== "current"));
  if (!fetched && sticky) return;
  if (action === "current")
    setStatus(g.projects, "current", `Up to date with ${st.upstream}${st.ahead ? ` (${plural(st.ahead, "local commit")} not on ${remote})` : ""}`);
  else setStatus(g.projects, "waiting", `${plural(st.behind, "new commit")} on ${st.upstream}` + (st.ahead
    ? ` and ${st.ahead} local; asking the Dull agent for a merge task once no task is open in this checkout`
    : "; pulling once no task is open in this checkout"));
}

/** Fast-forward with no agent: a system row in the Dull agent's thread, no wake. */
async function pull(h: ProjectPullHooks, g: PullGroup, st: Branch) {
  const ff = await fastForward(g.root, MERGE_TIMEOUT_MS);
  if (!ff.ok) {
    if (inTheWay(ff.output)) return handOver(h, g, st, `git merge --ff-only refused:\n${tail(ff.output, 15)}`);
    return setStatus(g.projects, "failed", `Couldn't fast-forward (trying again in a minute): ${errorLine(ff.output)}`);
  }
  const pulled = `Pulled ${plural(ff.commits, "commit")} (${short(ff.from)} → ${short(ff.to)})`;
  setStatus(g.projects, "pulled", pulled);
  h.note(`Auto-pull of ${g.projects.map((p) => p.name).join(", ")}: ${pulled.toLowerCase()} from ${st.upstream}`);
}

/** Once per upstream commit: the Dull agent creates and starts a merge task on the group's lead project. */
function handOver(h: ProjectPullHooks, g: PullGroup, st: Branch, why: string) {
  if (g.projects.some((p) => p.autoPull?.handedOver === st.upstreamSha)) return;
  save(g.projects, { handedOver: st.upstreamSha });
  setStatus(g.projects, "handed-over", `${st.branch} can't fast-forward to ${st.upstream}; the Dull agent was asked for a merge task`);
  const p = leadProject(g);
  openStartPass(p.id);
  const description = `Merge ${st.upstream} into ${st.branch} in ${g.root} so both sides' intent is kept. This checkout is meant to ` +
    `follow ${st.upstream} with no local work of its own: first find out where the local commits or changes came from (git log, ` +
    "git status, the tasks that worked here) and say so. Resolve each conflict, then write up every conflict: the file, what each " +
    "side wanted, how you resolved it and why. Ask the owner to verify (AskUserQuestion, the write-up in the question) before " +
    "committing the merge. Never reset, rebase, stash, discard or push, and never commit changes you didn't make without asking " +
    "the owner. Don't install, build or restart anything. Then tell the owner that until the local commits are on " +
    `${st.upstream} (pushed by the owner's decision) or dropped, the branch stays ahead and every new upstream commit starts ` +
    "another merge task; ask what they want. Never push without their explicit go.";
  h.wake(`Auto-pull of ${p.name}: ${st.branch} can't fast-forward to ${st.upstream}`, [
    `[Dull] Auto-pull of ${p.name} (${g.root}): ${st.branch} can't fast-forward to ${st.upstream} (${short(st.upstreamSha)}).`,
    `Why: ${why}`,
    `Create AND start a task on ${p.name} to merge it: create_task { projectId: "${p.id}", title: "Merge ${st.upstream}", ` +
    `start: true, description: ${JSON.stringify(description)} }. Then tell the owner in one line.`,
  ].join("\n\n"));
}
