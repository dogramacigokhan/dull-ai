import { isScriptOnly } from "@shared/params";
import type { AgentInfo, Machine, PermissionChoice, Project, Task } from "@shared/types";
import { ChevronDown, Ellipsis, GitBranch, Link2, ShieldCheck } from "lucide-react";
import { useState, type ReactNode } from "react";
import { useNavigate } from "react-router";
import { toast } from "sonner";
import { ContextChip } from "@/components/ContextChip";
import { projectBeside } from "@/components/labels";
import { MachineBadge } from "@/components/MachineBadge";
import { ProjectName } from "@/components/ProjectName";
import { ScriptsTag } from "@/components/ScriptsTag";
import { TaskStatusPill } from "@/components/StatusPill";
import { Tag } from "@/components/Tag";
import { TaskControlItems } from "@/components/TaskControlItems";
import { TaskRef } from "@/components/TaskRef";
import { TaskTime } from "@/components/TaskTime";
import { TaskTitle } from "@/components/TaskTitle";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { BackButton, BriefButton, taskChatPath } from "@/features/messages";
import { MigrateMenuItems, MigrateSheet } from "@/features/migrate";
import { TaskOrigin } from "@/features/schedules";
import { Slot } from "@/ext";
import { canResumeNow, heldNote, queuedWaitLine } from "@/lib/planLimit";
import { migrateItem } from "@/lib/migration";
import { permissionLabel, PERMISSIONS } from "@/lib/permissions";
import { scheduleNote } from "@/lib/schedule";
import { useTaskTitle } from "@/lib/state";
import { useSetPermissionMode } from "@/lib/taskActions";
import { useTaskControls } from "@/lib/useTaskControls";

const TITLE =
  "truncate text-lg leading-[1.25] font-[650] tracking-[-0.015em] lg:text-[15px] lg:leading-5 lg:font-semibold";

/** Loading / error / not found: just the back link and a title. */
export function FrameHeader({ title }: { title?: string }) {
  return (
    <div className="flex min-w-0 items-center gap-2">
      <BackButton />
      {title ? <h2 className={TITLE}>{title}</h2> : <Skeleton className="h-5 w-1/2" />}
    </div>
  );
}

/**
 * Phones: back, title over the project · machine · routine line, actions; the chips row under them (the steps strip
 * sits under the header). Desktop, two compact rows: the title with that line beside it (the line truncates first) and
 * the actions; then the chips and, at the row's end, `steps` (wrapping under the chips when there is no room). The ⋯
 * menu: Copy link, the migrate items, then the task controls (`TaskControlItems`, as in the task panel's footer).
 */
export function TaskHeader({
  task,
  project,
  machine,
  machines,
  coordinator,
  now,
  steps,
  agentsToggle,
}: {
  task: Task;
  project: Project | undefined;
  machine: Machine | null;
  machines: Machine[];
  coordinator: AgentInfo | undefined;
  now: Date;
  /** Desktop: the steps bar (StepsPeek). */
  steps?: ReactNode;
  /** Desktop: after the ⋯ menu, the agents panel's toggle. */
  agentsToggle?: ReactNode;
}) {
  const waiting = queuedWaitLine(task, machine, now);
  const schedule = scheduleNote(task, useTaskTitle(task.startAfter)?.title, now);
  // the HeldStrip above the dock says the whole line
  const held = canResumeNow(task, machine) ? heldNote(task, machine, now) : null;
  // a fresh Migrate sheet per opening
  const [migrate, setMigrate] = useState({ open: false, n: 0 });
  const navigate = useNavigate();
  // a deleted task's chat has nothing left to show
  const controls = useTaskControls(task, { onDeleted: () => void navigate("/tasks", { replace: true }) });
  const routine = task.routine;
  const scripts = isScriptOnly(task);
  const move = migrateItem(task, project, machines);
  const named = projectBeside(task, project);
  const lead = project ? named && <ProjectName project={named} /> : "No project";
  const copyLink = () =>
    void navigator.clipboard
      ?.writeText(new URL(taskChatPath(task.id), window.location.origin).href)
      .then(() => toast("Link copied"))
      .catch(() => toast.error("Couldn't copy the link"));

  return (
    <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1 lg:grid-cols-[minmax(0,1fr)_auto]">
      <BackButton />
      <div className="min-w-0 lg:flex lg:items-baseline lg:gap-2.5">
        <h2 className={TITLE}>
          <TaskRef task={task} className="mr-2" />
          <TaskTitle task={task} />
        </h2>
        <p className="truncate text-sm text-ink-3 lg:shrink-[100] lg:text-[12.5px]">
          {lead && <b className="font-medium text-ink-2">{lead}</b>}
          {machine && <MachineBadge machine={machine} className="mx-1.5 align-[-3px]" />}
          {task.worktreeAt && (
            <Tag icon={GitBranch} title={task.worktreeAt.path} className="mx-1.5 align-[-3px]">
              {task.worktreeAt.branch}
            </Tag>
          )}
          <TaskOrigin task={task} className="mx-1.5 align-[-3px]" />
          {routine && (
            <>
              {(lead || machine || task.worktreeAt) && " · "}
              {routine.name}
              {routine.baseVersion !== null && ` v${routine.baseVersion}`}
              {routine.modified && !routine.custom && " (edited)"}
              {routine.custom && " (custom)"}
            </>
          )}
        </p>
      </div>
      <div className="flex items-center gap-2 lg:gap-1.5">
        {!scripts && task.status !== "draft" && (
          <BriefButton agentId={`task:${task.id}`} name={<TaskTitle task={task} />} compact />
        )}
        <DropdownMenu onOpenChange={controls.onOpenChange}>
          <DropdownMenuTrigger asChild>
            <Button size="icon" aria-label="Task actions" className="bg-fill lg:size-7 lg:[--icon:16px]">
              <Ellipsis aria-hidden />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" onCloseAutoFocus={(e) => e.preventDefault()}>
            <DropdownMenuItem onSelect={copyLink}>
              <Link2 aria-hidden />
              Copy link
            </DropdownMenuItem>
            {move && (
              <MigrateMenuItems
                taskId={task.id}
                item={move}
                onMigrate={() => setMigrate((m) => ({ open: true, n: m.n + 1 }))}
              />
            )}
            <TaskControlItems controls={controls} hostItems />
          </DropdownMenuContent>
        </DropdownMenu>
        {agentsToggle}
      </div>
      {/* hidden while the keyboard is open (room to type); on narrow phones the first part scrolls sideways and the
          an extension's controls wrap under it; desktop: the scroller's padding (room for focus rings) takes no height */}
      <div className="col-start-2 col-end-4 row-start-2 flex min-w-0 flex-wrap items-center gap-x-3 keyboard:hidden lg:col-start-1 lg:col-end-3 lg:gap-y-1">
        <div className="scrollbar-none flex min-w-0 items-center gap-3 overflow-x-auto py-1 whitespace-nowrap max-sm:grow max-sm:pr-8 max-sm:[mask-image:linear-gradient(90deg,var(--ink)_85%,transparent)] lg:-my-1 [&>*]:flex-none">
          <TaskStatusPill task={task}>
            {schedule ? schedule.short : (held?.short ?? waiting ?? undefined)}
          </TaskStatusPill>
          <TaskTime task={task} now={now} />
          {scripts ? <ScriptsTag task={task} tokens /> : <PermissionChip task={task} />}
          {!scripts && <ContextChip context={coordinator?.context} />}
        </div>
        <Slot name="task.controls" task={task} className="py-1 lg:py-0" />
        {steps && <div className="ml-auto min-w-0 max-w-[380px] grow basis-[200px]">{steps}</div>}
      </div>
      {migrate.n > 0 && (
        <MigrateSheet
          key={migrate.n}
          taskId={task.id}
          open={migrate.open}
          onOpenChange={(open) => setMigrate((m) => ({ ...m, open }))}
        />
      )}
    </div>
  );
}

/** The task's permission mode, switchable any time: a running session switches at once (sub-agents too). */
function PermissionChip({ task }: { task: Task }) {
  const set = useSetPermissionMode(task.id);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={`Permissions: ${permissionLabel(task.permissionMode)}. Change`}
          className="hit-44 inline-flex h-6 flex-none items-center gap-1 rounded-full bg-fill pr-2 pl-2 text-xs leading-none font-semibold whitespace-nowrap text-ink-2 transition-colors duration-(--dur-1) [--icon:13px] hover:bg-fill-2 hover:text-ink"
        >
          <ShieldCheck aria-hidden />
          {permissionLabel(task.permissionMode)}
          <ChevronDown aria-hidden />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="min-w-[220px]">
        <DropdownMenuLabel className="px-3 pt-2 pb-1 text-xs text-ink-3">
          Permissions · applies now
        </DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={task.permissionMode}
          onValueChange={(v) => set.mutate(v as PermissionChoice)}
        >
          {PERMISSIONS.map((p) => (
            <DropdownMenuRadioItem
              key={p.value}
              value={p.value}
              disabled={set.isPending}
              className="min-h-10 rounded-[10px] px-3 pr-8 text-[14px] font-medium text-ink"
            >
              {p.label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
