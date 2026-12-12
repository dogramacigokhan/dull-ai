// Messages: pure logic for the conversation list, the To picker, the thread and the brief (no React).
import { isScriptOnly } from "@shared/params";
import type {
  AgentInfo,
  Attachment,
  Conversation,
  ModelOption,
  PendingRequest,
  Project,
  Task,
  ThreadEntry,
} from "@shared/types";
import { taskRef } from "@shared/taskRef";
import { projectBeside, REQUEST_KIND } from "@/components/labels";
import { resolutionOf, type QuestionResolution } from "@/components/question/history";
import type { Tone } from "@/components/status";
import { extRowKey, type ExtEvent } from "@/ext";
import { stamp } from "@/lib/format";
import { withdrawnSeqs } from "@/lib/queued";
import { modelName } from "@/lib/models";

export const DULL_ID = "dull";
/** The server's quiet row right after the owner's message that woke an agent (server/src/messages.ts). */
export const WOKE_UP = "Woke up · read brief + current state";

// ---------- agent ids ----------
/** Messages agent ids: "dull", "task:<taskId>" (coordinator), "sub:<taskId>:<sdkTaskId>" (sub-agent). */
export type AgentRef =
  | { kind: "dull" }
  | { kind: "coordinator"; taskId: string }
  | { kind: "subagent"; taskId: string; sdkTaskId: string };

/** Same routing as the server's parseAgentId; null = not an agent id. */
export function parseAgentId(id: string): AgentRef | null {
  if (id === DULL_ID) return { kind: "dull" };
  let m = /^task:([^:]+)$/.exec(id);
  if (m) return { kind: "coordinator", taskId: m[1]! };
  m = /^sub:([^:]+):([^:]+)$/.exec(id);
  if (m) return { kind: "subagent", taskId: m[1]!, sdkTaskId: m[2]! };
  return null;
}

export const threadPath = (agentId: string) => `/messages/${encodeURIComponent(agentId)}`;
export { taskChatPath } from "@/lib/nav";

// ---------- agent states ----------
export type AgentStatus = AgentInfo["status"];

/** Messages wording for agent states ("Awake" = a live process between turns). */
export const AGENT_STATE = {
  working: { label: "Working", tone: "accent" },
  "needs-you": { label: "Needs you", tone: "amber" },
  idle: { label: "Awake", tone: "neutral" },
  asleep: { label: "Asleep", tone: "neutral" },
  done: { label: "Done", tone: "green" },
  failed: { label: "Failed", tone: "red" },
} as const satisfies Record<AgentStatus, { label: string; tone: Tone }>;

const isAwake = (s: AgentStatus) => s === "working" || s === "needs-you" || s === "idle";
const isActive = (s: AgentStatus) => s === "working" || s === "needs-you";

// ---------- conversation list ----------
export interface ConvItem {
  conv: Conversation;
  ref: AgentRef;
  agent: AgentInfo | undefined;
  task: Task | undefined;
  project: Project | undefined;
  /** The agent's state (asleep when the server doesn't track it). */
  status: AgentStatus;
  /** What this agent waits on the owner for (approval / question / plan). */
  pending: PendingRequest | undefined;
}

export interface SubGroup {
  taskId: string;
  task: Task | undefined;
  title: string;
  items: ConvItem[];
}

export interface InboxView {
  dull: ConvItem | null;
  coordinators: ConvItem[];
  subAgents: SubGroup[];
}

export interface Inbox extends InboxView {
  /** Always there, pinned on top. */
  dull: ConvItem;
  /** Agents with a live process (working, needs you, awake). */
  awake: number;
  unread: number;
}

interface InboxInput {
  conversations: readonly Conversation[];
  agents: readonly AgentInfo[];
  tasks: readonly Task[];
  projects: readonly Project[];
}

/**
 * What an agent waits on the owner for: the Dull agent's oldest command card (AgentInfo.pending); a coordinator's own
 * requests have no agentId (or its own); a sub-agent's carry its id.
 */
function pendingOf(agent: AgentInfo | undefined, task: Task | undefined, ref: AgentRef, agentId: string) {
  if (ref.kind === "dull") return agent?.pending?.[0];
  if (!task) return undefined;
  return task.pending.find((p) =>
    ref.kind === "coordinator" ? !p.agentId || p.agentId === agentId : p.agentId === agentId,
  );
}

/**
 * The agent's state (asleep when the server doesn't track it). The Dull agent's cards don't block it, so its own state
 * may be idle or asleep while one is open: it needs you then, unless it is working.
 */
function statusOf(
  agent: AgentInfo | undefined,
  ref: AgentRef,
  pending: PendingRequest | undefined,
): AgentStatus {
  if (ref.kind === "dull" && pending && agent?.status !== "working") return "needs-you";
  return agent?.status ?? (pending ? "needs-you" : "asleep");
}

/** ISO strings, newest first ("" last). */
const newerFirst = (a: string, b: string) => (a === b ? 0 : a < b ? 1 : -1);

/** Active (working / needs you) first, then the newest message. */
export const byActivity = (a: ConvItem, b: ConvItem) =>
  Number(isActive(b.status)) - Number(isActive(a.status)) || newerFirst(a.conv.updatedAt, b.conv.updatedAt);

function toItem(conv: Conversation, ref: AgentRef, input: InboxInput): ConvItem {
  const agent = input.agents.find((a) => a.id === conv.agentId);
  const task = ref.kind === "dull" ? undefined : input.tasks.find((t) => t.id === ref.taskId);
  const project = task ? input.projects.find((p) => p.id === task.projectId) : undefined;
  const pending = pendingOf(agent, task, ref, conv.agentId);
  return { conv, ref, agent, task, project, pending, status: statusOf(agent, ref, pending) };
}

const FALLBACK_TITLE = {
  dull: "Dull",
  coordinator: "Coordinator",
  subagent: "Sub-agent",
} as const satisfies Record<AgentRef["kind"], string>;

/** One agent's row (thread head, composer), also before it has a conversation row; null = not an agent id. */
export function convItemFor(input: InboxInput, agentId: string): ConvItem | null {
  const ref = parseAgentId(agentId);
  if (!ref) return null;
  const conv = input.conversations.find((c) => c.agentId === agentId) ?? {
    agentId,
    title: FALLBACK_TITLE[ref.kind],
    unread: 0,
    updatedAt: "",
  };
  return toItem(conv, ref, input);
}

/** Who speaks in a thread: "Dull", "Coordinator", "coder". */
export const speakerName = (item: ConvItem) => item.agent?.name ?? FALLBACK_TITLE[item.ref.kind];

/**
 * The Messages list (and the To picker): the Dull agent pinned on top; coordinators (one per task) active first,
 * then newest; sub-agents grouped by task in the coordinators' order. Unknown ids are left out, and so is a build no
 * agent touched (isScriptOnly: scripts only, nobody to talk to; "Ask an agent" on the build opens one).
 */
export function buildInbox(input: InboxInput): Inbox {
  let dull: ConvItem | null = null;
  const coordinators: ConvItem[] = [];
  const subs = new Map<string, ConvItem[]>();
  let unread = 0;

  for (const conv of input.conversations) {
    const ref = parseAgentId(conv.agentId);
    if (!ref) continue;
    const item = toItem(conv, ref, input);
    if (ref.kind === "coordinator" && item.task && isScriptOnly(item.task)) continue;
    unread += conv.unread;
    if (ref.kind === "dull") dull = item;
    else if (ref.kind === "coordinator") coordinators.push(item);
    else subs.set(ref.taskId, [...(subs.get(ref.taskId) ?? []), item]);
  }

  dull ??= convItemFor(input, DULL_ID)!;
  const sortedCoordinators = coordinators.toSorted(byActivity);
  const order = new Map(sortedCoordinators.map((c, i) => [c.task?.id ?? "", i]));
  const subAgents = [...subs]
    .map(([taskId, items]) => {
      const sorted = items.toSorted(byActivity);
      return { taskId, task: sorted[0]?.task, title: sorted[0]?.task?.title ?? "Task", items: sorted };
    })
    .toSorted(
      (a, b) =>
        (order.get(a.taskId) ?? Infinity) - (order.get(b.taskId) ?? Infinity) ||
        newerFirst(a.items[0]?.conv.updatedAt ?? "", b.items[0]?.conv.updatedAt ?? ""),
    );

  const all = [dull, ...coordinators, ...[...subs.values()].flat()];
  return {
    dull,
    coordinators: sortedCoordinators,
    subAgents,
    awake: all.filter((i) => isAwake(i.status)).length,
    unread,
  };
}

/** Keep only matching rows (the To picker's search); groups left empty disappear. */
export function filterInbox(inbox: InboxView, keep: (item: ConvItem) => boolean): InboxView {
  return {
    dull: inbox.dull && keep(inbox.dull) ? inbox.dull : null,
    coordinators: inbox.coordinators.filter(keep),
    subAgents: inbox.subAgents
      .map((g) => ({ ...g, items: g.items.filter(keep) }))
      .filter((g) => g.items.length > 0),
  };
}

/** The query's words, lower case (split as the server's message search splits them). */
export const searchWords = (query: string) => query.trim().toLowerCase().split(/\s+/).filter(Boolean);

/** Case-insensitive search over the row's names, task (title, ref), project and model; every word must appear. */
export function matchesQuery(item: ConvItem, query: string): boolean {
  const words = searchWords(query);
  if (!words.length) return true;
  const fields = [
    item.conv.title,
    item.agent?.name,
    item.agent?.subagentType,
    item.agent?.model,
    item.task?.title,
    item.task?.num ? taskRef(item.task.num) : undefined,
    item.project?.name,
  ];
  const text = fields.filter(Boolean).join("\n").toLowerCase();
  return words.every((w) => text.includes(w));
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** `text` cut into plain and matching parts (any word, any case), for highlighting. */
export function highlightParts(text: string, words: readonly string[]): { text: string; hit: boolean }[] {
  if (!words.length) return [{ text, hit: false }];
  // longest first, so "messages" wins over "message"
  const re = new RegExp(
    `(${words
      .toSorted((a, b) => b.length - a.length)
      .map(escapeRe)
      .join("|")})`,
    "i",
  );
  return text
    .split(re)
    .map((part, i) => ({ text: part, hit: i % 2 === 1 }))
    .filter((p) => p.text);
}

export interface RowLine {
  /** Bold, toned lead-in ("Approval", "Failed"). */
  label?: string;
  tone?: Tone;
  project?: Pick<Project, "name" | "kind">;
  text: string;
}

/** "Dull", the task title, or "coder · Opus" for a sub-agent (its group names the task). */
export function convName(item: ConvItem, models: readonly ModelOption[]): string {
  if (item.ref.kind === "subagent" && item.agent)
    return `${item.agent.name} · ${modelName(item.agent.model, models)}`;
  if (item.ref.kind === "coordinator") return item.task?.title ?? item.conv.title;
  return item.conv.title;
}

/** A list row's second line: what waits on the owner, a failure, else the last message. */
export function rowLine(item: ConvItem): RowLine {
  const { pending, conv } = item;
  if (pending)
    return { label: REQUEST_KIND[pending.kind], tone: "amber", text: pending.summary || pending.title };
  if (item.status === "failed") {
    const error = item.ref.kind === "coordinator" ? item.task?.error : undefined;
    return { label: "Failed", tone: "red", text: error || conv.lastMessage || "" };
  }
  return { text: conv.lastMessage || item.agent?.activity || "" };
}

/** A To-picker row's second line: the agent's state, then where it works ("Needs you · MyApp · approval"). */
export function pickerLine(item: ConvItem, model: string): RowLine {
  const { label, tone } = AGENT_STATE[item.status];
  if (item.ref.kind === "coordinator")
    return {
      label,
      tone,
      project: projectBeside(item.task, item.project),
      text: item.pending ? REQUEST_KIND[item.pending.kind].toLowerCase() : "",
    };
  const where =
    item.ref.kind === "dull" ? ["app-wide", model] : [item.agent?.activity || item.conv.lastMessage];
  return { label, tone, text: where.filter(Boolean).join(" · ") };
}

// ---------- thread ----------
export type SystemTone = "wake" | "reset" | "error" | "info";

export type ThreadItem =
  | { kind: "day"; key: string; label: string }
  /** text may be "" when the message carries only files (d-0096). */
  | {
      kind: "user";
      key: string;
      seq: number;
      at: string;
      text: string;
      via: boolean;
      attachments?: Attachment[];
    }
  | { kind: "agent"; key: string; at: string; text: string }
  | { kind: "system"; key: string; at: string; text: string; tone: SystemTone }
  | { kind: "question"; key: string; at: string; request: PendingRequest; resolution?: QuestionResolution }
  /** An extension's row, at its first one; its latest state (the latest row with the same ext + key, extRowKey). */
  | { kind: "ext"; key: string; at: string; row: ExtEvent; taskId: string | null }
  /** A message between two agents (message_agent): in = from peer, out = to peer. */
  | {
      kind: "peer";
      key: string;
      at: string;
      text: string;
      dir: "in" | "out";
      peer: string;
      peerName: string;
      expectReply: boolean;
    };

/** System rows: the quiet wake row, context resets / handoffs, failures (errors, credentials-guard blocks), everything else. */
export function systemTone(text: string): SystemTone {
  if (text.startsWith("Woke up")) return "wake";
  if (/^(Context reset|Handed over|Handoff)/.test(text)) return "reset";
  if (/^(Error|Failed|API error)\b|^Blocked by the credentials guard/.test(text)) return "error";
  return "info";
}

const localDay = (d: Date) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;

/** Day separator: "Today", "Yesterday", "Wed" (this week), "Oct 30". */
export function dayLabel(at: string, now: Date): string {
  const day = localDay(new Date(at));
  if (day === localDay(now)) return "Today";
  if (day === localDay(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1))) return "Yesterday";
  return stamp(at, now);
}

type QuestionItem = Extract<ThreadItem, { kind: "question" }>;
type ExtItem = Extract<ThreadItem, { kind: "ext" }>;

/** The task a thread row belongs to; null in the Dull agent's thread. */
function taskOf(entry: ThreadEntry): string | null {
  const ref = parseAgentId(entry.agentId);
  return ref && ref.kind !== "dull" ? ref.taskId : null;
}

function rowOf(entry: ThreadEntry, key: string): Exclude<ThreadItem, { kind: "day" }> | null {
  const { event: ev, at } = entry;
  if ("text" in ev && !ev.text.trim() && !(ev.kind === "user" && ev.attachments?.length)) return null;
  switch (ev.kind) {
    case "request":
      return ev.request.kind === "question" ? { kind: "question", key, at, request: ev.request } : null;
    case "user":
      return {
        kind: "user",
        key,
        seq: entry.seq,
        at,
        text: ev.text,
        via: entry.via === "coordinator",
        ...(ev.attachments?.length ? { attachments: ev.attachments } : {}),
      };
    case "text":
      return { kind: "agent", key, at, text: ev.text };
    case "agent_message":
      return {
        kind: "peer",
        key,
        at,
        text: ev.text,
        dir: ev.dir,
        peer: ev.peer,
        peerName: ev.peerName,
        expectReply: !!ev.expectReply,
      };
    case "system":
      return { kind: "system", key, at, text: ev.text, tone: systemTone(ev.text) };
    case "ext":
      return { kind: "ext", key, at, row: ev, taskId: taskOf(entry) };
    default:
      return null;
  }
}

/**
 * Thread rows → what the thread shows: day separators, the owner's rows, the agent's rows, system rows and its
 * questions (one row at the ask that its answer attaches to), extensions' rows (one row at the first that later rows
 * with the same ext + key update). Rows are keyed by (agentId, seq) and shown once: a task
 * log's seq is shared by a coordinator and its sub-agents, and live rows may arrive more than once. A message the
 * owner took back (a "user_withdrawn" row names it) is left out.
 */
export function threadItems(entries: readonly ThreadEntry[], now: Date): ThreadItem[] {
  const seen = new Set<string>();
  const questions = new Map<string, QuestionItem>();
  const extRows = new Map<string, ExtItem>(); // extRowKey → the row that shows it
  const withdrawn = withdrawnSeqs(entries);
  const items: ThreadItem[] = [];
  let day = "";
  for (const entry of entries) {
    const key = `${entry.agentId}:${entry.seq}`;
    const ev = entry.event;
    if (seen.has(key)) continue;
    seen.add(key);
    if (ev.kind === "user" && withdrawn.has(entry.seq)) continue;
    if (ev.kind === "request_resolved") {
      const question = questions.get(ev.requestId);
      if (question) question.resolution = resolutionOf(ev, entry.at);
      continue;
    }
    const shared = ev.kind === "ext" ? extRowKey(ev) : null;
    const shown = shared === null ? undefined : extRows.get(shared);
    if (shown && ev.kind === "ext") {
      shown.row = ev;
      continue;
    }
    const row = rowOf(entry, key);
    if (!row) continue;
    const d = localDay(new Date(entry.at));
    if (d !== day) {
      day = d;
      items.push({ kind: "day", key: `day:${d}`, label: dayLabel(entry.at, now) });
    }
    if (row.kind === "question") questions.set(row.request.id, row);
    if (row.kind === "ext" && shared !== null) extRows.set(shared, row);
    items.push(row);
  }
  return items;
}

// ---------- brief ----------
export interface BriefSection {
  title: string;
  items: string[];
}

/** The brief's markdown → its sections (headings with bullets: Goal & plan, Now, Done, Remaining, Decisions, …). */
export function briefSections(text: string): BriefSection[] {
  const sections: BriefSection[] = [];
  for (const line of text.split(/\r?\n/)) {
    const heading = /^#{1,6}\s+(.+?)\s*$/.exec(line);
    if (heading) {
      sections.push({ title: heading[1]!, items: [] });
      continue;
    }
    const bullet = /^\s*[-*]\s+(.*\S)\s*$/.exec(line);
    if (bullet) sections.at(-1)?.items.push(bullet[1]!);
  }
  return sections.filter((s) => s.items.length > 0);
}
