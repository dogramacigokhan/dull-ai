import { withIntegrationStepsBack } from "@shared/dullProject";
import { defaultMachine } from "@shared/folders";
import type { Machine, ModelChoice, ModelOption, Project, Routine, Task, TaskRoutine } from "@shared/types";
import {
  ChevronRight,
  CirclePlay,
  FolderOpen,
  ListChecks,
  Pencil,
  RotateCw,
  Sparkles,
  Zap,
} from "lucide-react";
import { useId, useState } from "react";
import { Link, Navigate, useNavigate, useParams, useSearchParams } from "react-router";
import { toast } from "sonner";
import { Card } from "@/components/Card";
import { Chip } from "@/components/Chip";
import { EmptyState } from "@/components/EmptyState";
import { Field } from "@/components/Field";
import { IconChip } from "@/components/IconChip";
import { PROJECT_ICON } from "@/components/labels";
import { Page, PageHeader } from "@/components/PageHeader";
import { ProjectName } from "@/components/ProjectName";
import { Tag } from "@/components/Tag";
import { TaskTitle } from "@/components/TaskTitle";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import {
  CATEGORIES,
  CATEGORY_LABEL,
  FavoriteButton,
  FavoritesRow,
  RoutineFormPanel,
} from "@/features/routines";
import { taskChatPath } from "@/features/messages";
import { errorMessage } from "@/lib/api";
import { LOCAL_ID, machineById, machinesOf, projectsRoot, remoteMachineOf } from "@/lib/machines";
import { modelName } from "@/lib/models";
import { autoStartNote } from "@/lib/schedule";
import { useAppState, useIntegrationMarks, useMachines } from "@/lib/state";
import { useNow } from "@/lib/useNow";
import { cn } from "@/lib/utils";
import { useStartTask, useSuggest, useSuggesting, useUpdateTask } from "./api";
import { DeleteDraftButton } from "./DeleteDraftButton";
import { BackLink, Stepper } from "./Flow";
import { GroupTabs, type Tab } from "./GroupTabs";
import { MachineHint, MachineSuffix } from "./MachineHint";
import { guessProject, quickMatch } from "./match";
import {
  aiPick,
  choiceKey,
  commonParent,
  draftPath,
  frequentRoutines,
  openTab,
  routinesFor,
  ROUTINE_PARAM,
  routinesForTask,
  scheduledStart,
  snapshotOf,
  type TileKey,
} from "./model";
import { CustomRoutinePanel, EditRoutinePanel } from "./RoutinePanels";
import { AutoTile, CustomTile, RoutineTile, SkeletonTile } from "./RoutineTile";
import { StartBar } from "./StartBar";

type Popup =
  | { kind: "edit"; routineId: string; tailored: boolean }
  | { kind: "custom"; fromAi: boolean }
  | { kind: "new" }
  | null;

/**
 * /tasks/:id/routine (mock task-routine.html): favorites row, group tabs, the instant best match, the AI pick ("Ask AI"),
 * compact routine tiles, "Delete task" (DeleteDraftButton: back to /tasks), start bar + popups. `?routine=` (model.ts
 * ROUTINE_PARAM) is the best match while it fits.
 */
export function PickRoutinePage() {
  const { id = "" } = useParams();
  const [params] = useSearchParams();
  const state = useAppState((s) => ({
    task: s.tasks.find((t) => t.id === id),
    projects: s.projects,
    machines: machinesOf(s),
    routines: s.routines,
    tasks: s.tasks,
    models: s.models,
    coordinator: s.settings.models.coordinator,
    suggestModel: s.settings.models.suggest.model,
  }));

  if (state.isPending)
    return (
      <Page narrow>
        <PageHeader title="Pick a routine" />
        <Skeleton className="h-16 w-full rounded-lg" />
        <div className="flex flex-col gap-2.5">
          <SkeletonTile width={58} />
          <SkeletonTile width={44} />
          <SkeletonTile width={66} />
        </div>
      </Page>
    );
  if (state.isError)
    return (
      <Page narrow>
        <PageHeader title="Pick a routine" />
        <Card>
          <EmptyState
            title="Couldn't load the task"
            tone="red"
            action={<Button onClick={() => void state.refetch()}>Retry</Button>}
          >
            {errorMessage(state.error)}
          </EmptyState>
        </Card>
      </Page>
    );
  const { task, ...rest } = state.data;
  if (!task)
    return (
      <Page narrow>
        <PageHeader title="Pick a routine" />
        <Card>
          <EmptyState
            icon={ListChecks}
            title="Task not found"
            action={
              <Button asChild>
                <Link to="/new">New task</Link>
              </Button>
            }
          />
        </Card>
      </Page>
    );
  if (task.status !== "draft") return <Navigate to={taskChatPath(task.id)} replace />;
  return <Picker task={task} hint={params.get(ROUTINE_PARAM)} {...rest} />;
}

function Picker({
  task,
  hint,
  projects,
  machines,
  routines,
  tasks,
  models,
  coordinator,
  suggestModel,
}: {
  task: Task;
  /** The routine the flow that made the draft named (`?routine=`), or null. */
  hint: string | null;
  projects: Project[];
  machines: Machine[];
  routines: Routine[];
  tasks: Task[];
  models: ModelOption[];
  coordinator: ModelChoice;
  suggestModel: string;
}) {
  const navigate = useNavigate();
  const [tabPick, setTabPick] = useState<Tab | null>(null);
  const [popup, setPopup] = useState<Popup>(null);
  const suggest = useSuggest();
  const suggesting = useSuggesting(task.id);
  const select = useUpdateTask(task.id);
  const start = useStartTask(task.id);
  const now = useNow(15_000);

  const suggestion = task.routineSuggestion;
  // a task without a project gets a project row here (kept after a tap, so a mis-tap can be fixed)
  const [askProject] = useState(!task.projectId);
  const setProject = useUpdateTask(task.id);
  // while a project / folder tap is being saved, show it already
  const tapped = setProject.isPending ? setProject.variables : undefined;
  const ownId = tapped?.projectId !== undefined ? tapped.projectId : task.projectId;
  const ownFolder = tapped?.folder !== undefined ? tapped.folder : task.folder;
  // a folder without a project = the owner chose "No project": nothing is guessed or suggested then
  const noProjectChosen = !ownId && Boolean(ownFolder);
  const aiProjectId = !ownId && !noProjectChosen && suggestion?.projectId ? suggestion.projectId : null;
  const guessedId =
    !ownId && !noProjectChosen && !aiProjectId
      ? (guessProject(`${task.title}\n${task.description}`, projects)?.id ?? null)
      : null;
  const projectId = ownId ?? aiProjectId ?? guessedId;
  // (a task without a project runs on this PC: other machines' folders don't count)
  const defaultFolder = commonParent(projects.filter((p) => p.path).map((p) => p.path));
  // where a task without a project runs: the owner's folder, else the projects' parent folder
  const folder = projectId ? "" : ownFolder || defaultFolder;
  const project = projects.find((p) => p.id === projectId);
  // Dull's own project: routines without integration work
  const self = Boolean(project?.self);
  const marks = useIntegrationMarks();
  const list = routinesForTask(routines, self, marks);
  // the instant best match (no model call, never stored)
  const quick = quickMatch({ ...task, projectId }, projects, list, tasks, hint);
  // the task's computer; a project only guessed or suggested here runs on its default one (the server picks it at Start)
  const machine = remoteMachineOf(
    task.projectId ? task : project ? { projectId: project.id, machineId: defaultMachine(project) } : null,
    machines,
  );
  const fitting = routinesFor(list, project);
  const frequent = frequentRoutines(fitting);
  const ai = aiPick(suggestion, list, self ? routines : null, marks);
  const tailored = ai?.key === "tailored" && ai.base ? { snapshot: ai.routine, base: ai.base } : null;
  const aiNew = ai?.key === "ai-new" ? ai.routine : null;
  const chosen = task.routine;
  // what Start applies while the owner hasn't picked: the AI's pick, else the best match
  const quickPreset = quick
    ? { key: `r:${quick.routine.id}` as TileKey, routine: snapshotOf(quick.routine) }
    : null;
  const preset = chosen || task.autoRoutine ? null : (ai ?? quickPreset);
  const categoryTab = openTab(null, task, list, quick?.routine ?? null);
  const tab: Tab =
    tabPick === "frequent" ? (frequent.length > 0 ? "frequent" : categoryTab) : (tabPick ?? categoryTab);
  const newCategory = tab === "frequent" ? categoryTab : tab;
  const chosenKey = choiceKey(chosen, ai);
  // while a pick is being saved, show it selected already
  const selectedKey = select.isPending
    ? choiceKey(select.variables.routine, ai)
    : (chosenKey ?? preset?.key ?? null);
  const autoSelected = select.isPending
    ? select.variables.routine === null
    : !chosen && Boolean(task.autoRoutine);
  // follows the stored task (its project and routine), not a guess or the preset
  const autoStart = autoStartNote(task, Boolean(projects.find((p) => p.id === task.projectId)?.self), now);
  const aiInTab = Boolean(suggestion && suggestion.category === tab);

  // the owner chose: an AI pick landing later doesn't switch tabs under them (a favorite opens its own group)
  const choose = (routine: TaskRoutine, tile: TileKey, nextTab: Tab = tab) => {
    setTabPick(nextTab);
    if (chosenKey !== tile) select.mutate({ routine });
  };
  // "Auto" (the server sets Task.autoRoutine): Start applies no preset; the coordinator picks the routine
  const chooseAuto = () => {
    if (chosen || !task.autoRoutine) select.mutate({ routine: null });
  };
  const onStart = () => {
    const patchProject = task.projectId ? null : projectId;
    const patch = {
      ...(patchProject ? { projectId: patchProject } : {}),
      ...(folder && folder !== task.folder ? { folder } : {}),
      ...(preset ? { routine: preset.routine } : {}),
    };
    start.mutate(Object.keys(patch).length > 0 ? patch : null, {
      onSuccess: (t) => {
        const scheduled = scheduledStart(t, new Date());
        if (scheduled) toast.success(scheduled.toast);
        void navigate(taskChatPath(t.id));
      },
    });
  };

  const shown = tab === "frequent" ? frequent : fitting.filter((r) => r.category === tab);
  const selectedRoutineId = selectedKey?.startsWith("r:") ? selectedKey.slice(2) : null;
  const tabs: Tab[] = frequent.length > 0 ? ["frequent", ...CATEGORIES] : [...CATEGORIES];
  const ProjectIcon = project ? PROJECT_ICON[project.kind] : folder ? FolderOpen : PROJECT_ICON.other;
  const by = modelName(suggesting || !suggestion ? suggestModel : suggestion.suggestedBy, models);
  const editRoutine = popup?.kind === "edit" ? list.find((r) => r.id === popup.routineId) : undefined;
  const savedRoutine = popup?.kind === "edit" ? routines.find((r) => r.id === popup.routineId) : undefined;
  let editInitial: TaskRoutine | null = null;
  if (popup?.kind === "edit" && popup.tailored)
    editInitial = chosenKey === "tailored" ? chosen : (tailored?.snapshot ?? null);
  else if (popup?.kind === "edit" && chosenKey === `r:${popup.routineId}`) editInitial = chosen;

  return (
    <Page narrow>
      <PageHeader
        eyebrow={<BackLink to={draftPath(task.id, hint)} label="Describe" viewTransition />}
        title="Pick a routine"
        meta={<Stepper at={1} />}
      />

      <div className="flex min-w-0 flex-col gap-2.5">
        <Link
          to={draftPath(task.id, hint)}
          viewTransition
          className="flex min-w-0 items-center gap-3 rounded-lg bg-surface py-3 pr-3 pl-3.5 shadow-md transition-shadow duration-(--dur-2) [view-transition-name:new-task-card] hover:shadow-lg"
        >
          <IconChip icon={ProjectIcon} size="sm" />
          <span className="flex min-w-0 flex-auto flex-col gap-0.5">
            <span className="truncate font-[550] text-ink">
              <TaskTitle task={task} />
            </span>
            <span className="flex min-w-0 items-center gap-1 truncate text-sm text-ink-3 [--icon:13px]">
              {project ? project.name : folder ? `No project · ${folder}` : "No project yet"}
              {machine && <span className="flex-none">· {machine.name}</span>}
              {aiProjectId && project && (
                <Sparkles aria-label={`suggested by ${by}`} className="flex-none text-accent-ink" />
              )}
              {guessedId && project && <span className="flex-none">(guessed)</span>}
              {task.description && <span className="truncate"> · {task.description.split("\n")[0]}</span>}
            </span>
          </span>
          <span className="inline-flex min-h-8 flex-none items-center gap-1.5 rounded-full px-3 text-[13px] font-[550] text-ink-2 [--icon:16px]">
            <Pencil aria-hidden />
            Edit
          </span>
        </Link>
        <MachineHint machine={machine} />
        {autoStart && (
          <p className="flex min-w-0 items-center gap-1.5 text-sm text-ink-3 [--icon:15px]">
            <CirclePlay aria-hidden className="flex-none" />
            <span className="flex-none">{autoStart}</span>
            <span className="truncate">· any change resets it</span>
          </p>
        )}
      </div>

      <div className="flex flex-col gap-8 [view-transition-name:new-task-routines]">
        {askProject && (
          <div className="flex flex-col gap-2">
            <p className="flex items-center gap-1.5 text-sm font-[550] text-ink-2">
              Project
              <span className="font-normal text-ink-3">optional</span>
            </p>
            <div role="radiogroup" aria-label="Project" className="flex flex-wrap gap-2">
              {projects.map((p) => (
                <Chip
                  key={p.id}
                  pressed={projectId === p.id}
                  onClick={() => {
                    if (task.projectId !== p.id) setProject.mutate({ projectId: p.id, folder: null });
                  }}
                  icon={PROJECT_ICON[p.kind]}
                >
                  {p.name}
                  <MachineSuffix project={p} machines={machines} />
                </Chip>
              ))}
              <Chip
                pressed={!projectId}
                onClick={() => {
                  if (ownId || !ownFolder)
                    setProject.mutate({ projectId: null, folder: defaultFolder || null });
                }}
                icon={FolderOpen}
              >
                No project
              </Chip>
            </div>
            {!projectId && (
              <FolderField
                // a saved folder resets the draft; a failed save keeps it
                key={task.folder ?? defaultFolder}
                value={folder}
                fallback={defaultFolder}
                onSave={(f) => setProject.mutate({ folder: f || null })}
              />
            )}
          </div>
        )}

        <section aria-label="Routines" aria-busy={suggesting} className="flex flex-col gap-4">
          <div className="flex min-w-0 flex-col gap-3">
            <FavoritesRow
              routines={fitting}
              selectedId={selectedRoutineId}
              onPick={(r) => choose(snapshotOf(r), `r:${r.id}`, r.category)}
              className="-my-1.5"
            />
            <GroupTabs tabs={tabs} value={tab} aiCategory={suggestion?.category} onChange={setTabPick} />
            <p
              role="status"
              className={cn(
                "flex min-w-0 items-center gap-1.5 text-sm text-ink-3 [--icon:14px]",
                suggesting && "font-[550] text-ink-2",
              )}
            >
              {suggesting || suggestion ? (
                <Sparkles
                  aria-hidden
                  className={cn("flex-none text-accent-ink", suggesting && "animate-breathe-ring")}
                />
              ) : (
                <Zap aria-hidden className="flex-none" />
              )}
              <span className="truncate">
                {suggesting
                  ? `${by} is thinking…`
                  : suggestion
                    ? `Suggested by ${by}`
                    : quick
                      ? "Best match · instant"
                      : "No match yet"}
              </span>
              {!suggesting && suggestion && suggestion.category !== tab && (
                <button
                  type="button"
                  onClick={() => setTabPick(suggestion.category)}
                  className="flex-none font-[550] text-accent-ink hover:text-ink"
                >
                  in {CATEGORY_LABEL[suggestion.category]}
                </button>
              )}
              {!suggesting &&
                (suggestion ? (
                  <button
                    type="button"
                    onClick={() => suggest.mutate(task.id)}
                    className="inline-flex flex-none items-center gap-1 font-[550] text-ink-2 [--icon:14px] hover:text-ink"
                  >
                    <RotateCw aria-hidden />
                    Ask again
                  </button>
                ) : (
                  <Button size="sm" className="flex-none" onClick={() => suggest.mutate(task.id)}>
                    <Sparkles aria-hidden className="text-accent-ink" />
                    Ask AI
                  </Button>
                ))}
              <Link
                to="/routines"
                className="ml-1.5 inline-flex flex-none items-center gap-0.5 font-[550] text-ink-2 [--icon:15px] hover:text-ink"
              >
                All {fitting.length}
                <ChevronRight aria-hidden />
              </Link>
            </p>
          </div>

          <div role="radiogroup" aria-label="Routines" className="flex flex-col gap-2.5">
            <AutoTile selected={autoSelected} onSelect={chooseAuto} />
            {chosenKey === "custom" && chosen && (
              <RoutineTile
                name={chosen.name}
                badges={<Tag tone="accent">custom</Tag>}
                steps={chosen.steps}
                selected={selectedKey === "custom"}
                stats={<span>Saved to your routines on start</span>}
                withoutIntegrations={self}
                onSelect={() => undefined}
                onEdit={() => setPopup({ kind: "custom", fromAi: false })}
                onRemove={chooseAuto}
              />
            )}
            {tailored && suggestion && aiInTab && (
              <RoutineTile
                name={tailored.base.name}
                version={tailored.base.version}
                tags={tailored.base.tags}
                badges={<Tag tone="accent">tailored</Tag>}
                why={suggestion.reason}
                ai
                steps={chosenKey === "tailored" && chosen ? chosen.steps : tailored.snapshot.steps}
                original={tailored.base.steps}
                selected={selectedKey === "tailored"}
                stats={<span>This task only</span>}
                withoutIntegrations={self}
                onSelect={() => choose(tailored.snapshot, "tailored")}
                onEdit={() => setPopup({ kind: "edit", routineId: tailored.base.id, tailored: true })}
                onRemove={chooseAuto}
              />
            )}
            {aiNew && suggestion && aiInTab && (
              <RoutineTile
                name={chosenKey === "ai-new" && chosen ? chosen.name : aiNew.name}
                badges={<Tag tone="accent">new</Tag>}
                why={suggestion.reason}
                ai
                steps={chosenKey === "ai-new" && chosen ? chosen.steps : aiNew.steps}
                selected={selectedKey === "ai-new"}
                stats={<span>Saved to your routines on start</span>}
                withoutIntegrations={self}
                onSelect={() => choose(aiNew, "ai-new")}
                onEdit={() => setPopup({ kind: "custom", fromAi: true })}
                onRemove={chooseAuto}
              />
            )}
            {shown.map((r) => {
              const tile: TileKey = `r:${r.id}`;
              const snapshot = chosenKey === tile ? chosen : null;
              const aiPicked = ai?.key === tile;
              const best = quick?.routine.id === r.id;
              return (
                <RoutineTile
                  key={r.id}
                  name={r.name}
                  version={r.version}
                  tags={r.tags}
                  badges={
                    <>
                      {best && <Tag>Best match</Tag>}
                      {r.id === project?.defaultRoutineId && <Tag>default</Tag>}
                    </>
                  }
                  why={aiPicked ? suggestion?.reason : best ? quick.reason : undefined}
                  ai={aiPicked}
                  steps={snapshot?.steps ?? r.steps}
                  original={snapshot?.modified ? r.steps : undefined}
                  edited={Boolean(snapshot?.modified)}
                  selected={selectedKey === tile}
                  stats={
                    <span>
                      <b className="num">{r.stats.runs}</b> {r.stats.runs === 1 ? "run" : "runs"}
                    </span>
                  }
                  favorite={<FavoriteButton routine={r} />}
                  withoutIntegrations={self}
                  onSelect={() => choose(snapshotOf(r), tile)}
                  onEdit={() => setPopup({ kind: "edit", routineId: r.id, tailored: false })}
                  onRemove={chooseAuto}
                />
              );
            })}
            {shown.length === 0 && tab !== "frequent" && !((tailored ?? aiNew) && aiInTab) && (
              <Card className="flex min-h-[96px] items-center justify-center">
                <EmptyState title={`No ${CATEGORY_LABEL[tab]} routines`} className="py-2">
                  {project && (
                    <>
                      None fit <ProjectName project={project} />.{" "}
                    </>
                  )}
                  Make a new one with Custom routine.
                </EmptyState>
              </Card>
            )}
            <CustomTile onClick={() => setPopup({ kind: "new" })} />
          </div>
        </section>
      </div>

      <DeleteDraftButton taskId={task.id} to="/tasks" />

      <StartBar
        task={task}
        coordinator={coordinator}
        models={models}
        canStart={Boolean(projectId || folder) && !select.isPending && !setProject.isPending}
        starting={start.isPending}
        onStart={onStart}
      />

      {popup?.kind === "edit" && editRoutine && (
        <EditRoutinePanel
          key={`${editRoutine.id}-${popup.tailored}`}
          task={task}
          routine={editRoutine}
          initial={editInitial}
          toLibrary={
            self && savedRoutine
              ? (steps) => withIntegrationStepsBack(steps, savedRoutine.steps, routines, marks)
              : undefined
          }
          onClose={() => setPopup(null)}
        />
      )}
      {popup?.kind === "custom" && (
        <CustomRoutinePanel
          task={task}
          initial={
            popup.fromAi && aiNew
              ? chosenKey === "ai-new"
                ? chosen
                : aiNew
              : chosenKey === "custom"
                ? chosen
                : null
          }
          defaultCategory={newCategory}
          onClose={() => setPopup(null)}
        />
      )}
      <RoutineFormPanel
        open={popup?.kind === "new"}
        onOpenChange={(open) => !open && setPopup(null)}
        defaultCategory={newCategory}
        submitLabel="Save and use"
        onCreated={(created) => choose(snapshotOf(created), `r:${created.id}`, created.category)}
      />
    </Page>
  );
}

/** Where a task without a project runs; saved on blur / Enter (empty = back to the default folder). */
function FolderField({
  value,
  fallback,
  onSave,
}: {
  value: string;
  fallback: string;
  onSave: (folder: string) => void;
}) {
  const id = useId();
  const local = machineById(LOCAL_ID, useMachines());
  const [draft, setDraft] = useState(value);
  const save = () => {
    const next = draft.trim() || fallback;
    setDraft(next);
    if (next !== value) onSave(next);
  };
  return (
    <Field
      label="Folder"
      htmlFor={id}
      hint="An existing folder on this computer, or the parent folder for a new project (the agent creates it there)."
    >
      <Input
        id={id}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={save}
        onKeyDown={(e) => {
          if (e.key === "Enter") save();
        }}
        placeholder={projectsRoot(local)}
        autoComplete="off"
        spellCheck={false}
      />
    </Field>
  );
}
