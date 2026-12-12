import { CircleHelp } from "lucide-react";
import { useState, type ReactNode } from "react";
import { guideTitle, type GuideView } from "@/lib/guides";
import { cn } from "@/lib/utils";
import { GuidePanel } from "./GuidePanel";

const viewTitle = (view: GuideView) => (view === "index" ? "Setup guides" : guideTitle(view));

/** The panel's open state and page; opening always starts at `guide`. */
function useGuidePanel(guide: GuideView) {
  const [state, setState] = useState<{ open: boolean; view: GuideView }>({ open: false, view: guide });
  const panel = (
    <GuidePanel
      open={state.open}
      view={state.view}
      onOpenChange={(open) => setState((s) => ({ ...s, open }))}
      onViewChange={(view) => setState((s) => ({ ...s, view }))}
    />
  );
  return { open: () => setState({ open: true, view: guide }), panel };
}

/**
 * The quiet "?" beside a section title: opens that setup guide (docs/guide) in a panel. Tap or click only (no hover
 * tip); the hit area reaches 44px.
 */
export function HelpButton({ guide, className }: { guide: GuideView; className?: string }) {
  const { open, panel } = useGuidePanel(guide);
  return (
    <>
      <button
        type="button"
        aria-label={`Help: ${viewTitle(guide)}`}
        onClick={open}
        className={cn(
          "relative inline-grid size-6 flex-none place-items-center rounded-full align-middle text-ink-3 transition-colors duration-(--dur-1) [--icon:16px] after:absolute after:-inset-2.5 after:content-[''] hover:bg-fill hover:text-ink",
          className,
        )}
      >
        <CircleHelp aria-hidden />
      </button>
      {panel}
    </>
  );
}

/** An inline text link that opens a setup guide (in a row's sub line, a hint under a field). */
export function GuideLink({
  guide,
  children,
  className,
}: {
  guide: GuideView;
  children?: ReactNode;
  className?: string;
}) {
  const { open, panel } = useGuidePanel(guide);
  return (
    <>
      <button
        type="button"
        onClick={open}
        className={cn(
          "relative font-[550] text-ink-2 underline decoration-ink-4 decoration-1 underline-offset-2 after:absolute after:-inset-x-1 after:-inset-y-2.5 after:content-[''] hover:text-ink hover:decoration-ink-2",
          className,
        )}
      >
        {children ?? viewTitle(guide)}
      </button>
      {panel}
    </>
  );
}

/** Any control that opens a setup guide (a settings row, a list row): `children` gets the opener. */
export function GuideOpener({
  guide,
  children,
}: {
  guide: GuideView;
  children: (open: () => void) => ReactNode;
}) {
  const { open, panel } = useGuidePanel(guide);
  return (
    <>
      {children(open)}
      {panel}
    </>
  );
}
