import { X } from "lucide-react";
import { Dialog } from "radix-ui";
import type { ComponentType, ReactNode } from "react";
import { Drawer } from "vaul";
import { opensKeyboard } from "@/lib/keyboard";
import { DESKTOP, useMediaQuery } from "@/lib/useMediaQuery";
import { useVisualViewport } from "@/lib/useViewport";
import { cn } from "@/lib/utils";
import { Button } from "./ui/button";

type Variant = "modal" | "side";

export interface ResponsivePanelProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  /** One line under the title. */
  sub?: ReactNode;
  /** Tabs / segmented control under the head (mock .sheet-tabs). */
  tabs?: ReactNode;
  /** Sticky actions (mock .sheet-foot). */
  footer?: ReactNode;
  children: ReactNode;
  /** Desktop shape: centred modal (default) or right side panel without a dimmed backdrop (node panel). */
  variant?: Variant;
  /** Full height (phone: from the top; desktop modal: 860px). */
  tall?: boolean;
  /** Desktop modal 720px instead of 600px. */
  wide?: boolean;
}

const DESKTOP_SHAPE: Record<Variant, string> = {
  modal:
    "top-1/2 left-1/2 w-[min(600px,calc(100vw-64px))] max-h-[min(860px,calc(100dvh-64px))] -translate-x-1/2 -translate-y-1/2 data-open:zoom-in-[.98]",
  side: "top-3 right-3 w-[440px] max-h-[calc(100dvh-24px)] data-open:slide-in-from-right-6",
};

/**
 * Phone sheet: held inside the visual viewport (--vv-top / --vvh), so it stays on screen above the keyboard however
 * long its content (iOS doesn't shrink the layout viewport for the keyboard). Room under it: the tab bar (--dock), or
 * 8px while typing (the tab bar hides); above it: the safe area + a gap. Too tall → its middle scrolls.
 */
const PHONE_SHAPE =
  "[--sheet-b:var(--dock)] [--sheet-t:calc(var(--safe-t)+16px)] keyboard:[--sheet-b:8px] keyboard:[--sheet-t:calc(var(--safe-t)+8px)] right-[max(8px,var(--safe-r))] bottom-[calc(100%-var(--vv-top,0px)-var(--vvh,100%)+var(--sheet-b))] left-[max(8px,var(--safe-l))] max-h-[calc(var(--vvh,100dvh)-var(--sheet-b)-var(--sheet-t))]";

/**
 * The mock's .sheet: a vaul bottom sheet above the tab bar on phones, a Radix dialog on desktop (centred
 * modal or right side panel). One content tree for both (react-dev: never two separate screens).
 */
export function ResponsivePanel(props: ResponsivePanelProps) {
  const desktop = useMediaQuery(DESKTOP);
  const { open, onOpenChange, variant = "modal", tall, wide, sub } = props;
  useVisualViewport(open && !desktop);
  const describedBy = sub ? {} : { "aria-describedby": undefined };
  const surface =
    "fixed z-60 flex min-h-0 flex-col overflow-hidden rounded-2xl bg-pop shadow-lg outline-none";

  if (desktop) {
    return (
      <Dialog.Root open={open} onOpenChange={onOpenChange}>
        <Dialog.Portal>
          <Dialog.Overlay
            className={cn(
              "fixed inset-0 z-60 data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0",
              variant === "modal" && "bg-scrim backdrop-blur-[3px]",
            )}
          />
          <Dialog.Content
            {...describedBy}
            className={cn(
              surface,
              DESKTOP_SHAPE[variant],
              variant === "modal" && wide && "w-[min(720px,calc(100vw-64px))]",
              variant === "modal" && tall && "h-[min(860px,calc(100dvh-64px))]",
              "duration-(--dur-3) data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0",
            )}
          >
            <PanelBody
              {...props}
              Title={Dialog.Title}
              Description={Dialog.Description}
              Close={Dialog.Close}
            />
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    );
  }

  return (
    // repositionInputs off: vaul's own keyboard handling moves a tall sheet under the status bar (PHONE_SHAPE instead)
    <Drawer.Root open={open} onOpenChange={onOpenChange} repositionInputs={false}>
      <Drawer.Portal>
        <Drawer.Overlay className="fixed inset-0 z-60 bg-scrim backdrop-blur-[3px]" />
        <Drawer.Content
          {...describedBy}
          className={cn(surface, PHONE_SHAPE, tall && "top-[calc(var(--vv-top,0px)+var(--sheet-t))]")}
        >
          <PanelBody {...props} Title={Drawer.Title} Description={Drawer.Description} Close={Drawer.Close} />
        </Drawer.Content>
      </Drawer.Portal>
    </Drawer.Root>
  );
}

/**
 * The body scroller: when it shrinks (the keyboard opens under a phone sheet), the focused field scrolls back into
 * view. Stable identity (module level), so the observer isn't re-created on every render.
 */
function keepFieldInView(el: HTMLDivElement | null) {
  if (!el) return;
  let height = el.clientHeight;
  const observer = new ResizeObserver(() => {
    const shrank = el.clientHeight < height;
    height = el.clientHeight;
    const active = document.activeElement;
    if (shrank && active instanceof HTMLElement && el.contains(active) && opensKeyboard(active))
      active.scrollIntoView({ block: "nearest" });
  });
  observer.observe(el);
  return () => observer.disconnect();
}

function PanelBody({
  title,
  sub,
  tabs,
  footer,
  children,
  Title,
  Description,
  Close,
}: ResponsivePanelProps & {
  Title: ComponentType<{ className?: string; children: ReactNode }>;
  Description: ComponentType<{ className?: string; children: ReactNode }>;
  Close: ComponentType<{ asChild?: boolean; children: ReactNode }>;
}) {
  return (
    <>
      <div className="flex flex-none items-start gap-3 pt-5 pr-3.5 pb-3 pl-5 lg:pt-6 lg:pr-5 lg:pb-3.5 lg:pl-6">
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          <Title className="text-xl leading-[1.2] font-[680] tracking-[-0.02em]">{title}</Title>
          {sub && <Description className="text-sm text-ink-3">{sub}</Description>}
        </div>
        <Close asChild>
          <Button size="icon" aria-label="Close">
            <X aria-hidden />
          </Button>
        </Close>
      </div>
      {tabs && <div className="flex-none px-5 pb-3 lg:px-6 lg:pb-3.5">{tabs}</div>}
      <div
        ref={keepFieldInView}
        className="min-h-0 flex-auto overflow-y-auto overscroll-contain px-5 pt-1 pb-5 lg:px-6 lg:pb-6"
      >
        {children}
      </div>
      {footer && (
        <div className="relative flex flex-none flex-wrap items-center gap-x-3 gap-y-2 pt-3 pr-4 pb-4 pl-5 shadow-[0_-1px_0_var(--hairline)] lg:pt-3.5 lg:pr-5 lg:pb-[18px] lg:pl-6">
          {footer}
        </div>
      )}
    </>
  );
}
