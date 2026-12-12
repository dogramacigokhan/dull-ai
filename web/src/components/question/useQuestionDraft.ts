import { useSyncExternalStore } from "react";
import { readPref, writePref } from "@/lib/usePref";
import { EMPTY_DRAFT, isEmptyDraft, isQuestionDraft, type QuestionDraft } from "./model";

const drafts = new Map<string, QuestionDraft>();
const listeners = new Set<() => void>();

function subscribe(onChange: () => void) {
  listeners.add(onChange);
  return () => {
    listeners.delete(onChange);
  };
}

function current(key: string): QuestionDraft {
  let draft = drafts.get(key);
  if (!draft) drafts.set(key, (draft = readPref(key, EMPTY_DRAFT, isQuestionDraft)));
  return draft;
}

/**
 * The owner's draft answer to one question request, kept in memory and mirrored to localStorage per request id
 * (the home-screen app on a phone gets killed in the background). Shared by every host showing that request at once
 * (a Tasks row's tray and the task panel's), so they never diverge. Blocked storage only means it isn't remembered.
 * `forget` drops the stored copy once the answer is sent (the shown draft stays until the request goes).
 */
export function useQuestionDraft(requestId: string): QuestionDraftState {
  const key = `question-draft.${requestId}`;
  const draft = useSyncExternalStore(subscribe, () => current(key));
  const update = (next: QuestionDraft) => {
    drafts.set(key, next);
    writePref(key, isEmptyDraft(next) ? undefined : next);
    listeners.forEach((fn) => fn());
  };
  const forget = () => writePref(key, undefined);
  return { draft, update, forget };
}

export interface QuestionDraftState {
  draft: QuestionDraft;
  update: (next: QuestionDraft) => void;
  forget: () => void;
}
