import {
  BookOpenCheck,
  CircleCheck,
  CircleDot,
  CircleHelp,
  CircleX,
  FileText,
  GitCommitHorizontal,
  ListTodo,
  Target,
  TriangleAlert,
  type LucideIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";
import { EmptyState } from "@/components/EmptyState";
import { Markdown } from "@/components/Markdown";
import { ResponsivePanel } from "@/components/ResponsivePanel";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { errorMessage } from "@/lib/api";
import { clock } from "@/lib/format";
import { cn } from "@/lib/utils";
import { useBrief } from "./api";
import { briefSections } from "./model";

const SECTION_ICON: Record<string, LucideIcon> = {
  "goal & plan": Target,
  now: CircleDot,
  done: CircleCheck,
  remaining: ListTodo,
  decisions: GitCommitHorizontal,
  "recent decisions": GitCommitHorizontal,
  "important facts": TriangleAlert,
  "open questions": CircleHelp,
};

/**
 * "Brief · updated 14:02" (the time from 1024px) and the sheet it opens. `compact` (the task header): the icon alone on
 * phones, 28px tall on desktop.
 */
export function BriefButton({
  agentId,
  name,
  compact,
}: {
  agentId: string;
  name: ReactNode;
  compact?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const updatedAt = useBrief(agentId).data?.updatedAt;
  return (
    <>
      <Button
        size="sm"
        className={cn(compact && "max-sm:size-10 max-sm:px-0 max-sm:[--icon:20px] lg:min-h-7 lg:px-2.5")}
        onClick={() => setOpen(true)}
      >
        <FileText aria-hidden />
        <span className={cn(compact && "max-sm:sr-only")}>Brief</span>
        {updatedAt && (
          <span className="text-ink-3 max-lg:hidden">
            · updated <span className="num">{clock(updatedAt)}</span>
          </span>
        )}
      </Button>
      <BriefSheet agentId={agentId} name={name} open={open} onOpenChange={setOpen} />
    </>
  );
}

/** The agent's brief = its diary (mock #brief): Goal & plan, Now, Done, Remaining, Decisions, Important facts, Open questions. */
export function BriefSheet({
  agentId,
  name,
  open,
  onOpenChange,
}: {
  agentId: string;
  name: ReactNode;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const brief = useBrief(agentId);
  const updatedAt = brief.data?.updatedAt;
  const text = brief.data?.text.trim() ?? "";
  const sections = briefSections(text);

  return (
    <ResponsivePanel
      open={open}
      onOpenChange={onOpenChange}
      title="Brief"
      sub={
        <>
          {name}
          {updatedAt && (
            <>
              {" · updated "}
              <span className="num">{clock(updatedAt)}</span>
            </>
          )}
        </>
      }
      footer={
        <p className="flex flex-1 items-center gap-2 text-[13px] text-ink-3 [--icon:15px]">
          <BookOpenCheck aria-hidden />
          Read when it wakes up; a fresh session continues from it
        </p>
      }
    >
      {brief.isPending ? (
        <div className="flex flex-col gap-3" aria-busy>
          <Skeleton className="w-1/4" />
          <Skeleton className="w-4/5" />
          <Skeleton className="w-3/5" />
        </div>
      ) : brief.isError ? (
        <EmptyState icon={CircleX} tone="red" title="Couldn't load the brief">
          {errorMessage(brief.error)}
        </EmptyState>
      ) : !text ? (
        <EmptyState icon={FileText} title="No brief yet">
          The agent writes it as it works; Now updates at every milestone.
        </EmptyState>
      ) : sections.length === 0 ? (
        <Markdown className="text-[15px]">{text}</Markdown>
      ) : (
        sections.map((section) => {
          const Icon = SECTION_ICON[section.title.toLowerCase()] ?? FileText;
          return (
            <section key={section.title} className="flex flex-col gap-2 [&+section]:mt-5">
              <h3 className="flex items-center gap-2 text-[13px] font-semibold text-ink-3 [--icon:15px]">
                <Icon aria-hidden />
                {section.title}
              </h3>
              <ul className="flex flex-col gap-1 py-1 text-[15px] text-ink">
                {section.items.map((line, i) => (
                  <li
                    key={i}
                    className="relative pl-4 before:absolute before:top-[.66em] before:left-0.5 before:size-1 before:rounded-full before:bg-ink-3 before:content-['']"
                  >
                    <Markdown inline>{line}</Markdown>
                  </li>
                ))}
              </ul>
            </section>
          );
        })
      )}
    </ResponsivePanel>
  );
}
