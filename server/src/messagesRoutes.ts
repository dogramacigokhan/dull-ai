// REST for Messages (threads, read marks) and briefs. Mounted under /api in index.ts.
import { Router } from "express";
import type { Attachment, DullRespondBody, ThreadEntry } from "../../shared/types.ts";
import { db } from "./store.ts";
import { getAgent } from "./agents.ts";
import { parseAgentId, readThread, markRead, toEntry } from "./messages.ts";
import * as agent from "./agent.ts";
import * as dullAgent from "./dullAgent.ts";
import { readBrief } from "./briefs.ts";
import { searchMessages } from "./messageSearch.ts";
import { ownerSaw } from "./attention.ts";
import { HttpError, badRequest } from "./util.ts";
import { attachmentsOf } from "./uploads.ts";

export const messagesRouter = Router();

/** A known agent id (the Dull agent, a started task's coordinator, a tracked sub-agent), else 404. */
function known(agentId: string) {
  const ref = parseAgentId(agentId);
  const ok = ref?.kind === "dull" || (ref?.kind === "coordinator" && db.tasks.some((t) => t.id === ref.taskId)) || !!getAgent(agentId);
  if (!ref || !ok) throw new HttpError(404, "Agent not found");
  return ref;
}

/**
 * Send the owner's message (files: their attachments, uploads.ts; the text may then be empty): the Dull agent, a
 * coordinator (wakes it if asleep), or a sub-agent (relayed by its coordinator).
 */
function send(agentId: string, text: string, files: Attachment[]): ThreadEntry {
  const ref = known(agentId);
  if (!text.trim() && !files.length) throw badRequest("Empty message.");
  switch (ref.kind) {
    case "dull":
      return dullAgent.send(text, files);
    case "coordinator":
      return toEntry(agentId, agent.messageCoordinator(ref.taskId, text, files));
    case "subagent":
      return toEntry(agentId, agent.relayToSubAgent(ref.taskId, ref.sdkTaskId, text, files));
  }
}

// The owner's answer to one of the Dull agent's approval cards (AgentInfo.pending; dullApprovals.ts respondCard).
messagesRouter.post("/messages/dull/respond", async (req, res) => {
  const b = req.body as DullRespondBody;
  if (typeof b?.requestId !== "string" || !b.requestId || !["allow", "deny"].includes(b.decision) || (b.message != null && typeof b.message !== "string"))
    throw badRequest("Bad response.");
  res.json(await dullAgent.respond({ requestId: b.requestId, decision: b.decision, ...(b.message ? { message: b.message } : {}) }));
});
// before /messages/:agentId ("search" is no agent id)
messagesRouter.get("/messages/search", (req, res) => { res.json(searchMessages(String(req.query.q ?? ""))); });
messagesRouter.get("/messages/:agentId", (req, res) => { known(req.params.agentId); res.json(readThread(req.params.agentId)); });
messagesRouter.post("/messages/:agentId", (req, res) =>
  res.json(send(req.params.agentId, String(req.body?.text ?? ""), attachmentsOf(req.body?.attachments))));
messagesRouter.post("/messages/:agentId/read", (req, res) => {
  const ref = known(req.params.agentId);
  if (ref.kind === "coordinator") ownerSaw(ref.taskId); // seen in the app: no push for it (attention.ts)
  res.json(markRead(req.params.agentId));
});
messagesRouter.get("/briefs/:agentId", (req, res) => { known(req.params.agentId); res.json(readBrief(req.params.agentId)); });
