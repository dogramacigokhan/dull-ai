import { MutationCache, QueryCache, QueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ApiError, errorMessage, isUnauthorized } from "@/lib/api";
import { qk } from "@/lib/queryKeys";

declare module "@tanstack/react-query" {
  interface Register {
    mutationMeta: {
      /** Don't toast this mutation's errors: the caller shows them inline. */
      silent?: boolean;
    };
  }
}

/**
 * A 401 anywhere re-checks the AppState query; AppShell sends the owner to /login when that one is 401.
 * Mutation errors are toasted here once (with the server's message) unless meta.silent.
 */
function onUnauthorized(error: unknown, isStateQuery = false) {
  if (isUnauthorized(error) && !isStateQuery) void queryClient.invalidateQueries({ queryKey: qk.state() });
}

export const queryClient: QueryClient = new QueryClient({
  queryCache: new QueryCache({
    onError: (error, query) => onUnauthorized(error, query.queryKey[0] === qk.state()[0]),
  }),
  mutationCache: new MutationCache({
    onError: (error, _vars, _ctx, mutation) => {
      onUnauthorized(error);
      if (!isUnauthorized(error) && !mutation.meta?.silent) toast.error(errorMessage(error));
    },
  }),
  defaultOptions: {
    queries: {
      // Retry network / server errors twice; a 4xx won't get better.
      retry: (count, error) =>
        count < 2 && !(error instanceof ApiError && error.status >= 400 && error.status < 500),
    },
    mutations: { retry: 0 },
  },
});
