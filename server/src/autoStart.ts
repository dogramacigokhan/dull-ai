// Drafts on Dull's own project start by themselves (owner, 2026-11-23, "Auto implement"; shared/dullProject.ts): a draft
// with a routine starts 5 minutes after its last change and joins Dull's queue (queue.ts). One timer for the earliest such
// draft, re-armed after every task save; counted from updatedAt, so it survives a restart.
import type { Task } from "../../shared/types.ts";
import { autoStartAt } from "../../shared/dullProject.ts";
import { addEvent, db, onTaskSaved } from "./store.ts";
import { isSelfProject } from "./seed.ts";
import { clip, oneLine } from "./util.ts";

/** id -> the task's updatedAt when it couldn't start by itself: skipped until it changes (no hot retry loop). */
export type Failures = ReadonlyMap<string, string>;
type IsSelf = (t: Task) => boolean;

const times = (tasks: Task[], isSelf: IsSelf, failed: Failures) => tasks
  .filter((t) => failed.get(t.id) !== t.updatedAt)
  .map((t) => ({ t, at: autoStartAt(t, isSelf(t)) }))
  .filter((x): x is { t: Task; at: number } => x.at !== null);

/** The drafts whose time to start by themselves has come, the earliest first (the order they join Dull's queue). */
export function dueDrafts(tasks: Task[], isSelf: IsSelf, nowMs: number, failed: Failures = new Map()): Task[] {
  return times(tasks, isSelf, failed).filter((x) => x.at <= nowMs).sort((a, b) => a.at - b.at).map((x) => x.t);
}

/** When the next draft starts by itself (epoch ms), or null when none will. */
export function nextDue(tasks: Task[], isSelf: IsSelf, failed: Failures = new Map()): number | null {
  const at = times(tasks, isSelf, failed).map((x) => x.at);
  return at.length ? Math.min(...at) : null;
}

const selfTask: IsSelf = (t) => {
  const p = t.projectId ? db.projects.find((x) => x.id === t.projectId) : undefined;
  return !!p && isSelfProject(p);
};
const failures = new Map<string, string>();
let timer: NodeJS.Timeout | null = null;
let start: (taskId: string) => void = () => {};

function arm() {
  if (timer) clearTimeout(timer);
  timer = null;
  for (const [id, at] of failures) if (db.tasks.find((t) => t.id === id)?.updatedAt !== at) failures.delete(id);
  const at = nextDue(db.tasks, selfTask, failures);
  if (at === null) return;
  timer = setTimeout(fire, Math.min(Math.max(0, at - Date.now()) + 250, 2 ** 31 - 1));
  timer.unref();
}

function fire() {
  timer = null;
  for (const t of dueDrafts(db.tasks, selfTask, Date.now(), failures)) {
    if (t.status !== "draft") continue;
    try {
      start(t.id);
    } catch (e: any) {
      const why = clip(oneLine(String(e?.message ?? e)), 300);
      failures.set(t.id, db.tasks.find((x) => x.id === t.id)?.updatedAt ?? t.updatedAt);
      console.error(`[${t.id}] couldn't start by itself: ${why}`);
      addEvent(t.id, { kind: "error", message: `Couldn't start by itself: ${why.replace(/\.?$/, ".")} It tries again 5 minutes after its next change.` });
    }
  }
  arm();
}

/** Boot: arm the timer, and re-arm it after every task save. `startTask` = agent.ts start(id, "auto"). */
export function initAutoStart(startTask: (taskId: string) => void) {
  start = startTask;
  let pending = false;
  onTaskSaved(() => {
    if (pending) return;
    pending = true;
    setImmediate(() => { pending = false; arm(); });
  });
  arm();
}
