import type { StartBuildBody } from "@shared/types";
import { queryOptions, useMutation } from "@tanstack/react-query";
import { toast } from "sonner";
import { api } from "@/lib/api";
import { qk } from "@/lib/queryKeys";
import { useAppState } from "@/lib/state";
import { ASK_AGENT_TEXT, buildCounts } from "./model";

// Builds queries and mutations. Started / changed tasks come back through SSE ("task"); nothing is written here.

/** Build routines, and their builds running now / waiting to start (More page row); undefined while loading. */
export const useBuildCounts = () =>
  useAppState((s) => {
    const ids = new Set(s.routines.filter((r) => r.build && !r.archived).map((r) => r.id));
    return { routines: ids.size, ...buildCounts(s.tasks, ids) };
  }).data;

/** The branch picker's list (the server runs `git fetch` at most once a minute, so a minute stale is fine). */
export const branchesQuery = (routineId: string) =>
  queryOptions({
    queryKey: qk.buildBranches(routineId),
    queryFn: ({ signal }) => api.buildBranches(routineId, signal),
    staleTime: 60_000,
  });

/** The commit sheet's list for one branch (same once-a-minute fetch on the server). */
export const commitsQuery = (routineId: string, branch: string) =>
  queryOptions({
    queryKey: qk.buildCommits(routineId, branch),
    queryFn: ({ signal }) => api.buildCommits(routineId, branch, signal),
    staleTime: 60_000,
  });

/** POST /api/builds/:routineId/start (now, after a task, or at a time). */
export const useStartBuild = (routineId: string) =>
  useMutation({ mutationFn: (body: StartBuildBody) => api.startBuild(routineId, body) });

/** "Ask an agent" on a failed build: a message to the task opens a coordinator on it (uses tokens). */
export const useAskAgent = (taskId: string) =>
  useMutation({
    mutationFn: () => api.sendTaskMessage(taskId, ASK_AGENT_TEXT),
    onSuccess: () => toast.success("Asked an agent to look into it"),
  });
