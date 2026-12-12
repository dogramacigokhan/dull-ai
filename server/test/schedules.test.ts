// Scheduled jobs (PRODUCT §44): cadence maths (shared/schedules.ts), validation and re-arming, the computer a run goes to,
// the job context, file_task's duplicate check, the overlap rule and its "is waiting" push, the quiet push, loading.
import { describe, expect, it, vi } from "vitest";
import type { Project, Task, TaskStatus } from "../../shared/types.ts";
import { cadenceError, cadenceLabel, lastOccurrence, nextOccurrence, scheduleDue } from "../../shared/schedules.ts";
import {
  applyPatch, jobContext, openDuplicate, pickMachine, runTitle, STUCK_MS, stuckPushDue, unfinishedRun, validateCreate, type ScheduleCtx,
} from "../src/schedules.ts";
import { quietJobRun } from "../src/attention.ts";
import { loadSchedules } from "../src/store.ts";

const local = (y: number, mo: number, d: number, h = 0, mi = 0) => new Date(y, mo - 1, d, h, mi);
const iso = (y: number, mo: number, d: number, h = 0, mi = 0) => local(y, mo, d, h, mi).toISOString();
const AT = "2026-12-01T10:00:00.000Z";
const project = (id: string, extra: Partial<Project> = {}): Project =>
  ({ id, name: id, path: `D:/Projects/${id}`, kind: "web", description: "", exclusive: false, createdAt: AT, ...extra });
const task = (id: string, num: number, status: TaskStatus, extra: Partial<Task> = {}): Task => ({
  id, num, title: `Task ${id}`, description: "", projectId: "acme", folder: null, routine: null, status, permissionMode: "default", model: null,
  effort: null, sessionId: null, steps: [], reports: [], etaAt: null, pending: [], suggestions: [], routineSuggestion: null, optimization: null,
  lastText: "", error: null, costUsd: 0, turns: 0, queuedMessages: [], createdAt: AT, updatedAt: AT, startedAt: null, finishedAt: null, ...extra,
});

const acme = project("acme");
const macOnly = project("mac", { path: "", machinePaths: { m_mac: "/Users/me/Projects/mac" } });
const ctx = (now: Date): ScheduleCtx => ({
  projects: [acme, macOnly], machineIds: ["m_mac"], now,
  routineId: (ref) => {
    if (ref === "bug-fix" || ref === "Bug fix") return "bug-fix";
    throw new Error(`No routine "${ref}".`);
  },
});
const body = { name: "  Production health ", projectId: "acme", description: "Check Sentry.", cadence: { every: "week", at: "05:00", days: [5, 1, 1] } };

describe("cadence maths (shared/schedules.ts)", () => {
  it("last and next occurrence: daily, weekly across the week's end, monthly across the year's end", () => {
    const fri = local(2026, 12, 11, 9, 30);
    expect(lastOccurrence({ every: "day", at: "05:00" }, fri)).toEqual(local(2026, 12, 11, 5, 0));
    expect(nextOccurrence({ every: "day", at: "05:00" }, fri)).toEqual(local(2026, 12, 12, 5, 0));
    expect(lastOccurrence({ every: "day", at: "09:30" }, fri)).toEqual(fri); // the minute itself counts as passed
    const monWed = { every: "week" as const, at: "07:00", days: [1, 3] };
    expect(lastOccurrence(monWed, fri)).toEqual(local(2026, 12, 9, 7, 0));
    expect(nextOccurrence(monWed, fri)).toEqual(local(2026, 12, 14, 7, 0));
    const first = { every: "month" as const, at: "05:30", monthDay: 1 };
    expect(nextOccurrence(first, local(2026, 12, 31, 23, 0))).toEqual(local(2027, 1, 1, 5, 30));
    expect(lastOccurrence(first, local(2026, 12, 31, 23, 0))).toEqual(local(2026, 12, 1, 5, 30));
  });

  it("due once the latest occurrence is after both the arming and the last fire; off never; downtime fires once", () => {
    const base = { enabled: true, cadence: { every: "day" as const, at: "05:00" }, armedAt: iso(2026, 12, 10, 12) };
    expect(scheduleDue(base, local(2026, 12, 11, 4, 59))).toBe(false);
    expect(scheduleDue(base, local(2026, 12, 11, 5, 0))).toBe(true);
    expect(scheduleDue({ ...base, enabled: false }, local(2026, 12, 11, 5, 0))).toBe(false);
    expect(scheduleDue({ ...base, armedAt: iso(2026, 12, 11, 6) }, local(2026, 12, 11, 8))).toBe(false); // edited after today's time
    // down from the 11th to the 14th: one fire for the missed occurrences, then nothing until the next one
    expect(scheduleDue({ ...base, lastFiredAt: iso(2026, 12, 11, 5) }, local(2026, 12, 14, 9))).toBe(true);
    const fired = { ...base, lastFiredAt: iso(2026, 12, 14, 9) };
    expect(scheduleDue(fired, local(2026, 12, 14, 9, 1))).toBe(false);
    expect(scheduleDue(fired, local(2026, 12, 15, 5))).toBe(true);
  });

  it("labels and errors", () => {
    expect(cadenceLabel({ every: "day", at: "05:00" })).toBe("Daily 05:00");
    expect(cadenceLabel({ every: "week", at: "07:30", days: [1, 2, 3, 4, 5] })).toBe("Weekdays 07:30");
    expect(cadenceLabel({ every: "week", at: "05:00", days: [0, 1, 5] })).toBe("Mon, Fri, Sun 05:00");
    expect(cadenceLabel({ every: "month", at: "05:30", monthDay: 1 })).toBe("Monthly on the 1st, 05:30");
    expect(cadenceError({ every: "day", at: "5:00" })).toMatch(/HH:MM/);
    expect(cadenceError({ every: "week", at: "05:00", days: [] })).toMatch(/weekday/);
    expect(cadenceError({ every: "month", at: "05:00", monthDay: 31 })).toMatch(/1 to 28/);
    expect(cadenceError({ every: "day", at: "23:59" })).toBeNull();
  });
});

describe("validateCreate / applyPatch", () => {
  const now = local(2026, 12, 11, 9);

  it("a new schedule: defaults, the cadence normalized, armed now, its next occurrence", () => {
    const s = validateCreate(body, ctx(now));
    expect(s).toMatchObject({ name: "Production health", routineId: null, machine: "auto", followUps: "queue", enabled: true, notes: "", armedAt: now.toISOString() });
    expect(s.id).toMatch(/^sch_/);
    expect(s.cadence).toEqual({ every: "week", at: "05:00", days: [1, 5] });
    expect(s.nextAt).toBe(iso(2026, 12, 14, 5));
    expect(validateCreate({ ...body, routineId: "Bug fix" }, ctx(now)).routineId).toBe("bug-fix"); // a name becomes the id
  });

  it("refuses what can't run", () => {
    expect(() => validateCreate({ ...body, name: " " }, ctx(now))).toThrow(/name/);
    expect(() => validateCreate({ ...body, projectId: "nope" }, ctx(now))).toThrow(/No project nope/);
    expect(() => validateCreate({ ...body, cadence: { every: "month", at: "05:00", monthDay: 30 } }, ctx(now))).toThrow(/1 to 28/);
    expect(() => validateCreate({ ...body, routineId: "gone" }, ctx(now))).toThrow(/No routine/);
    expect(() => validateCreate({ ...body, projectId: "mac", machine: "local" }, ctx(now))).toThrow(/no folder/);
    expect(() => validateCreate({ ...body, machine: "m_other" }, ctx(now))).toThrow(/No computer/);
    expect(() => validateCreate({ ...body, notes: "x".repeat(6001) }, ctx(now))).toThrow(/6000/);
    expect(validateCreate({ ...body, projectId: "mac" }, ctx(now)).machine).toBe("auto"); // a folder on some computer is enough
  });

  it("a cadence change or switching it on re-arms it; other edits keep armedAt", () => {
    const s = validateCreate(body, ctx(local(2026, 12, 1, 9)));
    expect(applyPatch(s, { name: "Health" }, ctx(now))).toMatchObject({ name: "Health", armedAt: s.armedAt, updatedAt: now.toISOString() });
    expect(applyPatch(s, { cadence: { every: "week", at: "05:00", days: [5, 1] } }, ctx(now)).armedAt).toBe(s.armedAt); // the same cadence
    expect(applyPatch(s, { cadence: { every: "day", at: "05:00" } }, ctx(now)).armedAt).toBe(now.toISOString());
    const off = applyPatch(s, { enabled: false }, ctx(now));
    expect(off).toMatchObject({ armedAt: s.armedAt, nextAt: null });
    expect(applyPatch(off, { enabled: true }, ctx(now))).toMatchObject({ armedAt: now.toISOString(), nextAt: iso(2026, 12, 14, 5) });
  });
});

describe("pickMachine", () => {
  const both = project("both", { machinePaths: { m_mac: "/Users/me/both", m_lin: "/home/me/both" } });
  it("a fixed computer as it is; auto = the usual one when online, else another online one with the folder, else the usual one", () => {
    expect(pickMachine("local", both, () => false)).toBe("local");
    expect(pickMachine("m_mac", both, () => false)).toBe("m_mac");
    expect(pickMachine("auto", both, () => true)).toBe("local");
    expect(pickMachine("auto", macOnly, () => true)).toBe("m_mac");
    const away = { ...both, path: "" };
    expect(pickMachine("auto", away, (id) => id === "m_lin")).toBe("m_lin");
    expect(pickMachine("auto", away, () => false)).toBe("m_mac"); // waits there until it is online
  });
});

describe("a run", () => {
  const s = validateCreate({ ...body, notes: "Known: d-0101 ANR on start." }, ctx(local(2026, 12, 1, 9)));

  it("title and job context: the first run", () => {
    expect(runTitle(s, local(2026, 12, 11, 5))).toBe("Production health · 11 Dec");
    const text = jobContext({ ...s, notes: "" }, undefined, [], "cadence");
    expect(text.startsWith("---\n## Scheduled job context\n")).toBe(true);
    expect(text).toContain('- Job: "Production health" · Mon, Fri 05:00 · run by schedule');
    expect(text).toContain("- Last run: none, this is the first run.");
    expect(text).toContain("- Follow-ups this job filed: none yet.");
    expect(text).toContain("### Notes from earlier runs\nNone yet.");
    expect(text).toContain("file_task");
  });

  it("job context of a later run: the last run, follow-ups newest first (15 at most), the notes", () => {
    const last = task("r", 160, "done", { startedAt: iso(2026, 12, 8, 5) });
    const filed = Array.from({ length: 17 }, (_, i) => task(`f${i}`, 200 - i, "queued", { title: `Finding ${i}` }));
    const text = jobContext(s, last, filed, "owner");
    expect(text).toContain("· Run now by the owner");
    expect(text).toContain("- Last run: d-0160 · done · Tue 8 Dec 05:00 (look at what changed since then)");
    expect(text).toContain('  - d-0200 "Finding 0" · queued');
    expect(text).toContain('  - d-0186 "Finding 14" · queued');
    expect(text).not.toContain("Finding 15");
    expect(text).toContain("### Notes from earlier runs\nKnown: d-0101 ANR on start.");
  });

  it("an occurrence is skipped while the last run is unfinished; back in draft, review, done, failed and stopped don't hold it", () => {
    for (const st of ["queued", "running", "waiting", "paused"] as TaskStatus[]) expect(unfinishedRun({ lastTaskId: "r" }, [task("r", 1, st)])?.id).toBe("r");
    for (const st of ["draft", "review", "done", "failed", "stopped"] as TaskStatus[]) expect(unfinishedRun({ lastTaskId: "r" }, [task("r", 1, st)])).toBeUndefined();
    expect(unfinishedRun({ lastTaskId: "gone" }, [])).toBeUndefined();
  });

  it("overlap skips push once per stuck run, after it is a day old", () => {
    const stuck = task("r", 160, "paused");
    const created = Date.parse(stuck.createdAt);
    expect(stuckPushDue({}, stuck, new Date(created + STUCK_MS))).toBe(false);
    expect(stuckPushDue({}, stuck, new Date(created + STUCK_MS + 60_000))).toBe(true);
    expect(stuckPushDue({ stuckPushedFor: "r" }, stuck, new Date(created + 3 * STUCK_MS))).toBe(false); // told already
    expect(stuckPushDue({ stuckPushedFor: "older" }, stuck, new Date(created + 2 * STUCK_MS))).toBe(true);
  });

  it("file_task's duplicate check: an unfinished task of the project with the same title, case and project prefix ignored", () => {
    const open = task("a", 1, "queued", { title: "acme: Fix crash in checkout" });
    expect(openDuplicate(" fix crash in CHECKOUT ", acme, [open])?.id).toBe("a");
    expect(openDuplicate("Fix crash in checkout", acme, [{ ...open, status: "review" }])?.id).toBe("a");
    expect(openDuplicate("Fix crash in checkout", acme, [{ ...open, status: "done" }])).toBeUndefined();
    expect(openDuplicate("Fix crash in checkout", acme, [{ ...open, projectId: "mac" }])).toBeUndefined();
  });

  it("a run done with nothing filed sends no push; one that filed, or failed, does", () => {
    const run = task("r", 7, "done", { scheduleId: s.id });
    const followUp = task("f", 8, "queued", { filedBy: { taskId: "r", scheduleId: s.id } });
    expect(quietJobRun(run, "done", [run])).toBe(true);
    expect(quietJobRun(run, "done", [run, followUp])).toBe(false);
    expect(quietJobRun(run, "failed", [run])).toBe(false);
    expect(quietJobRun({ ...run, scheduleId: undefined }, "done", [run])).toBe(false);
  });
});

it("loadSchedules drops an entry whose cadence can't run, with one log line", () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  const ok = { id: "sch_ok", projectId: "acme", cadence: { every: "day", at: "05:00" } };
  const bad = { id: "sch_bad", projectId: "acme", cadence: { every: "week", at: "05:00", days: [] } };
  expect(loadSchedules([ok, bad, { id: "sch_none", projectId: "acme" }]).map((s) => s.id)).toEqual(["sch_ok"]);
  expect(log).toHaveBeenCalledTimes(2);
  log.mockRestore();
});
