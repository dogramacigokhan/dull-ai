import { isScriptOnly } from "@shared/params";
import type { Machine } from "@shared/types";
import { Fragment } from "react";
import { Link } from "react-router";
import { AgentAvatar } from "@/components/AgentAvatar";
import { MachineBadge } from "@/components/MachineBadge";
import { Markdown } from "@/components/Markdown";
import { ScriptsTag } from "@/components/ScriptsTag";
import { ContextChip } from "@/components/ContextChip";
import { AttentionMark } from "@/components/AttentionMark";
import { EmptyState } from "@/components/EmptyState";
import { IconChip } from "@/components/IconChip";
import { IntegrationIcon } from "@/components/IntegrationIcon";
import { StatusDot } from "@/components/StatusDot";
import { StepLines } from "@/components/StepLines";
import { taskStepLines } from "@/components/steps";
import { queuedWaitLine } from "@/lib/planLimit";
import { isPaired, machineById, remoteMachineOf } from "@/lib/machines";
import { ResumeNowButton } from "@/components/HeldStrip";
import { Slot } from "@/ext";
import { TaskChatButton } from "@/components/TaskChatButton";
import { taskPanelTo } from "@/features/task-panel";
import { useMachines } from "@/lib/state";
import { cn } from "@/lib/utils";
import { Radar } from "lucide-react";
import { fleetStateLine, PROJECT_ICON } from "@/components/labels";
import { ProgressRing } from "@/components/ProgressRing";
import { ProjectName } from "@/components/ProjectName";
import { LinkedText, TaskRef } from "@/components/TaskRef";
import { TaskTitle } from "@/components/TaskTitle";
import { TaskTime } from "@/components/TaskTime";
import { showsStepLines, stepLineCount, stepProgress, summaryLine } from "@/lib/tasks";
import { KIND_LABEL, taskSubline } from "./labels";
import { fleetFinished, type LiveGroups, type LiveProject, type LiveTask, type LiveTone } from "./model";

const ROW_TONE: Record<LiveTone, string> = {
  running:
    "shadow-[var(--shadow-md),0_0_0_1px_color-mix(in_oklab,var(--accent)_35%,transparent),0_0_28px_-10px_var(--accent-glow)]",
  needs: "shadow-[var(--shadow-md),0_0_0_1px_color-mix(in_oklab,var(--amber)_30%,transparent)]",
  queued: "bg-transparent shadow-[inset_0_0_0_1px_var(--hairline)]",
  failed: "shadow-[var(--shadow-md),0_0_0_1px_color-mix(in_oklab,var(--red)_26%,transparent)]",
  review: "",
  idle: "",
  done: "",
};

/**
 * Below 1200px: the same live work as the graph, as project rows → task rows → agent avatars and the integration icon
 * of each unfinished job. A project row shows the computers working on it once one of them is a paired machine
 * (a PC-only setup looks as before).
 */
export function LiveTree({ groups, now }: { groups: LiveGroups; now: Date }) {
  const machines = useMachines();
  if (groups.active.length === 0) {
    return (
      <EmptyState icon={Radar} title="Nothing running">
        {groups.idle.length ? `${groups.idle.length} projects idle.` : "Start a task to see it here."}
      </EmptyState>
    );
  }
  return (
    <div className="flex flex-col gap-5">
      {groups.active.map((group) => {
        const Icon = group.project ? PROJECT_ICON[group.project.kind] : PROJECT_ICON.other;
        return (
          <div key={group.id ?? "none"} className="flex flex-col gap-2">
            <div className="flex min-h-9 min-w-0 items-center gap-2.5 px-1">
              <IconChip icon={Icon} size="xs" />
              <b className="truncate text-[15px] font-[650]">{group.name}</b>
              {group.project && (
                <small className="truncate text-[13px] text-ink-3">
                  {KIND_LABEL[group.project.kind]}
                  {group.project.exclusive && " · exclusive"}
                </small>
              )}
              <GroupMachines group={group} machines={machines} />
            </div>
            <div className="flex flex-col gap-2">
              {group.tasks.map((item) => (
                <TreeTask
                  key={item.task.id}
                  item={item}
                  machine={remoteMachineOf(item.task, machines)}
                  now={now}
                />
              ))}
            </div>
          </div>
        );
      })}
      {groups.idle.length > 0 && (
        <div className="flex min-h-11 items-center gap-2.5 px-1 text-sm text-ink-3">
          <IconChip icon={PROJECT_ICON.other} size="xs" />
          <span className="truncate">
            {groups.idle.map((p, i) => (
              <Fragment key={p.id}>
                {i > 0 && ", "}
                <ProjectName project={p} />
              </Fragment>
            ))}
            {" · idle"}
          </span>
        </div>
      )}
    </div>
  );
}

/** The computers working on a project as badges, only when one is a paired machine. */
function GroupMachines({ group, machines }: { group: LiveProject; machines: readonly Machine[] }) {
  const list = group.machines.map((m) => machineById(m.id, machines));
  if (!list.some(isPaired)) return null;
  return (
    <span className="ml-auto flex flex-none items-center gap-1">
      {list.map((m) => (
        <MachineBadge key={m.id} machine={m} />
      ))}
    </span>
  );
}

function TreeTask({ item, machine, now }: { item: LiveTask; machine: Machine | null; now: Date }) {
  const { task, tone } = item;
  const waiting = queuedWaitLine(task, machine, now);
  const { done, total } = stepProgress(task);
  const finished = !showsStepLines(task);
  const summary = finished ? summaryLine(task) : "";
  const sub = summary || taskSubline(task, now, finished ? null : waiting);
  const wraps = waiting !== null && sub === waiting;
  const lines = !finished && stepLineCount(task) > 0;
  const avatars = [
    ...(item.coordinator ? [item.coordinator] : []),
    ...item.agents.filter((a) => a.status !== "done"),
  ];
  const jobs = item.fleet.filter((j) => !fleetFinished(j));
  const faces = avatars.length + jobs.length;
  return (
    <Link
      to={taskPanelTo(task.id)}
      preventScrollReset
      className={cn(
        "relative grid min-h-[68px] grid-cols-[40px_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2.5 rounded-lg bg-surface py-3 pr-3.5 pl-3 shadow-md [grid-template-areas:'ring_main_end'_'._lines_lines']",
        "transition-shadow duration-(--dur-2) hover:shadow-lg",
        ROW_TONE[tone],
      )}
    >
      <ProgressRing
        className="[grid-area:ring]"
        value={finished ? 1 : total ? done / total : 0}
        color={finished ? "var(--green)" : task.status === "paused" ? "var(--ink-3)" : undefined}
        label={finished ? `${total || 1}/${total || 1}` : `${done}/${total}`}
        title={`${done} of ${total} steps done`}
      />
      <span className="flex min-w-0 flex-col gap-[3px] [grid-area:main]">
        <span className="line-clamp-2 text-[15px] leading-[1.35] font-semibold tracking-[-0.01em] text-pretty">
          <TaskRef task={task} className="mr-1.5" />
          <TaskTitle task={task} />
        </span>
        <span
          className={cn(
            "flex min-w-0 items-center gap-1.5 text-[13px] text-ink-2 [--icon:14px]",
            wraps && "max-lg:items-start",
          )}
        >
          <span className="flex h-[1lh] flex-none items-center">
            {tone === "needs" ? <AttentionMark /> : <StatusDot status={task.status} />}
          </span>
          <span className={cn("truncate", wraps && "max-lg:whitespace-normal max-lg:text-balance")}>
            {summary ? (
              <Markdown inline noLinks>
                {sub}
              </Markdown>
            ) : (
              <LinkedText text={sub} />
            )}
          </span>
          {isScriptOnly(task) ? (
            <ScriptsTag task={task} />
          ) : (
            machine && <MachineBadge machine={machine} className="flex-none" />
          )}
        </span>
        <Slot name="task.notice" task={task} compact />
        {waiting && <ResumeNowButton task={task} machine={machine} className="mt-1.5 self-start" />}
      </span>
      <span className="flex flex-col items-end gap-1.5 self-start pt-px [grid-area:end]">
        <TaskTime task={task} now={now} compact />
        {(faces > 0 || item.coordinator?.context || task.startedAt) && (
          <span className="flex items-center gap-1.5">
            <ContextChip context={item.coordinator?.context} />
            {faces > 0 && (
              <span className="inline-flex items-center [&>*+*]:-ml-1">
                {avatars.map((a) => (
                  <AgentAvatar key={a.id} agent={a} size="sm" />
                ))}
                {jobs.map((j) => {
                  const label = `${j.id} · ${j.title} · ${fleetStateLine(j)}`;
                  return (
                    <IntegrationIcon
                      key={j.id}
                      integrationId={j.integration}
                      size="sm"
                      live={j.state === "doing"}
                      alt={label}
                      title={label}
                    />
                  );
                })}
              </span>
            )}
            {/* negative margins: the 32px button (44px hit area) keeps the row as tall as the avatars */}
            <TaskChatButton task={task} className="-my-1.5 -mr-2" />
          </span>
        )}
        <Slot name="task.badge" task={task} />
      </span>
      {lines && <StepLines steps={taskStepLines(task, now)} className="[grid-area:lines]" />}
    </Link>
  );
}
