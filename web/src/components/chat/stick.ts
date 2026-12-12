// Pure stick-to-bottom rules for the chat screens' scroller (useStickToBottom). Tested in stick.test.ts.

/** Within this many px of the bottom, moving down re-sticks (new rows then keep the bottom in view). */
export const STICK_PX = 64;
/** Further than this from the bottom, "Jump to latest" shows. */
export const JUMP_PX = 160;

export interface ScrollSample {
  /** scrollTop */
  top: number;
  /** scrollHeight */
  height: number;
  /** clientHeight */
  client: number;
}

/** Px between the viewport's bottom and the content's end (0 at the bottom, also while rubber-banding past it). */
export const distanceFromBottom = (s: ScrollSample) => Math.max(0, s.height - s.top - s.client);

/**
 * Whether the scroller follows new content after a scroll event. At the bottom: yes (this also covers the browser
 * clamping scrollTop when content shrinks). Moved up: no, so the owner is never yanked down while reading. Moved down
 * to within STICK_PX: yes. Otherwise (a resize, a move far from the bottom) it stays as it was.
 */
export function nextStuck(stuck: boolean, prevTop: number, s: ScrollSample): boolean {
  const distance = distanceFromBottom(s);
  if (distance <= 1) return true;
  if (s.top < prevTop) return false;
  if (s.top > prevTop && distance <= STICK_PX) return true;
  return stuck;
}
