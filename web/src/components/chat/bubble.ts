/**
 * Chat message bubbles (owner, 2026-11-28, d-0088: messages need a frame to read on the phone; three lines were too few).
 * The owner's bubble is `TaskBubble`; the agents' mirror it on a raised surface.
 */

/**
 * An agent's message bubble (task chat, threads): the owner's corner shape mirrored. `max-w-full`: the bubble sits
 * at its content's width (justify-self start), which a long URL, code line or table would push past a phone's width
 * (d-0091); capped, long words wrap and code blocks and tables scroll inside it.
 */
export const AGENT_BUBBLE = "max-w-full rounded-[6px_20px_20px_20px] bg-surface px-3.5 py-2.5 shadow-sm";

/** A message's collapsed height in the task chat: six lines at the bubbles' 1.45 leading. */
export const MESSAGE_CLAMP = "max-h-[8.7em]";

export const SEE_MORE = ["See more", "See less"] as const;
