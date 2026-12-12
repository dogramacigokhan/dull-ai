// Agent-to-agent messages (C1): coordinators and the Dull agent message each other with mcp__dull__list_agents /
// message_agent. A message is logged in both threads (agent_message out / in) and goes straight into the target's live
// session or wakes it, like the owner's messages (never held by the working-tasks limit). The target is told how to reply.
// Loop guard: per sender -> target pair at most MESSAGE_LIMIT.count messages per MESSAGE_LIMIT.windowMs.
// agent.ts and dullAgent.ts register how to deliver to their agents (no import cycle).
import { tool } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import type { Task, TaskEvent } from "../../shared/types.ts";
import { taskMachine } from "../../shared/folders.ts";
import { isScriptOnly } from "../../shared/params.ts";
import { findTask, taskRef } from "../../shared/taskRef.ts";
import { db, addEvent } from "./store.ts";
import { coordinatorId, getAgent } from "./agents.ts";
import { addThreadEntry, parseAgentId, DULL_AGENT } from "./messages.ts";
import { clip, oneLine } from "./util.ts";
import { currentStepText } from "./steps.ts";
import { machineName } from "./machines.ts";
import { splitAwait } from "./integrations/manifest.ts";
import { getIntegration } from "./integrations/registry.ts";

// ---------- pure ----------
export const MESSAGE_LIMIT = { count: 12, windowMs: 10 * 60_000 };

/** One sender -> target pair's send times after trying to send at `at` (ms): ok while fewer than `count` sends in the window. */
export function rateCheck(times: number[], at: number, limit = MESSAGE_LIMIT): { ok: boolean; times: number[] } {
  const recent = times.filter((t) => at - t < limit.windowMs);
  return recent.length >= limit.count ? { ok: false, times: recent } : { ok: true, times: [...recent, at] };
}

/** The hidden prompt the target receives. */
export function inboundText(from: string, fromName: string, text: string, expectReply: boolean): string {
  return [
    `[Dull] Message from another agent: ${fromName} (agent id "${from}").`,
    text.trim(),
    "---",
    `Reply with mcp__dull__message_agent to: "${from}"${expectReply ? " (it is waiting for your answer)" : ", if an answer is useful"}. ` +
    "Text you write here doesn't reach it; the owner sees the exchange in both threads.",
  ].join("\n\n");
}

// ---------- labels ----------
/** "Dull agent", `"<task title>" (d-0042) · <project>`, or "<integration name> <job id>" for an awaited job. */
export function agentName(agentId: string): string {
  const wait = splitAwait(agentId);
  if (wait) return `${getIntegration(wait.id)?.name ?? wait.id} ${wait.job}`;
  const ref = parseAgentId(agentId);
  if (!ref || ref.kind === "dull") return "Dull agent";
  const t = db.tasks.find((x) => x.id === ref.taskId);
  const project = db.projects.find((p) => p.id === t?.projectId)?.name;
  return t ? `"${t.title}" (${taskRef(t.num)})${project ? ` · ${project}` : ""}` : agentId;
}

/** A message_agent target as typed (owner, 2026-11-23): "task:d-0042", "d-0042" or a bare task id -> "task:<id>"; else as is. */
export function agentTarget(to: string, tasks: readonly Pick<Task, "id" | "num">[]): string {
  const s = to.trim();
  const t = findTask(tasks, s.startsWith("task:") ? s.slice("task:".length) : s);
  return t ? coordinatorId(t.id) : s;
}

const k = (n: number) => (n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));

/** A build no agent touched (shared/params.ts isScriptOnly), as agents read it: "scripts on Mac, no agent". */
const scriptsOn = (t: Task) => `scripts on ${machineName(taskMachine(t))}, no agent`;

/**
 * list_agents: the Dull agent and every started coordinator (done ones too: a message reopens them), except `self`.
 * A build running scripts with no agent (isScriptOnly) is no agent: the waiting and running ones are listed apart.
 */
export function listAgentsText(self: string): string {
  const lines: string[] = [];
  const builds: string[] = [];
  if (self !== DULL_AGENT) lines.push(`- dull · Dull agent (the owner's app-wide assistant; knows every task) · ${getAgent(DULL_AGENT)?.status ?? "asleep"}`);
  for (const t of db.tasks) {
    const id = coordinatorId(t.id);
    if (id === self) continue;
    if (isScriptOnly(t)) {
      if (t.status === "running" || t.status === "queued") builds.push(`- ${id} · build ${agentName(id)} · ${scriptsOn(t)} · ${t.status}${currentStepText(t)}`);
      continue;
    }
    if (!t.startedAt) continue;
    const a = getAgent(id);
    const step = currentStepText(t);
    const ctx = a?.context ? ` · context ${k(a.context.used)}` : "";
    lines.push(`- ${id} · coordinator of ${agentName(id)} · ${a?.status ?? t.status}${step}${ctx}`);
  }
  if (builds.length) lines.push("Builds (scripts only: no agent, 0 tokens; they can't be messaged):", ...builds);
  return lines.length ? lines.join("\n") : "(no other agents)";
}

// ---------- delivery ----------
/**
 * How a message reaches a coordinator / the Dull agent (registered by agent.ts and dullAgent.ts). server = a server line
 * (deliverToCoordinator), which waits while its task is paused for a restart. Returns a note for the sender, if any.
 */
type Deliverer = (targetId: string, text: string, server?: boolean) => string | void;
const deliverers: Partial<Record<"coordinator" | "dull", Deliverer>> = {};
export const registerDeliverer = (kind: "coordinator" | "dull", fn: Deliverer) => { deliverers[kind] = fn; };

const sent = new Map<string, number[]>();
/** Agents each agent asked with expectReply and hasn't heard back from (agent.ts turns this into Task.awaiting at a turn end). */
const asks = new Map<string, Set<string>>();
export const awaitedBy = (agentId: string) => [...(asks.get(agentId) ?? [])];
export const clearAsks = (agentId: string) => { asks.delete(agentId); };
/** agentId waits on `awaited` too (an agent id, or an integration job's "<id>:<job>"): its task then waits without a slot at its turn's end. */
export const addAsk = (agentId: string, awaited: string) => { asks.set(agentId, new Set([...(asks.get(agentId) ?? []), awaited])); };
/** agentId no longer waits on `awaited`; true when it did. */
export const clearAsk = (agentId: string, awaited: string) => asks.get(agentId)?.delete(awaited) ?? false;

/**
 * A server line straight into a task's coordinator (agent.ts's deliver: pushed into its session, else it wakes, or it is
 * queued; held while the task is paused for a restart, restart.ts heldForRestart): no thread rows, no rate limit, no reply
 * hint. Returns the deliverer's note (e.g. it is queued or held).
 */
export const deliverToCoordinator = (taskId: string, text: string) => deliverers.coordinator?.(coordinatorId(taskId), text, true);

/** A row in an agent's thread: its task log (coordinator) or its own log (the Dull agent). */
function logRow(agentId: string, event: TaskEvent) {
  const ref = parseAgentId(agentId);
  if (ref?.kind === "coordinator") addEvent(ref.taskId, event);
  else if (ref?.kind === "dull") addThreadEntry(DULL_AGENT, event);
}

/** Checks the target exists and may be messaged; returns an error text, else null. */
function targetError(from: string, to: string): string | null {
  if (to === from) return "That's you. Use list_agents to find another agent.";
  const ref = parseAgentId(to);
  if (ref?.kind === "dull") return null;
  if (ref?.kind !== "coordinator") return `Unknown agent "${to}". Use an id from list_agents: "dull" or "task:<taskId>" (or a task ref like d-0042).`;
  const t = db.tasks.find((x) => x.id === ref.taskId);
  if (!t) return `No task ${ref.taskId}. Use list_agents.`;
  if (isScriptOnly(t))
    return `"${t.title}" is a build (${scriptsOn(t)}): there is no agent to message, and opening one on it is the owner's ` +
      "call (Ask an agent, in the app). The owner gets its result as a push.";
  if (!t.startedAt) return `"${t.title}" hasn't started yet; the owner starts it from the app.`;
  return null;
}

/** message_agent: rate-limit, log both rows, deliver. Returns the text for the sender's tool result; throws Error with a reason. */
export function sendAgentMessage(from: string, to: string, text: string, expectReply: boolean, at = Date.now()): string {
  text = text.trim();
  if (!text) throw new Error("Empty message.");
  to = agentTarget(to, db.tasks);
  const bad = targetError(from, to);
  if (bad) throw new Error(bad);
  const key = `${from}->${to}`;
  const r = rateCheck(sent.get(key) ?? [], at);
  sent.set(key, r.times);
  if (!r.ok)
    throw new Error(`Too many messages to ${to}: ${MESSAGE_LIMIT.count} in the last 10 minutes. Stop messaging it and involve the owner: ` +
      "say in one or two lines what you need and why, and wait for the owner.");
  const fromName = agentName(from), toName = agentName(to);
  logRow(from, { kind: "agent_message", dir: "out", peer: to, peerName: toName, text, ...(expectReply ? { expectReply } : {}) });
  logRow(to, { kind: "agent_message", dir: "in", peer: from, peerName: fromName, text, ...(expectReply ? { expectReply } : {}) });
  asks.get(to)?.delete(from); // a message from an agent it was waiting for = its reply
  if (expectReply) addAsk(from, to);
  const kind = parseAgentId(to)!.kind === "dull" ? "dull" : "coordinator";
  const note = deliverers[kind]?.(to, inboundText(from, fromName, text, expectReply));
  return `Sent to ${toName}.${note ? ` ${note}` : ""}${expectReply ? " Its reply arrives as a new message; end your turn or carry on with other work (waiting holds no slot)." : ""}`;
}

/** list_agents + message_agent for one agent (coordinators: "task:<id>"; the Dull agent: "dull"). */
export function agentTools(self: string) {
  return [
    tool("list_agents",
      "Agents you can message: the Dull agent (\"dull\") and the coordinators of other started tasks (\"task:<id>\"), with task, project, status and current step. " +
      "Builds running scripts with no agent are listed apart; they can't be messaged.",
      {},
      async () => ({ content: [{ type: "text" as const, text: listAgentsText(self) }] })),
    tool("message_agent",
      "Send a message to another agent (an id from list_agents). It goes straight into its session or wakes it; it replies with message_agent. " +
      "Set expectReply when you need an answer (your task then waits without holding a slot). Keep it short and specific; don't loop. " +
      `It doesn't reach the owner's chat: answer the owner's messages ${self.startsWith("task:") ? "with the reply tool" : "in your plain reply text"}.`,
      {
        to: z.string().describe('Agent id: "dull" or "task:<taskId>"; a task ref like "d-0042" works too'),
        text: z.string().describe("The message: short, self-contained"),
        expectReply: z.boolean().optional().describe("true when you need an answer; false/omitted for a reply or an FYI"),
      },
      async (a) => {
        try { return { content: [{ type: "text" as const, text: sendAgentMessage(self, a.to.trim(), a.text, !!a.expectReply) }] }; }
        catch (e: any) { return { content: [{ type: "text" as const, text: clip(oneLine(String(e.message ?? e)), 400) }], isError: true }; }
      }),
  ];
}

/** System prompt lines on messaging other agents (coordinators and the Dull agent). */
export const AGENTS_RULE =
  "- Other agents: mcp__dull__list_agents shows the Dull agent and the coordinators of other tasks (any project); " +
  "mcp__dull__message_agent { to, text, expectReply } messages one (it wakes if asleep). Use it to coordinate across tasks and projects " +
  "instead of guessing (e.g. ask the coordinator of the API task for the endpoint shape). Messages from agents arrive as " +
  "\"[Dull] Message from another agent …\"; answer them with message_agent, briefly. Never loop: after a few rounds without " +
  "progress, stop and ask the owner.";

/** System prompt line on task refs (owner, 2026-11-23): the app links them in the owner's view. */
export const TASK_REF_RULE =
  "- Task refs (like d-0042, next to each task's title): in your text a ref becomes a link to that task for the owner, so " +
  "name tasks by their ref. Tools that take a task id accept its ref too.";
