import type { Attachment } from "@shared/types";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { AttachmentList } from "./attachments/AttachmentList";
import { MESSAGE_CLAMP, SEE_MORE } from "./chat/bubble";
import { ClampedMarkdown } from "./ClampedMarkdown";

/**
 * The owner's message bubble in a chat (run feed, coordinator thread): the task's description as the first message and
 * the owner's later messages, read-only GitHub markdown, six lines and "See more" when the text overflows (measured).
 * Its files under the text (d-0096); a message of files alone shows just them.
 */
export function TaskBubble({
  text,
  attachments,
  footer,
  className,
}: {
  text: string;
  attachments?: Attachment[];
  footer: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "min-w-0 self-end rounded-[20px_20px_6px_20px] bg-bubble px-3.5 py-2.5 text-[15px] leading-[1.45] break-words",
        className,
      )}
    >
      {text.trim() && <ClampedMarkdown text={text} clamp={MESSAGE_CLAMP} labels={SEE_MORE} />}
      <AttachmentList attachments={attachments} className={cn("mb-1", text.trim() && "mt-2")} />
      <span className="mt-0.5 block text-right text-xs text-ink-3">{footer}</span>
    </div>
  );
}
