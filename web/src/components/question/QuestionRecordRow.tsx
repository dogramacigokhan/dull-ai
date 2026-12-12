import type { PendingRequest } from "@shared/types";
import { MessageCircleQuestion } from "lucide-react";
import { useState } from "react";
import { clock } from "@/lib/format";
import { IconChip } from "../IconChip";
import { questionRecord, type QuestionResolution } from "./history";
import { QuestionRecordSheet } from "./QuestionRecordSheet";

/** One line per question request in the chat history; a tap opens it read-only. `pill` = a thread's quiet row look. */
export function QuestionRecordRow({
  request,
  resolution,
  pill = false,
}: {
  request: PendingRequest;
  resolution?: QuestionResolution;
  pill?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const record = questionRecord(request, resolution);
  const line = (
    <span className="min-w-0 truncate">
      <span className="sr-only">Question: </span>
      <b className="font-semibold text-ink-2">{record.title}</b>
      <span className="before:mx-2 before:text-ink-4 before:content-['·']">{record.summary}</span>
    </span>
  );
  return (
    <>
      {pill ? (
        <button
          type="button"
          aria-haspopup="dialog"
          onClick={() => setOpen(true)}
          className="group flex min-h-11 max-w-full items-center self-center"
        >
          <span className="inline-flex max-w-full min-w-0 items-center gap-2 rounded-[18px] bg-fill px-3.5 py-1.5 text-[12.5px] text-ink-3 transition-colors duration-(--dur-1) [--icon:14px] group-hover:bg-fill-2">
            <MessageCircleQuestion aria-hidden className="flex-none" />
            {line}
            <span className="num flex-none">{clock(record.askedAt)}</span>
          </span>
        </button>
      ) : (
        <button
          type="button"
          aria-haspopup="dialog"
          onClick={() => setOpen(true)}
          className="grid min-h-11 w-full grid-cols-[28px_minmax(0,1fr)_auto] items-center gap-3 rounded-md px-2.5 py-1.5 text-left text-[13px] text-ink-3 transition-colors duration-(--dur-1) hover:bg-fill"
        >
          <IconChip
            icon={MessageCircleQuestion}
            tone={record.status === "answered" ? "accent" : undefined}
            size="xs"
            className="size-7 rounded-[9px] [--icon:15px]"
          />
          {line}
          <span className="font-mono text-[12px] font-medium tracking-[-0.02em]">
            {clock(record.askedAt)}
          </span>
        </button>
      )}
      <QuestionRecordSheet record={record} open={open} onOpenChange={setOpen} />
    </>
  );
}
