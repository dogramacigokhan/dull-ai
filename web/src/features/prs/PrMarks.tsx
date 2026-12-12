import type { PrReview } from "@shared/types";
import {
  CircleCheck,
  CircleDashed,
  FileDiff,
  GitPullRequest,
  GitPullRequestDraft,
  MessageSquare,
  type LucideIcon,
} from "lucide-react";
import type { Tone } from "@/components/status";
import { cn } from "@/lib/utils";

const REVIEW = {
  changes: { label: "Changes requested", tone: "red", icon: FileDiff },
  commented: { label: "Comment left", tone: "amber", icon: MessageSquare },
  pending: { label: "Not reviewed", tone: "neutral", icon: CircleDashed },
  approved: { label: "Approved", tone: "green", icon: CircleCheck },
} as const satisfies Record<PrReview, { label: string; tone: Tone; icon: LucideIcon }>;

export function ReviewMark({
  review,
  withLabel,
  className,
}: {
  review: PrReview;
  withLabel?: boolean;
  className?: string;
}) {
  const { label, tone, icon: Icon } = REVIEW[review];
  return (
    <span
      data-tone={tone}
      className={cn(
        "inline-flex flex-none items-center gap-1.5 whitespace-nowrap",
        tone === "neutral" ? "text-ink-3" : "text-tone-ink",
        className,
      )}
    >
      {withLabel ? <Icon aria-hidden /> : <Icon role="img" aria-label={label} />}
      {withLabel && label}
    </span>
  );
}

export function PrStateMark({ draft, className }: { draft: boolean; className?: string }) {
  return draft ? (
    <GitPullRequestDraft role="img" aria-label="Draft" className={cn("text-ink-3", className)} />
  ) : (
    <GitPullRequest
      role="img"
      aria-label="Open"
      data-tone="green"
      className={cn("text-tone-ink", className)}
    />
  );
}
