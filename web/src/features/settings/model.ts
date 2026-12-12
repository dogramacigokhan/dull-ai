import type {
  EffortLevel,
  ModelChoice,
  ModelOption,
  ModelRole,
  NotifyEvent,
  NotifyLevel,
  Task,
} from "@shared/types";
import { clock, dayClock } from "@/lib/format";

/** The owner's model policy (docs/PRODUCT.md §5; mirrors server/src/store.ts DEFAULT_MODELS). */
export const POLICY: Record<ModelRole, ModelChoice> = {
  coordinator: { model: "opus", effort: "xhigh" },
  coding: { model: "opus", effort: "xhigh" },
  research: { model: "sonnet" },
  mechanical: { model: "haiku" },
  suggest: { model: "opus", effort: "medium" },
  assist: { model: "opus", effort: "xhigh" },
  summary: { model: "sonnet" },
};

export const ROLES: readonly { role: ModelRole; title: string; sub: string }[] = [
  { role: "coordinator", title: "Coordinator", sub: "Runs each task · Dull agent" },
  { role: "coding", title: "Coding sub-agents", sub: "Implement · fix · test" },
  { role: "research", title: "Research", sub: "Reading · exploring" },
  { role: "mechanical", title: "Small diffs", sub: "Mechanical · exact" },
  { role: "suggest", title: "Routine pick (Ask AI)", sub: "Only when you tap Ask AI" },
  { role: "assist", title: "Routine optimizer", sub: "Improves routines after a run" },
  { role: "summary", title: "Summaries", sub: "Summarize from log" },
];

export const EFFORTS: readonly EffortLevel[] = ["low", "medium", "high", "xhigh", "max"];

export const isPolicy = (role: ModelRole, choice: ModelChoice) =>
  choice.model === POLICY[role].model && (choice.effort ?? null) === (POLICY[role].effort ?? null);

/** Models to pick from: the server's list (plus the current value if it isn't in it); plain aliases until it loads. */
export function modelValues(current: string, options: readonly ModelOption[]): string[] {
  const values = options.length ? options.map((o) => o.value) : ["opus", "sonnet", "haiku"];
  return values.includes(current) ? values : [current, ...values];
}

/** Effort levels a model takes; null = none. Before the list loads, any level (the server validates). */
export function effortsFor(model: string, options: readonly ModelOption[]): readonly EffortLevel[] | null {
  if (!options.length) return EFFORTS;
  return options.find((o) => o.value === model)?.efforts ?? null;
}

/** Switch model, keeping the effort only when the new model supports it. */
export function withModel(choice: ModelChoice, model: string, options: readonly ModelOption[]): ModelChoice {
  const efforts = effortsFor(model, options);
  return choice.effort && efforts?.includes(choice.effort) ? { model, effort: choice.effort } : { model };
}

export const EVENTS: readonly { event: NotifyEvent; label: string }[] = [
  { event: "needsYou", label: "Needs input" },
  { event: "failed", label: "Failed" },
  { event: "done", label: "Done or review" },
  { event: "milestone", label: "Step reports" },
];

export const LEVELS: readonly { value: NotifyLevel; label: string }[] = [
  { value: "high", label: "High" },
  { value: "normal", label: "Normal" },
  { value: "quiet", label: "Quiet" },
  { value: "off", label: "Off" },
];

/** Close idle agent processes after N minutes; 0 = never (server agent.ts armIdleTimer). */
export const IDLE_OPTIONS: readonly { minutes: number; label: string }[] = [
  { minutes: 5, label: "5 min" },
  { minutes: 15, label: "15 min" },
  { minutes: 30, label: "30 min" },
  { minutes: 60, label: "1 h" },
  { minutes: 240, label: "4 h" },
  { minutes: 0, label: "Never" },
];

/** Settings.contextReset choices (0 = off). */
export const RESET_TOKEN_OPTIONS: readonly number[] = [
  200_000, 300_000, 400_000, 500_000, 600_000, 800_000, 0,
];
export const IDLE_HOURS_OPTIONS: readonly number[] = [2, 4, 8, 12, 24, 48, 0];
export const IDLE_MIN_OPTIONS: readonly number[] = [50_000, 100_000, 150_000, 200_000, 300_000];

/** At most N tasks *working* at once; 0 = no limit (server queue.ts). New tasks beyond it wait as queued. */
export const PARALLEL_OPTIONS: readonly { value: number; label: string }[] = [
  ...[1, 2, 3, 4, 5, 6, 8, 10].map((n) => ({ value: n, label: String(n) })),
  { value: 0, label: "No limit" },
];

// ---------- routine review (Settings.curation) ----------

/** "HH:MM" choices for the daily review: every hour, plus a stored time that isn't on the hour, in order. */
export function reviewTimes(current: string): string[] {
  const hours = Array.from({ length: 24 }, (_, h) => `${String(h).padStart(2, "0")}:00`);
  return hours.includes(current) ? hours : [...hours, current].toSorted();
}

/** "Today 04:00", "Yesterday 04:00", "Mon 04:00", "Oct 30 04:00"; "Never" before the first review. */
export function lastReviewText(lastAt: string | undefined, now: Date): string {
  if (!lastAt) return "Never";
  const d = new Date(lastAt);
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((day(now) - day(d)) / 86_400_000);
  if (days === 0) return `Today ${clock(d)}`;
  if (days === 1) return `Yesterday ${clock(d)}`;
  return dayClock(d, now);
}

// ---------- integrations ----------

/**
 * Settings › Integrations › Add an integration (docs/guide/integrations.md): a draft on Dull's own project, without a
 * routine, for the owner to finish (the tool's name, how they use it, what to hand it); its pick starts on `routineId`.
 */
export const ADD_INTEGRATION = {
  routineId: "add-integration",
  title: "Add an integration for",
  description: "Which tool: \nHow I use it today: \nWhat Dull's agents should hand it: ",
} as const;

/**
 * The draft Add an integration opens instead of making a twin: one it made on that project that is still as it was made
 * (no routine, title and description untouched); null = make a new one.
 */
export function untouchedAddDraft(tasks: readonly Task[], projectId: string | null): Task | null {
  const description = ADD_INTEGRATION.description.trim();
  return (
    tasks.find(
      (t) =>
        t.status === "draft" &&
        t.projectId === projectId &&
        !t.routine &&
        t.title.trim() === ADD_INTEGRATION.title &&
        t.description.trim() === description,
    ) ?? null
  );
}
