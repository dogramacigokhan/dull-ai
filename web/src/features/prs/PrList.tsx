import { taskRef } from "@shared/taskRef";
import type { PullRequestInfo, Task } from "@shared/types";
import { HoverCard } from "radix-ui";
import { useState } from "react";
import { List } from "@/components/List";
import { ResponsivePanel } from "@/components/ResponsivePanel";
import { TaskRef } from "@/components/TaskRef";
import { TaskTitle } from "@/components/TaskTitle";
import { TaskChatButton } from "@/components/TaskChatButton";
import { useAppState } from "@/lib/state";
import { useMediaQuery } from "@/lib/useMediaQuery";
import { cn } from "@/lib/utils";
import { prGroups, type StackPlace } from "./model";
import { PrDetails, PrDetailsBody, PrLink, PrMeta } from "./PrDetails";
import { PrStateMark, ReviewMark } from "./PrMarks";

type Variant = "side" | "list";

const HOVER = "(hover: hover) and (pointer: fine)";

/** Rows sit in a task's tray (2px padding): in the sidebar 2px + 8px lines their marks up with the nav icons. */
const ROW: Record<Variant, string> = {
  side: "relative flex h-8 min-w-0 items-center gap-3.5 rounded-sm px-2 text-[13px] text-ink-2 transition-colors duration-(--dur-1) [--icon:16px] hover:bg-fill hover:text-ink",
  list: "relative flex min-h-11 min-w-0 items-center gap-3 rounded-sm px-1.5 py-2 text-sm text-ink-2 transition-colors duration-(--dur-1) [--icon:16px] hover:bg-fill",
};

const TRAY = "flex flex-col rounded-md bg-fill p-0.5 ring-1 ring-hairline ring-inset";

const HEAD: Record<Variant, string> = {
  side: "flex h-7 min-w-0 items-center gap-1.5 pr-1 pl-2 text-xs font-medium text-ink-3",
  list: "flex min-h-11 min-w-0 items-center gap-2 pl-1.5 text-[13px] font-medium text-ink-3",
};
const HEAD_REF: Record<Variant, string> = { side: "text-[11px]", list: "self-stretch text-[11px]" };
const HEAD_CHAT: Record<Variant, string> = {
  side: "size-6 text-ink-3 [--icon:14px] hover:bg-fill-2",
  list: "text-ink-3 hover:bg-fill-2",
};

/** The stack rail's x: the state mark's middle (the row's left padding + half the 16px icon). */
const RAIL_X: Record<Variant, string> = { side: "left-4", list: "left-3.5" };

/** The card's gap to its row as transparent padding, so the pointer never crosses another row on its way to the card. */
const GAP: Record<Variant, string> = {
  side: "data-[side=left]:pr-3.5 data-[side=right]:pl-3.5",
  list: "data-[side=bottom]:pt-1.5 data-[side=top]:pb-1.5",
};

const id = (pr: PullRequestInfo) => `${pr.repo}#${pr.number}`;

export function PrList({ prs, variant }: { prs: PullRequestInfo[]; variant: Variant }) {
  const hover = useMediaQuery(HOVER);
  // One card at a time: hovering the next row swaps the card instead of stacking a second one on the closing first.
  const [openId, setOpenId] = useState<string | null>(null);
  const linked = new Set(prs.flatMap((pr) => pr.taskIds));
  const tasks = useAppState((s) => s.tasks.filter((t) => linked.has(t.id))).data ?? [];
  const items = prGroups(prs, tasks).map(({ taskId, rows }) => {
    const task = tasks.find((t) => t.id === taskId);
    const count = `${rows.length} ${rows.length === 1 ? "PR" : "PRs"}`;
    const key = taskId ?? "";
    const tray = (
      <div
        key={key}
        role="group"
        aria-label={
          task ? `${task.num ? `${taskRef(task.num)} · ` : ""}${task.title}: ${count}` : `No task: ${count}`
        }
        className={cn(TRAY, variant === "side" && "my-1")}
      >
        {task && <GroupHead task={task} variant={variant} />}
        {rows.map(({ pr, stack }) => {
          const rowKey = id(pr);
          return hover ? (
            <HoverRow
              key={rowKey}
              pr={pr}
              variant={variant}
              stack={stack}
              open={openId === rowKey}
              onOpenChange={(open) => setOpenId((cur) => (open ? rowKey : cur === rowKey ? null : cur))}
            />
          ) : (
            <TapRow key={rowKey} pr={pr} variant={variant} stack={stack} />
          );
        })}
      </div>
    );
    // In the list the tray sits inset in a row of its own, between the list's hairlines.
    return variant === "list" ? (
      <div key={key} className="relative px-2 py-1.5">
        {tray}
      </div>
    ) : (
      tray
    );
  });
  return variant === "list" ? <List>{items}</List> : <div className="flex flex-col gap-0.5">{items}</div>;
}

/** The task's ref (opens its panel), title and chat button, above its PRs. */
function GroupHead({ task, variant }: { task: Task; variant: Variant }) {
  return (
    <div className={HEAD[variant]}>
      <TaskRef task={task} className={HEAD_REF[variant]} />
      <span className="min-w-0 flex-1 truncate">
        <TaskTitle task={task} />
      </span>
      <TaskChatButton task={task} className={HEAD_CHAT[variant]} />
    </div>
  );
}

interface RowProps {
  pr: PullRequestInfo;
  variant: Variant;
  stack?: StackPlace;
}

/** "[PROJ-15] [Web] Save drafts" → "Save drafts": the row is narrow; the details keep the full title. */
const shortTitle = (title: string) => title.replace(/^(\s*\[[^\]]*\])+\s*/, "") || title;

function RowBody({ pr, variant, stack }: RowProps) {
  return (
    <>
      {stack && <StackRail variant={variant} {...stack} />}
      <PrStateMark draft={pr.draft} />
      <span className="flex min-w-0 flex-1 items-center gap-2">
        <span className="min-w-0 flex-1 truncate">{shortTitle(pr.title)}</span>
        <span className="flex min-w-[18px] flex-none flex-col items-center gap-0.5 [--icon:14px]">
          <ReviewMark review={pr.review} />
          {stack && (
            <span className="num text-[10px] leading-none text-ink-3">{`${stack.i}/${stack.n}`}</span>
          )}
        </span>
      </span>
    </>
  );
}

/** Git-graph style: a thin line joins the state marks of a stack, stopping 2px short of each mark. */
function StackRail({ variant, i, n }: StackPlace & { variant: Variant }) {
  const line = cn(
    "pointer-events-none absolute w-[1.5px] -translate-x-1/2 rounded-full bg-ink-4",
    RAIL_X[variant],
  );
  return (
    <>
      {i > 1 && <span aria-hidden className={cn(line, "top-0 bottom-[calc(50%+10px)]")} />}
      {i < n && <span aria-hidden className={cn(line, "top-[calc(50%+10px)] bottom-0")} />}
    </>
  );
}

function HoverRow({
  pr,
  variant,
  stack,
  open,
  onOpenChange,
}: RowProps & { open: boolean; onOpenChange: (open: boolean) => void }) {
  return (
    <HoverCard.Root open={open} onOpenChange={onOpenChange} openDelay={0} closeDelay={250}>
      <HoverCard.Trigger asChild>
        <div className="relative">
          {/* The trigger cancels touchstart, which kills a finger tap on a touchscreen laptop: keep it from seeing it. */}
          <a
            href={pr.url}
            target="_blank"
            rel="noreferrer"
            onTouchStart={(e) => e.stopPropagation()}
            className={ROW[variant]}
          >
            <RowBody pr={pr} variant={variant} stack={stack} />
          </a>
        </div>
      </HoverCard.Trigger>
      <HoverCard.Portal>
        <HoverCard.Content
          side={variant === "side" ? "right" : "bottom"}
          align="start"
          collisionPadding={12}
          className={cn(
            "z-70 origin-(--radix-hover-card-content-transform-origin) outline-hidden duration-100 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95",
            GAP[variant],
          )}
        >
          <div className="w-80 max-w-[calc(100vw-24px)] rounded-lg bg-popover p-3.5 text-popover-foreground shadow-md ring-1 ring-foreground/10">
            <PrDetails pr={pr} stack={stack} onNavigate={() => onOpenChange(false)} />
          </div>
        </HoverCard.Content>
      </HoverCard.Portal>
    </HoverCard.Root>
  );
}

function TapRow({ pr, variant, stack }: RowProps) {
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  return (
    <>
      <button
        type="button"
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
        className={cn(ROW[variant], "w-full text-left")}
      >
        <RowBody pr={pr} variant={variant} stack={stack} />
      </button>
      <ResponsivePanel
        open={open}
        onOpenChange={setOpen}
        title={<PrLink pr={pr} onNavigate={close} />}
        sub={<PrMeta pr={pr} stack={stack} />}
      >
        <PrDetailsBody pr={pr} onNavigate={close} />
      </ResponsivePanel>
    </>
  );
}
