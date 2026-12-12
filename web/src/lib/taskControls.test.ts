import type { Task } from "@shared/types";
import { describe, expect, it } from "vitest";
import { DESTRUCTIVE, taskControls, type Control } from "./taskControls";

type Shape = Pick<Task, "status" | "pausedFor" | "build" | "sessionId" | "turns">;

const agentTask = (over: Partial<Shape>): Shape => ({
  status: "running",
  sessionId: "s1",
  turns: 1,
  ...over,
});
// a build no agent touched (isScriptOnly)
const scriptOnly = (over: Partial<Shape>): Shape => ({
  status: "running",
  build: { by: "owner" },
  sessionId: null,
  turns: 0,
  ...over,
});

describe("taskControls", () => {
  const cases: [string, Shape, Control[]][] = [
    ["running", agentTask({ status: "running" }), ["pause", "stop"]],
    ["waiting", agentTask({ status: "waiting" }), ["pause", "stop"]],
    ["running build, no agent", scriptOnly({ status: "running" }), ["stop"]],
    ["queued", agentTask({ status: "queued" }), ["removeFromQueue"]],
    ["paused", agentTask({ status: "paused" }), ["resume", "markDone", "stop", "delete"]],
    [
      "paused by the owner",
      agentTask({ status: "paused", pausedFor: "owner" }),
      ["resume", "markDone", "stop", "delete"],
    ],
    [
      "paused for a restart",
      agentTask({ status: "paused", pausedFor: "restart" }),
      ["markDone", "stop", "delete"],
    ],
    ["paused build, no agent", scriptOnly({ status: "paused" }), ["markDone", "stop", "delete"]],
    ["review", agentTask({ status: "review" }), ["markDone", "delete"]],
    ["failed", agentTask({ status: "failed" }), ["retry", "markDone", "delete"]],
    ["failed build, no agent", scriptOnly({ status: "failed" }), ["markDone", "delete"]],
    ["stopped", agentTask({ status: "stopped" }), ["resume", "markDone", "moveToDraft", "delete"]],
    [
      "stopped build with an agent",
      agentTask({ status: "stopped", build: { by: "owner" } }),
      ["resume", "markDone", "delete"],
    ],
    ["stopped build, no agent", scriptOnly({ status: "stopped" }), ["markDone", "delete"]],
    ["done", agentTask({ status: "done" }), ["delete"]],
    ["draft", agentTask({ status: "draft", sessionId: null, turns: 0 }), []],
  ];

  it.each(cases)("%s", (_name, task, expected) => {
    const controls = taskControls(task);
    expect(controls).toEqual(expected);
    // the destructive ones always come last (the menu puts a separator before them)
    const first = controls.findIndex((c) => DESTRUCTIVE.has(c));
    if (first >= 0) expect(controls.slice(first).every((c) => DESTRUCTIVE.has(c))).toBe(true);
  });
});
