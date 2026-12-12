import type { GuardBlock, Project, Task } from "@shared/types";
import { FileText, Search, ShieldCheck, ShieldX, SquareTerminal, type LucideIcon } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";
import { Card } from "@/components/Card";
import { EmptyState } from "@/components/EmptyState";
import { IconChip } from "@/components/IconChip";
import { projectBeside } from "@/components/labels";
import { List } from "@/components/List";
import { ProjectName } from "@/components/ProjectName";
import { Section } from "@/components/Section";
import { TaskTitle } from "@/components/TaskTitle";
import { taskChatPath } from "@/features/messages";
import { clock, dayClock } from "@/lib/format";

const PREVIEW = 6;

const TOOL_ICON: Record<string, LucideIcon> = {
  Bash: SquareTerminal,
  PowerShell: SquareTerminal,
  Grep: Search,
  Glob: Search,
  Read: FileText,
  Write: FileText,
  Edit: FileText,
  NotebookEdit: FileText,
};

/** "Credentials guard: Reading the … is not allowed. More…" → its first sentence. */
const shortReason = (reason: string) =>
  reason.replace(/^Credentials guard:\s*/, "").split(/(?<=\.)\s/)[0] ?? reason;

/** Tools → Recent blocks (mock .blocks): the guard's last blocks of Dull's agents, newest first. */
export function RecentBlocks({
  blocks,
  tasks,
  projects,
  now,
}: {
  blocks: GuardBlock[];
  tasks: Task[];
  projects: Project[];
  now: Date;
}) {
  const [all, setAll] = useState(false);
  const shown = all ? blocks : blocks.slice(0, PREVIEW);
  return (
    <Section
      id="blocks-h"
      title="Recent blocks"
      count={blocks.length || undefined}
      action={<span className="text-sm text-ink-3">Dull&apos;s agents</span>}
    >
      {blocks.length === 0 ? (
        <Card>
          <EmptyState icon={ShieldCheck} tone="green" title="Nothing blocked" className="py-5">
            Blocked tool calls of Dull&apos;s agents show up here.
          </EmptyState>
        </Card>
      ) : (
        <Card flush>
          <List>
            {shown.map((b) => (
              <BlockRow
                key={`${b.at}-${b.agentId}-${b.target}`}
                block={b}
                tasks={tasks}
                projects={projects}
                now={now}
              />
            ))}
          </List>
          {blocks.length > shown.length && (
            <button
              type="button"
              onClick={() => setAll(true)}
              className="relative min-h-11 w-full px-4 text-left text-sm font-[550] text-ink-2 shadow-[inset_0_1px_0_var(--hairline)] hover:bg-fill hover:text-ink"
            >
              Show all <span className="num">{blocks.length}</span>
            </button>
          )}
        </Card>
      )}
    </Section>
  );
}

function BlockRow({
  block: b,
  tasks,
  projects,
  now,
}: {
  block: GuardBlock;
  tasks: Task[];
  projects: Project[];
  now: Date;
}) {
  const task = b.taskId ? tasks.find((t) => t.id === b.taskId) : undefined;
  const project = projectBeside(
    task,
    projects.find((p) => p.id === task?.projectId),
  );
  const who = b.agentId.startsWith("sub:") ? "sub-agent" : null;
  const context = b.taskId ? (
    <>
      {project && (
        <>
          <ProjectName project={project} />
          {" · "}
        </>
      )}
      {task ? <TaskTitle task={task} /> : "Deleted task"}
      {who && ` · ${who}`}
    </>
  ) : (
    "Dull agent"
  );
  const when = dayClock(b.at, now);
  const today = when === clock(b.at);
  const title = (
    <>
      <span className="text-ink-2">{b.tool}</span>{" "}
      {b.target && <code className="font-mono text-[13px] break-all">{b.target}</code>}
    </>
  );
  return (
    <div className="relative flex min-w-0 items-start gap-3 px-4 py-3 [--row-inset:60px]">
      <IconChip icon={TOOL_ICON[b.tool] ?? ShieldX} size="sm" className="mt-px" />
      <span className="flex min-w-0 flex-auto flex-col gap-0.5">
        <span className="min-w-0 font-[550] text-ink">{title}</span>
        <span className="text-sm text-ink-3">
          {task ? (
            <Link to={taskChatPath(task.id)} className="hover:text-ink-2 hover:underline">
              {context}
            </Link>
          ) : (
            context
          )}{" "}
          · <b className="font-[550] text-ink-2">{shortReason(b.reason)}</b>
        </span>
      </span>
      <span className="flex flex-none flex-col items-end pt-0.5 text-[12.5px] text-ink-2">
        <span className="num">{today ? when : clock(b.at)}</span>
        {!today && <small className="text-xs text-ink-3">{when.split(" ").slice(0, -1).join(" ")}</small>}
      </span>
    </div>
  );
}
