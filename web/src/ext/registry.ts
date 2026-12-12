// The web side of the extension seam (docs/EXTENSIONS.md): what the loaded extensions registered. Plain module state,
// filled once at start-up (load.ts imports every extension before the first render), so nothing here is reactive.
import type { AppState, Task, TaskEvent, Usage } from "@shared/types";
import type { ComponentType, ReactNode } from "react";
import type { Tone } from "@/components/status";

/**
 * The slots the core offers: each name with the props its <Slot> hands to what is registered there. A slot is added
 * here in the same change that places its <Slot>, so an extension's component is type-checked against it. A slot
 * marked "replaces" has a default in the core that shows only while no extension fills it.
 */
export interface SlotProps {
  /** Settings: a group of its own (a `Group` of @/features/settings), after Integrations. */
  "settings.section": { dataDir: string };
  /** Settings → Models: the High usage row (`HighUsageRow` of @/features/settings). Replaces the login's week. */
  "settings.usageLine": { usage: Usage };
  /** Settings → About: the Claude login row. Replaces the login's plan. */
  "about.login": { usage: Usage };
  /** Dashboard: the plan usage card (`PlanHead`, `PlanMeters` of @/features/dashboard). Replaces the login's meters. */
  "dashboard.usage": { usage: Usage; now: Date };
  /**
   * Dashboard → Needs you: its cards, before the tasks' (as many as its `needsCount.dashboard` says). Replaces the
   * login's plan-limit card.
   */
  "dashboard.needs": { now: Date };
  /**
   * The sidebar's foot: the weekly use. It returns `rows(weeks, caption)`: a row per plan, under a caption when given
   * (the plan's name then doesn't show). `plan`: the login's own row. Replaces `rows([plan])`.
   */
  "sidebar.usage": {
    now: Date;
    plan: UsageFootRow;
    rows: (weeks: readonly UsageFootRow[], caption?: string) => ReactNode;
  };
  /** A small chip on a task's row, tile and graph node (lists: only where its taskParts says `badge`). */
  "task.badge": { task: Task; className?: string };
  /** A task's own controls in the Run page's header and the task panel's head. */
  "task.controls": { task: Task; className?: string };
  /**
   * A line of its own about a task: above the Run page's dock and in the task panel; `compact` = one short line on a
   * dashboard tile or graph node (the graph keeps room for it where its taskParts says `notice`).
   */
  "task.notice": { task: Task; compact?: boolean };
  /**
   * New task: an option under the project. `ext` is the form's part per extension id; `setExt(id, value)` changes its
   * own (undefined = as the draft has it). `draft`: the draft as the form opened, undefined for a new task. `local`:
   * the task would run on this computer. What it sends: its draftExt.
   */
  "newTask.option": {
    draft: Task | undefined;
    local: boolean;
    ext: Readonly<Record<string, unknown>>;
    setExt: (id: string, value: unknown) => void;
  };
  /** New task → Start: more items in the coordinator menu of a draft (it saves them itself). */
  "newTask.menu": { task: Task };
  /**
   * New task → At a time: the chip of the plan's 5-hour reset. It returns `chip(usage, name)` for the plan the task
   * would run on ("<name> resets 17:00"). Replaces the login's "Usage resets 17:00".
   */
  "newTask.resetChip": {
    draft: Task | undefined;
    ext: Readonly<Record<string, unknown>>;
    local: boolean;
    usage: Usage;
    now: Date;
    chip: (usage: Usage, name?: string) => ReactNode;
  };
}
export type SlotName = keyof SlotProps;

/** One usage line of the sidebar's foot. name: the full name for the tooltip and the meter, when the label may be cut. */
export interface UsageFootRow {
  key: string;
  label: string;
  name?: string;
  value: number | null;
  tone?: Tone;
  marker?: number | null;
  hint?: string;
}

/** A log row an extension wrote (TaskEvent kind "ext"). */
export type ExtEvent = Extract<TaskEvent, { kind: "ext" }>;

/** What a row renderer gets. taskId: null in a thread without a task. where: the Run page's feed or a Messages thread. */
export interface ExtRowProps {
  row: ExtEvent;
  at: string;
  taskId: string | null;
  where: "run" | "thread";
}

export interface WebExtension {
  /** The folder's name (web/src/extensions/<id>), the same id as on the server. */
  id: string;
  /** Its component per slot it fills. */
  slots?: { [N in SlotName]?: ComponentType<SlotProps[N]> };
  /** Its log rows' renderers, by the row's `type`; a type without one shows as the row's plain text. */
  rows?: Record<string, ComponentType<ExtRowProps>>;
  /**
   * What it adds to a "needs you" count, per place (a place it leaves out: nothing): `nav` = the badge of the sidebar
   * and the tab bar; `dashboard` = the dashboard's Needs you count, i.e. the cards its "dashboard.needs" part shows
   * (counted only when it fills that slot, so the count never promises a card that isn't there).
   */
  needsCount?: Partial<Record<NeedsWhere, (state: AppState) => number>>;
  /**
   * What it shows for a task, where the core lays a row or a node out around it: `badge` = its "task.badge" part
   * renders, `notice` = its "task.notice" part renders a line.
   */
  taskParts?: (task: Task, state: AppState) => TaskParts;
  /**
   * New task: what the request that creates or saves the draft sends as `ext[id]`, from its part of the form's `ext`
   * (`value`; undefined = untouched). undefined = nothing. Without this hook the value is sent as it is.
   */
  draftExt?: (value: unknown, form: { local: boolean }) => unknown;
}

export type NeedsWhere = "nav" | "dashboard";
export interface TaskParts {
  badge?: boolean;
  notice?: boolean;
}

let registered: WebExtension[] = [];

/** An extension's index file calls this once. The same id again replaces the earlier one (a hot reload in dev). */
export function registerWebExtension(ext: WebExtension) {
  registered = [...registered.filter((e) => e.id !== ext.id), ext];
}

/** Whether an extension fills the slot (its fallback, the core's default, then doesn't show). */
export const slotFilled = (name: SlotName): boolean => slotParts(name).length > 0;

/** What is registered for a slot, in the order the extensions registered. */
export function slotParts(name: string): { id: string; Part: ComponentType<object> }[] {
  return registered.flatMap((e) => {
    const Part = (e.slots as Record<string, ComponentType<object>> | undefined)?.[name];
    return Part ? [{ id: e.id, Part }] : [];
  });
}

/** The renderer of an extension's row type; undefined = show the row's text. */
export function rowRenderer(ext: string, type: string): ComponentType<ExtRowProps> | undefined {
  const rows = registered.find((e) => e.id === ext)?.rows;
  return rows && Object.hasOwn(rows, type) ? rows[type] : undefined;
}

/** Every extension's needsCount for the place, summed (0 with none); "dashboard": only those filling "dashboard.needs". */
export function extNeedsCount(state: AppState, where: NeedsWhere): number {
  return registered.reduce((n, e) => {
    const count = e.needsCount?.[where];
    return count && (where === "nav" || e.slots?.["dashboard.needs"]) ? n + count(state) : n;
  }, 0);
}

/** What the extensions show for a task (any of them). */
export function extTaskParts(task: Task, state: AppState): Required<TaskParts> {
  const parts = registered.map((e) => e.taskParts?.(task, state));
  return { badge: parts.some((p) => p?.badge), notice: parts.some((p) => p?.notice) };
}

/**
 * The `ext` of the request that creates or saves a draft (`{ [id]: … }`): each extension's draftExt of its part of the
 * form's `ext` (a part of an extension without that hook as it is); undefined when none sends anything.
 */
export function extDraftExt(
  ext: Readonly<Record<string, unknown>>,
  form: { local: boolean },
): Record<string, unknown> | undefined {
  const sent: Record<string, unknown> = {};
  for (const e of registered) {
    const value = e.draftExt ? e.draftExt(ext[e.id], form) : ext[e.id];
    if (value !== undefined) sent[e.id] = value;
  }
  return Object.keys(sent).length ? sent : undefined;
}

/**
 * The key rows of one thing share ("the latest row with the same ext + key wins": a feed shows one row, at the first
 * one's place, with the latest one's content); null for a row without a key (always its own row).
 */
export function extRowKey(row: ExtEvent): string | null {
  return row.key === undefined ? null : `${row.ext}\n${row.key}`;
}

/** Tests only: forget every registration. */
export function resetWebExtensions() {
  registered = [];
}
