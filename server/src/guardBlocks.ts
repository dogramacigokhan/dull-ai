// Recent credentials-guard blocks of the agents Dull runs (Tools → Recent blocks): the last 100 in data/guardBlocks.json,
// `guard_block` SSE per block. Rows hold the call's one-line summary, never secret or env values.
import type { GuardBlock } from "../../shared/types.ts";
import { db, persist } from "./store.ts";
import { broadcast } from "./bus.ts";
import { clip, now, oneLine, summarizeTool } from "./util.ts";

export const MAX_BLOCKS = 100;

export interface BlockedCall {
  taskId: string | null;
  agentId: string;
  tool: string;
  input: unknown;
  reason: string | null;
}

/** The row for a blocked call (pure): target = the tool's one-line summary (a path or a command), clipped. */
export function toBlock(c: BlockedCall, at: string): GuardBlock {
  return {
    at, taskId: c.taskId, agentId: c.agentId, tool: c.tool,
    reason: clip(oneLine(c.reason ?? "Blocked."), 400),
    target: clip(oneLine(summarizeTool(c.tool, c.input)), 200),
  };
}

/** Newest first, capped (pure). */
export const withBlock = (list: GuardBlock[], b: GuardBlock, max = MAX_BLOCKS): GuardBlock[] => [b, ...list].slice(0, max);

/** Called by the guard hooks (agent.ts, dullAgent.ts) when they deny a call. */
export function recordGuardBlock(c: BlockedCall): GuardBlock {
  const b = toBlock(c, now());
  db.guardBlocks = withBlock(db.guardBlocks, b);
  persist("guardBlocks");
  broadcast("guard_block", b);
  return b;
}
