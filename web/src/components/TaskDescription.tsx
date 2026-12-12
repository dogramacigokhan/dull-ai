import type { Task } from "@shared/types";
import { hasDescription } from "@/lib/tasks";
import { cn } from "@/lib/utils";
import { AttachmentList } from "./attachments/AttachmentList";
import { ClampedMarkdown } from "./ClampedMarkdown";

const SEE = ["See more", "See less"] as const;

/**
 * The task's description as the owner wrote it (the task panel): read-only GitHub markdown on a quiet surface, a few
 * lines and "See more" for the rest, then its files (d-0096). Nothing for an empty description without files.
 */
export function TaskDescription({ task }: { task: Pick<Task, "id" | "description" | "attachments"> }) {
  const text = task.description.trim() !== "";
  if (!hasDescription(task)) return null;
  return (
    <section
      aria-label="Task description"
      className="min-w-0 rounded-[20px] bg-fill px-4 py-2.5 text-[14px] leading-[1.45] text-ink"
    >
      {/* a fresh (closed) toggle per task: the panel stays mounted across tasks */}
      {text && <ClampedMarkdown key={task.id} text={task.description} clamp="max-h-[5.8em]" labels={SEE} />}
      <AttachmentList attachments={task.attachments} className={cn("my-1", text && "mt-2")} />
    </section>
  );
}
