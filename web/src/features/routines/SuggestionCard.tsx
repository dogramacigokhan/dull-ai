import type { Project, Routine, RoutineChangeSuggestion, Task } from "@shared/types";
import { Check } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Link } from "react-router";
import { Card } from "@/components/Card";
import { IconChip } from "@/components/IconChip";
import { Markdown } from "@/components/Markdown";
import { projectBeside } from "@/components/labels";
import { ProjectName } from "@/components/ProjectName";
import { TaskTitle } from "@/components/TaskTitle";
import { Button } from "@/components/ui/button";
import { taskChatPath } from "@/features/messages";
import { ago } from "@/lib/format";
import { cn } from "@/lib/utils";
import { useAcceptSuggestion, useDismissSuggestion } from "./api";
import { Diff } from "./Diff";
import { CHANGE_ICON } from "./icons";
import { applySuggestion, stepDiff, textDiff, withContext } from "./model";

function suggestionTitle(s: RoutineChangeSuggestion, routine: Routine): string {
  const step = s.stepId ? routine.steps.find((x) => x.id === s.stepId) : undefined;
  switch (s.change) {
    case "add":
      return step ? `Add a step after “${step.title}”` : "Add a step";
    case "remove":
      return step ? `Remove “${step.title}”` : "Remove a step";
    case "edit":
      return step ? `Edit “${step.title}”` : "Edit a step";
    case "guideline":
      return "Add a guideline";
  }
}

/** An agent's suggestion made during a run (mock .suggest-card): what, from which task, the diff, why. */
export function SuggestionCard({
  routine,
  task,
  suggestion,
  project,
  now,
}: {
  routine: Routine;
  task: Task;
  suggestion: RoutineChangeSuggestion;
  project?: Project;
  now: Date;
}) {
  const accept = useAcceptSuggestion();
  const dismiss = useDismissSuggestion();
  const busy = accept.isPending || dismiss.isPending;
  const named = projectBeside(task, project);
  const applied = applySuggestion(routine, suggestion);
  const lines = !applied
    ? []
    : suggestion.change === "guideline"
      ? withContext(textDiff(routine.guidelines, applied.guidelines))
      : withContext(stepDiff(routine.steps, applied.steps));

  return (
    <SuggestCard
      icon={<IconChip icon={CHANGE_ICON[suggestion.change]} tone="accent" size="sm" />}
      title={suggestionTitle(suggestion, routine)}
      source={
        <>
          <Link to={taskChatPath(task.id)} className="font-[550] text-ink-2 hover:text-ink">
            <TaskTitle task={task} />
          </Link>
          {named && (
            <>
              {" · "}
              <ProjectName project={named} />
            </>
          )}
        </>
      }
      time={ago(suggestion.at, now)}
      footer={
        <>
          <Button
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => dismiss.mutate({ taskId: task.id, suggestionId: suggestion.id })}
          >
            Dismiss
          </Button>
          <Button
            size="sm"
            variant="primary"
            disabled={busy || !applied}
            onClick={() => accept.mutate({ taskId: task.id, suggestionId: suggestion.id })}
          >
            <Check aria-hidden />
            Accept as v{routine.version + 1}
          </Button>
        </>
      }
    >
      {applied ? (
        <Diff
          lines={lines}
          wrap={suggestion.change === "guideline"}
          label={
            suggestion.change === "guideline"
              ? "Proposed change to the guidelines"
              : "Proposed change to the steps"
          }
        />
      ) : (
        <p className="rounded-sm bg-fill px-3.5 py-2 text-[13px] text-ink-3">
          “{suggestion.text}” · that step isn't in v{routine.version} any more
        </p>
      )}
      <Why text={suggestion.reason} />
    </SuggestCard>
  );
}

/** The mock's .suggest-card shell, shared by agent suggestions and optimizer proposals. */
export function SuggestCard({
  icon,
  title,
  source,
  time,
  footer,
  children,
}: {
  icon: ReactNode;
  title: ReactNode;
  source: ReactNode;
  time: string;
  footer?: ReactNode;
  children: ReactNode;
}) {
  return (
    <Card className="flex flex-col gap-3">
      <header className="flex min-w-0 items-start gap-3">
        {icon}
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <h3 className="text-[15px] leading-[1.35] font-[620] tracking-[-0.01em]">{title}</h3>
          <p className="truncate text-sm text-ink-3">{source}</p>
        </div>
        <span className="flex-none pt-0.5 font-mono text-[12px] font-medium text-ink-3">{time}</span>
      </header>
      {children}
      {footer && (
        <footer className="flex flex-wrap items-center gap-2 *:flex-auto lg:justify-end lg:*:flex-none">
          {footer}
        </footer>
      )}
    </Card>
  );
}

/** The reason, two lines with "more" behind a tap. */
export function Why({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  if (!text.trim()) return null;
  const long = text.length > 140;
  return (
    <div>
      <Markdown className={cn("text-[14px] leading-normal text-ink-2", !open && "line-clamp-2")}>
        {text}
      </Markdown>
      {long && (
        <button
          type="button"
          onClick={() => setOpen(!open)}
          className="hit-44 mt-0.5 text-sm font-[550] text-ink-3 hover:text-ink"
        >
          {open ? "less" : "more"}
        </button>
      )}
    </div>
  );
}
