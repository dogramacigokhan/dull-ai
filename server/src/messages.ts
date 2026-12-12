// Messages: one thread per agent. A task agent's thread is a view over the task's event log (no copy): the coordinator's
// user/text/system rows, a sub-agent's rows marked with its agentId. The Dull agent's thread has its own log
// (data/messages/dull.jsonl). Conversations (the list rows: unread, last message) live in db.conversations.
import fs from "node:fs";
import path from "node:path";
import type { Conversation, TaskEvent, TaskEventEnvelope, ThreadEntry } from "../../shared/types.ts";
import { db, DATA_DIR, persist, readEvents, onEventAdded, jsonLines, lastSeq } from "./store.ts";
import { broadcast } from "./bus.ts";
import { coordinatorId, getAgent } from "./agents.ts";
import { clip, fileSafe, now, oneLine } from "./util.ts";
import { attachedText } from "./uploads.ts";

export const DULL_AGENT = "dull";
/** The quiet row a thread shows when a message woke its agent (session resumed or started). */
export const WOKE_UP = "Woke up · read brief + current state";

/**
 * What a coordinator receives for the owner's message (owner, 2026-11-15; numbered, answered with `reply`: d-0135): a busy
 * coordinator otherwise acted on it and answered elsewhere (message_agent) or not at all. The thread's row stays the raw text.
 */
export { ownerMessage } from "./ownerReplies.ts";
const MAX_THREAD = 500;

// ---------- pure routing ----------
export type AgentRef =
  | { kind: "dull" }
  | { kind: "coordinator"; taskId: string }
  | { kind: "subagent"; taskId: string; sdkTaskId: string };

/** Messages agentId -> who the message goes to. null = not an agent id. */
export function parseAgentId(id: string): AgentRef | null {
  if (id === DULL_AGENT) return { kind: "dull" };
  let m = /^task:([^:]+)$/.exec(id);
  if (m) return { kind: "coordinator", taskId: m[1] };
  m = /^sub:([^:]+):([^:]+)$/.exec(id);
  if (m) return { kind: "subagent", taskId: m[1], sdkTaskId: m[2] };
  return null;
}

const isSubAgent = (agentId: string) => parseAgentId(agentId)?.kind === "subagent";

/**
 * The thread (AgentInfo id) a task event belongs to, or null when it isn't a Messages row. Questions and their resolutions
 * go to the asker's thread; older resolutions carry no agentId, so `askers` (requestId -> asker) maps them.
 */
export function threadOf(taskId: string, e: TaskEvent, askers?: Map<string, string>): string | null {
  switch (e.kind) {
    case "user":
    case "user_withdrawn":
    case "system":
    case "agent_message":
      return e.agentId ?? coordinatorId(taskId);
    case "ext":
      return coordinatorId(taskId);
    case "text":
      return e.agentId ?? (e.parentToolUseId ? null : coordinatorId(taskId));
    case "request":
      return e.request.kind === "question" ? e.request.agentId ?? coordinatorId(taskId) : null;
    case "request_resolved":
      return e.agentId ?? askers?.get(e.requestId) ?? null;
    default:
      return null;
  }
}

/** requestId -> asker's thread for every question request in a task's log. */
export function questionAskers(taskId: string, events: { event: TaskEvent }[]): Map<string, string> {
  const askers = new Map<string, string>();
  for (const { event: e } of events) if (e.kind === "request" && e.request.kind === "question") askers.set(e.request.id, threadOf(taskId, e)!);
  return askers;
}

/** A logged row as a thread row. In a sub-agent thread the owner's messages went through the coordinator. */
export function toEntry(agentId: string, e: { seq: number; at: string; event: TaskEvent }): ThreadEntry {
  return {
    seq: e.seq, agentId, at: e.at, event: e.event,
    ...(agentId.startsWith("sub:") && e.event.kind === "user" ? { via: "coordinator" as const } : {}),
  };
}

/**
 * The list row after one thread row: the owner's message clears unread; agent messages and agent-to-agent rows update
 * the preview; system rows only create it. No row adds unread (owner, 2026-11-14: one per turn at most, bumpUnread);
 * sub-agent threads never have any.
 */
export function conversationAfter(prev: Conversation | undefined, e: ThreadEntry, title: string): Conversation {
  const c: Conversation = prev ? { ...prev, title } : { agentId: e.agentId, title, unread: 0, updatedAt: e.at };
  const ev = e.event;
  const preview = previewOf(ev);
  if (preview !== null) {
    c.lastMessage = preview;
    c.updatedAt = e.at;
    if (ev.kind === "user") c.unread = 0;
  }
  if (isSubAgent(e.agentId)) c.unread = 0;
  return c;
}

/** The list preview of a thread row: owner and agent messages (files only: "Attached …"), agent-to-agent rows; null for the rest. */
function previewOf(ev: TaskEvent): string | null {
  if (ev.kind === "user" && !ev.text.trim() && ev.attachments?.length) return clip(attachedText(ev.attachments), 140);
  if (ev.kind === "user" || ev.kind === "text") return clip(oneLine(ev.text), 140);
  if (ev.kind === "agent_message") return clip(oneLine(`${ev.dir === "in" ? "From" : "To"} ${ev.peerName}: ${ev.text}`), 140);
  return null;
}

/** The preview after a user_withdrawn row: the thread's last message no user_withdrawn row took back. */
export function lastPreview(rows: readonly ThreadEntry[]): string | undefined {
  const gone = new Set(rows.flatMap((r) => (r.event.kind === "user_withdrawn" ? [r.event.seq] : [])));
  for (let i = rows.length - 1; i >= 0; i--) {
    const preview = gone.has(rows[i].seq) ? null : previewOf(rows[i].event);
    if (preview !== null) return preview;
  }
  return undefined;
}

// ---------- titles + list ----------
function titleOf(agentId: string): string {
  const ref = parseAgentId(agentId);
  if (!ref || ref.kind === "dull") return "Dull";
  const task = db.tasks.find((t) => t.id === ref.taskId);
  if (ref.kind === "coordinator") return task?.title ?? "Coordinator";
  return `${getAgent(agentId)?.name ?? "Sub-agent"}${task ? ` · ${task.title}` : ""}`;
}

/** A row for an agent that has had no thread row yet (from its task / AgentInfo). */
function derived(agentId: string): Conversation {
  const ref = parseAgentId(agentId);
  const a = getAgent(agentId);
  const task = ref && ref.kind !== "dull" ? db.tasks.find((t) => t.id === ref.taskId) : undefined;
  const last = ref?.kind === "coordinator" ? task?.lastText : a?.activity;
  return {
    agentId, title: titleOf(agentId), ...(last?.trim() ? { lastMessage: clip(oneLine(last), 140) } : {}), unread: 0,
    updatedAt: ref?.kind === "coordinator" ? task?.updatedAt ?? a?.startedAt ?? now() : a?.startedAt ?? now(),
  };
}

/** AppState.conversations: the Dull agent and every known coordinator / sub-agent (stored row, else derived). */
export function listConversations(): Conversation[] {
  const stored = new Map(db.conversations.map((c) => [c.agentId, c]));
  const ids = [DULL_AGENT, ...db.agents.filter((a) => a.id !== DULL_AGENT).map((a) => a.id)];
  return ids.map((id) => { const c = stored.get(id); return c ? { ...c, title: titleOf(id) } : derived(id); });
}

function saveConversation(c: Conversation) {
  const i = db.conversations.findIndex((x) => x.agentId === c.agentId);
  if (i >= 0 && JSON.stringify(db.conversations[i]) === JSON.stringify(c)) return c;
  if (i >= 0) db.conversations[i] = c;
  else db.conversations.push(c);
  persist("conversations");
  broadcast("conversation", c);
  return c;
}

/** POST /api/messages/:agentId/read */
export function markRead(agentId: string): Conversation {
  const prev = db.conversations.find((c) => c.agentId === agentId);
  return saveConversation({ ...(prev ?? derived(agentId)), title: titleOf(agentId), unread: 0 });
}

/**
 * One unread in an agent's thread: a coordinator's turn that answered the owner or finished the task (attention.ts), the
 * Dull agent's turn that answered the owner. Sub-agent threads never get one.
 */
export function bumpUnread(agentId: string) {
  if (isSubAgent(agentId)) return;
  const prev = db.conversations.find((c) => c.agentId === agentId);
  saveConversation({ ...(prev ?? derived(agentId)), title: titleOf(agentId), unread: (prev?.unread ?? 0) + 1 });
}

const rowHooks: ((e: ThreadEntry) => void)[] = [];
/** Run after every thread row, of task logs and own logs alike (messageSearch.ts keeps its index current). */
export const onThreadRow = (fn: (e: ThreadEntry) => void) => { rowHooks.push(fn); };

function onThreadEntry(e: ThreadEntry) {
  broadcast("message", e);
  for (const fn of rowHooks) fn(e);
  const c = conversationAfter(db.conversations.find((x) => x.agentId === e.agentId), e, titleOf(e.agentId));
  if (e.event.kind === "user_withdrawn") {
    const preview = lastPreview(readThread(e.agentId));
    if (preview === undefined) delete c.lastMessage;
    else c.lastMessage = preview;
  }
  saveConversation(c);
}

// Task event log -> thread rows (coordinators and sub-agents).
onEventAdded((env: TaskEventEnvelope) => {
  const id = threadOf(env.taskId, env.event);
  if (id) onThreadEntry(toEntry(id, env));
});

// ---------- threads ----------
const MSG_DIR = path.join(DATA_DIR, "messages");
const ownLog = (agentId: string) => path.join(MSG_DIR, `${fileSafe(agentId)}.jsonl`);
const seqs = new Map<string, number>();

/** Every row of an agent's own thread log (the Dull agent's), oldest first. */
export function readOwnLog(agentId: string): ThreadEntry[] {
  try { return jsonLines(fs.readFileSync(ownLog(agentId), "utf8")); } catch { return []; }
}

/** A row in an agent's own thread log (agents without a task: the Dull agent). */
export function addThreadEntry(agentId: string, event: TaskEvent): ThreadEntry {
  fs.mkdirSync(MSG_DIR, { recursive: true });
  if (!seqs.has(agentId)) seqs.set(agentId, lastSeq(ownLog(agentId)));
  const e: ThreadEntry = { seq: seqs.get(agentId)! + 1, agentId, at: now(), event };
  seqs.set(agentId, e.seq);
  fs.appendFileSync(ownLog(agentId), JSON.stringify(e) + "\n");
  onThreadEntry(e);
  return e;
}

/** GET /api/messages/:agentId: the last MAX_THREAD rows, oldest first. */
export function readThread(agentId: string): ThreadEntry[] {
  const ref = parseAgentId(agentId);
  if (!ref) return [];
  if (ref.kind === "dull") return readOwnLog(agentId).slice(-MAX_THREAD);
  const events = readEvents(ref.taskId);
  const askers = questionAskers(ref.taskId, events);
  return events.filter((e) => threadOf(ref.taskId, e.event, askers) === agentId).map((e) => toEntry(agentId, e)).slice(-MAX_THREAD);
}

/** On boot: drop rows of agents that no longer exist (deleted tasks); sub-agent rows lose the unread they used to get. */
export function pruneConversations() {
  const kept = db.conversations.filter((c) => c.agentId === DULL_AGENT || db.agents.some((a) => a.id === c.agentId));
  const next = kept.map((c) => (isSubAgent(c.agentId) && c.unread ? { ...c, unread: 0 } : c));
  if (kept.length === db.conversations.length && next.every((c, i) => c === kept[i])) return;
  db.conversations = next;
  persist("conversations");
}
