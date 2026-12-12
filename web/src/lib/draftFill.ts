import type { Attachment } from "@shared/types";
import { fromAttachments, isAttachmentList, readyOf, withAttachments } from "./attachments";
import { readPref, writePref } from "./usePref";

const isString = (v: unknown): v is string => typeof v === "string";

export const draftPrefKey = (draftKey: string) => `draft.${draftKey}`;
/** The ready files of a chat's unsent draft (d-0096), kept like its text. */
export const draftFilesKey = (draftKey: string) => `draft-files.${draftKey}`;

export const withDraft = (text: string, draft: string) => (draft.trim() ? `${text}\n\n${draft}` : text);

type Fill = (text: string, attachments: Attachment[]) => void;
const fills = new Map<string, Fill>();

/** Edit on a queued message: its text in front of the draft, its files added to the draft's ("" / [] = none). */
export function fillDraft(draftKey: string, text: string, attachments: Attachment[] = []) {
  const fill = fills.get(draftKey);
  if (fill) return fill(text, attachments);
  if (text) {
    const key = draftPrefKey(draftKey);
    writePref(key, withDraft(text, readPref(key, "", isString)));
  }
  if (attachments.length) {
    const key = draftFilesKey(draftKey);
    const stored = fromAttachments(readPref(key, [], isAttachmentList));
    writePref(key, readyOf(withAttachments(stored, attachments)));
  }
}

export function onDraftFill(draftKey: string, fill: Fill) {
  fills.set(draftKey, fill);
  return () => {
    if (fills.get(draftKey) === fill) fills.delete(draftKey);
  };
}
