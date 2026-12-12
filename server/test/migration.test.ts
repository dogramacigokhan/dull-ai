// Migrating a task to another computer (docs/MACHINES.md §11): the request check, the decision per event, the texts.
import { describe, expect, it } from "vitest";
import type { TaskMigration } from "../../shared/types.ts";
import {
  confirmedRow, decide, isMigratedNote, migratedNote, migrationFor, migrationTimings, requestedRow, requestText, scheduledRow, stayNote,
  type MigrationDelta,
  type MigrateContext, type MigrationView, type TargetInfo,
} from "../src/migration.ts";
import { hhmm } from "../src/util.ts";

const T = { grace: 120_000, handover: 180_000, moving: 60_000 };
const AT = "2026-11-15T14:00:00.000Z";

describe("migrationTimings", () => {
  it("2 / 3 / 1 min, each overridable by env", () => {
    expect(migrationTimings({})).toEqual(T);
    expect(migrationTimings({ DULL_MIGRATE_GRACE_MS: "4000", DULL_MIGRATE_HANDOVER_MS: "x", DULL_MIGRATE_MOVING_MS: "20000" }))
      .toEqual({ grace: 4000, handover: 180_000, moving: 20_000 });
  });
});

describe("migrationFor", () => {
  const machines: Record<string, TargetInfo> = {
    local: { name: "This PC", status: "online", update: "ok" },
    m_mac: { name: "Mac", status: "offline", update: "ok" },
    m_old: { name: "Old Mac", status: "online", update: "needed" },
    m_gone: { name: "Gone", status: "revoked", update: "ok" },
  };
  const ctx = (task: Partial<MigrateContext["task"]> = {}, more: Partial<MigrateContext> = {}): MigrateContext => ({
    task: { status: "running", startedAt: AT, projectId: "p", machineId: null, ...task },
    project: { name: "App", path: "D:/Projects/App", machinePaths: { m_mac: "/Users/me/Projects/App", m_old: "/x", m_gone: "/y" } },
    selfProject: false,
    target: (id) => machines[id] ?? null,
    at: AT,
    ...more,
  });

  it("schedules from the task's computer, now + keep by default; an offline target is fine", () => {
    expect(migrationFor({ to: "m_mac" }, ctx())).toEqual({ to: "m_mac", from: "local", when: "now", whileOffline: "keep", phase: "scheduled", at: AT });
    expect(migrationFor({ to: "local", when: "step", whileOffline: "pause" }, ctx({ machineId: "m_mac", status: "paused" })))
      .toMatchObject({ to: "local", from: "m_mac", when: "step", whileOffline: "pause" });
  });

  it("refuses what can't move", () => {
    expect(migrationFor({}, ctx())).toMatch(/Pick the computer/);
    expect(migrationFor({ to: "m_mac", when: "later" }, ctx())).toMatch(/^when must be/);
    expect(migrationFor({ to: "m_mac", whileOffline: "wait" }, ctx())).toMatch(/^whileOffline/);
    expect(migrationFor({ to: "m_mac" }, ctx({ startedAt: null }))).toMatch(/hasn't started/);
    expect(migrationFor({ to: "m_mac" }, ctx({ status: "review" }))).toMatch(/A review task can't move/);
    expect(migrationFor({ to: "m_mac" }, ctx({}, { project: null }))).toMatch(/without a project/);
    expect(migrationFor({ to: "m_mac" }, ctx({}, { selfProject: true }))).toMatch(/Dull project/);
    expect(migrationFor({ to: "m_mac" }, ctx({ worktree: true }))).toMatch(/A task in a git worktree runs on .+ only\./);
    expect(migrationFor({ to: "m_mac" }, ctx({ migration: { to: "m_mac" } as TaskMigration }))).toBe("A migration to Mac is already scheduled.");
    expect(migrationFor({ to: "m_nope" }, ctx())).toBe("Unknown computer.");
    expect(migrationFor({ to: "local" }, ctx())).toBe("It already runs on This PC.");
    expect(migrationFor({ to: "m_gone" }, ctx())).toMatch(/revoked/);
    expect(migrationFor({ to: "m_old" }, ctx())).toMatch(/runner update/);
    expect(migrationFor({ to: "local" }, ctx({ machineId: "m_mac" }, { project: { name: "App", path: "", machinePaths: { m_mac: "/a" } } })))
      .toBe("App has no folder on This PC.");
  });
});

describe("decide", () => {
  const mig = (m: Partial<TaskMigration> = {}): TaskMigration =>
    ({ to: "m_mac", from: "local", when: "now", whileOffline: "keep", phase: "scheduled", at: AT, ...m });
  const view = (v: Partial<MigrationView> = {}): MigrationView => ({
    status: "running", targetOnline: true, session: "busy", canWake: false, autopilot: false, delivered: false, ownTurn: false, interrupting: false,
    requestQueued: false, ...v,
  });
  const schedule = { kind: "schedule" } as const;

  it("schedule: a busy turn gets it on its next tool result (grace; opportunity: no deadline), an idle session as its own turn", () => {
    expect(decide(mig(), schedule, view(), T)).toEqual({ do: "request", via: "tool", stepInMs: T.grace });
    expect(decide(mig({ when: "opportunity" }), schedule, view(), T)).toEqual({ do: "request", via: "tool", stepInMs: null });
    expect(decide(mig(), schedule, view({ session: "idle" }), T)).toEqual({ do: "request", via: "push", stepInMs: T.handover });
    expect(decide(mig({ when: "opportunity" }), schedule, view({ session: "idle" }), T)).toEqual({ do: "request", via: "push", stepInMs: null });
  });

  it("schedule: step / milestone wait for the report while it works; a task not working moves at once whatever `when` says", () => {
    expect(decide(mig({ when: "step" }), schedule, view(), T)).toEqual({ do: "none" });
    expect(decide(mig({ when: "milestone" }), schedule, view({ session: "idle" }), T)).toEqual({ do: "none" });
    expect(decide(mig({ when: "step" }), schedule, view({ status: "paused", session: "idle" }), T)).toEqual({ do: "request", via: "push", stepInMs: T.handover });
    expect(decide(mig({ when: "opportunity" }), schedule, view({ status: "paused", session: "idle" }), T)).toEqual({ do: "request", via: "push", stepInMs: T.handover });
    expect(decide(mig({ when: "milestone" }), schedule, view({ status: "paused", session: "none", canWake: true }), T)).toEqual({ do: "request", via: "wake", stepInMs: T.handover });
    expect(decide(mig(), schedule, view({ status: "queued", session: "none" }), T)).toEqual({ do: "land", how: "direct" });
  });

  it("schedule: keep waits while `to` is offline, pause applies now; autopilot waits for its session", () => {
    expect(decide(mig(), schedule, view({ targetOnline: false }), T)).toEqual({ do: "none" });
    expect(decide(mig({ whileOffline: "pause" }), schedule, view({ targetOnline: false }), T)).toEqual({ do: "request", via: "tool", stepInMs: T.grace });
    expect(decide(mig(), schedule, view({ session: "none", autopilot: true }), T)).toEqual({ do: "none" });
    expect(decide(mig({ phase: "handover" }), schedule, view(), T)).toEqual({ do: "none" });
  });

  it("report: step = a step's done / skipped / failed (not the whole task); milestone = any report", () => {
    const report = (stepId: string, status: "active" | "done" | "failed") => ({ kind: "report", stepId, status }) as const;
    expect(decide(mig({ when: "step" }), report("s2", "done"), view(), T)).toEqual({ do: "request", via: "tool", stepInMs: T.grace });
    expect(decide(mig({ when: "step" }), report("s2", "failed"), view(), T)).toMatchObject({ do: "request" });
    expect(decide(mig({ when: "step" }), report("s2", "active"), view(), T)).toEqual({ do: "none" });
    expect(decide(mig({ when: "step" }), report("task", "done"), view(), T)).toEqual({ do: "none" });
    expect(decide(mig({ when: "milestone" }), report("task", "active"), view(), T)).toEqual({ do: "request", via: "tool", stepInMs: T.grace });
    expect(decide(mig({ when: "milestone" }), report("s1", "active"), view({ targetOnline: false }), T)).toEqual({ do: "none" });
    expect(decide(mig({ when: "milestone", phase: "handover" }), report("s1", "done"), view(), T)).toEqual({ do: "none" });
  });

  it("turn-end: done drops it, a confirmed one lands, a turn that leaves the task not working is the moment", () => {
    const end = (status: "done" | "paused" | "review" | "running") => ({ kind: "turn-end", status }) as const;
    const idle = view({ session: "idle" });
    expect(decide(mig({ phase: "handover" }), end("done"), idle, T)).toEqual({ do: "drop" });
    expect(decide(mig({ phase: "moving", sync: "pushed" }), end("paused"), idle, T)).toEqual({ do: "land", how: "confirmed" });
    expect(decide(mig({ when: "step" }), end("paused"), idle, T)).toEqual({ do: "request", via: "push", stepInMs: T.handover });
    expect(decide(mig({ when: "step" }), end("running"), idle, T)).toEqual({ do: "none" }); // background sub-agents still work
    expect(decide(mig({ when: "step" }), end("review"), view({ session: "idle", targetOnline: false }), T)).toEqual({ do: "none" });
  });

  it("turn-end in handover: not delivered yet, or a busy turn ended without confirming -> its own turn; its own turn ended -> lands, unless the task still works", () => {
    const end = (status: "paused" | "running") => ({ kind: "turn-end", status }) as const;
    const h = mig({ phase: "handover" });
    expect(decide(h, end("paused"), view({ session: "idle" }), T)).toEqual({ do: "request", via: "push", stepInMs: T.handover });
    expect(decide(h, end("running"), view({ session: "idle" }), T)).toEqual({ do: "request", via: "push", stepInMs: T.handover });
    expect(decide(mig({ phase: "handover", when: "opportunity" }), end("running"), view({ session: "idle" }), T)).toEqual({ do: "request", via: "push", stepInMs: null });
    expect(decide(h, end("paused"), view({ session: "idle", delivered: true }), T)).toEqual({ do: "request", via: "push", stepInMs: T.handover });
    expect(decide(h, end("running"), view({ session: "idle", delivered: true }), T)).toEqual({ do: "none" });
    const own = view({ session: "idle", delivered: true, ownTurn: true });
    expect(decide(h, end("paused"), own, T)).toEqual({ do: "land", how: "forced" });
    expect(decide(mig({ phase: "handover", when: "opportunity" }), end("paused"), own, T)).toEqual({ do: "land", how: "forced" }); // no deadline to wait for
    expect(decide(h, end("running"), own, T)).toEqual({ do: "none" }); // background sub-agents: the deadline decides
    // an owner message queued ahead of the pushed request ran first: the request's own turn comes next
    expect(decide(h, end("paused"), { ...own, requestQueued: true }, T)).toEqual({ do: "none" });
  });

  it("deadline: interrupt a busy turn, push into an idle one, step in after its own turn or an interrupt, close a confirmed one", () => {
    const deadline = { kind: "deadline" } as const;
    const h = mig({ phase: "handover" });
    expect(decide(h, deadline, view({ delivered: true }), T)).toEqual({ do: "interrupt", stepInMs: T.handover });
    expect(decide(h, deadline, view(), T)).toEqual({ do: "interrupt", stepInMs: T.handover });
    expect(decide(h, deadline, view({ session: "idle", delivered: true }), T)).toEqual({ do: "request", via: "push", stepInMs: T.handover });
    expect(decide(h, deadline, view({ session: "idle", delivered: true, ownTurn: true }), T)).toEqual({ do: "land", how: "forced" });
    expect(decide(h, deadline, view({ interrupting: true }), T)).toEqual({ do: "land", how: "forced" });
    expect(decide(h, deadline, view({ session: "none", delivered: true }), T)).toEqual({ do: "land", how: "forced" });
    expect(decide(h, deadline, view({ session: "none" }), T)).toEqual({ do: "land", how: "direct" });
    expect(decide(mig({ phase: "moving", sync: "pushed" }), deadline, view(), T)).toEqual({ do: "land", how: "confirmed" });
    expect(decide(mig(), deadline, view(), T)).toEqual({ do: "none" });
  });

  it("source offline: armed, handover or moving land at once; keep waiting for `to` and waiting stay", () => {
    const off = { kind: "source-offline" } as const;
    expect(decide(mig({ phase: "handover" }), off, view(), T)).toEqual({ do: "land", how: "direct" });
    expect(decide(mig({ phase: "moving", sync: "pushed x" }), off, view(), T)).toEqual({ do: "land", how: "confirmed" });
    expect(decide(mig({ when: "step" }), off, view(), T)).toEqual({ do: "land", how: "direct" });
    expect(decide(mig(), off, view({ targetOnline: false }), T)).toEqual({ do: "none" });
    expect(decide(mig({ phase: "waiting" }), off, view(), T)).toEqual({ do: "none" });
  });

  it("agents: asked at once, patient like opportunity while the task works (sub-agents finishing); a task not working moves", () => {
    const agents = mig({ when: "agents" });
    expect(migrationFor({ to: "local", when: "agents" }, {
      task: { status: "running", startedAt: AT, projectId: "p", machineId: "m_mac" }, project: { name: "App", path: "D:/App", machinePaths: {} },
      selfProject: false, target: () => ({ name: "This PC", status: "online", update: "ok" }), at: AT,
    })).toMatchObject({ when: "agents" });
    expect(decide(agents, { kind: "schedule" }, view(), T)).toEqual({ do: "request", via: "tool", stepInMs: null });
    expect(decide(agents, { kind: "schedule" }, view({ session: "idle" }), T)).toEqual({ do: "request", via: "push", stepInMs: null });
    expect(decide(agents, { kind: "schedule" }, view({ status: "paused", session: "idle" }), T)).toEqual({ do: "request", via: "push", stepInMs: T.handover });
    const h = mig({ phase: "handover", when: "agents" });
    expect(decide(h, { kind: "turn-end", status: "running" }, view({ session: "idle" }), T)).toEqual({ do: "request", via: "push", stepInMs: null });
    expect(decide(h, { kind: "turn-end", status: "running" }, view({ session: "idle", delivered: true, ownTurn: true }), T)).toEqual({ do: "none" });
    expect(decide(h, { kind: "turn-end", status: "paused" }, view({ session: "idle", delivered: true, ownTurn: true }), T)).toEqual({ do: "land", how: "forced" });
  });
});

describe("texts", () => {
  it("the request: lead by `when`, the four steps, the step-in time when there is one", () => {
    const at = "2026-11-15T14:32:00.000Z";
    const now = requestText({ from: "This PC", to: "Mac", when: "now", working: true, stepInAt: at });
    expect(now).toMatch(/^\[Dull\] Migration: the owner is moving this task from This PC to Mac/);
    expect(now).toContain("mcp__dull__update_brief");
    expect(now).toContain("mcp__dull__confirm_migration { sync }");
    expect(now).toContain('"no remote: work only on This PC"');
    expect(now).toContain(`The app steps in at ${hhmm(at)}`);
    const opp = requestText({ from: "This PC", to: "Mac", when: "opportunity", working: true });
    expect(opp).toContain("at your next clean moment");
    expect(opp).not.toContain("steps in");
    expect(requestText({ from: "Mac", to: "This PC", when: "step", working: true, stepInAt: at })).toContain("Your step just ended");
    expect(requestText({ from: "Mac", to: "This PC", when: "step", working: false, stepInAt: at })).toContain("Hand over now.");
    expect(requestText({ from: "Mac", to: "This PC", when: "opportunity", working: true, interrupted: true })).toContain("The app interrupted your turn");
  });

  it("the request's steps: sub-agents save and commit (not with agents), tooling travels, the push is checked, paths repo-relative", () => {
    const now = requestText({ from: "This PC", to: "Mac", when: "now", working: true, fromFolder: "D:/Projects/App" });
    expect(now).toContain("1. Finish only the edit you are in and start nothing new. Background sub-agents still running: ask each one (SendMessage)");
    expect(now).toContain("2. Make what the next session needs travel with the repo:");
    expect(now).toContain("confirm_migration checks the push: it refuses while commits are off the remote, unless you pass unpushed with why.");
    expect(now).toContain("Write paths repo-relative (Dull maps D:/Projects/App to the folder on Mac)");
    expect(now).toContain("add unpushed = why, only if you can't push");
    expect(now.split("\n").filter((l) => /^\d\. /.test(l)).map((l) => l[0])).toEqual(["1", "2", "3", "4", "5"]);
    const agents = requestText({ from: "This PC", to: "Mac", when: "agents", working: true });
    expect(agents).toContain("Start no new sub-agents and let the running ones finish (until then carry on with your own work); once none is running, hand over:");
    expect(agents).toContain("1. Finish only the edit you are in and start nothing new.\n");
    expect(agents).toContain("Dull maps the project folder to the one on Mac");
  });

  it("the migrated note's machine differences (only lines with content); none without a delta", () => {
    const delta: MigrationDelta = {
      fromOs: "Windows 11", toOs: "macOS 15", fromFolder: "D:/Projects/App", toFolder: "/Users/me/Projects/App",
      git: { branch: "main", head: "a1b2c3d4", upstream: "origin/main", upstreamHead: "a1b2c3d4", ahead: 0, dirty: 2, hasRemote: true, at: AT },
      toolsMissing: ["asc", "gplay"], check: { command: "bun tools/doctor.mjs", ok: true, output: "chrome: ok\npython: missing" },
      foreign: ["D:/data/mirror"], hits: [{ kind: "windows-tool", file: "tools/x.ps1", text: "tools/x.ps1" }], briefMapped: true,
      notes: { state: "carried", dir: "/Users/me/.dull/notes/t_1", count: 3 },
    };
    const note = migratedNote({ from: "This PC", to: "Mac", folder: "/Users/me/Projects/App", how: "confirmed", sync: "pushed main", delta });
    expect(isMigratedNote(note)).toBe(true);
    expect(note.split("\n\nMachine differences:\n")[1]).toBe([
      "- This computer: macOS 15 (you were on Windows 11).",
      "- Project folder: /Users/me/Projects/App (was D:/Projects/App); paths in your diary were mapped.",
      "- Repo at the handover: main a1b2c3d4 = origin/main · 2 uncommitted.",
      "- CLI tools not found here: asc, gplay.",
      "- Machine check (`bun tools/doctor.mjs`) here said:\n```\nchrome: ok\npython: missing\n```",
      "- Paths in your diary that don't exist here: D:/data/mirror: rebuild them or use repo-relative ones.",
      "- Portability issues the handover left (fix them first): tools/x.ps1 · Windows-only tool.",
      "- Your notes folder: /Users/me/.dull/notes/t_1 (3 files from This PC).",
    ].join("\n"));
    const bare: MigrationDelta = { ...delta, fromFolder: "/Users/me/Projects/App", git: undefined, unpushed: undefined, toolsMissing: [], foreign: [], hits: [], briefMapped: false, check: null, notes: null };
    const lines = (d: MigrationDelta) => migratedNote({ from: "Mac", to: "This PC", folder: "/Users/me/Projects/App", how: "forced", delta: d }).split("\n").slice(3);
    expect(lines(bare)).toEqual([
      "- This computer: macOS 15 (you were on Windows 11).",
      "- This project has no machine check yet (Project › Machine check): if something the work needs is missing here (a browser or GPU, a CLI, gitignored state), say so to the owner in one line.",
    ]);
    expect(lines({ ...bare, check: { command: "make doctor", ran: false }, notes: { state: "carrying" } })).toEqual([
      "- This computer: macOS 15 (you were on Windows 11).",
      "- Run the project's machine check first: `make doctor` (what this computer lacks, and how to rebuild missing state).",
      "- Your notes folder is on its way from Mac.",
    ]);
    expect(lines({ ...bare, check: { command: "make doctor", ok: false, output: "Mac is offline" }, notes: { state: "left", why: "Mac is offline", fromDir: "/Users/me/.dull/notes/t_1" } })).toEqual([
      "- This computer: macOS 15 (you were on Windows 11).",
      "- Machine check (`make doctor`) didn't run here (Mac is offline): run it after you pull (this clone may predate it).",
      "- Your notes stayed on Mac (/Users/me/.dull/notes/t_1): Mac is offline.",
    ]);
    expect(migratedNote({ from: "This PC", to: "Mac", folder: "/x", how: "direct" })).not.toContain("Machine differences");
  });

  it("the migrated note says how the work comes over; the stay note after a cancel", () => {
    const base = { from: "This PC", to: "Mac", folder: "/Users/me/Projects/App" };
    const confirmed = migratedNote({ ...base, how: "confirmed", sync: "pushed feat/x (abc1234) to origin" });
    expect(confirmed).toMatch(/^\[Dull\] You are continuing on Mac in a fresh session: the owner migrated this task from This PC\. Your folder there: \/Users\/me\/Projects\/App\./);
    expect(confirmed).toContain("Your previous session handed over: “pushed feat/x (abc1234) to origin”.");
    expect(confirmed).toContain("git fetch");
    expect(migratedNote({ ...base, how: "forced" })).toContain("didn't confirm the handover (the app stepped in)");
    expect(migratedNote({ ...base, how: "direct" })).toContain("Your previous session had ended");
    expect(isMigratedNote(confirmed)).toBe(true);
    expect(isMigratedNote(stayNote("Mac", "This PC", "D:/Projects/App"))).toBe(false);
    expect(stayNote("Mac", "This PC", "D:/Projects/App")).toBe(
      "[Dull] The owner cancelled the migration to Mac: you stay on This PC, in D:/Projects/App. Continue where your previous session left off (your diary says where the work is).");
  });

  it("rows", () => {
    expect(scheduledRow({ when: "now", whileOffline: "keep" }, "Mac", true)).toBe("Migration to Mac scheduled · now");
    expect(scheduledRow({ when: "step", whileOffline: "keep" }, "Mac", false)).toBe("Migration to Mac scheduled · next step · after Mac is online");
    expect(scheduledRow({ when: "opportunity", whileOffline: "pause" }, "Mac", false)).toBe("Migration to Mac scheduled · when the agent is ready · pauses until Mac is online");
    expect(requestedRow("Mac")).toBe("Handover requested · migrating to Mac");
    expect(requestedRow("Mac", AT)).toBe(`Handover requested · migrating to Mac · the app steps in at ${hhmm(AT)}`);
    expect(scheduledRow({ when: "agents", whileOffline: "keep" }, "Mac", true)).toBe("Migration to Mac scheduled · after the running sub-agents");
    expect(confirmedRow("pushed main")).toBe("Handover confirmed · pushed main");
    expect(confirmedRow("pushed main", { branch: "main", head: "a1b2c3d4", upstream: "origin/main", upstreamHead: "a1b2c3d4", ahead: 0, dirty: 0, hasRemote: true, at: AT }))
      .toBe("Handover confirmed · pushed main · main a1b2c3d4 = origin/main");
  });
});
