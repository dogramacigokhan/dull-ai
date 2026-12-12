import { RefreshCw } from "lucide-react";
import { cn } from "@/lib/utils";
import { useRefreshPullRequests } from "./api";

/** The small refresh button next to a "PRs" heading. */
export function PrRefresh({ className }: { className?: string }) {
  const refresh = useRefreshPullRequests();
  return (
    <button
      type="button"
      aria-label="Refresh PRs"
      title="Refresh PRs"
      disabled={refresh.isPending}
      onClick={() => refresh.mutate()}
      className={cn(
        "hit-44 grid size-5 flex-none place-items-center rounded-full text-ink-3 transition-colors duration-(--dur-1) [--icon:12px] hover:bg-fill hover:text-ink disabled:pointer-events-none",
        className,
      )}
    >
      <RefreshCw aria-hidden className={refresh.isPending ? "animate-spin" : undefined} />
    </button>
  );
}
