import type {
  AppState,
  Conversation,
  Machine,
  MachineSample,
  MilestoneReport,
  Project,
  Schedule,
  SystemHistory,
  SystemSample,
  Task,
  TaskEventEnvelope,
} from "@shared/types";
import { describe, expect, it } from "vitest";
import { LOCAL_MACHINE } from "./machines";
import {
  appendDelta,
  appendMachineSample,
  appendSample,
  appendTaskEvent,
  appendThreadEntry,
  endsLiveText,
  isStateEvent,
  MAX_LOG,
  patchState,
} from "./ssePatches";

const AT = "2026-11-13T14:00:00.000Z";

function task(id: string, over: Partial<Task> = {}): Task {
  return {
    id,
    num: 1,
    title: `Task ${id}`,
    description: "",
    projectId: null,
    folder: null,
    routine: null,
    status: "draft",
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
    startedAt: null,
    finishedAt: null,
    ...over,
  };
}

function project(id: string): Project {
  return {
    id,
    name: id,
    path: `D:/Projects/${id}`,
    kind: "web",
    description: "",
    exclusive: false,
    createdAt: AT,
  };
}

function state(over: Partial<AppState> = {}): AppState {
  return {
    projects: [],
    machines: [LOCAL_MACHINE],
    routines: [],
    tasks: [],
    schedules: [],
    agents: [],
    conversations: [],
    usage: {
      status: "unknown",
      rateLimitType: null,
      utilization: null,
      resetsAt: null,
      plan: null,
      updatedAt: null,
      windows: {},
      meters: null,
      metersAt: null,
      metersError: null,
    },
    settings: {} as AppState["settings"],
    models: [],
    capabilities: [],
    guard: { enabled: true, protectedPaths: [], protectedFiles: [], allowPaths: [], passEnv: [] },
    globalGuardInstalled: false,
    guardBlocks: [],
    integrations: [],
    about: {
      version: "0.1.0",
      dataDir: "/Users/me/Projects/Dull/data",
      secretsDir: "/Users/me/creds/dull",
      supervised: true,
      urls: [],
      port: 4280,
      platform: "macos",
    },
    ...over,
  };
}

const report = (stepId: string, at = AT): MilestoneReport => ({
  stepId,
  status: "done",
  bullets: ["ok"],
  etaAt: null,
  at,
});

const envelope = (seq: number, taskId = "t1"): TaskEventEnvelope => ({
  seq,
  taskId,
  at: AT,
  event: { kind: "system", text: `#${seq}` },
});

describe("patchState", () => {
  it("prepends a new task and replaces a known one in place", () => {
    const s = state({ tasks: [task("a"), task("b")] });
    const added = patchState(s, "task", task("c"));
    expect(added.tasks.map((t) => t.id)).toEqual(["c", "a", "b"]);
    const changed = patchState(s, "task", task("b", { status: "running" }));
    expect(changed.tasks.map((t) => t.id)).toEqual(["a", "b"]);
    expect(changed.tasks[1]?.status).toBe("running");
  });

  it("never mutates the previous state", () => {
    const s = state({ tasks: [task("a")] });
    const before = structuredClone(s);
    patchState(s, "task", task("a", { status: "done" }));
    patchState(s, "task_deleted", { id: "a" });
    expect(s).toEqual(before);
  });

  it("deletes by id and returns the same state for an unknown id", () => {
    const s = state({ tasks: [task("a"), task("b")], projects: [project("p")] });
    expect(patchState(s, "task_deleted", { id: "a" }).tasks.map((t) => t.id)).toEqual(["b"]);
    expect(patchState(s, "project_deleted", { id: "p" }).projects).toEqual([]);
    expect(patchState(s, "task_deleted", { id: "nope" })).toBe(s);
  });

  it("appends new projects (server order) and upserts conversations by agentId", () => {
    const s = state({ projects: [project("a")] });
    expect(patchState(s, "project", project("b")).projects.map((p) => p.id)).toEqual(["a", "b"]);
    const conv = (agentId: string, unread: number): Conversation => ({
      agentId,
      title: agentId,
      unread,
      updatedAt: AT,
    });
    const withConv = patchState(s, "conversation", conv("dull", 1));
    expect(patchState(withConv, "conversation", conv("dull", 3)).conversations).toEqual([conv("dull", 3)]);
  });

  it("upserts machines with This PC first and the rest by name; deletes never drop This PC", () => {
    const mac = (id: string, name: string): Machine => ({ ...LOCAL_MACHINE, id, name, status: "online" });
    const s = state();
    const one = patchState(s, "machine", mac("m1", "Mac"));
    const two = patchState(one, "machine", mac("m2", "Air"));
    expect(two.machines.map((m) => m.id)).toEqual(["local", "m2", "m1"]);
    // a rename re-sorts
    expect(patchState(two, "machine", mac("m2", "Studio")).machines.map((m) => m.id)).toEqual([
      "local",
      "m1",
      "m2",
    ]);
    expect(patchState(two, "machine_deleted", { id: "m2" }).machines.map((m) => m.id)).toEqual([
      "local",
      "m1",
    ]);
    expect(patchState(two, "machine_deleted", { id: "local" })).toBe(two);
    // an older server's state has no machines
    const old = { ...s, machines: undefined } as unknown as typeof s;
    expect(patchState(old, "machine", mac("m1", "Mac")).machines.map((m) => m.id)).toEqual(["m1"]);
    expect(patchState(old, "machine_deleted", { id: "m1" })).toBe(old);
  });

  it("upserts schedules by id and deletes them; an older server's state has none", () => {
    const sch = (id: string, name: string) => ({ id, name }) as Schedule;
    const s = state();
    const two = patchState(
      patchState(s, "schedule", sch("sch_a", "Health")),
      "schedule",
      sch("sch_b", "Reviews"),
    );
    expect(two.schedules.map((x) => x.id)).toEqual(["sch_a", "sch_b"]);
    expect(patchState(two, "schedule", sch("sch_a", "Sentry")).schedules.map((x) => x.name)).toEqual([
      "Sentry",
      "Reviews",
    ]);
    expect(patchState(two, "schedule_deleted", { id: "sch_a" }).schedules.map((x) => x.id)).toEqual([
      "sch_b",
    ]);
    expect(patchState(two, "schedule_deleted", { id: "nope" })).toBe(two);
    const old = { ...s, schedules: undefined } as unknown as typeof s;
    expect(patchState(old, "schedule", sch("sch_a", "Health")).schedules.map((x) => x.id)).toEqual(["sch_a"]);
    expect(patchState(old, "schedule_deleted", { id: "sch_a" })).toBe(old);
  });

  it("drops a deleted agent's conversation with it", () => {
    const conv: Conversation = { agentId: "task:t1", title: "T", unread: 2, updatedAt: AT };
    const keep: Conversation = { agentId: "dull", title: "Dull", unread: 0, updatedAt: AT };
    const s = state({ conversations: [keep, conv] });
    expect(patchState(s, "agent_deleted", { id: "task:t1" }).conversations).toEqual([keep]);
    expect(patchState(s, "agent_deleted", { id: "nope" })).toBe(s);
  });

  it("replaces whole-value fields", () => {
    const s = state();
    const models = [{ value: "opus", label: "Opus", description: "" }];
    expect(patchState(s, "models", models).models).toBe(models);
    const usage = { ...s.usage, status: "allowed_warning" as const, utilization: 0.9 };
    expect(patchState(s, "usage", usage).usage).toBe(usage);
  });

  it("adds a milestone report to its task once", () => {
    const s = state({ tasks: [task("a"), task("b")] });
    const once = patchState(s, "report", { taskId: "b", report: report("s1") });
    expect(once.tasks[1]?.reports).toHaveLength(1);
    expect(once.tasks[0]).toBe(s.tasks[0]);
    expect(patchState(once, "report", { taskId: "b", report: report("s1") })).toBe(once);
    expect(patchState(s, "report", { taskId: "nope", report: report("s1") })).toBe(s);
  });

  it("prepends a guard block and keeps the newest 100", () => {
    const block = (n: number) => ({
      at: AT,
      taskId: null,
      agentId: "dull",
      tool: "Read",
      reason: "r",
      target: `#${n}`,
    });
    const full = state({ guardBlocks: Array.from({ length: 100 }, (_, i) => block(i)) });
    const next = patchState(full, "guard_block", block(100));
    expect(next.guardBlocks).toHaveLength(100);
    expect(next.guardBlocks[0]?.target).toBe("#100");
    expect(next.guardBlocks.at(-1)?.target).toBe("#98");
  });

  it("knows which events patch AppState", () => {
    expect(isStateEvent("task")).toBe(true);
    expect(isStateEvent("event")).toBe(false);
    expect(isStateEvent("ping")).toBe(false);
  });
});

describe("patchState: ext", () => {
  it("replaces one extension's state and keeps the others, also when the state had none", () => {
    const base = state();
    const first = patchState({ ...base, ext: undefined }, "ext", { id: "a", data: { n: 1 } });
    expect(first.ext).toEqual({ a: { n: 1 } });
    const both = patchState(first, "ext", { id: "b", data: "x" });
    expect(patchState(both, "ext", { id: "a", data: { n: 2 } }).ext).toEqual({ a: { n: 2 }, b: "x" });
    expect(isStateEvent("ext")).toBe(true);
  });
});

describe("log appends", () => {
  it("doesn't create a cache nobody opened", () => {
    expect(appendTaskEvent(undefined, envelope(1))).toBeUndefined();
    expect(
      appendThreadEntry(undefined, {
        seq: 1,
        agentId: "dull",
        at: AT,
        event: { kind: "user", text: "hi" },
      }),
    ).toBeUndefined();
    expect(appendDelta(undefined, "x")).toBeUndefined();
  });

  it("appends in seq order and ignores duplicates", () => {
    const list = [envelope(1), envelope(2)];
    expect(appendTaskEvent(list, envelope(3))?.map((e) => e.seq)).toEqual([1, 2, 3]);
    expect(appendTaskEvent(list, envelope(2))).toBe(list);
    expect(appendTaskEvent([envelope(1), envelope(3)], envelope(2))?.map((e) => e.seq)).toEqual([1, 2, 3]);
  });

  it("keeps the client log bounded", () => {
    const full = Array.from({ length: MAX_LOG }, (_, i) => envelope(i));
    const next = appendTaskEvent(full, envelope(MAX_LOG));
    expect(next).toHaveLength(MAX_LOG);
    expect(next?.[0]?.seq).toBe(1);
  });

  it("streams deltas and resets on a persisted text or result", () => {
    expect(appendDelta("Hel", "lo")).toBe("Hello");
    expect(
      endsLiveText({ ...envelope(1), event: { kind: "text", text: "Hello", parentToolUseId: null } }),
    ).toBe(true);
    expect(endsLiveText(envelope(2))).toBe(false);
  });
});

describe("appendSample", () => {
  const sample = (iso: string, cpu = 10): SystemSample => ({
    at: iso,
    cpu,
    cores: [],
    memUsed: 1,
    memTotal: 2,
    diskRead: 0,
    diskWrite: 0,
    netDown: 0,
    netUp: 0,
  });
  const history = (samples: SystemSample[]): SystemHistory => ({
    range: "10m",
    samples,
    snapshot: { uptimeS: 0, serverUptimeS: 0, agents: 0, queue: 0, processes: [] },
  });

  it("appends and drops samples outside the window", () => {
    const h = history([sample("2026-11-13T14:00:00Z"), sample("2026-11-13T14:05:00Z")]);
    const next = appendSample(h, sample("2026-11-13T14:10:30Z"));
    expect(next?.samples.map((s) => s.at)).toEqual(["2026-11-13T14:05:00Z", "2026-11-13T14:10:30Z"]);
  });

  it("ignores stale samples and missing histories", () => {
    const h = history([sample("2026-11-13T14:05:00Z")]);
    expect(appendSample(h, sample("2026-11-13T14:04:00Z"))).toBe(h);
    expect(appendSample(undefined, sample("2026-11-13T14:06:00Z"))).toBeUndefined();
  });
});

describe("appendMachineSample", () => {
  const sample = (iso: string): MachineSample => ({
    at: iso,
    cpu: 20,
    threads: 10,
    memUsed: 1,
    memTotal: 2,
    uptimeS: 60,
  });
  const history = (machines?: SystemHistory["machines"]): SystemHistory => ({
    range: "10m",
    samples: [],
    snapshot: { uptimeS: 0, serverUptimeS: 0, agents: 0, queue: 0, processes: [] },
    machines,
  });
  const ats = (h: SystemHistory | undefined, id: string) => h?.machines?.[id]?.map((s) => s.at);

  it("starts a machine's series, appends and keeps 10 minutes, leaving other machines alone", () => {
    const other = [sample("2026-11-13T14:00:00Z")];
    const first = appendMachineSample(history({ other }), "mac", sample("2026-11-13T14:00:05Z"));
    expect(ats(first, "mac")).toEqual(["2026-11-13T14:00:05Z"]);
    expect(first?.machines?.other).toBe(other);
    const next = appendMachineSample(first, "mac", sample("2026-11-13T14:10:30Z"));
    expect(ats(next, "mac")).toEqual(["2026-11-13T14:10:30Z"]);
    expect(ats(appendMachineSample(history(), "mac", sample("2026-11-13T14:00:05Z")), "mac")).toHaveLength(1);
  });

  it("ignores stale samples and missing histories", () => {
    const h = history({ mac: [sample("2026-11-13T14:05:00Z")] });
    expect(appendMachineSample(h, "mac", sample("2026-11-13T14:05:00Z"))).toBe(h);
    expect(appendMachineSample(undefined, "mac", sample("2026-11-13T14:06:00Z"))).toBeUndefined();
  });
});
