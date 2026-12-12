import { defaultMachine, folderOn, taskMachine } from "@shared/folders";
import type { Machine, Project, Task, Usage } from "@shared/types";
import { ArrowRight, Check, Paperclip, Sparkles } from "lucide-react";
import { useId, useRef, useState, type FormEvent } from "react";
import { Navigate, useLocation, useNavigate, useSearchParams } from "react-router";
import { toast } from "sonner";
import { AttachmentTray } from "@/components/attachments/AttachmentTray";
import { Card } from "@/components/Card";
import { Chip } from "@/components/Chip";
import { EmptyState } from "@/components/EmptyState";
import { Field } from "@/components/Field";
import { InfoTip } from "@/components/InfoTip";
import { PROJECT_ICON } from "@/components/labels";
import { MarkdownTextarea } from "@/components/MarkdownTextarea";
import { Page, PageHeader } from "@/components/PageHeader";
import { StartField } from "@/components/StartField";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { taskChatPath } from "@/features/messages";
import { extDraftExt, Slot } from "@/ext";
import { errorMessage, isUnauthorized } from "@/lib/api";
import { pastedFiles } from "@/lib/attachments";
import {
  LOCAL_ID,
  machineById,
  machinesOf,
  pairedMachines,
  projectMachines,
  remoteMachineOf,
} from "@/lib/machines";
import { afterCandidates, resolveStart, startPickOf, usageResetChip } from "@/lib/schedule";
import { useAppState } from "@/lib/state";
import { useAttachments, useFileDrop } from "@/lib/useAttachments";
import { useNow } from "@/lib/useNow";
import { cn } from "@/lib/utils";
import { useSuggest } from "./api";
import { DeleteDraftButton } from "./DeleteDraftButton";
import { ActionBar, BackLink, Stepper } from "./Flow";
import { MachineHint, MachineSuffix, MachineSwitch } from "./MachineHint";
import { draftPath, fallbackTitle, pickPath, ROUTINE_PARAM } from "./model";
import { useDraftSave, type DraftSaveStatus } from "./useDraftSave";

/**
 * /new (mock task-new.html): describe the task and when it starts (now, after a task, at a time), then "Pick a routine"
 * saves the draft (with Settings.autoAskAi also asks AI for a routine, and a project when none is picked) and goes to
 * /tasks/:id/routine. The form also saves itself as it's typed in (useDraftSave). `?task=<id>` edits a draft; `?routine=`
 * (model.ts ROUTINE_PARAM) goes on to the pick, which starts on that routine (no AI pick is asked for then). Once the
 * draft is saved, "Delete task" (DeleteDraftButton) sits under the form.
 */
export function NewTaskPage() {
  const [params] = useSearchParams();
  const location = useLocation();
  const draftId = params.get("task");
  const hint = params.get(ROUTINE_PARAM);
  const state = useAppState((s) => ({
    projects: s.projects,
    machines: machinesOf(s),
    task: draftId ? s.tasks.find((t) => t.id === draftId) : undefined,
    tasks: s.tasks,
    usage: s.usage,
    autoAskAi: s.settings.autoAskAi,
  }));

  if (state.isPending)
    return (
      <Page narrow>
        <PageHeader title="New task" />
        <Skeleton className="h-80 w-full rounded-lg" />
      </Page>
    );
  if (state.isError)
    return (
      <Page narrow>
        <PageHeader title="New task" />
        <Card>
          <EmptyState
            title="Couldn't load projects"
            tone="red"
            action={<Button onClick={() => void state.refetch()}>Retry</Button>}
          >
            {errorMessage(state.error)}
          </EmptyState>
        </Card>
      </Page>
    );
  const { projects, machines, task, tasks, usage, autoAskAi } = state.data;
  if (draftId && task && task.status !== "draft") return <Navigate to={taskChatPath(task.id)} replace />;
  // One form per visit: a draft by its id, a fresh one each time /new opens. A fresh form's first save moves the URL to
  // its draft (?task=, replaced) and hands its key on in the location state, so the form stays as it is.
  const formKey = formKeyOf(location.state) ?? task?.id ?? location.key;
  return (
    <DescribeForm
      key={formKey}
      formKey={formKey}
      projects={projects}
      machines={machines}
      tasks={tasks}
      usage={usage}
      draft={task}
      autoAskAi={autoAskAi}
      hint={hint}
    />
  );
}

/** The key a fresh form handed on with its first save (location.state.form), or null. */
const formKeyOf = (state: unknown) =>
  state && typeof state === "object" && "form" in state && typeof state.form === "string" ? state.form : null;

function DescribeForm({
  formKey,
  projects,
  machines,
  tasks,
  usage,
  draft,
  autoAskAi,
  hint,
}: {
  /** Its key in NewTaskPage, handed on when its first save moves the URL to the draft. */
  formKey: string;
  projects: Project[];
  machines: Machine[];
  /** Every task (the ones it can wait for). */
  tasks: Task[];
  /** The plan's usage ("Usage resets 17:00" under At a time). */
  usage: Usage;
  draft: Task | undefined;
  /** Settings.autoAskAi: "Pick a routine" also asks AI (else the pick page shows the instant best match). */
  autoAskAi: boolean;
  /** The routine the pick starts on (`?routine=`), or null. */
  hint: string | null;
}) {
  const navigate = useNavigate();
  const now = useNow();
  // the draft as the form opened (none = a new task): the header and the extensions' options stay as they were after a save
  const [opened] = useState(draft);
  const ids = { title: useId(), desc: useId(), worktree: useId() };
  const [title, setTitle] = useState(draft?.title ?? "");
  const [description, setDescription] = useState(draft?.description ?? "");
  const [projectId, setProjectId] = useState<string | null>(draft?.projectId ?? null);
  // the computer the owner picked; it holds while the picked project has a folder there, else the project's default
  const [pickedMachine, setPickedMachine] = useState<string | null>(draft ? taskMachine(draft) : null);
  const suggest = useSuggest();
  const [submitting, setSubmitting] = useState(false);
  // the description's files (d-0096): upload as they're added; saving waits until none is on its way up
  const files = useAttachments({ initial: draft?.attachments });
  const { dropping, dropProps } = useFileDrop((dropped) => files.add(dropped));
  const picker = useRef<HTMLInputElement>(null);
  const busy = submitting || files.uploading;
  const suggested = draft?.routineSuggestion?.projectId ?? null;
  const project = projects.find((p) => p.id === projectId);
  const machineId = !project
    ? LOCAL_ID
    : pickedMachine && folderOn(project, pickedMachine)
      ? pickedMachine
      : (defaultMachine(project) ?? LOCAL_ID);
  const computers = project && pairedMachines(machines).length > 0 ? projectMachines(project, machines) : [];
  const [worktree, setWorktree] = useState(draft?.worktree ?? false);
  const onThisPc = machineId === LOCAL_ID;
  // the extensions' options ("newTask.option"), each one's part under its id; what they send: their draftExt
  const [ext, setExtState] = useState<Readonly<Record<string, unknown>>>({});
  const setExt = (id: string, value: unknown) => setExtState((all) => ({ ...all, [id]: value }));
  const [startPick, setStartPick] = useState(() => startPickOf(draft));
  // the form's fields as the draft keeps them (PATCH replaces the attachment list, so it always goes)
  const fields = {
    title: title.trim(),
    description: description.trim(),
    projectId,
    machineId: onThisPc ? null : machineId,
    worktree: onThisPc && worktree,
    attachments: files.ready,
    ext: extDraftExt(ext, { local: onThisPc }),
  };
  // Auto-save leaves the start pick to the buttons: a chip like "in 1 h" moves with the clock.
  const drafts = useDraftSave({
    draftId: draft?.id ?? null,
    auto: { ...fields, title: fields.title || fallbackTitle(fields.description) },
    onCreated: (task) => navigate(draftPath(task.id, hint), { replace: true, state: { form: formKey } }),
  });
  const candidates = afterCandidates(tasks, projectId ?? "").filter((t) => t.id !== drafts.id);
  const schedule = resolveStart(startPick, candidates, now);
  // Close, and where a deleted draft leaves for
  const closeTo = opened ? "/tasks" : "/";

  async function save(): Promise<Task | null> {
    if (!fields.title) {
      toast.error("Give the task a title.");
      return null;
    }
    if (!schedule.ok) return null; // the Start field says why
    if (files.uploading) return null; // the buttons are off until the files are up
    setSubmitting(true);
    try {
      // Now = both null (a draft's earlier pick is cleared)
      return await drafts.save({ ...fields, startAt: schedule.startAt, startAfter: schedule.startAfter });
    } catch (error) {
      if (!isUnauthorized(error)) toast.error(errorMessage(error)); // the form keeps what was typed
      return null;
    } finally {
      setSubmitting(false);
    }
  }

  async function pickRoutine(e: FormEvent) {
    e.preventDefault();
    const task = await save();
    if (!task) return;
    // runs on while the next page shows it; a hinted routine needs no AI pick
    if (autoAskAi && !hint && !task.routineSuggestion) suggest.mutate(task.id);
    void navigate(pickPath(task.id, hint), { viewTransition: true });
  }

  async function saveDraft() {
    const task = await save();
    if (!task) return;
    toast("Draft saved");
    void navigate("/tasks");
  }

  return (
    <Page narrow>
      <PageHeader
        eyebrow={<BackLink to={closeTo} label="Close" close />}
        title={opened ? "Edit task" : "New task"}
        meta={<Stepper at={0} />}
      />
      <form id="describe" onSubmit={(e) => void pickRoutine(e)}>
        <Card
          {...dropProps}
          className={cn(
            "flex flex-col gap-6 p-6 [view-transition-name:new-task-card] lg:p-6",
            dropping && "outline-2 outline-offset-2 outline-accent outline-dashed",
          )}
        >
          <Field label="Title" htmlFor={ids.title}>
            <Input
              id={ids.title}
              autoComplete="off"
              autoFocus={!draft}
              required
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              className="min-h-[52px] text-xl font-semibold tracking-[-0.015em]"
            />
          </Field>
          <Field label="What should happen" htmlFor={ids.desc}>
            <MarkdownTextarea
              id={ids.desc}
              rows={5}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              onPaste={(e) => {
                const pasted = pastedFiles(e.clipboardData);
                if (pasted.length === 0) return; // a text paste stays a text paste
                e.preventDefault();
                files.add(pasted);
              }}
              placeholder="What to change, what done looks like, anything to avoid"
            />
            <AttachmentTray items={files.items} onRemove={files.remove} onRetry={files.retry} wrap />
            <div className="flex items-center gap-3">
              <Button size="sm" onClick={() => picker.current?.click()}>
                <Paperclip aria-hidden />
                Attach files
              </Button>
              {files.uploading && <span className="text-xs text-ink-3">Uploading… saving waits for it</span>}
              <input
                ref={picker}
                type="file"
                multiple
                hidden
                tabIndex={-1}
                onChange={(e) => {
                  files.add(e.currentTarget.files ?? []);
                  e.currentTarget.value = ""; // the same file can be picked again
                }}
              />
            </div>
          </Field>
          <Field
            label={
              <>
                Project
                <span className="font-normal text-ink-3">optional</span>
                <InfoTip label="About the project">
                  Leave it empty and the app guesses one from the text, or AI suggests one when it picks the
                  routine. Without a project, the task runs in a folder you choose on the next page. Routines
                  are filtered by the project&apos;s kind.
                </InfoTip>
              </>
            }
          >
            <div role="radiogroup" aria-label="Project" className="flex flex-wrap gap-2">
              {projects.map((p) => (
                <Chip
                  key={p.id}
                  pressed={projectId === p.id}
                  onClick={() => setProjectId(projectId === p.id ? null : p.id)}
                  icon={PROJECT_ICON[p.kind]}
                >
                  {p.name}
                  <MachineSuffix project={p} machines={machines} />
                  {p.id === suggested && <Sparkles aria-label="suggested" className="text-accent-ink" />}
                </Chip>
              ))}
              {projects.length === 0 && (
                <p className="text-sm text-ink-3">No projects yet: add one under Projects.</p>
              )}
            </div>
            <MachineSwitch options={computers} value={machineId} onChange={setPickedMachine} />
            <MachineHint machine={remoteMachineOf({ projectId, machineId }, machines)} />
            <Slot name="newTask.option" draft={opened} local={onThisPc} ext={ext} setExt={setExt} />
          </Field>
          <div className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1">
            <Switch
              id={ids.worktree}
              checked={onThisPc && worktree}
              disabled={!onThisPc}
              onCheckedChange={setWorktree}
            />
            <span className="flex items-center gap-1.5 text-sm font-[550] text-ink-2">
              <label htmlFor={ids.worktree}>Work in a new worktree</label>
              <InfoTip label="About the worktree">
                A fresh branch from origin in .claude/worktrees/, sparse when the project&apos;s Claude
                settings say so. The app makes it with git when the task starts (no tokens) and leaves it on
                disk when the task ends.
              </InfoTip>
            </span>
            {!onThisPc && (
              <span className="text-xs text-ink-3">
                Only on this PC (runs on {machineById(machineId, machines).name})
              </span>
            )}
          </div>
          <StartField
            noun="task"
            pick={startPick}
            onPick={setStartPick}
            choice={schedule}
            candidates={candidates}
            project={project}
            machine={machineById(machineId, machines)}
            machines={machines}
            extraChips={(render) => {
              // "Usage resets 17:00"; an extension names the plan the task would run on ("newTask.resetChip")
              const chip = (of: Usage, name?: string) => {
                const reset = usageResetChip(of, now, name);
                return reset && render(reset);
              };
              return (
                <Slot
                  name="newTask.resetChip"
                  draft={opened}
                  ext={ext}
                  local={onThisPc}
                  usage={usage}
                  now={now}
                  chip={chip}
                  fallback={chip(usage)}
                />
              );
            }}
            now={now}
          />
        </Card>
      </form>
      {drafts.id && <DeleteDraftButton taskId={drafts.id} to={closeTo} autoSave={drafts} />}
      <ActionBar>
        <Button variant="ghost" disabled={busy || !schedule.ok} onClick={() => void saveDraft()}>
          Save draft
        </Button>
        <SaveStatus status={drafts.status} />
        <Button
          type="submit"
          form="describe"
          variant="primary"
          size="lg"
          disabled={busy || !title.trim() || !schedule.ok}
        >
          Pick a routine
          <ArrowRight aria-hidden />
        </Button>
      </ActionBar>
    </Page>
  );
}

/** Auto-save's state between the buttons; it also fills the space between them. */
function SaveStatus({ status }: { status: DraftSaveStatus }) {
  return (
    <span
      aria-live="polite"
      className="flex min-w-0 flex-auto items-center gap-1 text-xs text-ink-3 [--icon:14px]"
    >
      {status === "saving" && "Saving…"}
      {status === "saved" && (
        <>
          <Check aria-hidden />
          Saved
        </>
      )}
      {status === "failed" && <span className="text-red-ink">Not saved</span>}
    </span>
  );
}
