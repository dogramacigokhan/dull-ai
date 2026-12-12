import { createContext, use, useCallback, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { distanceFromBottom, JUMP_PX, nextStuck } from "./stick";

export interface StickToBottom {
  scrollerRef: RefObject<HTMLDivElement | null>;
  contentRef: RefObject<HTMLDivElement | null>;
  /** Far from the bottom: show "Jump to latest". */
  away: boolean;
  /** Rows that arrived while away. */
  unseen: number;
  /** Smooth-scroll to the newest row (instant with reduced motion) and stick again. */
  jump: () => void;
  /** Call right before rows are prepended ("Show N earlier"): the rows in view stay where they are. */
  preserve: () => void;
}

const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * A chat scroller that opens at the newest row and keeps it in view: while stuck (see `nextStuck`), any size change
 * of the content (new rows, streaming text) or of the scroller itself (keyboard, a growing composer or tray) pins it
 * to the bottom at once, before paint (ResizeObserver runs after layout). Scrolling up unsticks it; the owner is never
 * pulled down. `count` = the number of rows, for the unseen badge.
 */
export function useStickToBottom(count: number): StickToBottom {
  const scrollerRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const stuck = useRef(true);
  const lastTop = useRef(0);
  const anchor = useRef<number | null>(null);
  const countRef = useRef(count);
  // the row count when the owner went away from the bottom; null = near the bottom
  const [awayAt, setAwayAt] = useState<number | null>(null);

  useLayoutEffect(() => {
    countRef.current = count;
  }, [count]);

  useLayoutEffect(() => {
    const scroller = scrollerRef.current;
    const content = contentRef.current;
    if (!scroller || !content) return;
    const sample = () => ({
      top: scroller.scrollTop,
      height: scroller.scrollHeight,
      client: scroller.clientHeight,
    });
    const sync = () => {
      const far = distanceFromBottom(sample()) > JUMP_PX;
      setAwayAt((at) => (far ? (at ?? countRef.current) : null));
    };
    const pin = () => {
      scroller.scrollTop = scroller.scrollHeight;
      lastTop.current = scroller.scrollTop;
    };
    const onScroll = () => {
      const s = sample();
      stuck.current = nextStuck(stuck.current, lastTop.current, s);
      lastTop.current = s.top;
      sync();
    };
    const observer = new ResizeObserver(() => {
      if (anchor.current !== null) {
        scroller.scrollTop = scroller.scrollHeight - anchor.current;
        lastTop.current = scroller.scrollTop;
        anchor.current = null;
      } else if (stuck.current) pin();
      sync();
    });
    observer.observe(scroller);
    observer.observe(content);
    scroller.addEventListener("scroll", onScroll, { passive: true });
    pin();
    return () => {
      observer.disconnect();
      scroller.removeEventListener("scroll", onScroll);
    };
  }, []);

  // stable: the chat screen hands `preserve` to its rows through context
  const jump = useCallback(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    stuck.current = true;
    scroller.scrollTo({ top: scroller.scrollHeight, behavior: reducedMotion() ? "auto" : "smooth" });
  }, []);
  const preserve = useCallback(() => {
    const scroller = scrollerRef.current;
    if (scroller) anchor.current = scroller.scrollHeight - scroller.scrollTop;
  }, []);

  return {
    scrollerRef,
    contentRef,
    away: awayAt !== null,
    unseen: awayAt === null ? 0 : Math.max(0, count - awayAt),
    jump,
    preserve,
  };
}

/** What rows inside a chat screen may ask of its scroller. */
export const ChatScrollContext = createContext<Pick<StickToBottom, "preserve"> | null>(null);

const NO_SCROLL = { preserve: () => {} };

/** Keep the rows in view while prepending older ones (a no-op outside a chat screen). */
export function useChatScroll(): Pick<StickToBottom, "preserve"> {
  return use(ChatScrollContext) ?? NO_SCROLL;
}
