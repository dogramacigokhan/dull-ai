// The task chat's queries and mutations. Results arrive through SSE (task snapshots, log rows), so nothing
// here writes the cache; errors are toasted globally (app/queryClient.ts) unless a caller opts out.
import type { Attachment } from "@shared/types";
import { useMutation, useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { qk } from "@/lib/queryKeys";
import { buildFeed } from "./model";

/**
 * The task's log folded into feed rows; the SSE "event" stream appends to the log while it is open. Folded in the
 * query's select: once per log change, structurally shared, so unchanged rows keep their identity (memo rows).
 */
export const useTaskFeed = (taskId: string) =>
  useQuery({
    queryKey: qk.taskEvents(taskId),
    queryFn: ({ signal }) => api.taskEvents(taskId, signal),
    staleTime: Infinity,
    select: buildFeed,
  });

/** The coordinator's streaming text of the current turn (SSE "delta"; cleared when the text row lands). Read it in
 *  one small component only (LiveRow): it changes with every chunk. */
export const useTaskLive = (taskId: string) =>
  useQuery({
    queryKey: qk.taskLive(taskId),
    queryFn: () => "",
    initialData: "",
    staleTime: Infinity,
  }).data;

/** Follow-up / steer (resumes a closed session; waits in the queue behind an exclusive project). */
/** text may be "" when files go alone (d-0096). */
export const useSendMessage = (taskId: string) =>
  useMutation({
    mutationFn: ({ text, attachments }: { text: string; attachments?: Attachment[] }) =>
      api.sendTaskMessage(taskId, text, attachments),
  });

export const useDismissSuggestion = (taskId: string) =>
  useMutation({ mutationFn: (suggestionId: string) => api.dismissSuggestion(taskId, suggestionId) });
