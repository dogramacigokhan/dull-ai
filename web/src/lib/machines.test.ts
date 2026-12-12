import type { Capability, Machine } from "@shared/types";
import { describe, expect, it } from "vitest";
import {
  batteryLine,
  insideRoots,
  LOCAL_MACHINE,
  localName,
  machineBattery,
  machineById,
  machinesOf,
  machineStatus,
  pairedSince,
  pathPlaceholder,
  projectMachines,
  remoteMachineOf,
  suggestedFolder,
  theMachine,
  toolAvailability,
  updateBadge,
  waitingFor,
  waitHint,
} from "./machines";

const NOW = new Date("2026-11-14T12:00:00.000Z");
const mac = (over: Partial<Machine> = {}): Machine => ({
  ...LOCAL_MACHINE,
  id: "m1",
  name: "Mac",
  os: "macOS 15.1 (arm64)",
  status: "online",
  pairedAt: "2026-11-14T10:00:00.000Z",
  roots: ["/Users/me/Projects"],
  ...over,
});

describe("machinesOf / machineById / remoteMachineOf / projectMachines", () => {
  it("treats a server without machines as just This PC, and keeps This PC first", () => {
    expect(machinesOf({}).map((m) => m.id)).toEqual(["local"]);
    expect(machinesOf({ machines: [mac()] }).map((m) => m.id)).toEqual(["local", "m1"]);
    const list = [LOCAL_MACHINE, mac()];
    expect(machinesOf({ machines: list })).toBe(list);
  });

  it("maps a task to its machine: no machineId (or no project) = This PC, unknown id = an offline stand-in", () => {
    const machines = [LOCAL_MACHINE, mac()];
    expect(machineById("local", machines).id).toBe("local");
    expect(machineById("m1", machines).name).toBe("Mac");
    expect(machineById("gone", machines)).toMatchObject({ id: "gone", status: "offline" });
    expect(remoteMachineOf({ projectId: "p", machineId: null }, machines)).toBeNull();
    expect(remoteMachineOf(undefined, machines)).toBeNull();
    expect(remoteMachineOf({ projectId: "p", machineId: "m1" }, machines)?.id).toBe("m1");
    expect(remoteMachineOf({ projectId: null, machineId: "m1" }, machines)).toBeNull();
  });

  it("lists a project's computers, This PC first", () => {
    const machines = [LOCAL_MACHINE, mac()];
    const ids = (p: { path: string; machinePaths?: Record<string, string> }) =>
      projectMachines(p, machines).map((m) => m.name);
    expect(ids({ path: "D:/Projects/MyApp", machinePaths: { m1: "/Users/me/Projects/MyApp" } })).toEqual([
      "This PC",
      "Mac",
    ]);
    expect(ids({ path: "", machinePaths: { m1: "/Users/me/Projects/MySite" } })).toEqual(["Mac"]);
    expect(ids({ path: "D:/Projects/MyWebGame" })).toEqual(["This PC"]);
  });

  it("suggests a machine folder from this PC's: first root + the folder's name", () => {
    expect(suggestedFolder(mac({ roots: ["/Users/me/Projects/"] }), "D:/Projects/MyGame")).toBe(
      "/Users/me/Projects/MyGame",
    );
    expect(suggestedFolder(mac(), "D:\\Projects\\web-tool\\")).toBe("/Users/me/Projects/web-tool");
    expect(suggestedFolder(mac({ roots: [] }), "D:/Projects/MyGame")).toBeNull();
    expect(suggestedFolder(mac(), "")).toBeNull();
    expect(suggestedFolder(mac(), "D:/")).toBeNull();
  });

  it("names this computer as the server does (This Mac on a Mac), This PC from an older server", () => {
    const thisMac = { ...LOCAL_MACHINE, name: "This Mac", os: "Darwin Kernel Version 24.1.0 (arm64)" };
    expect(localName([thisMac, mac()])).toBe("This Mac");
    expect(localName([mac()])).toBe("This PC");
    expect(theMachine(thisMac)).toEqual({ low: "this Mac", cap: "This Mac" });
    expect(theMachine(LOCAL_MACHINE)).toEqual({ low: "this PC", cap: "This PC" });
    expect(theMachine(mac())).toEqual({ low: "the Mac", cap: "The Mac" });
    expect(pathPlaceholder(thisMac)).toBe("/Users/me/Projects/MyGame");
    expect(pathPlaceholder({ ...LOCAL_MACHINE, os: "Windows 11 Pro (x64)" })).toBe("C:/Code/MyGame");
    expect(pathPlaceholder(LOCAL_MACHINE)).toBe("C:/Code/MyGame");
    expect(pathPlaceholder(mac())).toBe("/Users/me/Projects/MyGame");
  });

  it("gives an example folder per OS when a machine reports no roots (Linux: a kernel line)", () => {
    const linux = "#1 SMP PREEMPT_DYNAMIC Debian 6.1.115-1 (2024-11-01) (x64)";
    expect(pathPlaceholder({ ...LOCAL_MACHINE, os: linux })).toBe("/home/me/projects/MyGame");
    expect(pathPlaceholder(mac({ roots: [], os: linux }))).toBe("/home/me/projects/MyGame");
    expect(pathPlaceholder(mac({ roots: [], os: "Windows 11 Pro (x64)" }))).toBe("C:/Code/MyGame");
    expect(pathPlaceholder(mac({ roots: [] }))).toBe("/Users/me/Projects/MyGame");
    expect(pathPlaceholder(mac({ roots: [], os: "" }))).toBe("/Users/me/Projects/MyGame");
    expect(pathPlaceholder(mac({ roots: ["/home/me/code/"], os: linux }))).toBe("/home/me/code/MyGame");
  });
});

describe("status, update and wait texts", () => {
  it("labels online, offline with last seen, and revoked", () => {
    expect(machineStatus(mac(), NOW)).toEqual({ label: "Online", tone: "green" });
    expect(machineStatus(mac({ status: "offline", lastSeenAt: "2026-11-14T11:55:00.000Z" }), NOW).label).toBe(
      "Offline · last seen 5m ago",
    );
    expect(machineStatus(mac({ status: "offline", lastSeenAt: null }), NOW).label).toBe(
      "Offline · never connected",
    );
    expect(machineStatus(mac({ status: "revoked" }), NOW)).toEqual({ label: "Revoked", tone: "red" });
  });

  it("names the update and what a task waits for", () => {
    expect(updateBadge({ update: "ok" })).toBeNull();
    expect(updateBadge({ update: "available" })?.text).toBe("Update available");
    expect(updateBadge({ update: "needed" })).toEqual({ text: "Update needed", tone: "amber" });
    expect(waitHint(mac())).toBeNull();
    expect(waitHint(mac({ status: "offline" }))).toBe("Mac is offline: the task will wait for it");
    expect(waitingFor(mac({ update: "needed" }))).toBe("Mac");
    expect(waitingFor(mac())).toBeNull();
    expect(waitingFor(null)).toBeNull();
  });
});

describe("pairedSince", () => {
  const sinceMs = Date.parse("2026-11-14T12:00:00.000Z");

  it("finds a new machine paired after the code was made, not one paired just before it", () => {
    const old = mac({ id: "old", pairedAt: "2026-11-14T11:59:30.000Z" });
    const before = [LOCAL_MACHINE, old];
    expect(pairedSince(before, { machineId: null, sinceMs, before })).toBeNull();
    const fresh = mac({ id: "new", pairedAt: "2026-11-14T12:03:00.000Z" });
    expect(pairedSince([...before, fresh], { machineId: null, sinceMs, before })?.id).toBe("new");
  });

  it("for a re-pair waits for that machine's pairedAt to change, and ignores it while revoked", () => {
    const revoked = mac({ status: "revoked", pairedAt: "2026-11-01T09:00:00.000Z" });
    const code = { machineId: "m1", sinceMs, before: [revoked] };
    expect(pairedSince([revoked], code)).toBeNull();
    const other = mac({ id: "m2", pairedAt: "2026-11-14T12:01:00.000Z" });
    expect(pairedSince([revoked, other], code)).toBeNull();
    expect(pairedSince([mac({ pairedAt: "2026-11-14T12:02:00.000Z" })], code)?.id).toBe("m1");
  });
});

describe("paths and tools", () => {
  it("checks a path against the runner's roots", () => {
    const roots = ["/Users/me/Projects/"];
    expect(insideRoots("/Users/me/Projects/MyApp", roots)).toBe(true);
    expect(insideRoots("/Users/me/Projects", roots)).toBe(true);
    expect(insideRoots("/Users/me/ProjectsX/a", roots)).toBe(false);
    expect(insideRoots("/etc", [])).toBe(true);
  });

  it("lists a CLI per machine: This PC from detected, others from their tools, revoked left out", () => {
    const cap = {
      id: "asc",
      detected: { found: true, path: "D:/bin/asc.exe", version: "6.6.1", checkedAt: "" },
    } as Capability;
    const machines = [
      LOCAL_MACHINE,
      mac({ tools: [{ capabilityId: "asc", found: false, path: null, version: null }] }),
      mac({ id: "m2", name: "Air" }),
      mac({ id: "m3", status: "revoked" }),
    ];
    expect(toolAvailability(cap, machines).map((t) => [t.name, t.state, t.version])).toEqual([
      ["This PC", "found", "6.6.1"],
      ["Mac", "missing", null],
      ["Air", "unknown", null],
    ]);
  });
});

describe("battery", () => {
  const b = (
    state: "discharging" | "charging" | "charged" | "ac",
    percent: number,
    minutesLeft: number | null,
  ) => ({
    state,
    percent,
    minutesLeft,
  });
  it("reads like the menu bar: state and percent, never pmset's unreliable time estimate", () => {
    expect(batteryLine(b("discharging", 85, 1200))).toBe("85% · on battery");
    expect(batteryLine(b("discharging", 57, null))).toBe("57% · on battery");
    expect(batteryLine(b("charging", 92, 35))).toBe("Charging · 92%");
    expect(batteryLine(b("charging", 92, null))).toBe("Charging · 92%");
    expect(batteryLine(b("charged", 100, null))).toBe("Charged · 100%");
    expect(batteryLine(b("ac", 80, null))).toBe("On power · not charging · 80%");
  });
  it("shown only while the machine is online and reported one", () => {
    const battery = { ...b("discharging", 85, 252), at: NOW.toISOString() };
    expect(machineBattery(mac({ battery }))).toBe(battery);
    expect(machineBattery(mac({ battery, status: "offline" }))).toBeNull();
    expect(machineBattery(mac())).toBeNull();
  });
});
