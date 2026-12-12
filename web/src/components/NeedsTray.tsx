import type { AgentInfo, PendingRequest, Task } from "@shared/types";
import { ChevronDown, ChevronLeft, ChevronRight, type LucideIcon } from "lucide-react";
import { useId, type ReactNode } from "react";
import { ago } from "@/lib/format";
import { askerName, type NeedsItem } from "@/lib/tasks";
import { cn } from "@/lib/utils";
import { AttentionMark } from "./AttentionMark";
import { IconChip } from "./IconChip";
import { needsKind, needsLook } from "./labels";
import { NEEDS_SURFACE, NeedsBody } from "./NeedsYouCard";
import { answeredCount } from "./question/model";
import { QuestionRequest } from "./question/QuestionRequest";
import { useQuestionDraft } from "./question/useQuestionDraft";
import type { Tone } from "./status";
import { Button } from "./ui/button";
import { useTrayState, type TrayPager } from "./useTrayState";

/**
 * The Needs-you tray: docked above a chat screen's composer (what waits on the owner never scrolls away), under a Tasks
 * row with pending requests, on top of the task panel. It shows the `items` it gets (lib/tasks `trayItems`): the task
 * chat and the task panel everything the task waits on, a Tasks row its requests, a sub-agent's thread only what that
 * sub-agent asked; nothing when empty. The oldest item first, "1/3" pages through the rest; compact bodies shared with
 * the dashboard card (NeedsBody tray): approval with Approve / Always / Deny, question rows + Answer (the full form in
 * a sheet), plan lines + Review plan / Approve, review + Mark done, a plain pause (neutral: "Paused · waiting for
 * instructions", its summary + Open chat). The head line collapses it ("Question · coder · 1/3 answered"); it
 * collapses by itself while the keyboard is open (room to type) unless the owner opens it then. Max 45% of the screen,
 * its own scroll. New items are announced politely. The Dull agent's thread builds its tray from the same parts
 * (`useTrayState`, `TrayShell`, `TrayAnnounce`: features/messages DullTray).
 */
export function NeedsTray({
  items,
  agents,
  now,
}: {
  items: NeedsItem[];
  /** The task's agents (names the asking sub-agent). */
  agents: readonly AgentInfo[];
  now: Date;
}) {
  const { index, ...tray } = useTrayState(items.map((item) => item.key));
  const item = items[index];
  const agentName = item && askerName(item, agents);

  return (
    <>
      <TrayAnnounce kinds={items.map(needsKind)} />
      {item &&
        (item.kind === "request" && item.request.kind === "question" ? (
          <QuestionTray
            key={item.key}
            task={item.task}
            request={item.request}
            agentName={agentName}
            head={needsHead(item, agentName)}
            now={now}
            {...tray}
          />
        ) : (
          <TrayShell
            key={item.key}
            head={needsHead(item, agentName)}
            now={now}
            summary={item.kind === "request" ? item.request.title : undefined}
            {...tray}
          >
            <NeedsBody item={item} agentName={agentName} tray />
          </TrayShell>
        ))}
    </>
  );
}

/** A tray's head line: the kind ("Approval"), its tone and icon (null = the "!" mark), who asks, since when. */
export interface TrayHead {
  kind: string;
  tone: Tone;
  icon: LucideIcon | null;
  /** After the kind: the asking sub-agent, a pause's "waiting for instructions". */
  detail?: string;
  /** A request's time (shown while open). */
  createdAt?: string;
}

function needsHead(item: NeedsItem, agentName: string | undefined): TrayHead {
  const look = needsLook(item);
  return {
    kind: needsKind(item),
    tone: look.tone,
    icon: look.icon,
    detail: agentName ?? look.detail,
    createdAt: item.kind === "request" ? item.request.createdAt : undefined,
  };
}

/** Screen readers hear what the tray holds, politely: "Needs you: approval, question". */
export function TrayAnnounce({ kinds }: { kinds: readonly string[] }) {
  return (
    <p aria-live="polite" className="sr-only">
      {kinds.length > 0 && `Needs you: ${kinds.map((k) => k.toLowerCase()).join(", ")}`}
    </p>
  );
}

interface ShellProps {
  head: TrayHead;
  now: Date;
  open: boolean;
  onToggle: () => void;
  pager: TrayPager;
}

/** A question owns its draft here, so the collapsed head can say "1/3 answered". */
function QuestionTray({
  task,
  request,
  agentName,
  ...shell
}: ShellProps & { task: Task; request: PendingRequest; agentName: string | undefined }) {
  const draft = useQuestionDraft(request.id);
  const questions = request.questions ?? [];
  return (
    <TrayShell
      {...shell}
      summary={
        questions.length > 0
          ? `${answeredCount(questions, draft.draft)}/${questions.length} answered`
          : request.title
      }
    >
      <QuestionRequest task={task} request={request} draft={draft} panelSub={agentName} tray />
    </TrayShell>
  );
}

/** The docked card: the head line (opens and collapses the body) with its pager, then the body with its own scroll. */
export function TrayShell({
  head,
  now,
  open,
  onToggle,
  pager,
  summary,
  children,
}: ShellProps & {
  /** Shown after the kind while collapsed. */
  summary?: string;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section
      aria-label={`Needs you: ${head.kind.toLowerCase()}`}
      data-tone={head.tone}
      className={cn(
        "flex max-h-[calc(var(--vvh,100dvh)*0.45)] min-w-0 flex-none flex-col rounded-lg motion-safe:animate-in motion-safe:fade-in-0 motion-safe:slide-in-from-bottom-2",
        NEEDS_SURFACE,
      )}
    >
      <div className="flex min-h-12 flex-none items-center gap-1 pr-1.5 pl-3">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={id}
          onClick={onToggle}
          className="flex min-h-11 min-w-0 flex-1 items-center gap-2 text-left"
        >
          {head.icon ? (
            <IconChip icon={head.icon} size="xs" tone={head.tone} />
          ) : (
            <AttentionMark className="[--icon:20px]" />
          )}
          <span className="min-w-0 flex-1 truncate text-sm">
            <b className="font-[650] text-tone-ink">{head.kind}</b>
            {head.detail && <span className="text-ink-2"> · {head.detail}</span>}
            {!open && summary && <span className="text-ink-3"> · {summary}</span>}
          </span>
          {open && head.createdAt && (
            <span className="flex-none font-mono text-[12px] font-medium text-ink-3">
              {ago(head.createdAt, now)}
            </span>
          )}
          <ChevronDown
            aria-hidden
            className={cn(
              "flex-none text-ink-3 transition-transform duration-(--dur-2) [--icon:18px]",
              !open && "rotate-180",
            )}
          />
        </button>
        {pager.count > 1 && <Pager {...pager} />}
      </div>
      <div
        id={id}
        hidden={!open}
        className="flex min-h-0 flex-col gap-3 overflow-y-auto overscroll-contain px-3.5 pb-3.5"
      >
        {children}
      </div>
    </section>
  );
}

function Pager({ index, count, onGo }: TrayPager) {
  return (
    <div className="flex flex-none items-center">
      <Button size="icon-sm" aria-label="Previous item" onClick={() => onGo(-1)}>
        <ChevronLeft aria-hidden />
      </Button>
      <span className="num min-w-7 text-center text-[12px] text-ink-2">
        {index + 1}
        <span className="sr-only"> of </span>
        <span aria-hidden>/</span>
        {count}
      </span>
      <Button size="icon-sm" aria-label="Next item" onClick={() => onGo(1)}>
        <ChevronRight aria-hidden />
      </Button>
    </div>
  );
}
