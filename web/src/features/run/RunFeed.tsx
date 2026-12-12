import type { AgentInfo, ModelOption, Routine, Task } from "@shared/types";
import {
  Check,
  CheckCheck,
  ChevronDown,
  CircleCheck,
  CircleDot,
  CircleSlash,
  CircleX,
  Clock,
  Flag,
  GitBranch,
  GitPullRequest,
  Info,
  Layers,
  MessageCircleQuestion,
  MessageCircleWarning,
  MessageSquareText,
  Pause,
  Play,
  RefreshCcw,
  Reply,
  ShieldCheck,
  Square,
  SquareTerminal,
  X,
  type LucideIcon,
} from "lucide-react";
import { memo, useEffect, useRef, useState, type ReactNode } from "react";
import { AgentAvatar } from "@/components/AgentAvatar";
import { AttentionMark } from "@/components/AttentionMark";
import { AGENT_BUBBLE, MESSAGE_CLAMP, SEE_MORE } from "@/components/chat/bubble";
import { showRow } from "@/components/chat/jump";
import { ClampedMarkdown } from "@/components/ClampedMarkdown";
import { useChatScroll } from "@/components/chat/useStickToBottom";
import { IconChip } from "@/components/IconChip";
import { InfoTip } from "@/components/InfoTip";
import { Markdown } from "@/components/Markdown";
import { QuestionRecordRow } from "@/components/question/QuestionRecordRow";
import { QueuedMark } from "@/components/QueuedMark";
import type { ScriptPick } from "@/components/ScriptSheet";
import { TaskBubble } from "@/components/TaskBubble";
import { findLine, scriptFailed, scriptOutcome, stepLabel, type StepLine } from "@/components/steps";
import type { Tone } from "@/components/status";
import { Tag } from "@/components/Tag";
import { Button } from "@/components/ui/button";
import { ExtRow } from "@/ext";
// W5's accept = save the routine with the change as vN+1, then close the suggestion (W6: export via its index).
import { PeerRow } from "@/features/messages";
import { useAcceptSuggestion } from "@/features/routines";
import { clock, duration, durationBetween } from "@/lib/format";
import { modelLabel } from "@/lib/models";
import { queuedState } from "@/lib/queued";
import { cn } from "@/lib/utils";
import { useDismissSuggestion, useTaskLive } from "./api";
import {
  activityCounts,
  holdsRow,
  streamTail,
  toolCounts,
  toolLabel,
  type ActivityCounts,
  type EventIcon,
  type FeedItem,
  type ToolCall,
} from "./model";

type Of<K extends FeedItem["kind"]> = Extract<FeedItem, { kind: K }>;

/**
 * What the rows read besides their item. TaskChat memoizes it on these inputs (structurally shared by the AppState
 * query), so live updates that touch none of them don't re-render the rows.
 */
export interface FeedContext {
  taskId: string;
  /** The task's routine change suggestions (a suggestion row shows its current status). */
  suggestions: Task["suggestions"];
  /** This task's agents. */
  agents: AgentInfo[];
  models: ModelOption[];
  routine: Routine | undefined;
  lines: StepLine[];
  /** Open requests: their question rows stay hidden while the docked tray shows them. */
  pendingIds: string[];
  queued: Task["queuedInputs"];
  /** The owner's open messages (d-0135): a given-up one shows "Not answered". */
  unanswered: Task["unanswered"];
  now: Date;
  /** A script run row was tapped (the task chat opens the ScriptSheet). */
  onScript?: (pick: ScriptPick) => void;
}

/** Rows shown at first; older ones behind "Show earlier". */
const PAGE = 200;

/**
 * The task's compact feed (mock .feed): oldest first, one line per row, details behind a tap; the agents' rows between
 * messages in activity groups (foldActivity). "Show N earlier" keeps the rows in view where they are (the chat
 * screen's scroller). `jumpTo` (a row key = its log seq, a search hit): that row once, shown even when it is older than
 * the first page, its activity group opened.
 */
export function RunFeed({
  items,
  ctx,
  jumpTo,
}: {
  items: FeedItem[];
  ctx: FeedContext;
  jumpTo?: string | null;
}) {
  const [all, setAll] = useState(false);
  const { preserve } = useChatScroll();
  const from = Math.max(0, items.length - PAGE);
  // a jump target older than the last page: shown from that row on
  const target = jumpTo ? items.findIndex((item) => holdsRow(item, jumpTo)) : -1;
  const hidden = all ? 0 : target >= 0 ? Math.min(from, target) : from;
  // open requests' question rows stay hidden while the docked tray shows them
  const shown = items
    .slice(hidden)
    .filter((item) => item.kind !== "question" || !ctx.pendingIds.includes(item.request.id));
  const list = useRef<HTMLOListElement>(null);
  const jumped = useRef<string | null>(null);
  useEffect(() => {
    if (!jumpTo || jumped.current === jumpTo) return;
    jumped.current = jumpTo;
    // one <li> per row, after the "Show earlier" one; a row in an activity group: in the group's list (open by now)
    const i = shown.findIndex((item) => holdsRow(item, jumpTo));
    const item = shown[i];
    if (!item) return;
    const row = list.current?.children[i + (hidden > 0 ? 1 : 0)];
    showRow(
      item.kind === "activity"
        ? row?.querySelector(":scope > details > ol")?.children[item.items.findIndex((r) => r.key === jumpTo)]
        : row,
    );
  }, [jumpTo, shown, hidden]);
  return (
    <ol ref={list} aria-label="Activity" className="flex flex-col gap-0.5">
      {hidden > 0 && (
        <li className="flex justify-center py-1">
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              preserve();
              setAll(true);
            }}
          >
            Show {hidden} earlier
          </Button>
        </li>
      )}
      {shown.map((item) => (
        <FeedRow
          key={item.key}
          item={item}
          ctx={ctx}
          jumpTo={jumpTo && item.kind === "activity" && holdsRow(item, jumpTo) ? jumpTo : undefined}
        />
      ))}
    </ol>
  );
}

/**
 * One feed row. Memoized: the page re-renders on every live task / agent update while most rows (structurally shared
 * by the events query's select) and the context don't change (react-dev: memo on a found hot path).
 */
const FeedRow = memo(function FeedRow({
  item,
  ctx,
  jumpTo,
}: {
  item: FeedItem;
  ctx: FeedContext;
  /** A jump target inside this activity group. */
  jumpTo?: string;
}) {
  switch (item.kind) {
    case "day":
      return (
        <li className="flex items-center gap-3 px-2.5 pt-3 pb-1.5 text-xs font-[550] text-ink-3 after:h-px after:flex-1 after:bg-hairline after:content-['']">
          {item.label}
        </li>
      );
    case "task":
      return (
        <li className="flex flex-col">
          <TaskBubble
            text={item.text}
            attachments={item.attachments}
            className="my-1.5 max-w-[86%]"
            footer={
              <>
                You · <span className="num">{clock(item.at)}</span>
              </>
            }
          />
        </li>
      );
    case "user":
      return <UserRow item={item} ctx={ctx} />;
    case "msg":
      return item.note ? (
        <NoteRow item={item} />
      ) : (
        <li>
          <MessageRow item={item} ctx={ctx} />
        </li>
      );
    case "tools":
      return <ToolsRow item={item} />;
    case "subagent":
      return <SubAgentRow item={item} ctx={ctx} />;
    case "milestone":
      return <MilestoneRow item={item} ctx={ctx} />;
    case "question":
      return (
        <li>
          <QuestionRecordRow request={item.request} resolution={item.resolution} />
        </li>
      );
    case "guard":
      return (
        <li className={cn(ROW, "text-[13px] text-ink-3")}>
          <IconChip icon={ShieldCheck} size="xs" className="size-7 rounded-[9px] [--icon:15px]" />
          <span className="min-w-0 truncate">
            Guard blocked <code className="font-mono text-[12.5px] text-ink-2">{item.text}</code>
          </span>
          <Time at={item.at} />
        </li>
      );
    case "suggest":
      return <SuggestRow item={item} ctx={ctx} />;
    case "script":
      return <ScriptRow item={item} ctx={ctx} />;
    case "event":
      return <EventRow item={item} />;
    case "peer":
      return (
        <li className="flex">
          <PeerRow item={item} />
        </li>
      );
    case "ext":
      return (
        <ExtRow
          row={item.row}
          at={item.at}
          taskId={ctx.taskId}
          where="run"
          wrap="li"
          fallback={
            <EventRow
              item={{ kind: "event", key: item.key, at: item.at, icon: "info", text: item.row.text }}
            />
          }
        />
      );
    case "activity":
      return <ActivityRow item={item} ctx={ctx} jumpTo={jumpTo} />;
  }
});

// ---------- rows ----------

const ROW =
  "grid min-h-11 grid-cols-[28px_minmax(0,1fr)_auto] items-center gap-3 rounded-md px-2.5 py-1.5 text-[14px] text-ink-2";
const SUMMARY = cn(
  ROW,
  "cursor-pointer list-none transition-colors duration-(--dur-1) hover:bg-fill [&::-webkit-details-marker]:hidden",
);
const SEP = "before:mx-2 before:text-ink-4 before:content-['·']";
/** A summary's one line; `<b>` = its subject. */
const MAIN = "min-w-0 truncate [&_b]:font-semibold [&_b]:text-ink";

/**
 * `chevron`: the chevron's open-state class, after its details' group (an activity group's details hold the rows'
 * details, so it has a named group: a plain one would turn every chevron inside).
 */
function Time({ at, chevron, className }: { at: string; chevron?: string; className?: string }) {
  return (
    <span
      className={cn(
        "flex items-center gap-1.5 font-mono text-[12px] font-medium tracking-[-0.02em] text-ink-3 [--icon:14px]",
        className,
      )}
    >
      {clock(at)}
      {chevron && (
        <ChevronDown aria-hidden className={cn("transition-transform duration-(--dur-2)", chevron)} />
      )}
    </span>
  );
}

/** A one-line row whose details open below it (tool calls, sub-agents, milestones). */
function Expandable({
  mark,
  main,
  at,
  children,
  className,
  summaryClassName,
}: {
  mark: ReactNode;
  main: ReactNode;
  at: string;
  children: ReactNode;
  className?: string;
  summaryClassName?: string;
}) {
  return (
    <li>
      <details className={cn("group", className)}>
        <summary className={cn(SUMMARY, summaryClassName)}>
          {mark}
          <span className={MAIN}>{main}</span>
          <Time at={at} chevron="group-open:rotate-180" />
        </summary>
        <div className="mx-2.5 mt-0.5 mb-2.5 ml-[50px] flex flex-col gap-0.5">{children}</div>
      </details>
    </li>
  );
}

const COUNTED = [
  ["toolCalls", "tool call"],
  ["subagents", "sub-agent"],
  ["milestones", "milestone"],
  ["scripts", "script"],
  ["peers", "agent message"],
  ["notes", "note"],
] as const satisfies readonly (readonly [keyof ActivityCounts, string])[];

/**
 * The activity line: thinner and quieter than the rows (owner, d-0088: "less space … the primary focus should be the
 * messages"), its icon in the rows' 28px column.
 */
const THIN = cn(
  ROW,
  "min-h-8 cursor-pointer list-none py-1 text-[12.5px] text-ink-3 transition-colors duration-(--dur-1) hover:bg-fill [&::-webkit-details-marker]:hidden",
);

/**
 * The agents' rows between two messages (foldActivity): one thin line ("Activity · 4m · 12 tool calls · 2 sub-agents ·
 * 3 notes · 1 failed"; "N updates" when it holds none of those), the rows below as they are once open (a coordinator
 * note as a quiet NoteRow, never a bubble). Its rows render only while it is open (long tasks fold hundreds). A jump
 * to a row inside opens it, once per jump.
 */
function ActivityRow({ item, ctx, jumpTo }: { item: Of<"activity">; ctx: FeedContext; jumpTo?: string }) {
  const [open, setOpen] = useState(false);
  const [opened, setOpened] = useState<string>();
  if (jumpTo && jumpTo !== opened) {
    setOpened(jumpTo);
    setOpen(true);
  }
  const counts = activityCounts(item.items);
  const n = item.items.length;
  return (
    <li>
      <details open={open} onToggle={(e) => setOpen(e.currentTarget.open)} className="group/activity">
        <summary className={THIN}>
          <span className="grid place-items-center text-ink-4 [--icon:14px]">
            <Layers aria-hidden />
          </span>
          <span className="min-w-0 truncate [&_b]:font-[550] [&_b]:text-ink-2">
            <b>Activity</b>
            {counts.durationMs >= 1000 && (
              <span className={cn(SEP, "num")}>{duration(counts.durationMs)}</span>
            )}
            {COUNTED.map(
              ([k, noun]) =>
                counts[k] > 0 && (
                  <span key={k} className={SEP}>
                    <span className="num">{counts[k]}</span> {noun}
                    {counts[k] === 1 ? "" : "s"}
                  </span>
                ),
            )}
            {COUNTED.every(([k]) => counts[k] === 0) && (
              <span className={SEP}>
                <span className="num">{n}</span> update{n === 1 ? "" : "s"}
              </span>
            )}
            {counts.failed > 0 && (
              <span className={cn(SEP, "text-red-ink")}>
                <span className="num">{counts.failed}</span> failed
              </span>
            )}
          </span>
          <Time
            at={item.at}
            chevron="group-open/activity:rotate-180"
            className="text-[11.5px] text-ink-4 [--icon:13px]"
          />
        </summary>
        {open && (
          <ol className="mt-0.5 mb-1.5 ml-[13px] flex flex-col gap-0.5 border-l border-hairline">
            {item.items.map((row) => (
              <FeedRow key={row.key} item={row} ctx={ctx} />
            ))}
          </ol>
        )}
      </details>
    </li>
  );
}

function UserRow({ item, ctx }: { item: Of<"user">; ctx: FeedContext }) {
  const to = item.to ? (ctx.agents.find((a) => a.id === item.to)?.name ?? "sub-agent") : null;
  const queued = item.to ? undefined : queuedState(ctx.queued, item.seq);
  const gaveUp = ctx.unanswered?.some((u) => u.seq === item.seq && u.gaveUp);
  return (
    <li className="my-1.5 flex max-w-[86%] flex-col items-end self-end">
      <TaskBubble
        text={item.text}
        attachments={item.attachments}
        className="max-w-full"
        footer={
          <>
            {to ? `To ${to} · via coordinator` : "You"} · <span className="num">{clock(item.at)}</span>
          </>
        }
      />
      {queued && <QueuedMark taskId={ctx.taskId} seq={item.seq} state={queued} className="mt-1" />}
      {gaveUp && (
        <div className="mt-1 flex items-center gap-1.5">
          <Tag tone="amber" icon={MessageCircleWarning} title={NOT_ANSWERED}>
            Not answered
          </Tag>
          <InfoTip label="Why not answered">{NOT_ANSWERED}</InfoTip>
        </div>
      )}
    </li>
  );
}

const NOT_ANSWERED = "The agent ended its turn without answering this. Ask again or send it now.";

const coordinatorOf = (ctx: FeedContext) => ctx.agents.find((a) => a.id === `task:${ctx.taskId}`);

/** "Coordinator · Opus · xhigh · 14:02" over the text (message rows and the live row). */
function CoordinatorHead({ ctx, at }: { ctx: FeedContext; at: string | null }) {
  const coordinator = coordinatorOf(ctx);
  return (
    <div className="flex items-baseline gap-2 text-[13px] text-ink-3">
      <b className="text-[14px] font-semibold text-ink">Coordinator</b>
      {coordinator && <span className="truncate">{modelLabel(coordinator, ctx.models)}</span>}
      <span className="num ml-auto text-xs">{at ? clock(at) : "now"}</span>
    </div>
  );
}

/** The coordinator's avatar and its message bubble (AGENT_BUBBLE) with the head line over `children`. */
function CoordinatorBubble({
  ctx,
  at,
  children,
}: {
  ctx: FeedContext;
  /** null while it streams ("now", a working avatar). */
  at: string | null;
  children: ReactNode;
}) {
  return (
    <div className="my-1.5 grid grid-cols-[28px_minmax(0,1fr)] gap-2.5 pl-2.5">
      <AgentAvatar
        agent={{ role: "coordinator", name: "Coordinator", status: at ? "idle" : "working" }}
        ring="var(--bg)"
      />
      <div
        className={cn(
          AGENT_BUBBLE,
          "min-w-0 justify-self-start text-[15px] leading-[1.45] break-words text-ink",
        )}
      >
        <CoordinatorHead ctx={ctx} at={at} />
        <div className="mt-0.5">{children}</div>
      </div>
    </div>
  );
}

/** A reply quotes the owner messages it answers (buildFeed's `quotes`) in quiet one-line rows over its text. */
function MessageRow({ item, ctx }: { item: Of<"msg">; ctx: FeedContext }) {
  return (
    <CoordinatorBubble ctx={ctx} at={item.at}>
      {item.quotes?.map((quote, i) => (
        <p
          key={i}
          className="mb-0.5 flex min-w-0 items-center gap-1.5 text-[12.5px] text-ink-3 [--icon:13px]"
        >
          <Reply aria-hidden className="flex-none" />
          <span className="sr-only">Answers: </span>
          <span className="truncate">{quote}</span>
        </p>
      ))}
      <ClampedMarkdown text={item.text} clamp={MESSAGE_CLAMP} labels={SEE_MORE} />
    </CoordinatorBubble>
  );
}

/**
 * A coordinator note (d-0089: interim text between tool calls) in its activity group: a quiet row, never the bubble,
 * the whole note (one line of at most NOTE_MAX characters) wrapped, its markdown kept (code, links).
 */
function NoteRow({ item }: { item: Of<"msg"> }) {
  return (
    <li className={cn(ROW, "min-h-9 items-start")}>
      <span className="grid size-7 place-items-center text-ink-3 [--icon:15px]">
        <MessageSquareText aria-hidden />
      </span>
      <Markdown inline className="py-1 leading-5">
        {item.text}
      </Markdown>
      <Time at={item.at} className="h-7" />
    </li>
  );
}

/**
 * The coordinator's text while it streams (SSE "delta"). The only part of the task chat that renders per chunk, so it
 * alone subscribes to it, and cheaply: plain text, its last lines (streamTail), no markdown parse. The landed text row
 * replaces it (markdown, in the feed), in the same bubble at the same height.
 */
export function LiveRow({ ctx }: { ctx: FeedContext }) {
  const live = useTaskLive(ctx.taskId);
  if (!live) return null;
  return (
    <CoordinatorBubble ctx={ctx} at={null}>
      <p className={cn(MESSAGE_CLAMP, "flex flex-col justify-end overflow-hidden whitespace-pre-wrap")}>
        {streamTail(live)}
      </p>
    </CoordinatorBubble>
  );
}

function ToolLines({ calls }: { calls: ToolCall[] }) {
  return calls.map((c) => (
    <div
      key={c.toolUseId}
      className="grid min-h-[30px] grid-cols-[minmax(56px,auto)_minmax(0,1fr)_auto] items-center gap-2.5 text-[12.5px]"
    >
      <b className="font-mono text-[12px] font-semibold text-ink-2">{toolLabel(c.name)}</b>
      <code className="min-w-0 truncate font-mono text-ink">{c.summary}</code>
      {c.result ? (
        c.result.isError ? (
          <span className="font-mono text-[12px] text-red-ink" title={c.result.preview}>
            error
          </span>
        ) : (
          <Check aria-label="done" className="text-green-ink [--icon:14px]" />
        )
      ) : (
        <span className="font-mono text-[12px] text-ink-3">…</span>
      )}
    </div>
  ));
}

function ToolsRow({ item }: { item: Of<"tools"> }) {
  const n = item.calls.length;
  const failed = item.calls.filter((c) => c.result?.isError).length;
  return (
    <Expandable
      mark={<IconChip icon={SquareTerminal} size="xs" className="size-7 rounded-[9px] [--icon:15px]" />}
      at={item.at}
      main={
        <>
          <b>
            <span className="num">{n}</span> tool call{n === 1 ? "" : "s"}
          </b>
          <span className={SEP}>{toolCounts(item.calls)}</span>
          {failed > 0 && <span className={cn(SEP, "text-red-ink")}>{failed} failed</span>}
        </>
      }
    >
      <ToolLines calls={item.calls} />
    </Expandable>
  );
}

function SubAgentRow({ item, ctx }: { item: Of<"subagent">; ctx: FeedContext }) {
  const agent = item.agentId ? ctx.agents.find((a) => a.id === item.agentId) : undefined;
  const working = agent?.status === "working" || agent?.status === "needs-you";
  const name = agent?.name ?? item.type;
  const line = agent?.activity ?? item.lastText?.split("\n")[0] ?? item.description;
  const n = item.calls.length;
  return (
    <Expandable
      mark={
        <AgentAvatar
          agent={{
            role: "subagent",
            name,
            subagentType: agent?.subagentType ?? item.type,
            status: agent?.status ?? "done",
          }}
        />
      }
      at={item.at}
      main={
        <>
          <b>{name}</b>
          {agent?.status === "needs-you" && (
            <AttentionMark className="ml-1.5 inline align-[-3px] [--icon:16px]" />
          )}
          {n > 0 && (
            <span className={SEP}>
              <span className="num">{n}</span> call{n === 1 ? "" : "s"}
            </span>
          )}
          <span className={cn(SEP, "num")}>{durationBetween(item.at, working ? ctx.now : item.lastAt)}</span>
          {line && <span className={SEP}>{line}</span>}
        </>
      }
    >
      <p className="pb-1 text-[13px] text-ink-3">
        {item.description}
        {agent && ` · ${modelLabel(agent, ctx.models)}`}
      </p>
      <ToolLines calls={item.calls} />
      {item.lastText && (
        <Markdown className="mt-1 line-clamp-6 text-[13.5px] leading-normal text-ink-2">
          {item.lastText}
        </Markdown>
      )}
    </Expandable>
  );
}

const MILESTONE: Record<Of<"milestone">["report"]["status"], { icon: LucideIcon | null; tone: Tone }> = {
  done: { icon: Check, tone: "green" },
  active: { icon: CircleDot, tone: "accent" },
  waiting: { icon: null, tone: "amber" },
  failed: { icon: X, tone: "red" },
  skipped: { icon: CircleSlash, tone: "neutral" },
  pending: { icon: CircleDot, tone: "neutral" },
};

function MilestoneRow({ item, ctx }: { item: Of<"milestone">; ctx: FeedContext }) {
  const { report } = item;
  const line = findLine(ctx.lines, report.stepId);
  const { icon, tone } = MILESTONE[report.status];
  const title =
    report.source === "log"
      ? "From the log"
      : report.stepId === "task"
        ? "Task"
        : line
          ? `${line.num ?? "+"} ${line.title}`
          : report.stepId;
  const took = report.status === "done" ? line?.end : undefined;
  return (
    <Expandable
      className="my-0.5"
      summaryClassName="bg-surface shadow-sm hover:bg-surface hover:shadow-md"
      mark={
        icon ? (
          <IconChip icon={icon} tone={tone} size="xs" className="size-7 rounded-[9px] [--icon:15px]" />
        ) : (
          <span className="grid size-7 place-items-center [--icon:18px]">
            <AttentionMark />
          </span>
        )
      }
      at={item.at}
      main={
        <>
          {line?.diverted && (
            <GitBranch
              aria-label="diverted"
              className="mr-1.5 inline align-[-2px] text-accent-ink [--icon:14px]"
            />
          )}
          <b>{title}</b>
          {took && <span className={cn(SEP, "num")}>{took}</span>}
          {report.bullets[0] && (
            <Markdown inline className={SEP}>
              {report.bullets[0]}
            </Markdown>
          )}
        </>
      }
    >
      <ul className="flex flex-col gap-1 py-1 text-[13.5px] text-ink-2">
        {line?.diverted && (
          <li className="flex items-center gap-1.5 text-ink-3 [--icon:14px]">
            <GitBranch aria-hidden />
            <span>
              {line.diverted.kind}: <Markdown inline>{line.diverted.reason}</Markdown>
            </span>
          </li>
        )}
        {report.bullets.map((b, i) => (
          <li
            key={i}
            className="relative pl-4 before:absolute before:top-[0.66em] before:left-0.5 before:size-1 before:rounded-full before:bg-ink-3 before:content-['']"
          >
            <Markdown inline>{b}</Markdown>
          </li>
        ))}
        {report.risks?.map((r, i) => (
          <li
            key={`r${i}`}
            data-tone="amber"
            className="relative pl-4 text-tone-ink before:absolute before:top-[0.66em] before:left-0.5 before:size-1 before:rounded-full before:bg-tone before:content-['']"
          >
            <Markdown inline>{r}</Markdown>
          </li>
        ))}
      </ul>
    </Expandable>
  );
}

/** One script run (docs/NESTED.md §2): terminal chip, "2.3 Build bundle · exit 0 · 12s · autopilot"; a tap opens its output. */
function ScriptRow({ item, ctx }: { item: Of<"script">; ctx: FeedContext }) {
  const { run } = item;
  const bad = scriptFailed(run.outcome);
  return (
    <li>
      <button
        type="button"
        aria-haspopup="dialog"
        onClick={() => ctx.onScript?.({ stepId: run.stepId, run })}
        className={cn(
          ROW,
          "w-full text-left text-[13px] text-ink-3 transition-colors duration-(--dur-1) hover:bg-fill",
        )}
      >
        <IconChip
          icon={SquareTerminal}
          tone={run.outcome === "ok" ? "green" : bad ? "red" : undefined}
          size="xs"
          className="size-7 rounded-[9px] [--icon:15px]"
        />
        <span className="min-w-0 truncate">
          <b className="font-semibold text-ink-2">{stepLabel(ctx.lines, run.stepId)}</b>
          <span className={cn(SEP, "font-mono text-[12.5px] tracking-[-0.02em]", bad && "text-red-ink")}>
            {scriptOutcome(run)}
          </span>
          <span className={SEP}>{run.by === "autopilot" ? "autopilot" : "agent"}</span>
        </span>
        <Time at={item.at} />
      </button>
    </li>
  );
}

const CHANGE = { add: "Add", remove: "Remove", edit: "Change", guideline: "Guideline" } as const;

function SuggestRow({ item, ctx }: { item: Of<"suggest">; ctx: FeedContext }) {
  const current = ctx.suggestions.find((s) => s.id === item.suggestion.id) ?? item.suggestion;
  const open = current.status === "open";
  return (
    <li
      className={cn(
        ROW,
        "bg-accent-soft @max-[560px]:grid-cols-[28px_minmax(0,1fr)] @max-[560px]:[&>span:nth-child(2)]:whitespace-normal",
        !open && "bg-transparent text-ink-3",
      )}
      title={current.reason}
    >
      <IconChip
        icon={GitPullRequest}
        tone="accent"
        size="xs"
        className="size-7 rounded-[9px] [--icon:15px]"
      />
      <span className="min-w-0 truncate">
        {CHANGE[current.change]} <b className="font-semibold text-ink">{current.text}</b>
        {ctx.routine && (
          <>
            {" "}
            in {ctx.routine.name}{" "}
            <span className="font-mono text-[12px] text-ink-3">v{ctx.routine.version + 1}</span>
          </>
        )}
        {!open && (
          <span className={SEP}>
            {current.status === "accepted"
              ? `accepted${current.acceptedVersion ? ` · v${current.acceptedVersion}` : ""}`
              : "dismissed"}
          </span>
        )}
      </span>
      {open ? <SuggestActions ctx={ctx} suggestionId={current.id} /> : <Time at={item.at} />}
    </li>
  );
}

function SuggestActions({ ctx, suggestionId }: { ctx: FeedContext; suggestionId: string }) {
  const dismiss = useDismissSuggestion(ctx.taskId);
  const suggestion = ctx.suggestions.find((s) => s.id === suggestionId);
  return (
    <span className="flex gap-1.5 @max-[560px]:col-start-2">
      <Button
        size="sm"
        variant="ghost"
        disabled={dismiss.isPending}
        onClick={() => dismiss.mutate(suggestionId)}
      >
        Dismiss
      </Button>
      {ctx.routine && suggestion && <AcceptButton taskId={ctx.taskId} suggestionId={suggestionId} />}
    </span>
  );
}

/** The server applies the change to the saved routine (a new version); so only when there is one (ctx.routine). */
function AcceptButton({ taskId, suggestionId }: { taskId: string; suggestionId: string }) {
  const accept = useAcceptSuggestion();
  return (
    <Button
      size="sm"
      variant="primary"
      disabled={accept.isPending}
      onClick={() => accept.mutate({ taskId, suggestionId })}
    >
      Accept
    </Button>
  );
}

const EVENT_ICON: Record<EventIcon, LucideIcon> = {
  approved: CircleCheck,
  denied: CircleX,
  answered: MessageCircleQuestion,
  started: Play,
  queued: Clock,
  stopped: Square,
  paused: Pause,
  done: CheckCheck,
  turn: Flag,
  info: Info,
  error: CircleX,
  reset: RefreshCcw,
};

function EventRow({ item }: { item: Of<"event"> }) {
  const Icon = EVENT_ICON[item.icon];
  return (
    <li
      data-tone={item.tone}
      className={cn(ROW, "min-h-9 text-[13px] text-ink-3", item.tone && "text-tone-ink")}
    >
      <span className="grid size-7 place-items-center [--icon:15px]">
        <Icon aria-hidden />
      </span>
      <span className="min-w-0 truncate">{item.text}</span>
      <Time at={item.at} />
    </li>
  );
}
