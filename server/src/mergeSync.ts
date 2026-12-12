// Merge sync (owner, 2026-11-26; PRODUCT §11): when a PR a task opened merges (prs.ts openedByTask: by the gh user or a
// fleet job of the task), that task's project checkout on this computer of the PR's base branch (main, master or origin's
// default) is fast-forwarded to origin, fast-forward only. Dull's own checkout still on the PR's branch, with everything on
// it merged, is switched to the base and the local branch deleted (git branch -d). One a task works in, or that is dirty,
// mid-merge, detached, diverged or on another branch, waits: one note per kind of reason in the task (none while one of the
// PR's own tasks works in it), tried again every minute, given up after 7 days. New task starts wait while a checkout
// moves. Dull's own checkout owes autoPull.ts's follow-ups, so the server restarts once no task is working when its code
// changed. Only under the supervisor, and off with DULL_AUTO_PULL=off.
import fs from "node:fs";
import path from "node:path";
import type { PullRequestInfo } from "../../shared/types.ts";
import { LOCAL_MACHINE } from "../../shared/runner.ts";
import { folderOn, taskMachine } from "../../shared/folders.ts";
import { addEvent, DATA_DIR, db } from "./store.ts";
import { restarting, setCheckoutMoving, supervised } from "./restart.ts";
import { envVar } from "./legacy.ts";
import { firstLine, git, oweFollowUps, plural, REPO_ROOT, short, underWay, withPullLock, type RunResult } from "./autoPull.ts";
import { FETCH_TIMEOUT_MS, MERGE_TIMEOUT_MS, repoWorker, workerLabel } from "./projectPull.ts";
import {
  githubRepo, onPrsRefreshed, prKey, prsAge, prStates, pullRequests, type MergedPr, type PrState, type PrsRefreshed,
} from "./prs.ts";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** A merged PR in the refresh becomes a job when it merged this recently. */
export const MERGED_WITHIN_MS = DAY;
/** A PR that left the open list becomes a job when it merged this recently. */
export const GONE_WITHIN_MS = 7 * DAY;
export const GIVE_UP_MS = 7 * DAY;
export const FETCH_EVERY_MS = 5 * MINUTE;
const STALE_MS = 2 * MINUTE;
const HANDLED_KEEP_MS = 14 * DAY;
const FILE = path.join(DATA_DIR, "merge-sync.json");

export interface OpenPr { repo: string; number: number; base: string; head: string; taskIds: string[] }
/** A merged PR whose base checkout is still to sync: since = found, noted = wait notes given (noteKey), done = roots synced (norm). */
export interface Job extends OpenPr { key: string; mergedAt: string; since: string; noted: string[]; done?: string[] }

// ---------- pure ----------
const norm = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
const within = (at: string, ms: number, nowMs: number) => {
  const t = Date.parse(at);
  return Number.isFinite(t) && nowMs - t <= ms;
};

type ListedPr = Pick<PullRequestInfo, "repo" | "number" | "base" | "branch" | "taskIds">;
/** The PR list's open PRs by prKey. */
export const openOf = (open: readonly ListedPr[]): Record<string, OpenPr> =>
  Object.fromEntries(open.map((p) => [prKey(p), { repo: p.repo, number: p.number, base: p.base, head: p.branch, taskIds: [...p.taskIds] }]));

/**
 * The jobs a refresh brings: PR links' merged PRs (MERGED_WITHIN_MS), and PRs of the previous open list that left it and
 * `merged` or `gone` says merged (GONE_WITHIN_MS); none for a key in `seen` (handled or a job already). Also the next open
 * list: a left PR neither answers for stays, to be asked again.
 */
export function newJobs(
  prevOpen: Readonly<Record<string, OpenPr>>,
  open: readonly ListedPr[],
  merged: readonly MergedPr[],
  gone: ReadonlyMap<string, PrState | null>,
  seen: ReadonlySet<string>,
  nowMs: number,
): { jobs: Job[]; open: Record<string, OpenPr> } {
  const next = openOf(open);
  const jobs = new Map<string, Job>();
  const add = (key: string, pr: OpenPr, mergedAt: string) => {
    if (seen.has(key) || jobs.has(key)) return;
    const taskIds = [...new Set([...pr.taskIds, ...(prevOpen[key]?.taskIds ?? [])])];
    jobs.set(key, { key, repo: pr.repo, number: pr.number, base: pr.base, head: pr.head, taskIds, mergedAt, since: new Date(nowMs).toISOString(), noted: [] });
  };
  const mergedBy = new Map(merged.map((m) => [prKey(m), m]));
  for (const m of merged) if (within(m.mergedAt, MERGED_WITHIN_MS, nowMs)) add(prKey(m), m, m.mergedAt);
  for (const [key, prev] of Object.entries(prevOpen)) {
    if (next[key] || seen.has(key)) continue;
    const m = mergedBy.get(key);
    const s = m ? { state: "MERGED", mergedAt: m.mergedAt, base: m.base, head: m.head } : gone.get(key);
    if (s === undefined) { next[key] = prev; continue; }
    if (s?.state === "MERGED" && s.mergedAt && within(s.mergedAt, GONE_WITHIN_MS, nowMs))
      add(key, { ...prev, base: s.base || prev.base, head: s.head || prev.head }, s.mergedAt);
  }
  return { jobs: [...jobs.values()], open: next };
}

/** headMerged = HEAD is the PR's branch, all of it on origin/<base>, in Dull's own checkout (the only one switched). */
export interface SyncState {
  busy: string | null; inProgress: boolean; branch: string | null; dirty: string[]; base: string; head: string;
  headMerged: boolean; ahead: number; behind: number;
}
/** Why a checkout waits; a job notes each kind once. */
export type WaitKind = "busy" | "in progress" | "detached" | "dirty" | "diverged" | "other branch" | "fetch failed" | "git refused";
export type Wait = { act: "wait"; kind: WaitKind; reason: string };
export type Verdict = { act: "ff" | "switch" | "current" } | Wait;
const wait = (kind: WaitKind, reason: string): Wait => ({ act: "wait", kind, reason });
const busyWait = (label: string) => wait("busy", `${label} is working in it`);

/** What to do with the checkout: fast-forward the base, switch from the merged PR's branch to it, nothing, or wait (why). */
export function syncVerdict(s: SyncState): Verdict {
  if (s.busy) return busyWait(s.busy);
  if (s.inProgress) return wait("in progress", "a merge or rebase is in progress");
  if (!s.branch) return wait("detached", "HEAD is detached");
  if (s.dirty.length)
    return wait("dirty", `uncommitted changes (${s.dirty.slice(0, 3).join(", ")}${s.dirty.length > 3 ? `, +${s.dirty.length - 3} more` : ""})`);
  if (s.ahead > 0 && s.behind > 0) return wait("diverged", `${s.base} has diverged from origin/${s.base}: ${s.ahead} local, ${s.behind} new`);
  if (s.branch === s.base) return { act: s.behind > 0 ? "ff" : "current" };
  if (s.branch === s.head && s.headMerged) return { act: "switch" };
  return wait("other branch", `${s.branch} is checked out, not ${s.base}`);
}

/** A job's wait notes: one per root and kind of reason. */
export const noteKey = (root: string, kind: WaitKind) => `${norm(root)} ${kind}`;

/**
 * to = HEAD after; commits = how far the base moved; kept = why git branch -d kept the PR's local branch (switch);
 * warning = the error git exited with after it moved HEAD (e.g. a failing hook).
 */
export type Synced = { act: "ff" | "switch" | "current"; from: string; to: string; commits: number; kept?: string; warning?: string; restart: boolean };
export type Sync = Wait | Synced;
type JobRef = Pick<Job, "number" | "base" | "head">;

/** The task note after a sync; null = nothing to say (already current, no restart). */
export function syncedNote(job: JobRef, root: string, r: Synced): string | null {
  const pr = `PR #${job.number} merged`, at = short(r.to);
  const after = (r.warning ? ` Git exited with an error after moving it: ${r.warning}.` : "") +
    (r.restart ? " The server restarts with it once no task is working." : "");
  const ff = r.commits > 0 ? `fast-forwarded ${job.base} in ${root} to ${at} (${plural(r.commits, "commit")})` : null;
  if (r.act === "switch") {
    const from = r.kept ? `${job.head} (its local branch stays: ${r.kept})` : `${job.head} and deleted that local branch`;
    return ff ? `${pr}: ${ff}, switched from ${from}.${after}` : `${pr}: switched ${root} to ${job.base} (${at}) from ${from}.${after}`;
  }
  if (ff) return `${pr}: ${ff}.${after}`;
  return r.restart ? `${pr}: ${job.base} in ${root} is at ${at}.${after}` : null;
}
export const waitNote = (job: JobRef, root: string, reason: string) =>
  `PR #${job.number} merged: ${job.base} in ${root} isn't fast-forwarded yet: ${reason}. Dull tries again when it's free.`;
export const giveUpNote = (job: JobRef, reason: string) => `Gave up fast-forwarding ${job.base} for PR #${job.number}: ${reason}.`;

// ---------- git ----------
const why = (r: RunResult) => firstLine(r).replace(/[.:\s]+$/, "");
const headOf = async (root: string) => (await git(root, ["rev-parse", "HEAD"])).stdout.trim();
const branchOf = async (root: string) => (await git(root, ["symbolic-ref", "--short", "-q", "HEAD"])).stdout.trim() || null;
const real = (p: string) => {
  try { return fs.realpathSync(p); } catch { return p; }
};
/** `root` is Dull's own checkout (REPO_ROOT), compared by real path. */
const isDullRoot = (root: string) => norm(real(root)) === norm(real(REPO_ROOT));

/** The repo root of `folder` when it is a checkout of job.repo whose main, master or origin's default branch is job.base. */
export async function checkoutOf(folder: string, job: Pick<Job, "repo" | "base">): Promise<string | null> {
  if (!fs.existsSync(folder)) return null;
  const cdup = await git(folder, ["rev-parse", "--show-cdup"]);
  if (cdup.code !== 0) return null;
  const root = path.resolve(folder, cdup.stdout.trim() || ".").replace(/\\/g, "/");
  const url = await git(root, ["remote", "get-url", "origin"]);
  if (url.code !== 0 || githubRepo(url.stdout)?.toLowerCase() !== job.repo.toLowerCase()) return null;
  if (["main", "master"].includes(job.base)) return root;
  const d = await git(root, ["symbolic-ref", "-q", "--short", "refs/remotes/origin/HEAD"]);
  return d.code === 0 && d.stdout.trim() === `origin/${job.base}` ? root : null;
}

/** Repo root (norm) and base -> the last fetch of that base: when it started and what went wrong. */
const fetches = new Map<string, { at: number; error: string | null }>();

export interface SyncDeps {
  /** The task working in that checkout, as a label (`d-0074 "title"`), else null. */
  busy: (root: string) => string | null;
  /** Dull's own checkout: the only one switched from the merged PR's branch to the base. */
  dull?: boolean;
  /** Dull's own checkout under the supervisor: autoPull.ts oweFollowUps (restart = the server will restart). */
  owe?: (from: string) => Promise<{ restart: boolean }>;
  /** agent.ts pumpQueue: the starts held while the checkout moved go ahead. */
  pumpQueue?: () => void;
}

/**
 * Syncs job.base in the checkout at `root`: origin/<base> fetched when not since the job was found, else at most every
 * 5 minutes; then syncVerdict decides. A busy checkout waits without fetching. While git moves the checkout, new task starts
 * and restarts wait (checkoutMoving). After a git error it reports where HEAD really is.
 */
export async function syncRoot(root: string, job: Pick<Job, "base" | "head" | "since">, deps: SyncDeps): Promise<Sync> {
  const { base, head } = job;
  const busy = deps.busy(root);
  if (busy) return busyWait(busy);
  const tracking = `refs/remotes/origin/${base}`, fetchKey = `${norm(root)} ${base}`;
  let f = fetches.get(fetchKey);
  if (!f || f.at < Date.parse(job.since) || Date.now() - f.at >= FETCH_EVERY_MS) {
    const at = Date.now();
    const r = await git(root, ["fetch", "--quiet", "--no-tags", "origin", `+refs/heads/${base}:${tracking}`], FETCH_TIMEOUT_MS);
    fetches.set(fetchKey, (f = { at, error: r.code === 0 ? null : why(r) }));
  }
  if (f.error) return wait("fetch failed", `couldn't fetch origin/${base}: ${f.error}`);
  const doing = !!(await underWay(root));
  const branch = await branchOf(root);
  const st = await git(root, ["--no-optional-locks", "status", "--porcelain", "--untracked-files=no"]);
  if (st.code !== 0) return wait("git refused", `couldn't read the checkout's status: ${why(st)}`);
  const dirty = st.stdout.split(/\r?\n/).filter(Boolean).map((l) => l.slice(3));
  const local = (await git(root, ["rev-parse", "-q", "--verify", `refs/heads/${base}`])).code === 0;
  let ahead = 0, behind = 0;
  if (local) {
    const c = await git(root, ["rev-list", "--left-right", "--count", `refs/heads/${base}...${tracking}`]);
    [ahead, behind] = c.stdout.trim().split(/\s+/).map(Number);
    if (c.code !== 0 || !Number.isInteger(ahead) || !Number.isInteger(behind))
      return wait("git refused", `couldn't compare ${base} with origin/${base}: ${why(c)}`);
  }
  const headMerged = !!deps.dull && !!branch && branch === head && branch !== base &&
    (await git(root, ["merge-base", "--is-ancestor", "HEAD", tracking])).code === 0;
  const v = syncVerdict({ busy: deps.busy(root), inProgress: doing, branch, dirty, base, head, headMerged, ahead, behind });
  if (v.act === "wait") return v;
  const from = await headOf(root);
  let kept: string | undefined, warning: string | undefined;
  if (v.act !== "current") {
    setCheckoutMoving(root);
    try {
      const started = deps.busy(root);
      if (started) return busyWait(started);
      if (v.act === "ff") {
        const ff = await git(root, ["merge", "--ff-only", "--quiet", tracking], MERGE_TIMEOUT_MS);
        if (ff.code !== 0) {
          if ((await headOf(root)) === from) return wait("git refused", `git merge --ff-only failed: ${why(ff)}`);
          warning = why(ff);
        }
      } else {
        // the base moves first (git refuses a non-fast-forward), so a switch git refuses leaves HEAD where it was
        if (local && behind > 0) {
          const up = await git(root, ["fetch", "--no-tags", ".", `${tracking}:refs/heads/${base}`], MERGE_TIMEOUT_MS);
          if (up.code !== 0) return wait("git refused", `couldn't fast-forward the local ${base}: ${why(up)}`);
        }
        const sw = await git(root, local ? ["switch", "--quiet", base] : ["switch", "--quiet", "--track", "-c", base, tracking], MERGE_TIMEOUT_MS);
        if (sw.code !== 0) {
          if ((await branchOf(root)) !== base) return wait("git refused", `couldn't switch to ${base}: ${why(sw)}`);
          warning = why(sw);
        }
        const d = await git(root, ["branch", "-d", head]);
        if (d.code !== 0) kept = why(d);
      }
    } finally {
      setCheckoutMoving(null);
      deps.pumpQueue?.();
    }
  }
  const to = await headOf(root);
  const restart = deps.owe ? (await deps.owe(from)).restart : false;
  return { act: v.act, from, to, commits: behind, ...(kept ? { kept } : {}), ...(warning ? { warning } : {}), restart };
}

export interface JobDeps extends Pick<SyncDeps, "busy" | "pumpQueue"> {
  /** The id of the task `busy` names: no wait note while it is one of the job's own tasks (e.g. the one that merged it). */
  busyTask?: (root: string) => string | null;
  /** Dull's own checkout (the only one switched from a merged PR's branch); by default the same folder as REPO_ROOT. */
  dull?: (root: string) => boolean;
  /** The task's project folder on this computer; null = none here (another computer, no project, deleted). */
  folderOf: (taskId: string) => string | null;
  note: (taskId: string, text: string) => void;
  /** autoPull.ts oweFollowUps for Dull's own checkout under the supervisor; null (or absent) for any other root. */
  oweFor?: (root: string) => SyncDeps["owe"] | null;
  nowMs?: number;
  /** checkoutOf by default (tests: a temp repo whose origin isn't on GitHub). */
  rootOf?: (folder: string, job: Job) => Promise<string | null>;
}

/**
 * One pass over a job: each checkout of its tasks here synced once (notes on the tasks in it); one still waiting after
 * GIVE_UP_MS is dropped with a note. true = finished (synced, given up, or no checkout here applies). Mutates job.noted
 * and job.done.
 */
export async function workJob(job: Job, d: JobDeps): Promise<boolean> {
  const roots = new Map<string, { root: string; taskIds: string[] }>();
  const of = new Map<string, Promise<string | null>>();
  for (const id of job.taskIds) {
    const folder = d.folderOf(id);
    if (!folder) continue;
    if (!of.has(folder)) of.set(folder, (d.rootOf ?? checkoutOf)(folder, job));
    const root = await of.get(folder)!;
    if (!root || job.done?.includes(norm(root))) continue;
    const r = roots.get(norm(root)) ?? { root, taskIds: [] };
    r.taskIds.push(id);
    roots.set(norm(root), r);
  }
  let finished = true;
  for (const [key, { root, taskIds }] of roots) {
    const owe = d.oweFor?.(root);
    const r = await syncRoot(root, job, {
      busy: d.busy, dull: (d.dull ?? isDullRoot)(root), ...(owe ? { owe } : {}), ...(d.pumpQueue ? { pumpQueue: d.pumpQueue } : {}),
    });
    const tell = (text: string | null) => { if (text) for (const id of taskIds) d.note(id, text); };
    if (r.act !== "wait") tell(syncedNote(job, root, r));
    else if ((d.nowMs ?? Date.now()) - Date.parse(job.since) >= GIVE_UP_MS) tell(giveUpNote(job, r.reason));
    else {
      finished = false;
      const k = noteKey(root, r.kind);
      const own = r.kind === "busy" && job.taskIds.includes(d.busyTask?.(root) ?? "");
      if (!own && !job.noted.includes(k)) {
        job.noted.push(k);
        tell(waitNote(job, root, r.reason));
      }
      continue;
    }
    job.done = [...(job.done ?? []), key];
  }
  return finished;
}

// ---------- state (data/merge-sync.json) ----------
interface State { open: Record<string, OpenPr>; handled: Record<string, string>; jobs: Job[] }
let state: State | null = null;
/** No state file yet: the first refresh marks the merges from before the watcher started handled (no jobs for them). */
let seeding = false;
let startedAt = Date.now();

function load(): State {
  if (state) return state;
  try {
    const s = JSON.parse(fs.readFileSync(FILE, "utf8"));
    state = { open: s.open ?? {}, handled: s.handled ?? {}, jobs: Array.isArray(s.jobs) ? s.jobs : [] };
  } catch {
    state = { open: {}, handled: {}, jobs: [] };
    seeding = !fs.existsSync(FILE);
  }
  return state;
}

function save() {
  const s = load();
  for (const [k, at] of Object.entries(s.handled)) if (!within(at, HANDLED_KEEP_MS, Date.now())) delete s.handled[k];
  fs.writeFileSync(FILE + ".tmp", JSON.stringify(s, null, 2));
  fs.renameSync(FILE + ".tmp", FILE);
}

const seenKeys = (s: State) => new Set([...Object.keys(s.handled), ...s.jobs.map((j) => j.key)]);

/**
 * One ok refresh of the PR list: new jobs, and the open list to compare the next one with. Only PRs a task opened count; a
 * merged one it merely names is marked handled, with no note.
 */
async function observe(r: PrsRefreshed) {
  if (!r.ok) return;
  const s = load(), nowMs = Date.now();
  if (seeding) {
    seeding = false;
    for (const m of r.merged) if (Date.parse(m.mergedAt) < startedAt) s.handled[prKey(m)] = m.mergedAt;
  }
  const opened = new Set(r.opened);
  const open = r.open.filter((p) => opened.has(prKey(p)));
  const merged = r.merged.filter((m) => opened.has(prKey(m)));
  const seen = seenKeys(s);
  for (const m of r.merged)
    if (!opened.has(prKey(m)) && !seen.has(prKey(m)) && within(m.mergedAt, MERGED_WITHIN_MS, nowMs)) s.handled[prKey(m)] = m.mergedAt;
  const known = new Set([...open.map(prKey), ...merged.map(prKey), ...seenKeys(s)]);
  const ask = Object.entries(s.open).filter(([k]) => !known.has(k)).map(([, p]) => ({ repo: p.repo, number: p.number }));
  const gone = ask.length ? await prStates(ask) : new Map<string, PrState | null>();
  const found = newJobs(s.open, open, merged, gone, seenKeys(s), nowMs);
  s.open = found.open;
  s.jobs.push(...found.jobs);
  save();
}

// ---------- the watcher ----------
let hooks: { pumpQueue: () => void } = { pumpQueue: () => {} };
const worker = (root: string) => repoWorker(root, db.tasks, db.projects, db.agents);

const jobDeps = (): JobDeps => ({
  busy: (root) => {
    const t = worker(root);
    return t ? workerLabel(t) : null;
  },
  busyTask: (root) => worker(root)?.id ?? null,
  dull: isDullRoot,
  folderOf: (id) => {
    const t = db.tasks.find((x) => x.id === id);
    const p = t?.projectId ? db.projects.find((x) => x.id === t.projectId) : undefined;
    return t && p && taskMachine(t) === LOCAL_MACHINE ? folderOn(p, LOCAL_MACHINE) : null;
  },
  note: (taskId, text) => { if (db.tasks.some((t) => t.id === taskId)) addEvent(taskId, { kind: "system", text }); },
  oweFor: (root) => (supervised && isDullRoot(root) ? (from) => oweFollowUps(from) : null),
  pumpQueue: hooks.pumpQueue,
  nowMs: Date.now(),
});

let observing: Promise<void> = Promise.resolve();
let ticking = false;

/**
 * Every minute, and 5 s after boot (related tasks, decisions.ts, need the PR list): refresh the PR list when it is 2 minutes old
 * (its hook finds new jobs), then work each job in the pull lock.
 */
async function tick() {
  if (ticking || restarting()) return;
  ticking = true;
  try {
    if (prsAge() >= STALE_MS) await pullRequests();
    await observing;
    for (const job of [...load().jobs]) {
      if (restarting()) break;
      const before = JSON.stringify(job);
      const finished = await withPullLock(async () => !restarting() && workJob(job, jobDeps()));
      const s = load();
      if (finished) {
        s.jobs = s.jobs.filter((j) => j.key !== job.key);
        s.handled[job.key] = job.mergedAt;
      }
      if (finished || JSON.stringify(job) !== before) save();
    }
  } catch (e: any) {
    console.error(`Merge sync failed: ${e?.message ?? e}`);
  } finally {
    ticking = false;
  }
}

/**
 * On boot (index.ts, after the auto-pull start; h.pumpQueue = agent.ts pumpQueue). Only under the supervisor and unless
 * DULL_AUTO_PULL=off: a throwaway server (e2e, a manual one) sits on real checkouts.
 */
export function startMergeSync(h: { pumpQueue: () => void }) {
  if (!supervised || envVar("AUTO_PULL") === "off") {
    console.log(`Merge sync is off (${!supervised ? "not started with bun start" : "DULL_AUTO_PULL=off"}).`);
    return;
  }
  hooks = h;
  startedAt = Date.now();
  onPrsRefreshed((r) => {
    observing = observing.then(() => observe(r)).catch((e) => console.error(`Merge sync: reading the PR refresh failed: ${e?.message ?? e}`));
  });
  setTimeout(() => void tick(), 5_000).unref();
  setInterval(() => void tick(), MINUTE).unref();
}
