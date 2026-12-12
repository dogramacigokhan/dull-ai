import { Clock, Pencil, Trash2, Zap } from "lucide-react";
import type { QueuedState } from "@/lib/queued";
import { useSendQueuedNow, useWithdrawQueued } from "@/lib/taskActions";
import { cn } from "@/lib/utils";
import { Tag } from "./Tag";
import { Button } from "./ui/button";

const ACTION = "text-ink-3 max-lg:size-10 [--icon:16px]";

export function QueuedMark({
  taskId,
  seq,
  state,
  className,
}: {
  taskId: string;
  seq: number;
  state: QueuedState;
  className?: string;
}) {
  const withdraw = useWithdrawQueued(taskId);
  const now = useSendQueuedNow(taskId);
  return (
    <div className={cn("flex items-center gap-1", className)}>
      <Tag tone="neutral" icon={Clock} title="Waiting for the agent to read it">
        Queued
      </Tag>
      <Button
        size="sm"
        variant="ghost"
        title="Interrupt the agent so it reads this now"
        disabled={now.isPending}
        onClick={() => now.mutate(seq)}
        className="text-ink-3 max-lg:min-h-10"
      >
        <Zap aria-hidden />
        Send now
      </Button>
      {state === "withdrawable" && (
        <>
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label="Edit queued message"
            title="Edit: back to the message box, with the later queued messages"
            disabled={withdraw.isPending}
            onClick={() => withdraw.mutate({ seq, andLater: true })}
            className={ACTION}
          >
            <Pencil aria-hidden />
          </Button>
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label="Delete queued message"
            title="Delete"
            disabled={withdraw.isPending}
            onClick={() => withdraw.mutate({ seq, andLater: false })}
            className={ACTION}
          >
            <Trash2 aria-hidden />
          </Button>
        </>
      )}
    </div>
  );
}
