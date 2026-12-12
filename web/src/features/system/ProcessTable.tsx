import type { Project, SystemSnapshot, Task } from "@shared/types";
import { AppWindow, Box, Coffee, Hexagon, Sparkles, type LucideIcon } from "lucide-react";
import { Link } from "react-router";
import { IconChip } from "@/components/IconChip";
import { projectBeside } from "@/components/labels";
import { ProjectName } from "@/components/ProjectName";
import { TaskTitle } from "@/components/TaskTitle";
import { taskChatPath } from "@/features/messages";
import { bytes } from "@/lib/format";
import { cn } from "@/lib/utils";

const ICONS: [RegExp, LucideIcon][] = [
  [/^claude/i, Sparkles],
  [/^node/i, Hexagon],
  [/^unity/i, Box],
  [/^java/i, Coffee],
];
const iconFor = (name: string) => ICONS.find(([re]) => re.test(name))?.[1] ?? AppWindow;

const ROW =
  "relative grid min-h-[52px] grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-0.5 px-4 py-2 text-sm min-[700px]:grid-cols-[minmax(0,1.2fr)_minmax(0,2fr)_70px_80px] min-[700px]:gap-3 [&+&]:before:absolute [&+&]:before:inset-x-4 [&+&]:before:top-0 [&+&]:before:h-px [&+&]:before:bg-hairline [&+&]:before:content-['']";
const NUM = "text-right font-mono text-[13px]";

/**
 * The mock's .dtable: the server's process snapshot (top by CPU plus every process attributed to a task),
 * each matched to its task and project; the rest read "other". Rows with a task open its run.
 */
export function ProcessTable({
  processes,
  tasks,
  projects,
}: {
  processes: SystemSnapshot["processes"];
  tasks: Task[];
  projects: Project[];
}) {
  return (
    <div
      role="table"
      aria-label="Processes by task"
      className="flex flex-col overflow-hidden rounded-lg bg-surface shadow-md"
    >
      <div role="row" className={cn(ROW, "hidden min-h-10 text-xs font-[550] text-ink-3 min-[700px]:grid")}>
        <span role="columnheader">Process</span>
        <span role="columnheader">Task · project</span>
        <span role="columnheader" className="text-right">
          CPU
        </span>
        <span role="columnheader" className="text-right">
          RAM
        </span>
      </div>
      {processes.map((p) => {
        const task = p.taskId ? tasks.find((t) => t.id === p.taskId) : undefined;
        const project = projectBeside(
          task,
          projects.find((x) => x.id === task?.projectId),
        );
        const cells = (
          <>
            <span role="cell" className="flex min-w-0 items-center gap-2.5">
              <IconChip icon={iconFor(p.name)} size="xs" />
              <span className="min-w-0 truncate">
                <b className="font-[550]">{p.name}</b>
                <small className="ml-1.5 font-mono text-xs tracking-[-0.01em] text-ink-3">{p.pid}</small>
              </span>
            </span>
            <span
              role="cell"
              className="col-start-1 row-start-2 truncate pl-[34px] text-[13px] text-ink-3 min-[700px]:col-start-auto min-[700px]:row-start-auto min-[700px]:pl-0 min-[700px]:text-sm"
            >
              {task ? (
                <span className="text-ink-2">
                  <TaskTitle task={task} />
                  {project && (
                    <span className="text-ink-3">
                      {" · "}
                      <ProjectName project={project} />
                    </span>
                  )}
                </span>
              ) : (
                "other"
              )}
            </span>
            <span
              role="cell"
              className={cn(
                NUM,
                "col-start-2 row-start-1 min-[700px]:col-start-auto min-[700px]:row-start-auto",
              )}
            >
              {p.cpu.toFixed(1)}%
            </span>
            <span
              role="cell"
              className={cn(
                NUM,
                "col-start-2 row-start-2 text-ink-3 min-[700px]:col-start-auto min-[700px]:row-start-auto min-[700px]:text-ink",
              )}
            >
              {bytes(p.mem)}
            </span>
          </>
        );
        return task ? (
          <Link
            key={p.pid}
            role="row"
            to={taskChatPath(task.id)}
            className={cn(ROW, "transition-colors duration-(--dur-1) hover:bg-fill")}
          >
            {cells}
          </Link>
        ) : (
          <div key={p.pid} role="row" className={ROW}>
            {cells}
          </div>
        );
      })}
    </div>
  );
}
