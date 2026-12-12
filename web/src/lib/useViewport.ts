import { useLayoutEffect } from "react";

// Chat screens (task chat, message threads) are app-like: a fixed screen on phones sized to the visual viewport, one
// inner scroller, nothing else moves. iOS Safari doesn't resize the layout viewport for the keyboard (it ignores
// `interactive-widget=resizes-content`, which Android Chrome honours): it shrinks the visual viewport and pans it
// instead. So the screen reads --vvh (height) and --vv-top (offset) from here and follows the visual viewport.
// Phone sheets (ResponsivePanel) read them too, to sit above the keyboard.

let locks = 0;
let saved: { htmlOverflow: string; bodyOverflow: string; overscroll: string } | null = null;

/** Lock the document's own scroll (ref-counted, restored by the returned function). */
function lockDocumentScroll(): () => void {
  const html = document.documentElement;
  const body = document.body;
  if (locks++ === 0) {
    saved = {
      htmlOverflow: html.style.overflow,
      bodyOverflow: body.style.overflow,
      overscroll: html.style.overscrollBehavior,
    };
    window.scrollTo(0, 0);
    html.style.overflow = "hidden";
    body.style.overflow = "hidden";
    html.style.overscrollBehavior = "none";
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (--locks > 0 || !saved) return;
    html.style.overflow = saved.htmlOverflow;
    body.style.overflow = saved.bodyOverflow;
    html.style.overscrollBehavior = saved.overscroll;
    saved = null;
  };
}

let trackers = 0;
let untrack: (() => void) | null = null;

/**
 * --vvh / --vv-top on <html> follow `window.visualViewport` (resize + scroll, one write per frame; pinch-zoom is
 * ignored so a zoomed page doesn't reflow). Ref-counted: a chat screen and a phone sheet on it share them.
 */
function trackVisualViewport(): () => void {
  if (trackers++ === 0) {
    const root = document.documentElement;
    const vv = window.visualViewport;
    let frame = 0;
    const write = () => {
      frame = 0;
      if (vv && Math.abs(vv.scale - 1) > 0.01) return;
      root.style.setProperty("--vvh", `${Math.round(vv?.height ?? window.innerHeight)}px`);
      root.style.setProperty("--vv-top", `${Math.max(0, Math.round(vv?.offsetTop ?? 0))}px`);
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(write);
    };
    write();
    vv?.addEventListener("resize", schedule);
    vv?.addEventListener("scroll", schedule);
    window.addEventListener("resize", schedule);
    untrack = () => {
      vv?.removeEventListener("resize", schedule);
      vv?.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      cancelAnimationFrame(frame);
      root.style.removeProperty("--vvh");
      root.style.removeProperty("--vv-top");
    };
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (--trackers > 0) return;
    untrack?.();
    untrack = null;
  };
}

/** While `enabled`: --vvh / --vv-top follow the visual viewport (phone sheets: they stay above the keyboard). */
export function useVisualViewport(enabled: boolean) {
  useLayoutEffect(() => (enabled ? trackVisualViewport() : undefined), [enabled]);
}

/**
 * While mounted: --vvh / --vv-top follow the visual viewport and the document doesn't scroll. CSS falls back to
 * 100dvh / 0 where they aren't set.
 */
export function useChatViewport() {
  useLayoutEffect(() => {
    const stop = trackVisualViewport();
    const unlock = lockDocumentScroll();
    return () => {
      stop();
      unlock();
    };
  }, []);
}
