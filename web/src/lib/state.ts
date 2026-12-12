import type { AppState, IntegrationInfo, Machine, SystemSample, Task } from "@shared/types";
import { integrationMarks, type IntegrationMarks } from "@shared/dullProject";
import { queryOptions, useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { api } from "./api";
import { LOCAL_MACHINE, localName, machinesOf } from "./machines";
import { qk } from "./queryKeys";

/** The AppState snapshot. SSE keeps it fresh (staleTime Infinity); a reconnect invalidates it. */
export const stateQuery = queryOptions({
  queryKey: qk.state(),
  queryFn: ({ signal }) => api.state(signal),
  staleTime: Infinity,
});

/**
 * GET /api/system?range=10m: the dashboard's System rows and machine nodes. SSE "system" (this PC) and "machine_system"
 * (paired machines) extend it; a reconnect refetches it.
 */
export const recentSystemQuery = queryOptions({
  queryKey: qk.system("10m"),
  queryFn: ({ signal }) => api.system("10m", signal),
  staleTime: Infinity,
});

/** Read a slice of AppState: `const tasks = useAppState((s) => s.tasks)`. Returns the full query result. */
export function useAppState<T>(select: (state: AppState) => T) {
  return useQuery({ ...stateQuery, select });
}

/**
 * A task's title and project by id, what TaskTitle shows (e.g. the task another one waits for, Task.startAfter);
 * undefined for none or while loading.
 */
export function useTaskTitle(
  taskId: string | null | undefined,
): Pick<Task, "title" | "projectId"> | undefined {
  return useAppState((s) => {
    const t = taskId ? s.tasks.find((x) => x.id === taskId) : undefined;
    return t && { title: t.title, projectId: t.projectId };
  }).data;
}

const ONLY_LOCAL: Machine[] = [LOCAL_MACHINE];

/** This PC + the paired machines (This PC first); just This PC while loading or from an older server. */
export function useMachines(): Machine[] {
  return useAppState(machinesOf).data ?? ONLY_LOCAL;
}

const NO_INTEGRATIONS: IntegrationInfo[] = [];

/** The integrations Dull found (AppState.integrations; SSE "integration" replaces them); none while loading. */
export function useIntegrations(): IntegrationInfo[] {
  return useAppState((s) => s.integrations).data ?? NO_INTEGRATIONS;
}

/** Some integration is on here (integration-only controls show, e.g. a step's "Send to an integration"); false while loading. */
export function useAnyIntegrationOn(): boolean {
  return useAppState((s) => s.integrations.some((i) => i.on)).data ?? false;
}

/**
 * What marks a routine or step as an integration's work (shared/dullProject.ts), from AppState.integrations: Dull's own
 * project shows routines without them.
 */
export function useIntegrationMarks(): IntegrationMarks {
  const list = useIntegrations();
  return useMemo(() => integrationMarks(list), [list]);
}

/** This computer's name: "This PC", or "This Mac" when the server runs on a Mac ("This PC" while loading). */
export function useLocalName(): string {
  return useAppState((s) => localName(s.machines ?? [])).data ?? LOCAL_MACHINE.name;
}

/** The latest PC sample from the SSE "system" stream; null until the first one (server batch S4). */
export function useSystemLatest() {
  return useQuery<SystemSample | null>({
    queryKey: qk.systemLatest(),
    queryFn: () => null,
    initialData: null,
    staleTime: Infinity,
  }).data;
}
