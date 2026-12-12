import type { RoutineCategory } from "@shared/types";
import { Sparkles } from "lucide-react";
import { useEffect, useRef } from "react";
import { CATEGORY_LABEL } from "@/features/routines";

/** "Frequently used" + the routine groups. */
export type Tab = RoutineCategory | "frequent";

/**
 * Pick a routine's group tabs (the mock's .pick-tabs): one line in the segmented look that scrolls sideways (edge to
 * edge on phones) now that six groups + Frequent don't fit a phone; the AI pick's group carries the sparkle. The open
 * tab is kept in view sideways when it changes (a favorite, "in Design" or the AI pick can open one off-screen).
 */
export function GroupTabs({
  tabs,
  value,
  aiCategory,
  onChange,
}: {
  tabs: readonly Tab[];
  value: Tab;
  /** The AI pick's group (its sparkle). */
  aiCategory?: RoutineCategory;
  onChange: (tab: Tab) => void;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const row = scroller.current;
    const tab = row?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
    if (!row || !tab) return;
    const left = tab.offsetLeft;
    const right = left + tab.offsetWidth;
    if (left >= row.scrollLeft && right <= row.scrollLeft + row.clientWidth) return;
    // sideways only: the page itself never scrolls
    row.scrollTo({
      left: left - (row.clientWidth - tab.offsetWidth) / 2,
      behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
    });
  }, [value]);

  return (
    <div ref={scroller} className="scrollbar-none relative -mx-4 overflow-x-auto px-4 lg:mx-0 lg:px-0">
      <div
        role="tablist"
        aria-label="Routine group"
        className="inline-flex gap-0.5 rounded-full bg-fill p-[3px]"
      >
        {tabs.map((c) => (
          <button
            key={c}
            role="tab"
            type="button"
            aria-selected={value === c}
            onClick={() => onChange(c)}
            className="inline-flex min-h-9 flex-none items-center justify-center gap-1.5 rounded-full px-3.5 text-[13px] font-[550] whitespace-nowrap text-ink-2 transition-colors duration-(--dur-1) [--icon:15px] hover:text-ink aria-selected:bg-raised aria-selected:text-ink aria-selected:shadow-(--seg-shadow) lg:min-h-8 lg:px-4"
          >
            {aiCategory === c && <Sparkles aria-label="AI pick" className="text-accent-ink" />}
            {c === "frequent" ? (
              <>
                <span className="min-[760px]:hidden">Frequent</span>
                <span className="max-[759px]:hidden">Frequently used</span>
              </>
            ) : (
              CATEGORY_LABEL[c]
            )}
          </button>
        ))}
      </div>
    </div>
  );
}
