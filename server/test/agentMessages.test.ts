// Agent-to-agent messages: the loop guard, the target's prompt, routing + rows in both threads.
import { describe, expect, it } from "vitest";
import type { Task } from "../../shared/types.ts";
import { agentTarget, awaitedBy, inboundText, listAgentsText, MESSAGE_LIMIT, rateCheck, sendAgentMessage } from "../src/agentMessages.ts";
import { taskRef } from "../../shared/taskRef.ts";
import { db, draftTask, readEvents } from "../src/store.ts";
import { LOCAL_NAME } from "../src/util.ts";

describe("rateCheck (loop guard per sender -> target pair)", () => {
  it("allows the limit per window, then refuses; old sends fall out of the window", () => {
    let times: number[] = [];
    for (let i = 0; i < MESSAGE_LIMIT.count; i++) {
      const r = rateCheck(times, 1000 + i);
      expect(r.ok).toBe(true);
      times = r.times;
    }
    expect(rateCheck(times, 2000).ok).toBe(false);
    expect(rateCheck(times, 1000 + MESSAGE_LIMIT.windowMs).ok).toBe(true); // the first one expired
  });
});

describe("inboundText", () => {
  it("names the sender and how to reply", () => {
    const text = inboundText("task:t1", '"Fix login" · MyApp', "What is the endpoint?", true);
    expect(text).toContain('Message from another agent: "Fix login" · MyApp (agent id "task:t1")');
    expect(text).toContain('message_agent to: "task:t1" (it is waiting for your answer)');
  });
});

describe("sendAgentMessage", () => {
  const started = (title: string): Task => {
    const t = draftTask(title, "", null);
    t.status = "review";
    t.startedAt = "2026-11-13T10:00:00.000Z";
    db.tasks.push(t);
    return t;
  };
  const rows = (id: string) => readEvents(id).map((e) => e.event).filter((e) => e.kind === "agent_message");

  it("logs an out row in the sender's thread and an in row in the target's; expectReply makes the sender wait", () => {
    const a = started("A"), b = started("B");
    expect(sendAgentMessage(`task:${a.id}`, `task:${b.id}`, "Which port?", true)).toContain(`Sent to "B" (${taskRef(b.num)})`);
    expect(rows(a.id)).toEqual([{ kind: "agent_message", dir: "out", peer: `task:${b.id}`, peerName: `"B" (${taskRef(b.num)})`, text: "Which port?", expectReply: true }]);
    expect(rows(b.id)[0]).toMatchObject({ dir: "in", peer: `task:${a.id}`, text: "Which port?" });
    expect(awaitedBy(`task:${a.id}`)).toEqual([`task:${b.id}`]);
    sendAgentMessage(`task:${b.id}`, `task:${a.id}`, "4280", false); // the reply
    expect(awaitedBy(`task:${a.id}`)).toEqual([]);
  });
  it("refuses itself, unknown agents, unstarted tasks and empty text", () => {
    const a = started("C");
    const draft = draftTask("D", "", null);
    db.tasks.push(draft);
    expect(() => sendAgentMessage(`task:${a.id}`, `task:${a.id}`, "hi", false)).toThrow(/That's you/);
    expect(() => sendAgentMessage(`task:${a.id}`, "sub:x:y", "hi", false)).toThrow(/Unknown agent/);
    expect(() => sendAgentMessage(`task:${a.id}`, "task:nope", "hi", false)).toThrow(/No task/);
    expect(() => sendAgentMessage(`task:${a.id}`, `task:${draft.id}`, "hi", false)).toThrow(/hasn't started/);
    expect(() => sendAgentMessage(`task:${a.id}`, "dull", "  ", false)).toThrow(/Empty/);
  });
  it("a done task's coordinator is listed (status done) and takes messages: a message reopens it", () => {
    const a = started("G"), b = started("H");
    b.status = "done";
    expect(listAgentsText(`task:${a.id}`)).toContain(`- task:${b.id} · coordinator of "H" (${taskRef(b.num)}) · done`);
    expect(sendAgentMessage(`task:${a.id}`, `task:${b.id}`, "How did you fix it?", true)).toContain('Sent to "H"');
    expect(rows(b.id)[0]).toMatchObject({ dir: "in", peer: `task:${a.id}`, text: "How did you fix it?" });
  });
  it("a build no agent touched is no agent: running ones listed apart, finished ones left out, messages refused", () => {
    const a = started("I");
    const b = started("iOS build · Development");
    b.status = "running";
    b.build = { by: "owner" };
    const failed = started("iOS build · Release");
    failed.status = "failed";
    failed.build = { by: "owner" };
    const text = listAgentsText(`task:${a.id}`);
    expect(text).not.toContain('coordinator of "iOS build');
    expect(text).toContain("Builds (scripts only: no agent, 0 tokens; they can't be messaged):\n" +
      `- task:${b.id} · build "iOS build · Development" (${taskRef(b.num)}) · scripts on ${LOCAL_NAME}, no agent · running`);
    expect(text).not.toContain(failed.id);
    expect(() => sendAgentMessage(`task:${a.id}`, `task:${b.id}`, "Status?", true))
      .toThrow(`"iOS build · Development" is a build (scripts on ${LOCAL_NAME}, no agent): there is no agent to message`);
    expect(() => sendAgentMessage(`task:${a.id}`, `task:${failed.id}`, "Why?", true)).toThrow(/is a build/);
    b.sessionId = "s1"; // the owner asked an agent: a coordinator like any other
    expect(listAgentsText(`task:${a.id}`)).toContain(`- task:${b.id} · coordinator of "iOS build · Development" (${taskRef(b.num)}) · running`);
  });
  it("takes a task ref as the target (owner, 2026-11-23): task:d-0042, d-0042 and d42 reach the same coordinator", () => {
    const a = started("J"), b = started("K");
    const ref = taskRef(b.num);
    for (const to of [`task:${ref}`, ref, `d${b.num}`]) expect(sendAgentMessage(`task:${a.id}`, to, "hi", false)).toContain(`Sent to "K" (${ref})`);
    expect(rows(a.id).map((r) => r.kind === "agent_message" && r.peer)).toEqual(Array(3).fill(`task:${b.id}`));
    expect(rows(b.id)).toHaveLength(3);
    expect(() => sendAgentMessage(`task:${a.id}`, taskRef(a.num), "hi", false)).toThrow(/That's you/);
    expect(agentTarget(` ${b.id} `, db.tasks)).toBe(`task:${b.id}`);
    for (const to of ["dull", "sub:x:y", "task:d-99999", "task:nope"]) expect(agentTarget(to, db.tasks)).toBe(to);
  });
  it("one message over the limit to the same agent within 10 minutes is refused with 'involve the owner'", () => {
    const a = started("E"), b = started("F");
    for (let i = 0; i < MESSAGE_LIMIT.count; i++) sendAgentMessage(`task:${a.id}`, `task:${b.id}`, `m${i}`, false, 5000 + i);
    expect(() => sendAgentMessage(`task:${a.id}`, `task:${b.id}`, "again", false, 6000)).toThrow(/involve the owner/);
    expect(() => sendAgentMessage(`task:${b.id}`, `task:${a.id}`, "other direction", false, 6000)).not.toThrow();
  });
});
