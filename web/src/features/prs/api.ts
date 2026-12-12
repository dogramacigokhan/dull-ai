import type { PullRequestInfo } from "@shared/types";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { api } from "@/lib/api";
import { qk } from "@/lib/queryKeys";

const NONE: PullRequestInfo[] = [];

// Empty while loading and on an error (an older server 404s), so the PRs section stays hidden.
export function usePullRequests(): PullRequestInfo[] {
  return (
    useQuery({
      queryKey: qk.prs(),
      queryFn: ({ signal }) => api.prs(signal),
      select: (data) => data.prs,
      staleTime: 60_000,
      refetchInterval: 120_000,
    }).data ?? NONE
  );
}

/** The refresh button: GitHub asked again now; a failed GitHub query keeps the last list and is toasted. */
export function useRefreshPullRequests() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.prs(undefined, true),
    onSuccess: (data) => {
      qc.setQueryData(qk.prs(), data);
      if (data.error) toast.error(`Couldn't refresh PRs: ${data.error}`);
    },
  });
}
