import { findTask, splitTaskMentions, taskRef } from "@shared/taskRef";
import type { Task } from "@shared/types";
import type { MouseEvent, ReactNode } from "react";
import { useLocation, useNavigate } from "react-router";
import { taskPanelTarget } from "@/lib/nav";
import { useAppState } from "@/lib/state";
import { cn } from "@/lib/utils";

/** A click that opens a task's panel on this page; it stops here, so it works inside row and tile links. */
function useOpenTask() {
  const navigate = useNavigate();
  const { pathname, search } = useLocation();
  return (taskId: string) => (e: MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    void navigate(taskPanelTarget(pathname, search, taskId), { preventScrollReset: true });
  };
}

const REF = "font-mono text-[0.8em] font-medium tracking-[-0.02em] whitespace-nowrap text-ink-3 tabular-nums";

/**
 * A task's ref "d-0042" before its title (owner, 2026-11-23): small and muted; a tap opens the task panel on this
 * page. A button, not a link, so it can sit inside row and tile links. `plain` = just the text (the panel's own
 * title). Nothing for a task without a number (from an older server).
 */
export function TaskRef({
  task,
  plain,
  className,
}: {
  task: Pick<Task, "id" | "num">;
  plain?: boolean;
  className?: string;
}) {
  const open = useOpenTask();
  if (!task.num) return null;
  const ref = taskRef(task.num);
  if (plain) return <span className={cn(REF, className)}>{ref}</span>;
  return (
    <button
      type="button"
      title={`Open ${ref}`}
      onClick={open(task.id)}
      className={cn(
        REF,
        "hit-44 cursor-pointer rounded-[4px] underline-offset-2 transition-colors duration-(--dur-1) hover:text-ink hover:underline",
        className,
      )}
    >
      {ref}
    </button>
  );
}

/**
 * A task ref or "t_" id written in text (owner, 2026-11-23), as written: a link to its task's panel when one matches,
 * else plain. `children` = how it looks unlinked (default the mention itself; Markdown passes its inline code chip).
 */
export function TaskMention({ mention, children }: { mention: string; children?: ReactNode }) {
  const open = useOpenTask();
  const task = useAppState((s) => {
    const t = findTask(s.tasks, mention);
    return t && { id: t.id, num: t.num, title: t.title };
  }).data;
  if (!task) return children ?? mention;
  return (
    <button
      type="button"
      title={task.num ? `${taskRef(task.num)} · ${task.title}` : task.title}
      onClick={open(task.id)}
      className="cursor-pointer rounded-[4px] font-[550] tabular-nums underline decoration-dotted decoration-1 underline-offset-[3px] hover:decoration-solid"
    >
      {children ?? mention}
    </button>
  );
}

/** Plain text (report bullets, step titles, the now line, needs-you text, the owner's messages), mentions linked. */
export function LinkedText({ text }: { text: string }) {
  return splitTaskMentions(text).map((part, i) =>
    typeof part === "string" ? part : <TaskMention key={i} mention={part.mention} />,
  );
}
