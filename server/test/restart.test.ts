// Restarts delegated to the Dull agent: request bookkeeping, when a task is busy (background sub-agents too), when
// the server wakes it, what it is told, and the restart note's requesters (old single-id notes too).
import { afterEach, describe, expect, it } from "vitest";
import type { AgentInfo, PendingRequest, Task } from "../../shared/types.ts";
import {
  addRestartRequest, answeredCardNote, bootVerdict, bootWake, busyForRestart, cardsAfterBoot, checkoutMoving, clearRestartRequests, declinedCardNote, descendants,
  keepsFleetWait, liveMetText, noteTaskIds, openCardsNote, pulledRestart, restart, restartNote, restartPending, restartRequests, restartStatusText,
  setCheckoutMoving, setPulledRestart, supervised, waitForCheckout, wakeForRestart, withRequest, type RestartRequest,
} from "../src/restart.ts";
import { db, draftTask } from "../src/store.ts";

const AT = "2026-11-14T10:00:00.000Z";
const req = (taskId: string, reason = `change ${taskId}`): RestartRequest => ({ taskId, reason, at: AT });
const task = (id: string, status: Task["status"], extra: Partial<Task> = {}): Task => ({ ...draftTask(`Task ${id}`, "", null), id, status, ...extra });
const sub = (taskId: string, status: AgentInfo["status"]): AgentInfo =>
  ({ id: `sub:${taskId}:x`, taskId, role: "subagent", name: "coder", model: "opus", status, startedAt: AT });
const asking = { pending: [{ id: "p1", kind: "approval" } as Task["pending"][number]] };
const card = (id: string, extra: Partial<PendingRequest> = {}): PendingRequest => ({
  id, kind: "question", toolName: "AskUserQuestion", title: "", summary: "", input: {}, canAlwaysAllow: false, agentId: "task:a", createdAt: AT,
  questions: [{ question: "Which color?\nMore detail.", header: "Color", options: [{ label: "Red", description: "" }, { label: "Blue", description: "" }], multiSelect: false }],
  ...extra,
});
const subCard = card("q2", { agentId: "sub:a:s1", questions: [{ question: "Ship it?", header: "Ship", options: [], multiSelect: false }] });
const nameOf = (id: string) => (id === "sub:a:s1" ? "coder" : undefined);

describe("busyForRestart", () => {
  it("a working coordinator, or a task whose sub-agents still work while it waits", () => {
    expect(busyForRestart(task("a", "running"), [])).toBe(true);
    expect(busyForRestart(task("a", "review"), [])).toBe(false);
    // waiting on the owner: fine on its own, busy while a background sub-agent still works
    expect(busyForRestart(task("a", "waiting", asking), [])).toBe(false);
    expect(busyForRestart(task("a", "waiting", asking), [sub("a", "working")])).toBe(true);
    // waiting for another agent's reply: the same
    expect(busyForRestart(task("a", "running", { awaiting: ["dull"] }), [])).toBe(false);
    expect(busyForRestart(task("a", "running", { awaiting: ["dull"] }), [sub("a", "working")])).toBe(true);
    // a sub-agent waiting on the owner, done or asleep, or another task's: not busy
    for (const st of ["needs-you", "done", "asleep"] as const) expect(busyForRestart(task("a", "waiting", asking), [sub("a", st)])).toBe(false);
    expect(busyForRestart(task("a", "review"), [sub("b", "working")])).toBe(false);
    // paused (its turn ended with steps open, e.g. for this restart): holds nothing, so the restart can happen
    expect(busyForRestart(task("a", "paused", { pausedFor: "restart" }), [])).toBe(false);
  });
});

describe("descendants (POSIX restart cleanup over `ps -A -o pid=,ppid=`)", () => {
  const ps = ["    1     0", "  100     1", "  200   100", "  201   100", "  300   200", "  999     1", "  400   300", " junk", ""].join("\n");
  it("the whole tree below the root, children before grandchildren; not the root or its siblings", () => {
    expect(descendants(ps, 100)).toEqual([200, 201, 300, 400]);
    expect(descendants(ps, 300)).toEqual([400]);
    expect(descendants(ps, 400)).toEqual([]);
    expect(descendants("", 100)).toEqual([]);
  });
  it("survives a cycle in a racy snapshot", () => {
    expect(descendants("10 5\n5 10\n", 5)).toEqual([10]);
  });
  it("leaves out a skipped pid and everything below it, and still lists the rest of the tree", () => {
    expect(descendants(ps, 100, new Set([200]))).toEqual([201]);
    expect(descendants(ps, 1, new Set([300]))).toEqual([100, 999, 200, 201]);
    expect(descendants(ps, 1, new Set([100, 999]))).toEqual([]);
    expect(descendants(ps, 100, new Set([999, 12345]))).toEqual([200, 201, 300, 400]);
  });
});

describe("bootVerdict (the preflight's test boot answered)", () => {
  it("passes a clean boot, and fails one where an extension on disk didn't load", () => {
    const clean = "Task costs recomputed from their logs: 0 of 2 rose\nDull server on 127.0.0.1:4999 (it answers there: port check passed)\n";
    expect(bootVerdict("")).toBeNull();
    expect(bootVerdict(clean)).toBeNull();
    // the loader's own line (extensions.ts notLoadedLine), wherever it sits in the output and with Windows line ends
    expect(bootVerdict(`Extension hello not loaded: boom in init\r\n${clean}`)).toBe(
      "The new server boots without an extension found on disk:\nExtension hello not loaded: boom in init",
    );
    expect(bootVerdict(`${clean}Extension a not loaded: x\nExtension b-2 not loaded: y\n`)).toBe(
      "The new server boots without 2 extensions found on disk:\nExtension a not loaded: x\nExtension b-2 not loaded: y",
    );
    // only the line itself, at a line's start: not a mention of it
    expect(bootVerdict("note: Extension hello not loaded: x")).toBeNull();
    expect(bootVerdict("Extension hello loaded")).toBeNull();
  });
});

describe("withRequest", () => {
  it("one request per task: a repeat replaces the reason and keeps its place", () => {
    const list = withRequest(withRequest([], req("a")), req("b"));
    expect(list.map((r) => r.taskId)).toEqual(["a", "b"]);
    const again = withRequest(list, req("a", "new reason"));
    expect(again.map((r) => `${r.taskId}:${r.reason}`)).toEqual(["a:new reason", "b:change b"]);
  });
  it("a worktree task's repeat carries its merged commit (pull)", () => {
    const list = withRequest(withRequest([], req("a")), { ...req("w"), pull: "abc1234" });
    expect(withRequest(list, { ...req("w", "again"), pull: "def5678" })).toEqual([req("a"), { ...req("w", "again"), pull: "def5678" }]);
  });
});

describe("restartNote (what the boot reads)", () => {
  it("names the requesters and their reasons, leaves pull requests out (their liveWait wakes them), marks auto-pull's", () => {
    const asked = [req("a", "queue fix"), { ...req("w", "merged fix"), pull: "abc1234" }];
    expect(restartNote("queue fix", asked, AT)).toEqual({ reason: "queue fix", byTaskIds: ["a"], reasons: { a: "queue fix" }, at: AT });
    expect(restartNote("pulled 2 commits", asked, AT, "auto-pull")).toMatchObject({ byTaskIds: ["a"], by: "auto-pull" });
  });
});

describe("liveMetText (the Dull agent hears of met liveWaits)", () => {
  const woken = [{ num: 7, title: "Queue fix" }, { num: 12, title: "New tool" }];
  it("null with none woken; a row only after another restart; woken (a message) after auto-pull's", () => {
    expect(liveMetText([], true)).toBeNull();
    expect(liveMetText(woken, false)).toEqual({ row: 'The server now runs merged changes live: woken to verify d-0007 "Queue fix", d-0012 "New tool"', message: null });
    const pulled = liveMetText(woken.slice(0, 1), true)!;
    expect(pulled.row).toBe('Auto-pull\'s restart brought merged changes live: woken to verify d-0007 "Queue fix"');
    expect(pulled.message).toMatch(/^\[Dull\] Auto-pull's restart brought .*No action is needed unless the owner asks\.$/);
  });
});

describe("noteTaskIds", () => {
  it("reads byTaskIds, an old note's single byTaskId, and nothing from no note", () => {
    expect(noteTaskIds({ reason: "x", byTaskIds: ["a", "b"], at: AT })).toEqual(["a", "b"]);
    expect(noteTaskIds({ reason: "x", byTaskId: "a", at: AT })).toEqual(["a"]);
    expect(noteTaskIds({ reason: "from Settings", byTaskId: null, at: AT })).toEqual([]);
    expect(noteTaskIds({ reason: "from Settings", byTaskIds: [], at: AT })).toEqual([]);
    expect(noteTaskIds(null)).toEqual([]);
  });
});

describe("wakeForRestart", () => {
  it("only when requests are pending and the working count drops to zero", () => {
    expect(wakeForRestart(1, 0, 1)).toBe(true);
    expect(wakeForRestart(3, 0, 2)).toBe(true);
    expect(wakeForRestart(0, 0, 1)).toBe(false); // still zero: it was told already
    expect(wakeForRestart(2, 1, 1)).toBe(false); // still working
    expect(wakeForRestart(1, 0, 0)).toBe(false); // nothing pending
  });
});

describe("restartStatusText", () => {
  it("lists the requests and the working tasks, marking a requester still in its turn", () => {
    const tasks = [task("a", "running"), task("b", "running"), task("c", "done"), task("d", "waiting")];
    const text = restartStatusText([req("a", "queue fix"), req("c", "new tool")], tasks, []);
    expect(text).toContain('Restart requests pending (2):\n- "Task a" (task:a): queue fix\n- "Task c" (task:c): new tool');
    expect(text).toContain('Working now (2): "Task a" (task:a) (a requester, ending its turn), "Task b" (task:b)');
    expect(text).not.toContain("task:d)"); // waiting on the owner: not working
  });
  it("says so when no task is working", () => {
    expect(restartStatusText([req("c")], [task("c", "review")], [])).toMatch(/No task is working now\.$/);
  });
  it("counts a waiting task whose sub-agents still work, and says why", () => {
    const text = restartStatusText([req("c")], [task("c", "review"), task("d", "waiting", asking)], [sub("d", "working")]);
    expect(text).toContain('Working now (1): "Task d" (task:d) (its sub-agents are still working)');
  });
  it("names the tasks paused for the restart", () => {
    const text = restartStatusText([req("c")], [task("c", "paused", { pausedFor: "restart" }), task("p", "paused")], []);
    expect(text).toMatch(/No task is working now\.\nPaused for the restart \(woken after it\): "Task c" \(task:c\)$/);
  });
  it("marks a worktree task's merged commit (pull request)", () => {
    const text = restartStatusText([req("c", "queue fix"), { ...req("w", "merged fix"), pull: "abc1234" }], [task("c", "review"), task("w", "review")], []);
    expect(text).toContain('- "Task c" (task:c): queue fix\n- "Task w" (task:w): merged fix (merged; needs the checkout fast-forwarded to origin/main)');
  });
  it("lists a wait-only liveWait task apart: no reason to restart", () => {
    const liveWait = { sha: "abc1234", reason: "merged fix", at: AT };
    const text = restartStatusText([req("c")], [task("c", "paused", { pausedFor: "restart" }), task("w", "paused", { pausedFor: "restart", liveWait })], []);
    expect(text).toContain('Paused for the restart (woken after it): "Task c" (task:c)\nWaiting for their merged change to go live');
    expect(text).toMatch(/no reason to restart now\): "Task w" \(task:w\)$/);
  });
});

describe("bootWake (what recover does with each task)", () => {
  const note = { reason: "queue fix", byTaskIds: ["r"], reasons: { r: "the queue fix" }, at: AT };
  const started = { startedAt: AT };
  const wake = (id: string, status: Task["status"], n: typeof note | null, extra: Partial<Task> = started, again: "scripts" | "worktree" | false = false) =>
    bootWake(task(id, status, extra), n, again);
  it("running / waiting: resumed with a note, or scripts / worktree again when no session opened yet", () => {
    expect(wake("a", "running", note)).toEqual({ message: expect.stringContaining("The Dull server restarted (queue fix) while you were working"), row: "The server restarted (queue fix). Resuming." });
    expect(wake("a", "waiting", null)?.row).toBe("The server stopped while this was running. Resuming.");
    expect(wake("a", "running", null, started, "scripts")).toEqual({ message: null, row: "The server stopped while this was running. Running its scripts again." });
    expect(wake("a", "running", note, started, "worktree")).toEqual({ message: null, row: "The server restarted (queue fix). Creating its worktree again." });
    expect(wake("r", "running", note)?.message).toMatch(/^The server restarted with your change, and the new server answers on its port: the queue fix\. Verify it, then report\. You were still working/);
  });
  it("a requester whose turn ended is woken to verify; paused for the restart, it then carries on", () => {
    for (const s of ["review", "done", "failed", "queued", "paused"] as const)
      expect(wake("r", s, note), s).toEqual({ message: "The server restarted with your change, and the new server answers on its port: the queue fix. Verify it, then report.", row: "The server restarted with your change. Verifying it." });
    expect(wake("r", "paused", note, { ...started, pausedFor: "restart" })?.message).toBe("The server restarted with your change, and the new server answers on its port: the queue fix. Verify it, then carry on with your open steps.");
    expect(wake("r", "stopped", note)).toBeNull(); // the owner stopped it
    expect(wake("r", "paused", note, { ...started, pausedFor: "owner" })).toBeNull(); // or paused it (d-0133)
    expect(wake("r", "review", note, { startedAt: null })).toBeNull();
  });
  it("paused for the restart: carried on after any boot; a plain paused task waits for a message", () => {
    expect(wake("p", "paused", note, { ...started, pausedFor: "restart" })).toEqual({
      message: "The Dull server restarted (queue fix) while you were paused for it. Carry on where you left off.", row: "The server restarted. Carrying on.",
    });
    expect(wake("p", "paused", null, { ...started, pausedFor: "restart" })?.message).toBe("The Dull server restarted while you were paused for it. Carry on where you left off.");
    expect(wake("p", "paused", note)).toBeNull();
    expect(wake("p", "paused", null, { ...started, pausedFor: "owner" })).toBeNull(); // the owner's Pause waits for a message too
    for (const s of ["review", "done", "stopped", "draft"] as const) expect(wake("p", s, note), s).toBeNull();
  });
  it("a merged worktree change (Task.liveWait): woken to verify on the boot that meets it, else it stays paused for the restart", () => {
    const liveWait = { sha: "abc1234", reason: "the merged fix", at: AT };
    const verify = "The server restarted with your change, and the new server answers on its port: the merged fix.";
    // met (its commit is in the boot commit), on any boot: woken like a requester
    for (const n of [note, null]) expect(bootWake(task("w", "review", { ...started, liveWait }), n, false, true)).toEqual({
      message: `${verify} Verify it, then report.`, row: "The server restarted with your change. Verifying it.",
    });
    expect(bootWake(task("w", "paused", { ...started, liveWait, pausedFor: "restart" }), null, false, true)?.message).toBe(`${verify} Verify it, then carry on with your open steps.`);
    // unmet and paused for the restart: waits (never the plain carry-on), with or without a note
    for (const n of [note, null]) expect(bootWake(task("w", "paused", { ...started, liveWait, pausedFor: "restart" }), n, false, false)).toEqual({
      message: null, row: "The server restarted without your merged change yet; waiting for the restart that brings it live.", waits: true,
    });
    expect(bootWake(task("w", "review", { ...started, liveWait }), note, false, false)).toBeNull(); // unmet, turn ended: stays
  });
});

describe("keepsFleetWait (an integration wait across a boot)", () => {
  const note = { reason: "queue fix", byTaskIds: ["r"], at: AT };
  const waiting = (id: string, awaiting: string[], status: Task["status"] = "running") => task(id, status, { startedAt: AT, awaiting });
  it("a running task waiting only on fleet jobs keeps waiting", () => {
    expect(keepsFleetWait(waiting("a", ["acme:j-14", "acme:j-15"]), note, false)).toBe(true);
    expect(keepsFleetWait(waiting("a", ["acme:j-14"]), null, false)).toBe(true);
  });
  it("resumed instead: another agent's reply too, work cut off, the restart's requester, nothing awaited, not running", () => {
    expect(keepsFleetWait(waiting("a", ["acme:j-14", "task:b"]), note, false)).toBe(false);
    expect(keepsFleetWait(waiting("a", ["acme:j-14"]), note, true)).toBe(false);
    expect(keepsFleetWait(waiting("r", ["acme:j-14"]), note, false)).toBe(false);
    expect(keepsFleetWait(waiting("a", []), note, false)).toBe(false);
    expect(keepsFleetWait(waiting("a", ["acme:j-14"], "waiting"), note, false)).toBe(false);
  });
});

describe("question cards across a boot", () => {
  it("cardsAfterBoot keeps question cards, detached with their asker, and drops approvals and plans", () => {
    const plan = { ...card("p"), kind: "plan" } as PendingRequest;
    const approval = { ...card("ap"), kind: "approval" } as PendingRequest;
    expect(cardsAfterBoot([approval, card("q1"), plan, subCard])).toEqual([{ ...card("q1"), detached: true }, { ...subCard, detached: true }]);
  });
  it("a waiting task and a task paused for the restart are both woken, and keep their card", () => {
    for (const extra of [{ status: "waiting" }, { status: "paused", pausedFor: "restart" }] as const) {
      const t = task("a", extra.status, { startedAt: AT, ...extra, pending: [card("q1")] });
      expect(bootWake(t, null), extra.status).not.toBeNull();
      expect(cardsAfterBoot(t.pending)).toEqual([{ ...card("q1"), detached: true }]);
    }
  });
  it("a waiting task whose cards an earlier boot detached stays waiting; a requester is woken to verify; a live card still resumes", () => {
    const onCards = task("a", "waiting", { startedAt: AT, pending: cardsAfterBoot([card("q1")]) });
    expect(bootWake(onCards, null)).toBeNull();
    expect(bootWake(onCards, { reason: "x", byTaskIds: ["b"], at: AT })).toBeNull();
    expect(bootWake(onCards, { reason: "x", byTaskIds: ["a"], reasons: { a: "fix" }, at: AT })?.message).toMatch(/with your change, and the new server answers on its port: fix\. Verify it, then report\.$/);
    const mixed = task("a", "waiting", { startedAt: AT, pending: [...cardsAfterBoot([card("q1")]), card("q2")] });
    expect(bootWake(mixed, null)?.row).toMatch(/Resuming\.$/);
  });
  it("openCardsNote: null without detached cards; names each asker and says not to ask again", () => {
    expect(openCardsNote([], nameOf)).toBeNull();
    expect(openCardsNote([card("q1")], nameOf)).toBeNull();
    const text = openCardsNote(cardsAfterBoot([card("q1"), subCard]), nameOf)!;
    expect(text).toMatch(/^\[Dull\] Still open for the owner/);
    expect(text).toContain('- You asked "Which color?" (Color; options: Red, Blue)\n');
    expect(text).toContain('- Your sub-agent "coder" asked "Ship it?" (Ship). It stopped with the restart.');
    expect(text).toContain("Don't ask again: the answer comes to you as a message.");
  });
  it("answeredCardNote: each answer with its note, or the free-form reply; a sub-agent asker is named", () => {
    const two = card("q1", { questions: [...card("q1").questions!, { question: "Size?", header: "Size", options: [], multiSelect: false }] });
    const text = answeredCardNote(two, { answers: { "Which color?\nMore detail.": "Blue" }, annotations: { "Which color?\nMore detail.": { notes: "darker" } } });
    expect(text).toMatch(/^\[Dull\] The owner answered the question you asked before the server restart\./);
    expect(text).toContain('- "Which color?": Blue (note: darker)\n- "Size?": (no answer)\nCarry on with this answer. Don\'t ask again.');
    const free = answeredCardNote(card("q1"), { answers: { "Which color?\nMore detail.": "Red" }, response: "Green, actually" });
    expect(free).toContain('- "Which color?"\nTheir reply, in their own words: Green, actually');
    expect(free).not.toContain("Red");
    const sub = answeredCardNote(subCard, { answers: { "Ship it?": "Yes" } }, "coder");
    expect(sub).toContain('the question your sub-agent "coder" asked');
    expect(sub).toContain('- "Ship it?": Yes\n"coder" stopped with the restart: carry its work on with this answer.');
  });
  it("declinedCardNote: the question, the owner's note, and not to ask it again", () => {
    expect(declinedCardNote(card("q1"), "not now")).toBe(
      '[Dull] The owner declined to answer the question you asked before the server restart: "Which color?". Their note: not now\n' +
        "Carry on without it. Don't ask it again.",
    );
    expect(declinedCardNote(subCard, undefined, "coder")).toContain('your sub-agent "coder" asked before the server restart: "Ship it?".\n"coder" stopped');
  });
});

describe("restart requests", () => {
  it("are kept per task, drop a deleted task's request, and clear", () => {
    const a = task("ra", "running"), b = task("rb", "running");
    db.tasks.push(a, b);
    try {
      addRestartRequest("ra", "one");
      addRestartRequest("rb", "two");
      addRestartRequest("ra", "one again");
      expect(restartRequests().map((r) => `${r.taskId}:${r.reason}`)).toEqual(["ra:one again", "rb:two"]);
      db.tasks = db.tasks.filter((t) => t.id !== "rb");
      expect(restartRequests().map((r) => r.taskId)).toEqual(["ra"]);
      clearRestartRequests();
      expect(restartRequests()).toEqual([]);
    } finally {
      db.tasks = db.tasks.filter((t) => t !== a && t !== b);
      clearRestartRequests();
    }
  });
});

describe("the Dull agent's pulled restart", () => {
  it("is pending like a request, shows in the status text, and clears with the requests", () => {
    expect(pulledRestart()).toBeNull();
    expect(restartPending()).toBe(false);
    expect(restartStatusText([], [], [])).not.toContain("The Dull agent pulled");
    setPulledRestart("2 commits from origin/main");
    try {
      expect(pulledRestart()).toMatchObject({ reason: "2 commits from origin/main", at: expect.any(String) });
      expect(restartPending()).toBe(true);
      expect(restartStatusText([], [], [])).toContain("The Dull agent pulled 2 commits from origin/main: it restarts once no task is working.");
    } finally {
      clearRestartRequests();
    }
    expect(pulledRestart()).toBeNull();
    expect(restartPending()).toBe(false);
  });
  it("restartPending counts a coordinator's request alone too", () => {
    const a = task("pa", "running");
    db.tasks.push(a);
    try {
      addRestartRequest("pa", "one");
      expect(restartPending()).toBe(true);
      clearRestartRequests();
      expect(restartPending()).toBe(false);
    } finally {
      db.tasks = db.tasks.filter((t) => t !== a);
      clearRestartRequests();
    }
  });
});

describe("a merge fast-forward moving a checkout (mergeSync.ts)", () => {
  afterEach(() => setCheckoutMoving(null));
  const clearIn = (ms: number) => setTimeout(() => setCheckoutMoving(null), ms);

  it("waitForCheckout: null at once when nothing moves, null once it ends, the refusal text past the wait", async () => {
    expect(await waitForCheckout(0)).toBeNull();
    setCheckoutMoving("/work/repo");
    expect(checkoutMoving()).toBe("/work/repo");
    clearIn(100);
    expect(await waitForCheckout(5000)).toBeNull();
    setCheckoutMoving("/work/repo");
    expect(await waitForCheckout(300)).toBe("A merge fast-forward is still moving /work/repo; try again in a minute.");
  });

  it.skipIf(supervised)("restart waits for it and goes on (here to the unsupervised refusal), or refuses with the true text; a pull's own restart doesn't wait", async () => {
    setCheckoutMoving("/work/repo");
    clearIn(100);
    await expect(restart("x", 0, false, 5000)).rejects.toThrow(/wasn't started with bun start/);
    setCheckoutMoving("/work/repo");
    await expect(restart("x", 0, false, 300)).rejects.toThrow("A merge fast-forward is still moving /work/repo; try again in a minute.");
    await expect(restart("x", 0, true, 300)).rejects.toThrow(/wasn't started with bun start/);
  });
});
