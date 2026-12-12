import type { ModelRole, StepFlags } from "@shared/types";
import { Bot, CodeXml, Diff, Hand, Send, Telescope, type LucideIcon } from "lucide-react";

/**
 * Sub-agents a step can be handed to (StepFlags.subAgent). The first three are the coordinator's team
 * (server agent.ts subAgents: models from settings.models[role]); Explore is Claude Code's built-in reader.
 * A project's own agents can still be named: a value not listed here is shown as is.
 */
export const SUB_AGENTS: readonly { value: string; role: ModelRole | null; icon: LucideIcon }[] = [
  { value: "coder", role: "coding", icon: CodeXml },
  { value: "researcher", role: "research", icon: Telescope },
  { value: "mechanic", role: "mechanical", icon: Diff },
  { value: "Explore", role: null, icon: Telescope },
];

export const subAgentIcon = (name: string): LucideIcon =>
  SUB_AGENTS.find((a) => a.value === name)?.icon ?? Bot;

/** The small icons after a step's title (mock .step-flags), with their tooltip text. */
export function flagMarks(flags: StepFlags | undefined): { icon: LucideIcon; title: string }[] {
  const marks: { icon: LucideIcon; title: string }[] = [];
  if (flags?.subAgent)
    marks.push({ icon: subAgentIcon(flags.subAgent), title: `Sub-agent: ${flags.subAgent}` });
  if (flags?.askBeforeContinuing) marks.push({ icon: Hand, title: "Asks you before continuing" });
  if (flags?.fleet)
    marks.push({ icon: Send, title: "Fleet: goes to an integration, or says why it stays here" });
  return marks;
}
