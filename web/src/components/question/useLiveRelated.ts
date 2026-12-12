import type { RelatedQuestion } from "@shared/types";
import { useAppState } from "@/lib/state";

/**
 * PendingRequest.related as the card and the form show it: an open entry whose card is gone (its task deleted, or the card
 * dropped unanswered when the task stopped or finished) is left out; answered ones always stay.
 */
export function useLiveRelated(related: readonly RelatedQuestion[] | undefined): readonly RelatedQuestion[] {
  const live = useAppState((s) =>
    (related ?? []).filter(
      (r) =>
        r.answeredAt || s.tasks.some((t) => t.id === r.taskId && t.pending.some((p) => p.id === r.requestId)),
    ),
  ).data;
  return live ?? [];
}
