// Task mutations shared by the dashboard (cards, node panel) and the task chat.
// Results arrive through SSE (task snapshots), so nothing here writes the cache; errors toast globally.
import type {
  Attachment,
  PermissionChoice,
  RespondBody,
  TaskEventEnvelope,
  ThreadEntry,
} from "@shared/types";
import { useMutation, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { api, type MigrateBody } from "./api";
import { fillDraft } from "./draftFill";
import { machineById, machinesOf } from "./machines";
import { permissionLabel } from "./permissions";
import { qk } from "./queryKeys";
import { stateQuery } from "./state";

/** Approve / deny / answer one pending request of a task. */
export const useRespond = (taskId: string) =>
  useMutation({ mutationFn: (body: RespondBody) => api.respond(taskId, body) });

/**
 * The files of the owner's messages from `seq` on, by seq, from the open task log (else the coordinator's thread): the
 * withdraw answer carries only their text (d-0096).
 */
function sentFiles(client: QueryClient, taskId: string, seq: number): Map<number, Attachment[]> {
  const rows: readonly (TaskEventEnvelope | ThreadEntry)[] =
    client.getQueryData<TaskEventEnvelope[]>(qk.taskEvents(taskId)) ??
    client.getQueryData<ThreadEntry[]>(qk.thread(`task:${taskId}`)) ??
    [];
  const files = new Map<number, Attachment[]>();
  for (const row of rows)
    if (row.seq >= seq && row.event.kind === "user" && row.event.attachments?.length)
      files.set(row.seq, row.event.attachments);
  return files;
}

// Filled here, not in mutate's callbacks: the withdrawn row can hide (unmount) the button before the answer arrives.
export const useWithdrawQueued = (taskId: string) =>
  useMutation({
    mutationFn: ({ seq, andLater }: { seq: number; andLater: boolean }) =>
      api.withdrawQueued(taskId, seq, andLater),
    onMutate: ({ seq }, { client }) => ({
      queued:
        client
          .getQueryData(stateQuery.queryKey)
          ?.tasks.find((t) => t.id === taskId)
          ?.queuedInputs?.filter((q) => q.seq >= seq).length ?? 0,
      files: sentFiles(client, taskId, seq),
    }),
    onSuccess: (result, { andLater }, atClick) => {
      if (!andLater) return;
      // Edit: their text and files back in the composer
      const files = result.withdrawn.flatMap((seq) => atClick.files.get(seq) ?? []);
      if (result.text || files.length) fillDraft(`task:${taskId}`, result.text, files);
      const kept = atClick.queued - result.withdrawn.length;
      if (kept > 0) toast(`${kept} later message${kept === 1 ? " was" : "s were"} already delivered`);
    },
  });

/** Send now (d-0135): the coordinator's turn is interrupted so it reads the queued message `seq` at once. */
export const useSendQueuedNow = (taskId: string) =>
  useMutation({
    mutationFn: (seq: number) => api.sendQueuedNow(taskId, seq),
    onSuccess: () => toast("Interrupting the agent to read it now"),
  });

/** Mark a reviewed task done. */
export const useCompleteTask = (taskId: string) =>
  useMutation({ mutationFn: () => api.completeTask(taskId), onSuccess: () => toast.success("Marked done") });

/** ask = the coordinator reports between steps (answer arrives later); log = a one-shot over the log (10–30s). */
export const useAskSummary = (taskId: string) =>
  useMutation({
    mutationFn: (mode: "ask" | "log") => api.askSummary(taskId, mode),
    onSuccess: (_task, mode) =>
      toast.success(
        mode === "ask" ? "Asked the coordinator for a fresh summary" : "Summary added from the log",
      ),
  });

/** The coordinator rewrites the step list at its next break; Task.stepsRefresh keeps the button off until then. */
export const useRefreshSteps = (taskId: string) =>
  useMutation({
    mutationFn: () => api.refreshSteps(taskId),
    onSuccess: () => toast.success("Asked the coordinator to refresh the steps"),
  });

/** Switch the permission mode; a running session switches at once, a closed one resumes in it. */
export const useSetPermissionMode = (taskId: string) =>
  useMutation({
    mutationFn: (permissionMode: PermissionChoice) => api.updateTask(taskId, { permissionMode }),
    onSuccess: (task) => toast(`Permissions: ${permissionLabel(task.permissionMode)}`),
  });

/**
 * Stop = interrupt (resumable by a message; a queued task leaves the queue); hard = the ⋯ menu's Stop (d-0133): ends the
 * run and its session. Pause is the resumable one there.
 */
export const useStopTask = (taskId: string) =>
  useMutation({
    mutationFn: (hard: boolean = false) => api.stopTask(taskId, hard),
    onSuccess: (_task, hard) => toast(hard ? "Stopped" : "Stopping the task"),
  });

/** The owner's Pause (d-0133): the turn stops now; the session and worktree stay, and Resume carries on. */
export const usePauseTask = (taskId: string) =>
  useMutation({ mutationFn: () => api.pauseTask(taskId), onSuccess: () => toast("Paused") });

/** Resume / Retry: the message "Continue" to the coordinator (the chat's Send "Continue"); no other model call. */
export const useResumeTask = (taskId: string) =>
  useMutation({
    mutationFn: () => api.sendTaskMessage(taskId, "Continue"),
    onSuccess: () => toast("Resuming"),
  });

/** Move to draft: a stopped task starts over as a draft (new id, same number); its run goes like a delete. */
export const useMoveToDraft = (taskId: string) =>
  useMutation({
    mutationFn: () => api.taskToDraft(taskId),
    onSuccess: () => toast.success("Moved to draft"),
  });

/** Delete a task with its run (the task_deleted SSE takes it out of the cache). */
export const useDeleteTask = (taskId: string) =>
  useMutation({ mutationFn: () => api.deleteTask(taskId), onSuccess: () => toast("Task deleted") });

/** A task waiting for a time or another task (startAt / startAfter) starts as soon as it may. */
export const useStartNow = (taskId: string) =>
  useMutation({
    mutationFn: () => api.updateTask(taskId, { startAt: null, startAfter: null }),
    onSuccess: () => toast("Starting now"),
  });

/**
 * Resume now: a task held by a plan limit (Task.limitWait) tries again at once (the out mark it waits for is cleared);
 * if the limit still holds it is held again, so the toast promises a try, not a start.
 */
export const useResumeNow = (taskId: string) =>
  useMutation({ mutationFn: () => api.resumeNow(taskId), onSuccess: () => toast("Trying again now") });

/** Cancel a task that hasn't started its work yet (it ends "stopped"). */
export const useCancelWaiting = (taskId: string) =>
  useMutation({ mutationFn: () => api.stopTask(taskId), onSuccess: () => toast("Cancelled") });

/** Move a started task to another computer (docs/MACHINES.md §11): "Migration scheduled" while it waits for When. */
export function useMigrateTask(taskId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: MigrateBody) => api.migrateTask(taskId, body),
    onSuccess: (task, body) => {
      if (task.migration?.phase === "scheduled") return void toast.success("Migration scheduled");
      const machines = machinesOf(client.getQueryData(stateQuery.queryKey) ?? {});
      toast.success(`Migrating to ${machineById(body.to, machines).name}`);
    },
  });
}

/** Call a migration off (every phase but moving). */
export const useCancelMigration = (taskId: string) =>
  useMutation({
    mutationFn: () => api.cancelMigration(taskId),
    onSuccess: () => toast("Migration cancelled"),
  });
