// Merge sync (mergeSync.ts): the verdict table, which PR refreshes make a job, and workJob against real temp repos (a bare
// origin, a clone `a` that merges PRs on it, the project's checkout `b`). No network, never the real repo.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { FleetJob, PullRequestInfo } from "../../shared/types.ts";
import { openedByTask, type MergedPr, type PrState } from "../src/prs.ts";
import { type Job, type JobDeps, type OpenPr, newJobs, syncVerdict, workJob } from "../src/mergeSync.ts";
import { checkoutMoving, pullInProgress, setCheckoutMoving } from "../src/restart.ts";
import { NO_GIT_CONFIG } from "./gitEnv.ts";

const v = (over: Partial<Parameters<typeof syncVerdict>[0]>) => syncVerdict({
  busy: null, inProgress: false, branch: "main", dirty: [], base: "main", head: "feature/x", headMerged: false, ahead: 0, behind: 0, ...over,
});

describe("syncVerdict", () => {
  it("waits while a task works in it, a merge is under way, HEAD is detached, files are dirty or the base diverged", () => {
    expect(v({ busy: 'd-0042 "Fix"', inProgress: true, branch: null, behind: 1 })).toEqual({ act: "wait", kind: "busy", reason: 'd-0042 "Fix" is working in it' });
    expect(v({ inProgress: true, branch: null })).toEqual({ act: "wait", kind: "in progress", reason: "a merge or rebase is in progress" });
    expect(v({ branch: null, dirty: ["a.ts"] })).toEqual({ act: "wait", kind: "detached", reason: "HEAD is detached" });
    expect(v({ dirty: ["a.ts", "b.ts"], behind: 1 })).toEqual({ act: "wait", kind: "dirty", reason: "uncommitted changes (a.ts, b.ts)" });
    expect(v({ ahead: 2, behind: 3 })).toEqual({ act: "wait", kind: "diverged", reason: "main has diverged from origin/main: 2 local, 3 new" });
  });
  it("on the base: ff when behind, current when not", () => {
    expect(v({ behind: 2 })).toEqual({ act: "ff" });
    expect(v({})).toEqual({ act: "current" });
  });
  it("on the merged PR's head branch: switch; its head not fully merged, or another branch: wait", () => {
    expect(v({ branch: "feature/x", headMerged: true, behind: 1 })).toEqual({ act: "switch" });
    expect(v({ branch: "feature/x", headMerged: false, behind: 1 })).toEqual({ act: "wait", kind: "other branch", reason: "feature/x is checked out, not main" });
    expect(v({ branch: "other", headMerged: true, behind: 1 })).toEqual({ act: "wait", kind: "other branch", reason: "other is checked out, not main" });
  });
});

describe("newJobs", () => {
  const T = Date.parse("2026-11-26T12:00:00Z");
  const H = 3_600_000;
  const ago = (ms: number) => new Date(T - ms).toISOString();
  const merged = (number: number, mergedAt: string, taskIds = ["t1"]): MergedPr =>
    ({ repo: "O/R", number, url: `https://github.com/O/R/pull/${number}`, base: "main", head: `feature/${number}`, mergedAt, taskIds });
  const open = (number: number, taskIds = ["t2"]): Pick<PullRequestInfo, "repo" | "number" | "base" | "branch" | "taskIds"> =>
    ({ repo: "o/r", number, base: "main", branch: `feature/${number}`, taskIds });
  const was = (number: number, taskIds = ["t2"]): OpenPr => ({ repo: "o/r", number, base: "main", head: `feature/${number}`, taskIds });
  const state = (s: string, mergedAt: string | null): PrState => ({ state: s, mergedAt, base: "main", head: "feature/x" });
  const none = new Map<string, PrState | null>(), seen = new Set<string>();

  it("a PR link's PR merged within 24 hours is a job; not one already handled or merged earlier", () => {
    expect(newJobs({}, [], [merged(5, ago(23 * H))], none, seen, T).jobs).toEqual([{
      key: "o/r#5", repo: "O/R", number: 5, base: "main", head: "feature/5", taskIds: ["t1"], mergedAt: ago(23 * H),
      since: new Date(T).toISOString(), noted: [],
    }]);
    expect(newJobs({}, [], [merged(5, ago(H))], none, new Set(["o/r#5"]), T).jobs).toEqual([]);
    expect(newJobs({}, [], [merged(5, ago(25 * H))], none, seen, T).jobs).toEqual([]);
  });

  it("a PR open before and gone now is a job when GitHub says MERGED, not CLOSED; the open list is the new one", () => {
    const gone = new Map([["o/r#7", state("MERGED", ago(2 * H))], ["o/r#8", state("CLOSED", null)]]);
    const r = newJobs({ "o/r#7": was(7), "o/r#8": was(8), "o/r#9": was(9) }, [open(9, ["t3"])], [], gone, seen, T);
    expect(r.jobs).toEqual([expect.objectContaining({ key: "o/r#7", number: 7, base: "main", head: "feature/x", taskIds: ["t2"], mergedAt: ago(2 * H) })]);
    expect(r.open).toEqual({ "o/r#9": was(9, ["t3"]) });
  });

  it("doesn't duplicate jobs: one per PR in a pass, none for a job already found in the next", () => {
    const prev = { "o/r#5": was(5) };
    const gone = new Map([["o/r#5", state("MERGED", ago(H))]]);
    const first = newJobs(prev, [], [merged(5, ago(H))], gone, seen, T);
    expect(first.jobs.map((j) => [j.key, j.taskIds])).toEqual([["o/r#5", ["t1", "t2"]]]);
    expect(newJobs(prev, [], [merged(5, ago(H))], gone, new Set(first.jobs.map((j) => j.key)), T + 60_000).jobs).toEqual([]);
  });
});

describe("openedByTask (prs.ts)", () => {
  const pr = { repo: "O/R", number: 5, head: "feature/5", author: "Teammate", createdAt: "2026-11-26T10:30:00Z" };
  const fleet = (over: Partial<FleetJob>) =>
    ({ fleet: [{ id: "t-1", title: "x", state: "done", sentAt: "2026-11-26T10:00:00Z", seenAt: "2026-11-26T11:00:00Z", ...over } as FleetJob] });

  it("by the gh user (any case) or a fleet job of the task; not another author's PR a task merely names", () => {
    expect(openedByTask({ ...pr, author: "TEAMmate" }, [], "teammate")).toBe(true);
    expect(openedByTask(pr, [{}], "me")).toBe(false);
    expect(openedByTask(pr, [{}], null)).toBe(false);
    expect(openedByTask(pr, [fleet({ links: ["https://github.com/O/R/pull/5"] })], "me")).toBe(true);
    expect(openedByTask(pr, [fleet({ links: ["https://github.com/O/R/pull/5"], sentAt: "2026-11-26T10:45:00Z" })], "me")).toBe(false);
    expect(openedByTask(pr, [fleet({ returns: "draft-pr", branch: "feature/5", base: "main" })], "me")).toBe(true);
  });
});

describe("workJob (temp repos)", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dull-mergesync-"));
  // workJob's git inherits process.env: keep this computer's git config (hooks, insteadOf, signing) out of it
  const vars = { GIT_CONFIG_GLOBAL: NO_GIT_CONFIG, GIT_CONFIG_NOSYSTEM: "1" };
  const saved = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  beforeAll(() => { Object.assign(process.env, vars); });
  afterAll(() => {
    for (const [k, val] of Object.entries(saved)) if (val === undefined) delete process.env[k]; else process.env[k] = val;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const env = {
    ...process.env, ...vars, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com",
  };
  const sh = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] }).toString().trim();
  const write = (repo: string, file: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    fs.writeFileSync(path.join(repo, file), text);
  };
  const commit = (repo: string, files: Record<string, string>) => {
    for (const [f, t] of Object.entries(files)) write(repo, f, t);
    sh(repo, "add", "-A");
    sh(repo, "commit", "-q", "-m", Object.keys(files).join(" "));
    return sh(repo, "rev-parse", "HEAD");
  };
  const head = (repo: string) => sh(repo, "rev-parse", "HEAD");
  const branchOf = (repo: string) => sh(repo, "rev-parse", "--abbrev-ref", "HEAD");
  const hasBranch = (repo: string, b: string) => { try { sh(repo, "rev-parse", "-q", "--verify", `refs/heads/${b}`); return true; } catch { return false; } };

  let n = 0;
  /** A bare origin (HEAD main, one commit), `a` that merges PRs on it, `b` the project's checkout on main. */
  const repos = () => {
    const name = `r${++n}`, origin = path.join(dir, name, "origin.git"), a = path.join(dir, name, "a"), b = path.join(dir, name, "b");
    sh(dir, "init", "-q", "--bare", origin);
    sh(origin, "symbolic-ref", "HEAD", "refs/heads/main");
    sh(dir, "clone", "-q", origin, a);
    sh(a, "symbolic-ref", "HEAD", "refs/heads/main");
    commit(a, { "docs/a.md": "1" });
    sh(a, "push", "-q", "-u", "origin", "main");
    sh(dir, "clone", "-q", origin, b);
    return { repo: `o/${name}`, a, b };
  };
  /** PR `branch` from a: one commit pushed on it; b fetches it and checks it out when `checkout`. */
  const openPr = (a: string, b: string, branch: string, checkout = false) => {
    sh(a, "switch", "-q", "-c", branch, "main");
    commit(a, { [`docs/${branch.replace(/\W/g, "-")}.md`]: branch });
    sh(a, "push", "-q", "-u", "origin", branch);
    sh(a, "switch", "-q", "main");
    if (checkout) {
      sh(b, "fetch", "-q", "origin");
      sh(b, "switch", "-q", "--track", "-c", branch, `origin/${branch}`);
    }
  };
  /** The PR merged on GitHub: a merge commit of `branch` on origin's main → its sha. */
  const mergePr = (a: string, branch: string) => {
    sh(a, "merge", "-q", "--no-ff", "-m", `Merge ${branch}`, branch);
    sh(a, "push", "-q", "origin", "main");
    return head(a);
  };
  const job = (repo: string, number: number, branch: string, taskIds = ["t1"]): Job => {
    const at = new Date().toISOString();
    return { key: `${repo}#${number}`, repo, number, base: "main", head: branch, taskIds, mergedAt: at, since: at, noted: [] };
  };
  /** Deps with tasks' folders in checkout `root` (its origin isn't on GitHub), an optional working task, and the notes they got. */
  const deps = (root: string, folders: Record<string, string>, busy: string | null = null) => {
    const notes: [string, string][] = [];
    const d: JobDeps = {
      busy: () => busy, folderOf: (id) => folders[id] ?? null, note: (id, text) => { notes.push([id, text]); }, rootOf: async () => root,
    };
    return { d, notes };
  };
  const waiting = (number: number, b: string, reason: string) =>
    `PR #${number} merged: main in ${b} isn't fast-forwarded yet: ${reason}. Dull tries again when it's free.`;

  it("fast-forwards main once a PR merged on origin and notes it in every linked task of that checkout", async () => {
    const { repo, a, b } = repos();
    openPr(a, b, "feature/x");
    const merged = mergePr(a, "feature/x");
    const { d, notes } = deps(b, { t1: b, t2: `${b}/docs` });
    expect(await workJob(job(repo, 5, "feature/x", ["t1", "t2"]), d)).toBe(true);
    expect([branchOf(b), head(b)]).toEqual(["main", merged]);
    const text = `PR #5 merged: fast-forwarded main in ${b} to ${merged.slice(0, 7)} (2 commits).`;
    expect(notes).toEqual([["t1", text], ["t2", text]]);
  }, 60_000);

  it("on the merged PR's branch: switches to main, fast-forwards it and deletes the local branch", async () => {
    const { repo, a, b } = repos();
    openPr(a, b, "feature/y", true);
    const merged = mergePr(a, "feature/y");
    const { d, notes } = deps(b, { t1: b });
    expect(await workJob(job(repo, 6, "feature/y"), { ...d, dull: () => true })).toBe(true);
    expect([branchOf(b), head(b), hasBranch(b, "feature/y")]).toEqual(["main", merged, false]);
    expect(notes).toEqual([["t1", `PR #6 merged: fast-forwarded main in ${b} to ${merged.slice(0, 7)} (2 commits), switched from feature/y and deleted that local branch.`]]);
  }, 60_000);

  it("uncommitted changes: stays, notes the reason once, and fast-forwards on a later pass once clean", async () => {
    const { repo, a, b } = repos();
    openPr(a, b, "feature/z");
    const merged = mergePr(a, "feature/z");
    const before = head(b);
    write(b, "docs/a.md", "mine");
    const j = job(repo, 7, "feature/z");
    const { d, notes } = deps(b, { t1: b });
    expect(await workJob(j, d)).toBe(false);
    expect(await workJob(j, d)).toBe(false);
    expect([head(b), fs.readFileSync(path.join(b, "docs/a.md"), "utf8")]).toEqual([before, "mine"]);
    expect(notes).toEqual([["t1", waiting(7, b, "uncommitted changes (docs/a.md)")]]);

    sh(b, "checkout", "--", "docs/a.md");
    expect(await workJob(j, d)).toBe(true);
    expect(head(b)).toBe(merged);
    expect(notes).toHaveLength(2);
  }, 60_000);

  it("a task working in the checkout, or another branch checked out: waits with the reason, moves nothing", async () => {
    const { repo, a, b } = repos();
    openPr(a, b, "feature/w");
    mergePr(a, "feature/w");
    const before = head(b);
    const busy = deps(b, { t1: b }, 'd-0042 "Fix the login"');
    expect(await workJob(job(repo, 8, "feature/w"), busy.d)).toBe(false);
    expect(busy.notes).toEqual([["t1", waiting(8, b, 'd-0042 "Fix the login" is working in it')]]);

    sh(b, "switch", "-q", "-c", "other");
    const other = deps(b, { t1: b });
    expect(await workJob(job(repo, 8, "feature/w"), other.d)).toBe(false);
    expect(other.notes).toEqual([["t1", waiting(8, b, "other is checked out, not main")]]);
    expect([branchOf(b), head(b), sh(b, "rev-parse", "main")]).toEqual(["other", before, before]);
  }, 60_000);

  describe("review fixes", () => {
    afterEach(() => setCheckoutMoving(null));

    it("on the merged PR's branch in a checkout that isn't Dull's: waits, the branch and HEAD stay", async () => {
      const { repo, a, b } = repos();
      openPr(a, b, "feature/m1", true);
      mergePr(a, "feature/m1");
      const before = head(b);
      const { d, notes } = deps(b, { t1: b });
      expect(await workJob(job(repo, 11, "feature/m1"), d)).toBe(false);
      expect([branchOf(b), head(b), hasBranch(b, "feature/m1")]).toEqual(["feature/m1", before, true]);
      expect(notes).toEqual([["t1", waiting(11, b, "feature/m1 is checked out, not main")]]);
    }, 60_000);

    it("one wait note per kind of reason: another busy task, more dirty files or another branch add none", async () => {
      const { repo, a, b } = repos();
      openPr(a, b, "feature/m3");
      mergePr(a, "feature/m3");
      const j = job(repo, 12, "feature/m3");
      let busy: string | null = 'd-0042 "Fix the login"';
      const notes: string[] = [];
      const d: JobDeps = { busy: () => busy, folderOf: () => b, note: (_id, text) => { notes.push(text); }, rootOf: async () => b };
      expect(await workJob(j, d)).toBe(false);
      busy = 'd-0043 "Tune the fixer"';
      expect(await workJob(j, d)).toBe(false);
      busy = null;
      write(b, "docs/a.md", "mine");
      expect(await workJob(j, d)).toBe(false);
      write(b, "docs/c.md", "new");
      sh(b, "add", "docs/c.md");
      expect(await workJob(j, d)).toBe(false);
      sh(b, "reset", "-q", "--hard");
      sh(b, "switch", "-q", "-c", "other");
      expect(await workJob(j, d)).toBe(false);
      sh(b, "switch", "-q", "-c", "other2");
      expect(await workJob(j, d)).toBe(false);
      expect(notes).toEqual([
        waiting(12, b, 'd-0042 "Fix the login" is working in it'), waiting(12, b, "uncommitted changes (docs/a.md)"),
        waiting(12, b, "other is checked out, not main"),
      ]);
    }, 60_000);

    it("no wait note while one of the job's own tasks works in the checkout; it still waits", async () => {
      const { repo, a, b } = repos();
      openPr(a, b, "feature/own");
      const merged = mergePr(a, "feature/own");
      const before = head(b);
      let busy: string | null = 'd-0074 "Land it"';
      const notes: string[] = [];
      const d: JobDeps = {
        busy: () => busy, busyTask: () => (busy ? "t1" : null), folderOf: () => b, note: (_id, text) => { notes.push(text); }, rootOf: async () => b,
      };
      const j = job(repo, 13, "feature/own");
      expect(await workJob(j, d)).toBe(false);
      expect([head(b), notes]).toEqual([before, []]);
      busy = null;
      expect(await workJob(j, d)).toBe(true);
      expect([head(b), notes]).toEqual([merged, [`PR #13 merged: fast-forwarded main in ${b} to ${merged.slice(0, 7)} (2 commits).`]]);
    }, 60_000);

    it("another base of the same checkout within 5 minutes is fetched too, not read stale", async () => {
      const { repo, a, b } = repos();
      sh(a, "switch", "-q", "-c", "develop");
      sh(a, "push", "-q", "-u", "origin", "develop");
      sh(b, "fetch", "-q", "origin");
      sh(b, "switch", "-q", "--track", "-c", "develop", "origin/develop");
      const onMain = job(repo, 14, "feature/l1"), onDevelop = { ...job(repo, 15, "feature/l1d"), base: "develop" };
      const { d, notes } = deps(b, { t1: b });
      expect(await workJob(onMain, d)).toBe(false);
      const merged = commit(a, { "docs/develop.md": "1" });
      sh(a, "push", "-q", "origin", "develop");
      expect(await workJob(onDevelop, d)).toBe(true);
      expect([branchOf(b), head(b)]).toEqual(["develop", merged]);
      expect(notes.at(-1)).toEqual(["t1", `PR #15 merged: fast-forwarded develop in ${b} to ${merged.slice(0, 7)} (1 commit).`]);
    }, 60_000);

    it("holds task starts while main moves (checkoutMoving, not pullInProgress), then releases them and pumps the queue once", async () => {
      const { repo, a, b } = repos();
      openPr(a, b, "feature/m2");
      const merged = mergePr(a, "feature/m2");
      fs.writeFileSync(path.join(b, ".git", "hooks", "post-merge"), "#!/bin/sh\nsleep 1\n", { mode: 0o755 });
      const seen = new Set<string | null>();
      const poll = setInterval(() => { seen.add(checkoutMoving()); if (pullInProgress()) seen.add("pullInProgress"); }, 10);
      const pumpQueue = vi.fn();
      const { d } = deps(b, { t1: b });
      try {
        expect(await workJob(job(repo, 16, "feature/m2"), { ...d, pumpQueue })).toBe(true);
      } finally {
        clearInterval(poll);
      }
      expect([head(b), seen.has(b), seen.has("pullInProgress"), checkoutMoving()]).toEqual([merged, true, false, null]);
      expect(pumpQueue).toHaveBeenCalledTimes(1);
    }, 60_000);

    it("an untracked file in the fast-forward's way: HEAD stays where it was, a wait note", async () => {
      const { repo, a, b } = repos();
      openPr(a, b, "feature/h1");
      mergePr(a, "feature/h1");
      const before = head(b);
      write(b, "docs/feature-h1.md", "mine");
      const { d, notes } = deps(b, { t1: b });
      expect(await workJob(job(repo, 17, "feature/h1"), d)).toBe(false);
      expect([branchOf(b), head(b), fs.readFileSync(path.join(b, "docs/feature-h1.md"), "utf8")]).toEqual(["main", before, "mine"]);
      expect(notes).toEqual([["t1", expect.stringMatching(/^PR #17 merged: main in .+ isn't fast-forwarded yet: .*(overwritten|untracked)/)]]);
    }, 60_000);

    it("Dull's checkout on the merged PR's branch, an untracked file in the switch's way: HEAD and the branch stay, a wait note", async () => {
      const { repo, a, b } = repos();
      openPr(a, b, "feature/h1s", true);
      openPr(a, b, "feature/h1t");
      mergePr(a, "feature/h1t");
      mergePr(a, "feature/h1s");
      const before = head(b);
      write(b, "docs/feature-h1t.md", "mine");
      const { d, notes } = deps(b, { t1: b });
      expect(await workJob(job(repo, 18, "feature/h1s"), { ...d, dull: () => true })).toBe(false);
      expect([branchOf(b), head(b), hasBranch(b, "feature/h1s")]).toEqual(["feature/h1s", before, true]);
      expect(notes).toEqual([["t1", expect.stringMatching(/^PR #18 merged: main in .+ isn't fast-forwarded yet: couldn't switch to main: .*(overwritten|untracked)/)]]);
    }, 60_000);

    it("a failing post-checkout hook after the switch moved HEAD: reports the switch, with git's error", async () => {
      const { repo, a, b } = repos();
      openPr(a, b, "feature/l3", true);
      const merged = mergePr(a, "feature/l3");
      fs.writeFileSync(path.join(b, ".git", "hooks", "post-checkout"), "#!/bin/sh\necho 'error: hook broke' >&2\nexit 1\n", { mode: 0o755 });
      const { d, notes } = deps(b, { t1: b });
      expect(await workJob(job(repo, 19, "feature/l3"), { ...d, dull: () => true })).toBe(true);
      expect([branchOf(b), head(b)]).toEqual(["main", merged]);
      expect(notes).toEqual([["t1", expect.stringMatching(/^PR #19 merged: fast-forwarded main .*, switched from feature\/l3.*Git exited with an error after moving it: .*hook broke/)]]);
    }, 60_000);
  });
});
