// A project's folder per computer (owner, 2026-11-15; docs/MACHINES.md §7): this PC's (Project.path, "" = none) and one
// per paired machine (Project.machinePaths). A task runs on one of them (Task.machineId). Pure helpers shared by the server
// and the web app. Server: import from "../../shared/folders.ts"; web: "@shared/folders".
import { LOCAL_MACHINE } from "./runner.ts";
import type { Project, Task } from "./types.ts";

type Folders = Pick<Project, "path" | "machinePaths">;

/** The project's folder on that computer (LOCAL_MACHINE = this PC), or null when it has none there. */
export function folderOn(p: Folders, machineId: string): string | null {
  return (machineId === LOCAL_MACHINE ? p.path : p.machinePaths?.[machineId]) || null;
}

/** The computers the project has a folder on: this PC first (when it has one here), then the paired machines in order. */
export function folderMachines(p: Folders): string[] {
  const paired = Object.entries(p.machinePaths ?? {}).filter(([id, f]) => f && id !== LOCAL_MACHINE).map(([id]) => id);
  return p.path ? [LOCAL_MACHINE, ...paired] : paired;
}

/** Where a new task of the project runs unless the owner picks: this PC when it has a folder here, else its first machine; null = no folder at all. */
export const defaultMachine = (p: Folders): string | null => folderMachines(p)[0] ?? null;

/** The computer a task runs on: Task.machineId (absent / null = this PC); a task without a project always runs on this PC. */
export const taskMachine = (t: Pick<Task, "projectId" | "machineId">): string => (t.projectId && t.machineId) || LOCAL_MACHINE;

/**
 * The folder a task works in: its worktree's once made (Task.worktreeAt), else its project's on the task's computer, else
 * Task.folder; null = none (no folder on that computer, or the project is gone).
 */
export function taskFolder(t: Pick<Task, "projectId" | "machineId" | "folder" | "worktreeAt">, project: Folders | null | undefined): string | null {
  return t.worktreeAt?.folder ?? (t.projectId ? (project ? folderOn(project, taskMachine(t)) : null) : t.folder);
}

/**
 * Whether that computer is at work: a task on it is running (a coordinator turn, background sub-agents or a script step).
 * The server asks a paired machine for its stats only then (and only while the app is open); the dashboard shows that
 * machine's System row only then.
 */
export const machineWorking = (machineId: string, tasks: readonly Pick<Task, "projectId" | "machineId" | "status">[]): boolean =>
  tasks.some((t) => t.status === "running" && taskMachine(t) === machineId);
