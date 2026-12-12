// The Dull agent's approvals.
// - The owner-only gate (`ownerAsks`, pure): tools the owner must ask for (projects, tool deletes and edits, an
//   extension's owner-only tools) run only in a turn the owner's own message is in, with no other agent's or server
//   message in it.
// - Its command cards (owner, 2026-12-02): a save_routine / add_tool / update_tool / set_project_check that makes the
//   server run new commands is reviewed by the reviewer sub-agent (commandReview.ts), then waits on a card on the Dull
//   agent's AgentInfo (`pending`: kept in db.agents across restarts, sent with the `agent` SSE event). Non-blocking: the
//   agent carries on; the owner answers with POST /api/messages/dull/respond, and the server applies the call then, only
//   while its new commands are still the ones on the card, and tells the agent. Never imports dullAgent.ts (it passes its
//   `tell` in).
import type { AgentInfo, DullRespondBody, PendingRequest, ToolEdit, VersionAuthor } from "../../shared/types.ts";
import { db } from "./store.ts";
import { getAgent, putAgent } from "./agents.ts";
import { addThreadEntry, bumpUnread, DULL_AGENT } from "./messages.ts";
import {
  addToolAs, addToolAsk, askChanged, checkAsk, isAskTool, newToolFromAgent, nothingDone, saveRoutineAs, saveRoutineAsk,
  type AddToolInput, type AskTool, type CommandAsk, type CommandGate, type SaveRoutineInput,
} from "./routineTools.ts";
import { updateToolAs, updateToolAsk } from "./toolChanges.ts";
import { machineCheckOf, updateProject } from "./projects.ts";
import { cardSlots, commandCard, MAX_OPEN_CARDS, reviewCommands, type ReviewOutcome } from "./commandReview.ts";
import { notify } from "./notify.ts";
import { clip, HttpError, newId, now, oneLine } from "./util.ts";

// ---------- the owner-only gate (pure) ----------
/** Who sent one message to the Dull agent: the owner (when they wrote it), or anyone else (a coordinator, the server). */
export interface MessageFrom { owner?: string; other?: true }

/**
 * The owner asked for this: the turn's messages (sent and not answered yet) hold the owner's own and nothing from another
 * agent or the server (their text could claim the owner's OK). Answering a coordinator's request, that owner message must
 * have come after the request did: an owner message from before it never approves it.
 */
export function ownerAsks(inputs: MessageFrom[], request?: { at: string }): boolean {
  if (inputs.some((i) => i.other)) return false;
  return inputs.some((i) => !!i.owner && (!request || i.owner > request.at));
}

/** Who sent messages joined into one (held during a handoff): anyone else's text in it makes it `other` too. */
export function mergeFrom(froms: MessageFrom[]): MessageFrom {
  const owner = froms.map((f) => f.owner ?? "").sort().at(-1);
  return { ...(owner ? { owner } : {}), ...(froms.some((f) => f.other) ? { other: true as const } : {}) };
}

// ---------- the cards' calls ----------
const DULL_AUTHOR: VersionAuthor = { by: "agent", agentId: DULL_AGENT };

/** What a card keeps to apply its call later (PendingRequest.input): the tool, its arguments without `why`, and its command keys. */
export type CardCall = { tool: AskTool; args: Record<string, unknown>; why: string; keys: string[] };

/** The card's call, or null when its input lacks one. */
export function callOf(card: Pick<PendingRequest, "input">): CardCall | null {
  const i = card.input ?? {};
  const ok = isAskTool(i.tool) && !!i.args && typeof i.args === "object" && Array.isArray(i.keys) && i.keys.every((k) => typeof k === "string");
  return ok ? { tool: i.tool as AskTool, args: i.args as Record<string, unknown>, why: String(i.why ?? ""), keys: i.keys as string[] } : null;
}

/** "Nothing is saved" / "… added" / "… changed" (until the owner approves). */
const Nothing = (tool: AskTool) => nothingDone(tool).replace(/^nothing was/, "Nothing is");
/** The data the asks are worked out from (db; tests pass their own lists). update_tool's ask reads db's tools and requests. */
type Lists = Pick<typeof db, "routines" | "capabilities" | "projects">;

/** update_tool's arguments: updateToolAs(id, edit, requestId). */
function toolArgs(a: Record<string, unknown>): { id: string; requestId?: string; edit: ToolEdit } {
  const { id, requestId, ...edit } = a;
  return { id: String(id ?? ""), ...(typeof requestId === "string" ? { requestId } : {}), edit: edit as ToolEdit };
}

/** set_project_check's project (its id in the arguments), as it is now. Throws Error when it's gone. */
function projectOf(a: Record<string, unknown>, projects: Lists["projects"]) {
  const p = projects.find((x) => x.id === a.project);
  if (!p) throw new Error(`The project ${clip(oneLine(String(a.project ?? "")), 60)} no longer exists.`);
  return p;
}

/** The call's ask, worked out again from the routines, tools and projects as they are now. Throws Error with the reason. */
function askOf(call: CardCall, d: Lists = db): CommandAsk | null {
  const a = call.args;
  switch (call.tool) {
    case "save_routine": return saveRoutineAsk(a as unknown as SaveRoutineInput, call.why, d.routines, d.projects);
    case "add_tool": return addToolAsk(newToolFromAgent(a as unknown as AddToolInput, d.capabilities, d.projects), a as unknown as AddToolInput, call.why);
    case "update_tool": { const t = toolArgs(a); return updateToolAsk(t.id, t.edit, call.why, t.requestId); }
    case "set_project_check": return checkAsk(projectOf(a, d.projects), machineCheckOf(a.command), call.why, a);
  }
}

/** The approved call, applied as the Dull agent would have (throws Error with the reason). */
async function applyCall(call: CardCall): Promise<string> {
  const a = call.args;
  switch (call.tool) {
    case "save_routine": return saveRoutineAs(DULL_AUTHOR, a as unknown as SaveRoutineInput);
    case "add_tool": return addToolAs(a as unknown as AddToolInput);
    case "update_tool": { const t = toolArgs(a); return updateToolAs(t.id, t.edit, t.requestId); }
    case "set_project_check": {
      const p = updateProject(projectOf(a, db.projects), { machineCheck: a.command });
      return `Saved ${p.name}'s machine check: ${clip(oneLine(p.machineCheck ?? ""), 120) || "none"}.`;
    }
  }
}

/**
 * Before an approved card is applied: the call's new commands, worked out again from the routines, tools and projects as
 * they are now, must be exactly the ones on the card (a change meanwhile can change them). null = apply it; else why not
 * (nothing applied).
 */
export function recheck(call: CardCall, d: Lists = db): string | null {
  try {
    return askChanged(call, askOf(call, d));
  } catch (e: any) {
    return `${clip(oneLine(String(e?.message ?? e)), 300)} So ${nothingDone(call.tool)}.`;
  }
}

// ---------- the cards on the Dull agent's AgentInfo ----------
export const dullCards = (): PendingRequest[] => getAgent(DULL_AGENT)?.pending ?? [];

function setCards(pending: PendingRequest[]) {
  const a = getAgent(DULL_AGENT);
  if (!a) throw new Error("The Dull agent isn't set up yet.");
  const { pending: _, ...rest } = a;
  putAgent(pending.length ? { ...rest, pending } : rest);
}

/** A card for an ask and its review (commandCard's title, summary and structured approval), added to the Dull agent's open cards. */
export function addCard(ask: CommandAsk, outcome: ReviewOutcome): PendingRequest {
  const card = commandCard(ask, outcome);
  const call: CardCall = { tool: ask.tool, args: ask.input, why: ask.why, keys: ask.keys };
  const req: PendingRequest = {
    id: newId("req"), kind: "approval", toolName: `mcp__dull__${ask.tool}`, title: card.title, summary: card.summary,
    input: call, approval: card.approval, canAlwaysAllow: false, agentId: DULL_AGENT, createdAt: now(),
  };
  setCards([...dullCards(), req]);
  return req;
}

/** The owner hears of a new card: a row in the Dull agent's thread, an unread and a push (the Needs you level). */
function tellOwner(req: PendingRequest) {
  addThreadEntry(DULL_AGENT, { kind: "system", text: `Needs you: ${req.title}. ${req.summary}` });
  bumpUnread(DULL_AGENT);
  void notify("needsYou", { id: DULL_AGENT, title: "Dull agent" }, req.summary, "Needs you",
    { url: `/messages/${DULL_AGENT}`, title: "Open the Dull agent" });
}

/** Asks in review (not on a card yet): they count toward the cap with the open cards. */
const slots = cardSlots(MAX_OPEN_CARDS);
/** The calls in review, so a repeat while one is reviewed gets no second card. */
const reviewing = new Set<string>();
const callKey = (tool: AskTool, args: Record<string, unknown>) => JSON.stringify([tool, args]);

/**
 * routineTools' gate for the Dull agent (also update_tool / set_project_check in dullAgent.ts): the review, then a card
 * the owner answers later. Returns at once with what happens next; the call it would apply is kept on the card (`apply`
 * is not used: the approval may come after a restart). A repeat of an open or reviewed call gets no second card; at most
 * MAX_OPEN_CARDS open and in review.
 */
export const dullCommandGate: CommandGate = async (ask, _apply, signal) => {
  const key = callKey(ask.tool, ask.input);
  const same = dullCards().find((p) => { const c = callOf(p); return !!c && callKey(c.tool, c.args) === key; });
  if (same) return { text: `This is already on the owner's card ${same.id}. ${Nothing(ask.tool)} until they approve; you're told when they answer.` };
  if (reviewing.has(key)) return { text: `This is in review for the owner's card already. ${Nothing(ask.tool)} until they approve; you're told when they answer.` };
  if (!slots.take(DULL_AGENT, dullCards().length))
    return { text: `${MAX_OPEN_CARDS} cards already wait for the owner, so ${nothingDone(ask.tool)}. Ask again once they have answered some.`, error: true };
  reviewing.add(key);
  try {
    const outcome = await reviewCommands(ask, signal);
    if (signal?.aborted) return { text: `Cancelled: ${nothingDone(ask.tool)}.`, error: true };
    const req = addCard(ask, outcome);
    tellOwner(req);
    return {
      text: `Asked the owner: card ${req.id} in this chat, with the reviewer's notes (${req.title}). ${Nothing(ask.tool)} until they ` +
        `approve: the server then applies it and tells you the result, or tells you they declined. Don't call ${ask.tool} for it again meanwhile.`,
    };
  } finally {
    reviewing.delete(key);
    slots.release(DULL_AGENT);
  }
};

/**
 * POST /api/messages/dull/respond. The card is taken off first (a second tap finds nothing: 409). allow: checked again
 * (recheck), then applied as the Dull agent; deny: dropped, nothing applied. `tell` puts a row in its thread and tells the
 * agent (dullAgent.ts wakeDullAgent). Returns the Dull agent's AgentInfo.
 */
export async function respondCard(body: DullRespondBody, tell: (row: string, text: string) => void): Promise<AgentInfo> {
  const card = dullCards().find((p) => p.id === body.requestId);
  if (!card) throw new HttpError(409, "This request is no longer active.");
  setCards(dullCards().filter((p) => p.id !== card.id));
  const call = callOf(card);
  const note = clip(oneLine(body.message ?? ""), 500);
  const head = `your ${card.toolName.replace("mcp__dull__", "")} card ${card.id} (${clip(card.summary, 200)})`;
  if (!call) {
    tell(`Dropped: ${card.summary} (its call is missing)`, `[Dull] The server dropped ${head}: its call is missing, so nothing changed.`);
    return getAgent(DULL_AGENT)!;
  }
  if (body.decision === "deny") {
    tell(`Declined: ${card.summary}${note ? ` · ${note}` : ""}`,
      `[Dull] The owner declined ${head}, so ${nothingDone(call.tool)}.${note ? ` Their note: ${note}` : ""}`);
    return getAgent(DULL_AGENT)!;
  }
  let result = recheck(call);
  let ok = false;
  if (!result) {
    try {
      result = await applyCall(call);
      ok = true;
    } catch (e: any) {
      result = `${clip(oneLine(String(e?.message ?? e)), 300)} So ${nothingDone(call.tool)}.`;
    }
  }
  tell(ok ? `Approved: ${result}` : `Approved, not applied: ${result}`,
    `[Dull] The owner approved ${head}. ${ok ? result : `It wasn't applied: ${result}`}`);
  return getAgent(DULL_AGENT)!;
}
