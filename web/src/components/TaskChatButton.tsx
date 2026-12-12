import { isScriptOnly } from "@shared/params";
import type { Task } from "@shared/types";
import { MessageCircle } from "lucide-react";
import type { MouseEvent } from "react";
import { useNavigate } from "react-router";
import { Button } from "./ui/button";
import { taskChatPath } from "@/lib/nav";

/**
 * The chat icon: opens the task chat. A button, not a link: task tiles and rows are links themselves, so
 * the click stops here (no link inside a link). Nothing for a task that never started (no coordinator yet), nor for a
 * build no agent touched (isScriptOnly: scripts only, nobody to chat with).
 */
export function TaskChatButton({
  task,
  size = "icon-sm",
  className,
}: {
  task: Pick<Task, "id" | "startedAt" | "build" | "sessionId" | "turns">;
  size?: "icon" | "icon-sm";
  className?: string;
}) {
  const navigate = useNavigate();
  if (!task.startedAt || isScriptOnly(task)) return null;
  const open = (e: MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    void navigate(taskChatPath(task.id));
  };
  return (
    <Button
      size={size}
      aria-label="Open chat"
      title="Chat with the coordinator"
      className={className}
      onClick={open}
    >
      <MessageCircle aria-hidden />
    </Button>
  );
}
