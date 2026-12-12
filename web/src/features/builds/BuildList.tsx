import { usualBuildMs } from "@shared/params";
import type { Machine, Routine, Task } from "@shared/types";
import {
  CircleCheck,
  CircleSlash,
  CircleX,
  Clock,
  Download,
  Link2,
  Sparkles,
  Square,
  type LucideIcon,
} from "lucide-react";
import type { ReactNode } from "react";
import { Link } from "react-router";
import { toast } from "sonner";
import { Card } from "@/components/Card";
import { Section } from "@/components/Section";
import { StatusDot } from "@/components/StatusDot";
import { TaskStatusPill } from "@/components/StatusPill";
import { TaskTitle } from "@/components/TaskTitle";
import { StepLines } from "@/components/StepLines";
import { taskStepLines } from "@/components/steps";
import type { Tone } from "@/components/status";
import { Button } from "@/components/ui/button";
import { taskChatPath } from "@/features/messages";
import { capitalize, clock, dayClock, duration, durationBetween, until } from "@/lib/format";
import { waitingFor } from "@/lib/machines";
import { atLabel } from "@/lib/schedule";
import { useCancelWaiting, useStartNow, useStopTask } from "@/lib/taskActions";
import { writePref } from "@/lib/usePref";
import { useAskAgent } from "./api";
import {
  againCommits,
  againValues,
  buildState,
  buildWhat,
  commitPrefKey,
  failedStepTitle,
  failureText,
  launcherId,
  paramsPrefKey,
  type BuildState,
} from "./model";

/** A build routine's builds (newest first, the last 10): what each one is doing and what can be done about it. */
export function BuildList({
  routine,
  builds,
  tasks,
  machine,
  now,
}: {
  routine: Routine;
  builds: Task[];
  /** Every task (the ones a build waits for, usual durations). */
  tasks: readonly Task[];
  machine: Machine;
  now: Date;
}) {
  return (
    <Section
      id={`builds-h-${routine.id}`}
      title="Builds"
      count={builds.length || undefined}
      action={builds.length > 1 ? <span className="text-sm text-ink-3">newest first</span> : undefined}
    >
      <Card flush>
        {builds.length ? (
          builds.map((t) => (
            <BuildRow key={t.id} task={t} routine={routine} tasks={tasks} machine={machine} now={now} />
          ))
        ) : (
          <p className="px-4 py-5 text-sm text-ink-3">No builds yet. The launcher starts one.</p>
        )}
      </Card>
    </Section>
  );
}

const PILL: Record<
  Exclude<BuildState, "building" | "queued">,
  { tone: Tone; icon: LucideIcon; label: string }
> = {
  after: { tone: "amber", icon: Link2, label: "After a task" },
  scheduled: { tone: "neutral", icon: Clock, label: "Scheduled" },
  ready: { tone: "green", icon: CircleCheck, label: "Ready" },
  failed: { tone: "red", icon: CircleX, label: "Failed" },
  cancelled: { tone: "neutral", icon: CircleSlash, label: "Cancelled" },
  stopped: { tone: "neutral", icon: Square, label: "Stopped" },
};

function Pill({ tone, icon: Icon, children }: { tone: Tone; icon?: LucideIcon; children: ReactNode }) {
  return (
    <span
      data-tone={tone}
      className="inline-flex h-6 flex-none items-center gap-1.5 rounded-full bg-[color-mix(in_oklab,var(--tone)_15%,transparent)] pr-2.5 pl-2 text-xs leading-none font-semibold whitespace-nowrap text-tone-ink [--icon:13px]"
    >
      {Icon ? <Icon aria-hidden /> : <StatusDot tone={tone} live className="size-1.5" />}
      {children}
    </span>
  );
}

function BuildRow({
  task,
  routine,
  tasks,
  machine,
  now,
}: {
  task: Task;
  routine: Routine;
  tasks: readonly Task[];
  machine: Machine;
  now: Date;
}) {
  const state = buildState(task);
  const params = routine.params ?? [];
  const what = buildWhat(params, task.params ?? {}, task.pinnedCommits);
  const commit = task.result?.commit?.slice(0, 7) ?? what.commit;
  const waitsFor = task.startAfter ? tasks.find((t) => t.id === task.startAfter) : undefined;
  const toggles = what.toggles.map((t) => `${t} on`);
  const fail = state === "failed" ? failureText(task.error) : null;

  const pill =
    state === "building" ? (
      task.status === "running" && task.pending.length === 0 ? (
        <Pill tone="accent">Building</Pill>
      ) : (
        <TaskStatusPill task={task} />
      )
    ) : state === "queued" ? (
      <TaskStatusPill task={task}>
        {waitingFor(machine) ? `Waiting for ${machine.name}` : "Queued"}
      </TaskStatusPill>
    ) : (
      <Pill tone={PILL[state].tone} icon={PILL[state].icon}>
        {state === "scheduled" && task.startAt
          ? capitalize(atLabel(new Date(task.startAt), now))
          : PILL[state].label}
      </Pill>
    );

  const sub = ((): (string | ReactNode)[] => {
    const ended = task.finishedAt ?? task.updatedAt;
    switch (state) {
      case "building": {
        const usual = usualBuildMs(tasks, routine, task.params ?? {});
        return [
          task.startedAt && `Started ${dayClock(task.startedAt, now)}`,
          task.startedAt && usual !== null && `ready ~${clock(Date.parse(task.startedAt) + usual)}`,
          ...toggles,
        ];
      }
      case "after":
        return [
          <>
            After &quot;{waitsFor ? <TaskTitle task={waitsFor} /> : "another task"}&quot;
            {waitsFor?.etaAt && ` (done ~${clock(waitsFor.etaAt)})`}
          </>,
        ];
      case "scheduled":
        return [
          task.build?.by === "agent" ? "Scheduled by an agent" : "Scheduled",
          task.startAt && until(task.startAt, now),
        ];
      case "queued":
        return [`Queued ${dayClock(task.createdAt, now)}`];
      case "ready":
        return [
          task.result?.summary && <span className="num text-ink-2">{task.result.summary}</span>,
          dayClock(ended, now),
          task.startedAt && task.finishedAt && durationBetween(task.startedAt, task.finishedAt),
          ...toggles,
        ];
      case "failed": {
        const step = failedStepTitle(task);
        const took = task.startedAt ? duration(Date.parse(ended) - Date.parse(task.startedAt)) : null;
        return [dayClock(ended, now), took && `failed after ${took}${step ? ` in ${step}` : ""}`];
      }
      case "cancelled":
      case "stopped":
        return [dayClock(ended, now), task.lastText.split("\n")[0]];
    }
  })().filter(Boolean);

  return (
    <div className="relative flex flex-col gap-2.5 px-4 py-3.5 [&+&]:before:absolute [&+&]:before:top-0 [&+&]:before:right-0 [&+&]:before:left-4 [&+&]:before:h-px [&+&]:before:bg-hairline [&+&]:before:content-['']">
      <Link
        to={taskChatPath(task.id)}
        className="-m-1.5 flex flex-col gap-2.5 rounded-sm p-1.5 transition-colors duration-(--dur-1) hover:bg-fill"
      >
        <span className="flex items-start gap-3">
          {pill}
          <span className="flex min-w-0 flex-1 flex-col gap-[3px]">
            <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[14px] font-[620]">
              {what.choices || routine.name}
              {what.branch && (
                <span className="font-mono text-[12.5px] font-medium text-ink-2">
                  {commit ? `${what.branch} @ ${commit}` : what.branch}
                </span>
              )}
            </span>
            {sub.length > 0 && (
              <span className="flex flex-wrap gap-x-2.5 gap-y-0.5 text-[12.5px] text-ink-3">
                {sub.map((s, i) => (
                  <span key={i} className="min-w-0">
                    {s}
                  </span>
                ))}
              </span>
            )}
          </span>
        </span>
        {state === "building" && task.routine && (
          <StepLines steps={taskStepLines(task, now)} className="max-w-[420px]" />
        )}
        {fail && (fail.first || fail.rest) && (
          <span className="line-clamp-4 rounded-xs bg-[color-mix(in_oklab,var(--red)_10%,transparent)] px-2.5 py-2 text-[12.5px] leading-[1.45] text-ink">
            {fail.first && (
              <code className="font-mono text-[12px] font-medium break-words text-red-ink">{fail.first}</code>
            )}
            {fail.rest && ` ${fail.rest}`}
          </span>
        )}
      </Link>
      <BuildActions task={task} routine={routine} state={state} />
    </div>
  );
}

function BuildActions({ task, routine, state }: { task: Task; routine: Routine; state: BuildState }) {
  const again = () => {
    writePref(paramsPrefKey(routine.id), againValues(routine, task));
    writePref(commitPrefKey(routine.id), againCommits(routine, task));
    document.getElementById(launcherId(routine.id))?.scrollIntoView({ behavior: "smooth", block: "start" });
    toast("Same choices filled in the launcher");
  };
  const againButton = (
    <Button size="sm" onClick={again}>
      Build again
    </Button>
  );
  const open = (label: string) => (
    <Button size="sm" asChild>
      <Link to={taskChatPath(task.id)}>{label}</Link>
    </Button>
  );

  let actions: ReactNode;
  switch (state) {
    case "building":
      actions = (
        <>
          {open("Open")}
          <StopButton taskId={task.id} />
        </>
      );
      break;
    case "after":
    case "scheduled":
      actions = <WaitingButtons taskId={task.id} startNow />;
      break;
    case "queued":
      actions = <WaitingButtons taskId={task.id} />;
      break;
    case "ready":
      actions = (
        <>
          {task.result?.url && (
            <Button size="sm" variant="primary" asChild>
              <a href={task.result.url} target="_blank" rel="noreferrer">
                <Download aria-hidden />
                Install
              </a>
            </Button>
          )}
          {againButton}
        </>
      );
      break;
    case "failed":
      actions = (
        <>
          {open("Log")}
          {againButton}
          <AskAgentButton taskId={task.id} />
        </>
      );
      break;
    case "cancelled":
    case "stopped":
      actions = againButton;
      break;
  }
  return <div className="flex flex-wrap gap-2">{actions}</div>;
}

function StopButton({ taskId }: { taskId: string }) {
  const stop = useStopTask(taskId);
  return (
    <Button size="sm" variant="ghost" disabled={stop.isPending} onClick={() => stop.mutate(false)}>
      Stop
    </Button>
  );
}

function WaitingButtons({ taskId, startNow }: { taskId: string; startNow?: boolean }) {
  const start = useStartNow(taskId);
  const cancel = useCancelWaiting(taskId);
  const busy = start.isPending || cancel.isPending;
  return (
    <>
      {startNow && (
        <Button size="sm" disabled={busy} onClick={() => start.mutate()}>
          Start now
        </Button>
      )}
      <Button size="sm" variant="ghost" disabled={busy} onClick={() => cancel.mutate()}>
        Cancel
      </Button>
    </>
  );
}

/** Opens a coordinator on the failed build (a message to the task): the one action here that uses tokens. */
function AskAgentButton({ taskId }: { taskId: string }) {
  const ask = useAskAgent(taskId);
  return (
    <Button
      size="sm"
      variant="ghost"
      disabled={ask.isPending || ask.isSuccess}
      onClick={() => ask.mutate()}
      title="An agent opens on this build to look into the failure"
    >
      <Sparkles aria-hidden />
      Ask an agent
      <span className="font-normal text-ink-3">· uses tokens</span>
    </Button>
  );
}
