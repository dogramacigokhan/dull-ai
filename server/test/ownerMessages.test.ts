// The owner's messages reach the coordinator wrapped with their number and where to answer (ownerReplies.ts ownerMessage), on
// every path of agent.ts deliver(), and stay open in Task.unanswered; the thread's user row stays the raw text. The SDK's
// query() is faked (it records what the session is sent and emits the messages a test feeds it; createSdkMcpServer hands
// it the dull tools, so a test can call reply as the agent would), and so is the autopilot's script run (it waits until the
// test lets it end).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import type { Project, Task } from "../../shared/types.ts";
import { db, draftTask, getTask, readEvents } from "../src/store.ts";
import { ownerMessage } from "../src/messages.ts";
import { message, messageCoordinator, pumpQueue, sendNow, SENT_NOW_ROW, start, withdrawQueued } from "../src/agent.ts";

type Tool = { name: string; handler: (args: unknown, extra: unknown) => Promise<{ content: { text: string }[]; isError?: boolean }> };

const fake = vi.hoisted(() => {
  class FakeQuery {
    /** The dull MCP tools this session was given. */
    tools: Tool[] = [];
    /** Every user message the session was sent, in order. */
    sent: string[] = [];
    /** Their uuids (command_lifecycle frames name them). */
    uuids: string[] = [];
    private out: unknown[] = [];
    private wake: (() => void) | null = null;
    constructor(prompt: AsyncIterable<{ message: { content: unknown }; uuid?: string }>) {
      void (async () => { for await (const m of prompt) { this.sent.push(String(m.message.content)); this.uuids.push(m.uuid ?? ""); } })();
    }
    emit(m: unknown) { this.out.push(m); this.wake?.(); }
    async *[Symbol.asyncIterator]() {
      while (true) {
        if (this.out.length) { yield this.out.shift(); continue; }
        await new Promise<void>((r) => (this.wake = r));
      }
    }
    interrupt() { return Promise.resolve(); }
    cancelAsyncMessage() { return Promise.resolve(true); }
    setPermissionMode() { return Promise.resolve(); }
    close() {}
    /** Call a dull tool as the agent would. */
    call(name: string, args: unknown) { return this.tools.find((x) => x.name === name)!.handler(args, {}); }
  }
  return { FakeQuery, sessions: [] as FakeQuery[], endChain: null as null | ((runs: unknown[]) => void) };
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
vi.mock("../src/scripts.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/scripts.ts")>()),
  runChain: () => new Promise((resolve) => (fake.endChain = resolve)),
}));

const folder = fs.mkdtempSync(path.join(os.tmpdir(), "dull-owner-")).replace(/\\/g, "/");
db.settings.maxParallel = 0; // no working-tasks limit: tasks left running by one test never hold up the next

const AT = "2026-11-15T09:00:00.000Z";
function task(extra: Partial<Task>): Task {
  const t: Task = { ...draftTask("T", "Do it", null), folder, ...extra };
  db.tasks.push(t);
  return t;
}
/** A task whose session is closed (it ran, then its process idled out): a message resumes it. */
const asleep = (extra: Partial<Task> = {}) => task({ status: "review", startedAt: AT, sessionId: "sess", turns: 1, ...extra });
const userRows = (t: Task) => readEvents(t.id).flatMap((e) => (e.event.kind === "user" ? [e.event.text] : []));
const lastSession = () => fake.sessions.at(-1)!;
/** What the newest session has been sent, once the fake read it from the prompt stream. */
async function sentTo(q = lastSession(), count = 1) {
  await vi.waitFor(() => expect(q.sent.length).toBeGreaterThanOrEqual(count));
  return q.sent;
}
const WRAP_HEAD = "[Dull] The owner wrote in your Messages thread";
/** The owner's row with this text. */
const rowOf = (t: Task, text: string) => readEvents(t.id).find((e) => e.event.kind === "user" && e.event.text === text)!;
/** What the coordinator gets for the owner's row with this text: the envelope with its number and time. */
const wrapped = (t: Task, text: string) => { const e = rowOf(t, text); return ownerMessage(text, e.seq, e.at); };
/** Task.unanswered's seqs. */
const openSeqs = (t: Task) => (t.unanswered ?? []).map((x) => x.seq);
const systemRows = (t: Task) => readEvents(t.id).flatMap((e) => (e.event.kind === "system" ? [e.event.text] : []));
/** A session's init that advertises command_lifecycle frames (queued owner messages). */
const init = { type: "system", subtype: "init", model: "m", session_id: "sess", cwd: folder, mcp_servers: [], skills: [], capabilities: ["msg_lifecycle_v1"] };

describe("deliver: the coordinator gets the wrapped text, the thread shows the raw text", () => {
  it("wake (resume with brief + state) and then live push", async () => {
    const t = asleep();
    const row = messageCoordinator(t.id, "  Which port?  ");
    expect(row.event).toMatchObject({ kind: "user", text: "Which port?" });
    expect(row.seq).toBe(rowOf(t, "Which port?").seq);
    const q = lastSession();
    const [wake] = await sentTo(q);
    expect(wake).toMatch(/^\[Dull\] You just woke up/);
    expect(wake.endsWith(`---\n\n${wrapped(t, "Which port?")}`)).toBe(true);

    message(t.id, "And the host?"); // the session is open now: pushed into it
    expect((await sentTo(q, 2))[1]).toBe(wrapped(t, "And the host?"));
    expect(userRows(t)).toEqual(["Which port?", "And the host?"]);
    expect(openSeqs(t)).toEqual([rowOf(t, "Which port?").seq, rowOf(t, "And the host?").seq]); // open until a reply
  });

  it("held during a handoff turn, then pushed when the handoff is postponed", async () => {
    const t = asleep();
    message(t.id, "Start", false); // not the owner's words: no reply due at this turn's end
    const q = lastSession();
    await sentTo(q);
    // a turn ends above the context reset threshold: the server asks for a handoff (diary + confirm) before anything else
    q.emit({ type: "assistant", parent_tool_use_id: null, message: { content: [], usage: { input_tokens: db.settings.contextReset.tokens + 1 } } });
    q.emit({ type: "result", subtype: "success", is_error: false, result: "ok", total_cost_usd: 0, duration_ms: 1, num_turns: 1, modelUsage: {} });
    expect((await sentTo(q, 2))[1]).toMatch(/^\[Dull\] Context handoff/);

    message(t.id, "Still there?"); // during the handoff turn: held for after it
    expect(q.sent).toHaveLength(2);
    q.emit({ type: "result", subtype: "success", is_error: false, result: "", total_cost_usd: 0, duration_ms: 1, num_turns: 1, modelUsage: {} }); // no confirm: postponed
    expect((await sentTo(q, 3))[2]).toBe(wrapped(t, "Still there?"));
    expect(userRows(t)).toEqual(["Start", "Still there?"]);
  });

  it("fresh session after a context reset (continuation note)", async () => {
    const t = asleep({ sessionId: null });
    message(t.id, "Go on");
    const [first] = await sentTo();
    expect(first).toMatch(/^\[Dull\] You are continuing after a context reset/);
    expect(first.endsWith(`---\n\n${wrapped(t, "Go on")}`)).toBe(true);
    expect(userRows(t)).toEqual(["Go on"]);
  });

  it("fresh on wake (handed over at an idle close, long ago)", async () => {
    const t = asleep({ handoffAt: "2026-01-01T00:00:00.000Z" });
    messageCoordinator(t.id, "Morning");
    const [first] = await sentTo();
    expect(first).toMatch(/^\[Dull\] You are continuing after a context reset/);
    expect(first.endsWith(wrapped(t, "Morning"))).toBe(true);
    expect(userRows(t)).toEqual(["Morning"]);
  });

  it("queued behind its exclusive project, then delivered when the project frees up", async () => {
    const p = { id: "p_owner", name: "P", path: folder, kind: "web", description: "", exclusive: true, createdAt: AT } as Project;
    db.projects.push(p);
    const holder = task({ projectId: p.id, folder: null, status: "running", startedAt: AT });
    const t = asleep({ projectId: p.id, folder: null });
    const sessions = fake.sessions.length;
    message(t.id, "After that one");
    expect(t.status).toBe("queued");
    expect(t.queuedMessages).toEqual([wrapped(t, "After that one")]);
    expect(fake.sessions).toHaveLength(sessions);

    holder.status = "done";
    pumpQueue();
    const [wake] = await sentTo();
    expect(wake.endsWith(wrapped(t, "After that one"))).toBe(true);
    expect(userRows(t)).toEqual(["After that one"]); // no second row when the queue delivers it
  });

  it("held while autopilot runs the scripts, then in the session it opens", async () => {
    const t = task({
      routine: {
        routineId: "", name: "R", whenToUse: "", guidelines: "", baseVersion: 0, modified: false, custom: false,
        steps: [{ id: "s1", title: "Build", detail: "", script: { run: "echo hi" } }, { id: "s2", title: "Check", detail: "" }],
      },
    });
    start(t.id);
    await vi.waitFor(() => expect(fake.endChain).not.toBeNull());
    const sessions = fake.sessions.length;
    message(t.id, "Skip the build");
    expect(fake.sessions).toHaveLength(sessions); // no session yet: held for the one autopilot opens
    fake.endChain!([]);
    await vi.waitFor(() => expect(fake.sessions).toHaveLength(sessions + 1));
    const [first] = await sentTo();
    expect(first.endsWith(wrapped(t, "Skip the build"))).toBe(true);
    expect(userRows(t)).toEqual(["Skip the build"]);
  });

  it("a never-started task: begins with the task prompt + the message", async () => {
    const t = task({ status: "queued" });
    message(t.id, "Also the docs");
    const [first] = await sentTo();
    expect(first.endsWith(`\n\n${wrapped(t, "Also the docs")}`)).toBe(true);
    expect(userRows(t)).toEqual(["Also the docs"]);
  });

  it("Start's plain \"Continue.\" is not the owner's words: sent as is", async () => {
    const t = asleep({ status: "stopped" });
    start(t.id);
    const [wake] = await sentTo();
    expect(wake.endsWith("---\n\nContinue.")).toBe(true);
    expect(wake).not.toContain(WRAP_HEAD);
    expect(userRows(t)).toEqual(["Continue."]);
    expect(t.unanswered).toBeUndefined(); // nothing to answer
  });
});

describe("Task.unanswered", () => {
  it("a queued message the owner takes back is no longer open", async () => {
    const t = asleep();
    message(t.id, "Start", false);
    const q = lastSession();
    await sentTo(q);
    q.emit(init);
    message(t.id, "One more thing"); // the turn runs: it waits in the CLI's queue
    await sentTo(q, 2);
    q.emit({ type: "command_lifecycle", command_uuid: q.uuids[1], state: "queued" });
    await vi.waitFor(() => expect(t.queuedInputs).toHaveLength(1));
    const seq = rowOf(t, "One more thing").seq;
    expect(openSeqs(t)).toEqual([seq]);
    expect(await withdrawQueued(t.id, seq, false)).toMatchObject({ withdrawn: [seq] });
    expect(t.unanswered).toBeUndefined();
  });
});

describe("reply", () => {
  it("covers the open messages: a text row with reply.to, partial keeps them open, a wrong number sends nothing", async () => {
    const t = asleep();
    message(t.id, "Which port?");
    const q = lastSession();
    await sentTo(q);
    message(t.id, "And the host?");
    const [a, b] = [rowOf(t, "Which port?").seq, rowOf(t, "And the host?").seq];

    const ack = await q.call("reply", { text: "Checking both.", partial: true });
    expect(ack.content[0].text).toMatch(new RegExp(`^Sent to the owner\\. Still open: message ${a} .*«Which port\\?»; message ${b} `));
    expect(openSeqs(t)).toEqual([a, b]);

    const wrong = await q.call("reply", { text: "Port 4280.", to: [9999] });
    expect(wrong.isError).toBe(true);
    expect(wrong.content[0].text).toContain(`Open: message ${a}, message ${b}`);

    // a full reply: the result says not to restate it (d-0161), with what is still open
    expect((await q.call("reply", { text: "Port 4280.", to: [a] })).content[0].text).toMatch(new RegExp(`^Sent to the owner; it's in their chat\\. .* Still open: message ${b} `));
    // endTurn (d-0161): Claude Code ends the turn after it (_meta); an error never carries it
    const last = await q.call("reply", { text: "localhost.", to: [b, a], endTurn: true });
    expect(last).toMatchObject({ content: [{ text: "Sent to the owner; it's in their chat. Your turn ends now." }], _meta: { "claude/endTurn": true } });
    for (const bad of [{ text: " ", endTurn: true }, { text: "Hm.", to: [9999], endTurn: true }]) {
      const r = await q.call("reply", bad);
      expect(r.isError).toBe(true);
      expect(r).not.toHaveProperty("_meta");
    }
    expect(t.unanswered).toBeUndefined();
    expect(t.lastText).toBe("localhost.");
    const replies = readEvents(t.id).flatMap((e) => (e.event.kind === "text" && e.event.reply ? [[e.event.text, e.event.reply]] : []));
    expect(replies).toEqual([
      ["Checking both.", { to: [a, b], partial: true }],
      ["Port 4280.", { to: [a] }],
      ["localhost.", { to: [b, a] }], // an answered one still counts: a follow-up answer
    ]);
    expect(getTask(t.id).unanswered).toBeUndefined();
  });
});

describe("the turn-end gate: an owner message the agent took in and left unanswered", () => {
  const result = (uuids?: string[]) => ({
    type: "result", subtype: "success", is_error: false, result: "ok", total_cost_usd: 0, duration_ms: 1, num_turns: 1, modelUsage: {},
    ...(uuids ? { user_message_uuids: uuids } : {}),
  });
  const SENT_BACK = /^\[Dull\] Your turn ended, but the owner is still waiting for your answer to:/;

  it("is sent back twice, then the turn ends with the message marked not answered", async () => {
    const t = asleep();
    message(t.id, "Which port?");
    const q = lastSession();
    await sentTo(q);
    const seq = rowOf(t, "Which port?").seq;
    q.emit(result());
    const back = (await sentTo(q, 2))[1];
    expect(back).toMatch(SENT_BACK);
    expect(back).toContain(`- message ${seq} (`);
    expect(getTask(t.id)).toMatchObject({ status: "running", unanswered: [{ seq, sentBack: 1 }] });
    q.emit(result());
    expect((await sentTo(q, 3))[2]).toMatch(SENT_BACK);
    q.emit(result());
    await vi.waitFor(() => expect(t.unanswered).toEqual([{ seq, sentBack: 2, gaveUp: true }]));
    expect(q.sent).toHaveLength(3);
    expect(t.status).not.toBe("running");
    expect(systemRows(t).filter((x) => x.startsWith("Sent back to answer your message ("))).toHaveLength(2);
    expect(systemRows(t).some((x) => x.startsWith("The agent ended its turn without answering your message ("))).toBe(true);
  });

  it("a reply closes it: the turn ends as usual", async () => {
    const t = asleep();
    message(t.id, "Which port?");
    const q = lastSession();
    await sentTo(q);
    await q.call("reply", { text: "4280." });
    q.emit(result());
    await vi.waitFor(() => expect(t.status).not.toBe("running"));
    expect(q.sent).toHaveLength(1);
    expect(t.unanswered).toBeUndefined();
  });

  it("waits while another input is queued: that turn's end sends back both", async () => {
    const t = asleep();
    message(t.id, "Which port?");
    const q = lastSession();
    await sentTo(q);
    message(t.id, "And the host?"); // pushed while the turn runs
    await sentTo(q, 2);
    q.emit(result([q.uuids[0]]));
    q.emit(result([q.uuids[1]]));
    const back = (await sentTo(q, 3))[2];
    expect(back).toMatch(SENT_BACK);
    expect(back).toContain(`to: [${rowOf(t, "Which port?").seq}, ${rowOf(t, "And the host?").seq}]`);
  });

  it("a turn whose model never ran (num_turns 0) didn't answer it: the next turn's end sends it back (d-0161)", async () => {
    const t = asleep();
    message(t.id, "Which port?");
    const q = lastSession();
    await sentTo(q);
    q.emit({ ...result([q.uuids[0]]), num_turns: 0 }); // e.g. the resumed CLI's turn for a closed session's notification
    await vi.waitFor(() => expect(readEvents(t.id).some((e) => e.event.kind === "result")).toBe(true));
    expect(q.sent).toHaveLength(1);
    q.emit(result()); // the turn that ran: it echoes nothing, and still takes the held message
    expect((await sentTo(q, 2))[1]).toMatch(SENT_BACK);
  });

  it("a partial reply waits while background work holds the end, not after it", async () => {
    const t = asleep();
    message(t.id, "Which port?");
    const q = lastSession();
    await sentTo(q);
    await q.call("reply", { text: "Checking with a sub-agent.", partial: true });
    q.emit({ type: "system", subtype: "background_tasks_changed", tasks: [{ task_id: "bg1", task_type: "local_agent", description: "Look" }] });
    q.emit(result());
    await vi.waitFor(() => expect(t.turns).toBe(2));
    expect(q.sent).toHaveLength(1);
    expect(t).toMatchObject({ status: "running", unanswered: [{ seq: rowOf(t, "Which port?").seq, sentBack: 0 }] });
    q.emit({ type: "system", subtype: "background_tasks_changed", tasks: [] }); // it ended, and no turn came: the end applies now
    await vi.waitFor(() => expect(q.sent).toHaveLength(2), { timeout: 6000 });
    expect(q.sent[1]).toMatch(SENT_BACK);
  });
});

describe("Send now", () => {
  it("interrupts the turn: its result is quiet, the task keeps running, the queued message runs next", async () => {
    const t = asleep();
    message(t.id, "Start", false);
    const q = lastSession();
    await sentTo(q);
    q.emit(init);
    message(t.id, "Look at this first");
    await sentTo(q, 2);
    const seq = rowOf(t, "Look at this first").seq;
    await expect(sendNow(t.id, seq)).rejects.toMatchObject({ status: 404 }); // the CLI hasn't said it's queued yet
    q.emit({ type: "command_lifecycle", command_uuid: q.uuids[1], state: "queued" });
    await vi.waitFor(() => expect(t.queuedInputs).toHaveLength(1));

    const interrupt = vi.spyOn(q, "interrupt");
    expect((await sendNow(t.id, seq)).id).toBe(t.id);
    expect(interrupt).toHaveBeenCalledTimes(1);
    expect(systemRows(t)).toContain(SENT_NOW_ROW);
    q.emit({
      type: "result", subtype: "error_during_execution", is_error: true, errors: [], total_cost_usd: 0, duration_ms: 1, num_turns: 1,
      modelUsage: {}, user_message_uuids: [q.uuids[0]],
    });
    await vi.waitFor(() => expect(t.turns).toBe(2));
    expect(readEvents(t.id).some((e) => e.event.kind === "result" || e.event.kind === "status")).toBe(false);
    expect(t.status).toBe("running");

    q.emit({ type: "command_lifecycle", command_uuid: q.uuids[1], state: "started" }); // its own turn
    await vi.waitFor(() => expect(t.queuedInputs).toBeUndefined());
    await expect(sendNow(t.id, seq)).rejects.toMatchObject({ status: 409 }); // already taken in
    expect(interrupt).toHaveBeenCalledTimes(1);
  });
});
