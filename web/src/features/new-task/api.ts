// New-task mutations. Results arrive through SSE (task snapshots); nothing here writes the cache. Errors are
// toasted globally (app/queryClient.ts).
import type { Attachment, Task } from "@shared/types";
import { useIsMutating, useMutation } from "@tanstack/react-query";
import { api, type TaskPatch } from "@/lib/api";

/** What the describe form saves: POST /api/tasks's body plus the start pick. */
export interface DraftBody {
  title: string;
  description: string;
  projectId: string | null;
  machineId?: string | null;
  worktree?: boolean;
  attachments?: Attachment[];
  startAt?: string | null;
  startAfter?: string | null;
  /** Each extension's part (extDraftExt of the form's `ext`). */
  ext?: Task["ext"];
}

/**
 * Create a draft. A start time or a task to wait for is set right after (POST /api/tasks doesn't take them); when the
 * server refuses it, the draft is removed again, so sending the form again leaves no twin.
 */
async function createDraft({ startAt, startAfter, ...body }: DraftBody): Promise<Task> {
  const task = await api.createTask(body);
  if (!startAt && !startAfter) return task;
  try {
    return await api.updateTask(task.id, { startAt, startAfter });
  } catch (error) {
    await api.deleteTask(task.id).catch(() => undefined);
    throw error;
  }
}

/**
 * Save the describe form: create its draft (id null) or update it. Silent: auto-save shows its own state, and the
 * buttons toast what failed.
 */
export const useSaveDraft = () =>
  useMutation({
    meta: { silent: true },
    mutationFn: ({ id, body }: { id: string | null; body: DraftBody }) =>
      id ? api.updateTask(id, body) : createDraft(body),
  });

export const useUpdateTask = (taskId: string) =>
  useMutation({ mutationFn: (patch: TaskPatch) => api.updateTask(taskId, patch) });

/**
 * "Ask AI": the routine pick on settings.models.suggest (several seconds; spends plan usage, so only on the owner's
 * action). The pick page's Ask AI starts it; with Settings.autoAskAi the describe page starts it right after creating
 * the draft and navigates on. The pick page sees it through useSuggesting.
 */
export const useSuggest = () =>
  useMutation({ mutationKey: ["suggest"], mutationFn: (taskId: string) => api.suggestRoutine(taskId) });

/** A suggestion for this task is in flight (started on either page). */
export const useSuggesting = (taskId: string) =>
  useIsMutating({ mutationKey: ["suggest"], predicate: (m) => m.state.variables === taskId }) > 0;

/** Start: a custom routine is saved to the library first; a missing project takes the suggested one. */
export const useStartTask = (taskId: string) =>
  useMutation({
    mutationFn: async (patch: TaskPatch | null) => {
      if (patch) await api.updateTask(taskId, patch);
      return api.startTask(taskId);
    },
  });
