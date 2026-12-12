// PRs section (owner, 2026-11-22; PRODUCT §21): GET /api/prs lists the open and draft PRs linked to any task. A task links
// to a branch it pushed (push output in its log), its worktree's branch or a draft-pr fleet job's branch, and to a PR whose
// link `gh pr create` printed, or that its description, the owner's messages, the coordinator's own text or its milestone
// reports name. A PR link any other tool call printed (any tool, sub-agents' too; a read of a background run's output counts
// from the run's start) links it when GitHub says the gh user created the PR during that call; one a fleet job brought back
// links when the PR was created during the job (d-0068). So a PR merely viewed or listed doesn't. Batched `gh api graphql`
// queries, at most once a minute, learn each such PR's createdAt and author once and say which PRs are open and how their
// reviews stand. Each refresh also hands its open PRs and the PR links' merged ones to mergeSync.ts (onPrsRefreshed), with
// the ones a task opened (openedByTask).
import { execFile } from "node:child_process";
import { Router } from "express";
import type { PrReview, PrReviewer, PullRequestInfo, PullRequests, Task, TaskEvent } from "../../shared/types.ts";
import { db, onEventAdded, readEvents } from "./store.ts";
import { clip, now, oneLine } from "./util.ts";

/** A job's repo as GitHub's "owner/name"; undefined for anything else (older jobs kept a bare name). */
const fullRepo = (repo: string) => (/^[\w.-]+\/[\w.-]+$/.test(repo) ? repo : undefined);

export type PrLink = { repo: string; number: number } | { repo: string | null; branch: string };
export type PrNumberLink = Extract<PrLink, { number: number }>;
type BranchLink = Extract<PrLink, { branch: string }>;

const isNumber = (l: PrLink): l is PrNumberLink => "number" in l;
export const prKey = (l: { repo: string; number: number }) => `${l.repo.toLowerCase()}#${l.number}`;
export const linkKey = (l: PrLink) => (isNumber(l) ? `pr ${prKey(l)}` : `branch ${l.repo?.toLowerCase() ?? ""}:${l.branch}`);

// ---------- parsing (pure) ----------
const PR_URL = /https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/pull\/(\d{1,9})(?!\d)/g;

/**
 * Every GitHub PR link in the text ("owner/name" + number); /pull/new/<branch> is not one, nor a number too big for
 * GraphQL's Int (it would fail the whole batched query).
 */
export function prUrls(text: string): PrNumberLink[] {
  return [...String(text ?? "").matchAll(PR_URL)].map((m) => ({ repo: `${m[1]}/${m[2]}`, number: Number(m[3]) }));
}

const MAX_LOST = 20;

/** The PR links in a tool result's full text that its clipped preview lost: unique, in order, at most 20. */
export function lostPrLinks(full: string, preview: string): string[] {
  if (full === preview) return [];
  const seen = new Set(prUrls(preview).map(prKey));
  const out: string[] = [];
  for (const l of prUrls(full)) {
    if (out.length === MAX_LOST) break;
    if (seen.has(prKey(l))) continue;
    seen.add(prKey(l));
    out.push(`https://github.com/${l.repo}/pull/${l.number}`);
  }
  return out;
}

export const CREATED_SLACK_MS = 10_000;
/** A tool call's or a fleet job's time span (ISO times). */
export type Window = [from: string, to: string];

/** createdAt lies in one of the windows, each widened by CREATED_SLACK_MS on both sides. Pure. */
export function createdWhile(createdAt: string, windows: readonly Window[]): boolean {
  const t = Date.parse(createdAt);
  return windows.some(([from, to]) => t >= Date.parse(from) - CREATED_SLACK_MS && t <= Date.parse(to) + CREATED_SLACK_MS);
}

/** A git remote URL → "owner/name" when it is on GitHub (scp-like, https, ssh or git URLs), else null. */
export function githubRepo(url: string): string | null {
  const u = String(url ?? "").trim();
  const m = /^(?:[\w.-]+@)?github\.com:([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/i.exec(u)
    ?? /^(?:https?|ssh|git):\/\/(?:[^@/\s]+@)?github\.com(?::\d+)?\/([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/i.exec(u);
  return m ? `${m[1]}/${m[2]}` : null;
}

const REF_LINE = /^\s*[+*]?\s*(?:\[new branch\]|[0-9a-f]{4,}\.\.\.?[0-9a-f]{4,})\s+\S+\s+->\s+(\S+)/;

/**
 * The branches a `git push` output updated: `[new branch]`, fast-forward (a..b) and forced (a...b) ref lines, the branch
 * being the right side of `->`. A `To <url>` line names the repo (null before any); after a non-GitHub `To` or a fetch's
 * `From` line, ref lines are skipped until the next `To`. main / master, FETCH_HEAD and non-branch refs are left out.
 */
export function parsePush(output: string): BranchLink[] {
  const text = String(output ?? "");
  const lines = text.split("\n");
  if (text.endsWith("…")) lines.pop(); // a clipped preview: its last line may be cut mid-name
  const out: BranchLink[] = [];
  let repo: string | null = null;
  let skip = false;
  for (const line of lines) {
    const to = /^To\s+(\S+)/.exec(line);
    if (to) { repo = githubRepo(to[1]); skip = !repo; continue; }
    if (/^From\s+\S/.test(line)) { skip = true; continue; }
    const m = skip ? null : REF_LINE.exec(line);
    if (!m) continue;
    const branch = m[1].replace(/^refs\/heads\//, "");
    if (["main", "master", "FETCH_HEAD", "HEAD"].includes(branch) || branch.startsWith("refs/")) continue;
    out.push({ repo, branch });
  }
  return out;
}

// ---------- the link index: each task's event log folded ----------
export interface TaskFold {
  links: Map<string, PrLink>;
  /** Bash calls waiting for their result: a git push, a gh pr create. */
  pushes: Set<string>;
  creates: Set<string>;
  /** Every tool call waiting for its result → when it started. */
  started: Map<string, string>;
  /** PR links other tool results printed (by linkKey) with the calls' windows (≤ 5): they link once GitHub's createdAt fits. */
  printed: Map<string, { link: PrNumberLink; windows: Window[] }>;
  /** Background Bash runs' output files → when the run started (the newest 50). */
  background: Map<string, string>;
}
export const newFold = (): TaskFold => ({
  links: new Map(), pushes: new Set(), creates: new Set(), started: new Map(), printed: new Map(), background: new Map(),
});

const MAX_WINDOWS = 5;
const MAX_BACKGROUND = 50;

const PUSH = /\bgit\b[^\n;&|]*\bpush\b/;
const PR_CREATE = /\bgh\s+pr\s+create\b/;
const BACKGROUND = /Command running in background with ID: \w+\. Output is being written to: (\S+\.output)/;

/** One event, logged at `at`, into the task's fold. Sub-agents' pushes and tool results count, their text doesn't. */
export function foldEvent(f: TaskFold, taskId: string, e: TaskEvent, at: string): void {
  const add = (links: PrLink[]) => { for (const l of links) if (!f.links.has(linkKey(l))) f.links.set(linkKey(l), l); };
  switch (e.kind) {
    case "tool": {
      let from = at;
      if (f.background.size) {
        const input = JSON.stringify(e.input ?? null);
        // the path as the input's JSON spells it (Windows backslashes doubled)
        for (const [path, start] of f.background) if (start < from && input.includes(JSON.stringify(path).slice(1, -1))) from = start;
      }
      f.started.set(e.toolUseId, from);
      if (e.name !== "Bash" && e.name !== "PowerShell") break;
      const cmd = String((e.input as { command?: unknown } | null)?.command ?? "");
      if (PUSH.test(cmd)) f.pushes.add(e.toolUseId);
      if (PR_CREATE.test(cmd)) f.creates.add(e.toolUseId);
      break;
    }
    case "tool_result": {
      const shown = prUrls(e.preview);
      const lost = prUrls((e.prs ?? []).join("\n"));
      const from = f.started.get(e.toolUseId);
      f.started.delete(e.toolUseId);
      if (f.pushes.delete(e.toolUseId)) add(parsePush(e.preview));
      const bg = BACKGROUND.exec(e.preview);
      if (bg && from) {
        f.background.delete(bg[1]);
        f.background.set(bg[1], from);
        if (f.background.size > MAX_BACKGROUND) f.background.delete(f.background.keys().next().value!);
      }
      const create = f.creates.delete(e.toolUseId);
      if (create) add(shown);
      if (from)
        for (const link of new Map((create ? lost : [...shown, ...lost]).map((l) => [linkKey(l), l])).values()) {
          const k = linkKey(link);
          if (f.links.has(k)) continue;
          const p = f.printed.get(k) ?? { link, windows: [] };
          if (p.windows.length < MAX_WINDOWS) p.windows.push([from, at]);
          f.printed.set(k, p);
        }
      break;
    }
    case "user":
      add(prUrls(e.text));
      break;
    case "text":
      if (e.parentToolUseId === null && (!e.agentId || e.agentId === `task:${taskId}`)) add(prUrls(e.text));
      break;
    case "report":
      add(prUrls([...(e.report.bullets ?? []), ...(e.report.risks ?? [])].join("\n")));
      break;
    case "system":
      if (e.pushed) add(e.pushed.filter((p) => !["main", "master"].includes(p.branch)));
      break;
  }
}

/**
 * A task's links that need no createdAt: its log's, the PR links in its description, its worktree branches and its draft-pr
 * fleet jobs' branches (a branch's repo resolved later when null).
 */
function ownLinks(t: Task, f: TaskFold | undefined): Map<string, PrLink> {
  const links = new Map(f?.links);
  const extra: PrLink[] = [...prUrls(t.description)];
  for (const branch of [t.worktreeAt?.branch, t.worktreeRemoved?.branch]) if (branch) extra.push({ repo: null, branch });
  for (const j of t.fleet ?? [])
    if (j.returns === "draft-pr" && j.branch && !["main", "master", j.base].includes(j.branch))
      extra.push({ repo: (j.repo && fullRepo(j.repo)) || null, branch: j.branch });
  for (const l of extra) if (!links.has(linkKey(l))) links.set(linkKey(l), l);
  return links;
}

/** The PRs a task's tool calls printed and its fleet jobs brought back, each with the windows it must have been created in. */
function candidates(t: Task, f: TaskFold | undefined): { link: PrNumberLink; windows: Window[]; fleet: boolean }[] {
  return [
    ...[...(f?.printed.values() ?? [])].map((c) => ({ ...c, fleet: false })),
    ...(t.fleet ?? []).flatMap((j) =>
      prUrls((j.links ?? []).join("\n")).map((link) => ({ link, windows: [[j.sentAt, j.seenAt] as Window], fleet: true }))),
  ];
}

export type Created = { at: string; author: string | null };

/**
 * Each task's links: its own, then the candidates whose createdAt (`created`, by prKey) lies in one of their windows. One a
 * tool call printed must also be by the gh user (`viewer`; null = none links); a fleet job's is by the fleet's account.
 */
export function taskLinks(
  tasks: readonly Task[], folds: ReadonlyMap<string, TaskFold>, created: ReadonlyMap<string, Created | null> = new Map(),
  viewer: string | null = null,
): Map<string, PrLink[]> {
  const mine = (author: string | null) => !!viewer && !!author && author.toLowerCase() === viewer.toLowerCase();
  const out = new Map<string, PrLink[]>();
  for (const t of tasks) {
    const f = folds.get(t.id);
    const links = ownLinks(t, f);
    for (const { link, windows, fleet } of candidates(t, f)) {
      const c = created.get(prKey(link));
      if (c && createdWhile(c.at, windows) && (fleet || mine(c.author)) && !links.has(linkKey(link))) links.set(linkKey(link), link);
    }
    if (links.size) out.set(t.id, [...links.values()]);
  }
  return out;
}

/**
 * A task opened the PR, so mergeSync.ts syncs its base checkout: the gh user (`viewer`) authored it, or one of `tasks`' fleet
 * jobs made it (a link the job brought back, created while it ran, or the PR on its draft-pr branch). Pure.
 */
export function openedByTask(
  pr: { repo: string; number: number; head: string; author: string | null; createdAt: string | null },
  tasks: readonly Pick<Task, "fleet">[], viewer: string | null,
): boolean {
  if (viewer && pr.author?.toLowerCase() === viewer.toLowerCase()) return true;
  const key = prKey(pr);
  return tasks.some((t) => (t.fleet ?? []).some((j) => {
    if (pr.createdAt && createdWhile(pr.createdAt, [[j.sentAt, j.seenAt]]) && prUrls((j.links ?? []).join("\n")).some((l) => prKey(l) === key))
      return true;
    const repo = j.repo ? fullRepo(j.repo) : undefined;
    return j.returns === "draft-pr" && j.branch === pr.head && !["main", "master", j.base].includes(j.branch) &&
      (!repo || repo.toLowerCase() === pr.repo.toLowerCase());
  }));
}

/** The branches a task's fleet jobs worked on, any `returns` (main, master and the job's base left out). Pure. */
export function workedLinks(t: Pick<Task, "fleet">): PrLink[] {
  return (t.fleet ?? []).flatMap((j): PrLink[] =>
    j.branch && !["main", "master", j.base].includes(j.branch) ? [{ repo: (j.repo && fullRepo(j.repo)) || null, branch: j.branch }] : []);
}

/** A PR GitHub last answered about (open: head = its branch; or merged) with the tasks linked to it. */
export type KnownPr = { repo: string; number: number; head: string; taskIds: readonly string[] };

const sameRepo = (a: string | null, b: string | null) => !a || !b || a.toLowerCase() === b.toLowerCase();

/**
 * The other tasks sharing a link with `taskId` (d-0075), each with what they share (`via`: PRs first as "#123", then
 * branch names that aren't a shared PR's head; ≤ 3). `links` = each task's links (taskLinks plus workedLinks). A PR and
 * its head branch in `prs` are one key (branch repo null = any repo), and a task in a PR's `taskIds` links to it. Two
 * branches with no repo match only when `projectOf` puts both tasks in the same project. Pure.
 */
export function relatedTaskIds(
  taskId: string, links: ReadonlyMap<string, readonly PrLink[]>, prs: readonly KnownPr[],
  projectOf: (taskId: string) => string | null | undefined = () => undefined,
): { taskId: string; via: string[] }[] {
  const keysOf = (id: string) => {
    const own = links.get(id) ?? [];
    const branches = own.filter((l): l is BranchLink => !isNumber(l));
    const numbers = new Map<string, { repo: string; number: number }>();
    for (const l of own) if (isNumber(l)) numbers.set(prKey(l), l);
    for (const p of prs)
      if (p.taskIds.includes(id) || branches.some((b) => b.branch === p.head && sameRepo(b.repo, p.repo))) numbers.set(prKey(p), p);
    return { numbers, branches };
  };
  const heads = new Map(prs.map((p) => [prKey(p), p.head]));
  const mine = keysOf(taskId);
  const others = new Set([...links.keys(), ...prs.flatMap((p) => p.taskIds)]);
  others.delete(taskId);
  const out: { taskId: string; via: string[] }[] = [];
  for (const id of others) {
    const theirs = keysOf(id);
    const shared = [...mine.numbers].filter(([k]) => theirs.numbers.has(k)).map(([k, p]) => ({ ...p, head: heads.get(k) }))
      .sort((a, b) => a.number - b.number);
    const sharedHeads = new Set(shared.map((p) => p.head));
    const project = projectOf(id);
    const together = project != null && project === projectOf(taskId);
    const same = (a: BranchLink, b: BranchLink) => a.branch === b.branch && (a.repo || b.repo ? sameRepo(a.repo, b.repo) : together);
    const branches = mine.branches
      .filter((a) => !sharedHeads.has(a.branch) && theirs.branches.some((b) => same(a, b)))
      .map((b) => b.branch).sort();
    const via = [...new Set([...shared.map((p) => `#${p.number}`), ...branches])];
    if (via.length) out.push({ taskId: id, via: via.slice(0, 3) });
  }
  return out;
}

/** The candidates not already their task's link whose createdAt `created` doesn't know yet, unique. */
export function unverified(
  tasks: readonly Task[], folds: ReadonlyMap<string, TaskFold>, created: ReadonlyMap<string, Created | null>,
): PrNumberLink[] {
  const out = new Map<string, PrNumberLink>();
  for (const t of tasks) {
    const f = folds.get(t.id);
    const links = ownLinks(t, f);
    for (const { link } of candidates(t, f))
      if (!links.has(linkKey(link)) && !created.has(prKey(link))) out.set(prKey(link), link);
  }
  return [...out.values()];
}

let index: Map<string, TaskFold> | null = null;
/** Built on the first GET (every task's log), then kept current as events are logged. */
function linkIndex(): Map<string, TaskFold> {
  if (index) return index;
  index = new Map();
  for (const t of db.tasks) {
    const f = newFold();
    for (const env of readEvents(t.id)) foldEvent(f, t.id, env.event, env.at);
    index.set(t.id, f);
  }
  return index;
}
onEventAdded((env) => {
  if (!index) return;
  let f = index.get(env.taskId);
  if (!f) index.set(env.taskId, (f = newFold()));
  foldEvent(f, env.taskId, env.event, env.at);
});

// ---------- repo of a branch link without one: the task's folder's origin ----------
const folderRepos = new Map<string, Promise<string | null>>();
function folderRepo(folder: string): Promise<string | null> {
  let p = folderRepos.get(folder);
  if (!p) {
    p = new Promise((resolve) => {
      execFile("git", ["-C", folder, "remote", "get-url", "origin"], {
        timeout: 5000, windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
      }, (err, stdout) => {
        if ((err as { killed?: boolean } | null)?.killed) folderRepos.delete(folder); // timed out: ask again next time
        resolve(err ? null : githubRepo(stdout));
      });
    });
    folderRepos.set(folder, p);
  }
  return p;
}
async function taskRepo(t: Task): Promise<string | null> {
  const project = t.projectId ? db.projects.find((p) => p.id === t.projectId) : undefined;
  for (const folder of [t.worktreeAt?.path, project?.path, t.folder]) {
    const repo = folder ? await folderRepo(folder) : null;
    if (repo) return repo;
  }
  return null;
}

// ---------- GitHub ----------
interface Login { login: string }
interface GqlReview { author: Login | null; state: string }
export interface GqlPr {
  number: number;
  title: string;
  url: string;
  isDraft: boolean;
  state: string;
  headRefName: string;
  baseRefName: string;
  updatedAt: string;
  mergedAt?: string | null;
  createdAt?: string;
  author: Login | null;
  headRepositoryOwner: Login | null;
  reviewDecision: string | null;
  latestReviews: { nodes: (GqlReview | null)[] | null } | null;
  latestOpinionatedReviews: { nodes: (GqlReview | null)[] | null } | null;
  reviewRequests: { nodes: ({ requestedReviewer: { __typename: string; login?: string; slug?: string } | null } | null)[] | null } | null;
}

const RANK: Record<PrReview, number> = { changes: 0, commented: 1, pending: 2, approved: 3 };

/**
 * The PR's review state overall and per reviewer (the author left out), the most blocking first. A reviewer asked again
 * (re-requested) is pending whatever they said last, a changes request included (owner, 2026-11-25). Pure.
 */
export function reviewState(pr: GqlPr): { review: PrReview; reviewers: PrReviewer[] } {
  const author = pr.author?.login.toLowerCase();
  const people = new Map<string, PrReviewer>();
  const who = (r: GqlReview | null) => {
    const login = r?.author?.login;
    return login && login.toLowerCase() !== author ? login : null;
  };
  for (const r of pr.latestOpinionatedReviews?.nodes ?? []) {
    const login = who(r);
    const state = r?.state === "APPROVED" ? "approved" : r?.state === "CHANGES_REQUESTED" ? "changes" : null;
    if (login && state) people.set(login.toLowerCase(), { login, state });
  }
  for (const r of pr.latestReviews?.nodes ?? []) {
    const login = who(r);
    if (login && r?.state === "COMMENTED" && !people.has(login.toLowerCase())) people.set(login.toLowerCase(), { login, state: "commented" });
  }
  let rerequested = false;
  for (const n of pr.reviewRequests?.nodes ?? []) {
    const r = n?.requestedReviewer;
    if (r?.__typename === "Team" && r.slug) people.set(`team:${r.slug.toLowerCase()}`, { login: r.slug, team: true, state: "pending" });
    else if (r?.login && r.login.toLowerCase() !== author) {
      if (people.get(r.login.toLowerCase())?.state === "changes") rerequested = true;
      people.set(r.login.toLowerCase(), { login: r.login, state: "pending" });
    }
  }
  const reviewers = [...people.values()].sort((a, b) =>
    RANK[a.state] - RANK[b.state] || a.login.toLowerCase().localeCompare(b.login.toLowerCase()));
  const has = (s: PrReview) => reviewers.some((r) => r.state === s);
  const review: PrReview = has("changes") ? "changes"
    : has("commented") ? "commented"
    : pr.reviewDecision === "APPROVED" ? "approved"
    : pr.reviewDecision === "REVIEW_REQUIRED" ? "pending"
    // GitHub keeps CHANGES_REQUESTED after a re-request; it counts only when no changes request was asked again
    : pr.reviewDecision === "CHANGES_REQUESTED" ? (rerequested ? "pending" : "changes")
    : has("approved") ? "approved" : "pending";
  return { review, reviewers };
}

const FRAGMENT = `fragment F on PullRequest { number title url isDraft state headRefName baseRefName updatedAt mergedAt createdAt author { login }
  headRepositoryOwner { login } reviewDecision
  latestReviews(first: 50) { nodes { author { login } state } }
  latestOpinionatedReviews(first: 50) { nodes { author { login } state } }
  reviewRequests(first: 50) { nodes { requestedReviewer { __typename ... on User { login } ... on Team { slug } ... on Bot { login } ... on Mannequin { login } } } } }`;
const ALIASES_PER_QUERY = 80;

/**
 * Links with a repo → GraphQL queries (≤ 80 aliases each), and each alias path ("r0.p12") → its link. A PR link asks
 * for `fields` (the fragment F by default). Pure.
 */
export function prQueries(
  links: readonly (PrNumberLink | (BranchLink & { repo: string }))[], fields = "{ ...F }",
): { query: string; aliases: Map<string, PrLink> }[] {
  const out: { query: string; aliases: Map<string, PrLink> }[] = [];
  for (let i = 0; i < links.length; i += ALIASES_PER_QUERY) {
    const byRepo = new Map<string, PrLink[]>();
    for (const l of links.slice(i, i + ALIASES_PER_QUERY)) {
      const k = l.repo.toLowerCase();
      byRepo.set(k, [...(byRepo.get(k) ?? []), l]);
    }
    const aliases = new Map<string, PrLink>();
    const repos = [...byRepo.values()].map((group, ri) => {
      const [owner, name] = group[0].repo!.split("/");
      const asks = group.map((l, bi) => {
        if (isNumber(l)) {
          aliases.set(`r${ri}.p${l.number}`, l);
          return `p${l.number}: pullRequest(number: ${l.number}) ${fields}`;
        }
        aliases.set(`r${ri}.b${bi}`, l);
        return `b${bi}: pullRequests(headRefName: ${JSON.stringify(l.branch)}, states: OPEN, first: 5) { nodes { ...F } }`;
      });
      return `r${ri}: repository(owner: ${JSON.stringify(owner)}, name: ${JSON.stringify(name)}) { ${asks.join(" ")} }`;
    });
    out.push({ query: `query { ${repos.join(" ")} }${fields.includes("...F") ? `\n${FRAGMENT}` : ""}`, aliases });
  }
  return out;
}

/** The open PRs an alias found: a PR link's PR, or a branch's open PRs from the repo itself (not a fork's same-named branch). */
function found(data: any, path: string, l: PrLink): GqlPr[] {
  const [r, a] = path.split(".");
  const v = data?.[r]?.[a];
  if (isNumber(l)) return v?.state === "OPEN" ? [v] : [];
  const owner = l.repo!.split("/")[0].toLowerCase();
  return ((v?.nodes ?? []) as (GqlPr | null)[]).filter((p): p is GqlPr =>
    p?.state === "OPEN" && p.headRepositoryOwner?.login.toLowerCase() === owner);
}

/** `gh api graphql` with the query on stdin → its `data` (also when GitHub reported errors for some aliases). */
function ghGraphql(query: string): Promise<any> {
  return new Promise((resolve, reject) => {
    const child = execFile("gh", ["api", "graphql", "--input", "-"], {
      timeout: 30_000, maxBuffer: 8 * 1024 * 1024, windowsHide: true,
      env: { ...process.env, GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1" },
    }, (err, stdout, stderr) => {
      let json: any = null;
      try { json = JSON.parse(stdout); } catch { /* not JSON: the error below */ }
      if (json?.data) return resolve(json.data);
      const e = err as (NodeJS.ErrnoException & { killed?: boolean }) | null;
      const why = e?.code === "ENOENT" ? "gh not found"
        : e?.killed ? "gh timed out after 30 s"
        : json?.errors?.[0]?.message ?? (String(stderr).trim().split("\n").at(-1) || e?.message || "gh returned no data");
      reject(new Error(why));
    });
    child.stdin?.on("error", () => {}); // gh missing: the callback reports it
    child.stdin?.end(JSON.stringify({ query }));
  });
}

/** A PR link's PR that GitHub says is merged, with the tasks linked to it. */
export type MergedPr = { repo: string; number: number; url: string; base: string; head: string; mergedAt: string; taskIds: string[] };

/**
 * Ask GitHub about every link (repos resolved) → the open PRs, each with the tasks linked to it, the PR links' merged PRs,
 * and the keys of those a task opened (openedByTask with `viewer`).
 */
async function fetchPrs(byTask: Map<string, PrLink[]>, viewer: string | null): Promise<{ open: PullRequestInfo[]; merged: MergedPr[]; opened: string[] }> {
  const tasksOf = new Map<string, { link: PrLink; taskIds: Set<string> }>();
  for (const [taskId, links] of byTask)
    for (const l of links) {
      const k = linkKey(l);
      const entry = tasksOf.get(k) ?? { link: l, taskIds: new Set<string>() };
      entry.taskIds.add(taskId);
      tasksOf.set(k, entry);
    }
  if (!tasksOf.size) return { open: [], merged: [], opened: [] };
  const links = [...tasksOf.values()].map((e) => e.link) as Parameters<typeof prQueries>[0];
  const queries = prQueries(links);
  const results = await Promise.all(queries.map((q) => ghGraphql(q.query)));
  const prs = new Map<string, PullRequestInfo>();
  const merged: MergedPr[] = [];
  const opened = new Set<string>();
  const opens = (pr: GqlPr, repo: string, taskIds: Iterable<string>) => {
    const tasks = [...taskIds].flatMap((id) => db.tasks.find((t) => t.id === id) ?? []);
    const info = { repo, number: pr.number, head: pr.headRefName, author: pr.author?.login ?? null, createdAt: pr.createdAt ?? null };
    if (openedByTask(info, tasks, viewer)) opened.add(prKey(info));
  };
  queries.forEach((q, i) => {
    for (const [path, l] of q.aliases) {
      const [r, a] = path.split(".");
      const v: GqlPr | undefined = results[i]?.[r]?.[a];
      const taskIds = tasksOf.get(linkKey(l))!.taskIds;
      if (isNumber(l) && v?.state === "MERGED" && typeof v.mergedAt === "string") {
        const repo = prUrls(v.url)[0]?.repo ?? l.repo;
        merged.push({ repo, number: l.number, url: v.url, base: v.baseRefName, head: v.headRefName, mergedAt: v.mergedAt, taskIds: [...taskIds] });
        opens(v, repo, taskIds);
      }
      for (const pr of found(results[i], path, l)) {
        const repo = prUrls(pr.url)[0]?.repo ?? l.repo!;
        const key = `${repo.toLowerCase()}#${pr.number}`;
        opens(pr, repo, taskIds);
        const info = prs.get(key) ?? {
          repo, number: pr.number, title: pr.title, url: pr.url, draft: pr.isDraft, author: pr.author?.login ?? "ghost",
          branch: pr.headRefName, base: pr.baseRefName, updatedAt: pr.updatedAt, ...reviewState(pr), taskIds: [],
        };
        info.taskIds = [...new Set([...info.taskIds, ...taskIds])];
        prs.set(key, info);
      }
    }
  });
  return { open: [...prs.values()], merged, opened: [...opened] };
}

/** Each PR link's answer in the batches that came back (`results` in prQueries' order). */
function prAnswers(queries: ReturnType<typeof prQueries>, results: PromiseSettledResult<any>[]): [PrNumberLink, any][] {
  return queries.flatMap((q, i) => {
    const res = results[i];
    if (res.status === "rejected") return [];
    return [...q.aliases].flatMap(([path, l]): [PrNumberLink, any][] => {
      if (!isNumber(l)) return [];
      const [r, a] = path.split(".");
      return [[l, res.value?.[r]?.[a]]];
    });
  });
}

export type PrState = { state: string; mergedAt: string | null; base: string; head: string };

/** GitHub's state of each PR by prKey (null = no such PR or no access); a PR whose batch failed is left out. */
export async function prStates(links: readonly PrNumberLink[]): Promise<Map<string, PrState | null>> {
  const queries = prQueries(links, "{ state mergedAt baseRefName headRefName }");
  const results = await Promise.allSettled(queries.map((q) => ghGraphql(q.query)));
  return new Map(prAnswers(queries, results).map(([l, v]) => [prKey(l), typeof v?.state === "string"
    ? { state: v.state, mergedAt: typeof v.mergedAt === "string" ? v.mergedAt : null, base: String(v.baseRefName ?? ""), head: String(v.headRefName ?? "") }
    : null]));
}

/** Each candidate PR's createdAt and author by prKey, null = no such PR or no access. Facts that never change: asked once. */
const created = new Map<string, Created | null>();
let viewer: string | null = null;

/** Learns the pending candidates' createdAt and author, and the viewer when needed and unknown → the first failure, or null. */
async function learnCreated(pending: readonly PrNumberLink[], needViewer: boolean): Promise<string | null> {
  const queries = prQueries(pending, "{ createdAt author { login } }");
  const [me, ...results] = await Promise.allSettled([
    needViewer && !viewer ? ghGraphql("query { viewer { login } }") : Promise.resolve(null),
    ...queries.map((q) => ghGraphql(q.query)),
  ]);
  if (me.status === "fulfilled" && typeof me.value?.viewer?.login === "string") viewer = me.value.viewer.login;
  for (const [l, v] of prAnswers(queries, results))
    created.set(prKey(l), typeof v?.createdAt === "string" ? { at: v.createdAt, author: v.author?.login ?? null } : null);
  const failed = [me, ...results].find((s): s is PromiseRejectedResult => s.status === "rejected");
  return failed ? String(failed.reason?.message ?? failed.reason) : null;
}

// ---------- cache + route ----------
const FRESH_MS = 60_000;
const CHANGED_MS = 10_000;
const FORCED_MS = 5_000;
let cache: PullRequests = { prs: [], fetchedAt: null };
/** The last refresh's merged PRs (relatedTasks). */
let lastMerged: MergedPr[] = [];
let lastRunAt = 0;
let lastLinks = "";
let running: Promise<void> | null = null;

const signature = (byTask: Map<string, PrLink[]>, pending: readonly PrNumberLink[]) =>
  [...[...byTask].flatMap(([id, links]) => links.map((l) => `${id} ${linkKey(l)}`)), ...pending.map((l) => `pending ${prKey(l)}`)]
    .sort().join("\n");

/** opened = the keys of the open and merged PRs a task opened (openedByTask). */
export type PrsRefreshed = { open: PullRequestInfo[]; merged: MergedPr[]; opened: string[]; ok: boolean };
const refreshHooks: ((r: PrsRefreshed) => void)[] = [];
/** Run after each refresh with its open PRs and the PR links' merged ones; ok = nothing failed (the gh user known too). */
export const onPrsRefreshed = (cb: (r: PrsRefreshed) => void) => { refreshHooks.push(cb); };
/** Milliseconds since the last refresh (very large before the first). */
export const prsAge = () => Date.now() - lastRunAt;

async function refresh(pending: readonly PrNumberLink[], sig: string) {
  let merged: MergedPr[] = [], opened: string[] = [];
  try {
    const folds = linkIndex();
    const failed = await learnCreated(pending, !!sig || [...folds.values()].some((f) => f.printed.size > 0));
    const byTask = taskLinks(db.tasks, folds, created, viewer);
    // a failed lookup's candidates retry after FRESH_MS; candidates logged while learning bring the next refresh
    sig = signature(byTask, pending.filter((l) => !created.has(prKey(l))));
    const resolved = new Map<string, PrLink[]>();
    await Promise.all([...byTask].map(async ([id, links]) => {
      const t = db.tasks.find((x) => x.id === id);
      const repo = t && links.some((l) => l.repo === null) ? await taskRepo(t) : null;
      const ok = links.flatMap((l) => (l.repo !== null ? [l] : repo ? [{ ...l, repo }] : []));
      if (ok.length) resolved.set(id, ok);
    }));
    const got = await fetchPrs(resolved, viewer);
    ({ merged, opened } = got);
    lastMerged = merged;
    cache = { prs: got.open, fetchedAt: now(), ...(failed ? { error: clip(oneLine(failed), 300) } : {}) };
  } catch (e) {
    cache = { prs: cache.prs, fetchedAt: cache.fetchedAt, error: clip(oneLine(String((e as Error)?.message ?? e)), 300) };
  } finally {
    lastRunAt = Date.now();
    lastLinks = sig;
  }
  const r: PrsRefreshed = { open: cache.prs, merged, opened, ok: !cache.error && (!!viewer || (!merged.length && !cache.prs.length)) };
  for (const cb of refreshHooks) try { cb(r); } catch (e) { console.error(`PR refresh hook failed: ${(e as Error)?.message ?? e}`); }
}

/** The cached list with tasks deleted since dropped, each PR's tasks the most recently updated first, the newest PR first. */
function live(c: PullRequests): PullRequests {
  const updated = new Map(db.tasks.map((t) => [t.id, t.updatedAt]));
  const prs = c.prs
    .map((p) => ({ ...p, taskIds: p.taskIds.filter((id) => updated.has(id)).sort((a, b) => updated.get(b)!.localeCompare(updated.get(a)!)) }))
    .filter((p) => p.taskIds.length)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return { ...c, prs };
}

/**
 * GET /api/prs: GitHub is asked when the last run is a minute old, or 10 s old and the links or the candidates waiting for
 * their createdAt changed, or 5 s old when `fresh` (the refresh button); single-flight.
 */
export async function pullRequests(fresh = false): Promise<PullRequests> {
  const folds = linkIndex();
  const pending = unverified(db.tasks, folds, created);
  const sig = signature(taskLinks(db.tasks, folds, created, viewer), pending);
  const age = Date.now() - lastRunAt;
  if (!running && (age >= (fresh ? FORCED_MS : FRESH_MS) || (sig !== lastLinks && age >= CHANGED_MS)))
    running = refresh(pending, sig).finally(() => { running = null; });
  if (running) await running;
  return live(cache);
}

/**
 * relatedTaskIds over the live tasks: their links (taskLinks with what GitHub told so far, plus workedLinks), their projects
 * and the last refresh's open and merged PRs. Asks GitHub nothing (the link index is built on first use, as for GET /api/prs).
 */
export function relatedTasks(taskId: string): { taskId: string; via: string[] }[] {
  const byTask = taskLinks(db.tasks, linkIndex(), created, viewer);
  const links = new Map(db.tasks.map((t) => [t.id, [...(byTask.get(t.id) ?? []), ...workedLinks(t)]]));
  const prs: KnownPr[] = [...cache.prs.map((p) => ({ repo: p.repo, number: p.number, head: p.branch, taskIds: p.taskIds })), ...lastMerged];
  const projects = new Map(db.tasks.map((t) => [t.id, t.projectId]));
  return relatedTaskIds(taskId, links, prs, (id) => projects.get(id)).filter((r) => links.has(r.taskId));
}

export const prRoutes = Router();
prRoutes.get("/prs", async (req, res) => { res.json(await pullRequests(req.query.fresh === "1")); });
