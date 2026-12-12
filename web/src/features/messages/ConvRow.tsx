import type { AgentInfo, MessageHit, ModelOption } from "@shared/types";
import { useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Link } from "react-router";
import { AgentAvatar } from "@/components/AgentAvatar";
import { AttentionMark } from "@/components/AttentionMark";
import { ContextChip } from "@/components/ContextChip";
import { IconChip } from "@/components/IconChip";
import { PROJECT_ICON } from "@/components/labels";
import { ProjectName } from "@/components/ProjectName";
import { TaskTitle } from "@/components/TaskTitle";
import { stamp } from "@/lib/format";
import { useAppState } from "@/lib/state";
import { cn } from "@/lib/utils";
import { AGENT_STATE, convName, highlightParts, threadPath, type ConvItem, type RowLine } from "./model";

// The mock's .conv rows (list, To picker, thread head). `--conv-ring` = the tone behind the row, so the
// status badge's and attention mark's cut-outs match it. From 1024px the list rows (ConvLink, HitLink) are compact:
// the list pane is narrow there and the open thread gets the room; phones keep the 44px-target sizes.

const ROLE: Record<ConvItem["ref"]["kind"], AgentInfo["role"]> = {
  dull: "dull",
  coordinator: "coordinator",
  subagent: "subagent",
};

/**
 * Avatar (Dull agent, sub-agents) or project chip (coordinators), with the status badge unless `bare`.
 * `lg` = the list rows' icon: 44px, 36px from 1024px (with the small badge, so its proportions hold).
 */
export function ConvIcon({ item, size, bare }: { item: ConvItem; size: "sm" | "md" | "lg"; bare?: boolean }) {
  const box = {
    sm: "size-8 [--icon:16px]",
    md: "size-9 [--icon:18px]",
    lg: "size-11 [--icon:22px] lg:size-9 lg:[--icon:18px]",
  }[size];
  const mark = { sm: "[--icon:16px]", md: "[--icon:18px]", lg: "[--icon:18px] lg:[--icon:16px]" }[size];
  const dot = { sm: "size-2.5", md: "size-3", lg: "size-3 lg:size-2.5" }[size];
  const icon =
    item.ref.kind === "coordinator" ? (
      <IconChip icon={PROJECT_ICON[item.project?.kind ?? "other"]} className={box} />
    ) : (
      <AgentAvatar
        // the badge carries the state; no breathing ring here
        agent={{
          role: ROLE[item.ref.kind],
          name: item.agent?.name ?? item.conv.title,
          subagentType: item.agent?.subagentType,
          status: "idle",
        }}
        ring="var(--conv-ring)"
        className={box}
      />
    );
  const { status } = item;
  if (bare) return icon;
  return (
    <span className="relative flex">
      {icon}
      {status === "needs-you" ? (
        <AttentionMark
          label="Needs you"
          className={cn(
            "absolute -right-1 -bottom-1 rounded-full bg-(--conv-ring) shadow-[0_0_0_2px_var(--conv-ring)]",
            mark,
          )}
        />
      ) : (
        <span
          role="img"
          aria-label={AGENT_STATE[status].label}
          data-tone={AGENT_STATE[status].tone}
          className={cn(
            "absolute -right-0.5 -bottom-0.5 rounded-full bg-tone shadow-[0_0_0_3px_var(--conv-ring)]",
            dot,
            status === "asleep" &&
              "bg-(--conv-ring) shadow-[0_0_0_3px_var(--conv-ring),inset_0_0_0_2px_var(--ink-3)]",
          )}
        />
      )}
    </span>
  );
}

export function ConvName({ item, models }: { item: ConvItem; models: readonly ModelOption[] }) {
  return item.ref.kind === "coordinator" && item.task ? (
    <TaskTitle task={item.task} />
  ) : (
    convName(item, models)
  );
}

const nameClass = (small?: boolean, dense?: boolean) =>
  cn(
    "font-[620] tracking-[-0.01em] text-ink",
    small ? "text-sm" : "text-[15px]",
    dense && (small ? "lg:leading-[18px]" : "lg:text-[14px] lg:leading-5"),
  );

/** Name + time on top, the toned second line under it, an unread dot at its end. */
export function ConvText({
  name,
  time,
  line,
  unread,
  small,
  dense,
  aside,
}: {
  name: ReactNode;
  time?: string;
  /** Next to the time, e.g. the context chip. */
  aside?: ReactNode;
  line: RowLine;
  unread?: number;
  small?: boolean;
  /** Smaller, tighter lines from 1024px (the list pane's rows). */
  dense?: boolean;
}) {
  return (
    <span className="flex min-w-0 flex-auto flex-col gap-0.5">
      <span className="flex min-w-0 items-baseline gap-2">
        <span data-conv-name className={cn("min-w-0 flex-1 truncate", nameClass(small, dense))}>
          {name}
        </span>
        {aside}
        {time && <span className="flex-none font-mono text-xs font-medium text-ink-3">{time}</span>}
      </span>
      {(line.text || line.label || line.project || !!unread) && (
        <span
          data-tone={line.tone}
          className={cn(
            "flex min-w-0 items-center gap-1.5 text-[13.5px] text-ink-3",
            dense && (small ? "lg:text-[12.5px] lg:leading-4" : "lg:text-[13px] lg:leading-[18px]"),
          )}
        >
          {line.label && <b className="flex-none font-semibold text-tone-ink">{line.label}</b>}
          <span className="truncate">
            {line.project && <ProjectName project={line.project} />}
            {line.project && line.text && " · "}
            {line.text}
          </span>
          {!!unread && (
            <span className="ml-auto size-2 flex-none rounded-full bg-accent">
              <span className="sr-only">{unread} unread</span>
            </span>
          )}
        </span>
      )}
    </span>
  );
}

/** One list row: a link to the agent's thread. */
export function ConvLink({
  item,
  line,
  current,
  pinned,
  small,
  now,
}: {
  item: ConvItem;
  line: RowLine;
  current: boolean;
  pinned?: boolean;
  small?: boolean;
  now: Date;
}) {
  const models = useAppState((s) => s.models).data;
  const [spill, setSpill] = useState<Spill | null>(null);
  const raised = current || pinned;
  const name = <ConvName item={item} models={models ?? []} />;
  return (
    <Link
      to={threadPath(item.conv.agentId)}
      aria-current={current ? "page" : undefined}
      onPointerEnter={(e) => {
        if (e.pointerType !== "mouse") return;
        const el = e.currentTarget.querySelector<HTMLElement>("[data-conv-name]");
        if (!el || el.scrollWidth <= el.clientWidth) return;
        const ring = getComputedStyle(e.currentTarget).getPropertyValue("--conv-ring");
        setSpill({
          rect: el.getBoundingClientRect(),
          bg: raised ? ring : `linear-gradient(var(--fill), var(--fill)), ${ring}`,
        });
      }}
      onPointerLeave={() => setSpill(null)}
      onWheel={() => setSpill(null)}
      className={cn(
        "relative grid items-center gap-3 rounded-lg px-3 py-2.5 transition-colors duration-(--dur-1) lg:gap-2.5",
        // ≥1024px: 56px rows (36px icon), 44px sub-agent rows
        small
          ? "min-h-[52px] grid-cols-[32px_minmax(0,1fr)] lg:min-h-11 lg:py-1"
          : "min-h-[68px] grid-cols-[44px_minmax(0,1fr)] lg:min-h-14 lg:grid-cols-[36px_minmax(0,1fr)] lg:py-2",
        raised
          ? "bg-surface [--conv-ring:var(--surface)]"
          : "[--conv-ring:var(--bg)] hover:bg-fill lg:[--conv-ring:var(--bg-2)]",
        pinned ? "shadow-md" : current && "shadow-sm",
      )}
    >
      <ConvIcon item={item} size={small ? "sm" : "lg"} />
      <ConvText
        name={name}
        time={item.conv.updatedAt ? stamp(item.conv.updatedAt, now) : undefined}
        line={line}
        unread={item.conv.unread}
        small={small}
        dense
        aside={<ContextChip context={item.agent?.context} className="self-center" />}
      />
      {spill &&
        createPortal(
          <span
            aria-hidden
            className={cn(
              "pointer-events-none fixed z-80 truncate rounded-r-md pr-2",
              nameClass(small, true),
            )}
            style={{
              left: spill.rect.left,
              top: spill.rect.top,
              height: spill.rect.height,
              lineHeight: `${spill.rect.height}px`,
              maxWidth: `calc(100vw - ${spill.rect.left + 8}px)`,
              background: spill.bg,
            }}
          >
            {name}
          </span>,
          document.body,
        )}
    </Link>
  );
}

/** `text` with the query's words marked. */
export function Highlight({ text, words }: { text: string; words: readonly string[] }) {
  return highlightParts(text, words).map((p, i) =>
    p.hit ? (
      <mark key={i} className="rounded-[3px] bg-accent-soft font-semibold text-accent-ink">
        {p.text}
      </mark>
    ) : (
      p.text
    ),
  );
}

/** A message search hit: who (a sub-agent with its task), when, the snippet (two lines, words marked). Opens the thread at it. */
export function HitLink({
  item,
  hit,
  words,
  now,
}: {
  item: ConvItem;
  hit: MessageHit;
  words: readonly string[];
  now: Date;
}) {
  const models = useAppState((s) => s.models).data;
  return (
    <Link
      to={`${threadPath(hit.agentId)}?seq=${hit.seq}`}
      className="grid min-h-[60px] grid-cols-[32px_minmax(0,1fr)] items-start gap-3 rounded-lg px-3 py-2.5 transition-colors duration-(--dur-1) [--conv-ring:var(--bg)] hover:bg-fill lg:min-h-0 lg:gap-2.5 lg:py-2 lg:[--conv-ring:var(--bg-2)]"
    >
      <ConvIcon item={item} size="sm" bare />
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="flex min-w-0 items-baseline gap-2">
          <span className={cn("min-w-0 flex-1 truncate", nameClass(true))}>
            {item.ref.kind === "subagent" ? item.conv.title : <ConvName item={item} models={models ?? []} />}
          </span>
          <span className="flex-none font-mono text-xs font-medium text-ink-3">{stamp(hit.at, now)}</span>
        </span>
        <span className="line-clamp-2 text-[13.5px] leading-[1.4] break-words text-ink-2 lg:text-[13px]">
          <Highlight text={hit.snippet} words={words} />
        </span>
      </span>
    </Link>
  );
}

/** A truncated name shown whole on hover: one line in place, spilling over whatever is next to it. */
interface Spill {
  rect: DOMRect;
  /** Opaque: the hovered row's colour. */
  bg: string;
}
