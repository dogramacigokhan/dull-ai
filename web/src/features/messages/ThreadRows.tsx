import {
  ArrowDownLeft,
  ArrowUpRight,
  CircleX,
  Info,
  Moon,
  RefreshCcw,
  Send,
  Sunrise,
  type LucideIcon,
} from "lucide-react";
import { memo, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { AgentAvatar } from "@/components/AgentAvatar";
import { AttachmentList } from "@/components/attachments/AttachmentList";
import { AGENT_BUBBLE } from "@/components/chat/bubble";
import { Markdown } from "@/components/Markdown";
import { QuestionRecordRow } from "@/components/question/QuestionRecordRow";
import { StatusDot } from "@/components/StatusDot";
import { Button } from "@/components/ui/button";
import { ExtRow } from "@/ext";
import { clock, dayClock } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { AgentRef, SystemTone, ThreadItem } from "./model";

// The mock's thread rows: .feed-day, .msg-user (the owner's bubble), .msg (the agent), .msg-sys (quiet pills).

const SYSTEM_ICON = {
  wake: Sunrise,
  reset: RefreshCcw,
  error: CircleX,
  info: Info,
} as const satisfies Record<SystemTone, LucideIcon>;

/**
 * One thread row. Memoized with primitive props: the thread re-renders on every live agent / conversation update while
 * its rows don't change (react-dev: memo on a found hot path).
 */
export const ThreadRow = memo(function ThreadRow({
  item,
  role,
  subagentType,
  speaker,
}: {
  item: ThreadItem;
  role: AgentRef["kind"];
  subagentType: string | undefined;
  speaker: string;
}) {
  switch (item.kind) {
    case "day":
      return (
        <p className="flex items-center gap-3 px-2.5 pt-3 pb-1.5 text-xs font-[550] text-ink-3 after:h-px after:flex-1 after:bg-hairline after:content-['']">
          {item.label}
        </p>
      );
    case "user":
      return (
        <div className="flex max-w-[min(80%,520px)] flex-col items-end self-end">
          <div className="max-w-full min-w-0 rounded-[20px_20px_6px_20px] bg-bubble px-3.5 py-2.5 text-[15px] leading-[1.45]">
            {item.text.trim() && <Markdown>{item.text}</Markdown>}
            <AttachmentList
              attachments={item.attachments}
              className={cn("mb-1", item.text.trim() && "mt-2")}
            />
            <span className="mt-0.5 block text-right text-xs text-ink-3">
              {item.via && "via coordinator · "}
              <span className="num">{clock(item.at)}</span>
            </span>
          </div>
        </div>
      );
    case "agent":
      return (
        <div className="grid max-w-[680px] grid-cols-[28px_minmax(0,1fr)] gap-2.5">
          <AgentAvatar agent={{ role, name: speaker, subagentType, status: "idle" }} ring="var(--bg)" />
          <div className={cn(AGENT_BUBBLE, "min-w-0 justify-self-start break-words")}>
            <div className="mb-0.5 flex items-baseline gap-2 text-[13px] text-ink-3">
              <b className="text-sm font-semibold text-ink">{speaker}</b>
              <span className="num">{clock(item.at)}</span>
            </div>
            <Markdown className="text-[15px] leading-[1.55] text-ink">{item.text}</Markdown>
          </div>
        </div>
      );
    case "system":
      return <SystemRow tone={item.tone} text={item.text} at={item.at} />;
    case "peer":
      return <PeerRow item={item} />;
    case "question":
      return <QuestionRecordRow request={item.request} resolution={item.resolution} pill />;
    case "ext":
      return (
        <ExtRow
          row={item.row}
          at={item.at}
          taskId={item.taskId}
          where="thread"
          fallback={<SystemRow tone="info" text={item.row.text} at={item.at} />}
        />
      );
  }
});

/** A message between two agents: "From <peer>" / "To <peer>" (a link to its thread), then the text. */
export function PeerRow({ item }: { item: Extract<ThreadItem, { kind: "peer" }> }) {
  const Icon = item.dir === "in" ? ArrowDownLeft : ArrowUpRight;
  return (
    <div className="max-w-[min(92%,640px)] self-start rounded-lg border-l-2 border-accent bg-fill px-3.5 py-2.5 text-[14.5px] leading-[1.5]">
      <p className="mb-1 flex min-w-0 items-center gap-1.5 text-[12.5px] text-ink-3 [--icon:13px]">
        <Icon aria-hidden className="flex-none text-accent" />
        <span className="flex-none">{item.dir === "in" ? "From" : "To"}</span>
        <Link
          to={`/messages/${encodeURIComponent(item.peer)}`}
          className="truncate font-semibold text-ink-2 hover:text-ink"
        >
          {item.peerName}
        </Link>
        {item.expectReply && <span className="flex-none">· asks for a reply</span>}
        <span className="num ml-auto flex-none">{clock(item.at)}</span>
      </p>
      <Markdown className="text-ink">{item.text}</Markdown>
    </div>
  );
}

/** A quiet centred pill; long rows (relayed messages, errors) clamp to three lines until tapped. */
function SystemRow({ tone, text, at }: { tone: SystemTone; text: string; at: string }) {
  const [open, setOpen] = useState(false);
  const Icon = SYSTEM_ICON[tone];
  const [lead, rest] = tone === "wake" || tone === "reset" ? splitLead(text) : [null, text];
  const long = text.length > 140;
  const body = (
    <>
      <Icon aria-hidden className={cn("mt-px", tone === "error" && "text-red-ink")} />
      <span className={cn("min-w-0 text-left", long && !open && "line-clamp-3")}>
        {lead && <b className="font-semibold text-ink-2">{lead}</b>}
        {lead && " · "}
        {rest}
      </span>
      <span className="num flex-none">{clock(at)}</span>
    </>
  );
  const cls = cn(
    "inline-flex max-w-full items-start gap-2 self-center rounded-[18px] bg-fill px-3.5 py-1.5 text-[12.5px] text-ink-3 [--icon:14px]",
    tone === "error" && "text-red-ink",
  );
  return long ? (
    <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className={cls}>
      {body}
    </button>
  ) : (
    <p className={cls}>{body}</p>
  );
}

/** "Woke up · read brief + current state" → bold "Woke up", then the rest. */
function splitLead(text: string): [string | null, string] {
  const i = text.indexOf(" · ");
  return i > 0 ? [text.slice(0, i), text.slice(i + 3)] : [null, text];
}

/** The agent's process is closed: "Asleep since 14:22" (a day in front when it isn't today), under the last row. */
export function AsleepRow({ since, now }: { since: string; now: Date }) {
  return (
    <p className="inline-flex max-w-full items-center gap-2 self-center rounded-[18px] bg-fill px-3.5 py-1.5 text-[12.5px] text-ink-3 [--icon:14px]">
      <Moon aria-hidden />
      <span>
        Asleep since <span className="num">{dayClock(since, now)}</span>
      </span>
    </p>
  );
}

/** The agent is busy: what it is doing now, under the last row. */
export function WorkingRow({ activity }: { activity?: string }) {
  return (
    <p className="inline-flex max-w-full items-center gap-2 self-center rounded-full bg-fill px-3.5 py-1.5 text-[12.5px] text-ink-3">
      <StatusDot status="working" />
      <span className="truncate">{activity ? `Working · ${activity}` : "Working"}</span>
    </p>
  );
}

/**
 * A plain-paused task's coordinator (owner, 2026-11-16): a divider line at the thread's end instead of a tray card, and a
 * small button that sends exactly "Continue" (its label says so) through the thread's send path. `text` replaces the
 * line's words (the owner's Pause: "Paused by you").
 */
export function PausedRow({
  sending,
  onContinue,
  text,
}: {
  sending: boolean;
  onContinue: () => void;
  text?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center gap-2 pt-2">
      <p className="flex w-full items-center gap-3 text-center text-xs font-[550] text-ink-3 before:h-px before:flex-1 before:bg-hairline before:content-[''] after:h-px after:flex-1 after:bg-hairline after:content-['']">
        <span>
          {text ?? (
            <>
              <b className="font-semibold text-ink-2">Paused</b> · waiting for instructions to continue
            </>
          )}
        </span>
      </p>
      <Button
        size="sm"
        disabled={sending}
        onClick={onContinue}
        aria-label='Send "Continue" to the coordinator'
        title='Sends the message "Continue" to the coordinator'
      >
        <Send aria-hidden />
        Send &ldquo;Continue&rdquo;
      </Button>
    </div>
  );
}
