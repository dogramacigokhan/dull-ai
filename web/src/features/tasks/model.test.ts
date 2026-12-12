import type { PendingRequest, Task } from "@shared/types";
import { describe, expect, it } from "vitest";
import { groupTasks, matchesQuery, projectCounts, taskGroup, taskNote } from "./model";

const NOW = new Date("2026-11-13T14:00:00.000Z");
const AT = "2026-11-13T13:00:00.000Z";

function task(id: string, over: Partial<Task> = {}): Task {
  return {
    id,
    num: 1,
    title: `Task ${id}`,
    description: "",
    projectId: "p1",
    folder: null,
    routine: null,
    status: "running",
    permissionMode: "default",
    model: null,
    effort: null,
    sessionId: null,
    steps: [],
    reports: [],
    etaAt: null,
    pending: [],
    suggestions: [],
    routineSuggestion: null,
    optimization: null,
    lastText: "",
    error: null,
    costUsd: 0,
    turns: 0,
    queuedMessages: [],
    createdAt: AT,
    updatedAt: AT,
    startedAt: AT,
    finishedAt: null,
    ...over,
  };
}

const request = (over: Partial<PendingRequest> = {}): PendingRequest => ({
  id: "r1",
  kind: "approval",
  toolName: "Bash",
  title: "Run a command",
  summary: "npm run build",
  input: {},
  canAlwaysAllow: true,
  createdAt: AT,
  ...over,
});

const ids = (groups: ReturnType<typeof groupTasks>) => groups.map((g) => [g.id, g.tasks.map((t) => t.id)]);
const ALL = { projectId: null, query: "" };

describe("tasks grouping", () => {
  it("puts a running task with a pending request under Needs you", () => {
    expect(taskGroup(task("a", { pending: [request()] }))).toBe("needs");
    expect(taskGroup(task("b", { status: "waiting" }))).toBe("needs");
    expect(taskGroup(task("c"))).toBe("running");
  });

  it("groups in page order and leaves empty groups out", () => {
    const tasks = [
      task("done", { status: "done", finishedAt: "2026-11-12T10:00:00.000Z" }),
      task("run"),
      task("rev", { status: "review", finishedAt: AT }),
      task("need", { pending: [request()] }),
      task("draft", { status: "draft" }),
      task("paused", { status: "paused" }),
      task("queued", { status: "queued" }),
    ];
    expect(ids(groupTasks(tasks, ALL, NOW))).toEqual([
      ["needs", ["need"]],
      ["running", ["run"]],
      ["queued", ["queued"]],
      ["paused", ["paused"]],
      ["review", ["rev"]],
      ["draft", ["draft"]],
      ["done", ["done"]],
    ]);
    expect(groupTasks(tasks, ALL, NOW).find((g) => g.id === "done")?.collapsed).toBe(true);
  });

  it("orders Needs you by the oldest request and finished groups newest first", () => {
    const tasks = [
      task("late", { pending: [request({ createdAt: "2026-11-13T13:30:00.000Z" })] }),
      task("early", { pending: [request({ createdAt: "2026-11-13T12:00:00.000Z" })] }),
      task("r1", { status: "review", finishedAt: "2026-11-13T10:00:00.000Z" }),
      task("r2", { status: "review", finishedAt: "2026-11-13T11:00:00.000Z" }),
    ];
    expect(ids(groupTasks(tasks, ALL, NOW))).toEqual([
      ["needs", ["early", "late"]],
      ["review", ["r2", "r1"]],
    ]);
  });

  it("hides done tasks older than a week unless searching", () => {
    const old = task("old", { status: "done", title: "Old fix", finishedAt: "2026-11-01T10:00:00.000Z" });
    expect(groupTasks([old], ALL, NOW)).toEqual([]);
    const found = groupTasks([old], { projectId: null, query: "old" }, NOW);
    expect(found.map((g) => [g.title, g.collapsed])).toEqual([["Done", false]]);
    expect(projectCounts([old, task("a")], NOW).all).toBe(1);
  });

  it("filters by project and by every search word", () => {
    const tasks = [
      task("a", { projectId: "p1", title: "Dark mode toggle" }),
      task("b", { projectId: "p2", title: "Theme settings", description: "dark mode toggle" }),
    ];
    expect(ids(groupTasks(tasks, { projectId: "p2", query: "" }, NOW))).toEqual([["running", ["b"]]]);
    expect(matchesQuery(tasks[1]!, "theme DARK")).toBe(true);
    expect(matchesQuery(tasks[0]!, "theme toggle")).toBe(false);
    expect(projectCounts(tasks, NOW).byProject.get("p1")).toBe(1);
  });
});

describe("taskNote", () => {
  it("names the pending request, the failure, or the summary", () => {
    expect(taskNote(task("a", { pending: [request()] }))).toEqual({
      label: "Approval",
      text: "npm run build",
    });
    const q = request({
      kind: "question",
      questions: [{ question: "Follow system?", header: "Theme", options: [], multiSelect: false }],
    });
    expect(taskNote(task("b", { pending: [q] }))).toEqual({ label: "Question", text: "Follow system?" });
    const two = request({
      kind: "question",
      questions: [
        { question: "Track with ATT?\nIt asks once.", header: "ATT", options: [], multiSelect: false },
        { question: "Unlimited plan?", header: "Unlimited", options: [], multiSelect: false },
      ],
    });
    expect(taskNote(task("b2", { pending: [two] }))?.text).toBe("ATT · Unlimited");
    expect(taskNote(task("c", { status: "failed", error: "Compile errors\nstack" }))).toEqual({
      label: "Failed",
      text: "Compile errors",
      plain: true,
    });
    expect(taskNote(task("d", { status: "review", lastText: "All green.\nDetails" }))).toEqual({
      text: "All green.",
    });
  });

  it("says what a queued task waits for", () => {
    expect(taskNote(task("q", { status: "queued" }))).toEqual({ text: "Waiting in the queue" });
    expect(taskNote(task("q", { status: "queued" }), "Waiting for Mac")).toEqual({ text: "Waiting for Mac" });
    expect(taskNote(task("q", { status: "queued" }), "Waiting for Mac", "Starts at 22:00 · in 8h")).toEqual({
      text: "Starts at 22:00 · in 8h",
    });
  });

  it("shows the server's queue reason after the schedule and the wait, before the plain fallback", () => {
    const why = 'Waiting for "Task p" (paused) to finish in Dull.';
    const q = task("q", { status: "queued", queuedWhy: why });
    expect(taskNote(q)).toEqual({ text: why });
    expect(taskNote(q, "Waiting for Mac")).toEqual({ text: "Waiting for Mac" });
    expect(taskNote(q, null, "Starts at 22:00 · in 8h")).toEqual({ text: "Starts at 22:00 · in 8h" });
  });

  it("says a paused task waits for the server restart or for the owner's instructions", () => {
    const reports: Task["reports"] = [
      { stepId: "s2", status: "active", bullets: ["Server part committed"], etaAt: null, at: AT },
    ];
    expect(taskNote(task("p", { status: "paused", pausedFor: "restart", reports }))).toEqual({
      label: "Waiting for restart",
      text: "Server part committed",
    });
    expect(taskNote(task("p", { status: "paused", pausedFor: "restart" }))).toEqual({
      text: "Waiting for restart",
    });
    expect(taskNote(task("p", { status: "paused", reports }))).toEqual({
      label: "Waiting for your instructions",
      text: "Server part committed",
    });
    expect(taskNote(task("p", { status: "paused" }))).toEqual({ text: "Waiting for your instructions" });
  });
});
