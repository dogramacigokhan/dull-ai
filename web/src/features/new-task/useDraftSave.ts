import type { Task } from "@shared/types";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { useSaveDraft, type DraftBody } from "./api";

/** The pause after the last change before the form saves itself. */
const AUTO_SAVE_MS = 1000;

/** What the form shows about saving: nothing until this visit saved something. */
export type DraftSaveStatus = "idle" | "saving" | "saved" | "failed";

/**
 * The describe form's saving (owner, 2026-12-02: "When I type something in a new task, auto save it without waiting for
 * routine selection button press"). `auto` is what the form saves by itself: a second after it last changed, and at once
 * when the page closes or the app goes to the background. The first save creates the draft (once `auto` has a title:
 * the server needs one; `onCreated` runs while the form is open), later ones update it; `save` is the buttons' save.
 * Saves run one at a time, so the draft is never created twice. The form as it opened counts as saved: opening a draft
 * changes nothing. `hold` stops auto-saving before the draft is deleted (Delete task), `release` undoes it.
 */
export function useDraftSave({
  draftId,
  auto,
  onCreated,
}: {
  draftId: string | null;
  auto: DraftBody;
  onCreated: (task: Task) => void | Promise<void>;
}) {
  const mutation = useSaveDraft();
  const [id, setId] = useState(draftId);
  const autoKey = JSON.stringify(auto);
  const [savedKey, setSavedKey] = useState(autoKey);
  const idRef = useRef(draftId); // the queue's view: a save sees the id the save before it got
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const sent = useRef<string | null>(autoKey); // the auto body sent last or on its way; null after it failed, so it goes again
  const open = useRef(false);
  const held = useRef(false); // the draft is being deleted: no auto-save starts

  function enqueue(body: DraftBody, key: string): Promise<Task> {
    sent.current = key;
    const run = queue.current.then(async () => {
      const task = await mutation.mutateAsync({ id: idRef.current, body });
      setSavedKey(key);
      if (!idRef.current) {
        idRef.current = task.id;
        setId(task.id);
        if (open.current) await onCreated(task); // a button's navigation waits for it, or the router drops one
      }
      return task;
    });
    queue.current = run.catch(() => {
      if (sent.current === key) sent.current = null;
    });
    return run;
  }

  const flush = useEffectEvent(() => {
    if (held.current || autoKey === sent.current || (!auto.title && !idRef.current)) return;
    void enqueue(auto, autoKey).catch(() => undefined);
  });

  useEffect(() => {
    if (autoKey === sent.current) return;
    const timer = setTimeout(() => flush(), AUTO_SAVE_MS);
    return () => clearTimeout(timer);
  }, [autoKey]);

  useEffect(() => {
    open.current = true;
    const onHide = () => {
      if (document.visibilityState === "hidden") flush();
    };
    document.addEventListener("visibilitychange", onHide);
    return () => {
      open.current = false;
      document.removeEventListener("visibilitychange", onHide);
      flush();
    };
  }, []);

  const status: DraftSaveStatus = mutation.isPending
    ? "saving"
    : mutation.isError
      ? "failed"
      : mutation.isSuccess && autoKey === savedKey
        ? "saved"
        : "idle";

  return {
    /** The draft's id once it exists. */
    id,
    status,
    /** The buttons' save: after any save on its way, `body` (the whole form, start pick included) goes to the draft. */
    save: (body: DraftBody) => enqueue(body, autoKey),
    /**
     * Before a delete: no auto-save starts from now on (not the one as the page closes either, so nothing 404s or makes
     * the draft again); resolves once the save on its way has ended.
     */
    hold: (): Promise<void> => {
      held.current = true;
      return queue.current.then(() => undefined);
    },
    /** The delete failed: auto-save carries on (with the next change, or as the page closes). */
    release: () => {
      held.current = false;
    },
  };
}
