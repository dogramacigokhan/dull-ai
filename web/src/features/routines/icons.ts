import type { RoutineCategory, RoutineChangeSuggestion } from "@shared/types";
import {
  FileText,
  LayoutTemplate,
  ListMinus,
  ListPlus,
  Megaphone,
  Milestone,
  PencilLine,
  Rocket,
  Telescope,
  Wrench,
  type LucideIcon,
} from "lucide-react";

export const CATEGORY_ICON = {
  quick: Wrench,
  feature: Milestone,
  design: LayoutTemplate,
  research: Telescope,
  release: Rocket,
  content: Megaphone,
} as const satisfies Record<RoutineCategory, LucideIcon>;

export const CHANGE_ICON = {
  add: ListPlus,
  remove: ListMinus,
  edit: PencilLine,
  guideline: FileText,
} as const satisfies Record<RoutineChangeSuggestion["change"], LucideIcon>;
