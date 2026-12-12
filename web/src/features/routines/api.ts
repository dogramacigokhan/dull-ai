import type { Routine } from "@shared/types";
import { useMutation } from "@tanstack/react-query";
import { toast } from "sonner";
import { api } from "@/lib/api";

// Routine mutations. Results come back through SSE ("routine", "task"); nothing is written into the cache here.

type RoutinePatch = Partial<Routine> & { note?: string };

export const useUpdateRoutine = (routineId: string) =>
  useMutation({ mutationFn: (patch: RoutinePatch) => api.updateRoutine(routineId, patch) });

export const useCreateRoutine = () =>
  useMutation({ mutationFn: (body: Partial<Routine> & { name: string }) => api.createRoutine(body) });

export const useArchiveRoutine = (routineId: string) =>
  useMutation({ mutationFn: () => api.archiveRoutine(routineId) });

/** Restore vN (versions timeline, the library's recent agent changes): the server saves it as a new version. */
export const useRestoreRoutine = () =>
  useMutation({
    mutationFn: ({ routineId, version }: { routineId: string; version: number }) =>
      api.restoreRoutine(routineId, version),
    onSuccess: (routine, { version }) =>
      toast.success(`Restored v${version} as ${routine.name} v${routine.version}`),
  });

/** Accept = the server applies the change to the task's saved routine as a new version and marks it accepted. */
export const useAcceptSuggestion = () =>
  useMutation({
    mutationFn: ({ taskId, suggestionId }: { taskId: string; suggestionId: string }) =>
      api.acceptSuggestion(taskId, suggestionId),
  });

export const useDismissSuggestion = () =>
  useMutation({
    mutationFn: ({ taskId, suggestionId }: { taskId: string; suggestionId: string }) =>
      api.dismissSuggestion(taskId, suggestionId),
  });

/** Improve routine: an Opus one-shot over a finished run (spends plan usage; the owner presses it). */
export const useOptimize = () => useMutation({ mutationFn: (taskId: string) => api.optimizeRoutine(taskId) });

export const useApplyOptimization = () =>
  useMutation({
    mutationFn: ({ taskId, asNewRoutine }: { taskId: string; asNewRoutine: boolean }) =>
      api.applyOptimization(taskId, { asNewRoutine }),
  });

/** Discard the optimizer's proposal (clears Task.optimization on the server). */
export const useDiscardOptimization = () =>
  useMutation({ mutationFn: (taskId: string) => api.discardOptimization(taskId) });
