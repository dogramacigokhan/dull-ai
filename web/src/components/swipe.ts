/** Swipe-to-delete geometry (px): direction lock, the Delete button's width, the open snap, a full swipe. */
export const SWIPE = { lockPx: 8, actionPx: 88, openPx: 70, fullRatio: 0.55 } as const;

/** Where the row sits with the finger `x` px from its rest (negative = left), kept within [-width, 0]. */
export function swipeOffset(x: number, width: number): number {
  return Math.min(0, Math.max(x, -width));
}

/** A release at `x`: past 55% of the width deletes, past 70px stays open on the Delete button, else closes. */
export function swipeEnd(x: number, width: number): "delete" | "open" | "closed" {
  if (x <= -width * SWIPE.fullRatio) return "delete";
  return x <= -SWIPE.openPx ? "open" : "closed";
}
