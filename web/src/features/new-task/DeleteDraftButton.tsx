import { Trash2 } from "lucide-react";
import { useState } from "react";
import { useNavigate } from "react-router";
import { ResponsivePanel } from "@/components/ResponsivePanel";
import { Button } from "@/components/ui/button";
import { useDeleteTask } from "@/lib/taskActions";

/**
 * "Delete task" on a saved draft's pages (Describe, Pick a routine; owner, 2026-12-06): a small red button at the bottom
 * left of the content, never full width and away from Start, that asks in a dialog first. A confirmed delete leaves for
 * `to`, replacing the page in the history (Back doesn't return to the deleted draft). The describe form's `autoSave` is
 * held first, so no save 404s on the deleted draft or makes it again.
 */
export function DeleteDraftButton({
  taskId,
  to,
  autoSave,
}: {
  taskId: string;
  to: string;
  autoSave?: { hold: () => Promise<void>; release: () => void };
}) {
  const navigate = useNavigate();
  const remove = useDeleteTask(taskId);
  const [open, setOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);

  // The task_deleted event may unmount this page before the answer: the promise still settles, so the navigation runs.
  async function confirm() {
    setDeleting(true);
    await autoSave?.hold();
    try {
      await remove.mutateAsync();
    } catch {
      autoSave?.release(); // toasted globally; the dialog stays for another try
      setDeleting(false);
      return;
    }
    void navigate(to, { replace: true });
  }

  return (
    <>
      <Button variant="danger" size="sm" className="self-start" onClick={() => setOpen(true)}>
        <Trash2 aria-hidden />
        Delete task
      </Button>
      <ResponsivePanel
        open={open}
        onOpenChange={setOpen}
        title="Delete this task?"
        footer={
          <>
            <Button variant="ghost" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <span className="flex-1" />
            <Button variant="danger" disabled={deleting} onClick={() => void confirm()}>
              <Trash2 aria-hidden />
              Delete
            </Button>
          </>
        }
      >
        <p className="text-[14px] text-ink-2">It&apos;s deleted for good, with its attachments.</p>
      </ResponsivePanel>
    </>
  );
}
