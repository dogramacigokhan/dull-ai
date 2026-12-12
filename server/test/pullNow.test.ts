// pull_and_restart's pullNow (autoPull.ts) against real temp repos (a bare origin, a clone `a` that pushes, the server's
// checkout `b`): refusals that change nothing, fast-forwards, the boot head rule, switching branches, and withPullLock.
// Never a real restart: supervised, idle and the restart itself are injected.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { liveHead, pullNow, recordBootHead, withPullLock } from "../src/autoPull.ts";
import { clearRestartRequests, pulledRestart, pullInProgress, restartPending, setPullInProgress } from "../src/restart.ts";
import { NO_GIT_CONFIG } from "./gitEnv.ts";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dull-pullnow-"));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));
afterEach(() => {
  clearRestartRequests();
  setPullInProgress(false);
});

const env = {
  ...process.env, GIT_CONFIG_GLOBAL: NO_GIT_CONFIG, GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com",
};
const sh = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] }).toString().trim();
const write = (repo: string, file: string, text: string) => {
  fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
  fs.writeFileSync(path.join(repo, file), text);
};
const commit = (repo: string, files: Record<string, string>, push = true) => {
  for (const [f, t] of Object.entries(files)) write(repo, f, t);
  sh(repo, "add", "-A");
  sh(repo, "commit", "-q", "-m", Object.keys(files).join(" "));
  if (push) sh(repo, "push", "-q");
  return sh(repo, "rev-parse", "HEAD");
};
const head = (repo: string) => sh(repo, "rev-parse", "HEAD");
const branchOf = (repo: string) => sh(repo, "rev-parse", "--abbrev-ref", "HEAD");
const snapshot = (repo: string) => ({ head: head(repo), branch: branchOf(repo), status: sh(repo, "status", "--porcelain") });

let n = 0;
/** A bare origin with main (server/x.ts, docs/a.md), `a` that pushes to it and `b`, the server's checkout, booted from its HEAD. */
function repos() {
  const root = path.join(dir, `r${++n}`), a = path.join(root, "a"), b = path.join(root, "b");
  fs.mkdirSync(root);
  sh(root, "init", "-q", "--bare", "origin.git");
  sh(path.join(root, "origin.git"), "symbolic-ref", "HEAD", "refs/heads/main");
  sh(root, "clone", "-q", "origin.git", "a");
  sh(a, "symbolic-ref", "HEAD", "refs/heads/main");
  commit(a, { "server/x.ts": "1", "docs/a.md": "1" }, false);
  sh(a, "push", "-q", "-u", "origin", "main");
  sh(root, "clone", "-q", "origin.git", "b");
  recordBootHead(b);
  return { a, b };
}

async function pull(root: string, branch: string, o: { supervised?: boolean; idle?: boolean; busy?: string | null } = {}) {
  const restartFn = vi.fn(async (_reason: string, _delayMs: number) => {});
  const busyIn = vi.fn((_root: string) => o.busy ?? null);
  const hooks = { wake: vi.fn(), note: vi.fn(), pumpQueue: vi.fn(), busyIn };
  const r = await pullNow(branch, hooks, { root, supervised: o.supervised ?? true, restartFn, idleFn: () => o.idle ?? true });
  return { r, restartFn, busyIn };
}

/** pullNow refuses with a reason matching `why`, and b's branch, HEAD and working tree stay as they were. */
async function refused(b: string, branch: string, why: RegExp, o: Parameters<typeof pull>[2] = {}) {
  const before = snapshot(b);
  const { r, restartFn } = await pull(b, branch, o);
  expect(r).toMatchObject({ ok: false, reason: expect.stringMatching(why) });
  expect(snapshot(b)).toEqual(before);
  expect(restartFn).not.toHaveBeenCalled();
  expect(pulledRestart()).toBeNull();
  expect(pullInProgress()).toBe(false);
  return r.ok ? "" : r.reason;
}

describe("pullNow refuses and changes nothing", () => {
  it("when the server isn't supervised", async () => {
    const { a, b } = repos();
    commit(a, { "server/x.ts": "2" });
    await refused(b, "main", /bun start/, { supervised: false });
  });

  it("on a bad branch name, or a branch origin doesn't have", async () => {
    const { a, b } = repos();
    commit(a, { "server/x.ts": "2" });
    for (const bad of ["", "-f", "a..b", "x.lock", "x/", "a@{1}", "a b", "a:b", "../x"]) await refused(b, bad, /\S/);
    await refused(b, "nope", /couldn't find remote ref .*nope/i);
  });

  it("on tracked uncommitted changes (listed; untracked files don't count)", async () => {
    const { a, b } = repos();
    commit(a, { "server/x.ts": "2" });
    write(b, "server/x.ts", "local edit");
    write(b, "scratch.txt", "untracked");
    const reason = await refused(b, "main", /uncommitted changes in: server\/x\.ts/);
    expect(reason).not.toMatch(/scratch/);
  });

  it("when local main and origin/main diverged", async () => {
    const { a, b } = repos();
    commit(b, { "docs/b.md": "local" }, false);
    commit(a, { "docs/a.md": "2" });
    await refused(b, "main", /diverged: 1 local commit not on origin, 1 new (commit )?on origin\/main/);
  });

  it("on a detached HEAD, or a merge in progress", async () => {
    const { a, b } = repos();
    commit(a, { "server/x.ts": "2" });
    sh(b, "checkout", "-q", "--detach");
    await refused(b, "main", /detached/i);

    sh(b, "switch", "-q", "-c", "side");
    commit(b, { "docs/side.md": "1" }, false);
    sh(b, "switch", "-q", "main");
    sh(b, "merge", "-q", "--no-ff", "--no-commit", "side");
    const reason = await refused(b, "main", /merge/i);
    expect(reason).not.toMatch(/uncommitted/);
    expect(fs.existsSync(path.join(b, ".git", "MERGE_HEAD"))).toBe(true);
  });

  it("on another branch while a task works in the checkout: stays on that branch", async () => {
    const { a, b } = repos();
    commit(a, { "server/x.ts": "2" });
    sh(b, "switch", "-q", "-c", "other");
    const reason = await refused(b, "main", /other/, { busy: 'd-0074 "Pull and restart"' });
    expect(reason).toContain('d-0074 "Pull and restart"');
    expect(reason).toMatch(/main/);
  });
});

describe("pullNow fast-forwards", () => {
  it("docs only: moves main with no restart; nothing new: no move", async () => {
    const { a, b } = repos();
    const from = head(b);
    commit(a, { "docs/a.md": "2" });
    const to = commit(a, { "docs/c.md": "1" });
    const { r, restartFn } = await pull(b, "main");
    expect(r).toMatchObject({ ok: true, from, to, commits: 2, branch: "main", installed: [], built: false, restart: "none" });
    expect(r.ok && r.switchedFrom).toBeFalsy();
    expect(head(b)).toBe(to);
    expect(restartFn).not.toHaveBeenCalled();
    expect(pulledRestart()).toBeNull();
    expect(pullInProgress()).toBe(false);

    const again = await pull(b, "main");
    expect(again.r).toMatchObject({ ok: true, from: to, to, commits: 0, restart: "none" });
    expect(again.r.ok && again.r.detail).not.toMatch(/Pulled 0/);
    expect(head(b)).toBe(to);
  });

  it("server code changed and no task working: restarts now", async () => {
    const { a, b } = repos();
    const to = commit(a, { "server/x.ts": "2" });
    const { r, restartFn } = await pull(b, "main", { idle: true });
    expect(r).toMatchObject({ ok: true, to, commits: 1, restart: "now" });
    expect(restartFn).toHaveBeenCalledTimes(1);
    expect(restartFn).toHaveBeenCalledWith(expect.any(String), 5000);
    expect(pulledRestart()).toBeNull();
  });

  it("server code changed while a task works: pending, held as the Dull agent's pulled restart", async () => {
    const { a, b } = repos();
    const to = commit(a, { "server/x.ts": "2" });
    const { r, restartFn } = await pull(b, "main", { idle: false });
    expect(r).toMatchObject({ ok: true, to, commits: 1, restart: "pending" });
    expect(head(b)).toBe(to);
    expect(restartFn).not.toHaveBeenCalled();
    expect(pulledRestart()).toMatchObject({ reason: expect.any(String) });
    expect(restartPending()).toBe(true);
    expect(pullInProgress()).toBe(false);
  });

  it("doesn't restart when the live server already runs the server change (its branch merged into main)", async () => {
    const { a, b } = repos();
    const from = head(b);
    sh(a, "switch", "-q", "-c", "task");
    const live = commit(a, { "server/x.ts": "task" }, false);
    sh(a, "push", "-q", "-u", "origin", "task");
    sh(b, "fetch", "-q");
    sh(b, "switch", "-q", "task");
    recordBootHead(b);
    expect(liveHead()).toBe(live);
    sh(b, "switch", "-q", "main");
    sh(a, "switch", "-q", "main");
    sh(a, "merge", "-q", "--no-ff", "-m", "Merge task", "task");
    const to = commit(a, { "docs/a.md": "2" });

    const { r, restartFn } = await pull(b, "main", { idle: true });
    expect(r).toMatchObject({ ok: true, from, to, commits: 3, branch: "main", restart: "none" });
    expect(restartFn).not.toHaveBeenCalled();
    expect(pulledRestart()).toBeNull();
  });
});

describe("pullNow switches branches", () => {
  it("from a clean branch to one only origin has: creates it tracking origin", async () => {
    const { a, b } = repos();
    sh(b, "switch", "-q", "-c", "other");
    sh(a, "switch", "-q", "-c", "feature/x");
    const to = commit(a, { "docs/f.md": "1" }, false);
    sh(a, "push", "-q", "-u", "origin", "feature/x");
    const { r, busyIn } = await pull(b, "feature/x");
    expect(r).toMatchObject({ ok: true, to, branch: "feature/x", switchedFrom: "other", restart: "none" });
    expect(busyIn).toHaveBeenCalled();
    expect(branchOf(b)).toBe("feature/x");
    expect(head(b)).toBe(to);
    expect(sh(b, "rev-parse", "--abbrev-ref", "feature/x@{u}")).toBe("origin/feature/x");
  });

  it("to a local branch that is behind: switches and fast-forwards it", async () => {
    const { a, b } = repos();
    const from = head(b);
    sh(b, "switch", "-q", "-c", "other");
    const to = commit(a, { "docs/a.md": "2" });
    const { r } = await pull(b, "main");
    expect(r).toMatchObject({ ok: true, from, to, commits: 1, branch: "main", switchedFrom: "other", restart: "none" });
    expect(branchOf(b)).toBe("main");
    expect(head(b)).toBe(to);
  });

  it("to a behind branch whose fast-forward an untracked file blocks: refuses, stays on the original branch", async () => {
    const { a, b } = repos();
    sh(b, "switch", "-q", "-c", "other");
    commit(a, { "docs/new.md": "theirs" });
    write(b, "docs/new.md", "mine");
    await refused(b, "main", /overwritten|untracked/i);
    expect(fs.readFileSync(path.join(b, "docs/new.md"), "utf8")).toBe("mine");
  });
});

describe("withPullLock", () => {
  it("runs overlapping callers one after another, in call order, also after one fails", async () => {
    const order: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const first = withPullLock(async () => { order.push("1 start"); await gate; order.push("1 end"); return 1; });
    const second = withPullLock(async () => { order.push("2"); return 2; });
    const third = withPullLock(async () => { order.push("3"); throw new Error("boom"); }).catch((e: Error) => e.message);
    const fourth = withPullLock(async () => { order.push("4"); return 4; });
    await new Promise((r) => setTimeout(r, 20));
    expect(order).toEqual(["1 start"]);
    release();
    expect(await Promise.all([first, second, third, fourth])).toEqual([1, 2, "boom", 4]);
    expect(order).toEqual(["1 start", "1 end", "2", "3", "4"]);
  });
});
