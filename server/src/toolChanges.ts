// Tool deletes and edits (owner, 2026-11-22). The Dull agent applies them when the owner asks or approves in its chat
// (delete_tool, update_tool; dullAgent.ts). Coordinators only ask (request_tool_change, agent.ts): the request is kept here
// and sent to the Dull agent, which asks the owner; approving or declining it tells the requester. Name, projects, enabled,
// credential paths and auto-approve stay the owner's (Tools page), and so does the command of a tool with either of the last two.
// A new command also waits on the owner's command card (updateToolAsk; dullApprovals.ts applies it once approved).
import type { Capability, Task, ToolChangeRequest, ToolEdit } from "../../shared/types.ts";
import { db, deleteCapability, persist, saveCapability } from "./store.ts";
import { detect } from "./capabilities.ts";
import { sendAgentMessage } from "./agentMessages.ts";
import { DULL_AGENT } from "./messages.ts";
import { cliCommandError, toolCommandAsk, type CommandAsk } from "./routineTools.ts";
import { clip, LOCAL_NAME_LOWER, newId, now, oneLine } from "./util.ts";

const FIELDS = ["description", "usage", "command"] as const;
const FIELD_MAX = 6000;

// ---------- edits (pure) ----------
/** The fields an edit gives, description and command trimmed. */
function cleanEdit(e: ToolEdit): ToolEdit {
  return {
    ...(typeof e.description === "string" ? { description: e.description.trim() } : {}),
    ...(typeof e.usage === "string" ? { usage: e.usage } : {}),
    ...(typeof e.command === "string" ? { command: e.command.trim() } : {}),
  };
}

const changedFields = (c: Capability, e: ToolEdit) => FIELDS.filter((k) => e[k] !== undefined && e[k] !== c[k]);

/** Why `edit` can't be applied to `c`, or null: nothing changes, a command on a note, an empty one or one cliCommandError refuses, a guarded command. */
export function editError(c: Capability, edit: ToolEdit): string | null {
  const e = cleanEdit(edit);
  const changed = changedFields(c, e);
  if (!changed.length) return `Nothing to change on ${c.name}: give a new description, usage or command.`;
  if (!changed.includes("command")) return null;
  if (c.kind === "note") return `${c.name} is a note: it has no command.`;
  if (!e.command) return "A CLI needs its command (a name on PATH or an absolute path).";
  const bad = cliCommandError(e.command);
  if (bad) return bad;
  const guarded = [c.usesCreds && "takes credential paths", c.autoApprove && "is auto-approved"].filter(Boolean).join(" and ");
  return guarded ? `${c.name} ${guarded}: its command stays the owner's (Tools page).` : null;
}

// ---------- apply (throw Error with the reason) ----------
function findTool(id: string): Capability {
  const c = db.capabilities.find((x) => x.id === id.trim());
  if (!c) throw new Error(`No tool "${id}". Use list_tools for the ids.`);
  return c;
}

/** Delete a tool. */
export function deleteTool(id: string): string {
  const c = findTool(id);
  deleteCapability(c.id);
  return `Deleted ${c.name} (${c.id}).`;
}

/** Edit a tool's description, usage or command (editError rules); a new command is detected again, like PATCH /api/capabilities. */
export async function updateTool(id: string, edit: ToolEdit): Promise<string> {
  const c = findTool(id);
  const err = editError(c, edit);
  if (err) throw new Error(err);
  const e = cleanEdit(edit);
  const changed = changedFields(c, e);
  for (const k of changed) c[k] = e[k]!;
  const commandChanged = changed.includes("command");
  if (commandChanged) c.detected = await detect(c);
  saveCapability(c);
  const found = !commandChanged ? "" : c.detected?.found
    ? ` · ${LOCAL_NAME_LOWER} ✓${c.detected.version ? ` ${clip(c.detected.version, 40)}` : ""}` : ` · ${LOCAL_NAME_LOWER} ✗ (not found)`;
  return `Updated ${c.name} (${c.id}): ${changed.join(", ")}${found}.`;
}

// ---------- requests ----------
/** The pending requests of tasks that still exist. */
export const toolRequests = () => db.toolRequests.filter((r) => db.tasks.some((t) => t.id === r.taskId));

function saveRequests(list: ToolChangeRequest[]) {
  db.toolRequests = list;
  persist("toolRequests");
}

export interface ToolRequestInput { id: string; action: "delete" | "edit"; justification: string; proposed?: ToolEdit }

/** request_tool_change: checked and kept, one per task and tool (a repeat replaces it in place). Throws Error with the reason. */
export function addToolRequest(taskId: string, a: ToolRequestInput): ToolChangeRequest {
  const c = findTool(a.id);
  const justification = a.justification.trim();
  if (!justification) throw new Error("justification is required: why the change is needed.");
  const given = cleanEdit(a.proposed ?? {});
  let proposed: ToolEdit | undefined;
  if (a.action === "delete") {
    if (Object.keys(given).length) throw new Error('A delete takes no proposal. To change fields, use action "edit".');
  } else {
    if (!Object.keys(given).length) throw new Error("An edit needs proposed: the new description, usage or command.");
    const err = editError(c, given);
    if (err) throw new Error(err);
    proposed = Object.fromEntries(changedFields(c, given).map((k) => [k, given[k]]));
  }
  const r: ToolChangeRequest = {
    id: newId("tr"), taskId, toolId: c.id, toolName: c.name, action: a.action, justification, ...(proposed ? { proposed } : {}), at: now(),
  };
  const list = toolRequests();
  const i = list.findIndex((x) => x.taskId === taskId && x.toolId === c.id);
  saveRequests(i >= 0 ? list.map((x, j) => (j === i ? r : x)) : [...list, r]);
  return r;
}

/** Drops a request (the requester's message to the Dull agent failed). */
export const dropToolRequest = (id: string) => saveRequests(toolRequests().filter((x) => x.id !== id));

/** "delete App Store Connect CLI (asc)", "edit asc's usage, command" */
const what = (r: ToolChangeRequest) =>
  `${r.action} ${r.toolName} (${r.toolId})${r.action === "edit" ? `: ${Object.keys(r.proposed ?? {}).join(", ")}` : ""}`;

/** What the Dull agent gets for a request: the request in full and how to handle it. */
export function requestMessage(r: ToolChangeRequest, task: Pick<Task, "id" | "title">): string {
  const p = r.proposed ?? {};
  const proposal = FIELDS.filter((k) => p[k] !== undefined).map((k) => `${k}:\n${clip(p[k]!, FIELD_MAX) || "(empty)"}`);
  const apply = r.action === "delete" ? "delete_tool" : "update_tool";
  return [
    `Tool change request ${r.id} from "${task.title}" (task:${task.id}): ${what(r)}.`,
    `Justification: ${clip(r.justification, FIELD_MAX)}`,
    ...(proposal.length ? [`Proposed new values (get_tool { id: "${r.toolId}" } shows the tool now):\n\n${proposal.join("\n\n")}`] : []),
    [
      "What to do:",
      "- Ask the owner in your reply: what it asks, its justification in a line, and your recommendation (approve or decline, one line why).",
      "- Never apply it before the owner's OK in this chat.",
      `- Approved: ${apply} { id: "${r.toolId}", requestId: "${r.id}" }` +
        `${r.action === "edit" ? " (fields you omit take the proposal; change them as the owner says)" : ""}.`,
      `- Declined: decline_tool_change { requestId: "${r.id}", reason }.`,
      "- The server tells the requester either way, so skip the message_agent reply below.",
    ].join("\n"),
  ].join("\n\n");
}

/** list_tasks: the pending requests, on top. */
export function toolRequestsText(requests: ToolChangeRequest[], tasks: Pick<Task, "id" | "title">[]): string {
  const title = (id: string) => tasks.find((t) => t.id === id)?.title ?? id;
  return [
    `Tool change requests pending (${requests.length}): ask the owner, then apply with the requestId or decline_tool_change.`,
    ...requests.map((r) => `- ${r.id}: "${title(r.taskId)}" (task:${r.taskId}) asks to ${what(r)} · ${clip(oneLine(r.justification), 200)}`),
  ].join("\n");
}

// ---------- answers (the Dull agent) ----------
/** The pending request, checked against the tool and action it is answered with before anything changes. */
function requestFor(requestId: string, toolId?: string, action?: ToolChangeRequest["action"]): ToolChangeRequest {
  const r = toolRequests().find((x) => x.id === requestId.trim());
  if (!r) throw new Error(`No pending tool change request "${requestId}". list_tasks shows the pending ones.`);
  if (toolId !== undefined && r.toolId !== toolId.trim()) throw new Error(`Request ${r.id} is about ${r.toolName} (${r.toolId}), not "${toolId}".`);
  if (action && r.action !== action)
    throw new Error(`Request ${r.id} asks to ${r.action} the tool: answer it with ${r.action === "delete" ? "delete_tool" : "update_tool"}, or decline_tool_change.`);
  return r;
}

/** Tells the requester; a failed send undoes nothing and says so. */
function tell(r: ToolChangeRequest, text: string): string {
  try {
    sendAgentMessage(DULL_AGENT, `task:${r.taskId}`, text, false);
    return ` Told the requester (task:${r.taskId}).`;
  } catch (e: any) {
    return ` Telling the requester failed (${clip(oneLine(String(e?.message ?? e)), 200)}): tell it with message_agent to "task:${r.taskId}".`;
  }
}

/** delete_tool: with a requestId, that request is answered (approved) and its requester told. */
export function deleteToolAs(id: string, requestId?: string): string {
  const r = requestId ? requestFor(requestId, id, "delete") : null;
  const out = deleteTool(id);
  if (!r) return out;
  dropToolRequest(r.id);
  return out + tell(r, `The owner approved your request ${r.id}: ${r.toolName} (${r.toolId}) is deleted.`);
}

/**
 * update_tool's ask (round 6): a new command makes the server run its version check on every machine, so the change waits
 * on the owner's command card. null when the command doesn't change (apply it at once, as before). Checks what
 * updateToolAs would (the request, editError) first: throws Error with the reason. The ask's input is updateToolAs's
 * arguments ({ id, ...edit, requestId }).
 */
export function updateToolAsk(id: string, edit: ToolEdit, why: string, requestId?: string): CommandAsk | null {
  const c = findTool(id);
  const r = requestId ? requestFor(requestId, c.id, "edit") : null;
  const given = cleanEdit(edit);
  const merged = cleanEdit(r ? { ...r.proposed, ...given } : given);
  const err = editError(c, merged);
  if (err) throw new Error(err);
  if (!changedFields(c, merged).includes("command")) return null;
  return toolCommandAsk("update_tool", c, merged.command!, why, { id: c.id, ...given, ...(r ? { requestId: r.id } : {}) }, c.command);
}

/** update_tool: with a requestId, omitted fields take its proposal, and the request is answered (approved). */
export async function updateToolAs(id: string, edit: ToolEdit, requestId?: string): Promise<string> {
  const r = requestId ? requestFor(requestId, id, "edit") : null;
  const given = cleanEdit(edit);
  const out = await updateTool(id, r ? { ...r.proposed, ...given } : given);
  if (!r) return out;
  dropToolRequest(r.id);
  const adjusted = FIELDS.filter((k) => given[k] !== undefined && given[k] !== r.proposed?.[k]);
  return out + tell(r, `The owner approved your request ${r.id}: ${r.toolName} (${r.toolId}) is updated` +
    `${adjusted.length ? `, with the owner's changes to ${adjusted.join(", ")} (get_tool shows it)` : " as proposed"}.`);
}

/** decline_tool_change: the request is dropped and its requester gets the reason. */
export function declineToolRequest(requestId: string, reason: string): string {
  const r = requestFor(requestId);
  const why = oneLine(reason);
  if (!why) throw new Error("reason is required: one line why.");
  dropToolRequest(r.id);
  return `Declined ${r.id}.` + tell(r, `The owner declined your request ${r.id} to ${what(r)}. Why: ${clip(why, 500)}`);
}
