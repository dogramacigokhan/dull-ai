import { useSyncExternalStore } from "react";

/** Live result of a CSS media query (e.g. DESKTOP). */
export function useMediaQuery(query: string) {
  return useSyncExternalStore(
    (onChange) => {
      const mql = window.matchMedia(query);
      mql.addEventListener("change", onChange);
      return () => mql.removeEventListener("change", onChange);
    },
    () => window.matchMedia(query).matches,
    () => false,
  );
}

/** The sidebar / side-panel breakpoint (mock: 1024px). */
export const DESKTOP = "(min-width: 1024px)";
