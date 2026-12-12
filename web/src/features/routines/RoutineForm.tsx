import type { Routine, RoutineCategory, RoutineStep } from "@shared/types";
import { useId, useState } from "react";
import { useNavigate } from "react-router";
import { Field } from "@/components/Field";
import { MarkdownTextarea } from "@/components/MarkdownTextarea";
import { ResponsivePanel } from "@/components/ResponsivePanel";
import { TagInput } from "@/components/TagInput";
import { cleanSteps, StepEditor } from "@/components/step-editor";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useCreateRoutine, useUpdateRoutine } from "./api";
import { CategoryPicker } from "./CategoryPicker";
import { TagsTip } from "./RoutineAbout";

/**
 * New routine (name, category, tags, when to use, steps, guidelines) or edit an existing one's name, when to use and
 * guidelines (a content change saves a new version, with an optional note). Steps have their own editor.
 */
export function RoutineFormPanel({
  open,
  onOpenChange,
  routine,
  defaultCategory,
  submitLabel,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Absent = a new routine. */
  routine?: Routine;
  defaultCategory?: RoutineCategory;
  submitLabel?: string;
  /** Called with the saved new routine instead of opening its page. */
  onCreated?: (routine: Routine) => void;
}) {
  const formId = useId();
  const navigate = useNavigate();
  const create = useCreateRoutine();
  const update = useUpdateRoutine(routine?.id ?? "");
  const pending = create.isPending || update.isPending;

  function save(values: Values) {
    if (pending) return;
    const close = () => onOpenChange(false);
    if (routine) {
      const { name, whenToUse, guidelines, note } = values;
      update.mutate({ name, whenToUse, guidelines, note: note || undefined }, { onSuccess: close });
    } else {
      const { note: _note, ...body } = values;
      create.mutate(body, {
        onSuccess: (created) => {
          close();
          if (onCreated) onCreated(created);
          else void navigate(`/routines/${encodeURIComponent(created.id)}`);
        },
      });
    }
  }

  return (
    <ResponsivePanel
      open={open}
      onOpenChange={onOpenChange}
      title={routine ? `Edit ${routine.name}` : "New routine"}
      sub={routine ? "When to use or guidelines changes save a new version" : "Saved to the library"}
      tall
      footer={
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <span className="flex-1" />
          <Button type="submit" form={formId} variant="primary" disabled={pending}>
            {submitLabel ?? (routine ? "Save" : "Create")}
          </Button>
        </>
      }
    >
      {/* Mounted only while open, so each opening starts from the saved values. */}
      <RoutineForm formId={formId} routine={routine} defaultCategory={defaultCategory} onSave={save} />
    </ResponsivePanel>
  );
}

interface Values {
  name: string;
  category: RoutineCategory;
  tags: string[];
  whenToUse: string;
  guidelines: string;
  steps: RoutineStep[];
  note: string;
}

function RoutineForm({
  formId,
  routine,
  defaultCategory = "quick",
  onSave,
}: {
  formId: string;
  routine?: Routine;
  defaultCategory?: RoutineCategory;
  onSave: (values: Values) => void;
}) {
  const id = useId();
  const [name, setName] = useState(routine?.name ?? "");
  const [category, setCategory] = useState<RoutineCategory>(routine?.category ?? defaultCategory);
  const [tags, setTags] = useState<string[]>([]);
  const [whenToUse, setWhenToUse] = useState(routine?.whenToUse ?? "");
  const [guidelines, setGuidelines] = useState(routine?.guidelines ?? "");
  const [steps, setSteps] = useState<RoutineStep[]>([]);
  const [note, setNote] = useState("");
  return (
    <form
      id={formId}
      className="flex flex-col gap-5"
      onSubmit={(e) => {
        e.preventDefault();
        if (!name.trim()) return;
        onSave({
          name: name.trim(),
          category,
          tags,
          whenToUse: whenToUse.trim(),
          guidelines: guidelines.trim(),
          steps: cleanSteps(steps),
          note: note.trim(),
        });
      }}
    >
      <Field label="Name" htmlFor={`${id}-name`}>
        <Input
          id={`${id}-name`}
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="e.g. bug-fix"
          required
          autoFocus={!routine}
        />
      </Field>
      {!routine && (
        <Field label="Category">
          <CategoryPicker value={category} onChange={setCategory} />
        </Field>
      )}
      {!routine && (
        <Field
          label={
            <>
              Tags
              <TagsTip />
            </>
          }
          htmlFor={`${id}-tags`}
          optional
        >
          <TagInput id={`${id}-tags`} label="Tags" value={tags} onChange={setTags} />
        </Field>
      )}
      <Field
        label="When to use"
        htmlFor={`${id}-when`}
        hint="Opus reads this when it suggests a routine for a task"
      >
        <MarkdownTextarea
          id={`${id}-when`}
          rows={2}
          className="min-h-11"
          value={whenToUse}
          onChange={(e) => setWhenToUse(e.target.value)}
          placeholder="One line: the tasks this fits"
        />
      </Field>
      {!routine && (
        <Field label="Steps">
          <StepEditor steps={steps} onChange={setSteps} quickAdd />
        </Field>
      )}
      <Field label="Guidelines" htmlFor={`${id}-guide`} optional>
        <MarkdownTextarea
          id={`${id}-guide`}
          rows={4}
          value={guidelines}
          onChange={(e) => setGuidelines(e.target.value)}
          placeholder="- One rule per line"
        />
      </Field>
      {routine && (
        <Field label="Version note" htmlFor={`${id}-note`} optional>
          <Input
            id={`${id}-note`}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="What changed and why"
          />
        </Field>
      )}
    </form>
  );
}
