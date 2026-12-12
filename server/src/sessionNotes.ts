// What a session is told after its Claude process was closed and opened again (a turn that stopped at a plan limit,
// planLimit.ts limitResumeNote; an extension's move of the session): the work the closed process
// stopped and how to pick it up. Pure.
import { clip, oneLine } from "./util.ts";

/** What a closed Claude process stopped mid-work (agent.ts stoppedWork). */
export interface StoppedWork {
  /** Sub-agents stopped mid-work. */
  agents: { name: string; type?: string; description?: string; agentId: string }[];
  /** Background shells, Monitors … */
  background: { type: string; description: string }[];
  /** run_script titles stopped. */
  scripts: string[];
  /** The task's open jobs per integration that is on here: Dull holds them, so nothing to pick up (their news still comes). */
  integrations: { name: string; openJobs: string[] }[];
}

const short = (s: string) => clip(oneLine(s), 200);

/** What the closed process stopped (sub-agents, background tasks, scripts) and how to pick it up; integration jobs stay with Dull. */
export function stoppedLines(n: StoppedWork): string[] {
  const lines: string[] = [];
  if (n.agents.length) {
    lines.push(
      "Sub-agents stopped mid-work:",
      ...n.agents.map((a) =>
        `- ${a.name}${a.type ? ` (${a.type})` : ""}${a.description ? `: ${short(a.description)}` : ""} · agent id ${a.agentId}`),
      "Continue each with SendMessage (to: its agent id). If that fails, start it again with the same brief from your notes.",
    );
  }
  if (n.background.length) {
    lines.push(
      "Background tasks that stopped:",
      ...n.background.map((b) => `- ${b.type}: ${short(b.description)}`),
      "Start again the ones you still need.",
    );
  }
  if (n.scripts.length) lines.push(`Scripts that stopped: ${n.scripts.join(", ")}. Run them again if needed.`);
  for (const i of n.integrations ?? [])
    if (i.openJobs.length)
      lines.push(`${i.name}: your jobs (${i.openJobs.join(", ")}) stay with Dull, and their news still reaches you. Nothing to ` +
        "rejoin or re-arm.");
  return lines;
}
