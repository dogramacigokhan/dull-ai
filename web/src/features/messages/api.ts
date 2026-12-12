// Messages: thread + brief queries (patched by SSE "message" / "brief") and the send / read / Dull-card mutations.
// Results arrive over SSE (the owner's row, the agent's replies, the conversation row): nothing is written
// into the cache here.
import type { Attachment, DullRespondBody, ThreadEntry } from "@shared/types";
import { keepPreviousData, useMutation, useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { qk } from "@/lib/queryKeys";

/**
 * GET /api/messages/:agentId (last 500 rows, oldest first); SSE "message" appends while it is cached. `select` (keep
 * it stable) derives the rows once per change, structurally shared, so unchanged rows keep their identity (memo rows).
 */
export const useThread = <T = ThreadEntry[]>(agentId: string, select?: (entries: ThreadEntry[]) => T) =>
  useQuery<ThreadEntry[], Error, T>({
    queryKey: qk.thread(agentId),
    queryFn: ({ signal }) => api.thread(agentId, signal),
    staleTime: Infinity,
    select,
  });

/** Every thread's text (server index); off below 2 characters. The last results stay while the next query loads. */
export const useMessageSearch = (q: string) =>
  useQuery({
    queryKey: qk.messageSearch(q),
    queryFn: ({ signal }) => api.searchMessages(q, signal),
    enabled: q.length >= 2,
    placeholderData: keepPreviousData,
    staleTime: 15_000,
    gcTime: 60_000,
  });

/** GET /api/briefs/:agentId (text "" = none yet); SSE "brief" replaces it. */
export const useBrief = (agentId: string) =>
  useQuery({
    queryKey: qk.brief(agentId),
    queryFn: ({ signal }) => api.brief(agentId, signal),
    staleTime: Infinity,
  });

/** Send the owner's message; wakes an asleep agent, relays to a sub-agent through its coordinator. */
export const useSendMessage = () =>
  useMutation({
    mutationFn: ({
      agentId,
      text,
      attachments,
    }: {
      agentId: string;
      text: string;
      attachments?: Attachment[];
    }) => api.sendAgentMessage(agentId, text, attachments),
  });

/**
 * Approve / deny one of the Dull agent's command cards. SSE "agent" drops the card and the thread gets the outcome (a
 * system row, then the agent's reply); allow can take a few seconds (the save runs again, add_tool checks the CLI).
 */
export const useDullRespond = () =>
  useMutation({ mutationFn: (body: DullRespondBody) => api.respondDull(body) });

/** Unread → 0; quiet on failure (it is retried with the next unread row). */
export const useMarkRead = () =>
  useMutation({
    mutationFn: (agentId: string) => api.markRead(agentId),
    meta: { silent: true },
  });
