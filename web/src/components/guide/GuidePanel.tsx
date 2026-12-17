import {
  Bell,
  ChevronLeft,
  ChevronRight,
  FolderLock,
  Globe,
  KeyRound,
  Laptop,
  MapPin,
  Plug,
  Power,
  Server,
  ShieldCheck,
  Smartphone,
  UserRound,
  type LucideIcon,
} from "lucide-react";
import { useRef, type MouseEvent } from "react";
import { IconChip } from "@/components/IconChip";
import { Markdown } from "@/components/Markdown";
import { ResponsivePanel } from "@/components/ResponsivePanel";
import { Button } from "@/components/ui/button";
import { GUIDE_INDEX, guide, guideIdFromHref, type GuideId, type GuideView } from "@/lib/guides";
import { useGuideVars } from "./useGuideVars";

const GUIDE_ICON = {
  "reach-from-phone": Smartphone,
  "fixed-address": MapPin,
  "away-from-home": Globe,
  "pair-computer": Laptop,
  "several-servers": Server,
  "always-on": Power,
  password: KeyRound,
  "secrets-folder": FolderLock,
  notifications: Bell,
  integrations: Plug,
  "claude-accounts": UserRound,
  security: ShieldCheck,
} as const satisfies Record<GuideId, LucideIcon>;

// Guide text: 15px, roomy lines, section headings a step up with air above them.
const PROSE =
  "text-[15px] leading-[1.5] [&_h3]:text-[16px] [&_h3]:tracking-[-0.01em] [&_h3:not(:first-child)]:mt-5";

/**
 * A setup guide (docs/guide) in a side panel on desktop, a sheet on phones: "All guides" lists them; a guide shows its
 * In short on the fill tone, then the steps. Links to other guides open them here (the rest open a new tab).
 */
export function GuidePanel({
  open,
  onOpenChange,
  view,
  onViewChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  view: GuideView;
  onViewChange: (view: GuideView) => void;
}) {
  const vars = useGuideVars();
  const top = useRef<HTMLDivElement>(null);
  const go = (next: GuideView) => {
    onViewChange(next);
    top.current?.scrollIntoView({ block: "start" });
  };
  const followGuideLink = (e: MouseEvent<HTMLDivElement>) => {
    const link = e.target instanceof Element ? e.target.closest("a") : null;
    const next = guideIdFromHref(link?.getAttribute("href") ?? undefined);
    if (!next) return;
    e.preventDefault();
    go(next);
  };
  const parts = view === "index" ? null : guide(view, vars);

  return (
    <ResponsivePanel
      open={open}
      onOpenChange={onOpenChange}
      variant="side"
      tall
      title={parts ? parts.title : "Setup guides"}
      sub={parts ? undefined : "Step by step, for every computer"}
    >
      <div ref={top} className="scroll-mt-4">
        {parts ? (
          <div onClick={followGuideLink} className="flex flex-col gap-4">
            <Button variant="ghost" size="sm" className="-ml-2 self-start" onClick={() => go("index")}>
              <ChevronLeft aria-hidden />
              All guides
            </Button>
            {parts.short && (
              <Markdown className="rounded-md bg-fill px-4 py-3 text-[15px] leading-[1.5]">
                {parts.short}
              </Markdown>
            )}
            <Markdown className={PROSE}>{parts.body}</Markdown>
          </div>
        ) : (
          <ul className="-mx-2 flex flex-col gap-0.5">
            {GUIDE_INDEX.map((e) => (
              <li key={e.id}>
                <button
                  type="button"
                  onClick={() => go(e.id)}
                  className="flex min-h-14 w-full items-center gap-3 rounded-md px-2 py-2 text-left transition-colors duration-(--dur-1) hover:bg-fill"
                >
                  <IconChip icon={GUIDE_ICON[e.id]} size="sm" />
                  <span className="flex min-w-0 flex-1 flex-col gap-px">
                    <span className="text-[15px] font-[550]">{e.title}</span>
                    <span className="text-[13px] leading-[1.4] text-ink-3">{e.blurb}</span>
                  </span>
                  <ChevronRight aria-hidden className="flex-none text-ink-4" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </ResponsivePanel>
  );
}
