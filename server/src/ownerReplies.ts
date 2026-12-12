// Owner replies (d-0135): every owner message to a coordinator stays open (Task.unanswered) until the coordinator's `reply`
// tool covers it; a turn that ends with one the agent took in still open is sent back to answer it, at most
// REPLY_SEND_BACKS times per message (then gaveUp: the owner's row shows "Not answered"). Pure: the glue is in agent.ts.
import type { Task } from "../../shared/types.ts";
import { clip, hhmm, oneLine } from "./util.ts";

export const REPLY_SEND_BACKS = 2;
export type OpenMessage = NonNullable<Task["unanswered"]>[number];
/** An owner message as quoted back to the agent or the owner (its "user" row: seq, time, raw text). */
export type OwnerMsg = { seq: number; at: string; text: string };

const HEAD = "[Dull] The owner wrote in your Messages thread";

/**
 * What a coordinator receives for the owner's message: its number and time, the text, and that only a reply reaches them.
 * The thread's row stays the raw text. envelopeSeqs reads the number back out of whatever text carries it.
 */
export const ownerMessage = (text: string, seq: number, at: string) =>
  `${HEAD} (message ${seq}, ${hhmm(at)}):\n\n${text}\n\n` +
  `Answer it with the reply tool (to: [${seq}]): only your replies reach the owner, never your thinking, files, the brief, ` +
  "report_progress or message_agent. Answer each of their questions, briefly. If the answer needs work first, reply now " +
  "with partial: true (what you're doing), then reply again with the answer. Then carry on.";

/** The owner messages (seqs) whose envelopes a text sent to the agent carries: joined, held, queued and wake texts alike. */
export function envelopeSeqs(text: string): number[] {
  const out: number[] = [];
  for (const m of text.matchAll(/(?:^|\n)\[Dull\] The owner wrote in your Messages thread \(message (\d+), /g)) out.push(Number(m[1]));
  return out;
}

/** A new owner message is open (oldest first, never twice). */
export function openMessage(list: readonly OpenMessage[] | undefined, seq: number): OpenMessage[] {
  const all = list ?? [];
  if (all.some((x) => x.seq === seq)) return [...all];
  return [...all, { seq, sentBack: 0 }].sort((a, b) => a.seq - b.seq);
}

/** It is gone (withdrawn before the agent read it): nothing to answer. */
export const dropMessage = (list: readonly OpenMessage[] | undefined, seq: number): OpenMessage[] =>
  (list ?? []).filter((x) => x.seq !== seq);

/**
 * What a reply covers. to omitted or empty = every open message; else the named ones that are open or known (an earlier
 * owner message to this coordinator: a follow-up answer). None of the named ones valid = an error, nothing is sent. A
 * partial reply closes nothing; a full one closes its open targets. to = what the reply row records.
 */
export function coverReply(
  list: readonly OpenMessage[] | undefined, to: readonly number[] | undefined, partial: boolean, known: (seq: number) => boolean,
): { list: OpenMessage[]; to: number[] } | { error: string } {
  const open = list ?? [];
  const isOpen = (s: number) => open.some((x) => x.seq === s);
  const targets = to?.length ? [...new Set(to)].filter((s) => isOpen(s) || known(s)) : open.map((x) => x.seq);
  if (to?.length && !targets.length) return { error: notOpenError(to, open.map((x) => x.seq)) };
  return { list: partial ? [...open] : open.filter((x) => !targets.includes(x.seq)), to: targets };
}

const notOpenError = (to: readonly number[], open: readonly number[]) =>
  `Nothing sent: ${to.length > 1 ? `messages ${to.join(", ")} aren't` : `message ${to[0]} isn't`} one of the owner's messages to you. ` +
  (open.length ? `Open: ${open.map((s) => `message ${s}`).join(", ")}; send again with one of those in to (or omit to).` : "None is open: send again without to.");

/**
 * At a turn's end: the open messages the agent took in this session and isn't waiting on (a partial reply while its work
 * still runs) are due. Each due one is sent back until it was REPLY_SEND_BACKS times, then it gives up (the turn ends).
 */
export function replyPlan(
  list: readonly OpenMessage[] | undefined, tookIn: (seq: number) => boolean, waiting: (seq: number) => boolean,
): { list: OpenMessage[]; sendBack: number[]; gaveUp: number[] } {
  const sendBack: number[] = [];
  const gaveUp: number[] = [];
  const next = (list ?? []).map((x) => {
    if (x.gaveUp || !tookIn(x.seq) || waiting(x.seq)) return x;
    if (x.sentBack < REPLY_SEND_BACKS) { sendBack.push(x.seq); return { ...x, sentBack: x.sentBack + 1 }; }
    gaveUp.push(x.seq);
    return { ...x, gaveUp: true };
  });
  return { list: next, sendBack, gaveUp };
}

const quote = (m: OwnerMsg, n: number) => `«${clip(oneLine(m.text), n) || "(files only)"}»`;
const times = (msgs: readonly OwnerMsg[]) => msgs.map((m) => hhmm(m.at)).join(", ");
const plural = (msgs: readonly unknown[], one: string, many: string) => (msgs.length === 1 ? one : many);
const toList = (msgs: readonly OwnerMsg[]) => `[${msgs.map((m) => m.seq).join(", ")}]`;

/** The send-back line: the turn ended with these still unanswered. */
export const replySendBackText = (msgs: readonly OwnerMsg[]) =>
  `[Dull] Your turn ended, but the owner is still waiting for your answer to:\n` +
  msgs.map((m) => `- message ${m.seq} (${hhmm(m.at)}): ${quote(m, 200)}`).join("\n") +
  `\n\nOnly a reply answers them (your thinking, other text, files and report_progress don't). Answer now with reply ` +
  `(to: ${toList(msgs)}), briefly. If the answer isn't ready, reply with partial: true: what you're doing and when they'll have it.`;

/** The owner's system row for a send-back. */
export const replySentBackRow = (msgs: readonly OwnerMsg[]) =>
  `Sent back to answer your ${plural(msgs, "message", "messages")} (${times(msgs)})`;

/** The owner's system row when the limit is reached and the turn ends anyway. */
export const replyGaveUpRow = (msgs: readonly OwnerMsg[]) =>
  `The agent ended its turn without answering your ${plural(msgs, "message", "messages")} (${times(msgs)})`;

/**
 * The reply tool's result once sent (d-0161): what is still open, and how the turn goes on. A full reply says not to restate
 * it (the task chat would show the answer twice). endTurn: `_meta` "claude/endTurn" makes Claude Code end the turn right
 * after this tool batch, with no further model call (so no closing text, and no "no visible output" nudge).
 */
export function replyResult(stillOpen: readonly OwnerMsg[], o: { partial: boolean; endTurn: boolean }) {
  const next = o.endTurn ? " Your turn ends now." : o.partial ? "" : " Don't repeat, sum up or point to it in text (that shows " +
    "as a second message); if nothing else is left, end with one short line at most.";
  const open = stillOpen.length ? ` Still open: ${stillOpen.map((m) => `message ${m.seq} (${hhmm(m.at)}) ${quote(m, 60)}`).join("; ")}.` : "";
  const text = (o.partial ? "Sent to the owner." : "Sent to the owner; it's in their chat.") + next + open;
  return { content: [{ type: "text" as const, text }], ...(o.endTurn ? { _meta: { "claude/endTurn": true } } : {}) };
}

/**
 * Claude Code's silent-turn reminder for a coordinator session (env CLAUDE_CODE_SILENT_TURN_REMINDER_TEXT, d-0161). The CLI
 * doesn't count a reply (an MCP tool call) as visible text, and its own reminder ("say in a few words what you're doing")
 * made agents restate the reply they had just sent.
 */
export const SILENT_TURN_REMINDER =
  "No visible text from you for a while. If you're still working, add one short status line (it folds into the activity). " +
  "If you've just replied to the owner, don't repeat or sum up the reply: one short line at most.";

/** The continuation note's section: the owner messages still waiting for a reply after a context reset or a wake. */
export const waitingSection = (msgs: readonly OwnerMsg[]) =>
  msgs.length
    ? `The owner is still waiting for your answer to:\n${msgs.map((m) => `- message ${m.seq} (${hhmm(m.at)}): ${quote(m, 200)}`).join("\n")}\n` +
      `Answer with the reply tool (to: ${toList(msgs)}).`
    : "";
