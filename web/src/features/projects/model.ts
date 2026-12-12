import type { Capability, Project, ProjectKind, Routine, Task } from "@shared/types";
import { needsYou } from "@/lib/tasks";

export const KINDS = [
  "unity",
  "react-native",
  "web",
  "js-game",
  "other",
] as const satisfies readonly ProjectKind[];

export const KIND_LABEL = {
  unity: "Unity",
  "react-native": "React Native",
  web: "Web",
  "js-game": "JS game",
  other: "Other",
} as const satisfies Record<ProjectKind, string>;

export interface ProjectNumbers {
  needsYou: number;
  running: number;
  queued: number;
  total: number;
  done: number;
}

export function projectNumbers(projectId: string, tasks: readonly Task[]): ProjectNumbers {
  const mine = tasks.filter((t) => t.projectId === projectId);
  return {
    needsYou: mine.filter(needsYou).length,
    running: mine.filter((t) => t.status === "running").length,
    queued: mine.filter((t) => t.status === "queued").length,
    total: mine.filter((t) => t.status !== "draft").length,
    done: mine.filter((t) => t.status === "done").length,
  };
}

/** The routine this project's tasks use most (ties: the most recent); null before any task picked one. */
export function usualRoutine(
  projectId: string,
  tasks: readonly Task[],
  routines: readonly Routine[],
): Routine | null {
  const uses = new Map<string, { n: number; last: string }>();
  for (const t of tasks) {
    const id = t.projectId === projectId ? t.routine?.routineId : null;
    if (!id) continue;
    const u = uses.get(id) ?? { n: 0, last: "" };
    uses.set(id, { n: u.n + 1, last: t.updatedAt > u.last ? t.updatedAt : u.last });
  }
  const best = [...uses].toSorted(([, a], [, b]) => b.n - a.n || b.last.localeCompare(a.last))[0];
  return best ? (routines.find((r) => r.id === best[0]) ?? null) : null;
}

/** Routines that fit this kind of project (no kinds = any), A–Z; archived ones only when picked already. */
export function routinesForKind(
  kind: ProjectKind,
  routines: readonly Routine[],
  keepId?: string | null,
): Routine[] {
  return routines
    .filter(
      (r) =>
        r.id === keepId || (!r.archived && (r.projectKinds.length === 0 || r.projectKinds.includes(kind))),
    )
    .toSorted((a, b) => a.name.localeCompare(b.name));
}

/** CLIs and notes agents get in this project (no project ids = every project). */
export const toolsFor = (project: Project, capabilities: readonly Capability[]) =>
  capabilities.filter((c) => c.enabled && (c.projectIds.length === 0 || c.projectIds.includes(project.id)));
