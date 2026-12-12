import type { Attachment } from "@shared/types";
import { ArrowUp, Paperclip } from "lucide-react";
import { useEffect, useEffectEvent, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { pastedFiles, readyOf, type PendingFile } from "@/lib/attachments";
import { draftFilesKey, draftPrefKey, onDraftFill, withDraft } from "@/lib/draftFill";
import { useAttachments, useFileDrop } from "@/lib/useAttachments";
import { useMediaQuery } from "@/lib/useMediaQuery";
import { readPref, writePref } from "@/lib/usePref";
import { cn } from "@/lib/utils";
import { AttachmentTray } from "./attachments/AttachmentTray";

const isString = (v: unknown): v is string => typeof v === "string";

/** Fit the field to its text, up to 160px (an unlaid-out field keeps its CSS height). */
function grow(el: HTMLTextAreaElement) {
  el.style.height = "auto";
  el.style.height = el.scrollHeight ? `${Math.min(el.scrollHeight, 160)}px` : "";
}

/**
 * The mock's .composer: a glass pill with an auto-growing textarea and a round send button (task chat,
 * threads, new message). `onSend` may return a promise: the draft clears when it resolves (if the field
 * still holds the sent text) and stays when it rejects (the error is toasted by the mutation). On a touch
 * screen Return adds a line and the send button sends (owner, 2026-11-20); with a mouse or trackpad Enter
 * sends and Shift+Enter adds a line. With `draftKey` the unsent draft is kept per chat in localStorage
 * ("dull.draft.<key>"): read on mount, saved as it changes, dropped when empty or sent; mount one
 * Composer per key (key it), the stored draft is read once. `fillDraft(draftKey, text)` (lib/draftFill) puts text
 * in front of the draft from outside (Edit on a queued message), with that message's files. In a chat screen it sits
 * in the screen's dock; the field grows to 160px, 104px while the on-screen keyboard is open.
 *
 * Files (d-0096, on unless `attach` is false): the paperclip opens the device's picker (no `accept`: phones offer
 * Photos, Camera and Files); a paste of files (with no text) and files dropped on the composer attach too. Each
 * uploads at once and shows in the tray above the field; `onSend(text, attachments)` gets the ready ones, sending
 * waits while one uploads, and the sent ones leave the tray when the send resolves. With `draftKey` the ready files
 * are kept with the draft.
 */
export function Composer({
  onSend,
  label,
  placeholder,
  pending,
  disabled,
  leading,
  draftKey,
  attach = true,
  className,
}: {
  /** text may be "" when files go alone. */
  onSend: (text: string, attachments: Attachment[]) => unknown;
  /** Accessible name, e.g. "Message the coordinator". Also the default placeholder. */
  label: string;
  placeholder?: string;
  /** A send is in flight: the send button is disabled. */
  pending?: boolean;
  disabled?: boolean;
  /** Left of the field, e.g. an attach IconButton. */
  leading?: ReactNode;
  /** Keep the unsent draft per chat (e.g. the agent id it messages). */
  draftKey?: string;
  /** Photos and files with the message (default on). */
  attach?: boolean;
  className?: string;
}) {
  const storeKey = draftKey && draftPrefKey(draftKey);
  const [draft, setDraft] = useState(() => (storeKey ? readPref(storeKey, "", isString) : ""));
  // the latest text, also after an unmount (a send may resolve once the owner has left the chat)
  const latest = useRef(draft);
  const field = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const id = useId();
  const touch = useMediaQuery("(pointer: coarse)");
  const files = useAttachments({ storeKey: draftKey ? draftFilesKey(draftKey) : undefined });
  const { dropping, dropProps } = useFileDrop((dropped) => files.add(dropped));
  const canAttach = attach && !disabled;
  const canSend =
    (draft.trim() !== "" || files.ready.length > 0) && !files.uploading && !pending && !disabled;

  // a restored draft: size the field to it
  useLayoutEffect(() => {
    if (field.current?.value) grow(field.current);
  }, []);

  const change = (text: string) => {
    latest.current = text;
    setDraft(text);
    if (storeKey) writePref(storeKey, text.trim() ? text : undefined);
  };

  const fill = useEffectEvent((text: string, attachments: Attachment[]) => {
    if (attachments.length) files.restore(attachments);
    if (text) flushSync(() => change(withDraft(text, latest.current)));
    const el = field.current;
    if (!el || el.disabled) return;
    grow(el);
    el.focus();
    el.setSelectionRange(text.length, text.length);
  });
  useEffect(
    () => (draftKey ? onDraftFill(draftKey, (text, attachments) => fill(text, attachments)) : undefined),
    [draftKey],
  );

  /** `sent`: the tray's ready files going with it. */
  const send = async (text: string, sent: PendingFile[]) => {
    try {
      await onSend(text, readyOf(sent));
    } catch {
      return; // keep the draft and the files; the mutation's error is already shown
    }
    files.clear(sent.map((f) => f.key)); // files added meanwhile stay
    if (latest.current.trim() !== text) return; // typed on meanwhile: keep what's there
    change("");
    if (field.current) field.current.style.height = "";
  };

  return (
    <div className={className} {...(canAttach ? dropProps : {})}>
      <form
        className={cn(
          "flex flex-col rounded-[26px] bg-glass p-1.5 shadow-(--composer-shadow) backdrop-blur-[24px] backdrop-saturate-[1.8]",
          dropping && "outline-2 outline-offset-2 outline-accent outline-dashed",
        )}
        onSubmit={(e) => {
          e.preventDefault();
          if (canSend)
            void send(
              draft.trim(),
              files.items.filter((f) => f.status === "ready"),
            );
        }}
      >
        <AttachmentTray
          items={files.items}
          onRemove={files.remove}
          onRetry={files.retry}
          className="px-1 pt-0.5"
        />
        <div className="flex items-end gap-1">
          {attach && (
            <>
              <button
                type="button"
                aria-label="Attach files"
                disabled={disabled}
                onClick={() => picker.current?.click()}
                className="hit-44 grid size-10 flex-none place-items-center rounded-full text-ink-2 transition-colors duration-(--dur-1) [--icon:20px] hover:bg-fill hover:text-ink disabled:opacity-40"
              >
                <Paperclip aria-hidden />
              </button>
              <input
                ref={picker}
                type="file"
                multiple
                hidden
                tabIndex={-1}
                onChange={(e) => {
                  files.add(e.currentTarget.files ?? []);
                  e.currentTarget.value = ""; // the same file can be picked again
                }}
              />
            </>
          )}
          {leading}
          <label htmlFor={id} className="sr-only">
            {label}
          </label>
          <textarea
            id={id}
            ref={field}
            rows={1}
            value={draft}
            disabled={disabled}
            placeholder={placeholder ?? label}
            enterKeyHint={touch ? "enter" : "send"}
            onChange={(e) => {
              change(e.target.value);
              grow(e.target);
            }}
            onPaste={(e) => {
              if (!canAttach) return;
              const pasted = pastedFiles(e.clipboardData);
              if (pasted.length === 0) return; // a text paste stays a text paste
              e.preventDefault();
              files.add(pasted);
            }}
            onKeyDown={(e) => {
              if (touch || e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
              e.preventDefault();
              e.currentTarget.form?.requestSubmit();
            }}
            className="max-h-40 min-h-10 min-w-0 flex-1 resize-none keyboard:max-h-26 border-0 bg-transparent px-1.5 py-[9px] text-[15px] leading-[1.45] text-ink placeholder:text-ink-3 focus:outline-none"
          />
          <button
            type="submit"
            aria-label="Send"
            disabled={!canSend}
            // the field keeps focus, so the phone keyboard stays up after a send (like a messaging app)
            onMouseDown={(e) => e.preventDefault()}
            className="grid size-10 flex-none place-items-center rounded-full bg-primary text-on-primary transition-opacity duration-(--dur-1) [--icon:18px] disabled:opacity-40"
          >
            <ArrowUp aria-hidden />
          </button>
        </div>
      </form>
    </div>
  );
}
