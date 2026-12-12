import type { Routine } from "@shared/types";
import { Info } from "lucide-react";
import { useId, useState } from "react";
import { Field } from "@/components/Field";
import { ResponsivePanel } from "@/components/ResponsivePanel";
import { cleanSteps, countChanges, isIncomplete, StepEditor } from "@/components/step-editor";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useUpdateRoutine } from "./api";

/** Edit the routine's steps in the shared StepEditor; saving makes version N+1 (mock routine-detail #edit-steps). */
export function EditStepsPanel({
  routine,
  open,
  onOpenChange,
}: {
  routine: Routine;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [steps, setSteps] = useState(routine.steps);
  const [note, setNote] = useState("");
  const noteId = useId();
  const update = useUpdateRoutine(routine.id);
  const changes = countChanges(routine.steps, cleanSteps(steps));
  // untitled, a script without a command or a routine step without a routine
  const incomplete = steps.some(isIncomplete);

  // Each opening starts from the saved steps (adjusting state on a prop change during render, not an effect).
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setSteps(routine.steps);
      setNote("");
    }
  }

  function save() {
    update.mutate(
      { steps: cleanSteps(steps), note: note.trim() || "Edited steps" },
      { onSuccess: () => onOpenChange(false) },
    );
  }

  return (
    <ResponsivePanel
      open={open}
      onOpenChange={onOpenChange}
      tall
      title={
        <span className="flex items-baseline gap-2">
          {routine.name}
          <span className="font-mono text-[12px] font-medium text-ink-3">
            v{routine.version} → v{routine.version + 1}
          </span>
        </span>
      }
      sub={
        <>
          <span className="num">{steps.length}</span> steps
          {changes > 0 && (
            <>
              {" · "}
              <span className="num">{changes}</span> unsaved {changes === 1 ? "change" : "changes"}
            </>
          )}
        </>
      }
      footer={
        <>
          <p className="flex min-w-0 flex-auto items-center gap-2 text-[13px] text-ink-3 [--icon:15px]">
            <Info aria-hidden />
            <span>Running tasks keep their snapshot</span>
          </p>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Discard
          </Button>
          <Button variant="primary" onClick={save} disabled={changes === 0 || incomplete || update.isPending}>
            Save as v{routine.version + 1}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-5">
        <StepEditor
          steps={steps}
          onChange={setSteps}
          original={routine.steps}
          nesting={{ selfId: routine.id }}
        />
        <Field label="Version note" htmlFor={noteId} optional>
          <Input
            id={noteId}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="What changed and why"
          />
        </Field>
      </div>
    </ResponsivePanel>
  );
}
