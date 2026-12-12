import type { AgentInfo, FleetJob, Machine, PendingRequest, Project, Task } from "@shared/types";
import { describe, expect, it } from "vitest";
import {
  AGENT_H,
  COLUMN,
  FLEET_H,
  fleetProgress,
  groupLive,
  HUB_H,
  layoutGraph,
  MACHINE_GAP,
  machineLoad,
  MAX_AGENTS,
  MAX_FLEET,
  NODE_W,
  PROJECT_H,
  taskFleet,
  taskNodeHeight,
  taskSubAgents,
  taskTone,
  type LayoutNode,
} from "./model";
import { needsItems, planLines, stepProgress } from "@/lib/tasks";

const NOW = new Date("2026-11-13T14:00:00.000Z");
const AT = "2026-11-13T13:00:00.000Z";

function task(id: string, over: Partial<Task> = {}): Task {
  return {
    id,
    num: 1,
    title: `Task ${id}`,
    description: "",
    projectId: null,
    folder: null,
    routine: null,
    status: "running",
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
    startedAt: AT,
    finishedAt: null,
    ...over,
  };
}

const project = (id: string, name = id): Project => ({
  id,
  name,
  path: `D:/Projects/${name}`,
  kind: "web",
  description: "",
  exclusive: false,
  createdAt: AT,
});

const sub = (taskId: string, id: string, over: Partial<AgentInfo> = {}): AgentInfo => ({
  id: `sub:${taskId}:${id}`,
  taskId,
  role: "subagent",
  name: id,
  model: "sonnet",
  status: "working",
  startedAt: AT,
  parentId: `task:${taskId}`,
  ...over,
});

const job = (id: string, over: Partial<FleetJob> = {}): FleetJob => ({
  id,
  title: `Job ${id}`,
  state: "doing",
  by: "task:a",
  sentAt: AT,
  seenAt: AT,
  ...over,
});

const request = (id: string, createdAt: string): PendingRequest => ({
  id,
  kind: "approval",
  toolName: "Bash",
  title: "Run a command",
  summary: "npm test",
  input: {},
  canAlwaysAllow: true,
  createdAt,
});

describe("taskTone", () => {
  it("puts anything waiting on the owner first", () => {
    expect(taskTone(task("a", { status: "running", pending: [request("r", AT)] }))).toBe("needs");
    expect(taskTone(task("a", { status: "waiting" }))).toBe("needs");
    expect(taskTone(task("a", { status: "running" }))).toBe("running");
    expect(taskTone(task("a", { status: "stopped" }))).toBe("idle");
  });

  it("keeps paused tasks quiet: not review, not needs you", () => {
    expect(taskTone(task("a", { status: "paused" }))).toBe("idle");
    expect(taskTone(task("a", { status: "paused", pausedFor: "restart" }))).toBe("idle");
  });
});

describe("groupLive", () => {
  const projects = [project("p1", "Zeta"), project("p2", "Alpha"), project("p3", "Idle one")];

  it("shows live, review and recent failed tasks, grouped by project, most urgent first", () => {
    const tasks = [
      task("run", { projectId: "p2", status: "running" }),
      task("ask", { projectId: "p1", status: "waiting" }),
      task("done", { projectId: "p3", status: "done" }),
      task("draft", { projectId: "p3", status: "draft" }),
      task("old-fail", { projectId: "p3", status: "failed", updatedAt: "2026-11-10T10:00:00.000Z" }),
      task("rev", { projectId: "p2", status: "review" }),
      task("loose", { projectId: null, status: "queued" }),
    ];
    const { active, idle } = groupLive(projects, tasks, [], NOW);
    expect(active.map((g) => g.name)).toEqual(["Zeta", "Alpha", "No project"]);
    expect(active[1]!.tasks.map((t) => t.task.id)).toEqual(["run", "rev"]);
    expect(active[1]!.tone).toBe("running");
    expect(idle.map((p) => p.id)).toEqual(["p3"]);
  });

  it("shows paused tasks, however old, after the project's live work", () => {
    const tasks = [
      task("paused", { projectId: "p1", status: "paused", updatedAt: "2026-11-10T10:00:00.000Z" }),
      task("queued", { projectId: "p1", status: "queued" }),
    ];
    const { active } = groupLive(projects, tasks, [], NOW);
    expect(active.map((g) => g.name)).toEqual(["Zeta"]);
    expect(active[0]!.tasks.map((t) => [t.task.id, t.tone])).toEqual([
      ["queued", "queued"],
      ["paused", "idle"],
    ]);
  });

  it("keeps a task whose project was deleted under No project", () => {
    const { active } = groupLive([], [task("a", { projectId: "gone" })], [], NOW);
    expect(active).toHaveLength(1);
    expect(active[0]!.id).toBeNull();
  });

  it("links the coordinator and the task's sub-agents", () => {
    const coordinator: AgentInfo = {
      ...sub("a", "x"),
      id: "task:a",
      role: "coordinator",
      name: "Coordinator",
    };
    const { active } = groupLive([], [task("a")], [coordinator, sub("a", "coder"), sub("b", "other")], NOW);
    const item = active[0]!.tasks[0]!;
    expect(item.coordinator?.id).toBe("task:a");
    expect(item.agents.map((a) => a.name)).toEqual(["coder"]);
  });
});

describe("taskSubAgents", () => {
  it("draws open agents first, newest first, and counts the rest", () => {
    const agents = [
      sub("a", "old", { startedAt: "2026-11-13T12:00:00.000Z" }),
      sub("a", "done", { status: "done" }),
      sub("a", "asks", { status: "needs-you" }),
      sub("a", "new", { startedAt: "2026-11-13T13:30:00.000Z" }),
      sub("a", "five"),
    ];
    const { shown, hidden } = taskSubAgents(task("a"), agents);
    expect(shown).toHaveLength(MAX_AGENTS);
    expect(shown[0]!.name).toBe("asks");
    expect(shown[1]!.name).toBe("new");
    expect(shown.at(-1)!.name).toBe("old");
    expect(hidden).toBe(1);
  });

  it("drops finished sub-agents once the task is no longer live", () => {
    const agents = [sub("a", "done", { status: "done" }), sub("a", "asleep", { status: "asleep" })];
    expect(taskSubAgents(task("a", { status: "review" }), agents).shown.map((a) => a.name)).toEqual([
      "asleep",
    ]);
  });
});

describe("taskFleet", () => {
  it("draws unfinished jobs first (doing, waiting, open, review), newest first, and counts the rest", () => {
    const fleet = [
      job("t-1", { state: "done" }),
      job("t-2", { state: "review" }),
      job("t-3", { state: "open" }),
      job("t-4", { state: "doing", sentAt: "2026-11-13T12:00:00.000Z" }),
      job("t-5", { state: "doing", sentAt: "2026-11-13T13:30:00.000Z" }),
      job("t-6", { state: "waiting" }),
    ];
    const { shown, hidden } = taskFleet(task("a", { fleet }));
    expect(shown.map((j) => j.id)).toEqual(["t-5", "t-4", "t-6", "t-3"]);
    expect(shown).toHaveLength(MAX_FLEET);
    expect(hidden).toBe(2);
  });

  it("drops finished jobs once the task is no longer live; nothing without Task.fleet", () => {
    const fleet = [
      job("t-1", { state: "done" }),
      job("t-2", { state: "dropped" }),
      job("t-3", { state: "review" }),
    ];
    expect(taskFleet(task("a", { status: "review", fleet })).shown.map((j) => j.id)).toEqual(["t-3"]);
    expect(taskFleet(task("a"))).toEqual({ shown: [], hidden: 0 });
  });

  it("counts passed and skipped steps; the current one is the first running, else the last past todo", () => {
    const steps = [
      { label: "build", status: "passed" },
      { label: "install", status: "skipped" },
      { label: "device test", status: "failed" },
      { label: "report", status: "todo" },
    ];
    expect(fleetProgress(job("t-1", { steps }))).toMatchObject({ done: 2, total: 4, current: steps[2] });
    const running = [steps[0]!, { label: "login opens", status: "running" }, steps[3]!];
    expect(fleetProgress(job("t-1", { steps: running })).current?.label).toBe("login opens");
    expect(fleetProgress(job("t-1", { steps: steps.slice(3) })).current?.label).toBe("report");
    expect(fleetProgress(job("t-1"))).toEqual({ done: 0, total: 0, current: undefined });
  });
});

describe("layoutGraph", () => {
  const steps = (n: number) =>
    Array.from({ length: n }, (_, i) => ({ stepId: `s${i}`, status: "pending" as const }));
  const projects = [project("p1", "Alpha"), project("p2", "Beta"), project("p3", "Gamma")];
  const tasks = [
    task("t1", { projectId: "p1", steps: steps(6) }),
    task("t2", { projectId: "p1", status: "waiting", steps: steps(4) }),
    task("t3", { projectId: "p2", status: "review" }),
  ];
  const agents = [sub("t1", "coder"), sub("t1", "explore", { status: "done" })];
  const layout = layoutGraph(groupLive(projects, tasks, agents, NOW));
  const node = (id: string) => layout.nodes.find((n) => n.id === id)!;
  const column = (type: LayoutNode["type"]) => layout.nodes.filter((n) => n.type === type);

  it("places each kind in its column", () => {
    expect(node("hub").x).toBe(COLUMN.hub);
    expect(column("project").every((n) => n.x === COLUMN.project)).toBe(true);
    expect(column("task").every((n) => n.x === COLUMN.task)).toBe(true);
    expect(column("agent").every((n) => n.x === COLUMN.agent)).toBe(true);
    expect(layout.width).toBe(COLUMN.agent + 180);
  });

  it("never overlaps tasks in their column", () => {
    const tasksByY = column("task").toSorted((a, b) => a.y - b.y);
    for (let i = 1; i < tasksByY.length; i++) {
      const prev = tasksByY[i - 1]!;
      if (prev.type !== "task") throw new Error("not a task");
      expect(tasksByY[i]!.y).toBeGreaterThanOrEqual(prev.y + taskNodeHeight(prev.item.task));
    }
  });

  it("centres a project on its tasks and the hub on everything; idle projects are left out", () => {
    const mine = column("task").filter((n) => n.type === "task" && n.item.task.projectId === "p1");
    expect(mine.map((n) => n.id)).toEqual(["task:t2", "task:t1"]); // needs-you first
    const top = Math.min(...mine.map((n) => n.y));
    const bottom = Math.max(...mine.map((n) => (n.type === "task" ? n.y + taskNodeHeight(n.item.task) : 0)));
    expect(node("project:p1").y + PROJECT_H / 2).toBeCloseTo((top + bottom) / 2, 5);
    expect(node("hub").y + HUB_H / 2).toBeCloseTo(layout.height / 2, 5);
    expect(column("project").map((n) => n.id)).toEqual(["project:p1", "project:p2"]);
  });

  it("links hub → project → task → agent; only running work animates", () => {
    const byId = new Map(layout.edges.map((e) => [e.id, e]));
    expect(byId.get("hub->project:p1")).toMatchObject({ sourceHandle: "right", tone: "needs", live: false });
    expect(byId.get("project:p1->task:t1")).toMatchObject({ tone: "running", live: true });
    expect(byId.get("project:p1->task:t2")?.tone).toBe("needs");
    expect(byId.get("task:t1->agent:sub:t1:coder")).toMatchObject({ tone: "running", live: true });
    expect(byId.get("task:t1->agent:sub:t1:explore")).toMatchObject({ tone: "done", live: false });
    expect(layout.edges.every((e) => layout.nodes.some((n) => n.id === e.target))).toBe(true);
  });

  it("is just the hub when there is nothing", () => {
    const empty = layoutGraph({ active: [], idle: [] });
    expect(empty.nodes.map((n) => n.id)).toEqual(["hub"]);
    expect(empty.height).toBe(HUB_H);
    expect(empty.width).toBe(200);
  });
});

describe("layoutGraph with fleet jobs", () => {
  const fleet = [job("t-7", { state: "open" }), job("t-8", { state: "doing" })];
  const layout = layoutGraph(
    groupLive([project("p1")], [task("a", { projectId: "p1", fleet })], [sub("a", "coder")], NOW),
  );
  const node = (id: string) => layout.nodes.find((n) => n.id === id)!;

  it("stacks fleet jobs under the sub-agents in the agent column, the block as tall as both", () => {
    const side = layout.nodes.filter((n) => n.x === COLUMN.agent).map((n) => n.id);
    expect(side).toEqual(["agent:sub:a:coder", "fleet:a:t-8", "fleet:a:t-7"]);
    const sideH = AGENT_H + 2 * FLEET_H + 2 * 10;
    expect(node("fleet:a:t-7").y + FLEET_H - node("agent:sub:a:coder").y).toBe(sideH);
    const t = node("task:a");
    if (t.type !== "task") throw new Error("not a task");
    expect(t.y + taskNodeHeight(t.item.task) / 2).toBeCloseTo(node("agent:sub:a:coder").y + sideH / 2, 5);
    expect(layout.width).toBe(COLUMN.agent + NODE_W.fleet);
  });

  it("links the task to each job in the job's tone; only a doing job animates", () => {
    const byId = new Map(layout.edges.map((e) => [e.id, e]));
    expect(byId.get("task:a->fleet:a:t-8")).toMatchObject({ tone: "running", live: true });
    expect(byId.get("task:a->fleet:a:t-7")).toMatchObject({ tone: "queued", live: false });
  });

  it("covers the fleet node's width with fleet jobs only", () => {
    const only = layoutGraph(groupLive([], [task("b", { fleet: [job("t-9")] })], [], NOW));
    expect(only.nodes.find((n) => n.type === "fleet")?.id).toBe("fleet:b:t-9");
    expect(only.width).toBe(COLUMN.agent + NODE_W.fleet);
  });
});

describe("layoutGraph with paired machines", () => {
  const machine = (id: string, status: Machine["status"] = "online") => ({ id, status });
  const machines = [machine("local"), machine("mac"), machine("old", "revoked"), machine("mini", "offline")];
  const ids = machines.map((m) => m.id);
  const projects = [project("pc"), project("both"), project("onmac")];
  const tasks = [
    task("a", { projectId: "pc" }),
    task("b", { projectId: "both", machineId: "mac", status: "queued" }),
    task("c", { projectId: "both", machineId: null, status: "review" }),
    task("d", { projectId: "onmac", machineId: "mac" }),
  ];
  const groups = groupLive(projects, tasks, [], NOW, ids);
  const layout = layoutGraph(groups, machines);
  const byId = new Map(layout.edges.map((e) => [e.id, e]));
  const computers = (l = layout) => l.nodes.filter((n) => n.x === COLUMN.hub);

  it("lists the computers working on each project, this PC first, each in its most urgent tone", () => {
    expect(groups.active.find((g) => g.id === "both")?.machines).toEqual([
      { id: "local", tone: "review" },
      { id: "mac", tone: "queued" },
    ]);
    expect(groups.active.find((g) => g.id === "onmac")?.machines).toEqual([{ id: "mac", tone: "running" }]);
  });

  it("stacks this PC over the paired machines that are not revoked, the PC driving each", () => {
    const stack = computers();
    expect(stack.map((n) => n.id)).toEqual(["hub", "machine:mac", "machine:mini"]);
    expect(stack.map((n) => n.type)).toEqual(["hub", "machine", "machine"]);
    expect(stack[1]!.y - stack[0]!.y).toBe(HUB_H + MACHINE_GAP);
    expect(byId.get("hub->machine:mac")).toMatchObject({
      sourceHandle: "bottom",
      targetHandle: "top",
      tone: "running",
      live: true,
    });
    expect(byId.get("hub->machine:mini")).toMatchObject({ tone: "idle", live: false });
  });

  it("links a project only from the computers working on it", () => {
    expect(byId.get("hub->project:pc")?.tone).toBe("running");
    expect(byId.has("machine:mac->project:pc")).toBe(false);
    expect(byId.get("hub->project:both")?.tone).toBe("review");
    expect(byId.get("machine:mac->project:both")).toMatchObject({ sourceHandle: "right", tone: "queued" });
    expect(byId.get("machine:mac->project:onmac")).toMatchObject({ tone: "running", live: true });
    expect(byId.has("hub->project:onmac")).toBe(false);
    const nodeIds = new Set(layout.nodes.map((n) => n.id));
    expect(layout.edges.every((e) => nodeIds.has(e.source) && nodeIds.has(e.target))).toBe(true);
  });

  it("keeps a revoked machine while tasks still wait for it", () => {
    const waiting = [task("w", { projectId: "onmac", machineId: "old", status: "queued" })];
    const l = layoutGraph(groupLive(projects, waiting, [], NOW, ids), machines);
    expect(computers(l).map((n) => n.id)).toEqual(["hub", "machine:mac", "machine:old", "machine:mini"]);
    expect(l.edges.some((e) => e.id === "machine:old->project:onmac")).toBe(true);
  });

  it("centres the content on a taller stack; just the computers when nothing runs", () => {
    const small = layoutGraph(groupLive(projects, [task("a", { projectId: "pc" })], [], NOW, ids), machines);
    const stackH = 3 * HUB_H + 2 * MACHINE_GAP;
    expect(small.height).toBe(stackH);
    const p = small.nodes.find((n) => n.id === "project:pc")!;
    expect(p.y + PROJECT_H / 2).toBeCloseTo(stackH / 2, 5);
    const empty = layoutGraph({ active: [], idle: projects }, machines);
    expect(empty.nodes.map((n) => n.id)).toEqual(["hub", "machine:mac", "machine:mini"]);
    expect(empty).toMatchObject({ width: 200, height: stackH });
  });
});

describe("machineLoad", () => {
  it("counts each computer's awake agents and queue; the Dull agent is this PC's", () => {
    const tasks = [
      task("pc"),
      task("mac", { projectId: "p", machineId: "mac" }),
      task("q", { projectId: "p", machineId: "mac", status: "queued" }),
    ];
    const coordinator = (taskId: string): AgentInfo => ({
      ...sub(taskId, "c"),
      id: `task:${taskId}`,
      role: "coordinator",
    });
    const agents: AgentInfo[] = [
      coordinator("pc"),
      coordinator("mac"),
      sub("mac", "coder"),
      sub("mac", "finished", { status: "done" }),
      { ...sub("x", "r"), id: "dull", taskId: null, role: "dull", status: "idle" },
      sub("gone", "orphan"),
    ];
    expect(machineLoad("local", tasks, agents)).toEqual({
      agents: 3,
      coordinators: 1,
      sub: 1,
      queued: 0,
      working: true,
    });
    expect(machineLoad("mac", tasks, agents)).toEqual({
      agents: 2,
      coordinators: 1,
      sub: 1,
      queued: 1,
      working: true,
    });
    expect(machineLoad("mini", tasks, agents)).toMatchObject({ agents: 0, queued: 0, working: false });
  });
});

describe("needsItems", () => {
  it("lists requests oldest first, then waiting tasks, then plain pauses and reviews newest first", () => {
    const tasks = [
      task("rev-old", { status: "review", finishedAt: "2026-11-13T10:00:00.000Z" }),
      task("ask", { status: "waiting", pending: [request("late", "2026-11-13T13:50:00.000Z")] }),
      task("both", { status: "running", pending: [request("early", "2026-11-13T13:10:00.000Z")] }),
      task("stuck", { status: "waiting" }),
      task("rev-new", { status: "review", finishedAt: "2026-11-13T12:00:00.000Z" }),
      task("calm", { status: "running" }),
      task("paused", { status: "paused", updatedAt: "2026-11-13T11:00:00.000Z" }),
      task("restart", { status: "paused", pausedFor: "restart" }),
      task("paused-new", { status: "paused", updatedAt: "2026-11-13T12:30:00.000Z" }),
    ];
    expect(needsItems(tasks).map((n) => n.key)).toEqual([
      "req:early",
      "req:late",
      "wait:stuck",
      "paused:paused-new",
      "paused:paused",
      "review:rev-new",
      "review:rev-old",
    ]);
  });
});

describe("small derivations", () => {
  it("counts done and skipped steps", () => {
    const t = task("a", {
      steps: [
        { stepId: "1", status: "done" },
        { stepId: "2", status: "skipped" },
        { stepId: "3", status: "active" },
      ],
    });
    expect(stepProgress(t)).toEqual({ done: 2, total: 3 });
  });
});

describe("planLines", () => {
  it("keeps the first lines of a markdown plan without their markers", () => {
    const plan = "# Plan\n\n1. Edit `useScan.ts`\n- Add a setting\n\n---\n* Test it\n> note";
    expect(planLines(plan, 3)).toEqual({ lines: ["Plan", "Edit `useScan.ts`", "Add a setting"], total: 5 });
    expect(planLines(undefined)).toEqual({ lines: [], total: 0 });
  });
});
