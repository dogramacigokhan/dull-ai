// Auto-pull of other projects (projectPull.ts): when a repo group fetches, the safe moment, the default-branch rule, the
// per-project create_task start pass, projects.json's autoPull on load, and ticks against real temp repos (bare origin + two
// clones): fast-forward, a diverged branch handed over once, a feature branch left alone, a merge in progress left alone, a
// failed fetch tried again in 15 minutes, a stale hand-over that pulls.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentInfo, Project, ProjectPullSettings, Task } from "../../shared/types.ts";
import { db, loadProjectPull } from "../src/store.ts";
import { SELF_ROOT } from "../src/seed.ts";
import { openStartPass, startPassOpen, takeStartPass } from "../src/autoPull.ts";
import { groupDue, notDefaultBranch, projectPullTick, repoBusy } from "../src/projectPull.ts";
import { NO_GIT_CONFIG } from "./gitEnv.ts";

const T = Date.parse("2026-11-22T12:00:00Z");
const H = 3_600_000;
const ago = (ms: number, from = T) => new Date(from - ms).toISOString();

describe("groupDue", () => {
  const s = (every: ProjectPullSettings["every"], lastCheckAt?: string): ProjectPullSettings => ({ every, ...(lastCheckAt ? { lastCheckAt } : {}) });
  it("uses the group's shortest interval since its latest fetch", () => {
    expect(groupDue([], T)).toBe(false);
    expect(groupDue([s("never")], T)).toBe(false);
    expect(groupDue([s("12h", ago(11 * H))], T)).toBe(false);
    expect(groupDue([s("12h", ago(12 * H))], T)).toBe(true);
    expect(groupDue([s("12h", ago(2 * H)), s("hourly", ago(90 * 60_000))], T)).toBe(true); // hourly wins
    expect(groupDue([s("12h", ago(30 * 60_000)), s("hourly", ago(5 * H))], T)).toBe(false); // fetched 30 min ago for the group
    expect(groupDue([s("12h", ago(11 * H)), s("daily")], T)).toBe(false); // a newly enabled one doesn't refetch the group
  });
});

describe("repoBusy", () => {
  const root = "/Users/me/Projects/app";
  const projects = [
    { id: "a", path: root }, { id: "o", path: "/Users/me/Projects/other" }, { id: "m", path: "", machinePaths: { m_mac: root } },
  ] as Project[];
  const t = (extra: Partial<Task> = {}) =>
    ({ id: "t1", projectId: "a", machineId: null, folder: null, status: "running", pending: [], ...extra }) as Task;
  const busy = (task: Task, agents: AgentInfo[] = []) => repoBusy(root, [task], projects, agents);

  it("is a task working in the repo's main checkout on this PC; not one in its worktree, another repo or a paired machine", () => {
    expect(busy(t())).toBe(true);
    expect(busy(t({ worktreeAt: { path: `${root}/.claude/worktrees/x`, folder: `${root}/.claude/worktrees/x`, branch: "worktree-x", base: "HEAD" } }))).toBe(false);
    expect(busy(t({ projectId: "o" }))).toBe(false);
    expect(busy(t({ projectId: "m", machineId: "m_mac" }))).toBe(false);
    expect(busy(t({ status: "review" }), [{ taskId: "t1", role: "subagent", status: "working" } as AgentInfo])).toBe(true);
    expect(busy(t({ projectId: null, folder: `${root}/sub` }))).toBe(true);
    expect(busy(t({ projectId: null, folder: "/Users/me/Projects" }))).toBe(true); // a folder that holds the repo
  });

  it("holds while a task there waits (e.g. on the owner mid-merge), is paused or queued; not once it's in review or ended", () => {
    for (const status of ["waiting", "paused", "queued"] as const) expect(busy(t({ status }))).toBe(true);
    for (const status of ["review", "done", "failed", "stopped", "draft"] as const) expect(busy(t({ status }))).toBe(false);
  });
});

describe("notDefaultBranch", () => {
  it("pulls only a branch tracking the remote's default branch (main / master when the remote has no HEAD ref)", () => {
    expect(notDefaultBranch("main", "origin/main", "origin", "origin/main")).toBeNull();
    expect(notDefaultBranch("feature", "origin/feature", "origin", "origin/main")).toBe("Not pulling: feature is checked out, not main");
    expect(notDefaultBranch("main", "origin/dev", "origin", "origin/main")).toBe("Not pulling: main tracks origin/dev, not origin/main");
    expect(notDefaultBranch("master", "origin/master", "origin", null)).toBeNull();
    expect(notDefaultBranch("main", "upstream/main", "upstream", null)).toBeNull();
    expect(notDefaultBranch("dev", "origin/dev", "origin", null)).toBe("Not pulling: dev is checked out, not main or master");
    expect(notDefaultBranch("main", "main", ".", null)).toBe("Not pulling: main tracks main, not a remote branch");
  });
});

describe("start pass", () => {
  it("is one start per project auto-pull asked for", () => {
    openStartPass("p1");
    expect(startPassOpen("p1")).toBe(true);
    expect(startPassOpen("p2")).toBe(false);
    expect(startPassOpen(undefined)).toBe(false);
    openStartPass("p2");
    takeStartPass("p1");
    expect(startPassOpen("p1")).toBe(false);
    expect(startPassOpen("p2")).toBe(true);
    takeStartPass("p2");
  });

  it("expires 6 hours after auto-pull asked", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(T);
      openStartPass("p3");
      vi.setSystemTime(T + 6 * H - 1);
      expect(startPassOpen("p3")).toBe(true);
      vi.setSystemTime(T + 6 * H);
      expect(startPassOpen("p3")).toBe(false);
    } finally {
      vi.useRealTimers();
      takeStartPass("p3");
    }
  });
});

describe("loadProjectPull", () => {
  const p = (autoPull: unknown, dir = "/x") => ({ id: "x", path: dir, autoPull }) as Project;
  it("keeps absent absent, defaults every to never, keeps valid server fields (no owed), drops it on the Dull project", () => {
    expect("autoPull" in loadProjectPull(p(undefined))).toBe(false);
    expect(loadProjectPull(p({ every: "12h", lastCheckAt: "2026-11-22T10:00:00Z" })).autoPull).toEqual({ every: "12h", lastCheckAt: "2026-11-22T10:00:00Z" });
    expect(loadProjectPull(p({ every: "weekly", handedOver: "abc", owed: { from: "a" } })).autoPull).toEqual({ every: "never", handedOver: "abc" });
    expect("autoPull" in loadProjectPull(p({ every: "12h" }, SELF_ROOT))).toBe(false);
  });
});

describe("tick (temp repos)", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dull-projectpull-"));
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));
  const env = {
    ...process.env, GIT_CONFIG_GLOBAL: NO_GIT_CONFIG, GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com",
  };
  const sh = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] }).toString().trim();
  const commit = (repo: string, files: Record<string, string>, push = true) => {
    for (const [f, t] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(repo, f)), { recursive: true });
      fs.writeFileSync(path.join(repo, f), t);
    }
    sh(repo, "add", "-A");
    sh(repo, "commit", "-q", "-m", Object.keys(files).join(" "));
    if (push) sh(repo, "push", "-q");
    return sh(repo, "rev-parse", "HEAD");
  };
  /** A bare origin (HEAD main) with one commit, `a` that pushes to it and `b`, the project's checkout. */
  const repos = (name: string) => {
    const root = path.join(dir, name), a = path.join(root, "a"), b = path.join(root, "b");
    fs.mkdirSync(root);
    sh(root, "init", "-q", "--bare", "origin.git");
    sh(path.join(root, "origin.git"), "symbolic-ref", "HEAD", "refs/heads/main");
    sh(root, "clone", "-q", "origin.git", "a");
    sh(a, "symbolic-ref", "HEAD", "refs/heads/main");
    commit(a, { "docs/a.md": "1" }, false);
    sh(a, "push", "-q", "-u", "origin", "main");
    sh(root, "clone", "-q", "origin.git", "b");
    return { a, b: b.replace(/\\/g, "/") };
  };
  const project = (id: string, folder: string): Project => {
    const p = { id, name: id, path: folder, kind: "other", description: "", exclusive: false, createdAt: "", autoPull: { every: "12h" } } as Project;
    db.projects.push(p);
    return p;
  };
  const due = (...ps: Project[]) => { for (const p of ps) p.autoPull = { ...p.autoPull!, lastCheckAt: ago(13 * H, Date.now()) }; };
  const hooks = () => ({ wake: vi.fn(), note: vi.fn() });
  beforeEach(() => { db.projects = db.projects.filter((p) => !p.id.startsWith("pp_")); });

  it("fetches once per repo, fast-forwards with no agent, and waits while a task works in the main checkout", async () => {
    const { a, b } = repos("ff");
    const sub = project("pp_sub", `${b}/docs`), lead = project("pp_ff", b);
    const h = hooks();
    await projectPullTick(h);
    expect(lead.autoPull).toMatchObject({ every: "12h", last: { kind: "current", text: "Up to date with origin/main" } });
    expect(sub.autoPull?.last).toEqual(lead.autoPull?.last);
    expect(sub.autoPull?.lastCheckAt).toBe(lead.autoPull?.lastCheckAt);

    const start = sh(b, "rev-parse", "HEAD");
    const up = commit(a, { "docs/a.md": "2" });
    due(sub, lead);
    await projectPullTick(h);
    expect(sh(b, "rev-parse", "HEAD")).toBe(up);
    expect(lead.autoPull?.last).toMatchObject({ kind: "pulled", text: `Pulled 1 commit (${start.slice(0, 7)} → ${up.slice(0, 7)})` });
    expect(sub.autoPull?.last?.kind).toBe("pulled");
    expect(h.note).toHaveBeenCalledTimes(1);
    expect(h.note.mock.calls[0][0]).toMatch(/^Auto-pull of pp_sub, pp_ff: pulled 1 commit .* from origin\/main$/);
    expect(h.wake).not.toHaveBeenCalled();

    // A task working in the main checkout holds the pull; once it's done the next tick (no fetch) pulls.
    const up2 = commit(a, { "docs/a.md": "3" });
    const working = { id: "t_pp", projectId: "pp_ff", machineId: null, folder: null, status: "running", pending: [] } as unknown as Task;
    db.tasks.push(working);
    due(sub, lead);
    try {
      await projectPullTick(h);
      expect(sh(b, "rev-parse", "HEAD")).toBe(up);
      expect(lead.autoPull?.last).toMatchObject({ kind: "waiting", text: "1 new commit on origin/main; pulling once no task is open in this checkout" });
    } finally {
      db.tasks = db.tasks.filter((t) => t !== working);
    }
    await projectPullTick(h);
    expect(sh(b, "rev-parse", "HEAD")).toBe(up2);
    expect(h.note).toHaveBeenCalledTimes(2);
    expect(h.wake).not.toHaveBeenCalled();
  }, 60_000);

  it("hands a diverged branch to the Dull agent once, with a start pass for the repo's project", async () => {
    const { a, b } = repos("diverged");
    project("pp_dsub", `${b}/docs`);
    const lead = project("pp_div", b);
    commit(b, { "docs/local.md": "local" }, false);
    const up = commit(a, { "docs/a.md": "2" });
    const h = hooks();
    await projectPullTick(h);
    await projectPullTick(h);
    expect(h.wake).toHaveBeenCalledTimes(1);
    expect(h.wake.mock.calls[0][0]).toBe("Auto-pull of pp_div: main can't fast-forward to origin/main");
    expect(h.wake.mock.calls[0][1]).toMatch(/1 local commit not on origin, 1 new commit on origin\/main/);
    expect(h.wake.mock.calls[0][1]).toContain('create_task { projectId: "pp_div"');
    expect(h.wake.mock.calls[0][1]).toMatch(/start: true[\s\S]*AskUserQuestion[\s\S]*Never reset, rebase, stash, discard or push/);
    expect(h.wake.mock.calls[0][1]).toMatch(/until the local commits are on origin\/main .* every new upstream commit starts another merge task/);
    expect(lead.autoPull).toMatchObject({ handedOver: up, last: { kind: "handed-over" } });
    expect(startPassOpen("pp_div")).toBe(true);
    expect(startPassOpen("pp_dsub")).toBe(false);
    expect(h.note).not.toHaveBeenCalled();
    takeStartPass("pp_div");
  }, 60_000);

  it("leaves a feature branch alone: failed status, no agent", async () => {
    const { a, b } = repos("feature");
    sh(a, "checkout", "-q", "-b", "feature");
    commit(a, { "docs/f.md": "1" }, false);
    sh(a, "push", "-q", "-u", "origin", "feature");
    sh(b, "fetch", "-q");
    sh(b, "checkout", "-q", "-b", "feature", "--track", "origin/feature");
    sh(a, "checkout", "-q", "main");
    commit(a, { "docs/a.md": "2" });
    const p = project("pp_feat", b);
    const h = hooks();
    const head = sh(b, "rev-parse", "HEAD");
    await projectPullTick(h);
    expect(p.autoPull?.last).toMatchObject({ kind: "failed", text: "Not pulling: feature is checked out, not main" });
    expect(sh(b, "rev-parse", "HEAD")).toBe(head);
    expect(h.wake).not.toHaveBeenCalled();
    expect(h.note).not.toHaveBeenCalled();
    expect(startPassOpen("pp_feat")).toBe(false);
  }, 60_000);

  it("leaves a checkout with a merge in progress alone: failed status, no pull, no agent", async () => {
    const { a, b } = repos("merging");
    commit(b, { "docs/a.md": "local" }, false);
    commit(a, { "docs/a.md": "2" });
    sh(b, "fetch", "-q");
    expect(() => sh(b, "merge", "-q", "origin/main")).toThrow(); // a conflict: MERGE_HEAD stays
    const p = project("pp_merging", b);
    const head = sh(b, "rev-parse", "HEAD");
    const h = hooks();
    await projectPullTick(h);
    expect(p.autoPull?.last).toMatchObject({ kind: "failed", text: "Not pulling: a merge is in progress in this checkout" });
    expect(p.autoPull?.handedOver).toBeUndefined();
    expect(sh(b, "rev-parse", "HEAD")).toBe(head);
    expect(h.wake).not.toHaveBeenCalled();
    expect(h.note).not.toHaveBeenCalled();
  }, 60_000);

  it("tries a failed fetch again 15 minutes later, not a whole interval later", async () => {
    const { a, b } = repos("offline");
    const origin = path.join(path.dirname(a), "origin.git");
    const p = project("pp_offline", b);
    const h = hooks();
    fs.renameSync(origin, `${origin}.away`);
    await projectPullTick(h);
    expect(p.autoPull?.last?.text).toMatch(/^Couldn't fetch: /);
    expect(p.autoPull?.lastCheckAt).toBeUndefined();

    fs.renameSync(`${origin}.away`, origin);
    const up = commit(a, { "docs/a.md": "2" });
    await projectPullTick(h);
    expect(sh(b, "rev-parse", "origin/main")).not.toBe(up);
    expect(p.autoPull?.last?.text).toMatch(/^Couldn't fetch: /);

    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(Date.now() + 16 * 60_000);
      await projectPullTick(h);
    } finally {
      vi.useRealTimers();
    }
    expect(sh(b, "rev-parse", "HEAD")).toBe(up);
    expect(p.autoPull?.last?.kind).toBe("pulled");
    expect(p.autoPull?.lastCheckAt).toBeDefined();
  }, 60_000);

  it("pulls a clean branch whose upstream commit was already handed over (the owner cleaned the checkout)", async () => {
    const { a, b } = repos("stale");
    const up = commit(a, { "docs/a.md": "2" });
    const p = project("pp_stale", b);
    p.autoPull = { ...p.autoPull!, handedOver: up };
    const h = hooks();
    await projectPullTick(h);
    expect(sh(b, "rev-parse", "HEAD")).toBe(up);
    expect(p.autoPull?.last?.kind).toBe("pulled");
    expect(h.note).toHaveBeenCalledTimes(1);
    expect(h.wake).not.toHaveBeenCalled();
  }, 60_000);
});
