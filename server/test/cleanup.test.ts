// Task worktree cleanup (PRODUCT §20): which finish removes a worktree by itself, the done settle, and the follow-up note.
import { describe, expect, it } from "vitest";
import type { TaskWorktree } from "../../shared/types.ts";
import { removedNote, removedNoteDue, removesItself, sessionBusy, settleAction, settleDelay, settleMs, settleRetryMs, stopTrigger } from "../src/cleanup.ts";

const wt = (cleanup?: TaskWorktree["cleanup"]): TaskWorktree =>
  ({ path: "/r/.claude/worktrees/fix-x", folder: "/r/.claude/worktrees/fix-x/app", branch: "worktree-fix-x", base: "origin/main", ...(cleanup ? { cleanup } : {}) });
const idle = { busy: false, cleaning: false };

describe("which finish removes the worktree", () => {
  it("auto: done, Force stop, a cancel and a delete; ask or made before the rule: only a delete", () => {
    for (const trigger of ["done", "stopped", "cancelled", "deleted"] as const) expect(removesItself(wt("auto"), trigger)).toBe(true);
    for (const w of [wt("ask"), wt()]) {
      expect(removesItself(w, "deleted")).toBe(true);
      for (const trigger of ["done", "stopped", "cancelled"] as const) expect(removesItself(w, trigger)).toBe(false);
    }
    expect(removesItself(undefined, "deleted")).toBe(false);
  });
  it("a stop finishes the task when forced, or when it takes a started task out of the queue; a plain Stop is an interrupt", () => {
    expect(stopTrigger("running", true, true)).toBe("stopped");
    expect(stopTrigger("paused", true, true)).toBe("stopped");
    expect(stopTrigger("running", true, false)).toBeNull();
    expect(stopTrigger("waiting", true, false)).toBeNull();
    expect(stopTrigger("queued", true, false)).toBe("cancelled");
    expect(stopTrigger("queued", false, true)).toBeNull(); // never started: back to a draft, no worktree
  });
});

describe("the done settle", () => {
  it("removes a done task's auto worktree once nothing works; waits while something does; drops when no longer due", () => {
    expect(settleAction({ status: "done", worktreeAt: wt("auto") }, idle)).toBe("remove");
    expect(settleAction({ status: "done", worktreeAt: wt("auto") }, { ...idle, busy: true })).toBe("later");
    expect(settleAction({ status: "done", worktreeAt: wt("auto") }, { ...idle, cleaning: true })).toBe("drop");
    for (const status of ["running", "waiting", "paused", "review", "failed", "stopped"] as const)
      expect(settleAction({ status, worktreeAt: wt("auto") }, idle)).toBe("drop");
    expect(settleAction({ status: "done", worktreeAt: wt("ask") }, idle)).toBe("drop");
    expect(settleAction({ status: "done" }, idle)).toBe("drop");
  });
  it("counts a live session as busy during a turn, with background sub-agents, or with input no turn took yet", () => {
    const session = { turnActive: false, background: new Set<string>(), inputs: [] as unknown[] };
    expect(sessionBusy(undefined)).toBe(false);
    expect(sessionBusy(session)).toBe(false);
    expect(sessionBusy({ ...session, turnActive: true })).toBe(true);
    expect(sessionBusy({ ...session, background: new Set(["bg1"]) })).toBe(true);
    expect(sessionBusy({ ...session, inputs: [{ uuid: "u1", text: "one more thing" }] })).toBe(true);
  });
  it("lasts 12 h unless DULL_WORKTREE_SETTLE_MS says otherwise (0 included)", () => {
    const h12 = 12 * 60 * 60_000;
    expect(settleMs({})).toBe(h12);
    expect(settleMs({ DULL_WORKTREE_SETTLE_MS: "1500" })).toBe(1500);
    expect(settleMs({ DULL_WORKTREE_SETTLE_MS: "0" })).toBe(0);
    for (const v of ["", "soon", "-5"]) expect(settleMs({ DULL_WORKTREE_SETTLE_MS: v })).toBe(h12);
  });
  it("counts from the last finish, so a restart keeps the time left and an overdue one goes at once", () => {
    const h12 = 12 * 60 * 60_000;
    const done = Date.parse("2026-11-21T10:00:00Z");
    expect(settleDelay("2026-11-21T10:00:00Z", done + 60_000, h12)).toBe(h12 - 60_000);
    expect(settleDelay("2026-11-21T10:00:00Z", done + h12 + 5, h12)).toBe(0);
    expect(settleDelay(null, done, h12)).toBe(h12);
    expect(settleRetryMs(h12)).toBe(60_000);
    expect(settleRetryMs(500)).toBe(500);
  });
});

describe("the follow-up note after a removal", () => {
  const removed = { path: "/r/.claude/worktrees/fix-x", branch: "feature/fix-x", at: "2026-11-21T10:00:00.000Z" };
  it("is due once: after a removal, not yet told, and while no new worktree is there", () => {
    expect(removedNoteDue({ worktreeRemoved: removed })).toBe(true);
    expect(removedNoteDue({ worktreeRemoved: { ...removed, told: true } })).toBe(false);
    expect(removedNoteDue({ worktreeRemoved: removed, worktreeAt: wt("ask") })).toBe(false);
    expect(removedNoteDue({})).toBe(false);
  });
  it("names the worktree, its branch and the main checkout, and gives the new_worktree / ask / remove_worktree rule", () => {
    const note = removedNote(removed, "/r/app");
    expect(note).toMatch(/^Your worktree \.claude\/worktrees\/fix-x \(branch feature\/fix-x\) was removed when the task finished\. You are in the main checkout now: \/r\/app\./);
    expect(note).toContain("call mcp__dull__new_worktree first (base: a pushed branch to continue it, e.g. origin/feature/x)");
    expect(note).toContain("ask the owner with AskUserQuestion whether to remove it, and on yes call mcp__dull__remove_worktree.");
    expect(note).not.toContain("—");
  });
});
