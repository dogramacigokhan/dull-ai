// Auto-pull: Dull's own (Settings.autoPull, Settings › About) and a project's (Project.autoPull, its card and edit form).
import type { AutoPullStatus, Project, ProjectPullSettings, PullEvery } from "@shared/types";
import type { Tone } from "@/components/status";
import { ago } from "./format";

/** The `every` choices in Settings' order; `checks` ends the "Checks … every hour" line before the first check. */
export const PULL_EVERY = {
  hourly: { label: "Hourly", checks: "every hour" },
  "2h": { label: "Every 2 hours", checks: "every 2 hours" },
  "12h": { label: "Every 12 hours", checks: "every 12 hours" },
  daily: { label: "Daily", checks: "once a day" },
  never: { label: "Never", checks: "" },
} as const satisfies Record<PullEvery, { label: string; checks: string }>;

/** A project's choices: off by default, so Never first. */
export const PROJECT_PULL_EVERY = [
  "never",
  "hourly",
  "2h",
  "12h",
  "daily",
] as const satisfies readonly PullEvery[];

const PULL_TONE: Partial<Record<AutoPullStatus["kind"], Tone>> = { failed: "red", "handed-over": "amber" };

export interface PullLine {
  text: string;
  tone?: Tone;
}

/**
 * The status line under a Pull updates setting: Dull's (Settings › About) or a project's (edit form). An older server
 * sends no autoPull: Dull hourly, a project never.
 */
export function pullLine(
  autoPull: ProjectPullSettings | undefined,
  supervised: boolean,
  now: Date,
  of: "dull" | "project" = "dull",
): PullLine {
  if (!supervised) return { text: "Started without the supervisor: run bun start to pull by itself." };
  const every = autoPull?.every ?? (of === "dull" ? "hourly" : "never");
  const last = autoPull?.last;
  if (every === "never") return { text: "Off" };
  if (!last)
    return {
      text: `${of === "dull" ? "Checks origin/main" : "Checks for new commits"} ${PULL_EVERY[every].checks}`,
    };
  return { text: `${last.text} · ${ago(last.at, now)}`, tone: PULL_TONE[last.kind] };
}

/**
 * A project card's line while pulling is on, e.g. "Pulls every 12 hours · Up to date with origin/main · 3m ago"; null
 * when off. Dull's comes from Settings.autoPull; any other project pulls its folder on this PC only.
 */
export function projectPullLine(
  project: Project,
  dullAutoPull: ProjectPullSettings | undefined,
  supervised: boolean,
  now: Date,
): PullLine | null {
  const autoPull = project.self ? dullAutoPull : project.path ? project.autoPull : undefined;
  const every = autoPull?.every ?? (project.self ? "hourly" : "never");
  if (every === "never") return null;
  const head = `Pulls ${PULL_EVERY[every].checks}`;
  if (!supervised) return { text: `${head} · Paused: started without bun start` };
  const last = autoPull?.last;
  if (!last) return { text: head };
  return { text: `${head} · ${last.text} · ${ago(last.at, now)}`, tone: PULL_TONE[last.kind] };
}
