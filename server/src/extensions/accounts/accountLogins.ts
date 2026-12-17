// The extra Claude accounts' logins at work (d-0159: account code, it moves into the accounts extension): each one's plan
// meters, read by its own usage.ts meterReader (its own throttle and backoff) and kept fresh like the server's login's,
// and its own 5-hour wake-up loop (wakeUp.ts wakeLoop). The Main account is the server's login: core keeps its meters
// (usage.ts loginMeters) and its wake-up (wakeUp.ts), so nothing here reads or pings it.
import type { ClaudeAccount } from "../../../../shared/extensions/accounts/types.ts";
import { MAIN_ACCOUNT } from "../../../../shared/extensions/accounts/accounts.ts";
import { afterAccountMeters } from "./accountLimitCheck.ts";
import { agentEnv, usableNow } from "./accounts.ts";
import { planUsage, wakeUpPing } from "../../assist.ts";
import { clientCount } from "../../bus.ts";
import { db } from "../../store.ts";
import { adb, onAccountRateLimit, recordRateLimit, setAccountUsage } from "./store.ts";
import { meterReader, METERS_ON_CONNECT_MS, METERS_STALE_MS, type MeterReader } from "../../usage.ts";
import { WAKE_TICK_MS, wakeLoop, type WakeLoop } from "../../wakeUp.ts";

/** The extras whose meters are kept fresh and whose window is woken: logged in, their folder there. */
const watched = () => adb.accounts.filter((a) => a.id !== MAIN_ACCOUNT && usableNow(a));
/** usage.ts setReadUnwatched (index.ts wire): with 2+ accounts the login's meters are also read while nobody watches (Auto's room reads them). */
export const readUnwatched = () => adb.accounts.length >= 2;

const readers = new Map<string, MeterReader>();

/** The reader of an extra account's meters, made at its first use; null for Main and for an id that is no account. */
export function extraMeters(accountId: string): MeterReader | null {
  const a = accountId === MAIN_ACCOUNT ? undefined : adb.accounts.find((x) => x.id === accountId);
  if (!a) {
    readers.delete(accountId);
    return null;
  }
  let r = readers.get(a.id);
  if (!r) {
    r = meterReader({
      read: () => planUsage(agentEnv(a.id)),
      save: (u) => setAccountUsage(a.id, u), // dropped when the account was removed meanwhile; the plan comes from its status
      name: () => a.name,
      onRead: () => afterAccountMeters(a.id),
    });
    readers.set(a.id, r);
  }
  return r;
}

/** An SSE client connected: fresh figures reach it (SSE "account") about a second later unless they are recent. */
export function accountUsageOnConnect() {
  for (const a of watched()) {
    const r = extraMeters(a.id);
    if (r?.due(METERS_ON_CONNECT_MS)) void r.refresh();
  }
}

/** The extra's wake-up message: its folder, its rate limits. */
export const accountPing = (accountId: string) => wakeUpPing(agentEnv(accountId), (info) => recordRateLimit(info, accountId));

const wakes = new Map<string, WakeLoop>();
/** The account's wake-up loop: its state starts at its first look. */
function wakeOf(a: ClaudeAccount, meters: MeterReader): WakeLoop {
  let w = wakes.get(a.id);
  if (!w) {
    // usable: removed, logged out or its folder gone during the refresh (an unknown id would ping with main's login)
    w = wakeLoop({ name: () => a.name, usage: () => a.usage, meters, ping: () => accountPing(a.id), usable: () => usableNow(a) });
    wakes.set(a.id, w);
  }
  return w;
}

/**
 * At boot (after usage.ts initPlanUsage): each usable extra's meters once, then kept fresh while a client is connected (an
 * account that logs in later included) and after its rate_limit_events; under the supervisor (the live server) also its
 * wake-up loop.
 */
export function initAccountLogins(supervised: boolean) {
  for (const a of watched()) void extraMeters(a.id)?.refresh();
  setInterval(() => {
    if (clientCount() === 0) return;
    for (const a of watched()) {
      const r = extraMeters(a.id);
      if (r?.due(METERS_STALE_MS)) void r.refresh();
    }
  }, 30_000).unref();
  onAccountRateLimit((accountId) => {
    extraMeters(accountId)?.readAfterEvent(() => (clientCount() > 0 || readUnwatched()) && watched().some((a) => a.id === accountId));
  });
  if (supervised) {
    setInterval(() => {
      for (const a of watched()) {
        const r = extraMeters(a.id);
        if (r) void wakeOf(a, r).tick();
      }
    }, WAKE_TICK_MS).unref();
  }
}
