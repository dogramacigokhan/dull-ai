// Display lookups shared by features: a project's icon by kind (and whether to name it beside a task title), a pending
// request's kind label, a needs-you item's look, an integration job's state line.
import type { FleetJob, PendingRequest, Project, ProjectKind, Task } from "@shared/types";
import { afterProjectPrefix } from "@shared/projects";
import type { ComponentType, SVGProps } from "react";
import { CircleCheck, Folder, Globe, Orbit, Pause, type LucideIcon } from "lucide-react";
import { fieldsLine } from "@/lib/integrations";
import type { NeedsItem } from "@/lib/tasks";
import { ReactLogo, UnityLogo } from "./BrandLogos";
import type { Tone } from "./status";

/** A lucide icon or a brand logo (BrandLogos.tsx): what IconChip, Chip and the project spots take. */
export type IconType = LucideIcon | ComponentType<SVGProps<SVGSVGElement>>;

/** A project's icon by kind: the brand logo for Unity and React Native (owner, 2026-11-21). */
export const PROJECT_ICON = {
  unity: UnityLogo,
  "react-native": ReactLogo,
  web: Globe,
  "js-game": Orbit,
  other: Folder,
} as const satisfies Record<ProjectKind, IconType>;

/** The kinds whose name carries their logo (ProjectName): two projects may share a name, e.g. App in Unity and in RN. */
export const BRAND_KIND: Partial<Record<ProjectKind, { logo: IconType; label: string }>> = {
  unity: { logo: UnityLogo, label: "Unity" },
  "react-native": { logo: ReactLogo, label: "React Native" },
};

/** The project to name beside a task's title: none when the title already starts with its name (TaskTitle shows it). */
export const projectBeside = <P extends Pick<Project, "name">>(
  task: Pick<Task, "title"> | undefined,
  project: P | undefined,
) => (project && (!task || afterProjectPrefix(task.title, project.name) === null) ? project : undefined);

export const REQUEST_KIND = {
  approval: "Approval",
  question: "Question",
  plan: "Plan",
} as const satisfies Record<PendingRequest["kind"], string>;

/** A needs-you item's kind: "Approval", "Question", "Plan", "Paused", "Review", "Needs you" (waiting). */
export const needsKind = (item: NeedsItem) =>
  item.kind === "request"
    ? REQUEST_KIND[item.request.kind]
    : item.kind === "review"
      ? "Review"
      : item.kind === "paused"
        ? "Paused"
        : "Needs you";

/**
 * A needs-you card's (and the docked tray's) look: amber with the "!" mark (`icon` null) for what asks, green with a
 * check for a review, neutral with a pause for a plain pause, whose head adds "waiting for instructions" (`detail`).
 */
export function needsLook(item: NeedsItem): { tone: Tone; icon: LucideIcon | null; detail?: string } {
  switch (item.kind) {
    case "review":
      return { tone: "green", icon: CircleCheck };
    case "paused":
      return { tone: "neutral", icon: Pause, detail: "waiting for instructions" };
    default:
      return { tone: "amber", icon: null };
  }
}

/**
 * An integration job's who / where line: "Not picked up yet", "agent-4 · needs: android", "Waiting · <line>",
 * "In review", "Done · <result>", "Dropped"; any other state reads as itself.
 */
export function fleetStateLine(job: FleetJob): string {
  const withLine = (label: string) => (job.line ? `${label} · ${job.line}` : label);
  switch (job.state) {
    case "open":
      return "Not picked up yet";
    case "doing":
      return [job.owner, fieldsLine(job.fields)].filter(Boolean).join(" · ") || "Running";
    case "waiting":
      return withLine("Waiting");
    case "review":
      return "In review";
    case "done":
      return withLine("Done");
    case "dropped":
      return "Dropped";
    default:
      return withLine(job.state.charAt(0).toUpperCase() + job.state.slice(1));
  }
}
