import type { Task } from "@shared/types";
import { ListRestart, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useRefreshSteps } from "@/lib/taskActions";
import { canRefreshSteps } from "@/lib/tasks";
import { cn } from "@/lib/utils";

/**
 * Asks the coordinator to rewrite the step list (no confirmation). Off while the request waits for it (Task.stepsRefresh);
 * the title sits on the wrapper because a disabled button gets no hover.
 */
export function RefreshStepsButton({ task, className }: { task: Task; className?: string }) {
  const refresh = useRefreshSteps(task.id);
  if (!canRefreshSteps(task)) return null;
  const waiting = Boolean(task.stepsRefresh) || refresh.isPending;
  return (
    <span
      className={cn("inline-flex flex-none", className)}
      title={waiting ? "Asked the coordinator. It updates the steps at its next break." : undefined}
    >
      <Button size="sm" disabled={waiting} onClick={() => refresh.mutate()}>
        {waiting ? (
          <RefreshCw aria-hidden className="motion-safe:animate-spin" />
        ) : (
          <ListRestart aria-hidden />
        )}
        {waiting ? "Updating steps…" : "Refresh steps"}
      </Button>
    </span>
  );
}
