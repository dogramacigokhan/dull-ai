import type { Routine, RoutineOptimization, Task } from "@shared/types";
import {
  ArrowUpDown,
  Check,
  CircleCheck,
  FileText,
  Minus,
  PencilLine,
  Plus,
  RefreshCw,
  WandSparkles,
  type LucideIcon,
} from "lucide-react";
import type { UseMutationResult } from "@tanstack/react-query";
import { Link } from "react-router";
import { Card } from "@/components/Card";
import { EmptyState } from "@/components/EmptyState";
import { IconChip } from "@/components/IconChip";
import { Markdown } from "@/components/Markdown";
import { TaskTitle } from "@/components/TaskTitle";
import { Button } from "@/components/ui/button";
import { taskChatPath } from "@/features/messages";
import { ago, stamp } from "@/lib/format";
import { modelLabel } from "@/lib/models";
import { useAppState } from "@/lib/state";
import { useApplyOptimization, useDiscardOptimization } from "./api";
import { Diff } from "./Diff";
import { hasChanges, optimizationsFor, stepDiff, textDiff, withContext } from "./model";
import { SuggestCard } from "./SuggestionCard";

const KIND_ICON = {
  add: Plus,
  remove: Minus,
  edit: PencilLine,
  reorder: ArrowUpDown,
  guideline: FileText,
} as const satisfies Record<RoutineOptimization["changes"][number]["kind"], LucideIcon>;

const proposalKey = (taskId: string, o: RoutineOptimization) => `${taskId}@${o.at}`;

/**
 * Optimizer proposals for this routine (mock routine-detail #optimizer): each is the next version from a real run,
 * as a diff with Apply / Save as new routine / Discard, or "No changes suggested". The optimizer runs on a task
 * (POST /api/tasks/:id/optimize); "Improve from last run" uses the newest finished one.
 */
export function OptimizerSection({
  routine,
  tasks,
  lastRun,
  optimize,
  now,
}: {
  routine: Routine;
  tasks: readonly Task[];
  /** The newest finished run on this routine (null = nothing to learn from yet). */
  lastRun: Task | null;
  optimize: UseMutationResult<RoutineOptimization, Error, string>;
  now: Date;
}) {
  const proposals = optimizationsFor(routine.id, tasks);

  return (
    <section id="optimizer" aria-labelledby="opt-h" className="flex scroll-mt-32 flex-col gap-3">
      <div className="flex min-h-8 items-center justify-between gap-3">
        <h2 id="opt-h" className="text-lg font-[650] tracking-[-0.015em]">
          Optimizer
        </h2>
        {lastRun && (
          <Button
            size="sm"
            variant="ghost"
            disabled={optimize.isPending}
            onClick={() => optimize.mutate(lastRun.id)}
          >
            <RefreshCw aria-hidden className={optimize.isPending ? "animate-spin" : undefined} />
            {optimize.isPending ? "Optimizing…" : proposals.length ? "Run again" : "Improve from last run"}
          </Button>
        )}
      </div>
      {proposals.length === 0 ? (
        <Card>
          <EmptyState icon={WandSparkles} title={lastRun ? "No proposal yet" : "Nothing to learn from yet"}>
            {lastRun ? (
              <>
                Opus reads the last run (
                <span className="text-ink-2">
                  <TaskTitle task={lastRun} />
                </span>
                ) and proposes v{routine.version + 1}.
              </>
            ) : (
              "Run this routine on a task first."
            )}
          </EmptyState>
        </Card>
      ) : (
        <div className="flex flex-col gap-3">
          {proposals.map(({ task, optimization }) => (
            <Proposal
              key={proposalKey(task.id, optimization)}
              routine={routine}
              task={task}
              optimization={optimization}
              now={now}
            />
          ))}
        </div>
      )}
    </section>
  );
}

function Proposal({
  routine,
  task,
  optimization: o,
  now,
}: {
  routine: Routine;
  task: Task;
  optimization: RoutineOptimization;
  now: Date;
}) {
  const apply = useApplyOptimization();
  const discard = useDiscardOptimization();
  const busy = apply.isPending || discard.isPending;
  const onDiscard = () => discard.mutate(task.id);
  const assist = useAppState((s) => s.settings.models.assist).data;
  const options = useAppState((s) => s.models).data ?? [];
  const steps = stepDiff(routine.steps, o.steps);
  const guidelines = textDiff(routine.guidelines, o.guidelines);
  const when = textDiff(routine.whenToUse, o.whenToUse);
  const changed = o.changes.length > 0 || hasChanges(steps) || hasChanges(guidelines) || hasChanges(when);
  const from = (
    <Link to={taskChatPath(task.id)} className="font-[550] text-ink-2 hover:text-ink">
      <TaskTitle task={task} />
    </Link>
  );

  if (!changed) {
    return (
      <Card>
        <EmptyState
          icon={CircleCheck}
          tone="green"
          title="No changes suggested"
          className="py-5"
          action={
            <Button size="sm" variant="ghost" disabled={discard.isPending} onClick={onDiscard}>
              Dismiss
            </Button>
          }
        >
          On v{routine.version} · {stamp(o.at, now)} · from {from}
        </EmptyState>
      </Card>
    );
  }

  const run = (asNewRoutine: boolean) => apply.mutate({ taskId: task.id, asNewRoutine });
  return (
    <SuggestCard
      icon={<IconChip icon={WandSparkles} tone="accent" size="sm" />}
      title={`Proposal for v${routine.version + 1}`}
      source={
        <>
          From {from}
          {assist && ` · ${modelLabel(assist, options)}`}
        </>
      }
      time={ago(o.at, now)}
      footer={
        <>
          <Button size="sm" variant="ghost" disabled={busy} onClick={onDiscard}>
            Discard
          </Button>
          <Button size="sm" disabled={busy} onClick={() => run(true)}>
            Save as new routine
          </Button>
          <Button size="sm" variant="primary" disabled={busy} onClick={() => run(false)}>
            <Check aria-hidden />
            Apply as v{routine.version + 1}
          </Button>
        </>
      }
    >
      {o.summary && <Markdown className="text-[14px] leading-normal text-ink-2">{o.summary}</Markdown>}
      {o.changes.length > 0 && (
        <ul className="flex flex-col gap-1.5 text-[14px]">
          {o.changes.map((c, i) => {
            const Icon = KIND_ICON[c.kind];
            return (
              <li key={i} className="flex items-start gap-2 [--icon:16px]">
                <Icon aria-hidden className="mt-0.5 text-ink-3" />
                <Markdown inline>{c.text}</Markdown>
              </li>
            );
          })}
        </ul>
      )}
      {hasChanges(steps) && (
        <Diff lines={withContext(steps, 2)} label={`Steps, v${routine.version} to the proposal`} />
      )}
      {hasChanges(when) && <Diff lines={when} wrap label="When to use, changed" />}
      {hasChanges(guidelines) && <Diff lines={withContext(guidelines, 1)} wrap label="Guidelines, changed" />}
    </SuggestCard>
  );
}
