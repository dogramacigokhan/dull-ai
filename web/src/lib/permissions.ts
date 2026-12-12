import type { PermissionChoice } from "@shared/types";

/** The permission modes the app offers, in menu order (start bar, run header). */
export const PERMISSIONS = [
  { value: "plan", label: "Plan first" },
  { value: "default", label: "Ask before edits" },
  { value: "auto", label: "Auto" },
] as const satisfies readonly { value: PermissionChoice; label: string }[];

export const permissionLabel = (mode: PermissionChoice) =>
  PERMISSIONS.find((p) => p.value === mode)?.label ?? mode;
