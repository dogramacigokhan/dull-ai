// Routine groups (shared/types.ts RoutineCategory). Its own module, with no store import: store.ts and seed.ts use it while
// db loads, before routines.ts (which imports store.ts) may have run.
import type { RoutineCategory } from "../../shared/types.ts";

export const CATEGORIES: RoutineCategory[] = ["quick", "feature", "design", "research", "release", "content"];
export const isCategory = (v: unknown): v is RoutineCategory => CATEGORIES.includes(v as RoutineCategory);

/** The groups before 2026-11-18 and where their routines went. */
export const LEGACY_CATEGORY: Record<string, RoutineCategory> = { mock: "design", "small-fix": "quick", "big-feature": "feature" };

/** A current group as is, a legacy one mapped, anything else undefined. */
export const knownCategory = (v: unknown): RoutineCategory | undefined =>
  isCategory(v) ? v : typeof v === "string" && Object.hasOwn(LEGACY_CATEGORY, v) ? LEGACY_CATEGORY[v] : undefined;

/** A group from data or a request: a current value as is, a legacy one mapped, anything else `fallback`. */
export const toCategory = (v: unknown, fallback: RoutineCategory = "quick"): RoutineCategory => knownCategory(v) ?? fallback;
