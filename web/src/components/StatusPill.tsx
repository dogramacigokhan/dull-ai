import type { Task } from "@shared/types";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { AttentionMark } from "./AttentionMark";
import { StatusDot } from "./StatusDot";
import { statusInfo, taskLabel, taskPillStatus, type Status } from "./status";

/**
 * A task's pill: "Needs you" while a request is pending, "Waiting for restart" while it is paused for a server
 * restart, else its status. `children` replaces the label ("Waiting for Mac").
 */
export function TaskStatusPill({
  task,
  children,
  className,
}: {
  task: Pick<Task, "status" | "pending" | "pausedFor">;
  children?: ReactNode;
  className?: string;
}) {
  return (
    <StatusPill status={taskPillStatus(task)} className={className}>
      {children ?? taskLabel(task)}
    </StatusPill>
  );
}

/**
 * The mock's .pill for any task / step / agent status. `children` replaces the label
 * (e.g. "2 need you", "26m").
 */
export function StatusPill({
  status,
  children,
  className,
}: {
  status: Status;
  children?: ReactNode;
  className?: string;
}) {
  const { label, tone, mark } = statusInfo(status);
  const Icon = typeof mark === "string" ? null : mark;
  return (
    <span
      data-tone={tone}
      className={cn(
        "inline-flex h-6 flex-none items-center gap-1.5 rounded-full pr-2.5 pl-2 text-xs leading-none font-semibold whitespace-nowrap text-tone-ink [--icon:13px]",
        "bg-[color-mix(in_oklab,var(--tone)_15%,transparent)]",
        className,
      )}
    >
      {mark === "attention" ? (
        <AttentionMark />
      ) : Icon ? (
        <Icon aria-hidden />
      ) : (
        <StatusDot status={status} className="size-1.5" />
      )}
      {children ?? label}
    </span>
  );
}
