// Claude accounts (types.ts ClaudeAccount). Server: import from "<…>/shared/extensions/accounts/accounts.ts"; web: "@shared/extensions/accounts/accounts".
// Room per account and Auto's reserve rules are pure and shared: the server decides with them, the web shows the same pick.
import type { Usage } from "../../types.ts";
import type { ClaudeAccount } from "./types.ts";

/** The extension's id: Task.ext, AppState.ext and its routes (/api/x/accounts) are keyed by it. */
export const ACCOUNTS_EXT = "accounts";
/**
 * Its id before d-0197, "harbor": the server's init moves a task's Task.ext under it to ACCOUNTS_EXT; an older log keeps it
 * in its rows (read back by the server's mainJobRules.ts rowJob).
 */
export const OLD_ACCOUNTS_EXT = "harbor";

/** ClaudeAccount.id of the server's own login (always present, never removed). */
export const MAIN_ACCOUNT = "main";
export const MAIN_ACCOUNT_NAME = "Main";
export const ACCOUNT_NAME_MAX = 24;

/**
 * An extra account's folder path is plain: letters (with their marks), digits, spaces and . _ - ~ / \ : only (no quotes,
 * $, &, control characters ...). The server refuses another folder at add; the web puts only a plain one in a login command.
 */
export const plainFolder = (folder: string): boolean => /^[\p{L}\p{M}\p{Nd} ._\-~/\\:]+$/u.test(folder);
export const FOLDER_CHARS_TEXT = "Use a folder path of letters, digits, spaces and . _ - ~ / \\ : only.";
/** With 2+ accounts, Auto keeps this share of Main's plan free: only Main runs pages and claude.ai connectors. */
export const MAIN_RESERVE = 0.15;

export type RoomWindow = "five_hour" | "seven_day" | "seven_day_opus" | "seven_day_sonnet";

const familyWindow = (model = ""): RoomWindow | null =>
  /opus/i.test(model) ? "seven_day_opus" : /sonnet/i.test(model) ? "seven_day_sonnet" : null;

/** A window that counts for room: its used share (0..1) and its reset in ms (NaN = unknown). */
export interface RoomUse { window: RoomWindow; used: number; resetMs: number }

/** The windows accountRoom reads (the 5-hour and weekly ones, plus the model family's weekly one), meters first, else
 *  `windows`; a "rejected" window is fully used. With nowMs: a meter or window whose reset has passed is left out. */
export function roomUses(usage: Usage, model?: string, nowMs?: number): RoomUse[] {
  const over = (ms: number) => nowMs !== undefined && !Number.isNaN(ms) && ms <= nowMs;
  const family = familyWindow(model);
  const windows: RoomWindow[] = family ? ["five_hour", "seven_day", family] : ["five_hour", "seven_day"];
  const use = (window: RoomWindow, used: number, resetMs: number): RoomUse[] => [{ window, used: Math.min(1, Math.max(0, used)), resetMs }];
  return windows.flatMap((w) => {
    const meter = usage.meters?.find((m) => m.window === w);
    const meterMs = meter?.resetsAt ? Date.parse(meter.resetsAt) : NaN;
    if (meter?.utilization != null && !over(meterMs)) return use(w, meter.utilization, meterMs);
    const win = usage.windows[w];
    const winMs = win?.resetsAt != null ? win.resetsAt * 1000 : NaN;
    if (!win || over(winMs)) return [];
    if (win.status === "rejected") return use(w, 1, winMs);
    return win.utilization != null ? use(w, win.utilization, winMs) : [];
  });
}

/** 0..1: the least room (1 - used) over roomUses; none known = 0.5. With nowMs, an account out until later (limitedUntil) = 0. */
export function accountRoom(usage: Usage, model?: string, nowMs?: number): number {
  if (nowMs !== undefined && usage.limitedUntil && Date.parse(usage.limitedUntil) > nowMs) return 0;
  const uses = roomUses(usage, model, nowMs);
  return uses.length ? 1 - Math.max(...uses.map((u) => u.used)) : 0.5;
}


/** Main is held for Auto at or below this effective room. */
const HELD_ROOM = 0.05;

/** Auto keeps Main's reserve only while another account can take Auto work: useInAuto and usable, or out at its plan limit
 *  (it waits for its reset). Else everything as with one account. */
export const reserveOn = (
  accounts: readonly Pick<ClaudeAccount, "id" | "useInAuto" | "usage">[],
  unusable: (id: string) => string | null,
  nowMs: number,
): boolean =>
  accounts.some((a) => a.id !== MAIN_ACCOUNT && a.useInAuto &&
    (unusable(a.id) === null || (!!a.usage.limitedUntil && Date.parse(a.usage.limitedUntil) > nowMs)));

/** accountRoom, minus MAIN_RESERVE for main when the reserve is on (floor 0). Nothing known about main stays 0.5: the
 *  reserve comes off known usage only. */
export function effectiveRoom(a: Pick<ClaudeAccount, "id" | "usage">, reserve: boolean, model?: string, nowMs?: number): number {
  const room = accountRoom(a.usage, model, nowMs);
  const reserved = reserve && a.id === MAIN_ACCOUNT && roomUses(a.usage, model, nowMs).length > 0;
  return reserved ? Math.max(0, room - MAIN_RESERVE) : room;
}

/** Auto leaves Main alone (it never picks it): the reserve is on and Main's effective room is <= 0.05 (about 80% used). */
export function mainHeld(
  accounts: readonly Pick<ClaudeAccount, "id" | "useInAuto" | "usage">[],
  unusable: (id: string) => string | null,
  model: string | undefined,
  nowMs: number,
): boolean {
  const main = accounts.find((a) => a.id === MAIN_ACCOUNT);
  return !!main && reserveOn(accounts, unusable, nowMs) && effectiveRoom(main, true, model, nowMs) <= HELD_ROOM;
}

/** When a held Main is back for Auto: the last reset (ISO) of the windows that hold it; null = unknown (a reset unknown,
 *  or none of its windows holds it, e.g. it is out). */
export function mainBack(usage: Usage, model: string | undefined, nowMs: number): string | null {
  const holding = roomUses(usage, model, nowMs).filter((u) => Math.max(0, 1 - u.used - MAIN_RESERVE) <= HELD_ROOM);
  if (!holding.length || holding.some((u) => !(u.resetMs > nowMs))) return null;
  return new Date(Math.max(...holding.map((u) => u.resetMs))).toISOString();
}

/** The account with the most room among useInAuto accounts with unusable(id) === null; ties: current, then "main", then
 *  list order. null = none. reserve: rank by effectiveRoom and skip a held main. */
export function bestAccount(
  accounts: readonly Pick<ClaudeAccount, "id" | "useInAuto" | "usage">[],
  unusable: (id: string) => string | null,
  current: string | null,
  model?: string,
  nowMs?: number,
  reserve = false,
): string | null {
  const rank = (id: string) => (id === current ? 0 : id === MAIN_ACCOUNT ? 1 : 2);
  let best: { id: string; room: number } | null = null;
  for (const a of accounts) {
    if (!a.useInAuto || unusable(a.id) !== null) continue;
    const room = effectiveRoom(a, reserve, model, nowMs);
    if (room <= (reserve && a.id === MAIN_ACCOUNT ? HELD_ROOM : 0)) continue;
    if (!best || room > best.room || (room === best.room && rank(a.id) < rank(best.id))) best = { id: a.id, room };
  }
  return best?.id ?? null;
}
