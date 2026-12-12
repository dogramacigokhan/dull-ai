import type { Machine, Project, Task } from "@shared/types";
import { ArrowRightLeft, Check, Clock, Eye, Pause, Pencil, Square, X, type LucideIcon } from "lucide-react";
import { Link } from "react-router";
import { AttentionMark } from "@/components/AttentionMark";
import { MachineBadge } from "@/components/MachineBadge";
import { Markdown } from "@/components/Markdown";
import { NeedsTray } from "@/components/NeedsTray";
import { StatusDot } from "@/components/StatusDot";
import { StepLines } from "@/components/StepLines";
import { LinkedText, TaskRef } from "@/components/TaskRef";
import { TaskTitle } from "@/components/TaskTitle";
import { taskStepLines } from "@/components/steps";
import type { Tone } from "@/components/status";
import { PROJECT_ICON } from "@/components/labels";
import { ProgressRing } from "@/components/ProgressRing";
import { ScheduleText } from "@/components/ScheduleStrip";
import { TaskTime } from "@/components/TaskTime";
import { extTaskParts, Slot } from "@/ext";
import { TaskChatButton } from "@/components/TaskChatButton";
import { TaskOrigin } from "@/features/schedules";
import { taskPanelTo } from "@/features/task-panel";
import { queuedWaitLine } from "@/lib/planLimit";
import { ago } from "@/lib/format";
import { migrationLine } from "@/lib/migration";
import { autoStartNote, scheduleNote } from "@/lib/schedule";
import { useAppState, useTaskTitle } from "@/lib/state";
import { showsStepLines, stepProgress, trayItems, type NeedsItem } from "@/lib/tasks";
import { cn } from "@/lib/utils";
import { taskGroup, taskHref, taskNote, type TaskGroupId } from "./model";

const MARK: Record<TaskGroupId, { tone: Tone; icon: LucideIcon | "attention" | "live" | null }> = {
  needs: { tone: "amber", icon: "attention" },
  running: { tone: "accent", icon: "live" },
  queued: { tone: "neutral", icon: Clock },
  paused: { tone: "neutral", icon: Pause },
  review: { tone: "green", icon: Eye },
  failed: { tone: "red", icon: X },
  stopped: { tone: "neutral", icon: Square },
  draft: { tone: "neutral", icon: Pencil },
  done: { tone: "green", icon: Check },
};

/** Row separators (mock: inset hairline from the title column), on each row's outermost element. */
export const ROW_SEPARATOR =
  "[&+&]:before:absolute [&+&]:before:top-0 [&+&]:before:right-0 [&+&]:before:left-[60px] [&+&]:before:z-1 [&+&]:before:h-px [&+&]:before:bg-hairline [&+&]:before:content-[''] lg:[&+&]:before:left-[72px]";

/**
 * The mock's .task-row (tasks.html A.1). Phone: ring · title + time · one meta line · step lines; needs-you
 * and failed rows show their one-line reason instead of the meta. Desktop (lg): project, routine and steps
 * become columns. Review / done rows show a one-line summary and "5/5 Report" instead of the step lines.
 * `machine` = the project's machine when it runs off this PC (a badge; a queued task waiting for it or for a plan
 * limit says so). A migration's state takes the note slot (phones too), as does a Dull draft's auto-start ("Starts
 * by itself in 4 min"). A row opens the task panel (`?task=<id>`), a draft its routine editor; the trailing column (on
 * every row, so the columns line up) holds the chat icon of a started task. Pending requests (approval, question, plan)
 * add the Needs-you tray under the row, answerable in place: row link and tray then share a wrapper that carries the
 * separator (buttons can't sit inside the link).
 */
export function TaskRow({
  task,
  project,
  machine,
  machines,
  now,
}: {
  task: Task;
  project: Project | undefined;
  machine: Machine | null;
  /** All computers (This PC first). */
  machines: readonly Machine[];
  now: Date;
}) {
  const group = taskGroup(task);
  const { tone, icon } = MARK[group];
  const Icon = icon === "attention" || icon === "live" ? null : icon;
  const lines = showsStepLines(task);
  const progress = stepProgress(task);
  const waiting = queuedWaitLine(task, machine, now);
  const after = useTaskTitle(task.startAfter);
  const schedule = scheduleNote(task, after?.title, now);
  const request = task.pending[0];
  // what the owner must answer wins; then the migration's state
  const move = request ? null : migrationLine(task, machines, now);
  const autoStart = move ? null : autoStartNote(task, Boolean(project?.self), now);
  const note = move ? null : autoStart ? { text: autoStart } : taskNote(task, waiting, schedule?.text);
  const ProjectIcon = project ? PROJECT_ICON[project.kind] : null;
  const lastStep = task.routine?.steps.at(-1)?.title;
  const draft = task.status === "draft";
  const badge = useAppState((s) => extTaskParts(task, s).badge).data ?? false;
  // phones show these notes in place of the meta line
  const urgent =
    group === "needs" ||
    group === "failed" ||
    waiting !== null ||
    schedule !== null ||
    move !== null ||
    autoStart !== null;
  const noteClass = cn(
    "hidden min-w-0 truncate text-sm text-ink-3 lg:block lg:[grid-area:note]",
    urgent && "max-lg:block max-lg:text-ink-2 max-lg:[grid-area:meta]",
    waiting !== null && note?.text === waiting && "max-lg:whitespace-normal max-lg:text-balance",
  );

  const requests = trayItems(task).filter((i) => i.kind === "request");

  const row = (
    <Link
      to={draft ? taskHref(task) : taskPanelTo(task.id)}
      preventScrollReset={!draft}
      data-status={group}
      className={cn(
        "relative grid min-h-16 items-center gap-x-3 gap-y-0.5 px-4 py-3 transition-colors duration-(--dur-1) hover:bg-fill",
        "lg:min-h-[68px] lg:grid-rows-[auto_1fr] lg:items-start lg:gap-x-5 lg:px-5 lg:py-3.5",
        "grid-cols-[32px_minmax(0,1fr)_auto_40px] lg:grid-cols-[32px_minmax(0,1fr)_130px_140px_250px_118px_32px] lg:pr-3",
        badge
          ? "[grid-template-areas:'mark_title_eta_chat'_'mark_meta_badge_chat'_'._step_step_chat'] lg:[grid-template-areas:'mark_title_proj_routine_step_eta_chat'_'mark_note_proj_routine_step_badge_chat']"
          : "[grid-template-areas:'mark_title_eta_chat'_'mark_meta_meta_chat'_'._step_step_chat'] lg:[grid-template-areas:'mark_title_proj_routine_step_eta_chat'_'mark_note_proj_routine_step_eta_chat']",
      )}
    >
      <span data-tone={tone} className={cn("[grid-area:mark] lg:mt-0.5", group === "done" && "opacity-75")}>
        <ProgressRing
          value={
            group === "queued" || group === "draft" || progress.total === 0
              ? null
              : progress.done / progress.total
          }
          color="var(--tone)"
          title={progress.total ? `${progress.done} of ${progress.total} steps done` : undefined}
          className="[&>svg]:size-8"
          label={
            <span className="grid place-items-center text-tone-ink [--icon:14px] [&_svg]:[stroke-width:2.1]">
              {icon === "attention" ? (
                <AttentionMark />
              ) : icon === "live" ? (
                <StatusDot status="running" className="size-[7px]" />
              ) : (
                Icon && <Icon aria-hidden />
              )}
            </span>
          }
        />
      </span>

      <span
        className={cn(
          "line-clamp-2 min-w-0 leading-[1.35] font-[550] text-pretty text-ink [grid-area:title]",
          group === "done" && "font-medium text-ink-2",
        )}
      >
        <TaskRef task={task} className="mr-1.5" />
        <TaskTitle task={task} />
        <TaskOrigin task={task} compact className="ml-1.5" />
      </span>

      {move && (
        <span data-tone={move.tone} className={noteClass} title={move.text}>
          <ArrowRightLeft aria-hidden className="mr-1.5 inline align-[-2px] text-tone-ink [--icon:14px]" />
          {move.short}
        </span>
      )}
      {note && (
        <span data-tone={tone} className={cn(noteClass, "[&_b]:font-semibold [&_b]:text-tone-ink")}>
          {note.label && <b>{note.label} · </b>}
          {request?.kind === "approval" ? (
            <code className="font-mono text-[12px] text-ink-2">{note.text}</code>
          ) : schedule && !request ? (
            <ScheduleText note={schedule} after={after} />
          ) : note.plain ? (
            <LinkedText text={note.text} />
          ) : (
            <Markdown inline noLinks>
              {note.text}
            </Markdown>
          )}
          {request && <span className="num"> · {ago(request.createdAt, now).replace(" ago", "")}</span>}
        </span>
      )}

      <span
        className={cn(
          "min-w-0 truncate text-sm text-ink-3 [--icon:14px] [grid-area:meta] lg:contents",
          "[&>*+*]:before:mx-1.5 [&>*+*]:before:text-ink-4 [&>*+*]:before:content-['·'] lg:[&>*+*]:before:content-none",
          urgent && (note || move) && "max-lg:hidden",
        )}
      >
        <span className="min-w-0 truncate lg:text-ink-2 lg:[grid-area:proj]">
          {ProjectIcon && <ProjectIcon aria-hidden className="mr-1.5 inline align-[-2px]" />}
          {project?.name ?? "No project"}
          {machine && <MachineBadge machine={machine} className="ml-1.5" />}
        </span>
        {task.routine && (
          <span className="min-w-0 truncate max-[599px]:hidden lg:[grid-area:routine]">
            {task.routine.name}
            {task.routine.baseVersion !== null && (
              <span className="ml-1.5 hidden font-mono text-[12px] font-medium tracking-[-0.01em] text-ink-3 lg:inline">
                v{task.routine.baseVersion}
                {task.routine.modified && (
                  <Pencil aria-label="edited" className="ml-1 inline align-[-1px] [--icon:12px]" />
                )}
              </span>
            )}
          </span>
        )}
        {!lines && progress.total > 0 && (
          <span className="min-w-0 truncate lg:text-ink-2 lg:[grid-area:step]">
            <span className="num mr-[5px] text-ink-2">
              {progress.done}/{progress.total}
            </span>
            {task.status === "done" ? "Done" : (lastStep ?? "")}
          </span>
        )}
      </span>

      <span className="flex flex-col items-end gap-0.5 justify-self-end whitespace-nowrap [grid-area:eta]">
        <TaskTime task={task} now={now} compact />
      </span>

      {badge && <Slot name="task.badge" task={task} className="justify-self-end [grid-area:badge]" />}

      {lines && task.routine && (
        <StepLines steps={taskStepLines(task, now)} className="mt-2 [grid-area:step] lg:mt-px" />
      )}

      <TaskChatButton
        task={task}
        className="-mr-2 self-center justify-self-end text-ink-3 [grid-area:chat] hover:bg-fill-2 lg:-mr-1"
      />
    </Link>
  );
  return (
    <div className={cn("relative", ROW_SEPARATOR)}>
      {row}
      {requests.length > 0 && <RowTray task={task} items={requests} now={now} />}
    </div>
  );
}

/** Under the row's title column (the grid's mark + gap), to the row's right edge; capped on wide screens. */
function RowTray({ task, items, now }: { task: Task; items: NeedsItem[]; now: Date }) {
  const agents = useAppState((s) => s.agents.filter((a) => a.taskId === task.id)).data ?? [];
  return (
    <div className="flex flex-col pr-4 pb-4 pl-[60px] lg:max-w-[804px] lg:pr-3 lg:pl-[72px]">
      <NeedsTray items={items} agents={agents} now={now} />
    </div>
  );
}
