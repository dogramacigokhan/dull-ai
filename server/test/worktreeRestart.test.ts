// A Dull task's merged worktree change goes live (d-0174). autoPull.ts landedState, mainBlocker and restartServer against
// real temp repos (a bare origin, a clone `a` that pushes, the server's checkout `b`, a task worktree `w` made from b),
// and agent.ts's rule that a task waiting for its merged change (Task.liveWait) stays paused for the restart. Never a real
// restart: supervised, idle and the restart itself are injected.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import type { Task } from "../../shared/types.ts";
import { landedState, mainBlocker, recordBootHead, restartServer } from "../src/autoPull.ts";
import { addRestartRequest, clearRestartRequests, restartRequests, setPullInProgress } from "../src/restart.ts";
import { db, draftTask, readEvents } from "../src/store.ts";
import { recover, releaseFromRestart, restartCalledOff } from "../src/agent.ts";
import { NO_GIT_CONFIG } from "./gitEnv.ts";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dull-wtrestart-"));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));
const made: Task[] = [];
afterEach(() => {
  clearRestartRequests();
  setPullInProgress(false); // a pull that restarts leaves it set (the server would exit)
  db.tasks = db.tasks.filter((t) => !made.includes(t));
  made.length = 0;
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
const commit = (repo: string, files: Record<string, string>) => {
  for (const [f, t] of Object.entries(files)) write(repo, f, t);
  sh(repo, "add", "-A");
  sh(repo, "commit", "-q", "-m", Object.keys(files).join(" "));
  return sh(repo, "rev-parse", "HEAD");
};
const head = (repo: string) => sh(repo, "rev-parse", "HEAD");
const branchOf = (repo: string) => sh(repo, "rev-parse", "--abbrev-ref", "HEAD");

let n = 0;
/** A bare origin with main, `b` (the server's checkout, booted from its HEAD) and `w`, a task's worktree of b on its branch. */
function repos() {
  const root = path.join(dir, `r${++n}`), a = path.join(root, "a"), b = path.join(root, "b"), w = path.join(root, "w");
  fs.mkdirSync(root);
  sh(root, "init", "-q", "--bare", "origin.git");
  sh(path.join(root, "origin.git"), "symbolic-ref", "HEAD", "refs/heads/main");
  sh(root, "clone", "-q", "origin.git", "a");
  sh(a, "symbolic-ref", "HEAD", "refs/heads/main");
  commit(a, { "server/x.ts": "1", "docs/a.md": "1" });
  sh(a, "push", "-q", "-u", "origin", "main");
  sh(root, "clone", "-q", "origin.git", "b");
  recordBootHead(b);
  sh(b, "worktree", "add", "-q", "-b", "d-0001/fix", w);
  return { b, w };
}
/** The task's change, committed in its worktree; merged = landed on origin's main (a fast-forward, like a merged PR). */
function change(w: string, merged = true) {
  const sha = commit(w, { "server/y.ts": "fix" });
  if (merged) sh(w, "push", "-q", "origin", "HEAD:main");
  return sha;
}

const task = (status: Task["status"], extra: Partial<Task> = {}): Task => {
  const t: Task = { ...draftTask(`Task ${made.length}`, "", null), status, startedAt: "2026-12-14T10:00:00.000Z", ...extra };
  db.tasks.push(t);
  made.push(t);
  return t;
};
const get = (t: Task) => db.tasks.find((x) => x.id === t.id)!;
const rows = (t: Task) => readEvents(t.id).flatMap((e) => (e.event.kind === "system" ? [e.event.text] : []));

describe("landedState (request_restart from a worktree)", () => {
  it("unmerged until on origin/main; then waits until the boot commit holds it; then live", async () => {
    const { b, w } = repos();
    const sha = change(w, false);
    expect(await landedState(w, { root: b, live: head(b) })).toEqual({ state: "unmerged", sha });
    sh(w, "push", "-q", "origin", "HEAD:main");
    expect(await landedState(w, { root: b, live: head(b) })).toEqual({ state: "waits", sha });
    expect(await landedState(w, { root: b, live: null })).toEqual({ state: "waits", sha }); // boot commit unknown
    sh(b, "pull", "-q", "--ff-only");
    expect(await landedState(w, { root: b, live: head(b) })).toEqual({ state: "live", sha });
  });
});

describe("mainBlocker (can the server's checkout take main now?)", () => {
  it("null on main or when no task holds the checkout; else who holds it on which branch", async () => {
    const { b } = repos();
    const busyIn = vi.fn((_root: string): string | null => 'd-0002 "Other work"');
    expect(await mainBlocker(b, busyIn)).toBeNull();
    expect(busyIn).not.toHaveBeenCalled();
    sh(b, "switch", "-q", "-c", "other");
    expect(await mainBlocker(b, () => null)).toBeNull();
    expect(await mainBlocker(b, busyIn)).toEqual({ holder: 'd-0002 "Other work"', branch: "other" });
  });
});

describe("restartServer (restart_server's decision)", () => {
  const run = (b: string, busy: string | null = null) => {
    const restartFn = vi.fn(async (_reason: string, _delayMs: number) => {});
    const hooks = { wake: vi.fn(), note: vi.fn(), pumpQueue: vi.fn(), busyIn: () => busy };
    return { restartFn, result: restartServer("merged fix", hooks, { root: b, supervised: true, restartFn, idleFn: () => true }) };
  };

  it("a pull request: fast-forwards the checkout to origin/main, then restarts", async () => {
    const { b, w } = repos();
    const sha = change(w);
    const t = task("paused", { pausedFor: "restart", liveWait: { sha, reason: "merged fix", at: "" } });
    addRestartRequest(t.id, "merged fix", sha);
    const { restartFn, result } = run(b);
    expect(await result).toMatchObject({ ok: true, restart: "now", dropped: [] });
    expect(head(b)).toBe(sha);
    expect(restartFn).toHaveBeenCalledTimes(1);
  });

  it("a dirty checkout: the pull request is dropped (liveWait kept), the other request still restarts", async () => {
    const { b, w } = repos();
    const sha = change(w);
    const before = head(b);
    const p = task("paused", { pausedFor: "restart", liveWait: { sha, reason: "merged fix", at: "" } });
    const other = task("review");
    addRestartRequest(p.id, "merged fix", sha);
    addRestartRequest(other.id, "queue fix");
    write(b, "server/x.ts", "local edit");
    const { restartFn, result } = run(b);
    const r = await result;
    expect(r).toMatchObject({ ok: true, restart: "now", dropped: [p.id], detail: expect.stringContaining("Restarting for the other requests") });
    expect(restartFn).toHaveBeenCalledTimes(1);
    expect(head(b)).toBe(before);
    expect(restartRequests().map((x) => x.taskId)).toEqual([other.id]);
    expect(get(p).liveWait?.sha).toBe(sha);
    expect(rows(p).some((x) => x.startsWith("The server's checkout can't take main now"))).toBe(true);
  });

  it("only a pull request, and a task holds the checkout on another branch: refused, nothing restarted", async () => {
    const { b, w } = repos();
    const sha = change(w);
    sh(b, "switch", "-q", "-c", "other");
    const p = task("paused", { pausedFor: "restart", liveWait: { sha, reason: "merged fix", at: "" } });
    addRestartRequest(p.id, "merged fix", sha);
    const { restartFn, result } = run(b, 'd-0002 "Other work"');
    expect(await result).toMatchObject({ ok: false, failed: false, dropped: [p.id], why: expect.stringContaining("Other work") });
    expect(restartFn).not.toHaveBeenCalled();
    expect(restartRequests()).toEqual([]);
    expect(branchOf(b)).toBe("other");
  });

  describe("pulling turned off (d-0197): no fetch; the pull request is dropped, liveWait kept", () => {
    afterEach(() => {
      db.settings.autoPull.every = "hourly";
      vi.unstubAllEnvs();
    });
    const originMain = (b: string) => sh(b, "rev-parse", "refs/remotes/origin/main");

    it('Pull updates "never": the other request still restarts; origin/main is never fetched', async () => {
      db.settings.autoPull.every = "never";
      const { b, w } = repos();
      const known = originMain(b);
      const sha = change(w);
      sh(b, "update-ref", "refs/remotes/origin/main", known); // the push moved it (w shares b's refs): a fetch would again
      const p = task("paused", { pausedFor: "restart", liveWait: { sha, reason: "merged fix", at: "" } });
      const other = task("review");
      addRestartRequest(p.id, "merged fix", sha);
      addRestartRequest(other.id, "queue fix");
      const { restartFn, result } = run(b);
      expect(await result).toMatchObject({ ok: true, restart: "now", dropped: [p.id], detail: expect.stringContaining("Pulling updates is off") });
      expect(restartFn).toHaveBeenCalledTimes(1);
      expect(originMain(b)).toBe(known);
      expect(head(b)).not.toBe(sha);
      expect(restartRequests().map((x) => x.taskId)).toEqual([other.id]);
      expect(get(p).liveWait?.sha).toBe(sha);
      expect(rows(p).some((x) => x.startsWith("Pulling updates is off on this Dull"))).toBe(true);
    });

    it("DULL_AUTO_PULL=off, only a pull request: refused, nothing restarted; once the change is in the checkout it restarts", async () => {
      vi.stubEnv("DULL_AUTO_PULL", "off");
      const { b, w } = repos();
      const known = originMain(b);
      const sha = change(w);
      sh(b, "update-ref", "refs/remotes/origin/main", known); // the push moved it (w shares b's refs): a fetch would again
      const p = task("paused", { pausedFor: "restart", liveWait: { sha, reason: "merged fix", at: "" } });
      addRestartRequest(p.id, "merged fix", sha);
      const first = run(b);
      expect(await first.result).toMatchObject({ ok: false, failed: false, dropped: [p.id], why: expect.stringContaining("the owner has to update Dull") });
      expect(first.restartFn).not.toHaveBeenCalled();
      expect(originMain(b)).toBe(known);
      expect(restartRequests()).toEqual([]);
      sh(b, "pull", "-q", "--ff-only"); // the owner updates Dull
      addRestartRequest(p.id, "merged fix", sha);
      const second = run(b);
      expect(await second.result).toMatchObject({ ok: true, restart: "now", dropped: [] });
      expect(second.restartFn).toHaveBeenCalledTimes(1);
    });
  });
});

describe("a task waiting for its merged change stays paused for the restart (agent.ts)", () => {
  const liveWait = { sha: "f".repeat(40), reason: "merged fix", at: "" };

  it("releaseFromRestart and restartCalledOff leave it paused for the restart, with its held server lines", () => {
    const waits = task("paused", { pausedFor: "restart", liveWait, queuedMessages: ["held line"] });
    const plain = task("paused", { pausedFor: "restart" });
    releaseFromRestart([waits.id, plain.id]);
    expect(get(waits)).toMatchObject({ status: "paused", pausedFor: "restart", queuedMessages: ["held line"] });
    expect(get(plain).pausedFor).toBeUndefined();
    restartCalledOff("cancelled", []);
    expect(get(waits)).toMatchObject({ status: "paused", pausedFor: "restart" });
    expect(rows(waits)).not.toContain("The server restart was called off. Carrying on.");
  });

  it("a boot that doesn't meet it: it stays paused for the restart, with a row", () => {
    const waits = task("paused", { pausedFor: "restart", liveWait });
    recover(null);
    expect(get(waits)).toMatchObject({ status: "paused", pausedFor: "restart", liveWait });
    expect(rows(waits)).toContain("The server restarted without your merged change yet; waiting for the restart that brings it live.");
  });
});
