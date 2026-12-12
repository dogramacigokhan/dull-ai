// An agent's context window use (AgentInfo.context) for the chip + popover, and the reset threshold (Settings.contextReset).
import type { AgentContext } from "@shared/types";
import type { Tone } from "@/components/status";
import { clock } from "./format";

/** "950", "412k", "1M", "1.25M" */
export function tokens(n: number): string {
  if (n >= 1_000_000) return `${+(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1000) return `${Math.round(n / 1000)}k`;
  return String(Math.round(n));
}

/** 0..100, rounded; 0 when the window is unknown. */
export const contextPercent = (c: AgentContext) =>
  c.max > 0 ? Math.min(100, Math.round((c.used / c.max) * 100)) : 0;

/**
 * The chip's tone: amber from 90% of the reset threshold (a fresh session is near) or 80% of the window, red from 95% of
 * the window (auto-compaction is near). resetTokens 0 = no reset.
 */
export function contextTone(c: AgentContext, resetTokens: number): Tone | undefined {
  if (c.max > 0 && c.used >= c.max * 0.95) return "red";
  if ((resetTokens > 0 && c.used >= resetTokens * 0.9) || (c.max > 0 && c.used >= c.max * 0.8))
    return "amber";
  return undefined;
}

/** The popover: "312k / 1M tokens · approx · updated 14:02" and "Fresh session at 400k" (or why not). */
export function contextLines(c: AgentContext, resetTokens: number): { usage: string; reset: string } {
  const reset =
    resetTokens <= 0
      ? "No automatic context reset"
      : resetTokens >= c.max
        ? `Fresh session at ${tokens(resetTokens)} (above the window: auto-compaction acts first)`
        : `Fresh session at ${tokens(resetTokens)}`;
  return { usage: `${tokens(c.used)} / ${tokens(c.max)} tokens · approx · updated ${clock(c.at)}`, reset };
}
