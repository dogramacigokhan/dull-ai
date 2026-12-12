// What a coordinator is told about the integrations on for its task (agent.ts systemAppend), and the hook rules around
// them (agent.ts guardHook): sub-agents never call integration tools, and while an integration is connected an agent's
// own shell command matching its blockedCommands is refused (Dull's tools do that work). Pure.
import { TASK_STEP } from "../progress.ts";
import { hasOp, wantsReport } from "./manifest.ts";
import type { Integration } from "./registry.ts";

type Prompted = Pick<Integration, "id" | "name" | "prefix" | "manifest" | "guide">;

/** One integration's section of the coordinator's prompt: the generic tool flow, its description and its guide file. */
export function integrationSection(i: Prompted): string[] {
  const p = i.prefix, m = i.manifest;
  const ops = [
    `${p}_status: the connection and your jobs.`,
    hasOp(m, "say") && `${p}_say: message whoever works on a job.`,
    hasOp(m, "drop") && `${p}_drop: drop a job you no longer need.`,
    hasOp(m, "reopen") && `${p}_reopen: send a finished job back (e.g. review fixes on its branch).`,
  ].filter(Boolean).join(" ");
  return [
    `## Integration: ${i.name}`,
    `${m.description} Dull runs it for every task here: you hand it pieces of this task through the tools below, and it works on ` +
    "them on its side while you wait without holding a slot.",
    `- Plan each piece "${i.name} or local" and note the choice in your brief. Send a piece with mcp__dull__${p}_send: write the ` +
    `body (goal, context, steps, how to verify, what comes back)${m.send?.repo ? "; Dull checks the base branch is pushed" : ""}.`,
    `- Its results and messages arrive as "[Dull] ${i.name} <job> ..." messages that wake you. To wait for jobs, call ${p}_wait and ` +
    `end your turn (no slot is held). ${ops} Only you call these, not your sub-agents.`,
    ...(wantsReport(i) ? [
      `- Usage report: before your final report (stepId "${TASK_STEP}" done), call mcp__dull__${p}_report: each job sent and what ` +
      "came back, each piece kept local with its reason and category, what worked, friction, next time. A minor task (a question, " +
      "or one quick change) writes only \"minor task\". Send it only there, not with message_agent." +
      (m.report?.required ? " Without it the task can't finish or go to review." : ""),
    ] : []),
    ...(m.blockedCommands?.length ? [
      `- Dull holds the ${i.name} connection: commands that would connect, send or wait on it yourself are refused while it is ` +
      "connected. Where a tool's note under Tools says to run them, the tools above replace those steps.",
    ] : []),
    ...(i.guide ? [`### ${i.name} guide`, i.guide] : []),
  ];
}

/** The [fleet] step rule (routines with fleet steps, where an integration is on). */
export const fleetStepRule = (ons: readonly Pick<Integration, "prefix">[]) =>
  `- [fleet]: send this step's work with ${ons.map((i) => `${i.prefix}_send`).join(" or ")} and report it done with fleetJobs, or ` +
  "with keptLocal { reason, category }.";

export const SUB_AGENT_DENIAL =
  "Only the coordinator sends work to integrations and their usage reports: tell your coordinator what should go there.";

/** A sub-agent's (agentId set) call of an integration's tool: the denial reason; null = not one. `prefixes` = every integration's. */
export const subAgentDenial = (toolName: string, agentId: string | undefined, prefixes: readonly string[]): string | null =>
  agentId && prefixes.some((p) => toolName.startsWith(`mcp__dull__${p}_`) || toolName === `mcp__dull__save_${p}_draft`) ? SUB_AGENT_DENIAL : null;

/** While an integration is connected: an agent's own Bash command matching its blockedCommands is refused. */
export function blockedDenial(toolName: string, input: unknown, connected: readonly Pick<Integration, "name" | "prefix" | "blocked">[]): string | null {
  if (toolName !== "Bash") return null;
  const cmd = (input as { command?: unknown } | null)?.command;
  if (typeof cmd !== "string") return null;
  const hit = connected.find((i) => i.blocked.some((re) => re.test(cmd)));
  return hit ? `Dull holds the ${hit.name} connection: use mcp__dull__${hit.prefix}_send / ${hit.prefix}_wait / ${hit.prefix}_status.` : null;
}
