import { useAppState } from "@/lib/state";

/**
 * An extension's own state (AppState.ext[id]; SSE "ext" replaces it): undefined while loading and when the server
 * runs without the extension. T is the extension's own type; the core never looks inside.
 */
export function useExtState<T>(id: string): T | undefined {
  return useAppState((s) => s.ext?.[id] as T | undefined).data;
}
