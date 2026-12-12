import type { Task, Usage, UsageMeter } from "@shared/types";
import { describe, expect, it } from "vitest";
import {
  atChips,
  atLabel,
  atProblem,
  autoStartNote,
  fromLocalInput,
  progressLine,
  resolveStart,
  scheduleNote,
  START_NOW,
  startPickOf,
  toLocalInput,
  usageResetChip,
} from "./schedule";

const NOW = new Date(2026, 10, 18, 14, 0);
// local times (the chips and labels are local-time rules)
const AT_NOW = new Date(2026, 10, 18, 14, 38, 20);

describe("autoStartNote", () => {
  const routine = { name: "feature" } as Task["routine"];
  const draft = (minutesAgo: number) => ({
    status: "draft" as const,
    routine,
    updatedAt: new Date(NOW.getTime() - minutesAgo * 60_000).toISOString(),
  });

  it("counts down from the last change, minutes rounded up", () => {
    expect(autoStartNote(draft(0.5), true, NOW)).toBe("Starts by itself in 5 min");
    expect(autoStartNote(draft(1), true, NOW)).toBe("Starts by itself in 4 min");
    expect(autoStartNote(draft(4.5), true, NOW)).toBe("Starts by itself in under a minute");
    expect(autoStartNote(draft(6), true, NOW)).toBe("Starting…");
  });

  it("is null off Dull's own project, without a routine or once started", () => {
    expect(autoStartNote(draft(1), false, NOW)).toBeNull();
    expect(autoStartNote({ ...draft(1), routine: null }, true, NOW)).toBeNull();
    expect(autoStartNote({ ...draft(1), status: "queued" }, true, NOW)).toBeNull();
  });
});

describe("scheduleNote", () => {
  it("says what a queued task waits for", () => {
    const at = new Date(2026, 10, 18, 22, 0).toISOString();
    expect(scheduleNote({ status: "queued", startAt: at }, undefined, NOW)).toEqual({
      kind: "at",
      text: "Starts at 22:00 · in 8h",
      short: "Starts 22:00",
    });
    expect(scheduleNote({ status: "queued", startAfter: "t1" }, "Login fixes", NOW)).toEqual({
      kind: "after",
      text: 'Starts after "Login fixes"',
      short: "After a task",
    });
  });

  it("is nothing once the task runs or when it waits for nothing", () => {
    expect(scheduleNote({ status: "running", startAt: "2026-11-18T20:00:00Z" }, undefined, NOW)).toBeNull();
    expect(scheduleNote({ status: "queued", startAt: null, startAfter: null }, undefined, NOW)).toBeNull();
  });
});

describe("start at a time", () => {
  it("offers In 1 hour, Tonight 22:00 and Tomorrow 07:00", () => {
    const [hour, tonight, morning] = atChips(AT_NOW);
    expect(hour).toMatchObject({ label: "In 1 hour", at: new Date(2026, 10, 18, 15, 38) });
    expect(tonight).toMatchObject({ label: "Tonight 22:00", at: new Date(2026, 10, 18, 22, 0) });
    expect(morning).toMatchObject({ label: "Tomorrow 07:00", at: new Date(2026, 10, 19, 7, 0) });
  });

  it("offers Tomorrow 22:00 from 22:00 on", () => {
    expect(atChips(new Date(2026, 10, 18, 22, 0))[1]).toMatchObject({
      label: "Tomorrow 22:00",
      at: new Date(2026, 10, 19, 22, 0),
    });
    expect(atChips(new Date(2026, 10, 18, 21, 59))[1]?.label).toBe("Tonight 22:00");
  });

  it("names the time in words", () => {
    expect(atLabel(new Date(2026, 10, 18, 22, 0), AT_NOW)).toBe("tonight 22:00");
    expect(atLabel(new Date(2026, 10, 18, 16, 5), AT_NOW)).toBe("today 16:05");
    expect(atLabel(new Date(2026, 10, 19, 7, 0), AT_NOW)).toBe("tomorrow 07:00");
    expect(atLabel(new Date(2026, 10, 21, 7, 0), AT_NOW)).toBe("Sat 07:00");
  });

  it("takes only a future time at most 14 days ahead", () => {
    expect(atProblem(new Date(2026, 10, 18, 14, 0), AT_NOW)).toBe("That time has passed.");
    expect(atProblem(new Date(2026, 11, 3, 14, 0), AT_NOW)).toBe("At most 14 days ahead.");
    expect(atProblem(new Date(2026, 10, 18, 22, 0), AT_NOW)).toBeNull();
  });

  it("round-trips the date and time field", () => {
    const at = new Date(2026, 10, 18, 22, 5);
    expect(toLocalInput(at)).toBe("2026-11-18T22:05");
    expect(fromLocalInput("2026-11-18T22:05")).toEqual(at);
    expect(fromLocalInput("")).toBeNull();
  });
});

describe("the Start field's picks", () => {
  const task = (id: string) => ({ id, status: "running" }) as Task;
  const candidates = [task("t1"), task("t2")];

  it("starts now with nothing to send", () => {
    expect(resolveStart(START_NOW, candidates, AT_NOW)).toMatchObject({
      ok: true,
      startAt: null,
      startAfter: null,
    });
  });

  it("waits for the picked task, else the first candidate", () => {
    const after = { ...START_NOW, when: "after" } as const;
    expect(resolveStart({ ...after, afterId: "t2" }, candidates, AT_NOW).startAfter).toBe("t2");
    expect(resolveStart({ ...after, afterId: "gone" }, candidates, AT_NOW).startAfter).toBe("t1");
    expect(resolveStart(after, [], AT_NOW)).toMatchObject({ ok: false, after: null, startAfter: null });
  });

  it("starts at the chip's time or the one typed in, while it can be used", () => {
    const at = { ...START_NOW, when: "at" } as const;
    expect(resolveStart(at, candidates, AT_NOW)).toMatchObject({
      ok: true,
      startAt: new Date(2026, 10, 18, 22, 0).toISOString(),
      startAfter: null,
    });
    const typed = new Date(2026, 10, 19, 9, 30);
    expect(resolveStart({ ...at, at: { chip: null, at: typed } }, candidates, AT_NOW).startAt).toBe(
      typed.toISOString(),
    );
    expect(
      resolveStart({ ...at, at: { chip: null, at: new Date(2026, 10, 18, 9, 0) } }, candidates, AT_NOW).ok,
    ).toBe(false);
    expect(resolveStart({ ...at, at: { chip: null, at: null } }, candidates, AT_NOW).ok).toBe(false);
  });
});

describe("a draft's picks", () => {
  it("waits for its task, else starts at its time, else now", () => {
    expect(startPickOf({ startAfter: "t1", startAt: null })).toMatchObject({ when: "after", afterId: "t1" });
    const at = new Date(2026, 10, 18, 22, 0);
    expect(startPickOf({ startAt: at.toISOString() })).toMatchObject({
      when: "at",
      at: { chip: null, at },
    });
    expect(startPickOf({})).toBe(START_NOW);
    expect(startPickOf(undefined)).toBe(START_NOW);
  });
});

describe("the usage reset chip", () => {
  const usage = (meters: UsageMeter[] | null): Usage => ({
    status: "allowed",
    rateLimitType: null,
    utilization: null,
    resetsAt: null,
    plan: "max",
    updatedAt: AT_NOW.toISOString(),
    windows: {},
    meters,
    metersAt: null,
    metersError: null,
  });
  const fiveHour = (resetsAt: Date | null): UsageMeter => ({
    window: "five_hour",
    utilization: 0.6,
    resetsAt: resetsAt?.toISOString() ?? null,
  });

  it("offers the 5-hour window's reset time ahead, rounded up to the minute", () => {
    expect(usageResetChip(usage([fiveHour(new Date(2026, 10, 18, 17, 0))]), AT_NOW)).toEqual({
      id: "reset",
      label: "Usage resets 17:00",
      at: new Date(2026, 10, 18, 17, 0),
    });
  });

  it("names the plan when given its name", () => {
    expect(usageResetChip(usage([fiveHour(new Date(2026, 10, 18, 17, 0))]), AT_NOW, "Team")?.label).toBe(
      "Team resets 17:00",
    );
  });

  it("is nothing without a known reset time ahead", () => {
    expect(usageResetChip(usage([fiveHour(new Date(2026, 10, 18, 14, 0))]), AT_NOW)).toBeNull();
    expect(usageResetChip(usage([fiveHour(null)]), AT_NOW)).toBeNull();
    expect(usageResetChip(usage(null), AT_NOW)).toBeNull();
  });
});

describe("progressLine", () => {
  it('counts only the current steps in "step N of M", not archived earlier work', () => {
    const archivedAt = "2026-11-18T12:00:00Z";
    const task: Pick<Task, "status" | "pending" | "etaAt" | "routine" | "steps"> = {
      status: "running",
      pending: [],
      etaAt: null,
      routine: null,
      steps: [
        { stepId: "s1", status: "done", archivedAt },
        { stepId: "s2", status: "done", archivedAt },
        { stepId: "s2.s1", status: "done", archivedAt },
        { stepId: "s3", status: "done", archivedAt },
        { stepId: "s4", status: "done" },
        { stepId: "s5", status: "active" },
      ],
    };
    expect(progressLine(task as Task, "Mac").text).toBe("Working · step 2 of 2 · Mac");
  });
});
