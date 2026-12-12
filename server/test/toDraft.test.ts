// Move to draft (agent.ts toDraft, POST /api/tasks/:id/draft): a stopped task starts over as a draft with its setup and
// number, and the stopped run is gone. Temp data dir (vitest.config.ts); no session is opened.
import { describe, expect, it } from "vitest";
import type { Project, Task } from "../../shared/types.ts";
import { db, draftTask, saveTask } from "../src/store.ts";
import { toDraft } from "../src/agent.ts";

const project = { id: "p_app", name: "App", path: "", kind: "web", description: "", exclusive: false, createdAt: "" } as Project;
db.projects.push(project);

const stopped = (extra: Partial<Task> = {}) => {
  const t = draftTask("App: Fix the login", "Login fails on Android.", project.id);
  return saveTask({
    ...t, status: "stopped", sessionId: "s1", startedAt: "2026-11-23T10:00:00Z", finishedAt: "2026-11-23T10:05:00Z",
    model: "opus", effort: "high", worktree: true, turns: 4, costUsd: 1.5, lastText: "Stopped by you",
    routine: { routineId: "r1", name: "Quick Task", whenToUse: "", steps: [], guidelines: "", baseVersion: 3, modified: false, custom: false },
    ...extra,
  });
};

describe("toDraft", () => {
  it("makes a draft with the same setup and number and removes the stopped run", async () => {
    const t = stopped();
    const d = await toDraft(t.id);
    expect(db.tasks.find((x) => x.id === t.id)).toBeUndefined();
    expect(db.tasks.find((x) => x.id === d.id)).toBe(d);
    expect(d).toMatchObject({
      num: t.num, status: "draft", title: "Fix the login", description: t.description, projectId: project.id, model: "opus",
      effort: "high", worktree: true, routine: t.routine, sessionId: null, startedAt: null, finishedAt: null, turns: 0, costUsd: 0,
      lastText: "",
    });
    expect(d.id).not.toBe(t.id);
    expect(d.routine).not.toBe(t.routine);
  });

  it("refuses a task that isn't stopped, and builds", async () => {
    const running = stopped({ status: "review" });
    await expect(toDraft(running.id)).rejects.toThrow(/Only a stopped task/);
    const build = stopped({ build: { by: "owner" } });
    await expect(toDraft(build.id)).rejects.toThrow(/build/);
    expect(db.tasks.some((x) => x.id === build.id)).toBe(true);
  });
});
