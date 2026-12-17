// The Claude accounts' data (the extension's own file, data/accounts.json): the list (main first: the server's own login,
// its usage = db.usage itself), its loading and saving, and each account's usage. A change of an account calls the core's
// limitsChanged (tasks held by a plan limit may run now); every limits change sends the extension's state (SSE "ext":
// index.ts wire). Main's usage is the core's (db.usage): its changes come through the same hook as the extras'.
import path from "node:path";
import type { SDKRateLimitInfo } from "@anthropic-ai/claude-agent-sdk";
import type { LoginStatus, RateLimitWindow, Usage } from "../../../../shared/types.ts";
import type { AccountLogin, AccountMcpSync, AccountStatus, ClaudeAccount } from "../../../../shared/extensions/accounts/types.ts";
import { ACCOUNT_NAME_MAX, MAIN_ACCOUNT, MAIN_ACCOUNT_NAME } from "../../../../shared/extensions/accounts/accounts.ts";
import {
  DATA_DIR, NOT_OUT, db, limitsChanged, loadUsage, mergeRateLimit, readJsonFile, recordLoginRateLimit, setUsage,
  writeJsonAtomic,
} from "../../store.ts";
import { now } from "../../util.ts";

/** A Claude account's status before its first check. */
export const newAccountStatus = (): AccountStatus => ({
  login: "checking", email: null, orgName: null, plan: null, loginExpiresAt: null, issues: [], error: null, checkedAt: null,
});
const LOGINS: AccountLogin[] = ["ok", "logged_out", "folder_missing", "checking", "error"];
const isObj = (v: unknown): v is Record<string, any> => !!v && typeof v === "object" && !Array.isArray(v);
const loadAccountStatus = (s: unknown): AccountStatus =>
  isObj(s) && LOGINS.includes(s.login) ? { ...newAccountStatus(), ...s, issues: Array.isArray(s.issues) ? s.issues : [] } : newAccountStatus();

/**
 * accounts.json -> ClaudeAccount[]: main always first (configDir null, its usage = `mainUsage` itself, whatever the file
 * holds for it), then the extras by createdAt. An extra without a string id or configDir is dropped; other fields filled.
 */
export function loadAccounts(raw: unknown, mainUsage: Usage): ClaudeAccount[] {
  const list: Record<string, any>[] = Array.isArray(raw) ? raw.filter(isObj) : [];
  const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");
  const name = (v: unknown, fallback: string) => text(v).slice(0, ACCOUNT_NAME_MAX) || fallback;
  const m = list.find((a) => a.id === MAIN_ACCOUNT) ?? {};
  const main: ClaudeAccount = {
    id: MAIN_ACCOUNT, name: name(m.name, MAIN_ACCOUNT_NAME), configDir: null, useInAuto: m.useInAuto !== false,
    createdAt: text(m.createdAt) || now(), status: loadAccountStatus(m.status), usage: mainUsage,
  };
  const seen = new Set([MAIN_ACCOUNT]);
  const extras: ClaudeAccount[] = [];
  for (const a of list) {
    if (!text(a.id) || seen.has(a.id) || !text(a.configDir)) continue;
    seen.add(a.id);
    const sync: AccountMcpSync | null = isObj(a.mcpSync) && typeof a.mcpSync.count === "number" ? a.mcpSync as AccountMcpSync : null;
    extras.push({
      id: a.id, name: name(a.name, path.basename(a.configDir)), configDir: a.configDir, useInAuto: a.useInAuto !== false,
      createdAt: text(a.createdAt) || now(), status: loadAccountStatus(a.status), usage: loadUsage(isObj(a.usage) ? a.usage : {}),
      copied: Array.isArray(a.copied) ? a.copied.filter((c: unknown) => typeof c === "string") : [], mcpSync: sync,
    });
  }
  extras.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  return [main, ...extras];
}

/** The login as last saved (Main's status in accounts.json), so a restart shows it until the first check. */
const savedLogin = (s: AccountStatus): LoginStatus => ({
  login: s.login === "folder_missing" ? "checking" : s.login, email: s.email, orgName: s.orgName, plan: s.plan,
  loginExpiresAt: s.loginExpiresAt, error: s.error, checkedAt: s.checkedAt,
});

/** The accounts (main first, then the extras by createdAt), loaded when the extension is. */
export const adb = { accounts: loadAccounts(readJsonFile<unknown>(path.join(DATA_DIR, "accounts.json"), () => []), db.usage) };
/** The extension's init: the server's login shows Main's saved status until its first check. */
export function restoreLogin() {
  if (!db.login.checkedAt) db.login = savedLogin(adb.accounts[0]!.status);
}

let timer: NodeJS.Timeout | null = null;
const flushAccounts = () => {
  if (!timer) return;
  clearTimeout(timer);
  timer = null;
  writeJsonAtomic("accounts", adb.accounts);
};
/** accounts.json is written shortly after a change (and at exit). */
export function persistAccounts() {
  timer ??= setTimeout(flushAccounts, 150);
}
process.on("exit", flushAccounts);

/** An account's status, name or usage changed, or it was removed: saved, and the core told (SSE "ext" follows). */
export function saveAccount() {
  persistAccounts();
  limitsChanged();
}
/** An extra account by id; null for main and unknown ids. */
const extraAccount = (id: string) => (id === MAIN_ACCOUNT ? null : adb.accounts.find((a) => a.id === id) ?? null);
/** An account's usage (main: the core's setUsage). An id that is neither main nor a current account (removed meanwhile) is dropped. */
export function setAccountUsage(accountId: string, u: Partial<Usage>) {
  if (accountId === MAIN_ACCOUNT) return setUsage(u);
  const extra = extraAccount(accountId);
  if (!extra) return;
  Object.assign(extra.usage, u, { updatedAt: now() });
  saveAccount();
}
/** A session on the account stopped at its plan limit: it is out until `until` (ISO), refused on `window` (null = unknown). */
export const markAccountOut = (accountId: string, until: string, window: RateLimitWindow | null = null) =>
  setAccountUsage(accountId, { limitedUntil: until, limitedAt: now(), limitedWindow: window });
/** The account is no longer out (its meters show room, or the owner's Resume now). */
export const clearAccountOut = (accountId: string) => setAccountUsage(accountId, { ...NOT_OUT });
let accountRateLimitHook = (_accountId: string) => {};
/** Run after an extra account's rate_limit_event (accountLogins.ts). */
export const onAccountRateLimit = (fn: (accountId: string) => void) => { accountRateLimitHook = fn; };
/** Every query loop's rate_limit_event, for the account it ran on (main: recordLoginRateLimit; an unknown id is dropped). */
export function recordRateLimit(info: SDKRateLimitInfo, accountId: string) {
  if (accountId === MAIN_ACCOUNT) return recordLoginRateLimit(info);
  const extra = extraAccount(accountId);
  if (!extra) return;
  Object.assign(extra.usage, mergeRateLimit(extra.usage, info, now()));
  saveAccount();
  accountRateLimitHook(extra.id);
}
