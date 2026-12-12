import { taskMachine } from "@shared/folders";
import { scriptOnlyText } from "@shared/params";
import type { Task } from "@shared/types";
import { SquareTerminal } from "lucide-react";
import { machineById } from "@/lib/machines";
import { useMachines } from "@/lib/state";
import { cn } from "@/lib/utils";
import { Tag } from "./Tag";

/**
 * Where the agent would show on a build no agent touched (@shared/params isScriptOnly): a terminal tag "Scripts on Mac ·
 * no agent", plus " · 0 tokens" with `tokens`.
 */
export function ScriptsTag({
  task,
  tokens = false,
  className,
}: {
  task: Pick<Task, "projectId" | "machineId">;
  tokens?: boolean;
  className?: string;
}) {
  const text = scriptOnlyText(machineById(taskMachine(task), useMachines()).name, tokens);
  return (
    <Tag icon={SquareTerminal} title={text} className={cn("min-w-0", className)}>
      <span className="truncate">{text}</span>
    </Tag>
  );
}
