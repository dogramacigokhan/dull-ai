import type { PendingRequest, ScriptRun, TaskEvent, TaskEventEnvelope } from "@shared/types";
import { describe, expect, it } from "vitest";
import type { StepLine } from "@/components/steps";
import {
  activityCounts,
  buildFeed,
  currentSteps,
  foldActivity,
  NOTE_MAX,
  streamTail,
  toolCounts,
  withDays,
  type FeedItem,
} from "./model";

// Local-time stamps, so day separators don't depend on the machine's time zone.
const at = (day: number, hour: number, min = 0) => new Date(2026, 10, day, hour, min).toISOString();

let seq = 0;
const env = (event: TaskEvent, when = at(13, 10, seq)): TaskEventEnvelope => ({
  seq: ++seq,
  taskId: "t1",
  at: when,
  event,
});
const tool = (id: string, name: string, parent: string | null = null, input: unknown = {}): TaskEvent => ({
  kind: "tool",
  toolUseId: id,
  name,
  summary: `${name} ${id}`,
  input,
  parentToolUseId: parent,
});
const result = (id: string, preview = "ok", isError = false): TaskEvent => ({
  kind: "tool_result",
  toolUseId: id,
  isError,
  preview,
});

const shape = (items: FeedItem[]) =>
  items.map((i) =>
    i.kind === "tools"
      ? `tools:${i.calls.map((c) => c.toolUseId).join(",")}`
      : i.kind === "subagent"
        ? `sub:${i.type}:${i.calls.length}`
        : i.kind,
  );

describe("buildFeed", () => {
  it("groups consecutive coordinator tool calls until another row appears", () => {
    const feed = buildFeed([
      env({ kind: "text", text: "Mapping the code", parentToolUseId: null }),
      env(tool("a", "Read")),
      env(result("a")),
      env(tool("b", "Read")),
      env(tool("c", "Edit")),
      env({ kind: "text", text: "Done editing", parentToolUseId: null }),
      env(tool("d", "Bash")),
    ]);
    expect(shape(feed)).toEqual(["msg", "tools:a,b,c", "msg", "tools:d"]);
    const group = feed[1];
    expect(group?.kind === "tools" && group.calls[0]?.result).toEqual({ isError: false, preview: "ok" });
    expect(group?.kind === "tools" && toolCounts(group.calls)).toBe("Read ×2 · Edit");
  });

  it("folds a sub-agent's calls, nested agents and texts into one row without splitting the coordinator's group", () => {
    const feed = buildFeed([
      env(tool("ag", "Agent", null, { subagent_type: "Explore", description: "Map the login flow" })),
      env(tool("a", "Read")),
      env(tool("s1", "Grep", "ag")),
      env(tool("b", "Read")),
      env(tool("nested", "Agent", "ag", { subagent_type: "mechanic" })),
      env(tool("s2", "Edit", "nested")),
      env({ kind: "text", text: "Found 3 files", parentToolUseId: "ag", agentId: "sub:t1:x9" }),
      env(result("ag", "Found 3 files")),
    ]);
    expect(shape(feed)).toEqual(["sub:Explore:3", "tools:a,b"]);
    const sub = feed[0];
    expect(
      sub?.kind === "subagent" && [sub.description, sub.agentId, sub.lastText, sub.result?.preview],
    ).toEqual(["Map the login flow", "sub:t1:x9", "Found 3 files", "Found 3 files"]);
  });

  it("reads a background sub-agent's id from the Agent tool result", () => {
    const feed = buildFeed([
      env(tool("ag", "Agent", null, { subagent_type: "coder" })),
      env(result("ag", "Async agent launched. agentId: a1b2c3 (use SendMessage with to: 'a1b2c3')")),
    ]);
    expect(feed[0]?.kind === "subagent" && feed[0].agentId).toBe("sub:t1:a1b2c3");
  });

  it("turns decisions, reports, suggestions, guard blocks and statuses into one-row items; skips requests and steps", () => {
    const request: PendingRequest = {
      id: "r1",
      kind: "approval",
      toolName: "Bash",
      title: "Run a command",
      summary: "npm run build",
      input: {},
      canAlwaysAllow: true,
      createdAt: at(13, 10),
    };
    const feed = buildFeed([
      env({ kind: "status", status: "running", detail: 'Started with routine "small-feature"' }),
      env({ kind: "request", request }),
      env({ kind: "request_resolved", requestId: "r1", decision: "allow" }),
      env({ kind: "step", stepId: "s1", status: "done" }),
      env({
        kind: "report",
        report: { stepId: "s1", status: "done", bullets: ["Found it"], etaAt: null, at: at(13, 11) },
      }),
      env({ kind: "system", text: "Blocked by the credentials guard: Read D:/creds/x.p8" }),
      env({
        kind: "suggestion",
        suggestion: {
          id: "g1",
          source: "agent",
          change: "add",
          text: "Migration",
          reason: "Crash",
          status: "open",
          at: at(13, 12),
        },
      }),
      env({ kind: "result", ok: false, text: "Compile errors\nstack", costUsd: 1, durationMs: 1, turns: 1 }),
      env({ kind: "status", status: "failed" }),
    ]);
    expect(feed.map((i) => i.kind)).toEqual(["event", "event", "milestone", "guard", "suggest", "event"]);
    expect(feed[1]?.kind === "event" && feed[1].text).toBe("You approved npm run build");
    expect(feed[3]?.kind === "guard" && feed[3].text).toBe("Read D:/creds/x.p8");
    expect(feed[5]?.kind === "event" && [feed[5].text, feed[5].tone]).toEqual([
      "Turn failed · Compile errors",
      "red",
    ]);
  });

  it("gives every script run its own row, splitting the coordinator's tool group", () => {
    const run: ScriptRun = {
      stepId: "s2.s3",
      outcome: "failed",
      exitCode: 1,
      durationMs: 161_000,
      output: "error: signing failed",
      command: "npm run build",
      shell: "bash",
      cwd: "D:/Projects/MyApp",
      by: "agent",
      at: at(13, 14, 2),
    };
    const feed = buildFeed([
      env(tool("a", "Read")),
      env({ kind: "script", run: { ...run, stepId: "s1", outcome: "ok", exitCode: 0, by: "autopilot" } }),
      env({ kind: "script", run }),
      env(tool("b", "Bash")),
    ]);
    expect(shape(feed)).toEqual(["tools:a", "script", "script", "tools:b"]);
    const last = feed[2];
    expect(last?.kind === "script" && [last.run.stepId, last.run.outcome, last.run.by]).toEqual([
      "s2.s3",
      "failed",
      "agent",
    ]);
  });

  it("puts a question at its ask and attaches its answer there, with no quiet row of its own", () => {
    const question: PendingRequest = {
      id: "q1",
      kind: "question",
      toolName: "AskUserQuestion",
      title: "Claude has a question",
      summary: "",
      input: {},
      questions: [{ question: "Which?", header: "Pick", options: [], multiSelect: false }],
      canAlwaysAllow: false,
      createdAt: at(13, 10),
    };
    const answer = { answers: { "Which?": "This" } };
    const feed = buildFeed([
      env({ kind: "text", text: "Two ways to go", parentToolUseId: null }),
      env({ kind: "request", request: question }),
      env({ kind: "request", request: { ...question, id: "q2" } }),
      env(tool("a", "Read")),
      env({ kind: "request_resolved", requestId: "q1", decision: "answered", answer }, at(13, 11)),
      env({ kind: "request_resolved", requestId: "q2", decision: "cancelled" }),
    ]);
    expect(shape(feed)).toEqual(["msg", "question", "question", "tools:a"]);
    expect(feed[1]?.kind === "question" && feed[1].resolution).toEqual({
      at: at(13, 11),
      decision: "answered",
      note: undefined,
      answer,
    });
    expect(feed[2]?.kind === "question" && feed[2].resolution?.decision).toBe("cancelled");
  });

  it("marks owner messages to a sub-agent", () => {
    const feed = buildFeed([
      env({ kind: "user", text: "Use jest", agentId: "sub:t1:x9" }),
      env({ kind: "user", text: "Hi" }),
    ]);
    expect(feed.map((i) => i.kind === "user" && i.to)).toEqual(["sub:t1:x9", undefined]);
  });

  it("leaves out the owner's messages a later user_withdrawn row takes back", () => {
    const log = [
      env({ kind: "user", text: "keep" }),
      env({ kind: "user", text: "edit me" }),
      env({ kind: "text", text: "On it.", parentToolUseId: null }),
      env({ kind: "user", text: "and me" }),
    ];
    const rows = buildFeed([
      ...log,
      env({ kind: "user_withdrawn", seq: log[1]!.seq }),
      env({ kind: "user_withdrawn", seq: log[3]!.seq }),
    ]);
    expect(rows.map((i) => (i.kind === "user" ? `${i.seq}:${i.text}` : i.kind))).toEqual([
      `${log[0]!.seq}:keep`,
      "msg",
    ]);
  });

  it("shows an extension's rows: one per ext + key with the latest row's content, a row without a key each time", () => {
    const row = (text: string, over: object = {}): TaskEvent => ({
      kind: "ext",
      ext: "alpha",
      type: "job",
      text,
      ...over,
    });
    const feed = buildFeed([
      env(row("Job started", { key: "j1" }), at(13, 10)),
      env(row("Note")),
      env(row("Other job", { key: "j1", ext: "beta" })),
      env(row("Note")),
      env(row("Job done", { key: "j1", data: { ok: true } }), at(13, 12)),
    ]);
    expect(shape(feed)).toEqual(["ext", "ext", "ext", "ext"]);
    expect(feed.map((i) => i.kind === "ext" && i.row.text)).toEqual([
      "Job done",
      "Note",
      "Other job",
      "Note",
    ]);
    expect(feed[0]?.kind === "ext" && [feed[0].at, feed[0].row.data]).toEqual([at(13, 10), { ok: true }]);
  });
});

describe("withDays", () => {
  it("adds a day row first (with the start time) and where the date changes", () => {
    const items = buildFeed([
      env({ kind: "user", text: "a" }, at(12, 23, 50)),
      env({ kind: "user", text: "b" }, at(12, 23, 55)),
      env({ kind: "user", text: "c" }, at(13, 9, 0)),
    ]);
    const rows = withDays(items, new Date(2026, 10, 13, 12, 0), at(12, 23, 45));
    expect(rows.map((r) => (r.kind === "day" ? r.label : r.kind))).toEqual([
      "Yesterday · started 23:45",
      "user",
      "user",
      "Today",
      "user",
    ]);
  });
});

describe("foldActivity", () => {
  const run: ScriptRun = {
    stepId: "s1",
    outcome: "failed",
    exitCode: 1,
    durationMs: 1000,
    output: "",
    command: "make",
    shell: "bash",
    cwd: "D:/p",
    by: "autopilot",
    at: at(13, 10, 3),
  };
  const log = () =>
    buildFeed([
      env({ kind: "user", text: "go" }, at(13, 10, 0)),
      env({ kind: "status", status: "running" }, at(13, 10, 0)),
      env(tool("a", "Read"), at(13, 10, 1)),
      env(result("a", "boom", true), at(13, 10, 1)),
      env(tool("b", "Edit"), at(13, 10, 2)),
      env(tool("ag", "Agent", null, { subagent_type: "coder" }), at(13, 10, 2)),
      env(tool("s1", "Grep", "ag"), at(13, 10, 9)), // the sub-agent outlasts the rows after it
      env({ kind: "script", run }, at(13, 10, 3)),
      env({ kind: "text", text: "Done", parentToolUseId: null }, at(13, 10, 4)),
      env(tool("c", "Bash"), at(13, 10, 5)),
      env({ kind: "text", text: "Next", parentToolUseId: null }, at(13, 10, 6)),
    ]);
  const kinds = (items: FeedItem[]) =>
    items.map((i) => (i.kind === "activity" ? `activity[${i.items.map((r) => r.kind).join(",")}]` : i.kind));

  it("folds the rows between messages into one group, a single row too; messages stay", () => {
    const feed = log();
    const rows = foldActivity(withDays(feed, new Date(2026, 10, 13, 12), null));
    expect(kinds(rows)).toEqual([
      "day",
      "user",
      "activity[event,tools,subagent,script]",
      "msg",
      "activity[tools]",
      "msg",
    ]);
    const group = rows[2];
    expect(group?.kind === "activity" && [group.key, group.at]).toEqual([
      `activity-${feed[1]!.key}`,
      at(13, 10, 9),
    ]);
  });

  it("keeps the group's key while a live run grows; a day row and a question break a run", () => {
    const feed = log();
    const items = feed.slice(1, 4); // event, tools, subagent
    const [grown] = foldActivity([...items, ...feed.slice(4, 5)]);
    expect(grown?.key).toBe(foldActivity(items)[0]?.key);
    const question: PendingRequest = {
      id: "q1",
      kind: "question",
      toolName: "AskUserQuestion",
      title: "Q",
      summary: "",
      input: {},
      canAlwaysAllow: false,
      createdAt: at(13, 10),
    };
    const [event, tools] = items;
    const rows = foldActivity([
      event!,
      { kind: "day", key: "day-x", label: "Today" },
      tools!,
      { kind: "question", key: "q", at: at(13, 10), request: question },
      ...items,
    ]);
    expect(kinds(rows)).toEqual([
      "activity[event]",
      "day",
      "activity[tools]",
      "question",
      "activity[event,tools,subagent]",
    ]);
  });

  it("counts the group's duration, tool calls, sub-agents, scripts and failures", () => {
    const group = foldActivity(log())[1];
    expect(group?.kind === "activity" && activityCounts(group.items)).toEqual({
      durationMs: 9 * 60_000, // Running at 10:00 → the sub-agent's last call at 10:09
      toolCalls: 2,
      subagents: 1,
      milestones: 0,
      scripts: 1,
      peers: 0,
      notes: 0,
      failed: 2, // the Read call and the script
    });
  });
});

describe("coordinator notes (d-0089)", () => {
  const text = (t: string): TaskEvent => ({ kind: "text", text: t, parentToolUseId: null });
  const turnEnd: TaskEvent = { kind: "result", ok: true, text: "", costUsd: 0, durationMs: 0, turns: 1 };
  /** Each coordinator text as "text:note" or "text:stays". */
  const marks = (events: TaskEvent[]) =>
    buildFeed(events.map((e) => env(e))).flatMap((i) =>
      i.kind === "msg" ? [`${i.text}:${i.note ? "note" : "stays"}`] : [],
    );

  it("folds a short text that work and a later text follow into the activity group, and counts it", () => {
    const feed = buildFeed([
      env(text("Checking")),
      env(tool("a", "Read")),
      env(text("Here is what I found")),
    ]);
    expect(feed[0]?.kind === "msg" && feed[0].note).toBe(true);
    const rows = foldActivity(feed);
    expect(rows.map((r) => r.kind)).toEqual(["activity", "msg"]);
    const group = rows[0];
    expect(group?.kind === "activity" && [group.key, activityCounts(group.items).notes]).toEqual([
      `activity-${feed[0]!.key}`,
      1,
    ]);
  });

  it("keeps the last text before a turn ends, with bookkeeping or work after it", () => {
    expect(
      marks([
        text("A"),
        tool("a", "Read"),
        text("B"),
        tool("p", "mcp__dull__report_progress"),
        turnEnd,
        text("C"),
        tool("b", "Bash"),
        turnEnd,
      ]),
    ).toEqual(["A:note", "B:stays", "C:stays"]);
  });

  it("keeps the reply after an owner message or a question card; the first text after a result can fold", () => {
    const question: PendingRequest = {
      id: "q1",
      kind: "question",
      toolName: "AskUserQuestion",
      title: "Q",
      summary: "",
      input: {},
      canAlwaysAllow: false,
      createdAt: at(13, 10),
    };
    expect(
      marks([
        { kind: "user", text: "go" },
        text("On it"),
        tool("a", "Read"),
        text("Asking"),
        { kind: "request", request: question },
        text("Thanks"),
        tool("b", "Edit"),
        text("Edited"),
        turnEnd,
        text("Woke up"),
        tool("c", "Bash"),
        text("Done"),
      ]),
    ).toEqual(["On it:stays", "Asking:stays", "Thanks:stays", "Edited:stays", "Woke up:note", "Done:stays"]);
  });

  it("never folds a long or multi-line text", () => {
    expect(
      marks([
        text("x".repeat(NOTE_MAX)),
        tool("a", "Read"),
        text("y".repeat(NOTE_MAX + 1)),
        tool("b", "Read"),
        text("Found:\n- a"),
        tool("c", "Read"),
        text("end"),
      ]).map((m) => m.split(":").at(-1)),
    ).toEqual(["note", "stays", "stays", "stays"]);
  });

  it("keeps a text only bookkeeping or a sub-agent's calls follow; an Agent call is work", () => {
    expect(
      marks([
        text("A"),
        tool("u", "mcp__dull__update_brief"),
        tool("s", "ToolSearch"),
        text("B"),
        turnEnd,
        text("C"),
        tool("ag", "Agent", null, { subagent_type: "coder" }),
        text("D"),
        tool("g", "Grep", "ag"),
        text("E"),
      ]),
    ).toEqual(["A:stays", "B:stays", "C:note", "D:stays", "E:stays"]);
  });
});

describe("replies (d-0135)", () => {
  const text = (t: string): TaskEvent => ({ kind: "text", text: t, parentToolUseId: null });
  const reply = (t: string, to: number[]): TaskEvent => ({
    kind: "text",
    text: t,
    parentToolUseId: null,
    reply: { to },
  });
  const ask = (t: string): TaskEvent => ({ kind: "user", text: t });

  it("never folds a reply, hides the reply call and doesn't count it as work", () => {
    const feed = buildFeed([
      env(ask("why?")),
      env(text("Checking")),
      env(tool("a", "Read")),
      env(text("Short")),
      env(tool("r", "mcp__dull__reply")),
      env(reply("Because", [])),
      env(result("r")),
      env(tool("b", "Read")),
      env(text("Done")),
    ]);
    expect(shape(feed)).toEqual(["user", "msg", "tools:a", "msg", "msg", "tools:b", "msg"]);
    const msgs = feed.flatMap((i) => (i.kind === "msg" ? [`${i.text}:${i.note ? "note" : "stays"}`] : []));
    // "Short" folds (work and a text follow it); the reply after it stays though work and a text follow it too
    expect(msgs).toEqual(["Checking:stays", "Short:note", "Because:stays", "Done:stays"]);
    expect(foldActivity(feed).map((r) => r.kind)).toEqual([
      "user",
      "msg",
      "activity",
      "msg",
      "activity",
      "msg",
    ]);
  });

  it("folds a short closing line right after a reply, not one after more work", () => {
    const notes = (log: TaskEvent[]) =>
      buildFeed(log.map((e) => env(e))).flatMap((i) =>
        i.kind === "msg" ? [`${i.text}:${i.note ? "note" : "stays"}`] : [],
      );
    expect(notes([ask("why?"), reply("Because", []), text("Answered above.")])).toEqual([
      "Because:stays",
      "Answered above.:note",
    ]);
    expect(notes([ask("why?"), reply("Because", []), tool("a", "Read"), text("Build passed.")])).toEqual([
      "Because:stays",
      "Build passed.:stays",
    ]);
  });

  it("quotes the owner messages a reply answers unless it is just the nearest one above", () => {
    const start = seq;
    const quotes = buildFeed([
      env(ask("First question")),
      env(ask(`Second ${"x".repeat(100)}`)),
      env(reply("To the second", [start + 2])),
      env(reply("To the first", [start + 1])),
      env(reply("To both", [start + 1, start + 2, 999])),
    ]).flatMap((i) => (i.kind === "msg" ? [i.quotes ?? null] : []));
    expect(quotes).toEqual([null, ["First question"], ["First question", `Second ${"x".repeat(73)}…`]]);
  });
});

const line = (id: string, state: StepLine["state"], children?: StepLine[]): StepLine => ({
  id,
  n: 1,
  label: id,
  num: id,
  title: `Step ${id}`,
  state,
  kind: children ? "routine" : "agent",
  ...(children ? { children } : {}),
});
const member = (l: StepLine, at: "first" | "mid" | "last", size = 2): StepLine => ({
  ...l,
  group: { at, size },
});
const ids = (lines: StepLine[]) => lines.map((l) => l.id);

describe("currentSteps", () => {
  it("names the step that is going or waits on the owner, inside a nested routine too", () => {
    expect(ids(currentSteps([line("1", "done"), line("2", "wait"), line("3", "todo")]))).toEqual(["2"]);
    const nested = line("2", "now", [line("2.1", "done"), line("2.2", "now"), line("2.3", "todo")]);
    expect(ids(currentSteps([line("1", "done"), nested]))).toEqual(["2.2"]);
  });
  it("else the first step to do, else the last one", () => {
    expect(ids(currentSteps([line("1", "done"), line("2", "todo"), line("3", "todo")]))).toEqual(["2"]);
    expect(ids(currentSteps([line("1", "done"), line("2", "skip")]))).toEqual(["2"]);
    expect(currentSteps([])).toEqual([]);
  });
  it("names every live member of a parallel group, a nested member by its step", () => {
    const nested = line("2b", "now", [line("2b.1", "done"), line("2b.2", "now")]);
    const lines = [
      line("1", "done"),
      member(line("2a", "now"), "first", 3),
      member(nested, "mid", 3),
      member(line("2c", "done"), "last", 3),
      line("3", "now"),
    ];
    expect(ids(currentSteps(lines))).toEqual(["2a", "2b.2"]);
    const next = [line("1", "done"), member(line("2a", "todo"), "first"), member(line("2b", "todo"), "last")];
    expect(ids(currentSteps(next))).toEqual(["2a", "2b"]);
  });
});

describe("streamTail", () => {
  it("keeps short text, drops emphasis / code / heading marks", () => {
    expect(streamTail("## Plan\nRun **all** the `tests`")).toBe("Plan\nRun all the tests");
  });
  it("keeps only the tail of long text, from a word boundary", () => {
    const text = `${"word ".repeat(200)}the end`;
    const tail = streamTail(text, 50);
    expect(tail.endsWith("the end")).toBe(true);
    expect(tail.length).toBeLessThanOrEqual(50);
    expect(tail.startsWith("word")).toBe(true);
  });
});
