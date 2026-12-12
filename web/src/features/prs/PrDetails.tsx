import type { PullRequestInfo } from "@shared/types";
import { ExternalLink } from "lucide-react";
import { Link } from "react-router";
import { AttentionMark } from "@/components/AttentionMark";
import { StatusDot } from "@/components/StatusDot";
import { taskLabel, taskPillStatus } from "@/components/status";
import { TaskTitle } from "@/components/TaskTitle";
import { taskChatPath } from "@/features/messages";
import { ago } from "@/lib/format";
import { useAppState } from "@/lib/state";
import { useNow } from "@/lib/useNow";
import { cn } from "@/lib/utils";
import { JiraTickets } from "./JiraTickets";
import type { StackPlace } from "./model";
import { ReviewMark } from "./PrMarks";

export function PrLink({
  pr,
  onNavigate,
  className,
}: {
  pr: PullRequestInfo;
  onNavigate?: () => void;
  className?: string;
}) {
  return (
    <a
      href={pr.url}
      target="_blank"
      rel="noreferrer"
      onClick={onNavigate}
      className={cn(
        "[overflow-wrap:anywhere] decoration-ink-4 underline-offset-2 hover:underline",
        className,
      )}
    >
      <span className="num mr-1.5 font-medium text-ink-3">#{pr.number}</span>
      {pr.title}
      <ExternalLink aria-hidden className="ml-1.5 inline-block size-[0.8em] align-[-0.05em] text-ink-3" />
    </a>
  );
}

export function PrMeta({ pr, stack }: { pr: PullRequestInfo; stack?: StackPlace }) {
  const now = useNow(60_000);
  return (
    <span className="[overflow-wrap:anywhere]">
      {pr.draft ? "Draft" : "Open"} · {pr.repo} ·{" "}
      {stack && (
        <>
          Stack <span className="num">{`${stack.i}/${stack.n}`}</span> ·{" "}
        </>
      )}
      <span className="mono">{`${pr.branch} → ${pr.base}`}</span> · {pr.author} · updated{" "}
      {ago(pr.updatedAt, now)}
    </span>
  );
}

export function PrDetails({
  pr,
  stack,
  onNavigate,
}: {
  pr: PullRequestInfo;
  stack?: StackPlace;
  onNavigate: () => void;
}) {
  return (
    <div className="flex flex-col gap-3.5">
      <div className="flex flex-col gap-1">
        <PrLink pr={pr} onNavigate={onNavigate} className="text-sm leading-snug font-semibold text-ink" />
        <p className="text-xs leading-normal text-ink-3">
          <PrMeta pr={pr} stack={stack} />
        </p>
      </div>
      <PrDetailsBody pr={pr} onNavigate={onNavigate} />
    </div>
  );
}

export function PrDetailsBody({ pr, onNavigate }: { pr: PullRequestInfo; onNavigate: () => void }) {
  return (
    <div className="flex flex-col gap-3.5 text-[13px] pointer-coarse:gap-5 pointer-coarse:text-[15px]">
      <JiraTickets title={pr.title} onNavigate={onNavigate} />
      <section className="flex flex-col gap-1.5">
        <div className="flex items-center gap-2">
          <h3 className="flex-1 text-xs font-medium text-ink-3">Review</h3>
          <ReviewMark review={pr.review} withLabel className="font-semibold [--icon:15px]" />
        </div>
        {pr.reviewers.length > 0 && (
          <ul className="flex flex-col gap-1 pointer-coarse:gap-2">
            {pr.reviewers.map((r) => (
              <li key={`${r.team ? "team:" : ""}${r.login}`} className="flex min-w-0 items-center gap-2">
                <span className="min-w-0 flex-1 truncate text-ink-2">
                  {r.team ? `@${r.login}` : r.login}
                  {r.team && <span className="ml-1.5 text-xs text-ink-3">team</span>}
                </span>
                <ReviewMark review={r.state} withLabel className="text-xs [--icon:14px]" />
              </li>
            ))}
          </ul>
        )}
      </section>
      <PrTasks taskIds={pr.taskIds} onNavigate={onNavigate} />
    </div>
  );
}

function PrTasks({ taskIds, onNavigate }: { taskIds: string[]; onNavigate: () => void }) {
  const tasks =
    useAppState((s) => taskIds.flatMap((taskId) => s.tasks.find((t) => t.id === taskId) ?? [])).data ?? [];
  if (tasks.length === 0) return null;
  return (
    <section className="flex flex-col gap-1">
      <h3 className="text-xs font-medium text-ink-3">{tasks.length === 1 ? "Task" : "Tasks"}</h3>
      <ul className="flex flex-col">
        {tasks.map((task) => (
          <li key={task.id}>
            <Link
              to={taskChatPath(task.id)}
              onClick={onNavigate}
              className="-mx-2 flex min-h-8 min-w-0 items-center gap-2 rounded-sm px-2 text-ink-2 transition-colors duration-(--dur-1) [--icon:14px] hover:bg-fill hover:text-ink pointer-coarse:min-h-11"
            >
              {taskPillStatus(task) === "waiting" ? (
                <AttentionMark label="Needs you" />
              ) : (
                <StatusDot status={task.status} title={taskLabel(task)} />
              )}
              <span className="min-w-0 truncate">
                <TaskTitle task={task} />
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
