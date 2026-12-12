import { taskRef } from "@shared/taskRef";
import type { ScheduleCreate, SchedulePatch } from "@shared/types";
import { useMutation } from "@tanstack/react-query";
import { toast } from "sonner";
import { api } from "@/lib/api";
import { useAppState } from "@/lib/state";

// Scheduled-jobs mutations. The schedule comes back through SSE ("schedule" / "schedule_deleted"), a run's task through
// "task": nothing is written to the cache here. Errors (a 409 "the last run is still running", a 400) toast by themselves.

export const useCreateSchedule = () =>
  useMutation({ mutationFn: (body: ScheduleCreate) => api.createSchedule(body) });

export const usePatchSchedule = (scheduleId: string) =>
  useMutation({ mutationFn: (patch: SchedulePatch) => api.patchSchedule(scheduleId, patch) });

export const useDeleteSchedule = (scheduleId: string) =>
  useMutation({ mutationFn: () => api.deleteSchedule(scheduleId) });

/** Run now: a run outside the cadence. */
export const useRunSchedule = (scheduleId: string) =>
  useMutation({
    mutationFn: () => api.runSchedule(scheduleId),
    onSuccess: (task) => toast.success(task.num ? `Started ${taskRef(task.num)}` : "Started"),
  });

/** Schedules switched on / off (the More page's row); undefined while loading. */
export const useScheduleCounts = () =>
  useAppState((s) => {
    const list = s.schedules ?? [];
    const on = list.filter((x) => x.enabled).length;
    return { on, off: list.length - on };
  }).data;
