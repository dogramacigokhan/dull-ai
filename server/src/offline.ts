// A paired machine went offline while its tasks had sessions (docs/MACHINES.md §4): working tasks pause, they don't fail.
// Pure: what to do with a session and what the task and its agent are told. agent.ts does it (machineLost).
import type { TaskStatus } from "../../shared/types.ts";

/** What agent.ts knows of a live session when its machine's connection goes. */
export interface SessionView {
  /** The machine said a turn, an ask or background sub-agents were in flight there (RemoteQuery). */
  busy: boolean;
  /** Open owner requests (approvals, questions, plans) of the session. */
  asks: number;
  /** Background sub-agents still running. */
  background: number;
  /** The coordinator's turn is in progress. */
  turnActive: boolean;
  /** A context handoff turn is in flight. */
  handoff: boolean;
}

/**
 * detach = the task was working: it goes back to the queue with a resume note and resumes its session on that machine
 * when it is back (like a server restart). quiet = an idle session (its turn over, nobody asking): it just ends, like an
 * idle close; it is on the machine's disk and the next message resumes it there.
 */
export function offlineAction(status: TaskStatus, s: SessionView): "detach" | "quiet" {
  const working = status === "running" || status === "waiting";
  return working || s.busy || s.asks > 0 || s.background > 0 || s.turnActive || s.handoff ? "detach" : "quiet";
}

/** The first queued message of a detached task: it resumes the session once the machine is back. */
export const offlineNote = (name: string, mac: boolean) =>
  `${mac ? "The Mac" : "The machine"} (${name}) went offline (asleep or disconnected) while you were working, and this message ` +
  "resumes your session. Whatever was in flight was interrupted (a tool call, a command, running sub-agents): check where it " +
  "got to before relying on it, then continue where you left off.";

/** The system row in the task's log. */
export const offlineRow = (name: string) => `${name} went offline. Waiting for it.`;
