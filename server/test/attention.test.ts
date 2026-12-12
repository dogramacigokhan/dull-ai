// Attention (owner, 2026-11-14: "Stop spamming me"): the settle re-check, push dedupe, one unread per turn.
// Pushover is stubbed (fetch) and the keys go to the temp secrets dir (vitest.config.ts).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PendingRequest, Task } from "../../shared/types.ts";
import { finishKind, ownerActed, ownerSaw, pushLine, schedulePush, SETTLE_MS, shouldPush, stillDue, turnUnread } from "../src/attention.ts";
import { setPushover } from "../src/notify.ts";
import { addRestartRequest, clearRestartRequests } from "../src/restart.ts";
import { db, draftTask, saveTask, updateTask } from "../src/store.ts";

const req: PendingRequest = {
  id: "req_1", kind: "approval", toolName: "Bash", title: "Claude wants to use Bash", summary: "npm test", input: {},
  canAlwaysAllow: false, agentId: "task:t1", createdAt: "2026-11-14T10:00:00.000Z",
};
const task = (status: Task["status"], extra: Partial<Task> = {}) => ({ status, pending: [] as PendingRequest[], ...extra });

describe("stillDue (the re-check when the settle time is over)", () => {
  it("needsYou: still waiting on the owner", () => {
    expect(stillDue(task("waiting", { pending: [req] }), "needsYou", false)).toBe(true);
    expect(stillDue(task("running"), "needsYou", false)).toBe(false); // answered or cancelled meanwhile
    expect(stillDue(task("waiting"), "needsYou", false)).toBe(false);
  });
  it("review: still in review, and not waiting for a restart it asked for (it is woken to verify)", () => {
    expect(stillDue(task("review"), "review", false)).toBe(true);
    expect(stillDue(task("review"), "review", true)).toBe(false);
    expect(stillDue(task("running"), "review", false)).toBe(false); // the follow-up turn after background sub-agents
  });
  it("paused: still paused for the owner (not for the restart, no request, no restart it asked for)", () => {
    expect(stillDue(task("paused"), "paused", false)).toBe(true);
    expect(stillDue(task("paused", { pausedFor: "restart" }), "paused", false)).toBe(false);
    expect(stillDue(task("paused", { pending: [req] }), "paused", false)).toBe(false);
    expect(stillDue(task("paused"), "paused", true)).toBe(false);
    expect(stillDue(task("running"), "paused", false)).toBe(false); // a message woke it meanwhile
  });
  it("done / failed: still in that status", () => {
    expect(stillDue(task("done"), "done", false)).toBe(true);
    expect(stillDue(task("running"), "done", false)).toBe(false);
    expect(stillDue(task("failed"), "failed", false)).toBe(true);
    expect(stillDue(task("review"), "failed", false)).toBe(false);
  });
});

describe("shouldPush (dedupe)", () => {
  it("skips a kind the owner was already told since they last acted", () => {
    expect(shouldPush(task("review"), "review", false)).toBe(true);
    expect(shouldPush(task("review", { told: { push: ["review"], unread: [] } }), "review", false)).toBe(false);
    expect(shouldPush(task("done", { told: { push: ["review"], unread: [] } }), "done", false)).toBe(true);
  });
});

describe("pushLine", () => {
  it("needsYou: the first request's title + summary; review/done: the last text; failed: the error", () => {
    const t = { pending: [req], lastText: "All green", error: "Boom" };
    expect(pushLine(t, "needsYou")).toBe("Claude wants to use Bash: npm test");
    expect(pushLine(t, "review")).toBe("All green");
    expect(pushLine(t, "failed")).toBe("Boom");
  });
});

describe("turnUnread (one Messages unread per coordinator turn at most)", () => {
  it("nothing when the turn said nothing", () => {
    expect(turnUnread({ ownerAsked: true, saidSomething: false, status: "review" })).toEqual({ bump: false });
  });
  it("a turn that answered the owner, whatever its status", () => {
    expect(turnUnread({ ownerAsked: true, saidSomething: true, status: "running" })).toEqual({ bump: true });
    expect(turnUnread({ ownerAsked: true, saidSomething: true, status: "review", told: { push: [], unread: ["review"] } }))
      .toEqual({ bump: true, kind: "review" });
  });
  it("a turn the owner didn't ask for: only the first time it finishes the task that way", () => {
    expect(turnUnread({ ownerAsked: false, saidSomething: true, status: "review" })).toEqual({ bump: true, kind: "review" });
    expect(turnUnread({ ownerAsked: false, saidSomething: true, status: "review", told: { push: ["review"], unread: ["review"] } })).toEqual({ bump: false });
    expect(turnUnread({ ownerAsked: false, saidSomething: true, status: "done", told: { push: [], unread: ["review"] } })).toEqual({ bump: true, kind: "done" });
    expect(turnUnread({ ownerAsked: false, saidSomething: true, status: "running" })).toEqual({ bump: false });
    expect(turnUnread({ ownerAsked: false, saidSomething: true, status: "waiting" })).toEqual({ bump: false });
    expect(turnUnread({ ownerAsked: false, saidSomething: true, status: "paused" })).toEqual({ bump: true, kind: "paused" });
    expect(turnUnread({ ownerAsked: false, saidSomething: true, status: "paused", told: { push: ["paused"], unread: ["paused"] } })).toEqual({ bump: false });
    expect(turnUnread({ ownerAsked: false, saidSomething: true, status: "paused", pausedFor: "restart" })).toEqual({ bump: false });
  });
});

describe("finishKind", () => {
  it("review, paused (for the owner), done and failed tell the owner; a pause for the server restart doesn't", () => {
    expect((["review", "paused", "done", "failed"] as const).map((status) => finishKind({ status }))).toEqual(["review", "paused", "done", "failed"]);
    expect(finishKind({ status: "paused", pausedFor: "restart" })).toBeUndefined();
    for (const s of ["running", "waiting", "queued", "stopped", "draft"] as const) expect(finishKind({ status: s }), s).toBeUndefined();
  });
});

describe("schedulePush (settle timer, fetch stubbed)", () => {
  const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => new Response("{\"status\":1}", { status: 200 }));
  const titles = () => fetchMock.mock.calls.map((c) => new URLSearchParams(c[1].body as URLSearchParams).get("title"));
  let t: Task;
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", fetchMock);
    fetchMock.mockClear();
    setPushover({ token: "atoken1234567890abcdefghijklmn", user: "uuser1234567890abcdefghijklmno" });
    db.settings.notifications = {
      provider: "pushover", configured: true, pushover: true, devices: [], publicUrl: "",
      events: { needsYou: "high", failed: "high", done: "normal", milestone: "off" },
    };
    t = saveTask(draftTask("Fix crash", "", null));
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    clearRestartRequests();
  });

  it("pushes once the state held for SETTLE_MS, then not again for that kind until the owner acts", () => {
    updateTask(t.id, (x) => { x.status = "review"; x.lastText = "All green"; });
    schedulePush(t.id, "review");
    expect(t.told).toEqual({ push: [], unread: [], due: "review" });
    vi.advanceTimersByTime(SETTLE_MS - 1);
    expect(fetchMock).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(titles()).toEqual(["Ready for review"]);
    expect(t.told).toEqual({ push: ["review"], unread: [] });
    schedulePush(t.id, "review"); // another turn ends in review (an agent's message): already told
    vi.advanceTimersByTime(SETTLE_MS);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    ownerActed(t.id);
    expect(t.told).toBeUndefined();
    updateTask(t.id, (x) => { x.status = "done"; });
    schedulePush(t.id, "done");
    vi.advanceTimersByTime(SETTLE_MS);
    expect(titles()).toEqual(["Ready for review", "Done"]);
  });

  it("drops a push whose state changed, one the owner acted on, and review while a restart is pending", () => {
    updateTask(t.id, (x) => { x.status = "review"; });
    schedulePush(t.id, "review");
    updateTask(t.id, (x) => { x.status = "running"; }); // the coordinator's follow-up turn started
    vi.advanceTimersByTime(SETTLE_MS);
    expect(t.told).toEqual({ push: [], unread: [] });

    updateTask(t.id, (x) => { x.status = "waiting"; x.pending = [req]; });
    schedulePush(t.id, "needsYou");
    ownerActed(t.id); // answered within the settle time
    vi.advanceTimersByTime(SETTLE_MS);

    updateTask(t.id, (x) => { x.status = "review"; x.pending = []; });
    addRestartRequest(t.id, "server changes");
    schedulePush(t.id, "review");
    vi.advanceTimersByTime(SETTLE_MS);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("paused for the owner: \"Paused: waiting for you\" once until the owner acts; a pause for the restart never pushes", () => {
    updateTask(t.id, (x) => { x.status = "paused"; x.pausedFor = "restart"; });
    schedulePush(t.id, "paused");
    vi.advanceTimersByTime(SETTLE_MS);
    expect(fetchMock).not.toHaveBeenCalled();

    updateTask(t.id, (x) => { delete x.pausedFor; x.lastText = "Your turn: create the app records"; });
    schedulePush(t.id, "paused");
    vi.advanceTimersByTime(SETTLE_MS);
    expect(titles()).toEqual(["Paused: waiting for you"]);
    schedulePush(t.id, "paused"); // an agent's message woke it and it paused again: already told
    vi.advanceTimersByTime(SETTLE_MS);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    ownerActed(t.id);
    schedulePush(t.id, "paused");
    ownerSaw(t.id); // read the thread within the settle time: told, no push
    vi.advanceTimersByTime(SETTLE_MS);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(t.told).toEqual({ push: ["paused"], unread: [] });
  });

  it("drops a settling review once the owner read the thread (told), but keeps a needsYou", () => {
    updateTask(t.id, (x) => { x.status = "review"; });
    schedulePush(t.id, "review");
    ownerSaw(t.id);
    vi.advanceTimersByTime(SETTLE_MS);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(t.told).toEqual({ push: ["review"], unread: [] });

    updateTask(t.id, (x) => { x.status = "waiting"; x.pending = [req]; });
    schedulePush(t.id, "needsYou");
    ownerSaw(t.id);
    vi.advanceTimersByTime(SETTLE_MS);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
