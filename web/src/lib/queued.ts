import type { Task, TaskEvent } from "@shared/types";

export type QueuedState = "queued" | "withdrawable";

export function queuedState(queued: Task["queuedInputs"], seq: number): QueuedState | undefined {
  const input = queued?.find((q) => q.seq === seq);
  return input ? (input.withdrawable ? "withdrawable" : "queued") : undefined;
}

export function withdrawnSeqs(rows: readonly { event: TaskEvent }[]): Set<number> {
  const seqs = new Set<number>();
  for (const { event } of rows) if (event.kind === "user_withdrawn") seqs.add(event.seq);
  return seqs;
}
