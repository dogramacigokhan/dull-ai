import { isScriptOnly } from "@shared/params";
import type { AgentInfo, FleetJob } from "@shared/types";
import { Handle, Position, type Node, type NodeProps } from "@xyflow/react";
import { Laptop } from "lucide-react";
import { Link } from "react-router";
import { AgentAvatar } from "@/components/AgentAvatar";
import { ContextChip } from "@/components/ContextChip";
import { IconChip } from "@/components/IconChip";
import { IntegrationIcon } from "@/components/IntegrationIcon";
import { Markdown } from "@/components/Markdown";
import { Meter } from "@/components/Meter";
import { ScriptsTag } from "@/components/ScriptsTag";
import { TaskStatusPill } from "@/components/StatusPill";
import { StepLines } from "@/components/StepLines";
import { statusInfo, type Tone } from "@/components/status";
import { taskStepLines } from "@/components/steps";
import { heldNote } from "@/lib/planLimit";
import { machineBlock, remoteMachineOf } from "@/lib/machines";
import { useAppState, useMachines } from "@/lib/state";
import { ResumeNowButton } from "@/components/HeldStrip";
import { Slot } from "@/ext";
import { TaskChatButton } from "@/components/TaskChatButton";
import { taskPanelTo } from "@/features/task-panel";
import { cn } from "@/lib/utils";
import { fleetStateLine, PROJECT_ICON } from "@/components/labels";
import { TaskTime } from "@/components/TaskTime";
import { TaskRef } from "@/components/TaskRef";
import { TaskTitle } from "@/components/TaskTitle";
import { showsStepLines, stepLineCount, summaryLine } from "@/lib/tasks";
import { KIND_LABEL, taskFootText } from "./labels";
import { fleetProgress, fleetTone, type LiveProject, type LiveTask, type LiveTone } from "./model";

// Custom @xyflow/react nodes for the LiveGraph (mock .gnode-*, plus integration jobs); the computers column is in
// ComputerNodes.tsx. Plain components: the canvas is static (no drag, no pan) and LiveGraph turns pointer events back
// on for every node, so links and buttons inside nodes work like anywhere else.

export type ProjectFlowNode = Node<{ group: LiveProject }, "project">;
export type TaskFlowNode = Node<{ item: LiveTask; selected: boolean; now: Date }, "task">;
export type AgentFlowNode = Node<{ agent: AgentInfo; model: string }, "agent">;
export type FleetFlowNode = Node<{ job: FleetJob; taskId: string }, "fleet">;

export const NODE =
  "block bg-surface shadow-md transition-[box-shadow,transform] duration-(--dur-2) ease-(--ease)";
export const LINK = "hover:-translate-y-px hover:shadow-lg";

function Ports({ target = true, source = true }: { target?: boolean; source?: boolean }) {
  return (
    <>
      {target && <Handle type="target" position={Position.Left} isConnectable={false} />}
      {source && <Handle type="source" position={Position.Right} isConnectable={false} />}
    </>
  );
}

/** A project with dashboard tasks (idle ones stay off the graph): kind, "exclusive" or its task count. */
export function ProjectNode({ data }: NodeProps<ProjectFlowNode>) {
  const { group } = data;
  const { project } = group;
  const Icon = project ? PROJECT_ICON[project.kind] : PROJECT_ICON.other;
  const tasks = group.tasks.length;
  const sub = [
    project ? KIND_LABEL[project.kind] : null,
    project?.exclusive ? "exclusive" : `${tasks} task${tasks === 1 ? "" : "s"}`,
  ]
    .filter(Boolean)
    .join(" · ");
  const body = (
    <>
      <IconChip icon={Icon} size="sm" />
      <span className="min-w-0">
        <b className="block truncate text-sm font-semibold">{group.name}</b>
        <small className="block truncate text-xs text-ink-3">{sub}</small>
      </span>
      <Ports />
    </>
  );
  const cls = cn(NODE, "flex h-[60px] w-[176px] items-center gap-2.5 rounded-full pr-3.5 pl-3");
  return project ? (
    <Link to="/projects" className={cn(cls, LINK)}>
      {body}
    </Link>
  ) : (
    <div className={cls}>{body}</div>
  );
}

const TASK_TONE: Record<LiveTone, string> = {
  running:
    "shadow-[var(--shadow-md),0_0_0_1px_color-mix(in_oklab,var(--accent)_40%,transparent),0_0_36px_-8px_var(--accent-glow)]",
  needs:
    "shadow-[var(--shadow-md),0_0_0_1px_color-mix(in_oklab,var(--amber)_34%,transparent),0_0_30px_-12px_color-mix(in_oklab,var(--amber)_60%,transparent)]",
  queued: "bg-[color-mix(in_oklab,var(--surface)_60%,transparent)] shadow-sm",
  failed: "shadow-[var(--shadow-md),0_0_0_1px_color-mix(in_oklab,var(--red)_30%,transparent)]",
  review: "",
  idle: "",
  done: "",
};

/**
 * A task's coordinator: title + time, step lines (or a one-line summary), the limit that holds a waiting task (heldNote)
 * with Resume now, status foot ending in the chat icon (a started task). A build no agent touched (isScriptOnly) has no
 * coordinator: its foot ends in "Scripts on Mac · no agent". Opens the task panel.
 */
export function TaskNode({ data }: NodeProps<TaskFlowNode>) {
  const { item, selected, now } = data;
  const { task } = item;
  const machine = remoteMachineOf(task, useMachines());
  const held = heldNote(task, machine, now);
  const lines = showsStepLines(task) && stepLineCount(task) > 0;
  const foot = [
    taskFootText(task),
    item.hiddenAgents > 0 && `+${item.hiddenAgents} agents`,
    item.hiddenFleet > 0 && `+${item.hiddenFleet} ${item.hiddenFleet === 1 ? "job" : "jobs"}`,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <Link
      to={taskPanelTo(task.id)}
      preventScrollReset
      aria-current={selected ? "true" : undefined}
      className={cn(
        NODE,
        LINK,
        "flex w-[300px] flex-col gap-2.5 rounded-lg px-3.5 py-3",
        TASK_TONE[item.tone],
        selected &&
          "shadow-[var(--shadow-lg),0_0_0_2px_var(--accent)] hover:shadow-[var(--shadow-lg),0_0_0_2px_var(--accent)]",
      )}
    >
      <span className="flex min-w-0 items-start gap-2.5">
        <span className="line-clamp-2 min-w-0 flex-auto text-sm leading-5 font-[620] tracking-[-0.01em] text-pretty">
          <TaskRef task={task} className="mr-1.5" />
          <TaskTitle task={task} />
        </span>
        <TaskTime task={task} now={now} compact className="flex-none leading-5" />
      </span>
      {lines ? (
        <StepLines steps={taskStepLines(task, now)} />
      ) : (
        !showsStepLines(task) && (
          <span className="truncate text-[13px] text-ink-2">
            <Markdown inline noLinks>
              {summaryLine(task) || "Ready for review"}
            </Markdown>
          </span>
        )
      )}
      <Slot name="task.notice" task={task} compact />
      {held && (
        <span className="flex min-w-0 items-center gap-2.5">
          <span className="line-clamp-3 min-w-0 flex-1 text-[13px] leading-[1.3] text-ink-2">
            {held.text}
          </span>
          <ResumeNowButton task={task} machine={machine} />
        </span>
      )}
      <span className="flex items-center justify-between gap-2 text-xs text-ink-3">
        <span className="flex items-center gap-1.5">
          <TaskStatusPill task={task} />
          <ContextChip context={item.coordinator?.context} />
          <Slot name="task.badge" task={task} />
        </span>
        {isScriptOnly(task) ? (
          <ScriptsTag task={task} />
        ) : (
          <span className="flex min-w-0 items-center gap-1">
            <span className="truncate">
              {machine && (
                <span className={cn(machineBlock(machine) && "text-amber-ink")}>
                  <Laptop aria-hidden className="mr-1 inline align-[-2px] [--icon:12px]" />
                  {machine.name}
                  {foot && " · "}
                </span>
              )}
              {foot}
            </span>
            {/* negative margins: the 32px button (44px hit area) doesn't make the foot taller */}
            <TaskChatButton task={task} className="-my-1.5 -mr-2" />
          </span>
        )}
      </span>
      <Ports source={item.agents.length + item.fleet.length > 0} />
    </Link>
  );
}

/** A sub-agent: avatar, "coder · Opus", one line of activity. Opens its thread. */
export function AgentNode({ data }: NodeProps<AgentFlowNode>) {
  const { agent, model } = data;
  return (
    <Link
      to={`/messages/${encodeURIComponent(agent.id)}`}
      className={cn(
        NODE,
        LINK,
        "flex h-11 w-[180px] items-center gap-2.5 rounded-full pr-3.5 pl-2 shadow-sm",
        agent.status === "working" &&
          "shadow-[var(--shadow-sm),0_0_0_1px_color-mix(in_oklab,var(--accent)_35%,transparent),0_0_22px_-6px_var(--accent-glow)]",
        agent.status === "needs-you" &&
          "shadow-[var(--shadow-sm),0_0_0_1px_color-mix(in_oklab,var(--amber)_34%,transparent)]",
        (agent.status === "done" || agent.status === "asleep") && "opacity-70",
      )}
    >
      <AgentAvatar agent={agent} />
      <span className="min-w-0">
        <b className="block truncate text-[13px] leading-[1.2] font-semibold">
          {agent.name}
          {model && ` · ${model}`}
        </b>
        <small className="block max-w-[118px] truncate text-[11.5px] leading-[1.3] text-ink-3">
          {agent.activity ?? statusInfo(agent.status).label}
        </small>
      </span>
      <Ports source={false} />
    </Link>
  );
}

const FLEET_TONE: Record<LiveTone, string> = {
  running:
    "shadow-[var(--shadow-sm),0_0_0_1px_color-mix(in_oklab,var(--accent)_35%,transparent),0_0_22px_-6px_var(--accent-glow)]",
  queued: "bg-[color-mix(in_oklab,var(--surface)_60%,transparent)]",
  review: "shadow-[var(--shadow-sm),0_0_0_1px_color-mix(in_oklab,var(--green)_30%,transparent)]",
  done: "opacity-70",
  idle: "",
  needs: "",
  failed: "",
};

const BAR_TONE: Record<LiveTone, Tone> = {
  running: "accent",
  review: "green",
  done: "green",
  needs: "amber",
  failed: "red",
  queued: "neutral",
  idle: "neutral",
};

/**
 * A piece of work a task's agent sent to an integration: its icon, "j-4 · title", who / where it runs (+ "via coder"
 * when a sub-agent sent it), and its step progress. Opens the job's page in a new tab, else the task panel.
 */
export function FleetNode({ data }: NodeProps<FleetFlowNode>) {
  const { job, taskId } = data;
  const tone = fleetTone(job);
  const by = useAppState((s) =>
    job.by.startsWith("sub:") ? s.agents.find((a) => a.id === job.by)?.name : undefined,
  ).data;
  const { done, total, current } = fleetProgress(job);
  const href = job.url?.startsWith("https://") ? job.url : undefined;
  const cls = cn(
    NODE,
    LINK,
    "flex h-[68px] w-[240px] items-center gap-2.5 rounded-xl pr-4 pl-2.5 shadow-sm",
    FLEET_TONE[tone],
  );
  const body = (
    <>
      <IntegrationIcon integrationId={job.integration} live={job.state === "doing"} />
      <span className="flex min-w-0 flex-auto flex-col gap-0.5">
        <b className="truncate text-[13px] leading-[1.2] font-semibold">
          {job.id} · {job.title}
        </b>
        <small className="truncate text-[11.5px] leading-[1.3] text-ink-3">
          {fleetStateLine(job)}
          {by && ` · via ${by}`}
        </small>
        {total > 0 && (
          <span className="flex min-w-0 items-center gap-1.5 text-[11.5px] leading-[1.3] text-ink-2">
            <Meter
              value={done / total}
              tone={job.state === "dropped" ? "neutral" : BAR_TONE[tone]}
              label="Steps"
              valueText={`${done} of ${total} steps done`}
              className="h-1 w-10 flex-none"
            />
            <span className="truncate">
              {done}/{total}
              {current && (
                <>
                  {" · "}
                  {current.label}:{" "}
                  <span className={cn(current.status === "failed" && "text-red-ink")}>{current.status}</span>
                </>
              )}
            </span>
          </span>
        )}
      </span>
      <Ports source={false} />
    </>
  );
  return href ? (
    <a href={href} target="_blank" rel="noopener noreferrer" className={cls}>
      {body}
    </a>
  ) : (
    <Link to={taskPanelTo(taskId)} preventScrollReset className={cls}>
      {body}
    </Link>
  );
}
