// The Dull agent's edits and deletes of tasks that never ran, and moving another project's queued task back to a draft
// (taskChanges.ts).
import { describe, expect, it } from "vitest";
import type { Task } from "../../shared/types.ts";
import { draftTask } from "../src/store.ts";
import { changeError, editedText, unqueueError } from "../src/taskChanges.ts";

const AT = "2026-11-24T08:00:00.000Z";
const task = (more: Partial<Task> = {}): Task => ({ ...draftTask("Merge", "Old scope.", null), ...more });
const queued = (more: Partial<Task> = {}) => task({ status: "queued", steps: [{ stepId: "s1", status: "pending" }], ...more });

describe("changeError", () => {
  it("allows a draft anywhere, and a queued task on Dull's own project, that never ran", () => {
    expect(changeError(task(), false)).toBeNull();
    expect(changeError(queued(), true)).toBeNull();
  });

  it("sends another project's queued task back to a draft first", () => {
    expect(changeError(queued(), false)).toMatch(/is queued on another project: take it back to a draft first \(move_to_draft\), then ask the owner/);
  });

  it("refuses anything that started: a session, a start, a step that ran, or another status", () => {
    for (const t of [queued({ sessionId: "abc" }), queued({ startedAt: AT }), queued({ steps: [{ stepId: "s1", status: "done" }] }),
      task({ steps: [{ stepId: "s1", status: "pending", startedAt: AT }] })])
      expect(changeError(t, true)).toMatch(/already started .*: only a task that never started can be edited or deleted/);
    expect(changeError(task({ status: "running" }), true)).toMatch(/^"Merge" \(d-\d{4}\) is running: .*message its coordinator/);
    expect(changeError(task({ status: "review" }), true)).toMatch(/is ready for review:/);
  });
});

describe("unqueueError", () => {
  it("allows only a queued task that never ran and isn't a build", () => {
    expect(unqueueError(queued())).toBeNull();
    expect(unqueueError(task())).toMatch(/is a draft already/);
    expect(unqueueError(queued({ sessionId: "abc" }))).toMatch(/already started: only a queued task that never started goes back/);
    expect(unqueueError(queued({ build: { by: "owner" } }))).toMatch(/is a build/);
    expect(unqueueError(task({ status: "done" }))).toMatch(/is done:/);
  });
});

describe("editedText", () => {
  it("trims, keeps what isn't given, and refuses an empty title or no change", () => {
    const t = task();
    expect(editedText(t, { description: " New scope. " }, null)).toEqual({ title: "Merge", description: "New scope." });
    expect(() => editedText(t, { title: "  " }, null)).toThrow(/title can't be empty/);
    expect(() => editedText(t, { title: "Merge", description: "Old scope." }, null)).toThrow(/Nothing to change/);
  });

  it("a queued task keeps its project's prefix; a draft and a build don't get one", () => {
    expect(editedText(queued(), { title: "Merged" }, "Dull").title).toBe("Dull: Merged");
    expect(editedText(queued(), { title: "Dull: Merged" }, "Dull").title).toBe("Dull: Merged");
    expect(editedText(task(), { title: "Merged" }, "Dull").title).toBe("Merged");
    expect(editedText(queued({ build: { by: "owner" } }), { title: "Merged" }, "Dull").title).toBe("Merged");
  });
});
