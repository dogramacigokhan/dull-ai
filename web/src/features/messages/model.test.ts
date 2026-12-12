import type { AgentInfo, Conversation, PendingRequest, Task, ThreadEntry } from "@shared/types";
import { describe, expect, it } from "vitest";
import {
  briefSections,
  buildInbox,
  dayLabel,
  filterInbox,
  highlightParts,
  matchesQuery,
  parseAgentId,
  pickerLine,
  rowLine,
  searchWords,
  threadItems,
  WOKE_UP,
} from "./model";

const NOW = new Date(2026, 10, 13, 15, 0);
const at = (h: number, m = 0, day = 13) => new Date(2026, 10, day, h, m).toISOString();

const conv = (agentId: string, updatedAt: string, unread = 0): Conversation => ({
  agentId,
  title: agentId,
  unread,
  updatedAt,
});

const agent = (id: string, status: AgentInfo["status"], over: Partial<AgentInfo> = {}): AgentInfo => ({
  id,
  taskId: id === "dull" ? null : (id.split(":")[1] ?? null),
  role: id === "dull" ? "dull" : id.startsWith("sub:") ? "subagent" : "coordinator",
  name: id,
  model: "opus",
  status,
  startedAt: at(9),
  ...over,
});

const request = (kind: PendingRequest["kind"], agentId?: string): PendingRequest => ({
  id: "r1",
  kind,
  toolName: "Bash",
  title: "Claude wants to run a command",
  summary: "npm run build",
  input: {},
  canAlwaysAllow: true,
  ...(agentId ? { agentId } : {}),
  createdAt: at(14),
});

const task = (id: string, over: Partial<Task> = {}) =>
  ({ id, title: `Task ${id}`, pending: [], ...over }) as Task;

describe("parseAgentId", () => {
  it("routes the three id shapes and rejects anything else", () => {
    expect(parseAgentId("dull")).toEqual({ kind: "dull" });
    expect(parseAgentId("task:t1")).toEqual({ kind: "coordinator", taskId: "t1" });
    expect(parseAgentId("sub:t1:abc")).toEqual({ kind: "subagent", taskId: "t1", sdkTaskId: "abc" });
    expect(parseAgentId("task:")).toBeNull();
    expect(parseAgentId("other")).toBeNull();
  });
});

describe("buildInbox", () => {
  const input = {
    conversations: [
      conv("task:old", at(9), 1),
      conv("sub:live:x", at(14, 30)),
      conv("dull", at(14, 50), 2),
      conv("task:live", at(10)),
      conv("task:new", at(14, 40)),
      conv("sub:new:y", at(11)),
      conv("sub:live:z", at(12)),
      conv("bogus", at(15), 5),
    ],
    agents: [
      agent("dull", "asleep"),
      agent("task:old", "done"),
      agent("task:live", "working"),
      agent("task:new", "idle"),
      agent("sub:live:x", "asleep"),
      agent("sub:live:z", "working"),
    ],
    tasks: [task("old"), task("live"), task("new")],
    projects: [],
  };

  it("pins Dull, puts active coordinators first, then the newest", () => {
    const inbox = buildInbox(input);
    expect(inbox.dull.conv.agentId).toBe("dull");
    expect(inbox.coordinators.map((c) => c.conv.agentId)).toEqual(["task:live", "task:new", "task:old"]);
  });

  it("groups sub-agents by task in the coordinators' order, active first inside a group", () => {
    const groups = buildInbox(input).subAgents;
    expect(groups.map((g) => g.taskId)).toEqual(["live", "new"]);
    expect(groups[0]?.title).toBe("Task live");
    expect(groups[0]?.items.map((i) => i.conv.agentId)).toEqual(["sub:live:z", "sub:live:x"]);
  });

  it("counts unread rows and awake agents, and skips unknown ids", () => {
    const inbox = buildInbox(input);
    expect(inbox.unread).toBe(3);
    expect(inbox.awake).toBe(3); // live (working), new (idle), sub z (working)
    expect(inbox.subAgents.flatMap((g) => g.items)).toHaveLength(3);
  });

  it("leaves out a build no agent touched (scripts only) until a session opens", () => {
    const build = task("b", { build: { by: "owner" }, sessionId: null, turns: 0 });
    const only = { conversations: [conv("task:b", at(14), 1)], agents: [], tasks: [build], projects: [] };
    expect(buildInbox(only).coordinators).toEqual([]);
    expect(buildInbox(only).unread).toBe(0);
    const asked = { ...only, tasks: [{ ...build, sessionId: "s1" }] };
    expect(buildInbox(asked).coordinators.map((c) => c.conv.agentId)).toEqual(["task:b"]);
  });

  it("always lists the Dull agent, asleep when the server has no row yet", () => {
    const inbox = buildInbox({ conversations: [], agents: [], tasks: [], projects: [] });
    expect(inbox.dull.conv.title).toBe("Dull");
    expect(inbox.dull.status).toBe("asleep");
  });

  it("finds what an agent waits on: the coordinator's own requests, a sub-agent's by its id", () => {
    const t = task("t1", { pending: [request("question"), request("approval", "sub:t1:s")] });
    const inbox = buildInbox({
      conversations: [conv("task:t1", at(14)), conv("sub:t1:s", at(14)), conv("sub:t1:q", at(14))],
      agents: [],
      tasks: [t],
      projects: [],
    });
    expect(inbox.coordinators[0]?.pending?.kind).toBe("question");
    expect(inbox.coordinators[0]?.status).toBe("needs-you");
    const subs = inbox.subAgents[0]?.items ?? [];
    expect(subs.find((i) => i.conv.agentId === "sub:t1:s")?.pending?.kind).toBe("approval");
    expect(subs.find((i) => i.conv.agentId === "sub:t1:q")?.pending).toBeUndefined();
  });

  it("shows the Dull agent's oldest card; it needs you then, unless it is working (its cards don't block it)", () => {
    const card = { ...request("approval"), id: "c1", summary: "echo hi" };
    const dull = (status: AgentInfo["status"], pending?: PendingRequest[]) =>
      buildInbox({
        conversations: [conv("dull", at(14))],
        agents: [agent("dull", status, { pending })],
        tasks: [],
        projects: [],
      }).dull;
    expect(dull("asleep", [card, { ...card, id: "c2" }]).pending?.id).toBe("c1");
    expect(dull("asleep", [card]).status).toBe("needs-you");
    expect(dull("idle", [card]).status).toBe("needs-you");
    expect(dull("working", [card]).status).toBe("working");
    expect(rowLine(dull("idle", [card]))).toEqual({ label: "Approval", tone: "amber", text: "echo hi" });
    expect(dull("idle", []).status).toBe("idle");
    expect(dull("asleep").pending).toBeUndefined();
  });
});

describe("list rows", () => {
  const build = (status: AgentInfo["status"], t: Partial<Task>, last = "Last words") =>
    buildInbox({
      conversations: [{ ...conv("task:t1", at(14)), lastMessage: last }],
      agents: [agent("task:t1", status)],
      tasks: [task("t1", t)],
      projects: [],
    }).coordinators[0]!;

  it("leads with what waits on the owner, then a failure, else the last message", () => {
    expect(rowLine(build("needs-you", { pending: [request("approval")] }))).toEqual({
      label: "Approval",
      tone: "amber",
      text: "npm run build",
    });
    expect(rowLine(build("failed", { error: "compile errors" }))).toEqual({
      label: "Failed",
      tone: "red",
      text: "compile errors",
    });
    expect(rowLine(build("asleep", {}))).toEqual({ text: "Last words" });
  });

  it("describes picker rows by state, project and request kind", () => {
    expect(pickerLine(build("needs-you", { pending: [request("question")] }), "Opus")).toEqual({
      label: "Needs you",
      tone: "amber",
      text: "question",
    });
    expect(pickerLine(build("idle", {}), "Opus").label).toBe("Awake");
  });

  it("names the project in a picker row unless the task title already starts with it", () => {
    const item = (title: string) =>
      buildInbox({
        conversations: [conv("task:t1", at(14))],
        agents: [agent("task:t1", "idle")],
        tasks: [task("t1", { title, projectId: "p" })],
        projects: [{ id: "p", name: "App", kind: "unity" } as never],
      }).coordinators[0]!;
    expect(pickerLine(item("Fix X"), "Opus").project?.name).toBe("App");
    expect(pickerLine(item("App: Fix X"), "Opus").project).toBeUndefined();
  });

  it("filters the picker by name, task or project and drops empty groups", () => {
    const inbox = buildInbox({
      conversations: [conv("dull", at(9)), conv("task:a", at(9)), conv("sub:a:x", at(9))],
      agents: [agent("sub:a:x", "working", { name: "coder" })],
      tasks: [task("a", { title: "Dark mode toggle", projectId: "p" })],
      projects: [{ id: "p", name: "MyApp" } as never],
    });
    const only = (q: string) => filterInbox(inbox, (i) => matchesQuery(i, q));
    expect(only("").dull).not.toBeNull();
    expect(only("myapp").dull).toBeNull();
    expect(only("myapp").coordinators).toHaveLength(1);
    expect(only("CODER").subAgents[0]?.items).toHaveLength(1);
    expect(only("nothing")).toEqual({ dull: null, coordinators: [], subAgents: [] });
  });
});

describe("threadItems", () => {
  const entry = (
    seq: number,
    event: ThreadEntry["event"],
    when = at(14),
    over: Partial<ThreadEntry> = {},
  ) => ({
    seq,
    agentId: "task:t1",
    at: when,
    event,
    ...over,
  });

  it("shows each (agentId, seq) once and only Messages rows", () => {
    const rows = [
      entry(1, { kind: "user", text: "Why?" }),
      entry(1, { kind: "user", text: "Why?" }),
      entry(2, { kind: "tool", toolUseId: "u", name: "Read", summary: "", input: {}, parentToolUseId: null }),
      entry(3, { kind: "text", text: "Because.", parentToolUseId: null }),
    ];
    expect(threadItems(rows, NOW).map((i) => i.kind)).toEqual(["day", "user", "agent"]);
  });

  it("leaves out a message the owner took back, and its day when nothing else is on it", () => {
    const rows = [
      entry(1, { kind: "user", text: "Old" }, at(16, 0, 12)),
      entry(2, { kind: "text", text: "Hi", parentToolUseId: null }),
      entry(3, { kind: "user", text: "Edit me" }),
      entry(4, { kind: "user_withdrawn", seq: 3 }),
      entry(5, { kind: "user_withdrawn", seq: 1 }),
    ];
    expect(threadItems(rows, NOW).map((i) => i.kind)).toEqual(["day", "agent"]);
    expect(threadItems(rows.slice(0, 3), NOW).at(-1)).toMatchObject({ kind: "user", seq: 3 });
  });

  it("separates days and marks the wake row, errors and relayed messages", () => {
    const items = threadItems(
      [
        entry(1, { kind: "text", text: "Done.", parentToolUseId: null }, at(16, 0, 12)),
        entry(2, { kind: "user", text: "Why?" }, at(14), { via: "coordinator" }),
        entry(3, { kind: "system", text: WOKE_UP }),
        entry(4, { kind: "system", text: "Error: boom" }),
        entry(5, { kind: "system", text: "Relaying your message to coder" }),
      ],
      NOW,
    );
    expect(items.filter((i) => i.kind === "day").map((i) => i.label)).toEqual(["Yesterday", "Today"]);
    expect(items.find((i) => i.kind === "user")).toMatchObject({ via: true });
    expect(items.filter((i) => i.kind === "system").map((i) => i.tone)).toEqual(["wake", "error", "info"]);
  });

  it("shows a question at its ask with its answer attached, and leaves out other requests", () => {
    const question = { ...request("question"), id: "q1", toolName: "AskUserQuestion" };
    const items = threadItems(
      [
        entry(1, { kind: "text", text: "Two ways to go", parentToolUseId: null }),
        entry(2, { kind: "request", request: question }),
        entry(3, { kind: "request", request: request("approval") }),
        entry(4, { kind: "request_resolved", requestId: "r1", decision: "allow" }),
        entry(
          5,
          { kind: "request_resolved", requestId: "q1", decision: "answered", note: "A" },
          at(15, 0, 14),
        ),
      ],
      NOW,
    );
    expect(items.map((i) => i.kind)).toEqual(["day", "agent", "question"]);
    expect(items[2]?.kind === "question" && [items[2].at, items[2].resolution]).toEqual([
      at(14),
      { at: at(15, 0, 14), decision: "answered", note: "A", answer: undefined },
    ]);
  });

  it("shows an extension's rows: one per ext + key that later rows update in place, a row without a key each time", () => {
    const row = (text: string, key?: string) =>
      ({ kind: "ext", ext: "alpha", type: "job", text, ...(key ? { key } : {}) }) as const;
    const items = threadItems(
      [
        entry(1, row("Job started", "j1")),
        entry(2, row("Note")),
        entry(3, row("Job done", "j1"), at(14, 3)),
        entry(4, row("Note")),
      ],
      NOW,
    );
    expect(items.map((i) => i.kind === "ext" && i.row.text)).toEqual([false, "Job done", "Note", "Note"]);
    expect(items[1]).toEqual({
      kind: "ext",
      key: "task:t1:1",
      at: at(14),
      row: row("Job done", "j1"),
      taskId: "t1",
    });
  });

  it("labels older days by weekday, then by date", () => {
    expect(dayLabel(at(9, 0, 13), NOW)).toBe("Today");
    expect(dayLabel(at(9, 0, 10), NOW)).toBe("Tue");
    expect(dayLabel(at(9, 0, 2), NOW)).toBe("Nov 2");
  });
});

describe("briefSections", () => {
  it("reads the server's headings and bullets, skipping empty sections", () => {
    const text =
      "## Now\n- Step 2: active\n- ETA 15:40\n\n## Recent decisions\n\n## Open questions\n* Per line or per order?";
    expect(briefSections(text)).toEqual([
      { title: "Now", items: ["Step 2: active", "ETA 15:40"] },
      { title: "Open questions", items: ["Per line or per order?"] },
    ]);
    expect(briefSections("")).toEqual([]);
  });
});

describe("search helpers", () => {
  it("matchesQuery: every word, in any field (task ref too)", () => {
    const inbox = buildInbox({
      conversations: [conv("task:a", at(9))],
      agents: [],
      tasks: [task("a", { title: "Dark mode toggle", projectId: "p", num: 66 })],
      projects: [{ id: "p", name: "MyApp" } as never],
    });
    const item = inbox.coordinators[0]!;
    expect(matchesQuery(item, "myapp toggle")).toBe(true);
    expect(matchesQuery(item, "d-0066")).toBe(true);
    expect(matchesQuery(item, "myapp login")).toBe(false);
  });
  it("highlightParts marks every word, any case, longest first", () => {
    expect(highlightParts("Search the Messages list", searchWords("message  SEARCH messages"))).toEqual([
      { text: "Search", hit: true },
      { text: " the ", hit: false },
      { text: "Messages", hit: true },
      { text: " list", hit: false },
    ]);
    expect(highlightParts("a (b) c", searchWords("(b)"))).toEqual([
      { text: "a ", hit: false },
      { text: "(b)", hit: true },
      { text: " c", hit: false },
    ]);
    expect(highlightParts("plain", [])).toEqual([{ text: "plain", hit: false }]);
  });
});
