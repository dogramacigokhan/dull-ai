// Files the owner is about to send (the composer, the New task form): pure list logic for useAttachments. An item
// uploads as soon as it is added (POST /api/uploads); only ready ones go out with the message or task.
import { MAX_ATTACHMENTS } from "@shared/attachments";
import type { Attachment } from "@shared/types";

export type PendingFile = {
  /** Stable per item (a restored one: its attachment id). */
  key: string;
  name: string;
  type: string;
  size: number;
  /** An object URL of an image picked on this device (ready ones that came back from storage have none). */
  preview: string | null;
} & (
  | { status: "uploading"; file: File }
  | { status: "failed"; file: File; error: string }
  | { status: "ready"; attachment: Attachment }
);

export const readyOf = (items: readonly PendingFile[]): Attachment[] =>
  items.flatMap((i) => (i.status === "ready" ? [i.attachment] : []));

/** Ready items for attachments already on the server (a draft's files, a stored or restored list). */
export const fromAttachments = (attachments: readonly Attachment[]): PendingFile[] =>
  attachments.map((a) => ({
    key: a.id,
    name: a.name,
    type: a.type,
    size: a.size,
    preview: null,
    status: "ready",
    attachment: a,
  }));

/** Adds the attachments not already in the list (by id) while there is room (MAX_ATTACHMENTS). */
export function withAttachments(items: PendingFile[], attachments: readonly Attachment[]): PendingFile[] {
  const have = new Set(readyOf(items).map((a) => a.id));
  const fresh = attachments.filter((a) => !have.has(a.id) && have.add(a.id));
  const added = fromAttachments(fresh).slice(0, roomIn(items));
  return added.length ? [...items, ...added] : items;
}

/** How many more files fit (MAX_ATTACHMENTS per message or task; failed ones count, they can be retried). */
export const roomIn = (items: readonly PendingFile[]) => Math.max(0, MAX_ATTACHMENTS - items.length);

/** The same list with one item changed; the same list when it is gone (removed while it uploaded). */
export function patchItem(
  items: PendingFile[],
  key: string,
  patch: (item: PendingFile) => PendingFile,
): PendingFile[] {
  const i = items.findIndex((it) => it.key === key);
  return i < 0 ? items : items.with(i, patch(items[i]!));
}

export const settled =
  (attachment: Attachment) =>
  (item: PendingFile): PendingFile => ({
    key: item.key,
    name: attachment.name,
    type: attachment.type,
    size: attachment.size,
    preview: item.preview,
    status: "ready",
    attachment,
  });

export const failed =
  (error: string) =>
  (item: PendingFile): PendingFile =>
    item.status === "ready" ? item : { ...item, status: "failed", error };

/**
 * The files of a paste. A paste that also carries plain text stays a text paste: Word, Excel and some browsers put a
 * picture of the copied text on the clipboard as well, and that must not turn into an attachment.
 */
export function pastedFiles(data: Pick<DataTransfer, "files" | "getData">): File[] {
  if (data.files.length === 0 || data.getData("text/plain").trim()) return [];
  return [...data.files];
}

/** localStorage is an untrusted boundary. */
export const isAttachmentList = (value: unknown): value is Attachment[] =>
  Array.isArray(value) &&
  value.every(
    (a: unknown) =>
      typeof a === "object" &&
      a !== null &&
      typeof (a as Attachment).id === "string" &&
      typeof (a as Attachment).name === "string" &&
      typeof (a as Attachment).type === "string" &&
      typeof (a as Attachment).size === "number",
  );
