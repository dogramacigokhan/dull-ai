// The owner's messages waiting in a live session's input queue (Task.queuedInputs, docs/PRODUCT.md §29), pure. The CLI says
// where each pushed message is with command_lifecycle frames (capability msg_lifecycle_v1); both they and
// Query.cancelAsyncMessage are missing from sdk.d.ts (docs/HANDOFF.md), so this module reads them as plain data.

/** The owner's "user" row behind a pushed message: its seq and the text as the owner wrote it (not the wrapped one). */
export interface OwnerRow { seq: number; text: string }
/**
 * A sent input (agent.ts Live.inputs) as far as these rules care: text = what was pushed (null or none: housekeeping, never
 * sent again), owner = linked to the owner's row, queued = in the CLI's queue, withdrawing = a withdraw is cancelling it,
 * cancelled = the CLI said it dropped it.
 */
export interface SentInput { uuid: string; text?: string | null; owner?: OwnerRow; queued?: boolean; withdrawing?: boolean; cancelled?: boolean }

const STATES = ["queued", "started", "completed", "cancelled"] as const;
export type LifecycleState = (typeof STATES)[number];
export interface Lifecycle { uuid: string; state: LifecycleState }
export interface QueuedInput { seq: number; withdrawable: boolean }

/** A command_lifecycle frame from the session's stream, else null. */
export function lifecycleOf(m: unknown): Lifecycle | null {
  const f = m as { type?: unknown; command_uuid?: unknown; state?: unknown } | null;
  if (f?.type !== "command_lifecycle" || typeof f.command_uuid !== "string") return null;
  const state = STATES.find((s) => s === f.state);
  return state ? { uuid: f.command_uuid, state } : null;
}

/**
 * One frame on a session's inputs: "queued" marks an owner's input, only when the session advertised msg_lifecycle_v1;
 * any later state unmarks it. changed = the queued view changed; taken = the owner row the agent took in (started, completed);
 * lost = a sent input the CLI dropped that no withdraw is cancelling (cancelling the first of a batch it already took
 * drops the whole batch), to send again. One a withdraw is cancelling is settled by settleWithdraw.
 */
export function applyLifecycle<T extends SentInput>(inputs: T[], f: Lifecycle, advertised: boolean): { changed: boolean; taken?: number; lost?: T } {
  const x = inputs.find((i) => i.uuid === f.uuid);
  if (!x) return { changed: false };
  if (f.state === "cancelled") {
    const changed = !!x.queued;
    x.queued = false;
    x.cancelled = true;
    return typeof x.text === "string" && !x.withdrawing ? { changed, lost: x } : { changed };
  }
  if (!x.owner) return { changed: false };
  if (f.state === "queued") {
    if (!advertised || x.queued) return { changed: false };
    x.queued = true;
    return { changed: true };
  }
  const changed = !!x.queued;
  x.queued = false;
  return { changed, taken: x.owner.seq };
}

/** Task.queuedInputs from a session's inputs, oldest first. */
export const queuedView = (inputs: readonly SentInput[], withdrawable: boolean): QueuedInput[] =>
  inputs.flatMap((x) => (x.owner && x.queued ? [{ seq: x.owner.seq, withdrawable }] : []));

export const sameQueued = (a: readonly QueuedInput[] = [], b: readonly QueuedInput[] = []) =>
  a.length === b.length && a.every((x, i) => x.seq === b[i].seq && x.withdrawable === b[i].withdrawable);

/** What a withdraw cancels, in push order: the queued row `seq`, and with andLater every later queued owner row. null = `seq` isn't queued. */
export function withdrawPlan<T extends SentInput>(inputs: readonly T[], seq: number, andLater: boolean): T[] | null {
  const queued = inputs.filter((x) => x.owner && x.queued);
  const i = queued.findIndex((x) => x.owner!.seq === seq);
  if (i < 0) return null;
  return andLater ? queued.slice(i) : [queued[i]];
}

/**
 * Cancels the plan oldest first. cancel true = withdrawn, it never runs; then take(x) drops it (false: it went elsewhere
 * meanwhile, e.g. carried to the next session, so it counts as delivered). The first one not withdrawn (false: the agent
 * has it; a throw: unknown) stops the list: `stopped`, with the throw's text as `error`.
 */
export async function cancelInOrder<T>(
  plan: readonly T[], cancel: (x: T) => Promise<unknown>, take: (x: T) => boolean,
): Promise<{ withdrawn: T[]; stopped?: T; error?: string }> {
  const withdrawn: T[] = [];
  for (const x of plan) {
    let ok = false;
    try { ok = (await cancel(x)) === true; } catch (e) { return { withdrawn, stopped: x, error: String((e as Error)?.message ?? e) }; }
    if (!ok || !take(x)) return { withdrawn, stopped: x };
    withdrawn.push(x);
  }
  return { withdrawn };
}

/**
 * After a withdraw's cancel loop: the one it stopped at is taken (a real false: the agent has it; a throw leaves it as it
 * was), and every input of the plan still sent whose cancelled frame came meanwhile is lost, to send again.
 */
export function settleWithdraw<T extends SentInput>(
  inputs: readonly T[], plan: readonly T[], out: { stopped?: T; error?: string },
): { taken?: number; lost: T[] } {
  for (const x of plan) x.withdrawing = false;
  const lost = plan.filter((x) => x.cancelled && typeof x.text === "string" && inputs.includes(x));
  const s = out.stopped;
  if (!s?.owner || out.error !== undefined || lost.includes(s)) return { lost };
  s.queued = false;
  return { taken: s.owner.seq, lost };
}

/** The withdrawn rows' texts as the owner wrote them, a blank line between (WithdrawResult.text: Edit puts it back in the composer). */
export const withdrawnText = (rows: readonly OwnerRow[]) => rows.map((r) => r.text).join("\n\n");
