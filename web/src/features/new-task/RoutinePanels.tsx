import type { Routine, RoutineCategory, RoutineStep, Task, TaskRoutine } from "@shared/types";
import { GitBranch, Info, Library } from "lucide-react";
import { useId, useState } from "react";
import { toast } from "sonner";
import { Field } from "@/components/Field";
import { MarkdownTextarea } from "@/components/MarkdownTextarea";
import { ResponsivePanel } from "@/components/ResponsivePanel";
import { cleanSteps, countChanges, StepEditor } from "@/components/step-editor";
import { Tag } from "@/components/Tag";
import { TaskTitle } from "@/components/TaskTitle";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { CategoryPicker } from "@/features/routines";
import { api, errorMessage, isUnauthorized } from "@/lib/api";
import { useUpdateTask } from "./api";
import { snapshotOf } from "./model";

const NOTE = "flex items-center gap-1.5 text-[13px] text-ink-3 [--icon:14px]";

/**
 * "Edit for this task" (mock task-routine-edit.html): the shared StepEditor over the routine's steps; the
 * result is this task's snapshot only, unless "Also update the routine (vN+1)" saves it to the library too.
 * Mount it only while open (with a key), so it starts from `initial` (the task's current copy, or the AI's tailored
 * one), else the routine itself. The owner doesn't nest while setting up a task: the editor has no Routine kind
 * here, and a nested step only moves or goes.
 */
export function EditRoutinePanel({
  task,
  routine,
  initial,
  toLibrary,
  onClose,
}: {
  task: Task;
  /** As this task sees it (on Dull's own project without its integration steps). */
  routine: Routine;
  initial: TaskRoutine | null;
  /** Dull's own project: the edited steps as "Also update the routine" saves them, with the integration steps put back. */
  toLibrary?: (steps: RoutineStep[]) => RoutineStep[];
  onClose: () => void;
}) {
  const [steps, setSteps] = useState<RoutineStep[]>(() => initial?.steps ?? routine.steps);
  const [alsoRoutine, setAlsoRoutine] = useState(false);
  const [saving, setSaving] = useState(false);
  const update = useUpdateTask(task.id);
  const changes = countChanges(routine.steps, steps);
  const switchId = useId();

  async function done() {
    const clean = cleanSteps(steps);
    setSaving(true);
    try {
      // Saving the routine first lets the task's snapshot point at the new version (then it isn't "edited").
      // A plain call, not a mutation: show its error here (e.g. the server refusing a nested routine).
      const base =
        alsoRoutine && changes > 0
          ? await api
              .updateRoutine(routine.id, {
                steps: toLibrary ? toLibrary(clean) : clean,
                note: `Edited while setting up "${task.title}"`,
              })
              .catch((e: unknown) => {
                if (!isUnauthorized(e)) toast.error(errorMessage(e));
                throw e;
              })
          : routine;
      await update.mutateAsync({
        routine: {
          ...snapshotOf(base),
          whenToUse: initial?.whenToUse ?? base.whenToUse,
          guidelines: initial?.guidelines ?? base.guidelines,
          steps: clean,
        },
      });
      onClose();
    } catch {
      // toasted globally; the popup keeps the edits
    } finally {
      setSaving(false);
    }
  }

  return (
    <ResponsivePanel
      open
      onOpenChange={(open) => !open && onClose()}
      tall
      title={
        <span className="flex flex-wrap items-center gap-2">
          {routine.name}
          <Tag tone="accent">this task only</Tag>
        </span>
      }
      sub={
        <>
          <span className="num">{steps.length}</span> steps · from v{routine.version}
          {changes > 0 && (
            <>
              {" · "}
              <span className="num">{changes}</span> change{changes === 1 ? "" : "s"}
            </>
          )}
        </>
      }
      footer={
        <>
          <p className={`${NOTE} basis-full`}>
            <Info aria-hidden />
            <span>
              Changes apply to <b className="font-semibold text-ink-2">this task only</b>
            </span>
          </p>
          <label
            htmlFor={switchId}
            className="flex min-h-11 flex-auto items-center gap-3 text-[14px] text-ink-2"
          >
            <Switch
              id={switchId}
              checked={alsoRoutine}
              onCheckedChange={setAlsoRoutine}
              disabled={changes === 0}
            />
            <span>
              Also update the routine{" "}
              <span className="font-mono text-[12px] font-medium text-ink-3">v{routine.version + 1}</span>
            </span>
          </label>
          <Button variant="primary" disabled={saving || steps.length === 0} onClick={() => void done()}>
            Done
          </Button>
        </>
      }
    >
      <StepEditor
        steps={steps}
        onChange={setSteps}
        original={routine.steps}
        label={`${routine.name} steps`}
      />
    </ResponsivePanel>
  );
}

/**
 * The custom routine popup (mock task-custom.html): name, optional when-to-use, a quick step list, optional
 * guidance and the category to file it under. It is this task's routine; the server saves it to the library
 * when the task starts. Mount it only while open (with a key).
 */
export function CustomRoutinePanel({
  task,
  initial,
  defaultCategory,
  onClose,
}: {
  task: Task;
  /** Prefill: the task's current custom routine, or the AI's proposed new one. */
  initial: TaskRoutine | null;
  defaultCategory: RoutineCategory;
  onClose: () => void;
}) {
  const ids = { name: useId(), when: useId(), guide: useId() };
  const [name, setName] = useState(initial?.name ?? "");
  const [whenToUse, setWhenToUse] = useState(initial?.whenToUse ?? "");
  const [steps, setSteps] = useState<RoutineStep[]>(initial?.steps ?? []);
  const [guidelines, setGuidelines] = useState(initial?.guidelines ?? "");
  const [category, setCategory] = useState<RoutineCategory>(initial?.category ?? defaultCategory);
  const update = useUpdateTask(task.id);
  const clean = cleanSteps(steps);
  const ready = name.trim() !== "" && clean.length > 0;

  async function use() {
    const routine: TaskRoutine = {
      routineId: null,
      name: name.trim(),
      whenToUse: whenToUse.trim(),
      steps: clean,
      guidelines: guidelines.trim(),
      baseVersion: null,
      modified: true,
      custom: true,
      category,
    };
    try {
      await update.mutateAsync({ routine });
      onClose();
    } catch {
      // toasted globally; the popup keeps what was typed
    }
  }

  return (
    <ResponsivePanel
      open
      onOpenChange={(open) => !open && onClose()}
      tall
      title="Custom routine"
      sub={
        <>
          For <TaskTitle task={task} />
        </>
      }
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <span className="flex-auto" />
          <Button variant="primary" disabled={!ready || update.isPending} onClick={() => void use()}>
            Use for this task
          </Button>
        </>
      }
    >
      <form
        className="flex flex-col gap-5"
        onSubmit={(e) => {
          e.preventDefault();
          if (ready) void use();
        }}
      >
        <Field label="Name" htmlFor={ids.name}>
          <Input
            id={ids.name}
            autoComplete="off"
            placeholder="e.g. dark-mode"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </Field>
        <Field label="When to use" optional htmlFor={ids.when}>
          <Input
            id={ids.when}
            autoComplete="off"
            placeholder="One line"
            value={whenToUse}
            onChange={(e) => setWhenToUse(e.target.value)}
          />
        </Field>
        <Field label="Category">
          <CategoryPicker value={category} onChange={setCategory} />
        </Field>
        <Field label="Steps">
          <StepEditor steps={steps} onChange={setSteps} quickAdd label="Custom routine steps" />
        </Field>
        <Field label="Guidance" optional htmlFor={ids.guide}>
          <MarkdownTextarea
            id={ids.guide}
            rows={3}
            placeholder="Rules for the coordinator, e.g. no new packages"
            value={guidelines}
            onChange={(e) => setGuidelines(e.target.value)}
          />
        </Field>
        <div className="flex flex-col gap-1">
          <p className={NOTE}>
            <GitBranch aria-hidden />
            Coordinator may divert when needed
          </p>
          <p className={NOTE}>
            <Library aria-hidden />
            Saved to your routines when the task starts
          </p>
        </div>
      </form>
    </ResponsivePanel>
  );
}
