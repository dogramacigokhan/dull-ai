import { Trash2 } from "lucide-react";
import { useRef, useState, type MouseEvent, type PointerEvent, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { SWIPE, swipeEnd, swipeOffset } from "./swipe";

type Drag = {
  pointerId: number;
  x0: number;
  y0: number;
  base: number;
  width: number;
  axis: "x" | "y" | null;
};

/**
 * iOS-style swipe left to delete a row, with plain pointer events (touch and mouse). The row follows the
 * finger over a red Delete action: released past 70px it stays open on the button (tap it to delete; tap the
 * row or swipe right to close), and a full swipe past 55% of the width deletes at once. Vertical scrolling
 * stays native (touch-action: pan-y). The child's click is swallowed after a drag and while open. The snap is
 * a CSS transition, so the global reduced-motion rule (index.css §8) makes it instant.
 */
export function SwipeToDelete({
  onDelete,
  className,
  children,
}: {
  onDelete: () => void;
  /** On the outer element, e.g. row separators that rely on sibling selectors. */
  className?: string;
  children: ReactNode;
}) {
  const [offset, setOffset] = useState(0);
  const [dragging, setDragging] = useState(false);
  const drag = useRef<Drag | null>(null);
  /** What the click that ends this pointer does: pass through, get swallowed (after a drag), or close the row. */
  const click = useRef<"pass" | "swallow" | "close">("pass");
  const snap = !dragging && "transition-[transform,width] duration-(--dur-2) ease-(--ease)";

  function onPointerDown(e: PointerEvent<HTMLDivElement>) {
    if (e.button !== 0) return;
    drag.current = {
      pointerId: e.pointerId,
      x0: e.clientX,
      y0: e.clientY,
      base: offset,
      width: e.currentTarget.offsetWidth,
      axis: null,
    };
    click.current = offset === 0 ? "pass" : "close";
  }

  function onPointerMove(e: PointerEvent<HTMLDivElement>) {
    const d = drag.current;
    if (!d || d.pointerId !== e.pointerId) return;
    const dx = e.clientX - d.x0;
    if (d.axis === null) {
      const dy = e.clientY - d.y0;
      if (Math.max(Math.abs(dx), Math.abs(dy)) < SWIPE.lockPx) return;
      d.axis = Math.abs(dx) > Math.abs(dy) ? "x" : "y";
      if (d.axis === "y") return;
      e.currentTarget.setPointerCapture(e.pointerId);
      click.current = "swallow";
      setDragging(true);
    }
    if (d.axis === "x") setOffset(swipeOffset(d.base + dx, d.width));
  }

  function onPointerUp(e: PointerEvent<HTMLDivElement>) {
    const d = drag.current;
    if (!d || d.pointerId !== e.pointerId) return;
    drag.current = null;
    if (d.axis !== "x") return;
    setDragging(false);
    const end = swipeEnd(swipeOffset(d.base + e.clientX - d.x0, d.width), d.width);
    if (end === "delete") {
      setOffset(-d.width);
      onDelete();
    } else setOffset(end === "open" ? -SWIPE.actionPx : 0);
  }

  function onPointerCancel(e: PointerEvent<HTMLDivElement>) {
    const d = drag.current;
    if (!d || d.pointerId !== e.pointerId) return;
    drag.current = null;
    if (d.axis !== "x") return;
    setDragging(false);
    setOffset(d.base);
  }

  function onClickCapture(e: MouseEvent<HTMLDivElement>) {
    const action = click.current;
    click.current = "pass";
    if (action === "pass") return;
    e.preventDefault();
    e.stopPropagation();
    if (action === "close") setOffset(0);
  }

  return (
    <div className={cn("relative overflow-hidden", className)}>
      <button
        type="button"
        tabIndex={offset === 0 ? -1 : 0}
        onClick={onDelete}
        style={{ width: Math.max(-offset, SWIPE.actionPx) }}
        className={cn(
          "absolute inset-y-0 right-0 flex items-center bg-red text-[13px] font-semibold text-on-accent [--icon:20px]",
          snap,
        )}
      >
        <span style={{ width: SWIPE.actionPx }} className="flex flex-col items-center gap-1">
          <Trash2 aria-hidden />
          Delete
        </span>
      </button>
      <div
        style={{ transform: `translateX(${offset}px)` }}
        className={cn("relative touch-pan-y bg-surface select-none", snap)}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerCancel}
        onClickCapture={onClickCapture}
        onDragStart={(e) => e.preventDefault()}
      >
        {children}
      </div>
    </div>
  );
}
