// "May this task run now?": exclusive projects + Settings.maxParallel (tasks *working* at once), and which queued task starts next.
import { describe, expect, it } from "vitest";
import type { PendingRequest, Project, Task, TaskStatus } from "../../shared/types.ts";
import {
  blockedOnOwner, blockerFor, dullCheckoutHolder, holdsDullQueue, isWorking, nextQueued, queuedDetail, type PlanGateFn, type GateFn,
} from "../src/queue.ts";
import { whenText } from "../src/util.ts";

const AT = "2026-11-13T14:00:00.000Z";
const project = (id: string, exclusive = false): Project => ({ id, name: id, path: `D:/Projects/${id}`, kind: "web", description: "", exclusive, createdAt: AT });
const task = (id: string, projectId: string, status: TaskStatus, updatedAt = AT, extra: Partial<Task> = {}): Task => ({
  id, num: 1, title: `Task ${id}`, description: "", projectId, folder: null, routine: null, status, permissionMode: "default", model: null, effort: null,
  sessionId: null, steps: [], reports: [], etaAt: null, pending: [], suggestions: [], routineSuggestion: null, optimization: null,
  lastText: "", error: null, costUsd: 0, turns: 0, queuedMessages: [], createdAt: AT, updatedAt, startedAt: null, finishedAt: null, ...extra,
});
const ask = { id: "req_1", kind: "approval", toolName: "Bash", title: "", summary: "", input: {}, canAlwaysAllow: false, createdAt: AT } as PendingRequest;
const onMac = (p: Project): Project => ({ ...p, machinePaths: { m_mac: `/Users/me/Projects/${p.id}` } });
const projects = [onMac(project("unity", true)), project("web"), project("app"), onMac({ ...project("mac"), path: "" }), onMac({ ...project("mac2"), path: "" })];
/** A task that runs on the Mac (Task.machineId). */
const macTask = (id: string, projectId: string, status: TaskStatus, updatedAt = AT) => task(id, projectId, status, updatedAt, { machineId: "m_mac" });
/** The Mac is offline; everything else can take work. */
const macOffline: GateFn = (id) => (id === "m_mac" ? { name: "Mac", why: "offline" } : null);

describe("isWorking", () => {
  it("running without a pending request or an awaited reply; everything else holds no slot", () => {
    expect(isWorking(task("a", "web", "running"))).toBe(true);
    expect(isWorking(task("a", "web", "waiting", AT, { pending: [ask] }))).toBe(false);
    expect(isWorking(task("a", "web", "running", AT, { pending: [ask] }))).toBe(false); // a background sub-agent asks
    expect(isWorking(task("a", "web", "running", AT, { awaiting: ["task:b"] }))).toBe(false);
    for (const s of ["paused", "review", "stopped", "queued", "draft", "done", "failed"] as TaskStatus[]) expect(isWorking(task("a", "web", s))).toBe(false);
  });
  it("a detached question card (kept across a restart) blocks nothing; another open request still does", () => {
    const card = { ...ask, id: "req_2", kind: "question", detached: true } as PendingRequest;
    expect(blockedOnOwner({ pending: [card] })).toBe(false);
    expect(blockedOnOwner({ pending: [card, ask] })).toBe(true);
    expect(isWorking(task("a", "web", "running", AT, { pending: [card] }))).toBe(true);
    expect(isWorking(task("a", "web", "running", AT, { pending: [card, ask] }))).toBe(false);
  });
});

describe("blockerFor", () => {
  it("runs when nothing else is active", () => {
    const t = task("a", "web", "draft");
    expect(blockerFor(t, [t], projects, 3)).toBeNull();
  });
  it("an exclusive project holds one running or waiting task; paused / review / done don't count", () => {
    const busy = task("b", "unity", "waiting");
    const t = task("a", "unity", "draft");
    expect(blockerFor(t, [t, busy], projects, 0)).toEqual({ kind: "project", task: busy });
    expect(blockerFor(t, [t, task("p", "unity", "paused"), task("c", "unity", "review"), task("d", "unity", "done")], projects, 0)).toBeNull();
  });
  it("a non-exclusive project runs beside its own tasks until the limit", () => {
    const t = task("a", "web", "draft");
    expect(blockerFor(t, [t, task("b", "web", "running")], projects, 3)).toBeNull();
  });
  it("the limit counts working tasks of every project, not the task itself", () => {
    const tasks = [task("b", "web", "running"), task("c", "app", "running"), task("d", "unity", "running"), task("e", "web", "queued")];
    expect(blockerFor(task("a", "app", "draft"), tasks, projects, 3)).toEqual({ kind: "limit", working: 3, max: 3 });
    expect(blockerFor(task("a", "app", "draft"), tasks, projects, 4)).toBeNull();
    expect(blockerFor(tasks[0]!, tasks, projects, 3)).toBeNull(); // a working task re-checking itself: 2 others
  });
  it("needs-you and waiting-for-reply tasks don't hold a slot (no deadlock)", () => {
    const tasks = [task("b", "web", "waiting", AT, { pending: [ask] }), task("c", "app", "running", AT, { awaiting: ["task:b"] })];
    expect(blockerFor(task("a", "app", "draft"), tasks, projects, 1)).toBeNull();
  });
  it("a message to a started task bypasses the limit; only its exclusive project holds it", () => {
    const tasks = [task("b", "web", "running"), task("c", "app", "running")];
    expect(blockerFor(task("a", "app", "review"), tasks, projects, 1, "message")).toBeNull();
    expect(blockerFor(task("a", "app", "review"), tasks, projects, 1, "start")?.kind).toBe("limit");
    const unity = [task("u", "unity", "running")];
    expect(blockerFor(task("a", "unity", "review"), unity, projects, 0, "message")).toEqual({ kind: "project", task: unity[0] });
  });
  it("0 = no limit; the exclusive rule still applies", () => {
    const tasks = Array.from({ length: 10 }, (_, i) => task(`r${i}`, "web", "running"));
    expect(blockerFor(task("a", "app", "draft"), tasks, projects, 0)).toBeNull();
    expect(blockerFor(task("a", "unity", "draft"), [...tasks, task("u", "unity", "running")], projects, 0)?.kind).toBe("project");
  });
  it("a pending server restart holds starts (also with no limit); messages to started tasks still go through", () => {
    const t = task("a", "app", "draft");
    expect(blockerFor(t, [t], projects, 0, "start", true)).toEqual({ kind: "restart" });
    expect(blockerFor(t, [t], projects, 3, "start", true)).toEqual({ kind: "restart" });
    expect(blockerFor(task("a", "app", "review"), [], projects, 1, "message", true)).toBeNull();
    const unity = [task("u", "unity", "running")];
    expect(blockerFor(task("a", "unity", "draft"), unity, projects, 0, "start", true)?.kind).toBe("project"); // the project still names its holder
  });
});

describe("machines", () => {
  it("a machine that can't take work holds starts and messages; this PC's tasks don't wait for it", () => {
    const t = macTask("a", "mac", "draft");
    expect(blockerFor(t, [t], projects, 3, "start", false, macOffline)).toEqual({ kind: "machine", machine: { name: "Mac", why: "offline" } });
    expect(blockerFor(macTask("a", "mac", "review"), [], projects, 3, "message", false, macOffline)?.kind).toBe("machine");
    expect(blockerFor(task("a", "web", "draft"), [], projects, 3, "start", false, macOffline)).toBeNull();
    expect(blockerFor(t, [t], projects, 3, "start", false, () => null)).toBeNull();
  });
  it("the task's machine decides, not the project: a project on both computers runs on this PC while the Mac is offline", () => {
    expect(blockerFor(task("a", "unity", "draft"), [], projects, 3, "start", false, macOffline)).toBeNull();
    expect(blockerFor(macTask("a", "unity", "draft"), [], projects, 3, "start", false, macOffline)?.kind).toBe("machine");
  });
  it("an exclusive project is held per computer", () => {
    const pcBusy = task("b", "unity", "running");
    expect(blockerFor(macTask("a", "unity", "draft"), [pcBusy], projects, 0)).toBeNull(); // another computer, its own Editor
    expect(blockerFor(task("a", "unity", "draft"), [pcBusy], projects, 0)).toEqual({ kind: "project", task: pcBusy });
    const macBusy = macTask("c", "unity", "waiting");
    expect(blockerFor(macTask("a", "unity", "draft"), [macBusy], projects, 0)).toEqual({ kind: "project", task: macBusy });
  });
  it("tasks working at once count per machine", () => {
    const pc = [task("b", "web", "running"), task("c", "app", "running")];
    expect(blockerFor(macTask("a", "mac", "draft"), pc, projects, 2)).toBeNull(); // the PC is full, the Mac isn't
    expect(blockerFor(task("a", "app", "draft"), pc, projects, 2)?.kind).toBe("limit");
    const mac = [macTask("m1", "mac", "running"), macTask("m2", "unity", "running")];
    expect(blockerFor(macTask("a", "mac2", "draft"), mac, projects, 2)).toEqual({ kind: "limit", working: 2, max: 2 });
    expect(blockerFor(task("a", "unity", "draft"), mac, projects, 2)).toBeNull(); // same project, this PC: its own slots
  });
  it("nextQueued skips a task whose machine is offline", () => {
    const tasks = [macTask("q1", "mac", "queued", "2026-11-13T14:01:00.000Z"), task("q2", "web", "queued", "2026-11-13T14:02:00.000Z")];
    expect(nextQueued(tasks, projects, 3, false, macOffline)?.id).toBe("q2");
    expect(nextQueued(tasks, projects, 3)?.id).toBe("q1");
  });
});

describe("an extension's plan gate", () => {
  const wait = { loginKey: "k1", name: "Ext", resetsAt: "2026-11-13T17:00:00.000Z", checkEveryMs: 60_000 };
  /** Task "a" waits at the extension's gate; every other task may run. */
  const holdsA: PlanGateFn = (t) => (t.id === "a" ? wait : null);
  it("its wait holds starts and messages (also past the limit and a restart); other tasks don't wait for it", () => {
    expect(blockerFor(task("a", "web", "draft"), [], projects, 0, "start", false, undefined, undefined, holdsA)).toEqual({ kind: "plan", ...wait });
    expect(blockerFor(task("a", "web", "review"), [], projects, 0, "message", false, undefined, undefined, holdsA)).toEqual({ kind: "plan", ...wait });
    expect(blockerFor(task("a", "web", "draft"), [], projects, 0, "start", true, undefined, undefined, holdsA)?.kind).toBe("plan");
    expect(blockerFor(task("b", "web", "draft"), [], projects, 0, "start", false, undefined, undefined, holdsA)).toBeNull();
  });
  it("its machine and its exclusive project come first", () => {
    const gate: PlanGateFn = () => wait;
    expect(blockerFor(macTask("a", "mac", "draft"), [], projects, 0, "start", false, macOffline, undefined, gate)?.kind).toBe("machine");
    expect(blockerFor(task("a", "unity", "draft"), [task("u", "unity", "running")], projects, 0, "start", false, undefined, undefined, gate)?.kind).toBe("project");
  });
  it("nextQueued skips a task the gate holds", () => {
    const tasks = [task("a", "web", "queued", "2026-11-13T10:00:00.000Z"), task("b", "app", "queued", "2026-11-13T11:00:00.000Z")];
    expect(nextQueued(tasks, projects, 3, false, undefined, undefined, holdsA)?.id).toBe("b");
    expect(nextQueued(tasks, projects, 3)?.id).toBe("a");
  });
});

describe("nextQueued", () => {
  it("picks the oldest queued task that may run, skipping one whose exclusive project is busy", () => {
    const tasks = [
      task("u1", "unity", "running"),
      task("u2", "unity", "queued", "2026-11-13T14:01:00.000Z"),
      task("w1", "web", "queued", "2026-11-13T14:03:00.000Z"),
      task("a1", "app", "queued", "2026-11-13T14:02:00.000Z"),
    ];
    expect(nextQueued(tasks, projects, 3)?.id).toBe("a1");
  });
  it("nothing when the limit is reached; a task that turns needs-you frees its slot", () => {
    const tasks = [task("b", "web", "running"), task("c", "app", "running"), task("q", "web", "queued")];
    expect(nextQueued(tasks, projects, 2)).toBeNull();
    expect(nextQueued(tasks, projects, 3)?.id).toBe("q");
    tasks[1] = task("c", "app", "waiting", AT, { pending: [ask] });
    expect(nextQueued(tasks, projects, 2)?.id).toBe("q");
  });
  it("nothing starts while a server restart is pending", () => {
    const tasks = [task("q", "web", "queued")];
    expect(nextQueued(tasks, projects, 0, true)).toBeNull();
    expect(nextQueued(tasks, projects, 0)?.id).toBe("q");
  });
  it("a held task (a migration's notes still on their way) waits, also for a message; the next one starts", () => {
    const tasks = [task("m", "web", "queued", "2026-11-13T14:01:00.000Z"), task("q", "app", "queued", "2026-11-13T14:02:00.000Z")];
    const held = (t: Task) => (t.id === "m" ? { kind: "notes" as const, from: "Mac" } : null);
    expect(nextQueued(tasks, projects, 0, false, undefined, undefined, undefined, null, held)?.id).toBe("q");
    expect(blockerFor(tasks[0], tasks, projects, 0, "message", false, undefined, undefined, undefined, null, held)).toEqual({ kind: "notes", from: "Mac" });
    expect(queuedDetail({ kind: "notes", from: "Mac" }, "web")).toBe("Bringing its notes over from Mac.");
  });
});

describe("Dull's queue (tasks that started by themselves)", () => {
  const dull = [...projects, onMac(project("dull"))];
  const auto = (id: string, joined: string, status: TaskStatus = "queued", extra: Partial<Task> = {}) =>
    task(id, "dull", status, AT, { autoQueuedAt: `2026-11-13T14:0${joined}:00.000Z`, ...extra });
  it("waits behind any active task of its project on its computer, though the project isn't exclusive", () => {
    const busy = task("m", "dull", "running");
    const a = auto("a", "1");
    expect(blockerFor(a, [busy, a], dull, 0)).toEqual({ kind: "project", task: busy });
    expect(blockerFor(a, [task("m", "dull", "paused"), a], dull, 0)).toBeNull();
    expect(blockerFor(a, [task("w", "web", "running"), a], dull, 0)).toBeNull();
  });
  it("first in, first out: the one that joined earlier goes first, whatever their updatedAt", () => {
    const first = auto("a1", "1", "queued", { updatedAt: "2026-11-13T14:09:00.000Z" });
    const second = auto("a2", "2", "queued", { updatedAt: "2026-11-13T14:00:00.000Z" });
    const third = auto("a3", "3");
    const tasks = [first, second, third];
    expect(blockerFor(second, tasks, dull, 0)).toEqual({ kind: "line", task: first });
    expect(blockerFor(third, tasks, dull, 0)).toEqual({ kind: "line", task: second }); // names the one right ahead
    expect(blockerFor(first, tasks, dull, 0)).toBeNull();
    expect(nextQueued(tasks, dull, 0)?.id).toBe("a1");
    const begun = [{ ...first, status: "running" as const, startedAt: AT }, second, third];
    expect(nextQueued(begun, dull, 0)).toBeNull(); // a2 waits for a1 to finish
    expect(nextQueued([{ ...first, status: "review" as const, startedAt: AT }, second, third], dull, 0)?.id).toBe("a2");
  });
  it("an earlier one waiting for its own start time or task doesn't hold the line", () => {
    const later = auto("a2", "2");
    expect(blockerFor(later, [auto("a1", "1", "queued", { startAt: "2026-11-13T18:00:00.000Z" }), later], dull, 0, "start", false, undefined, Date.parse(AT))).toBeNull();
    expect(blockerFor(later, [auto("a1", "1", "queued", { startAfter: "x" }), task("x", "web", "running"), later], dull, 0)).toBeNull();
  });
  it("manual starts and other computers aren't held", () => {
    const a1 = auto("a1", "1");
    const manual = task("m", "dull", "queued");
    expect(blockerFor(manual, [a1, task("r", "dull", "running"), manual], dull, 0)).toBeNull();
    const onMacToo = auto("a2", "2", "queued", { machineId: "m_mac" });
    expect(blockerFor(onMacToo, [a1, task("r", "dull", "running"), onMacToo], dull, 0)).toBeNull();
  });

  /** A Dull task that has begun (startedAt). */
  const started = (id: string, status: TaskStatus, extra: Partial<Task> = {}) => task(id, "dull", status, AT, { startedAt: AT, ...extra });
  /** blockerFor / nextQueued with "dull" as Dull's own project. */
  const held = (t: Task, tasks: Task[], kind: "start" | "message" = "start") =>
    blockerFor(t, tasks, dull, 0, kind, false, undefined, undefined, undefined, "dull");
  const next = (tasks: Task[]) => nextQueued(tasks, dull, 0, false, undefined, undefined, undefined, "dull");

  it("a paused started task holds an auto-queued one; review, done, stopped and failed don't", () => {
    const a = auto("a", "1");
    const paused = started("p", "paused");
    expect(holdsDullQueue(paused)).toBe(true);
    expect(holdsDullQueue(task("p", "dull", "paused"))).toBe(false); // never began
    expect(held(a, [paused, a])).toEqual({ kind: "project", task: paused });
    for (const s of ["review", "done", "stopped", "failed"] as TaskStatus[]) {
      expect(holdsDullQueue(started("x", s))).toBe(false);
      expect(held(a, [started("x", s), a])).toBeNull();
    }
  });
  it("a started task that is queued again holds an auto-started one, not the owner's start", () => {
    const again = started("q", "queued");
    const m = task("m", "dull", "queued");
    expect(held(m, [again, m])).toBeNull();
    const a = auto("a", "1");
    expect(held(a, [again, a])).toEqual({ kind: "project", task: again });
  });
  it("the owner's start on Dull's project runs at once beside a running or paused one (owner, 2026-12-02)", () => {
    const m = task("m", "dull", "queued");
    const running = started("r", "running");
    const paused = started("p", "paused");
    expect(held(m, [running, paused, m])).toBeNull();
    // only the gates every start has: the limit and a pending restart still hold it
    expect(blockerFor(m, [running, m], dull, 1, "start", false, undefined, undefined, undefined, "dull")).toEqual({ kind: "limit", working: 1, max: 1 });
    expect(blockerFor(m, [running, m], dull, 0, "start", true, undefined, undefined, undefined, "dull")).toEqual({ kind: "restart" });
  });
  it("an owner start already queued behind a Dull task becomes runnable; an auto-started one keeps waiting behind both", () => {
    const holder = started("h", "running");
    const a = auto("a", "1"); // updatedAt 14:00, older than the owner's
    const m = task("m", "dull", "queued", "2026-11-13T14:05:00.000Z");
    const tasks = [holder, a, m];
    expect(held(a, tasks)).toEqual({ kind: "line", task: m });
    expect(held(m, tasks)).toBeNull();
    expect(next(tasks)?.id).toBe("m");
    const begun = { ...m, status: "running" as const, startedAt: AT, worktree: true };
    expect(next([holder, a, begun])).toBeNull(); // the auto-started one waits for every Dull task, worktrees too
    expect(next([{ ...holder, status: "done" as const }, a, { ...begun, status: "review" as const }])?.id).toBe("a");
  });
  it("the owner's start on a paired machine still waits for a Dull task there (no worktree off this PC)", () => {
    const m = task("m", "dull", "queued", AT, { machineId: "m_mac" });
    const there = started("r", "running", { machineId: "m_mac" });
    expect(held(m, [there, m])).toEqual({ kind: "project", task: there });
    expect(held(m, [started("h", "running"), m])).toBeNull(); // one on this PC doesn't hold it
  });
  it("a message to a started task isn't held by a paused one", () => {
    const me = started("s", "paused");
    expect(held(me, [started("p", "paused"), me], "message")).toBeNull();
  });
  it("a task on another computer doesn't hold", () => {
    const a = auto("a", "1");
    expect(held(a, [started("p", "paused", { machineId: "m_mac" }), started("r", "running", { machineId: "m_mac" }), a])).toBeNull();
  });
  it("without Dull's project id an owner-started task isn't held, as before", () => {
    const m = task("m", "dull", "queued", AT, { machineId: "m_mac" });
    expect(blockerFor(m, [started("r", "running", { machineId: "m_mac" }), m], dull, 0)).toBeNull();
    expect(nextQueued([started("p", "paused", { machineId: "m_mac" }), m], dull, 0)?.id).toBe("m");
  });
});

describe("a project's line outside Dull (scheduled jobs and their follow-ups; owner, 2026-12-11)", () => {
  const all = [...projects, project("dull")];
  const auto = (id: string, projectId = "web") => task(id, projectId, "queued", AT, { autoQueuedAt: "2026-11-13T14:01:00.000Z" });
  const begun = (id: string, status: TaskStatus, projectId = "web", extra: Partial<Task> = {}) =>
    task(id, projectId, status, AT, { startedAt: AT, ...extra });
  const held = (t: Task, tasks: Task[]) => blockerFor(t, tasks, all, 0, "start", false, undefined, undefined, undefined, "dull");

  it("an auto start waits behind a running, waiting, paused or started-queued task of its project on its computer, not another project's", () => {
    const a = auto("a");
    for (const s of ["running", "waiting", "paused", "queued"] as TaskStatus[]) {
      const b = begun("b", s);
      expect(held(a, [b, a])).toEqual({ kind: "project", task: b });
    }
    expect(held(a, [begun("o", "running", "app"), a])).toBeNull();
    expect(held(a, [begun("m", "running", "web", { machineId: "m_mac" }), a])).toBeNull();
  });
});

describe("dullCheckoutHolder (the owner's Dull start gets its own worktree)", () => {
  const started = (id: string, status: TaskStatus, extra: Partial<Task> = {}) => task(id, "dull", status, AT, { startedAt: AT, ...extra });
  const m = task("m", "dull", "queued");
  const holder = (t: Task, tasks: Task[]) => dullCheckoutHolder(t, tasks, "dull");
  const wt = { path: "D:/Projects/dull/.claude/worktrees/x", folder: "D:/Projects/dull/.claude/worktrees/x", branch: "worktree-x", base: "origin/main" };

  it("names a started Dull task working in Dull's checkout: running, waiting, paused or queued again", () => {
    for (const s of ["running", "waiting", "paused", "queued"] as TaskStatus[]) expect(holder(m, [started("h", s), m])?.id).toBe("h");
    for (const s of ["review", "done", "stopped", "failed"] as TaskStatus[]) expect(holder(m, [started("h", s), m])).toBeUndefined();
    expect(holder(m, [task("q", "dull", "queued"), m])).toBeUndefined(); // never started: not in the checkout
  });
  it("a task in its own worktree (made, or being made) leaves the checkout free; one whose worktree went is back in it", () => {
    expect(holder(m, [started("h", "running", { worktreeAt: wt }), m])).toBeUndefined();
    expect(holder(m, [started("h", "running", { worktree: true }), m])).toBeUndefined();
    const back = started("h", "paused", { worktree: true, worktreeRemoved: { path: wt.path, branch: wt.branch, at: AT } });
    expect(holder(m, [back, m])?.id).toBe("h");
  });
  it("only a never-started task on Dull's project on this PC without a worktree of its own", () => {
    const h = started("h", "running");
    expect(holder({ ...m, startedAt: AT }, [h, m])).toBeUndefined();
    expect(holder({ ...m, worktree: true }, [h, m])).toBeUndefined();
    expect(holder({ ...m, machineId: "m_mac" }, [h, m])).toBeUndefined();
    expect(holder(task("w", "web", "queued"), [task("x", "web", "running", AT, { startedAt: AT })])).toBeUndefined();
    expect(dullCheckoutHolder(m, [h, m], null)).toBeUndefined();
    expect(holder(m, [started("mac", "running", { machineId: "m_mac" }), m])).toBeUndefined(); // the Mac's checkout isn't this one
  });
});

describe("queuedDetail", () => {
  it("names the blocker", () => {
    expect(queuedDetail({ kind: "project", task: task("u", "unity", "running") }, "MyGame")).toBe('Waiting for "Task u" to finish in MyGame.');
    const begun = (status: TaskStatus) => task("d", "dull", status, AT, { startedAt: AT });
    expect(queuedDetail({ kind: "project", task: begun("paused") }, "Dull")).toBe('Waiting for "Task d" (paused) to finish in Dull.');
    expect(queuedDetail({ kind: "project", task: begun("queued") }, "Dull")).toBe('Waiting for "Task d" (queued) to finish in Dull.');
    expect(queuedDetail({ kind: "project", task: begun("running") }, "Dull")).toBe('Waiting for "Task d" to finish in Dull.');
    expect(queuedDetail({ kind: "limit", working: 3, max: 3 }, "web")).toBe("Waiting for a free slot (3 working, max 3).");
    expect(queuedDetail({ kind: "restart" }, "web")).toBe("Waiting for the server restart.");
    expect(queuedDetail({ kind: "line", task: task("a", "dull", "queued") }, "Dull")).toBe('In Dull\'s queue after "Task a".');
    expect(queuedDetail({ kind: "machine", machine: { name: "Mac", why: "offline" } }, "web")).toBe("Waiting for Mac (offline).");
    expect(queuedDetail({ kind: "machine", machine: { name: "Mac", why: "update needed" } }, "web")).toBe("Waiting for Mac (update needed).");
    const at = Date.parse("2026-11-13T14:00:00.000Z");
    const resetsAt = "2026-11-13T15:00:00.000Z";
    const resets = ` · resets ${whenText(resetsAt, at)}`;
    const plan = (name: string | null, checkEveryMs: number | null = null) =>
      queuedDetail({ kind: "plan", name, resetsAt, checkEveryMs }, "web", at);
    expect(plan("Mac")).toBe(`Held by Mac's usage limit${resets}`);
    expect(plan("Mac", 240_000)).toBe(`Held by Mac's usage limit · checking every 4 min${resets}`);
    expect(plan(null, 60_000)).toBe(`Held by the usage limit · checking every minute${resets}`);
    expect(plan(null, 2000)).toBe(`Held by the usage limit · checking every 2 s${resets}`);
    expect(queuedDetail({ kind: "plan", name: null, resetsAt: null, checkEveryMs: null }, "web", at))
      .toBe("Held by the usage limit");
  });
});
