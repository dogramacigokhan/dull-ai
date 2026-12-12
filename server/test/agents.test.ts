// Agent tracking: the coordinator's AgentInfo from its task, sub-agents from the SDK's task_* messages.
import { describe, expect, it } from "vitest";
import type { PendingRequest, Task } from "../../shared/types.ts";
import { db, DEFAULT_MODELS } from "../src/store.ts";
import { coordinatorInfo, getAgent, subAgentModel, subAgentUpdate, syncTask, withPending, withStatusSince, type TaskMessage } from "../src/agents.ts";

const AT = "2026-11-13T14:00:00.000Z";
const OPUS = { model: "opus", effort: "xhigh" as const };

function task(extra: Partial<Task> = {}): Task {
  return {
    id: "t1", num: 1, title: "T", description: "", projectId: "p", folder: null, status: "running", permissionMode: "default", model: null, effort: null,
    sessionId: "s", steps: [], reports: [], etaAt: null, pending: [], suggestions: [], routineSuggestion: null, optimization: null,
    lastText: "", error: null, costUsd: 0, turns: 0, queuedMessages: [], createdAt: AT, updatedAt: AT, startedAt: AT, finishedAt: null,
    routine: { routineId: "r", name: "r", whenToUse: "", steps: [{ id: "s1", title: "Read the code", detail: "" }], guidelines: "", baseVersion: 1, modified: false, custom: false },
    ...extra,
  };
}
const req = (agentId?: string): PendingRequest =>
  ({ id: "req", kind: "approval", toolName: "Write", title: "Claude wants to write a.txt", summary: "", input: {}, canAlwaysAllow: false, agentId, createdAt: AT });

describe("coordinatorInfo", () => {
  it("working: the active step's title is its activity; model/effort from settings", () => {
    const a = coordinatorInfo(task({ steps: [{ stepId: "s1", status: "active" }] }), true, OPUS);
    expect(a).toEqual({ id: "task:t1", taskId: "t1", role: "coordinator", name: "Coordinator", model: "opus", effort: "xhigh", status: "working", activity: "Read the code", startedAt: AT });
  });
  it("needs-you only for its own requests; a sub-agent's request leaves it working", () => {
    expect(coordinatorInfo(task({ status: "waiting", pending: [req("task:t1")] }), true, OPUS)).toMatchObject({ status: "needs-you", activity: "Claude wants to write a.txt" });
    expect(coordinatorInfo(task({ status: "waiting", pending: [req("sub:t1:a1")] }), true, OPUS).status).toBe("working");
  });
  it("idle with a live process, asleep without; done and failed follow the task", () => {
    expect(coordinatorInfo(task({ status: "review" }), true, OPUS).status).toBe("idle");
    expect(coordinatorInfo(task({ status: "review" }), false, OPUS).status).toBe("asleep");
    expect(coordinatorInfo(task({ status: "done" }), false, OPUS).status).toBe("done");
    expect(coordinatorInfo(task({ status: "failed", error: "API error" }), false, OPUS)).toMatchObject({ status: "failed", activity: "API error" });
  });
  it("task overrides win", () => {
    expect(coordinatorInfo(task({ model: "sonnet", effort: "high" }), true, OPUS)).toMatchObject({ model: "sonnet", effort: "high" });
  });
});

describe("syncTask", () => {
  it("a build running scripts with no agent has no coordinator; one opening (live) or a session gives it one", () => {
    const t = task({ id: "b1", sessionId: null, build: { by: "owner" } });
    db.tasks.push(t);
    syncTask(t, true);
    expect(getAgent("task:b1")?.status).toBe("working");
    syncTask(t, false);
    expect(getAgent("task:b1")).toBeUndefined();
    t.sessionId = "s";
    syncTask(t, false);
    expect(getAgent("task:b1")?.role).toBe("coordinator");
  });
});

describe("subAgentModel", () => {
  it("the Agent call's model/effort win, then the agent definition's, then the coordinator's", () => {
    expect(subAgentModel("coder", { model: "haiku" }, DEFAULT_MODELS, OPUS)).toEqual({ model: "haiku", effort: "xhigh" });
    expect(subAgentModel("researcher", undefined, DEFAULT_MODELS, OPUS)).toEqual({ model: "sonnet" });
    expect(subAgentModel("Explore", { effort: "bogus" }, DEFAULT_MODELS, OPUS)).toEqual(OPUS);
    expect(subAgentModel("Explore", { model: "sonnet", effort: "low" }, DEFAULT_MODELS, OPUS)).toEqual({ model: "sonnet", effort: "low" });
  });
});

describe("subAgentUpdate", () => {
  const ctx = { taskId: "t1", at: AT, choice: { model: "haiku" }, parentId: "task:t1" };
  const msg = (m: Record<string, unknown>) => ({ uuid: "u", session_id: "s", type: "system", task_id: "a1", ...m }) as unknown as TaskMessage;
  const started = subAgentUpdate(undefined, msg({ subtype: "task_started", tool_use_id: "tu1", description: "Write the file", subagent_type: "mechanic", task_type: "local_agent" }), ctx)!;

  it("task_started creates a working sub-agent under its parent", () => {
    expect(started).toEqual({
      id: "sub:t1:a1", taskId: "t1", role: "subagent", name: "mechanic", subagentType: "mechanic", model: "haiku",
      status: "working", activity: "Write the file", startedAt: AT, parentId: "task:t1",
    });
  });
  it("task_progress sets the summary as activity and the tokens; ignored for unknown agents", () => {
    const p = msg({ subtype: "task_progress", description: "d", summary: "Editing  the file", usage: { total_tokens: 1200, tool_uses: 2, duration_ms: 900 } });
    expect(subAgentUpdate(started, p, ctx)).toMatchObject({ status: "working", activity: "Editing the file", tokens: 1200 });
    expect(subAgentUpdate(undefined, p, ctx)).toBeNull();
    expect(subAgentUpdate({ ...started, status: "done" }, p, ctx)!.status).toBe("done");
    expect(subAgentUpdate({ ...started, status: "needs-you" }, p, ctx)!.status).toBe("needs-you");
  });
  it("task_notification finishes it (completed/stopped -> done, failed -> failed)", () => {
    const n = (status: string, summary = "") => msg({ subtype: "task_notification", status, output_file: "", summary, usage: { total_tokens: 3000, tool_uses: 3, duration_ms: 5000 } });
    expect(subAgentUpdate(started, n("completed", "Wrote sub.txt"), ctx)).toMatchObject({ status: "done", activity: "Wrote sub.txt", tokens: 3000 });
    expect(subAgentUpdate(started, n("stopped"), ctx)).toMatchObject({ status: "done", activity: "Stopped" });
    expect(subAgentUpdate(started, n("failed", "Crashed"), ctx)).toMatchObject({ status: "failed", activity: "Crashed" });
  });
  it("task_updated maps the SDK status", () => {
    const u = (status: string) => msg({ subtype: "task_updated", patch: { status } });
    expect(subAgentUpdate(started, u("killed"), ctx)!.status).toBe("done");
    expect(subAgentUpdate(started, u("paused"), ctx)!.status).toBe("idle");
    expect(subAgentUpdate({ ...started, status: "needs-you" }, u("running"), ctx)!.status).toBe("needs-you");
  });
});

describe("withPending", () => {
  it("needs-you while one of the task's requests is its own, back to working after", () => {
    expect(withPending("working", true)).toBe("needs-you");
    expect(withPending("needs-you", false)).toBe("working");
    expect(withPending("done", true)).toBe("done");
  });
});

describe("withStatusSince", () => {
  const LATER = "2026-11-13T14:22:00.000Z";
  const info = (status: "working" | "asleep", statusSince?: string) => ({ ...coordinatorInfo(task(), true, OPUS), status, ...(statusSince ? { statusSince } : {}) });
  it("stamps a new agent and every status change", () => {
    expect(withStatusSince(undefined, info("working"), AT).statusSince).toBe(AT);
    expect(withStatusSince(info("working", AT), info("asleep"), LATER).statusSince).toBe(LATER);
  });
  it("keeps the time while the status stays (also when the update carries another one)", () => {
    expect(withStatusSince(info("working", AT), info("working", LATER), LATER).statusSince).toBe(AT);
    expect(withStatusSince(info("working"), info("working"), LATER)).not.toHaveProperty("statusSince"); // saved before S6
  });
});
