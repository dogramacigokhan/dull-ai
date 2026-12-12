import type { Task } from "@shared/types";
import { useState } from "react";
import { useNavigate } from "react-router";
import { routinePickPath } from "./nav";
import {
  useCompleteTask,
  useDeleteTask,
  useMoveToDraft,
  usePauseTask,
  useResumeTask,
  useStopTask,
} from "./taskActions";
import { taskControls, type Control } from "./taskControls";

export type TaskControls = ReturnType<typeof useTaskControls>;

/**
 * The task ⋯ menu's controls (lib/taskControls.ts rules) for a host: the task panel footer and the task chat header. The
 * host calls this, so the mutations outlive the menu (its content unmounts on close), renders `TaskControlItems` in its
 * DropdownMenuContent and passes `onOpenChange` to its DropdownMenu: a closed menu forgets a first Delete tap.
 * `onDeleted` runs once a delete went through (the task chat leaves its page).
 */
export function useTaskControls(task: Task, { onDeleted }: { onDeleted?: () => void } = {}) {
  const navigate = useNavigate();
  const pause = usePauseTask(task.id);
  const resume = useResumeTask(task.id);
  const complete = useCompleteTask(task.id);
  const toDraft = useMoveToDraft(task.id);
  const stop = useStopTask(task.id);
  const remove = useDeleteTask(task.id);
  const [confirmDelete, setConfirmDelete] = useState(false);

  /**
   * Runs a control; false = keep the menu open (Delete's first tap asks again in place). Move to draft and Delete end
   * this task, so the host may unmount before the answer: they follow up on the promise, not on mutate's callbacks.
   * Errors toast globally.
   */
  function act(control: Control): boolean {
    switch (control) {
      case "pause":
        pause.mutate();
        break;
      case "resume":
      case "retry":
        resume.mutate();
        break;
      case "markDone":
        complete.mutate();
        break;
      case "moveToDraft":
        toDraft.mutateAsync().then(
          (draft) => void navigate(routinePickPath(draft.id)),
          () => undefined,
        );
        break;
      case "stop":
        stop.mutate(true);
        break;
      case "removeFromQueue":
        stop.mutate(false);
        break;
      case "delete":
        if (!confirmDelete) {
          setConfirmDelete(true);
          return false;
        }
        remove.mutateAsync().then(onDeleted, () => undefined);
        break;
    }
    return true;
  }

  return {
    /** In display order, the destructive ones last. */
    items: taskControls(task),
    /** One of them is on its way: every item waits. */
    busy: [pause, resume, complete, toDraft, stop, remove].some((m) => m.isPending),
    /** Delete was tapped once: the item says "Tap again to delete". */
    confirmDelete,
    act,
    onOpenChange: (open: boolean) => {
      if (!open) setConfirmDelete(false);
    },
  };
}
