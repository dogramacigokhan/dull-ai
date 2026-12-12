// Pure Run-page logic (no React): the task's event log folded into the compact feed (PRODUCT §4 Run:
// messages, grouped tool calls, one-row milestone reports / sub-agent runs / script runs / guard blocks /
// routine suggestions, quiet event rows, day separators, the agents' rows between messages folded into activity groups,
// the coordinator's interim notes with them).
// Unit-tested in model.test.ts.
import type {
  AgentInfo,
  Attachment,
  MilestoneReport,
  PendingRequest,
  RoutineChangeSuggestion,
  ScriptRun,
  Task,
  TaskEventEnvelope,
  TaskStatus,
} from "@shared/types";
import { resolutionOf, type QuestionResolution } from "@/components/question/history";
import type { Tone } from "@/components/status";
import { pickStage, scriptFailed, type StepLine } from "@/components/steps";
import { extRowKey, type ExtEvent } from "@/ext";
import { clock } from "@/lib/format";
import { withdrawnSeqs } from "@/lib/queued";

export interface ToolCall {
  toolUseId: string;
  name: string;
  summary: string;
  at: string;
  result?: { isError: boolean; preview: string };
}

/** Quiet one-line rows: what the owner decided, status changes, turn results, system notes. */
export type EventIcon =
  | "approved"
  | "denied"
  | "answered"
  | "started"
  | "queued"
  | "stopped"
  | "paused"
  | "done"
  | "turn"
  | "info"
  | "error"
  | "reset";

/** One row folded from the task's log (buildFeed). */
export type LogItem =
  /** The task's description: the owner's first message (with the task's files). */
  | { kind: "task"; key: string; at: string; text: string; attachments?: Attachment[] }
  /**
   * The owner's message (seq = its log row); `to` = a sub-agent's AgentInfo id when it went to one (relayed). The
   * text may be "" when it carries only files (d-0096).
   */
  | {
      kind: "user";
      key: string;
      seq: number;
      at: string;
      text: string;
      to?: string;
      attachments?: Attachment[];
    }
  /**
   * The coordinator's text; `note` = an interim one that folds into its activity group (buildFeed, d-0089). `quotes` =
   * a reply's owner messages, one line each, when it isn't just answering the nearest one above it (d-0135).
   */
  | { kind: "msg"; key: string; at: string; text: string; note?: true; quotes?: string[] }
  /** Consecutive coordinator tool calls, collapsed into one row. */
  | { kind: "tools"; key: string; at: string; calls: ToolCall[] }
  /** One sub-agent run (an Agent / Task call) with everything it did folded in. */
  | {
      kind: "subagent";
      key: string;
      at: string;
      /** The last thing that happened inside it. */
      lastAt: string;
      type: string;
      description: string;
      /** "sub:<taskId>:<sdkTaskId>" once known (from its text rows or the Agent tool result). */
      agentId?: string;
      calls: ToolCall[];
      lastText?: string;
      result?: { isError: boolean; preview: string };
    }
  | { kind: "milestone"; key: string; at: string; report: MilestoneReport }
  | { kind: "question"; key: string; at: string; request: PendingRequest; resolution?: QuestionResolution }
  | { kind: "guard"; key: string; at: string; text: string }
  | { kind: "suggest"; key: string; at: string; suggestion: RoutineChangeSuggestion }
  /** One run of a script step by the server (autopilot or the coordinator's run_script); a tap shows its output. */
  | { kind: "script"; key: string; at: string; run: ScriptRun }
  | { kind: "event"; key: string; at: string; icon: EventIcon; text: string; tone?: Tone }
  /** An extension's row, at its first one; its latest state (the latest row with the same ext + key, extRowKey). */
  | { kind: "ext"; key: string; at: string; row: ExtEvent }
  /** A message between the coordinator and another agent (message_agent). */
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

export type FeedItem =
  | { kind: "day"; key: string; label: string }
  | LogItem
  /** The agents' rows between two messages to or from the owner, behind one line (foldActivity); `at` = its last. */
  | { kind: "activity"; key: string; at: string; items: LogItem[] };

type DayItem = Extract<FeedItem, { kind: "day" }>;
type MsgItem = Extract<FeedItem, { kind: "msg" }>;
type SubAgentItem = Extract<FeedItem, { kind: "subagent" }>;
type ToolsItem = Extract<FeedItem, { kind: "tools" }>;
type QuestionItem = Extract<FeedItem, { kind: "question" }>;
type ExtItem = Extract<FeedItem, { kind: "ext" }>;

const AGENT_TOOLS = new Set(["Agent", "Task"]);
const GUARD_PREFIX = "Blocked by the credentials guard: ";

/** "mcp__unity-mcp__manage_scene" → "manage_scene"; built-in names stay. */
export const toolLabel = (name: string) =>
  name.startsWith("mcp__") ? (name.split("__").at(-1) ?? name) : name;

/** "Read ×5 · Edit ×2 · Bash" in order of first use. */
export function toolCounts(calls: readonly ToolCall[]): string {
  const counts = new Map<string, number>();
  for (const c of calls) counts.set(toolLabel(c.name), (counts.get(toolLabel(c.name)) ?? 0) + 1);
  return [...counts].map(([name, n]) => (n > 1 ? `${name} ×${n}` : name)).join(" · ");
}

const str = (v: unknown) => (typeof v === "string" ? v : "");

/** The SDK names a sub-agent's id in the Agent tool result ("agentId: a1b2…"); that is its SendMessage target. */
const AGENT_ID_IN_RESULT = /agentId:\s*([\w-]+)/;

function resolvedText(
  decision: "allow" | "allow_always" | "deny" | "answered" | "cancelled",
  request: PendingRequest | undefined,
  note: string | undefined,
): { icon: EventIcon; text: string; tone?: Tone } {
  const what = request
    ? request.kind === "plan"
      ? "the plan"
      : request.summary || request.title
    : "a request";
  switch (decision) {
    case "allow":
      return { icon: "approved", text: `You approved ${what}` };
    case "allow_always":
      return {
        icon: "approved",
        text: request?.kind === "plan" ? "You approved the plan · auto mode" : `You always allowed ${what}`,
      };
    case "deny":
      return { icon: "denied", text: `You denied ${what}${note ? `: ${note}` : ""}` };
    case "answered":
      return { icon: "answered", text: `You answered ${note ?? ""}`.trim() };
    case "cancelled":
      return { icon: "info", text: `Cancelled: ${what}` };
  }
}

/** The longest coordinator text that can be a note (d-0089), after trim and on one line. */
export const NOTE_MAX = 300;
/** The coordinator's bookkeeping calls: no work, so the text before them is not interim for them (d-0089). */
const BOOKKEEPING =
  /__(update_brief|report_progress|revise_steps|archive_steps|save_routine|suggest_routine_change|confirm_handoff|confirm_migration)$/;
const isWork = (name: string) => name !== "ToolSearch" && name !== "TodoWrite" && !BOOKKEEPING.test(name);
/** One short line: a list, table, code block or paragraph break makes a text deliberate output. */
const isShort = (text: string) => {
  const t = text.trim();
  return t.length <= NOTE_MAX && !/[\r\n]/.test(t);
};
/** The coordinator's reply tool (d-0135): its text row is the message, so the call itself never shows. */
const REPLY_TOOL = "mcp__dull__reply";
/** The longest quote of an owner message over a reply. */
const QUOTE_MAX = 80;
/** An owner message as a reply's quote: one line, at most QUOTE_MAX characters ("2 files" when it has no text). */
function quoteOf(text: string, files: number): string {
  const line = text.replace(/\s+/g, " ").trim();
  if (!line) return `${files} file${files === 1 ? "" : "s"}`;
  return line.length > QUOTE_MAX ? `${line.slice(0, QUOTE_MAX).trimEnd()}…` : line;
}

const STATUS_ROWS: Partial<Record<TaskStatus, { icon: EventIcon; text: string }>> = {
  running: { icon: "started", text: "Running" },
  queued: { icon: "queued", text: "Queued" },
  stopped: { icon: "stopped", text: "Stopped" },
  paused: { icon: "paused", text: "Paused" },
  done: { icon: "done", text: "Marked done" },
  draft: { icon: "info", text: "Back to draft" },
};

/**
 * Fold the task log (oldest first) into feed rows. The coordinator's rows stay in order; everything a sub-agent
 * does (tool calls, texts, results, nested agents) is folded into the row of the Agent call that started it, so
 * background sub-agents don't break up the coordinator's tool groups. A question is one row at the ask that its
 * answer attaches to; other requests are left out (the docked Needs-you tray shows the open ones; the decision appears
 * as a quiet row). An extension's rows with one key are one row at the first that its later rows update. A message
 * the owner took back (a "user_withdrawn" row names it) is left out.
 *
 * Notes (owner, d-0089): the coordinator's interim text ("Checking live state…") gets `note`, so it folds into its
 * activity group. A segment runs until a turn's result, an owner message (to the coordinator, a taken-back one too) or
 * a question card. A text is a note when, in its segment, work (a top-level tool call that isn't bookkeeping) and then
 * another coordinator text follow it, it is not the reply (the first text after an owner message or a question card;
 * the first after a result, a background wake, can be a note) and it is short (isShort). So the last text of a
 * segment always stays, and while a turn runs the latest one does.
 *
 * Replies (d-0135): a text the coordinator's reply tool logged (`reply`) is always a message, never a note, and the
 * reply call itself is left out (its text is the message; it isn't work either). It quotes the owner messages it
 * answers unless that is just the nearest one above it. A short text right after a reply, with no work between (the
 * closing line the CLI asks for after a tool call), is a note at once.
 */
export function buildFeed(log: readonly TaskEventEnvelope[]): LogItem[] {
  const items: LogItem[] = [];
  const owner = new Map<string, SubAgentItem>(); // Agent tool_use id (incl. nested) → its sub-agent row
  const calls = new Map<string, ToolCall>(); // tool_use id → call (for its result)
  const requests = new Map<string, PendingRequest>();
  const questions = new Map<string, QuestionItem>();
  const extRows = new Map<string, ExtItem>(); // extRowKey → the row that shows it
  const withdrawn = withdrawnSeqs(log);
  let group: ToolsItem | null = null;
  // the segment's texts that can still turn into notes (short, not the reply); `worked`: work came after it
  let candidates: { item: MsgItem; worked: boolean }[] = [];
  let replyDue = false; // the next coordinator text answers the owner
  let afterReply = false; // a reply and no work since: a short text now only closes the turn
  const asked = new Map<number, string>(); // the owner's shown messages to the coordinator: seq → quote
  let lastAsked: number | null = null; // the nearest of them so far
  const endSegment = (reply: boolean) => {
    candidates = [];
    replyDue = reply;
    afterReply = false;
  };

  const push = (item: LogItem) => {
    items.push(item);
    group = null;
  };

  for (const env of log) {
    const { event: e, at } = env;
    const key = String(env.seq);
    switch (e.kind) {
      case "tool": {
        if (e.name === REPLY_TOOL) break; // its result then finds no call either
        if (!e.parentToolUseId && isWork(e.name)) {
          for (const c of candidates) c.worked = true;
          afterReply = false;
        }
        const call: ToolCall = { toolUseId: e.toolUseId, name: e.name, summary: e.summary, at };
        calls.set(e.toolUseId, call);
        const parent = e.parentToolUseId ? owner.get(e.parentToolUseId) : undefined;
        if (parent) {
          parent.calls.push(call);
          parent.lastAt = at;
          if (AGENT_TOOLS.has(e.name)) owner.set(e.toolUseId, parent);
        } else if (AGENT_TOOLS.has(e.name)) {
          const input = (e.input ?? {}) as Record<string, unknown>;
          const item: SubAgentItem = {
            kind: "subagent",
            key,
            at,
            lastAt: at,
            type: str(input.subagent_type) || "general-purpose",
            description: str(input.description) || e.summary,
            calls: [],
          };
          owner.set(e.toolUseId, item);
          push(item);
        } else {
          // the coordinator's own call (or one of a sub-agent whose start was trimmed from the log)
          if (!group) {
            group = { kind: "tools", key, at, calls: [] };
            items.push(group);
          }
          group.calls.push(call);
          group.at = at;
        }
        break;
      }
      case "tool_result": {
        const call = calls.get(e.toolUseId);
        if (call) call.result = { isError: e.isError, preview: e.preview };
        const sub = owner.get(e.toolUseId);
        if (sub) {
          sub.lastAt = at;
          if (sub.calls.every((c) => c.toolUseId !== e.toolUseId)) {
            // the sub-agent's own Agent call finished (foreground) or was launched (background)
            sub.result = { isError: e.isError, preview: e.preview };
            const id = AGENT_ID_IN_RESULT.exec(e.preview)?.[1];
            if (id) sub.agentId ??= `sub:${env.taskId}:${id}`;
          }
        }
        break;
      }
      case "text": {
        const sub = e.parentToolUseId ? owner.get(e.parentToolUseId) : undefined;
        if (sub) {
          sub.lastText = e.text;
          sub.lastAt = at;
          if (e.agentId) sub.agentId = e.agentId;
        } else if (!e.parentToolUseId) {
          const item: MsgItem = { kind: "msg", key, at, text: e.text };
          if (e.reply) {
            const to = e.reply.to.filter((s) => asked.has(s));
            if (to.length > 1 || (to.length === 1 && to[0] !== lastAsked))
              item.quotes = to.map((s) => asked.get(s)!);
          }
          push(item);
          // work and then this text came after them: they were interim
          for (const c of candidates) if (c.worked) c.item.note = true;
          candidates = candidates.filter((c) => !c.worked);
          if (e.reply) afterReply = true;
          else if (afterReply && isShort(e.text)) item.note = true;
          else if (!replyDue && isShort(e.text)) candidates.push({ item, worked: false });
          replyDue = false;
        }
        break;
      }
      case "user":
        // the owner's own message ends a segment (a taken-back one too: it interrupted); one to a sub-agent doesn't
        if (!e.agentId?.startsWith("sub:")) endSegment(true);
        if (withdrawn.has(env.seq)) break;
        if (!e.agentId?.startsWith("sub:")) {
          asked.set(env.seq, quoteOf(e.text, e.attachments?.length ?? 0));
          lastAsked = env.seq;
        }
        push({
          kind: "user",
          key,
          seq: env.seq,
          at,
          text: e.text,
          ...(e.agentId?.startsWith("sub:") ? { to: e.agentId } : {}),
          ...(e.attachments?.length ? { attachments: e.attachments } : {}),
        });
        break;
      case "request":
        if (e.request.kind === "question") {
          endSegment(true);
          const item: QuestionItem = { kind: "question", key, at, request: e.request };
          questions.set(e.request.id, item);
          push(item);
        } else requests.set(e.request.id, e.request);
        break;
      case "request_resolved": {
        const question = questions.get(e.requestId);
        if (question) question.resolution = resolutionOf(e, at);
        else push({ kind: "event", key, at, ...resolvedText(e.decision, requests.get(e.requestId), e.note) });
        break;
      }
      case "report":
        push({ kind: "milestone", key, at, report: e.report });
        break;
      case "suggestion":
        push({ kind: "suggest", key, at, suggestion: e.suggestion });
        break;
      case "status": {
        const row = STATUS_ROWS[e.status];
        if (row) push({ kind: "event", key, at, icon: row.icon, text: e.detail || row.text });
        break;
      }
      case "result":
        endSegment(false);
        push(
          e.ok
            ? { kind: "event", key, at, icon: "turn", text: "Turn finished" }
            : {
                kind: "event",
                key,
                at,
                icon: "error",
                tone: "red",
                text: `Turn failed · ${e.text.split("\n")[0]}`,
              },
        );
        break;
      case "system":
        if (e.text.startsWith(GUARD_PREFIX))
          push({ kind: "guard", key, at, text: e.text.slice(GUARD_PREFIX.length) });
        else
          push({
            kind: "event",
            key,
            at,
            icon: /^(Context reset|Handed over|Handoff)/.test(e.text) ? "reset" : "info",
            text: e.text,
          });
        break;
      case "agent_message":
        if (!e.agentId)
          push({
            kind: "peer",
            key,
            at,
            text: e.text,
            dir: e.dir,
            peer: e.peer,
            peerName: e.peerName,
            expectReply: !!e.expectReply,
          });
        break;
      case "error":
        push({ kind: "event", key, at, icon: "error", tone: "red", text: e.message });
        break;
      case "step":
        break; // milestone reports carry the step changes
      case "script":
        push({ kind: "script", key, at, run: e.run });
        break;
      case "ext": {
        const shared = extRowKey(e);
        const shown = shared === null ? undefined : extRows.get(shared);
        if (shown) shown.row = e;
        else {
          const item: ExtItem = { kind: "ext", key, at, row: e };
          if (shared !== null) extRows.set(shared, item);
          push(item);
        }
        break;
      }
    }
  }
  return items;
}

// ---------- day separators ----------

const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "Today", "Yesterday", "Mon 10 Nov" (local time). */
export function dayLabel(when: string, now: Date): string {
  const d = new Date(when);
  const days = Math.round((startOfDay(now) - startOfDay(d)) / 86_400_000);
  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  return `${WEEKDAYS[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]}`;
}

/**
 * A day row before the first item and wherever the local date changes. The first one also says when the task
 * started ("Today · started 13:51").
 */
export function withDays(
  items: readonly LogItem[],
  now: Date,
  startedAt: string | null,
): (DayItem | LogItem)[] {
  const out: (DayItem | LogItem)[] = [];
  let day: number | null = null;
  for (const item of items) {
    const d = startOfDay(new Date(item.at));
    if (d !== day) {
      const first = day === null;
      day = d;
      const label = dayLabel(item.at, now);
      out.push({
        kind: "day",
        key: `day-${item.key}`,
        label: first && startedAt ? `${label} · started ${clock(startedAt)}` : label,
      });
    }
    out.push(item);
  }
  return out;
}

// ---------- activity fold ----------

/** The rows that stay in the conversation: messages to and from the owner, questions, routine suggestions. */
const STAYS = new Set<LogItem["kind"]>(["task", "user", "msg", "question", "suggest"]);
/** A coordinator note folds (d-0089). */
const stays = (item: LogItem) => STAYS.has(item.kind) && !(item.kind === "msg" && item.note);

const startOf = (item: LogItem) => (item.kind === "tools" ? (item.calls[0]?.at ?? item.at) : item.at);
const endOf = (item: LogItem) => (item.kind === "subagent" ? item.lastAt : item.at);
/** The last thing that happened in the rows (a sub-agent can outlast the rows after it). */
function lastOf(items: readonly LogItem[]): string {
  let last = "";
  for (const item of items) if (!last || Date.parse(endOf(item)) > Date.parse(last)) last = endOf(item);
  return last;
}

/**
 * Owner's ask (d-0081): everything but the deliberate messages folds into one activity group per run of rows between
 * two of them (tool calls, sub-agents, milestones, scripts, guard blocks, events, agent messages, extensions' rows: any kind
 * not in STAYS); a day row breaks a run too. A run of one row folds too (d-0088: only the messages take room). The
 * coordinator's notes fold with them (owner, d-0089: interim text between tool calls, buildFeed marks it; replies,
 * a segment's last text and long texts stay), so a note joins the runs on both sides of it. The key is its first
 * row's, so it holds while a live run grows (a merged run keeps its first row's).
 */
export function foldActivity(items: readonly (DayItem | LogItem)[]): FeedItem[] {
  const out: FeedItem[] = [];
  let run: LogItem[] = [];
  const flush = () => {
    const [first] = run;
    if (first) out.push({ kind: "activity", key: `activity-${first.key}`, at: lastOf(run), items: run });
    run = [];
  };
  for (const item of items) {
    if (item.kind !== "day" && !stays(item)) run.push(item);
    else {
      flush();
      out.push(item);
    }
  }
  flush();
  return out;
}

/** What an activity group's line counts (only the nonzero ones show). */
export interface ActivityCounts {
  /** From its first row's start to the last thing in it. */
  durationMs: number;
  /** The coordinator's tool calls (a sub-agent's are in its row). */
  toolCalls: number;
  subagents: number;
  milestones: number;
  scripts: number;
  /** Messages between the coordinator and other agents. */
  peers: number;
  /** The coordinator's interim texts (d-0089). */
  notes: number;
  /** Failed tool calls, red event rows (a failed turn, an error) and failed script runs. */
  failed: number;
}

export function activityCounts(items: readonly LogItem[]): ActivityCounts {
  const counts: ActivityCounts = {
    durationMs: 0,
    toolCalls: 0,
    subagents: 0,
    milestones: 0,
    scripts: 0,
    peers: 0,
    notes: 0,
    failed: 0,
  };
  for (const item of items) {
    if (item.kind === "tools") {
      counts.toolCalls += item.calls.length;
      counts.failed += item.calls.filter((c) => c.result?.isError).length;
    } else if (item.kind === "subagent") counts.subagents++;
    else if (item.kind === "milestone") counts.milestones++;
    else if (item.kind === "script") {
      counts.scripts++;
      if (scriptFailed(item.run.outcome)) counts.failed++;
    } else if (item.kind === "peer") counts.peers++;
    else if (item.kind === "msg" && item.note) counts.notes++;
    else if (item.kind === "event" && item.tone === "red") counts.failed++;
  }
  const [first] = items;
  if (first) counts.durationMs = Math.max(0, Date.parse(lastOf(items)) - Date.parse(startOf(first)));
  return counts;
}

/** The row with this key (a jump target), or the activity group it is in. */
export const holdsRow = (item: FeedItem, key: string) =>
  item.key === key || (item.kind === "activity" && item.items.some((i) => i.key === key));

// ---------- agents ----------

/** The task's agents, coordinator first (rail on desktop). */
export const taskAgents = (task: Task, agents: AgentInfo[]) =>
  agents
    .filter((a) => a.taskId === task.id)
    .toSorted((a, b) =>
      a.role === "coordinator" ? -1 : b.role === "coordinator" ? 1 : a.startedAt.localeCompare(b.startedAt),
    );

// ---------- steps strip, streaming text ----------

/**
 * The steps the strip names: the deepest step that is going, waiting on the owner or failed (a nested routine's step
 * inside its group) with the other such members of its parallel group ("2a + 2b"), else the first one still to do
 * (with its group's other ones), else the last one.
 */
export function currentSteps(lines: readonly StepLine[]): StepLine[] {
  const live = (l: StepLine) => l.state === "now" || l.state === "wait" || l.state === "fail";
  const picked = pickStage(lines, live);
  const tops = picked.length ? picked : pickStage(lines, (l) => l.state === "todo");
  const last = lines.at(-1);
  return (tops.length ? tops : last ? [last] : []).flatMap((top) =>
    top.children?.length ? currentSteps(top.children) : [top],
  );
}

/**
 * The streaming text as the live row shows it: plain (no markdown parse per chunk; the landed row renders it) and only
 * its tail, cut at a line or word boundary. Emphasis and code marks are dropped, heading marks too.
 */
export function streamTail(text: string, max = 600): string {
  let tail = text;
  if (tail.length > max) {
    tail = tail.slice(-max);
    const cut = tail.search(/\s/);
    if (cut >= 0 && cut < 80) tail = tail.slice(cut + 1);
  }
  return tail
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/\*\*|__|`/g, "")
    .trim();
}
