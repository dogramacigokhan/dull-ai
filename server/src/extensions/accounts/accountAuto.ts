// Auto mode across the Claude accounts of this PC (M3). Pure: the account a task opens on or why it waits (pickAccount;
// its wait is the queue's gate), when a running task moves before a limit (nearLimitSwitch), the accounts a wait is for
// (waitsOn), the one push when every account is out, pages and connectors only on Main, and the texts. What one login's
// plan limit means (out, a limit hit, the limit check's rules, their texts) is in planLimit.ts. agent.ts acts on it.
import type { SDKRateLimitInfo } from "@anthropic-ai/claude-agent-sdk";
import type { TaskLimitWait } from "../../../../shared/types.ts";
import type { ClaudeAccount } from "../../../../shared/extensions/accounts/types.ts";
import { bestAccount, effectiveRoom, MAIN_ACCOUNT, MAIN_RESERVE, mainBack, mainHeld, reserveOn, roomUses } from "../../../../shared/extensions/accounts/accounts.ts";
import { mainOnlyTool } from "./mainJobRules.ts";
import { outPushLine, outUntil, planOutPushText } from "../../planLimit.ts";

export type AutoAccount = Pick<ClaudeAccount, "id" | "name" | "useInAuto" | "usage">;
/** accounts.ts whyUnusable: why the account can't run a session now; null = it can (main always can). */
export type Unusable = (id: string) => string | null;

const KEEP_ROOM = 0.25;
/** Below KEEP_ROOM the current account still stays unless another has this much more effective room. */
const MOVE_GAIN = 0.1;
const NEAR_USED = 0.9;
const NEAR_ROOM = 0.1;
const NEAR_TO_ROOM = 0.3;
const AUTO_GAP_MS = 10 * 60_000;

// ---------- pick at open ----------
export interface PickContext {
  /** Main first, then the extras. */
  accounts: AutoAccount[];
  /** The task's ext.accounts accountId (null = never opened). */
  current: string | null;
  /** ext.accounts lock: the owner pinned the task to `current`. */
  locked: boolean;
  /** The coordinator's model (its family's weekly window counts). */
  model?: string;
  nowMs: number;
  unusable: Unusable;
}

/** run = open on it (fallback = why the pinned account can't be used: the session runs on main); wait = queue the task. */
export type AccountPick =
  | { run: string; fallback?: string }
  | { wait: { accountId: string | null; resetsAt: string | null } };

/**
 * The account a session of a task on this PC opens on (start, wake, fresh), or why it waits. While another account can
 * take Auto work (reserveOn), Auto keeps Main's reserve (effectiveRoom) and never picks a held Main (mainHeld).
 * Unpinned (only accounts in Auto, Main as the fallback; an account outside Auto runs only the tasks pinned to it): the
 * current account while it is a candidate (useInAuto, usable, not out, not a held Main) with effective room >= 0.25, or
 * below that unless another candidate has 0.10 more; else the candidate with the most effective room (ties: current,
 * main), even with little room; no candidate: Main if not out and not held; else wait for any account it may use (in
 * Auto, or Main; resetsAt = the earliest back, a held Main's back included, and the limits of the logged out accounts
 * that keep the reserve on; unknown when a held Main's back is unknown). Pinned (no reserve): its account while usable
 * and not out, in Auto or not; out = wait for it; unusable = main (fallback), or wait for main when main is out. The
 * wait is also the queue's gate.
 */
export function pickAccount(c: PickContext): AccountPick {
  const byId = (id: string) => c.accounts.find((a) => a.id === id);
  const out = (id: string) => {
    const a = byId(id);
    return a ? outUntil(a.usage, c.nowMs) : null;
  };
  const wait = (accountId: string | null, resetsAt: string | null): AccountPick => ({ wait: { accountId, resetsAt } });
  if (c.locked && c.current) {
    const why = c.unusable(c.current);
    if (!why) {
      const until = out(c.current);
      return until ? wait(c.current, until) : { run: c.current };
    }
    const mainOut = out(MAIN_ACCOUNT);
    return mainOut ? wait(MAIN_ACCOUNT, mainOut) : { run: MAIN_ACCOUNT, fallback: why };
  }
  const reserve = reserveOn(c.accounts, c.unusable, c.nowMs);
  const held = mainHeld(c.accounts, c.unusable, c.model, c.nowMs);
  const heldMain = (a: AutoAccount) => held && a.id === MAIN_ACCOUNT;
  const usable = (a: AutoAccount) => c.unusable(a.id) === null && !outUntil(a.usage, c.nowMs);
  const room = (a: AutoAccount) => effectiveRoom(a, reserve, c.model, c.nowMs);
  const auto = c.accounts.filter((a) => a.useInAuto && usable(a) && !heldMain(a));
  const current = auto.find((a) => a.id === c.current);
  if (current && room(current) >= KEEP_ROOM) return { run: current.id };
  if (auto.length) {
    const best = auto.find((a) => a.id === bestAccount(auto, c.unusable, c.current, c.model, c.nowMs, reserve));
    if (current && (!best || room(best) < room(current) + MOVE_GAIN - 1e-9)) return { run: current.id };
    return { run: (best ?? auto.find((a) => a.id === MAIN_ACCOUNT) ?? auto[0]).id };
  }
  if (!out(MAIN_ACCOUNT) && !held) return { run: MAIN_ACCOUNT };
  const reserveEnd = held && !out(MAIN_ACCOUNT);
  const back = c.accounts
    .filter((a) => c.unusable(a.id) === null
      ? a.useInAuto || a.id === MAIN_ACCOUNT
      : reserveEnd && a.id !== MAIN_ACCOUNT && a.useInAuto && !!outUntil(a.usage, c.nowMs))
    .flatMap((a) => outUntil(a.usage, c.nowMs) ?? (heldMain(a) ? mainBack(a.usage, c.model, c.nowMs) : []));
  const known = back.filter((b) => b !== null).sort((x, y) => Date.parse(x) - Date.parse(y));
  return wait(null, known.length < back.length ? null : known[0] ?? null);
}

// ---------- near a limit ----------
export interface NearLimitContext {
  /** The rate_limit_event's info, for the session's account. */
  info: Pick<SDKRateLimitInfo, "status" | "utilization" | "rateLimitType">;
  sessionAccount: string;
  locked: boolean;
  /** ext.accounts switch is set. */
  pending: boolean;
  /** The last switch Auto requested for this task (in memory); null = none. */
  lastAutoAtMs: number | null;
  accounts: AutoAccount[];
  model?: string;
  nowMs: number;
  unusable: Unusable;
}

const WINDOW_TEXT: Partial<Record<NonNullable<SDKRateLimitInfo["rateLimitType"]>, string>> = {
  five_hour: "5-hour window",
  seven_day: "weekly window",
  seven_day_opus: "weekly Opus window",
  seven_day_sonnet: "weekly Sonnet window",
  overage: "extra usage",
};

/**
 * A running, unpinned task whose account is near a limit, with no pending switch and no Auto request in the last 10
 * minutes: the other account with the most effective room, when it has >= 0.30 (never a held Main). Near a limit = the
 * event's utilization >= 0.90 or allowed_warning, or the session account's effective room <= 0.10 (Main with the reserve
 * on: about 75% used). The caller requests a "next" switch by "auto" with the reason.
 */
export function nearLimitSwitch(c: NearLimitContext): { to: string; reason: string } | null {
  if (c.locked || c.pending) return null;
  if (c.lastAutoAtMs !== null && c.nowMs - c.lastAutoAtMs < AUTO_GAP_MS) return null;
  const reserve = reserveOn(c.accounts, c.unusable, c.nowMs);
  const own = c.accounts.find((a) => a.id === c.sessionAccount);
  const { status, utilization, rateLimitType } = c.info;
  const byEvent = (utilization != null && utilization >= NEAR_USED) || status === "allowed_warning";
  if (!byEvent && !(own && effectiveRoom(own, reserve, c.model, c.nowMs) <= NEAR_ROOM)) return null;
  const others = c.accounts.filter((a) => a.id !== c.sessionAccount);
  const to = bestAccount(others, c.unusable, null, c.model, c.nowMs, reserve);
  const target = others.find((a) => a.id === to);
  if (!target || effectiveRoom(target, reserve, c.model, c.nowMs) < NEAR_TO_ROOM) return null;
  const name = own?.name ?? "This account";
  const near = `${name} is near its limit`;
  if (byEvent || !own) {
    const window = rateLimitType && WINDOW_TEXT[rateLimitType];
    return { to: target.id, reason: window && utilization != null ? `${name}'s ${window} at ${Math.round(utilization * 100)}%` : near };
  }
  const top = roomUses(own.usage, c.model, c.nowMs).sort((x, y) => y.used - x.used)[0];
  const keeps = reserve && own.id === MAIN_ACCOUNT ? ` (keeps ${Math.round(MAIN_RESERVE * 100)}% free)` : "";
  return { to: target.id, reason: top ? `${name}'s ${WINDOW_TEXT[top.window]} at ${Math.round(top.used * 100)}%${keeps}` : near };
}

// ---------- the accounts a wait is for ----------
/**
 * The accounts a task's wait is for (the check reads their meters, Resume now clears them): a named wait its account; an
 * any-account wait every account it may use (as pickAccount: in Auto, or Main); a paired machine's wait none here.
 */
export const waitsOn = (w: Pick<TaskLimitWait, "loginKey" | "machineId">, a: Pick<ClaudeAccount, "id" | "useInAuto">) =>
  !w.machineId && (w.loginKey ? w.loginKey === a.id : a.useInAuto || a.id === MAIN_ACCOUNT);

// ---------- all out ----------
/**
 * The one Needs-you push when a task starts waiting: no account an unpinned task may use (in Auto, or Main) is usable and
 * not out (a held Main counts as out: Auto keeps its reserve; room on an account outside Auto doesn't count), and no task
 * already waiting (`waits`, the new one excluded) has told. model: the waiting task's.
 */
export function allOutPush(c: {
  accounts: Pick<ClaudeAccount, "id" | "useInAuto" | "usage">[];
  unusable: Unusable;
  model?: string;
  nowMs: number;
  waits: Pick<TaskLimitWait, "told">[];
}): boolean {
  const held = mainHeld(c.accounts, c.unusable, c.model, c.nowMs);
  const free = c.accounts.some((a) => (a.useInAuto || a.id === MAIN_ACCOUNT)
    && c.unusable(a.id) === null && !outUntil(a.usage, c.nowMs) && !(held && a.id === MAIN_ACCOUNT));
  return !free && !c.waits.some((w) => w.told);
}

// ---------- texts (account names, not ids) ----------
/** An unpinned task that ran before opens on another account. why: what is wrong with `from` ("can't be used now (…)"); null = less room. */
export const autoPickedRow = (to: string, from: string, why: string | null) =>
  `Auto picked ${to} · ${why ? `${from} ${why}` : `more room than ${from}`}`;

/** The reason of Auto's switch at a limit hit. */
export const limitReason = (name: string) => `${name} reached its usage limit`;

/** The push when every account is out (one per episode). waiting = tasks waiting for an account, the new one included. */
export const allOutPushText = (c: { oneAccount: boolean; resetsAt: string | null; waiting: number; nowMs: number }): { title: string; line: string } =>
  c.oneAccount ? planOutPushText(c) : { title: "Claude accounts at their limit", line: outPushLine(c, "when a limit resets") };

// ---------- pages and connectors only on Main ----------
/** A session on this PC on an account other than Main (null = a paired machine: its own login). */
export const offMain = (account: string | null) => account !== null && account !== MAIN_ACCOUNT;

export const MAIN_JOB_TOOL = "mcp__dull__main_job";

/** Off Main, the coordinator's own Artifact and ArtifactComments calls keep their names: guardHook runs each on Main. */
export const routedToMain = (account: string | null, tool: string, subAgent: boolean) =>
  offMain(account) && !subAgent && (tool === "Artifact" || tool === "ArtifactComments");

/**
 * guardHook: why the session's account refuses this call, or null. A session off Main gets no claude.ai connectors and
 * no pages except the coordinator's routed ones (routedToMain); only the coordinator asks Main for a job. account: the
 * session's (null = a paired machine).
 */
export function accountToolDenial(account: string | null, tool: string, subAgent: boolean, main: string): string | null {
  if (subAgent && tool === MAIN_JOB_TOOL) return `Only your coordinator can ask ${main} for a job: tell it what you need.`;
  if (!offMain(account) || !mainOnlyTool(tool) || routedToMain(account, tool, subAgent)) return null;
  return subAgent
    ? `Pages and claude.ai connectors run only on ${main}: tell your coordinator what you need; it can ask ${main} with main_job.`
    : `Pages and claude.ai connectors run only on ${main}: ask for this step with ${MAIN_JOB_TOOL}.`;
}

/** The coordinator's prompt line on an account other than Main (this PC), instead of the Artifacts bullet. */
export const mainJobLine = (main: string) =>
  `Pages: call Artifact and ArtifactComments as usual; Dull runs each call on ${main} and gives you its result (it arrives ` +
  `as a hook message: that is the real result). Each call is a fresh ${main} session: Dull reads a page right before it ` +
  "updates it and remembers the pages it published for this task, so a republish without url still updates the same page. " +
  "claude.ai connectors (Jira, Confluence, Slack, Google Drive, Figma, Sentry, " +
  `...) are not on this account: for exactly those steps call ${MAIN_JOB_TOOL}: ${main} runs them in a separate session with ` +
  "only those tools and returns the data in a file. Do everything else yourself.";

/**
 * A resumed session keeps the prompt it started with: when it moves between Main and another account, its first message
 * gets this line; null = no change. from: the account the task's last session ran on.
 */
export function accountChangeNote(c: { from: string; to: string; toName: string; main: string }): string | null {
  if (offMain(c.from) === offMain(c.to)) return null;
  return offMain(c.to)
    ? `[Dull] This session now runs on ${c.toName}: ${mainJobLine(c.main)}`
    : `[Dull] This session now runs on ${c.main}: Artifact and claude.ai connectors work directly again (main_job is gone).`;
}

/** One line of the coordinator's system prompt (this PC, 2+ accounts). */
export const accountsPromptLine = () =>
  "Claude accounts: mcp__dull__switch_account moves this task to another account, and Dull moves it by itself near a " +
  "usage limit. A task the owner pinned stays where the owner put it.";
