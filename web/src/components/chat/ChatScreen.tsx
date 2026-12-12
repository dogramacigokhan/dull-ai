import { ArrowDown, X } from "lucide-react";
import { useEffect, useMemo, useRef, type ReactNode, type RefObject } from "react";
import { Button } from "@/components/ui/button";
import { opensKeyboard } from "@/lib/keyboard";
import { useChatViewport } from "@/lib/useViewport";
import { cn } from "@/lib/utils";
import { ChatScrollContext, useStickToBottom } from "./useStickToBottom";

/**
 * The task chat's and the message threads' app-like screen: a header, ONE scroller holding the conversation (oldest →
 * newest, opened at the newest row and kept there, see useStickToBottom) and a dock (tray + composer). The window
 * never scrolls while it is shown.
 *
 * Phone (<1024px): a fixed screen sized to the visual viewport (--vvh / --vv-top, useChatViewport), so the keyboard
 * shrinks it instead of panning bars away; the dock leaves room for the floating tab bar, or a small gap while the
 * keyboard is open (the tab bar hides then). Desktop: the main column at full height (the route's `flush` handle drops
 * the shell's padding), the conversation centred at 760px, compact header and dock.
 * Header and dock sit outside the scroller, so they need no blur: plain tokens and a hairline.
 *
 * `aside` (desktop only; the task chat's agents): a panel over the right side of the conversation, between the header
 * and the dock (both stay usable), shown while `asideOpen`. The caller owns that state and its toggle, which carries
 * `aria-controls={asideId}`; the panel's X and Esc call `onAsideClose` and put focus back on the toggle.
 */
export function ChatScreen({
  label,
  header,
  strip,
  dock,
  aside,
  asideId,
  asideLabel = "Details",
  asideOpen = false,
  onAsideClose,
  count,
  children,
}: {
  /** The conversation's accessible name. */
  label: string;
  header: ReactNode;
  /** Under the header, outside the scroller (the task chat's steps strip on phones). */
  strip?: ReactNode;
  /** Above the tab bar: tray, composer. */
  dock?: ReactNode;
  /** The desktop overlay panel's content (never shown on phones). */
  aside?: ReactNode;
  /** The panel's id, for its toggle's aria-controls. */
  asideId?: string;
  /** The panel's title (also its accessible name). */
  asideLabel?: string;
  asideOpen?: boolean;
  /** The panel's X or Esc. */
  onAsideClose?: () => void;
  /** Rows in the conversation (the "Jump to latest" badge counts new ones). */
  count: number;
  children: ReactNode;
}) {
  useChatViewport();
  const { scrollerRef, contentRef, away, unseen, jump, preserve } = useStickToBottom(count);
  const scroll = useMemo(() => ({ preserve }), [preserve]);
  const root = useRef<HTMLDivElement>(null);
  useTouchGuard(root);

  const panel = Boolean(aside && asideOpen);
  const close = () => {
    onAsideClose?.();
    if (asideId) document.querySelector<HTMLElement>(`[aria-controls="${CSS.escape(asideId)}"]`)?.focus();
  };

  return (
    <div
      ref={root}
      className="flex min-w-0 flex-col max-lg:fixed max-lg:inset-x-0 max-lg:top-[var(--vv-top,0px)] max-lg:z-10 max-lg:h-[var(--vvh,100dvh)] max-lg:pr-(--safe-r) max-lg:pl-(--safe-l) lg:h-dvh"
    >
      <header className="relative z-1 flex-none px-[calc(var(--gutter)-6px)] pt-[calc(var(--safe-t)+8px)] pb-2.5 shadow-[0_1px_0_var(--hairline)] lg:pt-2 lg:pb-2">
        {header}
      </header>
      <div className="@container flex min-h-0 min-w-0 flex-1 flex-col">
        {strip && (
          <div className="relative z-1 mx-auto w-full max-w-[760px] flex-none px-(--gutter) pt-2.5 pb-1">
            {strip}
          </div>
        )}
        <div className="relative flex min-h-0 flex-1 flex-col">
          <section
            ref={scrollerRef}
            aria-label={label}
            className="min-h-0 flex-1 overflow-y-auto overscroll-contain"
          >
            <div
              ref={contentRef}
              className={cn(
                "mx-auto flex min-h-full w-full max-w-[760px] flex-col px-(--gutter) pt-4 pb-4 lg:pt-3",
                !dock && "max-lg:pb-(--dock)", // nothing docked: the tab bar floats over the end
              )}
            >
              <ChatScrollContext value={scroll}>{children}</ChatScrollContext>
            </div>
          </section>
          {panel && (
            <aside
              id={asideId}
              aria-label={asideLabel}
              onKeyDown={(event) => {
                // a popover inside closes first (Radix marks its Esc handled)
                if (event.key === "Escape" && !event.defaultPrevented) close();
              }}
              className="absolute top-2 right-2 bottom-2 z-20 flex w-(--rail-w) max-w-[calc(100%-16px)] flex-col rounded-lg bg-bg shadow-lg max-lg:hidden motion-safe:animate-in motion-safe:fade-in-0 motion-safe:slide-in-from-right-4"
            >
              <div className="flex flex-none items-center justify-between gap-2 pt-2 pr-2 pb-1 pl-4">
                <h2 className="text-[14px] font-semibold text-ink">{asideLabel}</h2>
                <Button size="icon-sm" aria-label={`Close ${asideLabel.toLowerCase()}`} onClick={close}>
                  <X aria-hidden />
                </Button>
              </div>
              <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto overscroll-contain px-3 pt-1 pb-3">
                {aside}
              </div>
            </aside>
          )}
        </div>
        {/* with the panel open the button sits left of it */}
        <div className={cn("relative mx-auto h-0 w-full max-w-[760px]", panel && "lg:max-w-none")}>
          {away && (
            <JumpButton
              unseen={unseen}
              onClick={jump}
              className={cn(panel && "lg:right-[calc(var(--rail-w)+20px)]")}
            />
          )}
        </div>
        {dock && (
          <div className="mx-auto flex w-full max-w-[760px] flex-none flex-col gap-2 px-(--gutter) pt-2 pb-(--dock) keyboard:pb-2 lg:pb-3">
            {dock}
          </div>
        )}
      </div>
    </div>
  );
}

function JumpButton({
  unseen,
  onClick,
  className,
}: {
  unseen: number;
  onClick: () => void;
  className?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={unseen > 0 ? `Jump to latest, ${unseen} new` : "Jump to latest"}
      className={cn(
        "absolute right-(--gutter) bottom-3 z-10 grid size-11 place-items-center rounded-full bg-pop text-ink-2 shadow-md transition-colors duration-(--dur-1) [--icon:20px] hover:text-ink motion-safe:animate-in motion-safe:fade-in-0 motion-safe:zoom-in-90",
        className,
      )}
    >
      <ArrowDown aria-hidden />
      {unseen > 0 && (
        <b className="absolute -top-1 -right-1 h-[18px] min-w-[18px] rounded-full bg-accent px-[5px] text-center font-mono text-[10px] leading-[18px] font-bold text-on-accent">
          {unseen > 99 ? "99+" : unseen}
        </b>
      )}
    </button>
  );
}

/**
 * iOS pans the visual viewport (and with it every fixed bar) when a drag starts on something that can't scroll, e.g.
 * the header or the dock while the keyboard is open. Such drags are cancelled; drags in a scroller that can move, in a
 * field (text selection) and pinches pass.
 */
function useTouchGuard(ref: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let allow = true;
    const onStart = (e: TouchEvent) => {
      allow = e.touches.length > 1 || canMove(e.target, el);
    };
    const onMove = (e: TouchEvent) => {
      if (!allow && e.touches.length === 1 && e.cancelable) e.preventDefault();
    };
    el.addEventListener("touchstart", onStart, { passive: true });
    el.addEventListener("touchmove", onMove, { passive: false });
    return () => {
      el.removeEventListener("touchstart", onStart);
      el.removeEventListener("touchmove", onMove);
    };
  }, [ref]);
}

const SCROLLS = /(auto|scroll)/;

/** The touch starts in a field or inside an element (up to the screen) that can scroll. */
function canMove(target: EventTarget | null, root: HTMLElement): boolean {
  for (
    let node = target instanceof Element ? target : null;
    node && node !== root;
    node = node.parentElement
  ) {
    if (node instanceof HTMLElement && opensKeyboard(node)) return true;
    const style = getComputedStyle(node);
    if (SCROLLS.test(style.overflowY) && node.scrollHeight > node.clientHeight) return true;
    if (SCROLLS.test(style.overflowX) && node.scrollWidth > node.clientWidth) return true;
  }
  return false;
}
