// Attention (owner, 2026-11-14: "Stop spamming me"): when the owner hears about a task. A push (Pushover, notify.ts)
// settles for SETTLE_MS and goes out only if the task is still in that state then, and at most once per kind until the
// owner acts on the task again (start, message, answer, stop, mark done). The Messages unread badge gets at most one
// per coordinator turn (turnUnread). What the owner was told lives on Task.told, so a restart neither repeats a push
// nor drops one that was settling.
import type { NotifyEvent, PushKind, Task, TaskStatus } from "../../shared/types.ts";
import { db, updateTask } from "./store.ts";
import { notify, type PushLink } from "./notify.ts";
import { restartRequests } from "./restart.ts";
import { bumpUnread } from "./messages.ts";
import { coordinatorId } from "./agents.ts";

export const SETTLE_MS = 30_000;
type Told = NonNullable<Task["told"]>;

/** Each kind's notification setting (Settings → Notifications) and Pushover title; review and paused use the "done" level. */
export const PUSH: Record<PushKind, { event: NotifyEvent; title?: string }> = {
  needsYou: { event: "needsYou" },
  review: { event: "done", title: "Ready for review" },
  paused: { event: "done", title: "Paused: waiting for you" },
  done: { event: "done" },
  failed: { event: "failed" },
};

// ---------- pure ----------
/**
 * The kind a finished turn's status tells the owner about, if any. paused (owner, 2026-11-16): steps still open, a step
 * reported waiting too, so it waits for the owner's message; a pause for the server restart tells nothing (it is woken).
 */
export function finishKind(t: Pick<Task, "status" | "pausedFor">): PushKind | undefined {
  if (t.status === "paused") return t.pausedFor ? undefined : "paused";
  return t.status === "review" || t.status === "done" || t.status === "failed" ? t.status : undefined;
}

/**
 * At fire time: does the state the push was scheduled for still hold? A task in review or paused that asked for a server
 * restart isn't ready yet: it is woken after the restart to verify its change. Neither is a pause for the restart.
 */
export function stillDue(t: Pick<Task, "status" | "pending" | "pausedFor">, kind: PushKind, restartAsked: boolean): boolean {
  switch (kind) {
    case "needsYou": return t.status === "waiting" && t.pending.length > 0;
    case "review": return t.status === "review" && !restartAsked;
    case "paused": return t.status === "paused" && !t.pausedFor && !t.pending.length && !restartAsked;
    case "done": return t.status === "done";
    case "failed": return t.status === "failed";
  }
}

/** Push now: still due, and the owner hasn't been told this kind since they last acted on the task. */
export const shouldPush = (t: Pick<Task, "status" | "pending" | "pausedFor" | "told">, kind: PushKind, restartAsked: boolean) =>
  stillDue(t, kind, restartAsked) && !t.told?.push.includes(kind);

/**
 * A scheduled job's run that ends done without filing a follow-up (Task.filedBy) tells nothing (owner, 2026-12-11, PRODUCT
 * §44: quiet when nothing is found). Its failed, review and needs-you pushes go out as usual.
 */
export const quietJobRun = (t: Pick<Task, "id" | "scheduleId">, kind: PushKind, tasks: readonly Pick<Task, "filedBy">[]) =>
  kind === "done" && !!t.scheduleId && !tasks.some((x) => x.filedBy?.taskId === t.id);

/** The push's line, from the task at fire time. */
export function pushLine(t: Pick<Task, "pending" | "lastText" | "error">, kind: PushKind): string {
  if (kind === "needsYou") {
    const r = t.pending[0];
    return r ? [r.title, r.summary || r.questions?.[0]?.question].filter(Boolean).join(": ") : "";
  }
  return kind === "failed" ? t.error ?? "" : t.lastText;
}

/** The push's title: a build's done / failed say "Build ready" / "Build failed" (Task.build); else the kind's own. */
export function pushTitle(t: Pick<Task, "build">, kind: PushKind): string | undefined {
  if (t.build && kind === "done") return "Build ready";
  if (t.build && kind === "failed") return "Build failed";
  return PUSH[kind].title;
}

/** A finished build's push opens what its scripts reported (Task.result.url, "Install"); others open the task. */
export function pushLink(t: Pick<Task, "build" | "result">, kind: PushKind): PushLink | undefined {
  return t.build && kind === "done" && t.result?.url ? { url: t.result.url, title: "Install" } : undefined;
}

/**
 * A coordinator's turn ended: one unread in its thread when it said something and either the owner messaged it this
 * turn, or the turn left the task for the owner (finishKind: review, paused, done, failed) and the owner hasn't had an
 * unread for that yet. kind = add it to told.unread.
 */
export function turnUnread(a: { ownerAsked: boolean; saidSomething: boolean; status: TaskStatus; pausedFor?: Task["pausedFor"]; told?: Told }):
  { bump: boolean; kind?: PushKind } {
  if (!a.saidSomething) return { bump: false };
  const kind = finishKind(a);
  const fresh = !!kind && !a.told?.unread.includes(kind);
  return a.ownerAsked || fresh ? { bump: true, ...(kind ? { kind } : {}) } : { bump: false };
}

// ---------- pushes ----------
const timers = new Map<string, NodeJS.Timeout>();
const empty = (): Told => ({ push: [], unread: [] });
const restartAsked = (taskId: string) => restartRequests().some((r) => r.taskId === taskId);

/** Arm (or re-arm) the task's settle timer for `kind`; it replaces a push still settling for the task. */
export function schedulePush(taskId: string, kind: PushKind) {
  const t = db.tasks.find((x) => x.id === taskId);
  if (!t || t.told?.push.includes(kind)) return; // told already: the owner hasn't acted since
  if (t.told?.due !== kind) updateTask(taskId, (x) => { x.told = { ...(x.told ?? empty()), due: kind }; });
  arm(taskId, kind);
}

function arm(taskId: string, kind: PushKind) {
  clearTimeout(timers.get(taskId));
  timers.set(taskId, setTimeout(() => fire(taskId, kind), SETTLE_MS).unref());
}

/** The settle time is over: push if the state still holds (else drop it silently). Off or not set up counts as told too. */
function fire(taskId: string, kind: PushKind) {
  timers.delete(taskId);
  const t = db.tasks.find((x) => x.id === taskId);
  if (!t) return;
  const send = shouldPush(t, kind, restartAsked(taskId)) && !quietJobRun(t, kind, db.tasks);
  updateTask(taskId, (x) => {
    const told = { ...(x.told ?? empty()) };
    delete told.due;
    if (send) told.push = [...told.push, kind];
    x.told = told;
  });
  if (send) void notify(PUSH[kind].event, t, pushLine(t, kind), pushTitle(t, kind), pushLink(t, kind));
}

/** The owner acted on the task: they know where it stands, so everything may be told again; a settling push is dropped. */
export function ownerActed(taskId: string) {
  clearTimeout(timers.get(taskId));
  timers.delete(taskId);
  if (db.tasks.find((x) => x.id === taskId)?.told) updateTask(taskId, (x) => { delete x.told; });
}

/**
 * The owner read the coordinator's Messages thread: a review / paused / done / failed push still settling is dropped and
 * counts as told (they saw it). A needsYou push stays: reading the thread doesn't answer the request.
 */
export function ownerSaw(taskId: string) {
  const kind = db.tasks.find((x) => x.id === taskId)?.told?.due;
  if (!kind || kind === "needsYou") return;
  clearTimeout(timers.get(taskId));
  timers.delete(taskId);
  updateTask(taskId, (x) => {
    const told = { ...(x.told ?? empty()) };
    delete told.due;
    if (!told.push.includes(kind)) told.push = [...told.push, kind];
    x.told = told;
  });
}

/** Boot: pushes that were settling when the server stopped settle again. Nothing else is pushed (no flood of old tasks). */
export function initAttention() {
  for (const t of db.tasks) if (t.told?.due) arm(t.id, t.told.due);
}

// ---------- unread ----------
/** A coordinator's turn ended (not a quiet handoff turn): at most one unread in its Messages thread (turnUnread). */
export function coordinatorTurnEnded(taskId: string, ownerAsked: boolean, saidSomething: boolean) {
  const t = db.tasks.find((x) => x.id === taskId);
  if (!t) return;
  const u = turnUnread({ ownerAsked, saidSomething, status: t.status, pausedFor: t.pausedFor, told: t.told });
  if (!u.bump) return;
  bumpUnread(coordinatorId(taskId));
  const kind = u.kind;
  if (kind && !t.told?.unread.includes(kind))
    updateTask(taskId, (x) => { const told = x.told ?? empty(); x.told = { ...told, unread: [...told.unread, kind] }; });
}
