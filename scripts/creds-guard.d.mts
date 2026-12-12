import type { Capability, GuardConfig } from "../shared/types.ts";
export const DEFAULT_GUARD: GuardConfig;
export function normPath(p: string, cwd?: string): string;
export function isProtectedPath(p: string, cfg: GuardConfig): boolean;
/** env: what shell commands' env references expand from (default: this process's env). */
export function checkToolCall(
  toolName: string, input: unknown, cwd: string, cfg?: GuardConfig, caps?: Partial<Capability>[], env?: Record<string, string | undefined>,
): { allowed: boolean; reason: string | null };
export function scrubEnv(env: Record<string, string | undefined>, cfg?: GuardConfig): Record<string, string | undefined>;
export function loadGuardFiles(dataDir: string): { cfg: GuardConfig; caps: Capability[] };
