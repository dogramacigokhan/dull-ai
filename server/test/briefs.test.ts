import { describe, expect, it } from "vitest";
import type { MilestoneReport, Task, TaskEvent } from "../../shared/types.ts";
import {
  BRIEF_LIMITS, briefPatch, briefUpdatedSince, capBrief, CHAT_LIMITS, continuationNote, hhmm, mergeBrief, nowFromReport, otherTasksNote,
  parseBrief, readBrief, recentChat, renderBrief, rewriteBrief, updateBrief, type BriefSections,
} from "../src/briefs.ts";
import { draftTask } from "../src/store.ts";

const empty: BriefSections = { goal: [], now: [], done: [], remaining: [], decisions: [], facts: [], openQuestions: [] };

describe("brief markdown (the diary)", () => {
  it("renders the sections in diary order and parses them back (other text is ignored)", () => {
    const s: BriefSections = { ...empty, goal: ["Ship login"], now: ["Step 2 active"], decisions: ["Use zod", "Keep JSON files"], facts: ["Port 4280"] };
    const md = renderBrief(s);
    expect(md).toBe("## Goal & plan\n- Ship login\n\n## Now\n- Step 2 active\n\n## Decisions\n- Use zod\n- Keep JSON files\n\n## Important facts\n- Port 4280");
    expect(parseBrief(`# Title\nintro\n${md}\n## Other\n- dropped`)).toEqual(s);
  });
  it("an old brief (Recent decisions) still parses", () => {
    expect(parseBrief("## Now\n- a\n\n## Recent decisions\n- d1\n\n## Open questions\n- q1")).toEqual({ ...empty, now: ["a"], decisions: ["d1"], openQuestions: ["q1"] });
  });
});

describe("capBrief (the server caps length)", () => {
  it("one line per item, cut to the line limit; empty items dropped", () => {
    const out = capBrief({ ...empty, now: ["a\n  b", "", "x".repeat(500)] });
    expect(out.now[0]).toBe("a b");
    expect(out.now).toHaveLength(2);
    expect(out.now[1].length).toBe(BRIEF_LIMITS.line);
  });
  it("items per section: keeps the newest Done and Decisions (the end), the first of the others", () => {
    const n = (k: string, c: number) => Array.from({ length: c }, (_, i) => `${k}${i}`);
    const out = capBrief({ ...empty, now: n("n", 9), done: n("x", 30), decisions: n("d", 20), openQuestions: n("q", 12) });
    expect(out.now).toEqual(n("n", BRIEF_LIMITS.now));
    expect(out.done).toEqual(n("x", 30).slice(-BRIEF_LIMITS.done));
    expect(out.decisions).toEqual(n("d", 20).slice(-BRIEF_LIMITS.decisions));
    expect(out.openQuestions).toHaveLength(BRIEF_LIMITS.openQuestions);
  });
  it("total length: drops the oldest Done first, then the oldest decisions; Now and the goal stay", () => {
    const long = (p: string, c = 20) => Array.from({ length: c }, (_, i) => `${p}${i} ${"y".repeat(220)}`);
    const out = capBrief({ goal: long("g", 3), now: long("n", 5), done: long("x"), remaining: long("r", 5), decisions: long("d", 15), facts: long("f", 5), openQuestions: [] });
    expect(renderBrief(out).length).toBeLessThanOrEqual(BRIEF_LIMITS.total);
    expect(out.now).toHaveLength(5);
    expect(out.goal).toHaveLength(3);
    expect(out.remaining).toHaveLength(5);
    if (out.done.length) expect(out.done.at(-1)!.startsWith("x19")).toBe(true);
    if (out.decisions.length) expect(out.decisions.at(-1)!.startsWith("d14")).toBe(true);
  });
});

describe("briefPatch (update_brief input)", () => {
  it("arrays as given, markdown strings split into lines, unknown keys (e.g. headings) ignored", () => {
    expect(briefPatch({ now: ["a"], facts: "- Port 4280\n- Never read D:/creds\n\n", "Goal & plan": "- x" })).toEqual({
      now: ["a"], facts: ["Port 4280", "Never read D:/creds"],
    });
    expect(briefPatch({ "Goal & plan": "- x", Now: "y" })).toEqual({});
  });
});

describe("mergeBrief", () => {
  it("given sections replace, omitted ones stay", () => {
    const prev: BriefSections = { ...empty, now: ["old now"], decisions: ["d1"], openQuestions: ["q1"], facts: ["f1"] };
    expect(mergeBrief(prev, { now: ["new now"], openQuestions: [] })).toEqual({ ...prev, now: ["new now"], openQuestions: [] });
    expect(mergeBrief(prev, { now: undefined })).toEqual(prev);
  });
});

describe("nowFromReport (milestone touch)", () => {
  it("step title, status, bullets and ETA", () => {
    const t = { steps: [{ stepId: "s1", status: "active" }], routine: { steps: [{ id: "s1", title: "Build", detail: "" }] } } as unknown as Task;
    const r: MilestoneReport = { stepId: "s1", status: "active", bullets: ["Compiling", "2 warnings"], etaAt: "2026-11-13T15:30:00.000Z", at: "2026-11-13T15:00:00.000Z" };
    const now = nowFromReport(t, r);
    expect(now[0]).toMatch(/^Step "Build": active \(\d\d:\d\d\)$/);
    expect(now.slice(1, 3)).toEqual(["Compiling", "2 warnings"]);
    expect(now[3]).toMatch(/^ETA \d\d:\d\d$/);
    expect(nowFromReport(t, { ...r, stepId: "task", etaAt: null })[0]).toMatch(/^Whole task: active/);
  });
});

describe("otherTasksNote (a woken coordinator's heads-up)", () => {
  let n = 0;
  const task = (status: Task["status"], over: Partial<Task> = {}): Task =>
    ({ ...draftTask(`T${++n}`, "", null), id: `t_${n}`, num: n, status, projectId: "web", updatedAt: `2026-11-24T10:0${n % 10}:00.000Z`, ...over });

  it("lists the project's other running, waiting, queued and paused tasks, busiest first", () => {
    const me = task("running");
    const tasks = [me, task("paused"), task("done"), task("running"), task("review"), task("queued", { title: "Build\nnow" }), task("running", { projectId: "dull" })];
    expect(otherTasksNote(me, tasks).split("\n")).toEqual([
      "## Other running tasks in this project",
      expect.stringContaining("check before"),
      '- d-0004 "T4" (t_4) · running',
      '- d-0006 "Build now" (t_6) · queued',
      '- d-0002 "T2" (t_2) · paused',
    ]);
  });

  it("shows at most 6, is empty when there are none, and matches by folder without a project", () => {
    const me = task("running");
    const many = Array.from({ length: 8 }, () => task("running"));
    const lines = otherTasksNote(me, [me, ...many]).split("\n");
    expect(lines.filter((l) => l.startsWith("- d-"))).toHaveLength(6);
    expect(lines.at(-1)).toBe("- and 2 more");
    expect(otherTasksNote(me, [me, task("done")])).toBe("");
    const loose = task("running", { projectId: null, folder: "/p" });
    expect(otherTasksNote(loose, [loose, task("running", { projectId: null, folder: "/p" }), task("running", { projectId: null, folder: "/q" })]))
      .toContain("## Other running tasks in this folder");
  });
});

describe("rewriteBrief (the server's own edit, e.g. a migration's path mapping)", () => {
  it("changes the text but not the time it was updated, so it doesn't count as the agent's update", () => {
    const id = "agent_rewrite_test";
    expect(rewriteBrief(id, (t) => t + "x")).toBe(false); // no brief yet
    updateBrief(id, { facts: ["Repo at D:/P/X"] });
    const before = readBrief(id);
    const since = Date.parse(before.updatedAt) + 1;
    expect(rewriteBrief(id, (t) => t.replace("D:/P/X", "/Users/me/P/X"))).toBe(true);
    const after = readBrief(id);
    expect(after.text).toContain("Repo at /Users/me/P/X");
    expect(after.updatedAt).toBe(before.updatedAt);
    expect(briefUpdatedSince(id, since)).toBe(false);
    expect(rewriteBrief(id, (t) => t)).toBe(false); // nothing changed
  });
});

describe("recentChat (a fresh session's view of what reached the owner)", () => {
  const AT = "2026-11-28T10:00:00.000Z";
  const log = (...events: TaskEvent[]) => events.map((event, i) => ({ seq: i + 1, at: AT, event }));
  const ask = (id: string, agentId?: string): TaskEvent => ({
    kind: "request",
    request: {
      id, kind: "question", toolName: "AskUserQuestion", title: "Claude has a question", summary: "", input: {}, canAlwaysAllow: false, agentId,
      createdAt: AT, questions: [{ question: "Ship it?", header: "Ship", options: [], multiSelect: false }],
    },
  });

  it("the owner's messages, the coordinator's own text and its questions with the answer, oldest first", () => {
    const rows = recentChat(log(
      { kind: "user", text: "Did you check the logs?\nAnd the config?" },
      { kind: "text", text: "Checking.", parentToolUseId: null },
      { kind: "text", text: "inside a tool call", parentToolUseId: "tu_1" },
      { kind: "system", text: "Woke up" },
      ask("q1"),
      { kind: "request_resolved", requestId: "q1", decision: "answered", answer: { answers: { "Ship it?": "Yes" }, annotations: { "Ship it?": { notes: "today" } } } },
      { kind: "text", text: "[Dull] server line", parentToolUseId: null },
      { kind: "text", text: "Logs are clean.", parentToolUseId: null, reply: { to: [1] } },
    ));
    const t = hhmm(AT);
    expect(rows).toEqual([
      `- ${t} Owner: Did you check the logs? And the config?`,
      `- ${t} You: Checking.`,
      `- ${t} You asked: Ship it? → Owner: Yes · note: today`,
      `- ${t} You (reply): Logs are clean.`,
    ]);
  });

  it("leaves out withdrawn messages and sub-agent rows; an unanswered question has no answer", () => {
    const rows = recentChat(log(
      { kind: "user", text: "taken back" },
      { kind: "user_withdrawn", seq: 1 },
      { kind: "user", text: "to the sub-agent", agentId: "sub:t_1:a1" },
      { kind: "text", text: "sub-agent text", parentToolUseId: null, agentId: "sub:t_1:a1" },
      ask("q2", "sub:t_1:a1"),
      ask("q3", "task:t_1"),
      { kind: "request_resolved", requestId: "q3", decision: "cancelled" },
    ));
    expect(rows).toEqual([`- ${hhmm(AT)} You asked: Ship it?`]);
  });

  it("keeps the newest rows, each clipped; the oldest go first when the whole is too long", () => {
    const msgs = (n: number, len: number) => log(...Array.from({ length: n }, (_, i): TaskEvent => ({ kind: "user", text: `m${i} ${"x".repeat(len)}` })));
    const short = recentChat(msgs(30, 10));
    expect(short).toHaveLength(CHAT_LIMITS.rows);
    expect(short.at(-1)).toContain("Owner: m29 ");
    const long = recentChat(msgs(30, 1000));
    expect(long.length).toBeLessThan(CHAT_LIMITS.rows);
    expect(long.at(-1)).toContain("Owner: m29 ");
    expect(long.every((r) => r.length <= CHAT_LIMITS.row + 20)).toBe(true);
    expect(long.join("\n").length).toBeLessThanOrEqual(CHAT_LIMITS.total);
  });

  it("continuationNote has the section only when there are rows, before the current state", () => {
    const t = { ...draftTask("Chat", "Do it", null), id: "t_chat" };
    const without = continuationNote("task:t_chat", t, "state", "Go on");
    expect(without).not.toContain("## Recent chat");
    const note = continuationNote("task:t_chat", t, "state", "Go on", undefined, ["- 10:00 Owner: hi"]);
    expect(note).toMatch(/## Your diary[\s\S]*## Recent chat \(newest last\)\n.+\n- 10:00 Owner: hi\n\n## Current state/);
    expect(note.endsWith("---\n\nGo on")).toBe(true);
  });

  it("continuationNote lists the owner's messages still waiting for a reply, after the chat", () => {
    const t = { ...draftTask("Chat", "Do it", null), id: "t_chat" };
    expect(continuationNote("task:t_chat", t, "state", "Go on")).not.toContain("## Unanswered messages");
    const note = continuationNote("task:t_chat", t, "state", "Go on", undefined, ["- 10:00 Owner: hi"], [{ seq: 7, at: AT, text: "hi" }]);
    expect(note).toMatch(/## Recent chat[\s\S]*## Unanswered messages\n.+\n- message 7 \(\d\d:\d\d\): «hi»\nAnswer with the reply tool \(to: \[7\]\)\.\n\n## Current state/);
  });
});
