import { describe, expect, it } from "vitest";
import type { Conversation, PendingRequest, ThreadEntry } from "../../shared/types.ts";
import { parseAgentId, threadOf, toEntry, conversationAfter, lastPreview, questionAskers } from "../src/messages.ts";
import { fileSafe } from "../src/util.ts";

describe("parseAgentId (who a message goes to)", () => {
  it("routes the Dull agent, coordinators and sub-agents", () => {
    expect(parseAgentId("dull")).toEqual({ kind: "dull" });
    expect(parseAgentId("task:t_a-b_C")).toEqual({ kind: "coordinator", taskId: "t_a-b_C" });
    expect(parseAgentId("sub:t_x:a2293ea478c42ec0c")).toEqual({ kind: "subagent", taskId: "t_x", sdkTaskId: "a2293ea478c42ec0c" });
  });
  it("rejects anything else", () => {
    for (const id of ["", "Dull", "routines", "task:", "task:a:b", "sub:t_x", "sub:t_x:", "sub:a:b:c", "other:x"]) expect(parseAgentId(id)).toBeNull();
  });
});

describe("threadOf (which thread a task event belongs to)", () => {
  it("user / system rows: their agentId, else the coordinator", () => {
    expect(threadOf("t1", { kind: "user", text: "hi" })).toBe("task:t1");
    expect(threadOf("t1", { kind: "user", text: "hi", agentId: "sub:t1:a" })).toBe("sub:t1:a");
    expect(threadOf("t1", { kind: "system", text: "Woke up" })).toBe("task:t1");
    expect(threadOf("t1", { kind: "user_withdrawn", seq: 4 })).toBe("task:t1");
  });
  it("extensions' rows: the coordinator's thread", () => {
    expect(threadOf("t1", { kind: "ext", ext: "alpha", type: "job", text: "Job started" })).toBe("task:t1");
  });
  it("text rows: the coordinator's own, a sub-agent's when marked, none for unmapped sub-agent output", () => {
    expect(threadOf("t1", { kind: "text", text: "x", parentToolUseId: null })).toBe("task:t1");
    expect(threadOf("t1", { kind: "text", text: "x", parentToolUseId: "toolu_1", agentId: "sub:t1:a" })).toBe("sub:t1:a");
    expect(threadOf("t1", { kind: "text", text: "x", parentToolUseId: "toolu_1" })).toBeNull();
  });
  it("other events are not thread rows", () => {
    expect(threadOf("t1", { kind: "status", status: "review" })).toBeNull();
    expect(threadOf("t1", { kind: "tool", toolUseId: "u", name: "Read", summary: "", input: {}, parentToolUseId: null })).toBeNull();
  });
});

describe("threadOf: questions and their resolutions go to the asker's thread", () => {
  const req = (id: string, kind: PendingRequest["kind"], agentId?: string) => ({
    kind: "request" as const,
    request: { id, kind, toolName: "AskUserQuestion", title: "", summary: "", input: {}, canAlwaysAllow: false, createdAt: "", ...(agentId ? { agentId } : {}) },
  });
  it("a question request: its asker, else the coordinator; approvals and plans stay out", () => {
    expect(threadOf("t1", req("r1", "question"))).toBe("task:t1");
    expect(threadOf("t1", req("r1", "question", "sub:t1:a"))).toBe("sub:t1:a");
    expect(threadOf("t1", req("r2", "approval", "task:t1"))).toBeNull();
    expect(threadOf("t1", req("r3", "plan", "task:t1"))).toBeNull();
  });
  it("a resolution: its agentId; a legacy one: the asker of its question in the log; approvals: none", () => {
    const log = [req("q1", "question"), req("q2", "question", "sub:t1:a"), req("a1", "approval", "task:t1")].map((event) => ({ event }));
    const askers = questionAskers("t1", log);
    expect(askers).toEqual(new Map([["q1", "task:t1"], ["q2", "sub:t1:a"]]));
    expect(threadOf("t1", { kind: "request_resolved", requestId: "q9", decision: "answered", agentId: "task:t1" })).toBe("task:t1");
    expect(threadOf("t1", { kind: "request_resolved", requestId: "q1", decision: "answered", note: "Blue" }, askers)).toBe("task:t1");
    expect(threadOf("t1", { kind: "request_resolved", requestId: "q2", decision: "cancelled" }, askers)).toBe("sub:t1:a");
    expect(threadOf("t1", { kind: "request_resolved", requestId: "a1", decision: "allow" }, askers)).toBeNull();
    expect(threadOf("t1", { kind: "request_resolved", requestId: "q1", decision: "answered" })).toBeNull(); // live path: no map
  });
  it("question rows only create the list row: no preview or unread change", () => {
    const prev: Conversation = { agentId: "task:t1", title: "T", lastMessage: "x", unread: 1, updatedAt: "2026-11-13T09:00:00.000Z" };
    const at = "2026-11-13T10:00:00.000Z";
    const resolved = { kind: "request_resolved" as const, requestId: "q1", decision: "answered" as const, agentId: "task:t1", answer: { answers: { "Q?": "Blue" } } };
    for (const event of [req("q1", "question"), resolved]) {
      expect(conversationAfter(prev, { seq: 1, agentId: "task:t1", at, event }, "T")).toEqual(prev);
      expect(conversationAfter(undefined, { seq: 1, agentId: "task:t1", at, event }, "T")).toEqual({ agentId: "task:t1", title: "T", unread: 0, updatedAt: at });
    }
  });
});

describe("toEntry", () => {
  it("marks the owner's rows in sub-agent threads as via coordinator", () => {
    const e = { seq: 3, at: "2026-11-13T10:00:00.000Z" };
    expect(toEntry("sub:t1:a", { ...e, event: { kind: "user", text: "hi", agentId: "sub:t1:a" } }).via).toBe("coordinator");
    expect(toEntry("sub:t1:a", { ...e, event: { kind: "text", text: "ok", parentToolUseId: "u", agentId: "sub:t1:a" } }).via).toBeUndefined();
    expect(toEntry("task:t1", { ...e, event: { kind: "user", text: "hi" } }).via).toBeUndefined();
  });
});

describe("conversationAfter (list row after a thread row)", () => {
  const row = (event: ThreadEntry["event"], at = "2026-11-13T10:00:00.000Z"): ThreadEntry => ({ seq: 1, agentId: "task:t1", at, event });
  it("agent messages set the preview but add no unread (one per turn: bumpUnread); the owner's message clears it", () => {
    let c = conversationAfter(undefined, row({ kind: "text", text: "Done.\nAll   good", parentToolUseId: null }), "Fix crash");
    expect(c).toMatchObject({ agentId: "task:t1", title: "Fix crash", unread: 0, lastMessage: "Done. All good" });
    c = conversationAfter({ ...c, unread: 1 }, row({ kind: "text", text: "More", parentToolUseId: null }, "2026-11-13T10:01:00.000Z"), "Fix crash");
    expect(c).toMatchObject({ unread: 1, lastMessage: "More", updatedAt: "2026-11-13T10:01:00.000Z" });
    c = conversationAfter(c, row({ kind: "user", text: "thanks" }), "Fix crash");
    expect(c).toMatchObject({ unread: 0, lastMessage: "thanks" });
  });
  it("sub-agent threads never have unread", () => {
    const prev: Conversation = { agentId: "sub:t1:a", title: "coder · T", unread: 7, updatedAt: "2026-11-13T09:00:00.000Z" };
    const e: ThreadEntry = { seq: 2, agentId: "sub:t1:a", at: "2026-11-13T10:00:00.000Z", event: { kind: "text", text: "Reading X…", parentToolUseId: "u", agentId: "sub:t1:a" } };
    expect(conversationAfter(prev, e, "coder · T")).toMatchObject({ unread: 0, lastMessage: "Reading X…" });
  });
  it("system rows don't change preview or unread", () => {
    const prev: Conversation = { agentId: "task:t1", title: "Old", lastMessage: "x", unread: 2, updatedAt: "2026-11-13T09:00:00.000Z" };
    expect(conversationAfter(prev, row({ kind: "system", text: "Woke up · read brief + current state" }), "New")).toEqual({ ...prev, title: "New" });
  });
  it("agent-to-agent rows update the preview, not unread, and belong to the coordinator's thread", () => {
    const prev: Conversation = { agentId: "task:t1", title: "T", lastMessage: "x", unread: 1, updatedAt: "2026-11-13T09:00:00.000Z" };
    const ev = { kind: "agent_message" as const, dir: "in" as const, peer: "dull", peerName: "Dull agent", text: "Status?" };
    expect(threadOf("t1", ev)).toBe("task:t1");
    expect(conversationAfter(prev, row(ev), "T")).toMatchObject({ unread: 1, lastMessage: "From Dull agent: Status?" });
  });
});

describe("lastPreview (list preview after a user_withdrawn row)", () => {
  const at = "2026-11-13T10:00:00.000Z";
  const r = (seq: number, event: ThreadEntry["event"]): ThreadEntry => ({ seq, agentId: "task:t1", at, event });
  it("skips the withdrawn owner messages and rows without a preview", () => {
    const rows = [
      r(1, { kind: "text", text: "Working on it", parentToolUseId: null }), r(2, { kind: "user", text: "also X" }),
      r(3, { kind: "system", text: "note" }), r(4, { kind: "user", text: "and Y" }),
      r(5, { kind: "user_withdrawn", seq: 2 }), r(6, { kind: "user_withdrawn", seq: 4 }),
    ];
    expect(lastPreview(rows)).toBe("Working on it");
    expect(lastPreview(rows.filter((x) => x.seq !== 6))).toBe("and Y");
    expect(lastPreview([r(2, { kind: "user", text: "only" }), r(3, { kind: "user_withdrawn", seq: 2 })])).toBeUndefined();
  });
});

describe("fileSafe", () => {
  it("makes Windows-safe, distinct names for agent ids", () => {
    const ids = ["task:t_a", "sub:t_a:b_c", "sub:t_a_b:c", "dull", "a.b", "a%3Ab"];
    const names = ids.map(fileSafe);
    expect(new Set(names).size).toBe(ids.length);
    for (const n of names) expect(n).toMatch(/^[A-Za-z0-9_%-]+$/);
  });
});
