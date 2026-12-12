import type { Project, Routine, Schedule, Task } from "@shared/types";
import { describe, expect, it } from "vitest";
import {
  draftOf,
  firstLine,
  openFollowUps,
  routineChoices,
  scheduleSections,
  toCreate,
  toggleDay,
  toPatch,
  whenLabel,
} from "./model";

const AT = "2026-12-11T10:00:00.000Z";

const schedule = (over: Partial<Schedule> = {}): Schedule => ({
  id: "sch_1",
  name: "Production health",
  projectId: "acme",
  description: "Check Sentry",
  routineId: null,
  cadence: { every: "week", at: "05:00", days: [1, 3] },
  machine: "auto",
  followUps: "queue",
  enabled: true,
  notes: "",
  createdAt: AT,
  updatedAt: AT,
  armedAt: AT,
  ...over,
});

const project = (id: string, name: string, over: Partial<Project> = {}) =>
  ({ id, name, path: `/Users/me/${name}`, kind: "web", ...over }) as Project;
const routine = (id: string, over: Partial<Routine> = {}) =>
  ({ id, name: id, tags: [], archived: false, ...over }) as Routine;

describe("toPatch", () => {
  it("sends only what changed since the editor opened; an untouched cadence isn't sent (it would re-arm the job)", () => {
    const opened = draftOf(schedule());
    expect(toPatch(opened, opened)).toEqual({});
    // days in another order are the same cadence
    expect(toPatch({ ...opened, days: [3, 1] }, opened)).toEqual({});
    expect(toPatch({ ...opened, name: " Health ", at: "06:30", routineId: "bug-fix" }, opened)).toEqual({
      name: "Health",
      routineId: "bug-fix",
      cadence: { every: "week", at: "06:30", days: [1, 3] },
    });
  });

  it("keeps the other kinds' fields in the draft but sends only the picked kind's", () => {
    const d = { ...draftOf(schedule()), every: "month" as const, monthDay: 15 };
    expect(toCreate(d).cadence).toEqual({ every: "month", at: "05:00", monthDay: 15 });
    expect(d.days).toEqual([1, 3]);
  });
});

it("toggleDay keeps the days sorted and never empties them", () => {
  expect(toggleDay([1, 3], 0)).toEqual([0, 1, 3]);
  expect(toggleDay([1, 3], 3)).toEqual([1]);
  expect(toggleDay([1], 1)).toEqual([1]);
});

it("routineChoices: no archived or build routines, the project's tagged ones first", () => {
  const list = [
    routine("zeta", { tags: ["acme"] }),
    routine("alpha"),
    routine("old", { archived: true }),
    routine("ship", { build: {} as Routine["build"] }),
  ];
  const { mine, rest } = routineChoices(list, project("acme", "Acme"), { tags: [], names: [] });
  expect(mine.map((r) => r.id)).toEqual(["zeta"]);
  expect(rest.map((r) => r.id)).toEqual(["alpha"]);
});

it("scheduleSections: by project name, a gone project last, each project's jobs by name", () => {
  const sections = scheduleSections(
    [
      schedule({ id: "a", name: "Reviews", projectId: "b" }),
      schedule({ id: "b", name: "Health", projectId: "b" }),
      schedule({ id: "c", projectId: "gone" }),
      schedule({ id: "d", projectId: "a" }),
    ],
    [project("b", "Beta"), project("a", "Alpha")],
  );
  expect(sections.map((s) => [s.projectId, s.schedules.map((x) => x.id)])).toEqual([
    ["a", ["d"]],
    ["b", ["b", "a"]],
    ["gone", ["c"]],
  ]);
});

it("openFollowUps counts the job's unfinished filed tasks", () => {
  const t = (status: Task["status"], scheduleId = "sch_1") =>
    ({ status, filedBy: { taskId: "t0", scheduleId } }) as Task;
  expect(
    openFollowUps([t("queued"), t("review"), t("done"), t("stopped"), t("draft", "sch_2")], "sch_1"),
  ).toBe(2);
});

it("whenLabel and firstLine", () => {
  const now = new Date(2026, 11, 11, 9, 0);
  expect(whenLabel(new Date(2026, 11, 11, 17, 0), now)).toBe("Today 17:00");
  expect(whenLabel(new Date(2026, 11, 12, 5, 0), now)).toBe("Tomorrow 05:00");
  expect(whenLabel(new Date(2026, 11, 14, 5, 0), now)).toBe("Mon 14 Dec 05:00");
  expect(firstLine("\n## Check **Sentry** and `supabase`\n- more")).toBe("Check Sentry and supabase");
  expect(firstLine("- [ ] crash-free rate")).toBe("crash-free rate");
});
