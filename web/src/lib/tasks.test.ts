import type { AgentInfo, PendingRequest, Task } from "@shared/types";
import { describe, expect, it } from "vitest";
import {
  archivedCount,
  askerName,
  unarchived,
  needsItems,
  stepCount,
  stepLineCount,
  stepPosition,
  stepProgress,
  trayItems,
} from "./tasks";

const AT = "2026-11-15T13:00:00.000Z";

function task(over: Partial<Task> = {}): Task {
  return {
    id: "t1",
    num: 1,
    title: "Task",
    description: "",
    projectId: null,
    folder: null,
    routine: null,
    status: "waiting",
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

const request = (id: string, minute: number, agentId?: string): PendingRequest => ({
  id,
  kind: "question",
  toolName: "AskUserQuestion",
  title: id,
  summary: "",
  input: {},
  canAlwaysAllow: false,
  createdAt: `2026-11-15T13:${String(minute).padStart(2, "0")}:00.000Z`,
  ...(agentId ? { agentId } : {}),
});

const agent = (id: string, name: string): AgentInfo => ({
  id,
  taskId: "t1",
  role: id.startsWith("sub:") ? "subagent" : "coordinator",
  name,
  model: "opus",
  status: "needs-you",
  startedAt: AT,
});

describe("trayItems", () => {
  const pending = [
    request("late", 30, "sub:t1:a"),
    request("own", 10, "task:t1"),
    request("bare", 20),
    request("other", 5, "sub:t1:b"),
  ];

  it("shows every request oldest first in the task chat", () => {
    expect(trayItems(task({ pending })).map((i) => i.key)).toEqual([
      "req:other",
      "req:own",
      "req:bare",
      "req:late",
    ]);
  });

  it("shows only what a sub-agent asked in its thread", () => {
    expect(trayItems(task({ pending }), "sub:t1:a").map((i) => i.key)).toEqual(["req:late"]);
    expect(trayItems(task({ pending }), "sub:t1:c")).toEqual([]);
  });

  it("shows a review (Mark done) but not a bare wait, and a review never in a sub-agent's thread", () => {
    expect(trayItems(task({ status: "review" })).map((i) => i.key)).toEqual(["review:t1"]);
    expect(trayItems(task({ status: "review" }), "sub:t1:a")).toEqual([]);
    expect(trayItems(task({ status: "waiting" }))).toEqual([]);
  });
});

describe("needsItems", () => {
  it("leaves out a restart pause, and a paused task with a request shows only the request", () => {
    expect(needsItems([task({ status: "paused", pausedFor: "restart" })])).toEqual([]);
    expect(needsItems([task({ status: "paused", pending: [request("ask", 5)] })]).map((i) => i.key)).toEqual([
      "req:ask",
    ]);
  });

  it("puts a plain pause in the task's tray, never in a sub-agent's", () => {
    expect(trayItems(task({ status: "paused" })).map((i) => i.key)).toEqual(["paused:t1"]);
    expect(trayItems(task({ status: "paused" }), "sub:t1:a")).toEqual([]);
  });
});

describe("askerName", () => {
  const agents = [agent("task:t1", "Coordinator"), agent("sub:t1:a", "coder")];
  const [sub, own] = trayItems(
    task({ pending: [request("q1", 1, "sub:t1:a"), request("q2", 2, "task:t1")] }),
  );

  it("names the asking sub-agent, never the coordinator", () => {
    expect(askerName(sub!, agents)).toBe("coder");
    expect(askerName(own!, agents)).toBeUndefined();
    expect(askerName(sub!, [])).toBeUndefined();
  });
});

describe("step counters with archived steps (Earlier work)", () => {
  const routine: Task["routine"] = {
    routineId: "small-feature",
    name: "small-feature",
    whenToUse: "",
    guidelines: "",
    baseVersion: 1,
    modified: false,
    custom: false,
    steps: [
      { id: "s1", title: "Understand", detail: "" },
      { id: "s2", title: "Implement", detail: "" },
      { id: "s3", title: "Test", detail: "" },
    ],
  };
  const ARCHIVED = "2026-11-15T12:00:00.000Z";
  // 5 top-level steps: s1, s2 (with s2.s1) and s3 archived; s4 done and s5 active are current
  const steps: Task["steps"] = [
    { stepId: "s1", status: "done", archivedAt: ARCHIVED },
    { stepId: "s2", status: "done", archivedAt: ARCHIVED },
    { stepId: "s2.s1", status: "done", archivedAt: ARCHIVED },
    { stepId: "s3", status: "skipped", archivedAt: ARCHIVED },
    { stepId: "s4", status: "done" },
    { stepId: "s5", status: "active" },
  ];

  it("counts only the current top-level steps", () => {
    const t = task({ routine, steps });
    expect(unarchived(steps).map((s) => s.stepId)).toEqual(["s4", "s5"]);
    expect(stepCount(t)).toBe(2);
    expect(stepProgress(t)).toEqual({ done: 1, total: 2 });
    expect(archivedCount(t)).toBe(3);
    expect(stepLineCount(t)).toBe(3);
  });

  it("counts 0 current steps when all are archived, without falling back to the routine", () => {
    const t = task({
      routine,
      steps: steps.map((s) => ({ ...s, status: "done" as const, archivedAt: ARCHIVED })),
    });
    expect(stepCount(t)).toBe(0);
    expect(stepProgress(t)).toEqual({ done: 0, total: 0 });
    expect(archivedCount(t)).toBe(5);
    expect(stepLineCount(t)).toBe(1);
  });

  it("counts the routine snapshot's steps before the first run, with no Earlier work line", () => {
    const t = task({ routine, steps: [] });
    expect(stepCount(t)).toBe(3);
    expect(stepProgress(t)).toEqual({ done: 0, total: 3 });
    expect(archivedCount(t)).toBe(0);
    expect(stepLineCount(t)).toBe(3);
    expect(stepCount(task())).toBe(0);
  });

  it("counts every top-level step when none is archived", () => {
    const t = task({ routine, steps: steps.map(({ stepId, status }) => ({ stepId, status })) });
    expect(stepCount(t)).toBe(5);
    expect(stepProgress(t)).toEqual({ done: 4, total: 5 });
    expect(stepLineCount(t)).toBe(5);
  });

  it("names the step at work in the steps bar, else the done count", () => {
    const at = (...status: Task["steps"][number]["status"][]) =>
      stepPosition(task({ routine, steps: status.map((st, i) => ({ stepId: `s${i + 1}`, status: st })) }));
    expect(at("done", "done", "active", "pending", "pending")).toEqual({ at: 3, total: 5 });
    expect(at("done", "waiting", "pending")).toEqual({ at: 2, total: 3 });
    expect(at("done", "done", "pending", "pending", "pending")).toEqual({ at: 2, total: 5 });
    expect(at("done", "skipped", "done")).toEqual({ at: 3, total: 3 });
    expect(stepPosition(task({ routine, steps }))).toEqual({ at: 2, total: 2 }); // archived ones don't count
  });
});
