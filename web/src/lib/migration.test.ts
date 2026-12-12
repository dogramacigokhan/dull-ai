import type { Machine, Project, Task, TaskMigration } from "@shared/types";
import { describe, expect, it } from "vitest";
import { LOCAL_MACHINE } from "./machines";
import {
  defaultTarget,
  migrateItem,
  migrationLine,
  migrationTargets,
  targetStatus,
  untilHint,
  whenHint,
  whenOptions,
} from "./migration";

const NOW = new Date("2026-11-15T12:00:00");
const machine = (id: string, over: Partial<Machine> = {}): Machine => ({
  ...LOCAL_MACHINE,
  id,
  name: id === "mac" ? "Mac" : id === "mini" ? "Mac mini" : id,
  status: "online",
  pairedAt: "2026-11-14T10:00:00.000Z",
  ...over,
});
const project = (machinePaths: Record<string, string>, path = "D:/Projects/MyApp"): Project => ({
  id: "p1",
  name: "MyApp",
  path,
  machinePaths,
  kind: "react-native",
  description: "",
  exclusive: false,
  createdAt: "2026-11-01T00:00:00.000Z",
});
type T = Pick<Task, "projectId" | "machineId" | "status" | "startedAt" | "migration">;
const task = (over: Partial<T> = {}): T => ({
  projectId: "p1",
  machineId: null,
  status: "running",
  startedAt: "2026-11-15T11:00:00.000Z",
  ...over,
});
const migration = (over: Partial<TaskMigration> = {}): Pick<Task, "migration"> => ({
  migration: {
    to: "mac",
    from: "local",
    when: "now",
    whileOffline: "keep",
    phase: "scheduled",
    at: "x",
    ...over,
  },
});

const machines = [LOCAL_MACHINE, machine("mac"), machine("mini")];
const both = project({ mac: "/Users/me/Projects/MyApp", mini: "/Users/me/Projects/MyApp" });

describe("migrationTargets / defaultTarget / targetStatus", () => {
  it("lists the project's other computers with how each reads; revoked and update-needed ones are disabled", () => {
    const list = [
      LOCAL_MACHINE,
      machine("mac", { status: "offline", lastSeenAt: "2026-11-15T11:55:00" }),
      machine("mini"),
      machine("old", { status: "revoked" }),
      machine("stale", { update: "needed" }),
    ];
    const p = project({ mac: "/a", mini: "/b", old: "/c", stale: "/d", gone: "/e" });
    const others = [
      task({ machineId: "mini" }),
      task({ machineId: "mini", status: "waiting" }),
      task({ machineId: "mini" }),
    ];
    const rows = migrationTargets(task(), p, list, [...others, task()]);
    expect(rows.map((r) => [r.machine.id, r.state.kind, r.disabled])).toEqual([
      ["mac", "offline", false],
      ["mini", "busy", false],
      ["old", "revoked", true],
      ["stale", "update", true],
    ]);
    expect(rows.map((r) => targetStatus(r.state, NOW).label)).toEqual([
      "Offline · seen 5m ago",
      "2 tasks working",
      "Revoked",
      "Update needed",
    ]);
    expect(targetStatus({ kind: "busy", working: 1 }, NOW).label).toBe("1 task working");
    expect(targetStatus({ kind: "offline", lastSeenAt: null }, NOW).label).toBe("Offline");
  });

  it("offers This PC to a task on the Mac, never the task's own computer", () => {
    const rows = migrationTargets(task({ machineId: "mac" }), both, machines, []);
    expect(rows.map((r) => [r.machine.id, r.state.kind])).toEqual([
      ["local", "idle"],
      ["mini", "idle"],
    ]);
  });

  it("pre-selects the first idle computer, else the first online, else the first that takes tasks", () => {
    const busy = [task({ machineId: "mac" })];
    expect(defaultTarget(migrationTargets(task(), both, machines, busy))?.machine.id).toBe("mini");
    const offline = [LOCAL_MACHINE, machine("mac", { status: "offline" }), machine("mini")];
    expect(
      defaultTarget(migrationTargets(task(), both, offline, [task({ machineId: "mini" })]))?.machine.id,
    ).toBe("mini");
    const none = [
      LOCAL_MACHINE,
      machine("mac", { status: "revoked" }),
      machine("mini", { status: "offline" }),
    ];
    expect(defaultTarget(migrationTargets(task(), both, none, []))?.machine.id).toBe("mini");
    expect(defaultTarget([])).toBeUndefined();
  });
});

describe("migrateItem", () => {
  const one = project({ mac: "/Users/me/Projects/MyApp" });
  const pcOnly = project({});
  const withMac = [LOCAL_MACHINE, machine("mac")];

  it("moves to the one target by name, or asks when there are several", () => {
    expect(migrateItem(task(), one, machines)).toEqual({ kind: "move", label: "Migrate to Mac…" });
    expect(migrateItem(task(), both, machines)).toEqual({ kind: "move", label: "Migrate to…" });
    const revoked = [LOCAL_MACHINE, machine("mac"), machine("mini", { status: "revoked" })];
    expect(migrateItem(task(), both, revoked)).toEqual({ kind: "move", label: "Migrate to Mac…" });
    expect(migrateItem(task({ status: "paused" }), one, machines)?.kind).toBe("move");
    expect(migrateItem(task({ status: "queued" }), one, machines)?.kind).toBe("move");
    // offline is fine (the migration waits or pauses)
    const offline = [LOCAL_MACHINE, machine("mac", { status: "offline" })];
    expect(migrateItem(task(), one, offline)?.kind).toBe("move");
  });

  it("offers Cancel while a migration can be called off, nothing while its session is closing", () => {
    expect(migrateItem({ ...task(), ...migration({ phase: "waiting" }) }, one, machines)).toEqual({
      kind: "cancel",
    });
    expect(migrateItem({ ...task(), ...migration({ phase: "moving" }) }, one, machines)).toBeNull();
  });

  it("has no item for unstarted or finished tasks, or with no other computer", () => {
    expect(migrateItem(task({ startedAt: null }), one, machines)).toBeNull();
    expect(migrateItem(task({ status: "review" }), one, machines)).toBeNull();
    expect(migrateItem(task({ status: "done" }), one, machines)).toBeNull();
    expect(migrateItem(task(), pcOnly, [LOCAL_MACHINE])).toBeNull();
    expect(migrateItem(task(), pcOnly, [LOCAL_MACHINE, machine("mac", { status: "revoked" })])).toBeNull();
  });

  it("shows why it can't move: no project, the Dull project, computers that can't take tasks", () => {
    expect(migrateItem(task({ projectId: null }), undefined, withMac)).toEqual({
      kind: "blocked",
      label: "Migrate to Mac…",
      reason: "No project: This PC only",
    });
    expect(migrateItem(task(), { ...pcOnly, self: true }, machines)).toEqual({
      kind: "blocked",
      label: "Migrate to…",
      reason: "Dull runs on This PC only",
    });
    expect(migrateItem(task(), one, [LOCAL_MACHINE, machine("mac", { update: "needed" })])).toEqual({
      kind: "blocked",
      label: "Migrate to Mac…",
      reason: "Mac needs a runner update",
    });
    const mac = machine("mac", { status: "revoked" });
    expect(migrateItem(task(), one, [LOCAL_MACHINE, mac, machine("mini")])).toMatchObject({
      label: "Migrate to Mac…",
      reason: "Mac is revoked",
    });
    const stale = [
      LOCAL_MACHINE,
      machine("mac", { update: "needed" }),
      machine("mini", { update: "needed" }),
    ];
    expect(migrateItem(task(), both, stale)).toMatchObject({ reason: "Runner update or re-pairing needed" });
  });

  it("offers to set the project's folder when it has none on another computer", () => {
    expect(migrateItem(task(), pcOnly, withMac)).toEqual({
      kind: "blocked",
      label: "Migrate to Mac…",
      reason: "No folder on Mac",
      fix: { projectId: "p1", label: "Set folder on Mac…" },
    });
    expect(migrateItem(task(), pcOnly, machines)).toEqual({
      kind: "blocked",
      label: "Migrate to…",
      reason: "No folder on other computers",
      fix: { projectId: "p1", label: "Set folders…" },
    });
    // a task on the Mac in a project without a folder on this PC
    const macOnly = project({ mac: "/Users/me/Projects/MyApp" }, "");
    expect(migrateItem(task({ machineId: "mac" }), macOnly, withMac)).toMatchObject({
      reason: "No folder on This PC",
      fix: { label: "Set folder on This PC…" },
    });
  });
});

describe("the sheet's hints", () => {
  it("offers Next step only with steps", () => {
    expect(whenOptions(true).map((o) => o.value)).toEqual(["now", "agents", "opportunity", "step", "milestone"]);
    expect(whenOptions(false).map((o) => o.value)).toEqual(["now", "agents", "opportunity", "milestone"]);
  });

  it("explains each When in one line, naming the current step", () => {
    expect(whenHint("now")).toBe("Running sub-agents save their notes, then stop; the agent hands over now (the app steps in after 2 min).");
    expect(whenHint("agents")).toBe("Running sub-agents finish first (no new ones start); then the agent hands over.");
    expect(whenHint("opportunity")).toBe("The agent picks a clean moment.");
    expect(whenHint("step", "Build bundle")).toBe("After “Build bundle”.");
    expect(whenHint("step", "iOS build", 1)).toBe("After “iOS build” and 1 more.");
    expect(whenHint("step")).toBe("When the current step ends.");
    expect(whenHint("milestone")).toBe("At the agent's next progress report.");
  });

  it("explains Pause / Keep running with the picked When", () => {
    const at = (when: "now" | "step", working = true) => ({ name: "Mac", when, working });
    expect(untilHint("pause", at("now"))).toBe("Hands over now, then waits for Mac.");
    expect(untilHint("pause", at("step"))).toBe("Hands over at the next step, then waits for Mac.");
    expect(untilHint("keep", at("now"))).toBe("Works on here; migrates once Mac is online.");
    expect(untilHint("keep", at("step"))).toBe(
      "Works on here; migrates at the next step once Mac is online.",
    );
    expect(untilHint("pause", at("now", false))).toBe("Moves now, then waits for Mac.");
    expect(untilHint("keep", at("now", false))).toBe("Stays here; moves once Mac is online.");
  });
});

describe("migrationLine", () => {
  const offline = [LOCAL_MACHINE, machine("mac", { status: "offline" })];
  const line = (over: Partial<TaskMigration>, list = machines) => migrationLine(migration(over), list, NOW);

  it("reads each phase, cancelable until the session closes", () => {
    expect(migrationLine({}, machines, NOW)).toBeNull();
    expect(line({ when: "step" })).toEqual({
      text: "Migrate to Mac · at the next step",
      short: "Migrate to Mac · next step",
      tone: "neutral",
      cancelable: true,
    });
    expect(line({ when: "milestone" })?.text).toBe("Migrate to Mac · at the next milestone");
    expect(line({ when: "step" }, offline)?.text).toBe("Migrate to Mac · waits for Mac to come online");
    expect(line({ when: "step", whileOffline: "pause" }, offline)?.text).toBe(
      "Migrate to Mac · at the next step",
    );
    expect(line({ phase: "handover", stepInAt: "2026-11-15T14:32:00" })).toEqual({
      text: "Migrating to Mac · handing over · app steps in 14:32",
      short: "Migrating to Mac · handover",
      tone: "accent",
      cancelable: true,
    });
    expect(line({ phase: "handover", when: "opportunity" })?.text).toBe(
      "Migrate to Mac · at the agent's next clean moment",
    );
    expect(line({ phase: "handover", when: "opportunity" })?.short).toBe("Migrate to Mac · when ready");
    expect(line({ phase: "handover", interrupted: true, stepInAt: "2026-11-15T14:35:00" })?.text).toBe(
      "Migrating to Mac · interrupted for the handover",
    );
    expect(line({ phase: "moving" })).toEqual({
      text: "Migrating to Mac…",
      short: "Migrating to Mac…",
      tone: "accent",
      cancelable: false,
    });
    expect(line({ phase: "waiting" }, offline)?.text).toBe(
      "Migrating to Mac · handed over · waiting for Mac",
    );
    expect(line({ phase: "waiting" }, offline)?.short).toBe("Handed over · waits for Mac");
    expect(line({ phase: "waiting" })?.short).toBe("Handed over · queued on Mac");
    expect(line({ phase: "waiting" })?.text).toBe("Migrating to Mac · handed over · queued on Mac");
    expect(line({ phase: "waiting", to: "local", from: "mac" })?.text).toBe(
      "Migrating to This PC · handed over · queued on This PC",
    );
  });
});
