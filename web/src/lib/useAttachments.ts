import { isImage, MAX_ATTACHMENTS } from "@shared/attachments";
import type { Attachment } from "@shared/types";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, type DragEvent } from "react";
import { toast } from "sonner";
import { errorMessage, isUnauthorized } from "./api";
import {
  failed,
  fromAttachments,
  isAttachmentList,
  patchItem,
  readyOf,
  roomIn,
  settled,
  withAttachments,
  type PendingFile,
} from "./attachments";
import { qk } from "./queryKeys";
import { fileProblem, uploadFile } from "./uploads";
import { readPref, writePref } from "./usePref";

let lastKey = 0;
const newKey = () => `file-${++lastKey}`;

/**
 * The files about to go with a message or a task (d-0096). Each added file uploads at once (in parallel); the list
 * shows them uploading / ready / failed (retry or remove). `ready` is what goes out; `clear(keys)` drops the sent
 * ones. With `storeKey` the ready files are kept in localStorage (read once on mount, like the composer's text
 * draft); `initial` seeds the list otherwise (a draft task's files). Leaving stops the uploads still running and frees
 * the image previews.
 */
export function useAttachments({ storeKey, initial }: { storeKey?: string; initial?: Attachment[] } = {}) {
  const [items, setItems] = useState<PendingFile[]>(() =>
    fromAttachments(storeKey ? readPref(storeKey, [], isAttachmentList) : (initial ?? [])),
  );
  // the list as of the last change, for promise callbacks (an upload resolves long after the render that started it)
  const latest = useRef(items);
  const uploads = useRef(new Map<string, AbortController>());
  const client = useQueryClient();

  useEffect(() => {
    const running = uploads.current;
    const list = latest;
    return () => {
      for (const controller of running.values()) controller.abort();
      running.clear();
      for (const item of list.current) if (item.preview) URL.revokeObjectURL(item.preview);
    };
  }, []);

  const update = (change: (items: PendingFile[]) => PendingFile[]) => {
    const next = change(latest.current);
    if (next === latest.current) return;
    latest.current = next;
    setItems(next);
    if (storeKey) {
      const ready = readyOf(next);
      writePref(storeKey, ready.length ? ready : undefined);
    }
  };

  const start = (key: string, file: File) => {
    const controller = new AbortController();
    uploads.current.set(key, controller);
    uploadFile(file, controller.signal)
      .then(
        (attachment) => update((list) => patchItem(list, key, settled(attachment))),
        (error: unknown) => {
          if (controller.signal.aborted) return; // removed, sent away or left: nothing to report
          if (isUnauthorized(error)) void client.invalidateQueries({ queryKey: qk.state() });
          else toast.error(errorMessage(error));
          update((list) => patchItem(list, key, failed(errorMessage(error))));
        },
      )
      .finally(() => {
        if (uploads.current.get(key) === controller) uploads.current.delete(key);
      });
  };

  const drop = (keys: ReadonlySet<string>) => {
    const gone = latest.current.filter((item) => keys.has(item.key));
    if (gone.length === 0) return;
    for (const item of gone) {
      uploads.current.get(item.key)?.abort();
      if (item.preview) URL.revokeObjectURL(item.preview);
    }
    update((list) => list.filter((item) => !keys.has(item.key)));
  };

  return {
    items,
    /** What goes out with the message or task. */
    ready: readyOf(items),
    /** Sending waits until no file is still on its way up. */
    uploading: items.some((item) => item.status === "uploading"),
    /** Picked, pasted or dropped files: each is checked (100 MB, not empty), then uploads. */
    add(files: Iterable<File>) {
      const fine: File[] = [];
      for (const file of files) {
        const problem = fileProblem(file);
        if (problem) toast.error(problem);
        else fine.push(file);
      }
      const room = roomIn(latest.current);
      if (fine.length > room) toast.error(`Up to ${MAX_ATTACHMENTS} files: ${fine.length - room} left out.`);
      const added = fine.slice(0, room).map((file): PendingFile & { status: "uploading" } => ({
        key: newKey(),
        name: file.name,
        type: file.type || "application/octet-stream",
        size: file.size,
        preview: isImage({ type: file.type }) ? URL.createObjectURL(file) : null,
        status: "uploading",
        file,
      }));
      if (added.length === 0) return;
      update((list) => [...list, ...added]);
      for (const item of added) start(item.key, item.file);
    },
    remove: (key: string) => drop(new Set([key])),
    /** The sent ones (their keys as they were at the send). */
    clear: (keys: Iterable<string>) => drop(new Set(keys)),
    retry(key: string) {
      const item = latest.current.find((it) => it.key === key);
      if (item?.status !== "failed") return;
      const { name, type, size, preview, file } = item;
      update((list) =>
        patchItem(list, key, () => ({ key, name, type, size, preview, status: "uploading", file })),
      );
      start(key, file);
    },
    /** Files already on the server (Edit on a queued message): added unless already there, while there is room. */
    restore: (attachments: Attachment[]) => update((list) => withAttachments(list, attachments)),
  };
}

/**
 * Files dragged from the computer onto an element (the composer, the New task card): `dropping` while they hover it
 * (a highlight), `onFiles` on the drop. Other drags (text, links) pass through untouched.
 */
export function useFileDrop(onFiles: (files: File[]) => void) {
  const [dropping, setDropping] = useState(false);
  // dragenter / dragleave fire for every child crossed: count them
  const depth = useRef(0);
  const carriesFiles = (e: DragEvent) => e.dataTransfer.types.includes("Files");
  return {
    dropping,
    dropProps: {
      onDragEnter(e: DragEvent) {
        if (!carriesFiles(e)) return;
        e.preventDefault();
        depth.current++;
        setDropping(true);
      },
      onDragOver(e: DragEvent) {
        if (!carriesFiles(e)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "copy";
      },
      onDragLeave(e: DragEvent) {
        if (!carriesFiles(e)) return;
        depth.current = Math.max(0, depth.current - 1);
        if (depth.current === 0) setDropping(false);
      },
      onDrop(e: DragEvent) {
        if (!carriesFiles(e)) return;
        e.preventDefault();
        depth.current = 0;
        setDropping(false);
        onFiles([...e.dataTransfer.files]);
      },
    },
  };
}
