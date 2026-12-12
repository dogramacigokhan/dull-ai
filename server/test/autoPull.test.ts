// Auto-pull (autoPull.ts): when a fetch is due, what a pull needs after it, what to do with the branch, and the git
// helpers plus one tick against a real temp repo (bare origin + two clones).
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { NO_GIT_CONFIG } from "./gitEnv.ts";
import { afterAll, describe, expect, it, vi } from "vitest";
import { autoPullSettings, db } from "../src/store.ts";
import { isSelfProject } from "../src/seed.ts";
import { pullInProgress, restart, setPullInProgress } from "../src/restart.ts";
import {
  autoPullTick, branchState, builtFrom, errorLine, fastForward, fetchUpstream, inTheWay, oweFollowUps, pullAction, pullDue, pullFollowUps,
  startPassOpen, takeStartPass,
} from "../src/autoPull.ts";

const T = Date.parse("2026-11-21T12:00:00Z");
const ago = (ms: number) => new Date(T - ms).toISOString();

describe("pullDue", () => {
  it("never with never; at once with no check yet; else once the interval passed", () => {
    expect(pullDue("never", undefined, T)).toBe(false);
    expect(pullDue("hourly", undefined, T)).toBe(true);
    expect(pullDue("hourly", ago(59 * 60_000), T)).toBe(false);
    expect(pullDue("hourly", ago(60 * 60_000), T)).toBe(true);
    expect(pullDue("2h", ago(90 * 60_000), T)).toBe(false);
    expect(pullDue("12h", ago(11 * 3_600_000), T)).toBe(false);
    expect(pullDue("12h", ago(12 * 3_600_000), T)).toBe(true);
    expect(pullDue("daily", ago(23 * 3_600_000), T)).toBe(false);
    expect(pullDue("daily", ago(24 * 3_600_000), T)).toBe(true);
    expect(pullDue("hourly", ago(-3_600_000), T)).toBe(true); // the clock went back
  });
});

describe("pullFollowUps", () => {
  it("installs where a manifest changed, builds for web/shared, restarts for server/shared/scripts", () => {
    expect(pullFollowUps(["docs/PRODUCT.md", "README.md"])).toEqual({ installServer: false, installWeb: false, build: false, restart: false });
    expect(pullFollowUps(["web/src/App.tsx"])).toEqual({ installServer: false, installWeb: false, build: true, restart: false });
    expect(pullFollowUps(["shared/types.ts"])).toEqual({ installServer: false, installWeb: false, build: true, restart: true });
    expect(pullFollowUps(["server/bun.lock", "web/package.json"])).toEqual({ installServer: true, installWeb: true, build: true, restart: true });
    expect(pullFollowUps(["scripts/creds-guard.mjs"]).restart).toBe(true);
    expect(pullFollowUps(["runner/src/index.ts"]).restart).toBe(true);
    expect(pullFollowUps(["webby/x.ts", "server.md"]).restart).toBe(false);
  });

  it("also builds when web/ or shared/ changed since web/dist's build stamp; nothing else follows the stamp", () => {
    const docs = pullFollowUps(["docs/a.md"]);
    expect(pullFollowUps(["docs/a.md"], ["web/src/App.tsx"])).toEqual({ ...docs, build: true });
    expect(pullFollowUps(["docs/a.md"], ["shared/types.ts", "docs/b.md"])).toEqual({ ...docs, build: true });
    expect(pullFollowUps(["docs/a.md"], ["server/bun.lock", "web/package.json", "scripts/x.mjs"])).toEqual({ ...docs, build: true });
    expect(pullFollowUps(["docs/a.md"], ["docs/b.md", "webby/x.ts"])).toEqual(docs);
    expect(pullFollowUps(["docs/a.md"], [])).toEqual(docs);
    expect(pullFollowUps(["docs/a.md"], null)).toEqual(docs);
    expect(pullFollowUps(["web/src/App.tsx"], [])).toMatchObject({ build: true });
  });
});

describe("pullAction", () => {
  it("current when not behind; waits while busy; pulls when it fast-forwards; else hands over", () => {
    expect(pullAction({ behind: 0, ahead: 2, idle: true })).toBe("current");
    expect(pullAction({ behind: 3, ahead: 0, idle: false })).toBe("wait");
    expect(pullAction({ behind: 3, ahead: 0, idle: true })).toBe("pull");
    expect(pullAction({ behind: 3, ahead: 1, idle: true })).toBe("handover");
  });
});

describe("inTheWay", () => {
  it("is git's local changes / untracked files refusal, not a lock or a timeout", () => {
    expect(inTheWay("error: Your local changes to the following files would be overwritten by merge:\n\tserver/x.ts")).toBe(true);
    expect(inTheWay("error: The following untracked working tree files would be overwritten by merge:\n\tdocs/b.md")).toBe(true);
    expect(inTheWay("fatal: Unable to create '/r/.git/index.lock': File exists.")).toBe(false);
    expect(inTheWay("\nTimed out after 120 s")).toBe(false);
  });
});

describe("errorLine", () => {
  it("is git's fatal/error line, or the rejected ref of a fetch (not its From line), else the first line", () => {
    expect(errorLine("From .\n ! [rejected] origin/main -> main  (non-fast-forward)")).toBe("! [rejected] origin/main -> main (non-fast-forward)");
    expect(errorLine("hint: x\nfatal: refusing to fetch into branch 'refs/heads/main'")).toBe("fatal: refusing to fetch into branch 'refs/heads/main'");
    expect(errorLine("Timed out after 120 s")).toBe("Timed out after 120 s");
  });
});

describe("restart", () => {
  it("is refused while auto-pull pulls, except auto-pull's own", async () => {
    setPullInProgress(true);
    try {
      await expect(restart("x", 0)).rejects.toThrow(/^Auto-pull is pulling/);
      await expect(restart("x", 0, true)).rejects.toThrow(/bun start/); // past the pull check (tests aren't supervised)
    } finally {
      setPullInProgress(false);
    }
  });
});

describe("autoPullSettings", () => {
  it("defaults to hourly and keeps valid server-written fields", () => {
    expect(autoPullSettings(undefined)).toEqual({ every: "hourly" });
    const last = { at: "2026-11-21T10:00:00Z", kind: "pulled", text: "Pulled 1 commit" };
    expect(autoPullSettings({ every: "daily", lastCheckAt: "2026-11-21T10:00:00Z", last, handedOver: "abc" }))
      .toEqual({ every: "daily", lastCheckAt: "2026-11-21T10:00:00Z", last, handedOver: "abc" });
    expect(autoPullSettings({ every: "weekly", last: { ...last, kind: "odd" }, handedOver: 3, owed: { failedAt: "b" } })).toEqual({ every: "hourly" });
    expect(autoPullSettings({ owed: { from: "a", failedAt: "b" } }).owed).toEqual({ from: "a", failedAt: "b" });
    expect(autoPullSettings({ owed: { from: "a", failedAt: 1 } }).owed).toEqual({ from: "a" });
  });
});

describe("git (temp repos)", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dull-autopull-"));
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));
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
  /** A bare origin with one commit (server/x.ts, docs/a.md), `a` that pushes to it and `b` that pulls. */
  const repos = (name: string) => {
    const root = path.join(dir, name), a = path.join(root, "a"), b = path.join(root, "b");
    fs.mkdirSync(root);
    sh(root, "init", "-q", "--bare", "origin.git");
    sh(path.join(root, "origin.git"), "symbolic-ref", "HEAD", "refs/heads/main");
    sh(root, "clone", "-q", "origin.git", "a");
    sh(a, "symbolic-ref", "HEAD", "refs/heads/main");
    commit(a, { "server/x.ts": "1", "docs/a.md": "1" }, false);
    sh(a, "push", "-q", "-u", "origin", "main");
    sh(root, "clone", "-q", "origin.git", "b");
    return { a, b };
  };
  const hooks = () => ({ wake: vi.fn(), note: vi.fn(), pumpQueue: vi.fn() });

  it("fast-forwards, fails on local changes in the way, counts a diverged branch, and a tick pulls then hands over once", async () => {
    const { a, b } = repos("first");

    const up = commit(a, { "server/x.ts": "2", "web/package.json": "{}" });
    expect(await fetchUpstream(b)).toBeNull();
    expect(await branchState(b)).toEqual({ ok: true, branch: "main", upstream: "origin/main", upstreamSha: up, ahead: 0, behind: 1 });
    const ff = await fastForward(b);
    expect(ff).toMatchObject({ ok: true, to: up, commits: 1 });
    expect(ff.ok && ff.changed.sort()).toEqual(["server/x.ts", "web/package.json"]);

    commit(a, { "server/x.ts": "3" });
    write(b, "server/x.ts", "local edit");
    await fetchUpstream(b);
    const refused = await fastForward(b);
    expect(refused.ok).toBe(false);
    expect(!refused.ok && refused.output).toMatch(/server\/x\.ts/);
    expect(!refused.ok && inTheWay(refused.output)).toBe(true);
    sh(b, "checkout", "--", "server/x.ts");
    expect(await fastForward(b)).toMatchObject({ ok: true, commits: 1 });

    // A tick: a docs-only update pulls with no install, build or restart, and lets held starts go.
    const up2 = commit(a, { "docs/a.md": "2" });
    const h = hooks();
    db.settings.autoPull = { every: "hourly" };
    await autoPullTick(h, b);
    expect(sh(b, "rev-parse", "HEAD")).toBe(up2);
    expect(db.settings.autoPull.last).toMatchObject({ kind: "pulled" });
    expect(db.settings.autoPull.last?.text).toMatch(/^Pulled 1 commit .*; nothing to rebuild$/);
    expect(db.settings.autoPull.lastCheckAt).toBeTruthy();
    expect(h.note).toHaveBeenCalledTimes(1);
    expect(h.pumpQueue).toHaveBeenCalledTimes(1);
    expect(h.wake).not.toHaveBeenCalled();
    expect(pullInProgress()).toBe(false);

    // Diverged: handed to the Dull agent once per upstream commit.
    commit(b, { "docs/b.md": "local" }, false);
    const up3 = commit(a, { "docs/a.md": "3" });
    await fetchUpstream(b);
    expect(await branchState(b)).toMatchObject({ ahead: 1, behind: 1, upstreamSha: up3 });
    await autoPullTick(h, b);
    await autoPullTick(h, b);
    expect(h.wake).toHaveBeenCalledTimes(1);
    expect(h.wake.mock.calls[0][0]).toBe("Auto-pull: main can't fast-forward to origin/main");
    expect(h.wake.mock.calls[0][1]).toMatch(/^\[Dull\] Auto-pull:[\s\S]*1 local commit not on origin, 1 new commit on origin\/main[\s\S]*start: true/);
    expect(db.settings.autoPull).toMatchObject({ handedOver: up3, last: { kind: "handed-over" } });

    sh(b, "checkout", "-q", "--detach");
    expect(await branchState(b)).toEqual({ ok: false, reason: "HEAD is detached (no branch checked out)" });
    takeStartPass(db.projects.find(isSelfProject)!.id);
  }, 60_000);

  it("retries a passing ff failure, hands over files in the way with a start pass, and keeps owed follow-ups' status", async () => {
    const { a, b } = repos("second");
    const self = db.projects.find(isSelfProject)!.id;
    const h = hooks();
    const start = sh(b, "rev-parse", "HEAD");

    // A lock: failed, tried again next tick, not handed over.
    const up = commit(a, { "docs/new.md": "1" });
    db.settings.autoPull = { every: "hourly" };
    const lock = path.join(b, ".git", "index.lock");
    fs.writeFileSync(lock, "");
    await autoPullTick(h, b);
    expect(db.settings.autoPull.last).toMatchObject({ kind: "failed", text: expect.stringMatching(/^Couldn't fast-forward .*index\.lock/) });
    expect(db.settings.autoPull.handedOver).toBeUndefined();
    expect(h.wake).not.toHaveBeenCalled();
    expect(pullInProgress()).toBe(false);
    fs.rmSync(lock);

    // An untracked file in the way: handed over, and create_task may start one task on the Dull project.
    write(b, "docs/new.md", "mine");
    await autoPullTick(h, b);
    expect(db.settings.autoPull).toMatchObject({ handedOver: up, last: { kind: "handed-over" } });
    expect(h.wake.mock.calls[0][1]).toMatch(/untracked working tree files would be overwritten/);
    expect(startPassOpen(self)).toBe(true);
    expect(startPassOpen("p_other")).toBe(false);
    expect(startPassOpen(undefined)).toBe(false);
    takeStartPass(self);
    expect(startPassOpen(self)).toBe(false);
    fs.rmSync(path.join(b, "docs/new.md"));
    db.settings.autoPull = { every: "hourly", lastCheckAt: new Date().toISOString() };
    await autoPullTick(h, b);
    expect(sh(b, "rev-parse", "HEAD")).toBe(up);
    expect(db.settings.autoPull.owed).toBeUndefined();

    // Owed after a failure: neither retried nor hidden by "current" between fetches; retried at the next fetch.
    const failed = { at: new Date().toISOString(), kind: "failed" as const, text: "Pulled 1 commit but the web build failed" };
    db.settings.autoPull = { every: "hourly", lastCheckAt: new Date().toISOString(), owed: { from: start, failedAt: up }, last: failed };
    await autoPullTick(h, b);
    expect(db.settings.autoPull).toMatchObject({ owed: { from: start, failedAt: up }, last: failed });
    db.settings.autoPull = { ...db.settings.autoPull, lastCheckAt: undefined };
    h.pumpQueue.mockClear();
    await autoPullTick(h, b);
    expect(db.settings.autoPull.owed).toBeUndefined();
    expect(db.settings.autoPull.last?.text).toBe(`Pulled 1 commit (${start.slice(0, 7)} → ${up.slice(0, 7)}); nothing to rebuild`);
    expect(h.pumpQueue).toHaveBeenCalledTimes(1);
    expect(h.wake).toHaveBeenCalledTimes(1);
  }, 60_000);

  it("builds after a merged task branch that changed web/ when web/dist's stamp is older, not when it is current or missing", async () => {
    const { a, b } = repos("stamp");
    const self = db.projects.find(isSelfProject)!.id;
    const h = hooks();
    const stamped = sh(b, "rev-parse", "HEAD");
    // A task works in b on its branch, changes web/ and never builds; its PR merges on origin; b switches to main (mergeSync).
    sh(b, "switch", "-q", "-c", "task");
    const from = commit(b, { "web/src/App.tsx": "Auto", "web/package.json": '{ "scripts": { "build": "exit 3" } }' }, false);
    sh(b, "push", "-q", "-u", "origin", "task");
    sh(a, "fetch", "-q");
    sh(a, "merge", "-q", "--no-ff", "-m", "Merge task", "origin/task");
    sh(a, "push", "-q");
    sh(b, "fetch", "-q");
    sh(b, "switch", "-q", "main");
    sh(b, "merge", "-q", "--ff-only", "origin/main");
    const head = sh(b, "rev-parse", "HEAD");
    const stamp = (sha: string) => write(b, "web/dist/.built-from", `${sha}\n`);
    const owe = async () => {
      db.settings.autoPull = { every: "hourly", lastCheckAt: new Date().toISOString() };
      await oweFollowUps(from, b);
      await autoPullTick(h, b);
    };
    const pulled = `Pulled 1 commit (${from.slice(0, 7)} → ${head.slice(0, 7)})`;

    // No stamp, an unreadable one, or one git doesn't know: from..HEAD alone (no web change there).
    for (const junk of [null, "not a commit", "0".repeat(40)]) {
      if (junk === null) expect(builtFrom(b)).toBeNull();
      else stamp(junk);
      await owe();
      expect(db.settings.autoPull.owed).toBeUndefined();
      expect(db.settings.autoPull.last).toMatchObject({ kind: "pulled", text: `${pulled}; nothing to rebuild` });
    }
    // Built from HEAD: nothing to rebuild.
    stamp(head);
    expect(builtFrom(b)).toBe(head);
    await owe();
    expect(db.settings.autoPull.last?.text).toBe(`${pulled}; nothing to rebuild`);
    expect(h.wake).not.toHaveBeenCalled();
    // Built before the web change: the build runs (this repo's build script fails, which shows it ran).
    stamp(stamped);
    await owe();
    expect(db.settings.autoPull).toMatchObject({ owed: { from, failedAt: head }, last: { kind: "failed", text: `${pulled} but the web build failed` } });
    expect(h.wake).toHaveBeenCalledTimes(1);
    takeStartPass(self);
  }, 60_000);
});
