// Drafts on Dull's own project that start by themselves (autoStart.ts): which are due now, and when the next one is.
import { describe, expect, it } from "vitest";
import type { Task, TaskStatus } from "../../shared/types.ts";
import { AUTO_START_MS } from "../../shared/dullProject.ts";
import { dueDrafts, nextDue } from "../src/autoStart.ts";

const T0 = Date.parse("2026-11-23T10:00:00.000Z");
const at = (min: number) => new Date(T0 + min * 60_000).toISOString();
const task = (id: string, updatedMin: number, extra: { projectId?: string; status?: TaskStatus; routine?: null } = {}) =>
  ({ id, projectId: "dull", status: "draft", routine: { name: "small-feature" }, updatedAt: at(updatedMin), ...extra }) as Task;
const isSelf = (t: Task) => t.projectId === "dull";

describe("auto-start timing", () => {
  const later = task("later", 1);
  const first = task("first", 0);
  const tasks = [later, first, task("web", -10, { projectId: "web" }), task("bare", -10, { routine: null }), task("queued", -10, { status: "queued" })];
  it("due drafts on Dull's project with a routine, the earliest first; the next time to wake", () => {
    expect(dueDrafts(tasks, isSelf, T0 + AUTO_START_MS - 1)).toEqual([]);
    expect(dueDrafts(tasks, isSelf, T0 + AUTO_START_MS).map((t) => t.id)).toEqual(["first"]);
    expect(dueDrafts(tasks, isSelf, T0 + 10 * 60_000).map((t) => t.id)).toEqual(["first", "later"]);
    expect(nextDue(tasks, isSelf)).toBe(T0 + AUTO_START_MS);
    expect(nextDue(tasks.slice(2), isSelf)).toBeNull();
  });
  it("one that couldn't start is skipped until it changes", () => {
    const failed = new Map([["first", first.updatedAt]]);
    expect(dueDrafts(tasks, isSelf, T0 + 10 * 60_000, failed).map((t) => t.id)).toEqual(["later"]);
    expect(nextDue(tasks, isSelf, failed)).toBe(T0 + 60_000 + AUTO_START_MS);
    expect(nextDue(tasks, isSelf, new Map([["first", at(-3)]]))).toBe(T0 + AUTO_START_MS); // changed since
  });
});
