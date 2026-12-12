import type { Routine, Task } from "@shared/types";
import { RotateCcw, Sparkles } from "lucide-react";
import { Link } from "react-router";
import { Card } from "@/components/Card";
import { List } from "@/components/List";
import { Markdown } from "@/components/Markdown";
import { TaskTitle } from "@/components/TaskTitle";
import { Button } from "@/components/ui/button";
import { taskChatPath } from "@/features/messages";
import { ago } from "@/lib/format";
import { useRestoreRoutine } from "./api";
import { recentAgentChanges, type AgentChange } from "./model";

/**
 * The library's "Recent changes by agents" (mock nested.html §6): the latest versions agents and the optimizer saved
 * in the last 7 days, each with one-tap Restore of the version before it. Hidden when there are none.
 */
export function AgentChanges({
  routines,
  tasks,
  now,
}: {
  routines: readonly Routine[];
  tasks: readonly Task[];
  now: Date;
}) {
  const restore = useRestoreRoutine();
  const changes = recentAgentChanges(routines, now);
  if (changes.length === 0) return null;
  return (
    <section aria-labelledby="agent-changes-h" className="w-full max-w-[760px]">
      <Card flush>
        <div className="flex min-h-12 items-center gap-2 pt-2 pr-2.5 pl-4 [--icon:16px]">
          <Sparkles aria-hidden className="flex-none text-accent-ink" />
          <h2 id="agent-changes-h" className="text-[15px] font-[650]">
            Recent changes by agents
          </h2>
          <span className="inline-grid h-[22px] min-w-[22px] place-items-center rounded-full bg-fill-2 px-[7px] font-mono text-[12px] font-semibold text-ink-2">
            {changes.length}
          </span>
        </div>
        <List>
          {changes.map((c) => (
            <div
              key={`${c.routine.id}:${c.version}`}
              className="relative flex min-h-[60px] min-w-0 items-center gap-3 px-4 py-2.5"
            >
              <span className="flex min-w-0 flex-auto flex-col gap-0.5">
                <span className="truncate font-[550] text-ink">
                  <Link
                    to={`/routines/${encodeURIComponent(c.routine.id)}`}
                    className="hover:underline hover:decoration-ink-4 hover:underline-offset-3"
                  >
                    {c.routine.name}
                  </Link>
                  <span className="ml-1.5 font-mono text-[12px] font-medium tracking-[-0.01em] text-ink-3">
                    v{c.version}
                  </span>
                </span>
                <span className="line-clamp-2 text-sm text-ink-3">
                  {c.note && (
                    <>
                      <Markdown inline>{c.note}</Markdown> ·{" "}
                    </>
                  )}
                  <Source change={c} tasks={tasks} /> · {ago(c.at, now)}
                </span>
              </span>
              {c.restore !== null && (
                <Button
                  size="sm"
                  disabled={restore.isPending}
                  onClick={() => restore.mutate({ routineId: c.routine.id, version: c.restore! })}
                >
                  <RotateCcw aria-hidden />
                  Restore v{c.restore}
                </Button>
              )}
            </div>
          ))}
        </List>
      </Card>
    </section>
  );
}

/** "from <task>" (a link), else who: the Dull agent, the optimizer, an agent. */
function Source({ change, tasks }: { change: AgentChange; tasks: readonly Task[] }) {
  const { author } = change;
  const task = author.taskId ? tasks.find((t) => t.id === author.taskId) : undefined;
  if (task)
    return (
      <>
        from{" "}
        <Link to={taskChatPath(task.id)} className="font-[550] text-ink-2 hover:text-ink hover:underline">
          <TaskTitle task={task} />
        </Link>
      </>
    );
  return author.agentId === "dull" ? "Dull agent" : author.by === "optimizer" ? "optimizer" : "agent";
}
