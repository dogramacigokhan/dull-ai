import { taskMachine } from "@shared/folders";
import { isScriptOnly, scriptOnlyText } from "@shared/params";
import type { AgentInfo, Attachment, Machine, ModelOption, Project, Routine, Task } from "@shared/types";
import { ListChecks, Sparkles, SquareTerminal } from "lucide-react";
import { useId, useMemo, useState, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router";
import { AgentAvatar } from "@/components/AgentAvatar";
import { ChatScreen } from "@/components/chat/ChatScreen";
import { Composer } from "@/components/Composer";
import { EmptyState } from "@/components/EmptyState";
import { IconChip } from "@/components/IconChip";
import { NeedsTray } from "@/components/NeedsTray";
import { ScheduleStrip } from "@/components/ScheduleStrip";
import { ScriptSheet, type ScriptPick } from "@/components/ScriptSheet";
import { taskStepLines } from "@/components/steps";
import { TaskBubble } from "@/components/TaskBubble";
import { LinkedText } from "@/components/TaskRef";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { AsleepRow, PausedRow, useReadMarks } from "@/features/messages";
import { MigrationStrip } from "@/features/migrate";
import { HeldStrip } from "@/components/HeldStrip";
import { Slot } from "@/ext";
import { errorMessage } from "@/lib/api";
import { clock, dayStart, durationBetween } from "@/lib/format";
import { machineById, machinesOf, remoteMachineOf } from "@/lib/machines";
import { routinePickPath } from "@/lib/nav";
import { useAppState, useMachines } from "@/lib/state";
import { hasDescription, isLive, isPlainPause, trayItems } from "@/lib/tasks";
import { DESKTOP, useMediaQuery } from "@/lib/useMediaQuery";
import { useNow } from "@/lib/useNow";
import { usePref } from "@/lib/usePref";
import { AgentsToggle } from "./AgentsToggle";
import { useSendMessage, useTaskFeed } from "./api";
import { foldActivity, withDays } from "./model";
import { LiveRow, RunFeed, type FeedContext } from "./RunFeed";
import { RunRail } from "./RunRail";
import { StepsPeek, StepsStrip } from "./StepsStrip";
import { FrameHeader, TaskHeader } from "./TaskHeader";

const isBool = (v: unknown): v is boolean => typeof v === "boolean";

/**
 * /messages/task:<id>: a task's chat with its coordinator (PRODUCT §4 Run; mock run.html): header, steps (phones: a
 * strip under the header; desktop: a bar in it), the conversation (task, activity feed, streaming text, Now row; newest
 * at the bottom), the Needs-you tray + composer docked at the bottom. Desktop: the agents panel over the right side,
 * toggled from the header (closed until the owner opens it, then open in every chat until closed). Marks the
 * conversation read while it is open and visible; `?seq=N` (a search hit) opens at that row.
 */
export function TaskChat({ taskId }: { taskId: string }) {
  // narrow slices: structural sharing keeps them identical across unrelated live updates
  const state = useAppState((s) => {
    const task = s.tasks.find((t) => t.id === taskId);
    return {
      task,
      project: task && s.projects.find((p) => p.id === task.projectId),
      machine: task ? remoteMachineOf(task, machinesOf(s)) : null,
      machines: machinesOf(s),
      routine: task?.routine ? s.routines.find((r) => r.id === task.routine?.routineId) : undefined,
      agents: s.agents.filter((a) => a.taskId === taskId),
      models: s.models,
      unread: s.conversations.find((c) => c.agentId === `task:${taskId}`)?.unread ?? 0,
    };
  });
  useReadMarks(`task:${taskId}`, state.data?.unread ?? 0);

  if (state.isPending)
    return (
      <TaskFrame>
        <ChatSkeleton />
      </TaskFrame>
    );
  if (state.isError)
    return (
      <TaskFrame title="Task">
        <EmptyState
          icon={ListChecks}
          tone="red"
          title="Couldn't load the task"
          className="my-auto"
          action={<Button onClick={() => void state.refetch()}>Retry</Button>}
        >
          {errorMessage(state.error)}
        </EmptyState>
      </TaskFrame>
    );

  const { task, unread: _unread, ...rest } = state.data;
  if (!task)
    return (
      <TaskFrame title="Task">
        <EmptyState
          icon={ListChecks}
          title="Task not found"
          className="my-auto"
          action={
            <Button asChild>
              <Link to="/tasks">All tasks</Link>
            </Button>
          }
        >
          It may have been deleted.
        </EmptyState>
      </TaskFrame>
    );
  return <TaskChatScreen task={task} {...rest} />;
}

function TaskChatScreen({
  task,
  project,
  machine,
  machines,
  routine,
  agents,
  models,
}: {
  task: Task;
  project: Project | undefined;
  /** The task's machine when it runs off this PC. */
  machine: Machine | null;
  /** All computers (This PC first). */
  machines: Machine[];
  routine: Routine | undefined;
  /** This task's agents. */
  agents: AgentInfo[];
  models: ModelOption[];
}) {
  const now = useNow();
  const desktop = useMediaQuery(DESKTOP);
  const [agentsOpen, setAgentsOpen] = usePref("run.agents-open", false, isBool);
  const agentsId = useId();
  const [script, setScript] = useState<ScriptPick | null>(null);
  const [params] = useSearchParams();
  const send = useSendMessage(task.id);
  const { routine: snapshot, steps, startedAt } = task;
  const lines = useMemo(() => taskStepLines({ routine: snapshot, steps }, now), [snapshot, steps, now]);
  // stable unless something the rows show changes (rows are memoized; see FeedContext)
  const ctx = useMemo<FeedContext>(
    () => ({
      taskId: task.id,
      suggestions: task.suggestions,
      agents,
      models,
      routine,
      lines,
      pendingIds: task.pending.map((p) => p.id),
      queued: task.queuedInputs,
      unanswered: task.unanswered,
      now,
      onScript: setScript,
    }),
    [
      task.id,
      task.suggestions,
      task.pending,
      task.queuedInputs,
      task.unanswered,
      agents,
      models,
      routine,
      lines,
      now,
    ],
  );
  const feed = useTaskFeed(task.id);
  // day rows: "Today" only changes at midnight
  const day = dayStart(now);
  // the description and its files (either may be empty)
  const described = hasDescription(task);
  const { description, attachments } = task;
  const askedAt = startedAt ?? task.createdAt;
  // the agents' rows between two messages fold into activity groups (owner, d-0081)
  const items = useMemo(
    () =>
      feed.data
        ? foldActivity(
            withDays(
              described
                ? [
                    { kind: "task", key: `task:${task.id}`, at: askedAt, text: description, attachments },
                    ...feed.data,
                  ]
                : feed.data,
              new Date(day),
              startedAt,
            ),
          )
        : [],
    [feed.data, day, startedAt, described, description, attachments, task.id, askedAt],
  );

  const scripts = isScriptOnly(task);
  const coordinator = agents.find((a) => a.id === `task:${task.id}`);
  const asleep = !scripts && (coordinator ? coordinator.status === "asleep" : task.pending.length === 0);
  const asleepSince = coordinator?.status === "asleep" ? coordinator.statusSince : undefined;
  // a plain pause or the owner's Pause ends the conversation with its own line (Send "Continue"), not a tray card
  const ownerPaused = task.status === "paused" && task.pausedFor === "owner" && task.pending.length === 0;
  const paused = !scripts && (isPlainPause(task) || ownerPaused);

  const onScript = (stepId: string) => setScript({ stepId });
  const draft = task.status === "draft";
  const hasSteps = !draft && lines.length > 0;
  const header = (
    <TaskHeader
      task={task}
      project={project}
      machine={machine}
      machines={machines}
      coordinator={coordinator}
      now={now}
      steps={desktop && hasSteps && <StepsPeek task={task} lines={lines} onScript={onScript} />}
      agentsToggle={
        desktop &&
        !draft && (
          <AgentsToggle
            task={task}
            agents={agents}
            open={agentsOpen}
            controls={agentsId}
            onToggle={() => setAgentsOpen(!agentsOpen)}
          />
        )
      }
    />
  );
  if (draft)
    return (
      <ChatScreen label={`Task: ${task.title}`} header={header} count={described ? 1 : 0}>
        {described && (
          <TaskBubble
            text={description}
            attachments={attachments}
            className="max-w-[86%]"
            footer={
              <>
                You · <span className="num">{clock(task.createdAt)}</span>
              </>
            }
          />
        )}
        <EmptyState
          icon={Sparkles}
          title="Not started yet"
          className="my-auto"
          action={
            <Button variant="primary" asChild>
              <Link to={routinePickPath(task.id)}>Pick a routine</Link>
            </Button>
          }
        >
          Pick a routine and start the coordinator.
        </EmptyState>
      </ChatScreen>
    );

  return (
    <ChatScreen
      label={`Chat: ${task.title}`}
      header={header}
      strip={!desktop && hasSteps && <StepsStrip task={task} lines={lines} onScript={onScript} />}
      dock={
        <>
          <ScheduleStrip task={task} now={now} />
          <HeldStrip task={task} now={now} />
          {task.migration && <MigrationStrip task={task} machines={machines} now={now} />}
          <Slot name="task.notice" task={task} />
          <NeedsTray
            items={trayItems(task).filter((i) => !paused || i.kind !== "paused")}
            agents={agents}
            now={now}
          />
          <TaskComposer
            task={task}
            asleep={asleep}
            sending={send.isPending}
            onSend={(text, attachments) => send.mutateAsync({ text, attachments })}
          />
        </>
      }
      aside={desktop && <RunRail task={task} agents={agents} models={models} lines={lines} now={now} />}
      asideId={agentsId}
      asideLabel="Agents and summary"
      asideOpen={agentsOpen}
      onAsideClose={() => setAgentsOpen(false)}
      count={items.length + (paused ? 1 : 0)}
    >
      <div className="mt-auto flex flex-col">
        {feed.isPending ? (
          <FeedSkeleton />
        ) : feed.isError ? (
          <EmptyState
            icon={ListChecks}
            tone="red"
            title="Couldn't load the activity"
            action={<Button onClick={() => void feed.refetch()}>Retry</Button>}
          >
            {errorMessage(feed.error)}
          </EmptyState>
        ) : (
          <RunFeed items={items} ctx={ctx} jumpTo={params.get("seq")} />
        )}
        <LiveRow ctx={ctx} />
        {task.now && <NowRow task={task} agents={agents} />}
        {(asleepSince || paused) && (
          <div className="mt-3 flex flex-col gap-3">
            {asleepSince && <AsleepRow since={asleepSince} now={now} />}
            {paused && (
              <PausedRow
                sending={send.isPending}
                onContinue={() => send.mutate({ text: "Continue" })}
                text={ownerPaused ? <b className="font-semibold text-ink-2">Paused by you</b> : undefined}
              />
            )}
          </div>
        )}
      </div>
      <ScriptSheet task={task} lines={lines} pick={script} onClose={() => setScript(null)} />
    </ChatScreen>
  );
}

/** Loading / error / not found: the same screen with just a back link. */
function TaskFrame({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <ChatScreen label="Task" count={0} header={<FrameHeader title={title} />}>
      {children}
    </ChatScreen>
  );
}

/**
 * The last row while the task works: who is doing what, for how long (typing-indicator style). A build no agent touched
 * (isScriptOnly): a terminal in place of the avatars and "Scripts on Mac · no agent" in place of the agent's name.
 */
function NowRow({ task, agents }: { task: Task; agents: AgentInfo[] }) {
  const now = useNow(1000);
  const machines = useMachines();
  const current = task.now!;
  const agent = agents.find((a) => a.id === current.agentId);
  const coordinator = agents.find((a) => a.id === `task:${task.id}`);
  const sub = agent && agent.role === "subagent" ? agent : null;
  const scripts = isScriptOnly(task) && scriptOnlyText(machineById(taskMachine(task), machines).name);
  return (
    <div className="mt-1.5 flex min-h-12 min-w-0 items-center gap-3 rounded-full bg-[linear-gradient(90deg,var(--accent-soft),transparent_85%)] py-1.5 pr-4 pl-2.5 text-[14px] text-ink-2">
      <span className="flex flex-none">
        {scripts ? (
          <IconChip icon={SquareTerminal} size="xs" className="size-[22px] rounded-full [--icon:12px]" />
        ) : (
          <>
            <AgentAvatar
              size="sm"
              ring="var(--bg)"
              agent={coordinator ?? { role: "coordinator", name: "Coordinator", status: "working" }}
            />
            {sub && <AgentAvatar size="sm" ring="var(--bg)" agent={sub} className="-ml-1.5" />}
          </>
        )}
      </span>
      <span className="flex flex-none items-center gap-[3px]" aria-hidden>
        {[0, 1, 2].map((i) => (
          <i
            key={i}
            style={{ animationDelay: `${i * 180}ms` }}
            className="size-[5px] rounded-full bg-accent motion-safe:animate-pulse"
          />
        ))}
      </span>
      <span aria-live="polite" className="min-w-0 flex-1 truncate">
        <b className="font-semibold text-ink">{scripts || (agent?.name ?? "Coordinator")}</b>
        {scripts ? " · " : " "}
        <LinkedText text={current.text} />
      </span>
      <span className="flex-none font-mono text-[12.5px] font-medium text-accent-ink">
        {durationBetween(current.since, now)}
      </span>
    </div>
  );
}

function TaskComposer({
  task,
  asleep,
  sending,
  onSend,
}: {
  task: Task;
  /** The coordinator's process is closed: a message wakes it up. */
  asleep: boolean;
  sending: boolean;
  onSend: (text: string, attachments: Attachment[]) => Promise<unknown>;
}) {
  const scripts = isScriptOnly(task);
  // the label names it fully; the placeholder stays one line on a phone
  const [label, placeholder] = scripts
    ? [
        isLive(task)
          ? "Ask an agent (opens one when the scripts end; uses tokens)"
          : "Ask an agent (opens one; uses tokens)",
        "Ask an agent · uses tokens",
      ]
    : task.status === "queued"
      ? ["Message (delivered when it starts)", "Message · delivered when it starts"]
      : task.status === "done"
        ? ["Message the coordinator (reopens the task)", "Message · reopens the task"]
        : task.status === "paused"
          ? ["Message the coordinator (resumes the task)", "Message · resumes the task"]
          : ["Message the coordinator", asleep ? "Message · wakes it up" : undefined];
  return (
    <Composer
      label={label}
      placeholder={placeholder}
      pending={sending}
      draftKey={`task:${task.id}`}
      onSend={onSend}
    />
  );
}

function FeedSkeleton() {
  return (
    <div className="flex flex-col gap-3 px-2.5 py-2" aria-busy="true">
      {[0, 1, 2].map((i) => (
        <div key={i} className="flex items-center gap-3">
          <Skeleton className="size-7 rounded-[9px]" />
          <Skeleton className="h-3.5 flex-1" />
        </div>
      ))}
    </div>
  );
}

function ChatSkeleton() {
  return (
    <div className="mt-auto flex flex-col gap-6" aria-busy="true">
      <Skeleton className="h-12 w-2/3 self-end rounded-[20px]" />
      <Skeleton className="h-24 w-full rounded-lg" />
      <FeedSkeleton />
    </div>
  );
}
