// Context reset with a confirmed handoff (agent.ts finishHandoff / handoffAtMilestone): after the confirm, the fresh session
// starts at once while the task has work of its own; otherwise the owner's push is re-armed; a fresh session that never
// starts fails the task. The SDK's query() is faked as in ownerMessages.test.ts, and createSdkMcpServer hands the routines
// tools to the fake session, so a test can call them the way the agent would.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import type { PushKind, Task } from "../../shared/types.ts";
import { db, draftTask, getTask, readEvents } from "../src/store.ts";
import { coordinatorId, getAgent } from "../src/agents.ts";
import { updateBrief } from "../src/briefs.ts";
import { CONTINUE_MESSAGE, CONTINUE_MS, message } from "../src/agent.ts";

type Tool = { name: string; handler: (args: unknown, extra: unknown) => Promise<{ content: { text: string }[] }> };

const fake = vi.hoisted(() => {
  class FakeQuery {
    /** Every user message the session was sent, in order. */
    sent: string[] = [];
    /** The routines MCP tools this session was given. */
    tools: Tool[] = [];
    private out: unknown[] = [];
    private wake: (() => void) | null = null;
    constructor(prompt: AsyncIterable<{ message: { content: unknown } }>) {
      void (async () => { for await (const m of prompt) this.sent.push(String(m.message.content)); })();
    }
    emit(m: unknown) { this.out.push(m); this.wake?.(); }
    async *[Symbol.asyncIterator]() {
      while (true) {
        if (this.out.length) { yield this.out.shift(); continue; }
        await new Promise<void>((r) => (this.wake = r));
      }
    }
    interrupt() { return Promise.resolve(); }
    setPermissionMode() { return Promise.resolve(); }
    close() {}
    /** Call a routines tool as the agent would. */
    call(name: string, args: unknown) { return this.tools.find((x) => x.name === name)!.handler(args, {}); }
  }
  return { FakeQuery, sessions: [] as FakeQuery[], pushes: [] as [string, PushKind][] };
});

vi.mock("@anthropic-ai/claude-agent-sdk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@anthropic-ai/claude-agent-sdk")>()),
  createSdkMcpServer: (o: { name: string; tools: unknown[] }) => ({ type: "sdk", name: o.name, instance: {}, tools: o.tools }),
  query: ({ prompt, options }: { prompt: AsyncIterable<SDKUserMessage>; options: { mcpServers: { dull: { tools: Tool[] } } } }) => {
    const q = new fake.FakeQuery(prompt);
    q.tools = options.mcpServers.dull.tools;
    fake.sessions.push(q);
    return q;
  },
}));
vi.mock("../src/attention.ts", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/attention.ts")>();
  return { ...real, schedulePush: (id: string, kind: PushKind) => { fake.pushes.push([id, kind]); real.schedulePush(id, kind); } };
});

const folder = fs.mkdtempSync(path.join(os.tmpdir(), "dull-handoff-")).replace(/\\/g, "/");
db.settings.maxParallel = 0;
afterEach(() => { vi.useRealTimers(); });

const AT = "2026-11-17T09:00:00.000Z";
const ROUTINE = {
  routineId: "", name: "R", whenToUse: "", guidelines: "", baseVersion: 0, modified: false, custom: false,
  steps: [{ id: "s1", title: "Build", detail: "" }, { id: "s2", title: "Check", detail: "" }],
};
/** A started task whose session is asleep, its routine's steps done as given (the rest pending). */
function asleep(done: string[] = []): Task {
  const t: Task = {
    ...draftTask("T", "Do it", null), folder, status: "paused", startedAt: AT, sessionId: "sess", turns: 1, routine: ROUTINE,
    steps: ROUTINE.steps.map((s) => ({ stepId: s.id, status: done.includes(s.id) ? "done" as const : "pending" as const })),
  };
  db.tasks.push(t);
  return t;
}
const lastSession = () => fake.sessions.at(-1)!;
async function sentTo(q = lastSession(), count = 1) {
  await vi.waitFor(() => expect(q.sent.length).toBeGreaterThanOrEqual(count));
  return q.sent;
}
const OVER = () => db.settings.contextReset.tokens + 1;
const usage = (tokens: number) => ({ type: "assistant", parent_tool_use_id: null, message: { content: [], usage: { input_tokens: tokens } } });
const said = (text: string) => ({ type: "assistant", parent_tool_use_id: null, message: { content: [{ type: "text", text }] } });
const RESULT = { type: "result", subtype: "success", is_error: false, result: "ok", total_cost_usd: 0, duration_ms: 1, num_turns: 1, modelUsage: {} };
const INIT = { type: "system", subtype: "init", session_id: "s2", model: "m", cwd: "x", skills: [], mcp_servers: [] };
const systemRows = (t: Task) => readEvents(t.id).flatMap((e) => (e.event.kind === "system" ? [e.event.text] : []));
const kinds = (t: Task) => readEvents(t.id).map((e) => e.event.kind);
const LEAD = /^\[Dull\] You are continuing after a context reset/;

/** Wake the task, end a turn above the threshold (the turn-end rule sets its status) and wait for the handoff request. */
async function askedAtTurnEnd(t: Task) {
  message(t.id, "Go", false); // not the owner's words: no reply due at the turn end (ownerReplies.ts)
  const q = lastSession();
  await sentTo(q);
  q.emit(usage(OVER()));
  q.emit(RESULT);
  expect((await sentTo(q, 2))[1]).toMatch(/^\[Dull\] Context handoff/);
  return q;
}
/** The agent's side of a handoff: diary first, then the confirm. */
async function confirm(t: Task, q = lastSession()) {
  updateBrief(coordinatorId(t.id), { now: ["Handing over"] });
  const out = await q.call("confirm_handoff", { ready: true });
  expect(out.content[0].text).toMatch(/^Confirmed/);
}

describe("threshold handoff at a turn end", () => {
  it("steps still open (paused): the fresh session starts at once", async () => {
    const t = asleep(["s1"]);
    const q = await askedAtTurnEnd(t);
    expect(getTask(t.id).status).toBe("paused");
    await confirm(t, q);
    const sessions = fake.sessions.length;
    q.emit(said("Handing over."));
    q.emit(RESULT);
    await vi.waitFor(() => expect(fake.sessions).toHaveLength(sessions + 1));
    const [first] = await sentTo();
    expect(first).toMatch(LEAD);
    expect(first.endsWith(CONTINUE_MESSAGE)).toBe(true);
    expect(q.sent).toHaveLength(2); // the old session gets nothing more
    expect(systemRows(t).some((x) => x.startsWith("Context reset"))).toBe(true);
    expect(getTask(t.id).status).toBe("running");
  });

  it("every step done: no fresh session, the owner's push is re-armed", async () => {
    const t = asleep(["s1", "s2"]);
    const q = await askedAtTurnEnd(t);
    expect(getTask(t.id).status).toBe("done");
    await confirm(t, q);
    const sessions = fake.sessions.length;
    const pushes = fake.pushes.length;
    q.emit(said("Handing over.")); // the handoff turn flips the task to running: the push scheduled at the turn end is dropped
    q.emit(RESULT);
    await vi.waitFor(() => expect(systemRows(t).some((x) => x.startsWith("Context reset"))).toBe(true));
    expect(fake.sessions).toHaveLength(sessions);
    expect(getTask(t.id).status).toBe("done");
    expect(fake.pushes.slice(pushes)).toEqual([[t.id, "done"]]);
  });
});

describe("a confirmed handoff leaves the task paused only when it waits on the owner", () => {
  it("a step reported waiting (blocked on the owner, or the owner paused it): no fresh session, the push is re-armed", async () => {
    const t = asleep(["s1"]);
    t.steps[1].status = "waiting";
    const q = await askedAtTurnEnd(t);
    expect(getTask(t.id).status).toBe("paused");
    await confirm(t, q);
    const sessions = fake.sessions.length;
    const pushes = fake.pushes.length;
    q.emit(said("Handing over."));
    q.emit(RESULT);
    await vi.waitFor(() => expect(systemRows(t).some((x) => x.startsWith("Context reset"))).toBe(true));
    expect(fake.sessions).toHaveLength(sessions);
    expect(getTask(t.id).status).toBe("paused");
    expect(getTask(t.id).sessionId).toBeNull();
    expect(fake.pushes.slice(pushes)).toEqual([[t.id, "paused"]]);
  });
});

describe("told a handoff is coming while sub-agents run (handoffNotice), then the turn ends (d-0044)", () => {
  const bg = (ids: string[]) => ({
    type: "system", subtype: "background_tasks_changed", tasks: ids.map((id) => ({ task_id: id, task_type: "local_agent", description: "Review", ambient: false })),
  });
  /** Woken, above the threshold with a background sub-agent: the report's result carries the notice, then the sub-agent ends. */
  async function noticed() {
    const t = asleep();
    message(t.id, "Go", false); // not the owner's words: no reply due at the turn end
    const q = lastSession();
    await sentTo(q);
    q.emit(bg(["a1"]));
    q.emit(usage(OVER()));
    await vi.waitFor(() => expect(getAgent(coordinatorId(t.id))?.context?.used).toBe(OVER()));
    const out = await q.call("report_progress", { stepId: "s1", status: "done", bullets: ["Built"], etaMinutes: 5 });
    expect(out.content.map((c) => c.text).join("\n")).toContain("never end your turn just to wait for it");
    q.emit(bg([]));
    return { t, q };
  }
  const statuses = (t: Task) => readEvents(t.id).flatMap((e) => (e.event.kind === "status" ? [e.event.status] : []));

  it("still due at the turn end (diary updated, turn ended): the ask comes in that turn end, then a fresh session at once", async () => {
    const { t, q } = await noticed();
    updateBrief(coordinatorId(t.id), { now: ["Waiting for the handoff"] });
    q.emit(said("Brief updated, ready for the handoff."));
    q.emit(RESULT);
    expect((await sentTo(q, 2))[1]).toMatch(/^\[Dull\] Context handoff/);
    await confirm(t, q);
    const sessions = fake.sessions.length;
    q.emit(said("Handing over."));
    q.emit(RESULT);
    await vi.waitFor(() => expect(fake.sessions).toHaveLength(sessions + 1));
    expect((await sentTo())[0]).toMatch(LEAD);
    expect(getTask(t.id).status).toBe("running");
  });

  it("no longer due (its session compacted below the threshold): told to carry on in that turn end, never paused, once", async () => {
    const { t, q } = await noticed();
    q.emit(usage(99_000)); // the CLI's auto-compaction at the hard limit
    q.emit(said("Ready for the handoff."));
    q.emit(RESULT);
    expect((await sentTo(q, 2))[1]).toMatch(/^\[Dull\] Context: no handoff is coming/);
    expect(systemRows(t)).toContain("No handoff due · context 99k · told to carry on");
    expect(getTask(t.id).status).toBe("running");
    expect(statuses(t)).not.toContain("paused");
    q.emit(said("Waiting for the owner."));
    q.emit(RESULT); // a second plain pause: an ordinary one
    await vi.waitFor(() => expect(getTask(t.id).status).toBe("paused"));
    expect(q.sent).toHaveLength(2);
    expect(systemRows(t).filter((x) => x.startsWith("No handoff due"))).toHaveLength(1);
  });

  it("a settled end that waits on the owner spends the notice: a later plain pause is an ordinary one", async () => {
    const { t, q } = await noticed();
    q.emit(usage(99_000));
    await q.call("report_progress", { stepId: "s2", status: "waiting", bullets: ["Needs the owner's approval"], etaMinutes: 5 });
    q.emit(RESULT);
    await vi.waitFor(() => expect(getTask(t.id).status).toBe("paused"));
    await q.call("report_progress", { stepId: "s2", status: "active", bullets: ["Approved"], etaMinutes: 5 });
    q.emit(said("Which colour, A or B?")); // a later turn the CLI starts itself, ending in a plain pause
    q.emit(RESULT);
    await vi.waitFor(() => expect(statuses(t).filter((x) => x === "paused")).toHaveLength(2));
    expect(q.sent).toHaveLength(1);
    expect(systemRows(t).some((x) => x.startsWith("No handoff due"))).toBe(false);
  });
});

describe("the fresh session's watchdog", () => {
  it("no init within CONTINUE_MS: the task fails with the stuck error", async () => {
    const t = asleep(["s1"]);
    const q = await askedAtTurnEnd(t);
    await confirm(t, q);
    const sessions = fake.sessions.length;
    vi.useFakeTimers();
    q.emit(RESULT);
    await vi.waitFor(() => expect(fake.sessions).toHaveLength(sessions + 1));
    vi.advanceTimersByTime(CONTINUE_MS);
    const after = getTask(t.id);
    expect(after.status).toBe("failed");
    expect(after.error).toMatch(/didn't start within 5 minutes/);
    expect(kinds(t).at(-1)).toBe("status");
  });

  it("an init before then: it stays running", async () => {
    const t = asleep(["s1"]);
    const q = await askedAtTurnEnd(t);
    await confirm(t, q);
    const sessions = fake.sessions.length;
    vi.useFakeTimers();
    q.emit(RESULT);
    await vi.waitFor(() => expect(fake.sessions).toHaveLength(sessions + 1));
    lastSession().emit(INIT);
    await vi.waitFor(() => expect(getTask(t.id).sessionId).toBe("s2"));
    vi.advanceTimersByTime(CONTINUE_MS);
    expect(getTask(t.id).status).toBe("running");
  });
});

describe("threshold handoff at a milestone (rides on report_progress)", () => {
  /** A woken task mid-turn above the threshold that reports s1 done: the request comes back on the report's result. */
  async function rideAsked() {
    const t = asleep();
    message(t.id, "Go", false); // not the owner's words: no reply due at the turn end
    const q = lastSession();
    await sentTo(q);
    q.emit(usage(OVER()));
    await vi.waitFor(() => expect(getAgent(coordinatorId(t.id))?.context?.used).toBe(OVER()));
    const out = await q.call("report_progress", { stepId: "s1", status: "done", bullets: ["Built"], etaMinutes: 5 });
    expect(out.content.map((c) => c.text).join("\n")).toContain("Context handoff");
    return { t, q };
  }

  it("confirmed: the turn ends and a fresh session continues at once", async () => {
    const { t, q } = await rideAsked();
    await confirm(t, q);
    const sessions = fake.sessions.length;
    q.emit(RESULT);
    await vi.waitFor(() => expect(fake.sessions).toHaveLength(sessions + 1));
    expect((await sentTo())[0]).toMatch(LEAD);
    expect(q.sent).toHaveLength(1);
  });

  it("not confirmed: an ordinary turn end with a postponed row, no fresh session", async () => {
    const { t, q } = await rideAsked();
    const sessions = fake.sessions.length;
    q.emit(said("Carrying on with my own work."));
    q.emit(RESULT);
    await vi.waitFor(() => expect(systemRows(t)).toContain("Handoff postponed: no confirmation"));
    expect(kinds(t)).toEqual(expect.arrayContaining(["text", "result", "status"]));
    expect(getTask(t.id).status).toBe("paused");
    expect(fake.sessions).toHaveLength(sessions);
    expect((await sentTo(q, 2))[1]).toMatch(/^\[Dull\] Context handoff/); // asked again at the turn end
  });
});
