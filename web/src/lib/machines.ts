// Remote machines (docs/MACHINES.md): which computers a project has a folder on, which one a task runs on, and how a
// machine's state reads. Pure (no React); `useMachines` in lib/state.ts reads the list. An older server sends no
// AppState.machines: that is just This PC. The folder rules themselves are shared with the server (@shared/folders).
// The local computer's name comes from the server: "This PC", "This Mac" when the server runs on a Mac (localName).
import { folderMachines, taskMachine } from "@shared/folders";
import { UPDATE_MIN_RUNNER } from "@shared/runner";
import type {
  Capability,
  Machine,
  MachineBattery,
  MachineStatus,
  Project,
  ServerPlatform,
  Task,
} from "@shared/types";
import type { Tone } from "@/components/status";
import { ago } from "./format";

export const LOCAL_ID = "local";

/** This PC when the server doesn't describe it (a server older than machines). */
export const LOCAL_MACHINE: Machine = {
  id: LOCAL_ID,
  name: "This PC",
  os: "",
  hostname: "",
  status: "online",
  lastSeenAt: null,
  pairedAt: null,
  runnerVersion: null,
  latestRunnerVersion: "",
  update: "ok",
  roots: [],
  tools: [],
};

/** This computer's name as the server gives it ("This PC" / "This Mac"); "This PC" from a server older than machines. */
export const localName = (machines: readonly Pick<Machine, "id" | "name">[]): string =>
  machines.find((m) => m.id === LOCAL_ID)?.name ?? LOCAL_MACHINE.name;

/** This PC first, then the paired machines by name (the server's order; renames re-sort). */
export function sortMachines(machines: readonly Machine[]): Machine[] {
  return machines.toSorted(
    (a, b) =>
      Number(b.id === LOCAL_ID) - Number(a.id === LOCAL_ID) ||
      a.name.localeCompare(b.name, undefined, { sensitivity: "base" }) ||
      a.id.localeCompare(b.id),
  );
}

/** AppState.machines with This PC always first (missing on older servers). */
export function machinesOf(state: { machines?: Machine[] }): Machine[] {
  const list = state.machines ?? [];
  return list[0]?.id === LOCAL_ID
    ? list
    : sortMachines([LOCAL_MACHINE, ...list.filter((m) => m.id !== LOCAL_ID)]);
}

/** Paired machines only (everything but This PC). */
export const pairedMachines = (machines: readonly Machine[]) => machines.filter(isPaired);

/** Whether a machine is a paired one (not This PC). */
export const isPaired = (m: Pick<Machine, "id">) => m.id !== LOCAL_ID;

/** A machine by id: This PC for "local"; an offline stand-in for an id the list lacks. */
export function machineById(id: string, machines: readonly Machine[]): Machine {
  const found = machines.find((m) => m.id === id);
  if (found) return found;
  return id === LOCAL_ID
    ? LOCAL_MACHINE
    : { ...LOCAL_MACHINE, id, name: "Unknown machine", status: "offline" as const };
}

/** The computers a project has a folder on, This PC first (chips on its card, the new task's switch). */
export const projectMachines = (
  project: Pick<Project, "path" | "machinePaths">,
  machines: readonly Machine[],
): Machine[] => folderMachines(project).map((id) => machineById(id, machines));

/** The task's machine when it runs off this PC, else null (badges show only then). */
export function remoteMachineOf(
  task: Pick<Task, "projectId" | "machineId"> | null | undefined,
  machines: readonly Machine[],
): Machine | null {
  const id = task ? taskMachine(task) : LOCAL_ID;
  return id === LOCAL_ID ? null : machineById(id, machines);
}

/** A project's folder on a machine, guessed from this PC's: "<its first root>/<the PC folder's name>"; null when either is missing. */
export function suggestedFolder(machine: Pick<Machine, "roots">, pcPath: string): string | null {
  const root = machine.roots[0]?.replace(/[\\/]+$/, "");
  const name = pcPath
    .trim()
    .replace(/[\\/]+$/, "")
    .split(/[\\/]/)
    .pop();
  return root && name && !/^[A-Za-z]:$/.test(name) ? `${root}/${name}` : null;
}

/** Why a machine can't take tasks now (they wait in the queue); null = it can. */
export type MachineBlock = "offline" | "revoked" | "update";

export function machineBlock(m: Machine): MachineBlock | null {
  if (m.status === "revoked") return "revoked";
  if (m.status === "offline") return "offline";
  return m.update === "needed" ? "update" : null;
}

/** One word per status (chips); `machineStatus` adds when an offline machine was last seen. */
export const STATUS_WORD = {
  online: "Online",
  offline: "Offline",
  revoked: "Revoked",
} as const satisfies Record<MachineStatus, string>;

/** "Online", "Offline · last seen 5m ago", "Revoked", with the dot's tone. */
export function machineStatus(m: Machine, now: Date): { label: string; tone: Tone } {
  switch (m.status) {
    case "online":
      return { label: "Online", tone: "green" };
    case "revoked":
      return { label: "Revoked", tone: "red" };
    case "offline":
      return {
        label: m.lastSeenAt ? `Offline · last seen ${ago(m.lastSeenAt, now)}` : "Offline · never connected",
        tone: "neutral",
      };
  }
}

/** The battery shown for a machine: only while it is online and its runner reported one (runner 0.4.0+). */
export const machineBattery = (m: Machine): MachineBattery | null =>
  m.status === "online" ? (m.battery ?? null) : null;

/**
 * The battery in words (screen readers, Settings): "85% · on battery", "Charging · 92%", "Charged · 100%",
 * "On power · not charging · 80%". No time left / to full (owner, 2026-11-19): pmset's estimate follows the current
 * draw, so an idle Mac always read ~20h; macOS itself stopped showing it as unreliable. minutesLeft is ignored.
 */
export function batteryLine(b: Pick<MachineBattery, "percent" | "state">): string {
  const pct = `${b.percent}%`;
  switch (b.state) {
    case "discharging":
      return `${pct} · on battery`;
    case "charging":
      return `Charging · ${pct}`;
    case "charged":
      return `Charged · ${pct}`;
    case "ac":
      return `On power · not charging · ${pct}`;
  }
}

/** The runner's version badge: "Update needed" (no tasks until updated) or "Update available"; null when current. */
export function updateBadge(m: Pick<Machine, "update">): { text: string; tone: Tone } | null {
  if (m.update === "needed") return { text: "Update needed", tone: "amber" };
  if (m.update === "available") return { text: "Update available", tone: "neutral" };
  return null;
}

/** Its runner updates itself (UPDATE_MIN_RUNNER+, d-0084); an older one needs one manual `dull-runner update`. */
export function selfUpdates(m: Pick<Machine, "runnerVersion">): boolean {
  const parse = (v: string | null) =>
    /^\s*(\d+)\.(\d+)\.(\d+)/
      .exec(v ?? "")
      ?.slice(1)
      .map(Number) ?? null;
  const have = parse(m.runnerVersion);
  const min = parse(UPDATE_MIN_RUNNER);
  if (!have || !min) return false;
  for (let i = 0; i < 3; i++) if (have[i] !== min[i]) return have[i]! > min[i]!;
  return true;
}

/** New task: what happens when its machine can't take it ("Mac is offline: the task will wait for it"). */
export function waitHint(m: Machine): string | null {
  switch (machineBlock(m)) {
    case "offline":
      return `${m.name} is offline: the task will wait for it`;
    case "revoked":
      return `${m.name} is revoked: the task will wait until it is paired again`;
    case "update":
      return `${m.name} needs a runner update: the task will wait for it`;
    default:
      return null;
  }
}

/** A computer in a sentence: "the Mac" / "The Mac", "this PC" / "This PC" ("this Mac" when the server runs on a Mac). */
export function theMachine(m: Pick<Machine, "id" | "name">): { low: string; cap: string } {
  if (m.id === LOCAL_ID) return { low: m.name.replace(/^This /, "this "), cap: m.name };
  return { low: `the ${m.name}`, cap: `The ${m.name}` };
}

/** A queued task's machine when it is what the task waits for ("Waiting for Mac"), else null. */
export const waitingFor = (machine: Machine | null): string | null =>
  machine && machineBlock(machine) ? machine.name : null;

/** Clock skew allowed between this device and the server when matching a pairing to its code. */
const PAIR_SKEW_MS = 60_000;

/**
 * The machine that paired with the code made at `sinceMs` (this device's clock), given the list `before` it was made:
 * for a re-pair that machine once its pairedAt changes; for a new pairing a machine paired since. Null until then.
 */
export function pairedSince(
  machines: readonly Machine[],
  code: { machineId: string | null; sinceMs: number; before: readonly Machine[] },
): Machine | null {
  const pairedBefore = new Map(code.before.map((m) => [m.id, m.pairedAt]));
  return (
    machines.find(
      (m) =>
        isPaired(m) &&
        (code.machineId === null || m.id === code.machineId) &&
        m.status !== "revoked" &&
        m.pairedAt !== null &&
        m.pairedAt !== pairedBefore.get(m.id) &&
        Date.parse(m.pairedAt) >= code.sinceMs - PAIR_SKEW_MS,
    ) ?? null
  );
}

/** Example projects folders per OS (the server's util.exampleFolder uses the same). */
const EXAMPLE_ROOT = {
  windows: "C:/Code",
  macos: "/Users/me/Projects",
  linux: "/home/me/projects",
} as const satisfies Record<ServerPlatform, string>;

/**
 * The OS a machine's os line names: "Windows 11 Pro (x64)", "macOS 15.1 (arm64)" or "Darwin Kernel …", anything else
 * is a Linux kernel line. No line: this computer on an older server = Windows, a paired one = macOS.
 */
function osOf(m: Pick<Machine, "id" | "os">): ServerPlatform {
  if (!m.os) return isPaired(m) ? "macos" : "windows";
  if (/^windows/i.test(m.os)) return "windows";
  return /darwin|macos/i.test(m.os) ? "macos" : "linux";
}

/** An example projects folder on that machine: a paired one's first root, else the usual one for its OS. */
export function projectsRoot(m: Pick<Machine, "id" | "os" | "roots">): string {
  return ((isPaired(m) ? m.roots[0] : undefined) ?? EXAMPLE_ROOT[osOf(m)]).replace(/\/+$/, "");
}

/** The Folder field's example path on that machine. */
export const pathPlaceholder = (m: Pick<Machine, "id" | "os" | "roots">) => `${projectsRoot(m)}/MyGame`;

/** Whether a POSIX path lies inside one of the runner's roots (no roots reported = can't tell = true). */
export function insideRoots(path: string, roots: readonly string[]): boolean {
  if (roots.length === 0) return true;
  const p = path.trim().replace(/\/+$/, "");
  return roots.some((r) => {
    const root = r.replace(/\/+$/, "");
    return p === root || p.startsWith(`${root}/`);
  });
}

/** Where a CLI capability is found, per machine (This PC from Capability.detected, the rest from Machine.tools). */
export interface ToolOnMachine {
  machineId: string;
  name: string;
  state: "found" | "missing" | "unknown";
  version: string | null;
  path: string | null;
}

export function toolAvailability(c: Capability, machines: readonly Machine[]): ToolOnMachine[] {
  return machines
    .filter((m) => m.status !== "revoked")
    .map((m) => {
      if (!isPaired(m)) {
        const d = c.detected;
        return {
          machineId: m.id,
          name: m.name,
          state: d ? (d.found ? "found" : "missing") : "unknown",
          version: d?.version ?? null,
          path: d?.path ?? null,
        };
      }
      const t = m.tools.find((x) => x.capabilityId === c.id);
      return {
        machineId: m.id,
        name: m.name,
        state: t ? (t.found ? "found" : "missing") : "unknown",
        version: t?.version ?? null,
        path: t?.path ?? null,
      };
    });
}
