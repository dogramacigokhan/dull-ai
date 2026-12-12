import { useCallback, useId, useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { Markdown } from "./Markdown";

interface ClampProps {
  /** The collapsed max-height, as a literal class (Tailwind only sees literal classes). */
  clamp?: string;
  open?: string;
  className?: string;
  labels?: readonly [more: string, less: string];
}

/**
 * Read-only content (one element: the measured child) cut to the `clamp` height with its last line fading out, and a
 * More / Less toggle only when it overflows. `open` styles the expanded box (e.g. a height cap with its own scroll).
 */
export function Clamped({
  children,
  clamp = "max-h-[4.35em]",
  open,
  className,
  labels = ["More", "Less"],
}: ClampProps & { children: ReactNode }) {
  const [more, setMore] = useState(false);
  const [clipped, setClipped] = useState(false);
  const id = useId();
  // identity matters: a new ref callback per render would re-create the observer on every render
  const measure = useCallback((el: HTMLDivElement | null) => {
    if (!el) return;
    const observer = new ResizeObserver(() => setClipped(el.scrollHeight > el.clientHeight + 1));
    observer.observe(el);
    // the content can change under a box already at its clamp height
    if (el.firstElementChild) observer.observe(el.firstElementChild);
    return () => observer.disconnect();
  }, []);
  return (
    <div className="flex min-w-0 flex-col items-start gap-0.5">
      <div
        ref={measure}
        id={id}
        className={cn(
          "min-w-0 self-stretch",
          className,
          more ? open : [clamp, "overflow-hidden"],
          !more && clipped && "[mask-image:linear-gradient(180deg,var(--ink)_calc(100%_-_1em),transparent)]",
        )}
      >
        {children}
      </div>
      {(clipped || more) && (
        <button
          type="button"
          aria-expanded={more}
          aria-controls={id}
          onClick={() => setMore(!more)}
          className="hit-44 inline-flex min-h-7 items-center text-[13px] font-[550] text-ink-2 hover:text-ink"
        >
          {more ? labels[1] : labels[0]}
        </button>
      )}
    </div>
  );
}

/** Read-only markdown in a `Clamped` box. */
export function ClampedMarkdown({ text, ...clamp }: ClampProps & { text: string }) {
  return (
    <Clamped {...clamp}>
      <Markdown>{text}</Markdown>
    </Clamped>
  );
}
