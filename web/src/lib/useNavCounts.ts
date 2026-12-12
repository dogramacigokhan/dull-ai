import { extNeedsCount } from "@/ext";
import { useAppState } from "./state";
import { needsYou } from "./tasks";

/** Badge and count numbers for the sidebar, tab bar and More page (undefined until state loads). */
export function useNavCounts() {
  return useAppState((s) => ({
    needsYou: s.tasks.filter(needsYou).length + extNeedsCount(s, "nav"),
    unread: s.conversations.reduce((n, c) => n + c.unread, 0),
    routines: s.routines.filter((r) => !r.archived).length,
    projects: s.projects.length,
    clis: s.capabilities.filter((c) => c.kind === "cli" && c.enabled).length,
    guardOn: s.guard.enabled,
    openSuggestions: s.tasks.reduce((n, t) => n + t.suggestions.filter((x) => x.status === "open").length, 0),
    usage: s.usage,
  })).data;
}
