import type { Task } from "@shared/types";
import { showsAccounts } from "./accounts";
import { cn } from "@/lib/utils";
import { useAccounts } from "./api";
import { TaskAccountChip } from "./TaskAccountChip";

export function TaskAccountControls({ task, className }: { task: Task; className?: string }) {
  const accounts = useAccounts();
  if (!showsAccounts(accounts, task)) return null;
  return (
    <span className={cn("inline-flex flex-none items-center", className)}>
      <TaskAccountChip task={task} accounts={accounts} />
    </span>
  );
}
