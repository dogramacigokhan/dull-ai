import { isScriptOnly } from "@shared/params";
import type { AgentInfo, ModelOption, Task } from "@shared/types";
import { ArrowRight, CircleCheck, RefreshCw, TriangleAlert } from "lucide-react";
import type { ReactNode } from "react";
import { Link } from "react-router";
import { AgentAvatar } from "@/components/AgentAvatar";
import { ContextChip } from "@/components/ContextChip";
import { IntegrationBlock } from "@/components/IntegrationBlock";
import { AttentionMark } from "@/components/AttentionMark";
import { Card } from "@/components/Card";
import { Markdown } from "@/components/Markdown";
import { ScriptsTag } from "@/components/ScriptsTag";
import { StatusDot } from "@/components/StatusDot";
import { findLine, type StepLine } from "@/components/steps";
import { statusInfo } from "@/components/status";
import { Button } from "@/components/ui/button";
import { threadPath } from "@/features/messages";
import { ago } from "@/lib/format";
import { integrationWork, integrationWorkTitle } from "@/lib/integrations";
import { modelLabel } from "@/lib/models";
import { useIntegrations } from "@/lib/state";
import { useAskSummary } from "@/lib/taskActions";
import { hasIntegrationWork, isLive } from "@/lib/tasks";
import { taskAgents } from "./model";

/**
 * Desktop rail (mock .rail, the chat screen's aside on a wide screen): the task's agents, the latest milestone summary and
 * its integration work when it has any (titled with the integration's name, or "Integrations" for several).
 */
export function RunRail({
  task,
  agents,
  models,
  lines,
  now,
}: {
  task: Task;
  agents: AgentInfo[];
  models: ModelOption[];
  lines: StepLine[];
  now: Date;
}) {
  const integrations = useIntegrations();
  return (
    <>
      <AgentsCard task={task} agents={agents} models={models} />
      <SummaryCard task={task} lines={lines} now={now} />
      {hasIntegrationWork(task) && (
        <Card>
          <RailTitle>{integrationWorkTitle(integrationWork(task, integrations))}</RailTitle>
          <IntegrationBlock task={task} now={now} />
        </Card>
      )}
    </>
  );
}

function RailTitle({ children }: { children: ReactNode }) {
  return (
    <h2 className="mb-2 flex items-center justify-between text-[13px] font-semibold text-ink-2">
      {children}
    </h2>
  );
}

function AgentsCard({ task, agents, models }: { task: Task; agents: AgentInfo[]; models: ModelOption[] }) {
  const mine = isScriptOnly(task) ? [] : taskAgents(task, agents);
  return (
    <Card>
      <RailTitle>
        <span className="flex items-center gap-2">
          Agents
          <span className="inline-grid h-[22px] min-w-[22px] place-items-center rounded-full bg-fill px-[7px] font-mono text-[12px] font-semibold text-ink-2">
            {mine.length}
          </span>
        </span>
      </RailTitle>
      {mine.length === 0 ? (
        isScriptOnly(task) ? (
          <ScriptsTag task={task} tokens className="my-2" />
        ) : (
          <p className="py-2 text-sm text-ink-3">No agents yet: they appear once the task runs.</p>
        )
      ) : (
        mine.map((a) => (
          <Link
            key={a.id}
            to={threadPath(a.id)}
            className="-mx-2 grid min-h-12 grid-cols-[28px_minmax(0,1fr)_auto] items-center gap-2.5 rounded-sm px-2 transition-colors duration-(--dur-1) hover:bg-fill"
          >
            <AgentAvatar agent={a} />
            <span className="min-w-0">
              <b className="block text-[14px] leading-tight font-semibold">{a.name}</b>
              <small className="block truncate text-xs text-ink-3">
                {[modelLabel(a, models), a.activity ?? statusInfo(a.status).label.toLowerCase()].join(" · ")}
              </small>
            </span>
            <span className="flex items-center gap-1.5">
              <ContextChip context={a.context} />
              {a.status === "needs-you" ? (
                <AttentionMark className="[--icon:16px]" />
              ) : (
                <StatusDot status={a.status} />
              )}
            </span>
          </Link>
        ))
      )}
    </Card>
  );
}

function SummaryCard({ task, lines, now }: { task: Task; lines: StepLine[]; now: Date }) {
  const report = task.reports.at(-1);
  const ask = useAskSummary(task.id);
  // a reset task has no sessionId; a build no agent touched has nobody to ask
  const canAsk =
    Boolean(task.startedAt) && task.status !== "done" && task.status !== "draft" && !isScriptOnly(task);
  const line = report ? findLine(lines, report.stepId) : undefined;
  const label =
    report?.source === "log"
      ? "From the log"
      : report?.stepId === "task"
        ? "Task report"
        : line
          ? `${line.num !== null ? `Step ${line.num}` : line.title} report`
          : "Report";
  return (
    <Card>
      <RailTitle>
        Latest summary
        {canAsk && (
          <Button
            size="icon-sm"
            aria-label="Ask for a fresh summary"
            title="Ask for a fresh summary"
            disabled={ask.isPending}
            onClick={() => ask.mutate("ask")}
          >
            <RefreshCw aria-hidden />
          </Button>
        )}
      </RailTitle>
      {report ? (
        <>
          <ul className="flex flex-col gap-2 text-[14px] leading-[1.45] text-ink">
            {report.bullets.map((b, i) => (
              <li
                key={i}
                data-tone={report.status === "done" && i === 0 ? "green" : undefined}
                className="grid grid-cols-[18px_minmax(0,1fr)] gap-2 [--icon:16px]"
              >
                {report.status === "done" && i === 0 ? (
                  <CircleCheck aria-hidden className="mt-0.5 text-tone-ink" />
                ) : (
                  <ArrowRight aria-hidden className="mt-0.5 text-ink-3" />
                )}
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
          <p className="mt-3 text-xs text-ink-3">
            {label} · {ago(report.at, now)}
          </p>
        </>
      ) : (
        <p className="py-2 text-sm text-ink-3">
          {isScriptOnly(task)
            ? "The build reports when its scripts end."
            : isLive(task)
              ? "The coordinator reports at every milestone."
              : "No report yet."}
        </p>
      )}
    </Card>
  );
}
