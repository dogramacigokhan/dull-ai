import { isScriptOnly } from "@shared/params";
import type { AgentInfo, Task } from "@shared/types";
import {
  ArrowRight,
  ArrowRightLeft,
  ChevronDown,
  Ellipsis,
  MessageCircle,
  RefreshCw,
  ScrollText,
  SquareTerminal,
  TriangleAlert,
} from "lucide-react";
import { useState, type ReactNode } from "react";
import { Link } from "react-router";
import { AgentAvatar } from "@/components/AgentAvatar";
import { ContextChip } from "@/components/ContextChip";
import { EmptyState } from "@/components/EmptyState";
import { IntegrationBlock } from "@/components/IntegrationBlock";
import { projectBeside } from "@/components/labels";
import { MachineBadge } from "@/components/MachineBadge";
import { Markdown } from "@/components/Markdown";
import { NeedsTray } from "@/components/NeedsTray";
import { ProjectName } from "@/components/ProjectName";
import { ResponsivePanel } from "@/components/ResponsivePanel";
import { ScheduleStrip } from "@/components/ScheduleStrip";
import { ScriptSheet, type ScriptPick } from "@/components/ScriptSheet";
import { ScriptsTag } from "@/components/ScriptsTag";
import { Segmented } from "@/components/Segmented";
import { TaskStatusPill } from "@/components/StatusPill";
import { statusInfo } from "@/components/status";
import { CurrentStepText } from "@/components/CurrentStep";
import {
  currentLines,
  currentText,
  findLine,
  stageTotal,
  taskStepLines,
  type StepLine,
} from "@/components/steps";
import { RefreshStepsButton } from "@/components/RefreshStepsButton";
import { StepsTracker } from "@/components/StepsTracker";
import { TaskDescription } from "@/components/TaskDescription";
import { TaskControlItems } from "@/components/TaskControlItems";
import { TaskRef } from "@/components/TaskRef";
import { TaskTime } from "@/components/TaskTime";
import { TaskTitle } from "@/components/TaskTitle";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { taskChatPath } from "@/features/messages";
import { MigrateMenuItems, MigrateSheet, MigrationStrip } from "@/features/migrate";
import { TaskOrigin } from "@/features/schedules";
import { HeldStrip } from "@/components/HeldStrip";
import { Slot } from "@/ext";
import { ago, clock, durationBetween, until } from "@/lib/format";
import { canResumeNow, heldNote, queuedWaitLine } from "@/lib/planLimit";
import { integrationWork, integrationWorkTitle } from "@/lib/integrations";
import { remoteMachineOf } from "@/lib/machines";
import { migrateItem } from "@/lib/migration";
import { scheduleNote } from "@/lib/schedule";
import { modelLabel } from "@/lib/models";
import { useAppState, useIntegrations, useMachines, useTaskTitle } from "@/lib/state";
import { useAskSummary } from "@/lib/taskActions";
import { hasIntegrationWork, isLive, trayItems } from "@/lib/tasks";
import { useTaskControls } from "@/lib/useTaskControls";
import { cn } from "@/lib/utils";
import { ActivityTab } from "./ActivityTab";

type Tab = "overview" | "agents" | "activity";

/** Menus inside the panel must sit above it (the panel is z-60). */
const ABOVE_PANEL = "z-70";

/**
 * The task panel (?task=<id> on any page but /new, TaskPanelHost): side panel on desktop, sheet on phones. The
 * Needs-you tray (all the task waits on, answerable in place), the task's description and a migration's strip on top;
 * Overview (the steps tracker, then the latest report + ETA, ask for a fresh one or summarize from the log, then the
 * integration block), Agents, Activity; footer Open chat, migrate, ⋯ task controls (TaskControlItems).
 */
export function TaskPanel({
  task,
  now,
  onClose,
}: {
  task: Task | undefined;
  now: Date;
  onClose: () => void;
}) {
  return (
    <ResponsivePanel
      open={Boolean(task)}
      onOpenChange={(open) => !open && onClose()}
      variant="side"
      tall
      title={
        task ? (
          <>
            <TaskRef task={task} plain className="mr-2" />
            <TaskTitle task={task} />
          </>
        ) : (
          ""
        )
      }
      sub={task && <PanelSub task={task} now={now} />}
      footer={task && <PanelFooter task={task} />}
    >
      {task && <PanelTabs key={task.id} task={task} now={now} />}
    </ResponsivePanel>
  );
}

function PanelSub({ task, now }: { task: Task; now: Date }) {
  const project = projectBeside(
    task,
    useAppState((s) => s.projects.find((p) => p.id === task.projectId)).data,
  );
  const machine = remoteMachineOf(task, useMachines());
  const waiting = queuedWaitLine(task, machine, now);
  const schedule = scheduleNote(task, useTaskTitle(task.startAfter)?.title, now);
  // the HeldStrip under it says the whole line
  const held = canResumeNow(task, machine) ? heldNote(task, machine, now) : null;
  const routine = task.routine;
  const lines = taskStepLines(task, now);
  const top = lines.find((l) => l.state === "now" || l.state === "wait");
  const current = currentText(currentLines(lines));
  return (
    <span className="flex flex-col gap-2">
      <span className="flex min-w-0 items-center gap-2">
        <span className="truncate">
          {project && <ProjectName project={project} />}
          {project && routine && " · "}
          {routine &&
            `${routine.name}${routine.baseVersion ? ` v${routine.baseVersion}` : ""}${routine.modified ? " (edited)" : ""}`}
        </span>
        {machine && <MachineBadge machine={machine} />}
        <TaskOrigin task={task} className="min-w-0" />
        <Slot name="task.controls" task={task} />
      </span>
      <span className="flex flex-wrap items-center gap-3">
        <TaskStatusPill task={task}>
          {schedule ? schedule.short : (held?.short ?? waiting ?? undefined)}
        </TaskStatusPill>
        {top && current && (
          <span className="min-w-0 truncate text-[13px] text-ink-2">
            {top.n !== null && (
              <b className="num font-semibold text-ink">{`${top.n}/${stageTotal(lines)}`}</b>
            )}{" "}
            {/* the stage's own number says it already; nested ("2.4") and parallel ("2a + 2b") steps add theirs */}
            <CurrentStepText text={current} num={current.num !== String(top.n)} />
          </span>
        )}
        <TaskTime task={task} now={now} />
      </span>
    </span>
  );
}

function PanelTabs({ task, now }: { task: Task; now: Date }) {
  const [tab, setTab] = useState<Tab>("overview");
  const [script, setScript] = useState<ScriptPick | null>(null);
  const machines = useMachines();
  const lines = taskStepLines(task, now);
  const agents = useAppState((s) => s.agents.filter((a) => a.taskId === task.id)).data ?? [];
  const agentCount = isScriptOnly(task) ? 0 : agents.length;
  return (
    <div className="flex flex-col gap-5">
      <NeedsTray items={trayItems(task)} agents={agents} now={now} />
      <TaskDescription task={task} />
      <MigrationStrip task={task} machines={machines} now={now} />
      <Slot name="task.notice" task={task} />
      <ScheduleStrip task={task} now={now} />
      <HeldStrip task={task} now={now} />
      <Segmented
        block
        label="Task details"
        value={tab}
        onChange={setTab}
        options={[
          { value: "overview", label: "Overview" },
          { value: "agents", label: agentCount ? `Agents ${agentCount}` : "Agents" },
          { value: "activity", label: "Activity" },
        ]}
      />
      {tab === "overview" && (
        <OverviewTab task={task} lines={lines} now={now} onScript={(stepId) => setScript({ stepId })} />
      )}
      {tab === "agents" && <AgentsTab task={task} now={now} />}
      {tab === "activity" && <ActivityTab task={task} lines={lines} onScript={setScript} />}
      <ScriptSheet task={task} lines={lines} pick={script} onClose={() => setScript(null)} />
    </div>
  );
}

// ---------- Overview ----------

/**
 * The task chat's steps tracker, compact (nested routines as collapsible groups, diversions and reports behind a tap)
 * under a "Steps" label with the Refresh steps button, then the summary under a small label, then the task's integration
 * work when it has any. A task without steps shows the summary without its label.
 */
function OverviewTab({
  task,
  lines,
  now,
  onScript,
}: {
  task: Task;
  lines: StepLine[];
  now: Date;
  onScript: (stepId: string) => void;
}) {
  const summary = <Summary task={task} lines={lines} now={now} />;
  const integrations = useIntegrations();
  return (
    <div className="flex flex-col gap-6">
      {lines.length > 0 && (
        <OverviewSection id="task-steps-h" title="Steps" action={<RefreshStepsButton task={task} />}>
          <StepsTracker steps={lines} compact onScript={onScript} className="-mx-2.5" />
        </OverviewSection>
      )}
      {lines.length > 0 ? (
        <OverviewSection id="task-summary-h" title="Summary">
          {summary}
        </OverviewSection>
      ) : (
        summary
      )}
      {hasIntegrationWork(task) && (
        <OverviewSection
          id="task-integrations-h"
          title={integrationWorkTitle(integrationWork(task, integrations))}
        >
          <IntegrationBlock task={task} now={now} />
        </OverviewSection>
      )}
    </div>
  );
}

function OverviewSection({
  id,
  title,
  action,
  children,
}: {
  id: string;
  title: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section aria-labelledby={id} className="flex flex-col gap-3">
      <div className="flex items-center gap-3">
        <h3
          id={id}
          className="flex min-w-0 flex-1 items-center gap-3 text-xs font-[550] text-ink-3 after:h-px after:flex-1 after:bg-hairline after:content-['']"
        >
          {title}
        </h3>
        {action}
      </div>
      {children}
    </section>
  );
}

function Summary({ task, lines, now }: { task: Task; lines: StepLine[]; now: Date }) {
  const report = task.reports.at(-1);
  const ask = useAskSummary(task.id);
  const started = Boolean(task.startedAt);
  const busy = ask.isPending;
  const canAsk = started && task.status !== "done" && !busy;
  const stepTitle = report && report.stepId !== "task" ? findLine(lines, report.stepId) : undefined;
  const reportLabel =
    report?.source === "log"
      ? "From the log"
      : stepTitle
        ? `${stepTitle.num !== null ? `Step ${stepTitle.num}` : stepTitle.title} report`
        : "Report";

  return (
    <div className="flex flex-col gap-5">
      {report ? (
        <ul className="flex flex-col gap-2 text-[14px] leading-[1.45]">
          {report.bullets.map((b, i) => (
            <li key={i} className="grid grid-cols-[18px_minmax(0,1fr)] gap-2 [--icon:16px]">
              <ArrowRight aria-hidden className="mt-0.5 text-ink-3" />
              <Markdown inline>{b}</Markdown>
            </li>
          ))}
          {report.risks?.map((r, i) => (
            <li
              key={`r${i}`}
              data-tone="amber"
              className="grid grid-cols-[18px_minmax(0,1fr)] gap-2 [--icon:16px]"
            >
              <TriangleAlert aria-hidden className="mt-0.5 text-tone-ink" />
              <Markdown inline>{r}</Markdown>
            </li>
          ))}
        </ul>
      ) : (
        <EmptyState icon={ScrollText} title="No report yet" className="py-4">
          {!started
            ? "The task hasn't started."
            : isScriptOnly(task)
              ? "The build reports when its scripts end."
              : "The coordinator reports at every milestone."}
        </EmptyState>
      )}

      <div className="flex flex-wrap gap-6">
        {task.etaAt && isLive(task) && (
          <Stat label="Done" value={clock(task.etaAt)} sub={until(task.etaAt, now)} />
        )}
        {task.startedAt && (
          <Stat
            label={task.finishedAt && !isLive(task) ? "Took" : "Elapsed"}
            value={durationBetween(task.startedAt, task.finishedAt && !isLive(task) ? task.finishedAt : now)}
            sub={`since ${clock(task.startedAt)}`}
          />
        )}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <span className="text-xs text-ink-3">
          {busy
            ? ask.variables === "log"
              ? "Summarizing the log…"
              : "Asking…"
            : report
              ? `${reportLabel} · ${ago(report.at, now)}`
              : ""}
        </span>
        {/* a build no agent touched: asking would open one (tokens), so only its scripts report */}
        {!isScriptOnly(task) && (
          <span className="inline-flex items-stretch gap-0.5">
            <Button
              size="sm"
              className="rounded-r-[6px]"
              disabled={!canAsk}
              onClick={() => ask.mutate("ask")}
              title={task.status === "done" ? "Done tasks: summarize from the log" : undefined}
            >
              <RefreshCw aria-hidden />
              Ask for fresh summary
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  size="sm"
                  className="rounded-l-[6px] px-2.5"
                  aria-label="Summary options"
                  disabled={!started || busy}
                >
                  <ChevronDown aria-hidden />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className={cn(ABOVE_PANEL, "w-auto")}>
                <DropdownMenuItem onSelect={() => ask.mutate("log")}>
                  <ScrollText aria-hidden />
                  Summarize from log
                  <span className="ml-auto pl-3 text-xs text-ink-3">no interruption</span>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </span>
        )}
      </div>
    </div>
  );
}

function Stat({ label, value, sub }: { label: string; value: string; sub?: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <span className="text-xs font-[550] text-ink-3">{label}</span>
      <span className="font-mono text-2xl leading-[1.15] font-semibold tracking-[-0.04em] tabular-nums">
        {value}
      </span>
      {sub && <span className="text-xs text-ink-3">{sub}</span>}
    </div>
  );
}

// ---------- Agents ----------

const AGENT_ORDER: Record<AgentInfo["role"], number> = { dull: 0, coordinator: 1, subagent: 2 };

function AgentsTab({ task, now }: { task: Task; now: Date }) {
  const state = useAppState((s) => ({
    agents: s.agents.filter((a) => a.taskId === task.id),
    models: s.models,
  }));
  const agents = (state.data?.agents ?? []).toSorted(
    (a, b) => AGENT_ORDER[a.role] - AGENT_ORDER[b.role] || Date.parse(a.startedAt) - Date.parse(b.startedAt),
  );
  if (isScriptOnly(task))
    return (
      <EmptyState icon={SquareTerminal} title="No agent">
        <ScriptsTag task={task} tokens />
      </EmptyState>
    );
  if (agents.length === 0)
    return (
      <EmptyState title="No agents yet">
        {task.startedAt ? "Agents show here while they work." : "The coordinator starts with the task."}
      </EmptyState>
    );
  return (
    <div className="flex flex-col">
      {agents.map((a) => {
        const open = a.status === "working" || a.status === "needs-you" || a.status === "idle";
        const what = a.activity ?? statusInfo(a.status).label.toLowerCase();
        return (
          <Link
            key={a.id}
            to={`/messages/${encodeURIComponent(a.id)}`}
            className="-mx-2 grid min-h-12 grid-cols-[28px_minmax(0,1fr)_auto] items-center gap-2.5 rounded-sm px-2 transition-colors duration-(--dur-1) hover:bg-fill"
          >
            <AgentAvatar agent={a} ring="var(--pop)" />
            <span className="min-w-0">
              <b className="block truncate text-sm leading-[1.25] font-semibold">{a.name}</b>
              <small className="block truncate text-xs text-ink-3">
                {/* "Opus 5.5 · xhigh · editing App.tsx" */}
                {[modelLabel(a, state.data?.models ?? []), what].filter(Boolean).join(" · ")}
              </small>
            </span>
            <span className="flex items-center gap-1.5">
              <ContextChip context={a.context} />
              <span className="num text-xs text-ink-3">{open ? durationBetween(a.startedAt, now) : ""}</span>
            </span>
          </Link>
        );
      })}
    </div>
  );
}

// ---------- footer ----------

/**
 * Open chat (the task chat; "Open run" for a build no agent touched), the migrate icon (from `migrateItem`: "move" opens
 * the Migrate sheet, "blocked" a dimmed icon whose menu says why and offers the fix; a running migration's Cancel is in
 * the strip on top) and ⋯ with the task controls (`TaskControlItems`: Pause, Resume, Mark done, Stop, Delete…) whenever
 * the task has any.
 */
function PanelFooter({ task }: { task: Task }) {
  const controls = useTaskControls(task);
  const project = useAppState((s) => s.projects.find((p) => p.id === task.projectId)).data;
  const move = migrateItem(task, project, useMachines());
  // a fresh Migrate sheet per opening
  const [migrate, setMigrate] = useState({ open: false, n: 0 });
  const openMigrate = () => setMigrate((m) => ({ open: true, n: m.n + 1 }));
  return (
    <>
      <Button variant="primary" className="flex-1" asChild>
        <Link to={taskChatPath(task.id)}>
          {isScriptOnly(task) ? (
            "Open run"
          ) : (
            <>
              <MessageCircle aria-hidden />
              Open chat
            </>
          )}
        </Link>
      </Button>
      {move?.kind === "move" && (
        <Button size="icon" aria-label={move.label} title={move.label} onClick={openMigrate}>
          <ArrowRightLeft aria-hidden />
        </Button>
      )}
      {move?.kind === "blocked" && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button size="icon" aria-label={move.label} title={move.reason} className="opacity-50">
              <ArrowRightLeft aria-hidden />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" side="top" className={cn(ABOVE_PANEL, "w-auto")}>
            <MigrateMenuItems taskId={task.id} item={move} onMigrate={openMigrate} />
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      {controls.items.length > 0 && (
        <DropdownMenu onOpenChange={controls.onOpenChange}>
          <DropdownMenuTrigger asChild>
            <Button size="icon" aria-label="Task actions">
              <Ellipsis aria-hidden />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" side="top" className={cn(ABOVE_PANEL, "w-auto")}>
            <TaskControlItems controls={controls} />
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      {migrate.n > 0 && (
        <MigrateSheet
          key={migrate.n}
          taskId={task.id}
          open={migrate.open}
          onOpenChange={(open) => setMigrate((m) => ({ ...m, open }))}
        />
      )}
    </>
  );
}
