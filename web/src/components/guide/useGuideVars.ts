import { useQuery } from "@tanstack/react-query";
import { type GuideVars, guideVars } from "@/lib/guides";
import { stateQuery } from "@/lib/state";

/**
 * This server's address and port for the guides' placeholders. Reads About from the cache only (never fetches), so it
 * works on /login too, where it falls back to this page's origin and port.
 */
export function useGuideVars(): GuideVars {
  const about = useQuery({ ...stateQuery, select: (s) => s.about, enabled: false }).data;
  return guideVars(about, window.location);
}
