// The Claude accounts' side of a task's session: the account a session opens on (pickAccount), the account switch (its
// rules + texts in accountSwitch.ts), the coordinator's account tools, the page router (an off-Main coordinator's pages run
// on Main: mainJob.ts) and the account side of a plan limit. It reaches the session only through agent.ts's session API
// (sessionRef, relaunch, interruptTurn, ...); index.ts hands these to the core as extension hooks (extensions.ts).
import { tool, type SdkMcpToolDefinition, type SDKRateLimitInfo } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import type { Task } from "../../../../shared/types.ts";
import { ACCOUNTS_EXT, MAIN_ACCOUNT, MAIN_ACCOUNT_NAME, mainHeld } from "../../../../shared/extensions/accounts/accounts.ts";
import { taskMachine } from "../../../../shared/folders.ts";
import { LOCAL_MACHINE } from "../../../../shared/runner.ts";
import { addEvent, db, getTask, updateTask } from "../../store.ts";
import { adb, markAccountOut, recordRateLimit } from "./store.ts";
import { acct, setAcct } from "./taskExt.ts";
import { badRequest, now } from "../../util.ts";
import { ownerActed } from "../../attention.ts";
import { pausedByOwner, type PlanGate } from "../../queue.ts";
import { machineName } from "../../machines.ts";
import { agentEnv, recheckShared, setLiveOn, switchBlocked, whyUnusable } from "./accounts.ts";
import {
  accountChangeNote, accountsPromptLine, accountToolDenial, allOutPush, allOutPushText, autoPickedRow, limitReason, mainJobLine, nearLimitSwitch,
  offMain, pickAccount, routedToMain, waitsOn, type AccountPick,
} from "./accountAuto.ts";
import { limitUntil, limitWindow, outUntil, type LimitInfo } from "../../planLimit.ts";
import { resumeAccount, waitCheckEvery } from "./accountLimitCheck.ts";
import {
  CONFIRMED_REPLY, decideSwitch, droppedNote, droppedRow, fallbackRow, interruptedRow, lockRow, NOT_ASKED, planSwitch,
  quietTurn as switchQuietTurn, refusedRow, REQUESTED_REPLY, reserveText, SUB_AGENT_SWITCH_DENIAL, SWITCHING_DENIAL, switchedRow, switchingDenial, switchNote,
  cancelNote as switchCancelNote, cancelledRow as switchCancelledRow, confirmedRow as switchConfirmedRow, requestedRow as switchRequestedRow,
  type SwitchBy, type SwitchEvent, type SwitchNote, type SwitchPlan, type SwitchRequest, type SwitchView,
} from "./accountSwitch.ts";
import {
  deliver, interruptTurn, pumpForWaits, pushNote, relaunch, releaseHeld, sessionRef, sessionRefs, subAgentsAtWork,
} from "../../agent.ts";
import type { SessionPlan, SessionRef, ToolCall } from "../../extensions.ts";

/**
 * A session's account side (SessionRef.data; its identity is the session's). accountId: the account it runs on (null on a
 * paired machine). ask: the account switch (ext.accounts switch) in this session: delivered (the coordinator's own
 * switch_account), confirmed (confirm_account_switch, or its own "now"), or the app interrupted the turn for a "now" switch
 * and waits for its result (agents: the sub-agents mid-work then). null = the coordinator knows of no switch: a "next" one
 * lands at a turn end.
 */
interface SessionAccount {
  accountId: string | null;
  ask: { delivered: boolean; confirmed: boolean; interrupting: boolean; agents?: SwitchNote["agents"] } | null;
}
const ref = (taskId: string) => sessionRef(taskId, ACCOUNTS_EXT);
const dataOf = (s: SessionRef | null | undefined) => s?.data as SessionAccount | undefined;

const toolReply = (text: string, isError = false) => ({ content: [{ type: "text" as const, text }], ...(isError ? { isError: true } : {}) });

/** An account's name for rows and texts: none = main (a task's account before M2), a removed one = its id. */
const accountName = (id: string | null | undefined) => {
  const key = id || MAIN_ACCOUNT;
  return adb.accounts.find((a) => a.id === key)?.name ?? (key === MAIN_ACCOUNT ? MAIN_ACCOUNT_NAME : key);
};

/** The Claude account of the task's live session on this PC; null without one (or on a paired machine). */
export const sessionAccount = (taskId: string): string | null => dataOf(ref(taskId))?.accountId ?? null;

// Which accounts a live session on this PC runs on (accounts.ts can't import this module back).
setLiveOn((id) => sessionRefs(ACCOUNTS_EXT).some((s) => dataOf(s)?.accountId === id));

type PageRouter = (taskId: string, tool: string, input: unknown, cwd: string, signal: AbortSignal) => Promise<string>;
let pageRouter: PageRouter | null = null;
/** mainJob.ts routePage, set by the extension's init: runs an off-Main coordinator's Artifact and ArtifactComments calls on Main (toolGate). */
export const setPageRouter = (fn: PageRouter) => { pageRouter = fn; };

// ---------- Auto and plan limits (rules + texts in accountAuto.ts) ----------
/** pickAccount for a task on this PC now: the account its session opens on, or why it waits. */
const pickFor = (t: Task, nowMs = Date.now()): AccountPick => pickAccount({
  accounts: adb.accounts, current: acct(t).accountId ?? null, locked: !!acct(t).lock, model: t.model || db.settings.models.coordinator.model,
  nowMs, unusable: whyUnusable,
});

/** The last switch Auto asked for, per task (in memory): nearLimitSwitch waits 10 minutes between two. */
const lastAutoSwitch = new Map<string, number>();

/** A rate_limit_event of a session on this PC: near its account's limit, an unpinned task asks to move at its next turn end. */
function nearLimit(s: SessionRef, info: SDKRateLimitInfo) {
  const d = dataOf(s);
  const t = db.tasks.find((x) => x.id === s.taskId);
  if (!t || !d?.accountId || s.stopped || s.state === "none" || ref(t.id)?.data !== d) return;
  if (info.status === "rejected" && !info.isUsingOverage) return; // refused: the limit hit at the turn's end moves or parks the task
  const nowMs = Date.now();
  const next = nearLimitSwitch({
    info, sessionAccount: d.accountId, locked: !!acct(t).lock, pending: !!acct(t).switch, lastAutoAtMs: lastAutoSwitch.get(t.id) ?? null,
    accounts: adb.accounts, model: s.model ?? (t.model || db.settings.models.coordinator.model), nowMs, unusable: whyUnusable,
  });
  if (!next) return;
  lastAutoSwitch.set(t.id, nowMs);
  try { requestTaskAccount(t.id, { to: next.to, when: "next", reason: next.reason }, "auto"); }
  catch (e: any) { console.error(`[${t.id}] near-limit switch: ${e?.message ?? e}`); }
}

/** ServerExtension.rateLimit: the event counts for the session's account; near its limit, Auto may ask to move. */
export function rateLimit(s: SessionRef, info: SDKRateLimitInfo): boolean {
  recordRateLimit(info, dataOf(s)?.accountId ?? MAIN_ACCOUNT);
  nearLimit(s, info);
  return true;
}

/**
 * ServerExtension.limitHit: the session's account is out until the reset. takeOver: a pending switch to an account that
 * isn't out happens now; else the task moves to the account pickAccount gives (an unpinned task anywhere, a pinned one
 * only back to its own account); else (false) it waits for the reset.
 */
export function limitHit(s: SessionRef, hit: LimitInfo): { name: string; takeOver(): boolean } {
  const accountId = dataOf(s)?.accountId ?? MAIN_ACCOUNT;
  const name = accountName(accountId);
  markAccountOut(accountId, limitUntil(hit.resetsAt, Date.now()), limitWindow(hit.window));
  return {
    name,
    takeOver: () => {
      const t = getTask(s.taskId);
      if (acct(t).switch) {
        const why = switchStop(t, s.model ?? undefined);
        if (!why) {
          void switchSession(s, true, false, name);
          return true;
        }
        dropSwitch(t, why);
      }
      const p = pickFor(getTask(s.taskId));
      if (!("run" in p) || p.run === accountId) return false;
      updateTask(s.taskId, (x) => setAcct(x, { switch: { to: p.run, when: "now", by: "auto", reason: limitReason(name), requestedAt: now(), phase: "pending" } }));
      void switchSession(s, true, false, name);
      return true;
    },
  };
}

/** ServerExtension.gate: a task on this PC waits while pickAccount says so ("pass" when it may run). */
export function gate(t: Task): PlanGate | "pass" | void {
  if (taskMachine(t) !== LOCAL_MACHINE) return;
  const p = pickFor(t);
  if (!("wait" in p)) return "pass";
  const { accountId, resetsAt } = p.wait;
  const loginKey = accountId ?? undefined;
  return {
    ...(loginKey ? { loginKey } : {}), name: accountId && adb.accounts.length >= 2 ? accountName(accountId) : null, resetsAt,
    checkEveryMs: waitCheckEvery({ loginKey }),
  };
}

/** ServerExtension.limitPush: the one Needs-you push while every account is out (accountAuto.ts allOutPush); false while one has room. */
export function limitPush(t: Task): { title: string; line: string } | false {
  const w = t.limitWait!;
  const others = db.tasks.filter((x) => x.id !== t.id && x.status === "queued" && x.limitWait && !x.limitWait.machineId);
  const model = t.model || db.settings.models.coordinator.model;
  const nowMs = Date.now();
  if (!allOutPush({ accounts: adb.accounts, unusable: whyUnusable, model, nowMs, waits: others.map((x) => x.limitWait!) })) return false;
  return allOutPushText({ oneAccount: adb.accounts.length < 2, resetsAt: w.resetsAt, waiting: others.length + 1, nowMs });
}

/** ServerExtension.resumeNow: the out marks the wait is for go (accountLimitCheck.ts resumeAccount). */
export function resumeNow(t: Task): boolean {
  const w = t.limitWait!;
  const nowMs = Date.now();
  for (const a of adb.accounts) if (waitsOn(w, a) && outUntil(a.usage, nowMs)) resumeAccount(a.id);
  return true;
}

// ---------- the session's account ----------
/** The account each task's last session on this PC opened on (accountChangeNote); none since a restart: ext.accounts accountId. */
const lastRanOn = new Map<string, string>();
const ranOn = (t: Task) => lastRanOn.get(t.id) ?? acct(t).accountId ?? MAIN_ACCOUNT;

/**
 * The account a session of a task on this PC opens on: a switch's target while usable (checked again here: it may be
 * removed or logged out since the switch began; relaunch's apply already made it the task's accountId, so a pinned task
 * then falls back to Main and an unpinned one gets Auto's pick, each with its row), else pickAccount's pick. A wait here
 * (an ungated path, e.g. a context reset) opens on the account it would wait for (an any-account wait: its own when in
 * Auto and usable, else Main): the limit hit then moves it to the wait. keepPin: a pinned task keeps its accountId while
 * this session runs elsewhere (M2's fallback; the next open tries it again). row: the fallback, or Auto moved a task that
 * ran before (never with one account).
 */
function openAccount(t: Task, switchedTo?: string): { id: string; keepPin: boolean; row?: string } {
  if (switchedTo && !whyUnusable(switchedTo)) return { id: switchedTo, keepPin: false };
  const p = pickFor(t);
  const { accountId: own, lock } = acct(t);
  const current = own ? adb.accounts.find((a) => a.id === own) : undefined;
  const fromName = current?.name ?? "The task's account";
  const id = "run" in p ? p.run : p.wait.accountId ?? (own && current?.useInAuto && !whyUnusable(own) ? own : MAIN_ACCOUNT);
  const keepPin = !!lock && !!current && id !== own;
  if ("run" in p && p.fallback) return { id, keepPin, row: fallbackRow(fromName, p.fallback, accountName(MAIN_ACCOUNT), keepPin) };
  if (!("run" in p) || !own || id === own || (lock && current) || adb.accounts.length < 2) return { id, keepPin };
  const blocked = switchBlocked(own);
  const why = blocked ? `can't be used now (${blocked})` : current && !current.useInAuto ? "is off in Auto" : null;
  return { id, keepPin, row: autoPickedRow(accountName(id), fromName, why) };
}

/**
 * ServerExtension.sessionPlan: a pending switch applies first when it can (applyNoSession). On this PC the session runs on
 * the account openAccount gives (carry: a switch's target, used only while usable), with that account's env; off Main no
 * claude.ai connectors (off in flag settings wins; they are then not even fetched). Artifact and ArtifactComments stay:
 * toolGate runs each call on Main, so the guard hook's matcher waits up to an hour and blocks the call if it fails.
 * moved: the resume line when a session that ran before moves to or from Main.
 */
export function sessionPlan(t: Task, c: { mode: "start" | "wake" | "fresh"; local: boolean; carry?: unknown }): SessionPlan {
  applyNoSession(t);
  if (!c.local) return { data: { accountId: null, ask: null } satisfies SessionAccount };
  const opened = openAccount(t, typeof c.carry === "string" ? c.carry : undefined);
  const id = opened.id;
  const moved = t.sessionId && c.mode !== "fresh"
    ? accountChangeNote({ from: ranOn(t), to: id, toName: accountName(id), main: accountName(MAIN_ACCOUNT) })
    : null;
  lastRanOn.set(t.id, id);
  const off = offMain(id);
  // an extra's shared entries checked again: its job is queued, so it runs after open() (synchronous), with the session live (liveOn)
  if (off) void recheckShared(id);
  return {
    ...(off ? {
      env: (base) => agentEnv(id, base),
      options: { disallowedTools: ["ArtifactData", "ArtifactCheck"], settings: { disableClaudeAiConnectors: true } },
      guardHook: { timeout: 3600, onFailure: "block" },
    } satisfies SessionPlan : {}),
    ...(moved ? { note: moved } : {}),
    ...(opened.row ? { row: opened.row } : {}),
    data: { accountId: id, ask: null } satisfies SessionAccount,
    loginKey: id,
    saved: (x) => { if (acct(x).accountId !== id && !opened.keepPin) setAcct(x, { accountId: id }); },
  };
}

/** The accounts Auto may use: the coordinator moves only between these (planSwitch). */
const autoAccounts = () => adb.accounts.filter((a) => a.useInAuto);
/** This PC's coordinators get the account tools while two accounts or more are in Auto (decided at open, like worktreeTools). */
const accountToolsOn = (t: Task) => taskMachine(t) === LOCAL_MACHINE && autoAccounts().length >= 2;

/** ServerExtension.promptLines: off Main, mainJobLine follows the Artifacts bullet; then the account tools' line. */
export function promptLines(t: Task, data: unknown): string[] {
  const account = (data as SessionAccount | undefined)?.accountId ?? null;
  return [
    offMain(account) ? `- ${mainJobLine(accountName(MAIN_ACCOUNT))}` : "",
    accountToolsOn(t) ? `- ${accountsPromptLine()}` : "",
  ].filter(Boolean);
}

/**
 * ServerExtension.toolGate. before: sub-agents never switch accounts; off Main, claude.ai connectors and sub-agents' pages
 * are refused (accountToolDenial); while a switch is confirmed, only Dull's tools run. allowed: the coordinator's Artifact
 * and ArtifactComments calls off Main run on Main (routedToMain, the page router: its result is the deny reason).
 */
export function toolGate(s: SessionRef, call: ToolCall, phase: "before" | "allowed"): Promise<string> | string | void {
  const account = dataOf(s)?.accountId ?? null;
  const sub = !!call.agent_id;
  if (phase === "before") {
    if (sub && (call.tool_name === "mcp__dull__switch_account" || call.tool_name === "mcp__dull__confirm_account_switch")) return SUB_AGENT_SWITCH_DENIAL;
    const off = accountToolDenial(account, call.tool_name, sub, accountName(MAIN_ACCOUNT));
    if (off) return off;
    if (dataOf(ref(s.taskId))?.ask?.confirmed && !call.tool_name.startsWith("mcp__dull__")) return SWITCHING_DENIAL;
    return;
  }
  if (!routedToMain(account, call.tool_name, sub)) return;
  return pageRouter
    ? pageRouter(s.taskId, call.tool_name, call.tool_input, call.cwd, call.signal)
    : `Pages run only on ${accountName(MAIN_ACCOUNT)} and Dull can't reach it now: try again later.`;
}

// ---------- account switch (rules + texts in accountSwitch.ts) ----------
/** A "now" switch's interrupt deadline: the session closes hard when the interrupted turn's result doesn't come. */
const SWITCH_INTERRUPT_MS = 30_000;
const switchTimers = new Map<string, NodeJS.Timeout>();

function clearSwitchTimer(taskId: string) {
  clearTimeout(switchTimers.get(taskId));
  switchTimers.delete(taskId);
}

/** ServerExtension.stopped: a Stop, Pause or delete ends the interrupt deadline, so it never closes a session the owner resumed. */
export const stopped = (t: Task) => clearSwitchTimer(t.id);
/** ServerExtension.stoppedAgents: the sub-agents a "now" switch's interrupt stopped (the switch note and a limit's wait note list them). */
export const stoppedAgents = (s: SessionRef) => dataOf(s)?.ask?.agents ?? [];

/** What accountSwitch.ts decideSwitch sees of a task and its coordinator's session. */
function switchView(t: Task, s: SessionRef | null): SwitchView {
  const a = dataOf(s)?.ask;
  return {
    session: s?.state ?? "none",
    running: !!s?.running,
    blocked: !!s?.blocked,
    delivered: !!a?.delivered,
    confirmed: !!a?.confirmed,
    interrupting: !!a?.interrupting,
    stopped: !!s?.stopped || t.status === "stopped" || pausedByOwner(t),
  };
}

/** An event for the task's pending switch, if it has one: decide, then act. from: the session a turn end or settle came from (a replaced one never acts). */
function accountStep(taskId: string, e: SwitchEvent, from?: SessionRef) {
  const t = db.tasks.find((x) => x.id === taskId);
  const sw = t && acct(t).switch;
  if (!t || !sw) return;
  const s = ref(taskId);
  if (from && from.data !== s?.data) return;
  const a = decideSwitch(sw, e, switchView(t, s));
  if (a.do === "set" || !s) return applyNoSession(t);
  if (a.do === "switch") void switchSession(s, a.resume);
  else if (a.do === "interrupt") interruptForSwitch(t, s);
}

/** ServerExtension.quietTurn: the result is the switch's housekeeping (confirmed, or interrupted for it). The ask ends with the switch. */
export function quietTurn(s: SessionRef, ok: boolean): boolean {
  const t = getTask(s.taskId);
  const quiet = switchQuietTurn(switchView(t, s), ok);
  const d = dataOf(s);
  if (d && !acct(t).switch) d.ask = null;
  return quiet;
}

/** The task has a pending switch (false for an unknown task). */
const pendingSwitch = (taskId: string) => { const t = db.tasks.find((x) => x.id === taskId); return !!t && !!acct(t).switch; };

/** ServerExtension.turnEnd: the switch's turn-end step; the ask ends with the switch. */
export function turnEnd(s: SessionRef, e: { ok: boolean }) {
  accountStep(s.taskId, { kind: "turn-end", ok: e.ok }, s);
  const d = dataOf(s);
  if (d && !pendingSwitch(s.taskId)) d.ask = null;
}

export const settled = (s: SessionRef) => accountStep(s.taskId, { kind: "settled" }, s);
/** An account switch holds messages once confirmed or interrupting: they go to the session it resumes on the new account. */
export function holdsMessages(s: SessionRef): boolean {
  const a = dataOf(s)?.ask;
  return pendingSwitch(s.taskId) && !!(a?.confirmed || a?.interrupting);
}
export const blocksHandoff = (s: SessionRef) => !!dataOf(s)?.ask;
/** A switch that waited (for a migration, a session closed for a move) may go now; with no session it applies at once. */
export const recheck = (t: Task) => accountStep(t.id, { kind: "request" });

/**
 * planSwitch for this task now: the plan, or why not. A live session's account is the current one (a pinned task may run on
 * main). No switch goes to an account that is out (switchBlocked); pinning the current one only needs its login.
 */
function planFor(t: Task, req: SwitchRequest): SwitchPlan | string {
  const machine = taskMachine(t);
  const s = ref(t.id);
  const current = dataOf(s)?.accountId;
  const task = current ? { ...acct(t), accountId: current } : acct(t);
  return planSwitch(req, {
    task, remote: machine === LOCAL_MACHINE ? null : machineName(machine), accounts: adb.accounts,
    unusable: (id) => (id === task.accountId ? whyUnusable(id) : switchBlocked(id)),
    model: s?.model ?? (t.model || db.settings.models.coordinator.model), at: now(),
  });
}

/**
 * POST /api/tasks/:id/account (owner), the Dull agent's switch_task_account (dull) and the coordinator's switch_account: 400
 * with planSwitch's refusal (the coordinator's is logged). The lock, a cancel or the new pending switch (it replaces one),
 * then its first step. The coordinator's own request comes from its busy turn: delivered already, and "now" counts as
 * confirmed (it switches at this turn's end).
 */
export function requestTaskAccount(taskId: string, body: { to?: unknown; when?: unknown; reason?: unknown }, by: SwitchBy): Task {
  const t = getTask(taskId);
  const reason = typeof body.reason === "string" ? body.reason : undefined;
  const plan = planFor(t, { to: body.to, when: body.when, by, reason });
  if (typeof plan === "string") {
    if (by === "coordinator") addEvent(taskId, { kind: "system", text: refusedRow(plan) });
    throw badRequest(plan);
  }
  if (by === "owner") ownerActed(taskId);
  applyPlan(t, plan, by);
  const d = dataOf(ref(taskId));
  const fallback = d?.accountId;
  if (by !== "coordinator" && !plan.switch && fallback && body.to === fallback && acct(t).accountId !== fallback) { // a pinned task on its fallback: the pin moves there
    updateTask(taskId, (x) => setAcct(x, { accountId: fallback }));
    if (t.startedAt) addEvent(taskId, { kind: "system", text: lockRow(true, accountName(fallback)) });
  }
  if (by === "coordinator" && d && acct(t).switch) {
    const a = d.ask;
    d.ask = { interrupting: false, ...a, delivered: true, confirmed: body.when === "now" || !!a?.confirmed };
    updateTask(taskId, (x) => { const sw = acct(x).switch; if (sw) setAcct(x, { switch: { ...sw, phase: "asked" } }); });
  }
  accountStep(taskId, { kind: "request" });
  if (body.to === "auto" && by !== "coordinator") autoNow(taskId);
  return getTask(taskId);
}

/** Auto picked for a task with no session: it moves now by the rule it opens with, as a named pick does; a wait is re-checked. */
function autoNow(taskId: string) {
  const t = getTask(taskId);
  const idle = !ref(taskId) && !acct(t).lock && !acct(t).switch && !!acct(t).accountId && adb.accounts.length > 1;
  const p = idle && taskMachine(t) === LOCAL_MACHINE ? pickFor(t) : null;
  if (p && "run" in p && p.run !== acct(t).accountId) {
    const from = accountName(acct(t).accountId);
    lastRanOn.set(t.id, ranOn(t));
    updateTask(taskId, (x) => setAcct(x, { accountId: p.run }));
    if (t.startedAt) addEvent(taskId, { kind: "system", text: autoPickedRow(accountName(p.run), from, null) });
  }
  pumpForWaits();
}

/** The plan's changes with their rows (started tasks only): the lock (its row when no switch says it), a cancel, the new pending switch. */
function applyPlan(t: Task, plan: SwitchPlan, by: SwitchBy) {
  const started = !!t.startedAt;
  if (plan.lock !== undefined && plan.lock !== !!acct(t).lock) {
    const lock = plan.lock;
    updateTask(t.id, (x) => setAcct(x, { lock }));
    if (started && !plan.switch) addEvent(t.id, { kind: "system", text: lockRow(lock, accountName(acct(t).accountId)) });
  }
  if (plan.cancel && acct(t).switch) cancelSwitch(t, by);
  const sw = plan.switch;
  if (!sw) return;
  updateTask(t.id, (x) => setAcct(x, { switch: sw }));
  const replaces = plan.replaces ? accountName(plan.replaces) : undefined;
  if (started) addEvent(t.id, { kind: "system", text: switchRequestedRow(accountName(sw.to), sw.when, sw.by, sw.reason, replaces) });
}

/** DELETE /api/tasks/:id/account-switch: 400 when none is pending. */
export function cancelTaskAccountSwitch(taskId: string): Task {
  const t = getTask(taskId);
  if (!acct(t).switch) throw badRequest("No account switch is pending.");
  ownerActed(taskId);
  cancelSwitch(t, "owner");
  return getTask(taskId);
}

/** PATCH ext.accounts lock true: the owner pins the task where it is, so a pending switch the coordinator or Auto asked for goes. */
export function lockCancelsSwitch(taskId: string) {
  const t = getTask(taskId);
  if (acct(t).switch?.by === "coordinator" || acct(t).switch?.by === "auto") cancelSwitch(t, "owner");
}

/**
 * The pending switch ends before it happens (cancel, "auto", the current account picked): the row. A coordinator the request
 * reached is told to carry on and gets the messages held meanwhile; an interrupt that waits for its result keeps it quiet.
 */
function cancelSwitch(t: Task, by?: SwitchBy) {
  const to = accountName(acct(t).switch!.to);
  updateTask(t.id, (x) => setAcct(x, { switch: undefined }));
  clearSwitchTimer(t.id);
  if (t.startedAt) addEvent(t.id, { kind: "system", text: switchCancelledRow(to, by) });
  const d = dataOf(ref(t.id));
  if (!d) return;
  const told = !!d.ask && (d.ask.delivered || d.ask.interrupting);
  d.ask = d.ask?.interrupting ? { delivered: false, confirmed: false, interrupting: true } : null;
  try { if (told) deliver(getTask(t.id), switchCancelNote(to), null, false); }
  catch (e: any) { console.error(`[${t.id}] account switch cancel note: ${e?.message ?? e}`); }
  releaseHeld(t.id);
}

/** The switch can't happen (its account can't be used now, or the task isn't on this PC): the row; a coordinator that waited for it is told to carry on. */
function dropSwitch(t: Task, why: string, s?: SessionRef | null) {
  const to = accountName(acct(t).switch!.to);
  updateTask(t.id, (x) => setAcct(x, { switch: undefined }));
  clearSwitchTimer(t.id);
  if (t.startedAt) addEvent(t.id, { kind: "system", text: droppedRow(to, why) });
  const d = dataOf(s);
  if (!s || !d) return;
  const waited = !!d.ask && (d.ask.confirmed || d.ask.interrupting);
  d.ask = d.ask?.interrupting && s.inTurn ? { delivered: false, confirmed: false, interrupting: true } : null; // its late result stays quiet
  if (!waited || s.state === "none") return;
  pushNote(t.id, droppedNote(to, why));
  releaseHeld(t.id);
}

/** switchBlocked, or why Auto's switch of an unpinned task can't land on a held Main (its reserve); null = it can. */
function switchStop(t: Task, model?: string): string | null {
  const sw = acct(t).switch!;
  const blocked = switchBlocked(sw.to);
  if (blocked || sw.by !== "auto" || sw.to !== MAIN_ACCOUNT || acct(t).lock) return blocked;
  const held = mainHeld(adb.accounts, whyUnusable, model ?? (t.model || db.settings.models.coordinator.model), Date.now());
  return held ? reserveText(accountName(MAIN_ACCOUNT)) : null;
}

/** No session holds the task: the pending switch applies now (the next open uses accountId), or drops when it can't. */
function applyNoSession(t: Task) {
  const sw = acct(t).switch;
  if (!sw) return;
  const machine = taskMachine(t);
  const why = machine === LOCAL_MACHINE ? switchStop(t) : `the task runs on ${machineName(machine)}`;
  if (why) return dropSwitch(t, why);
  const from = accountName(acct(t).accountId);
  lastRanOn.set(t.id, ranOn(t));
  updateTask(t.id, (x) => setAcct(x, { accountId: sw.to, switch: undefined }));
  clearSwitchTimer(t.id);
  if (t.startedAt) addEvent(t.id, { kind: "system", text: switchedRow(from, accountName(sw.to), sw.reason) });
}

/**
 * A "now" switch in a busy turn: the owner's open requests are denied (asked again after the switch) and the turn is
 * interrupted; its quiet result switches (quietTurn, turnEnd). The deadline closes the session hard if no result comes
 * (a Stop ends it: stopped).
 */
function interruptForSwitch(t: Task, s: SessionRef) {
  const to = accountName(acct(t).switch!.to);
  const d = dataOf(s)!;
  const hard = () => {
    const cur = ref(t.id);
    if (cur && cur.data === d && d.ask?.interrupting) void switchSession(cur, true, true);
  };
  interruptTurn(t.id, switchingDenial(to), () => {
    d.ask = { delivered: false, confirmed: false, ...d.ask, interrupting: true, agents: subAgentsAtWork(t.id) };
    addEvent(t.id, { kind: "system", text: interruptedRow(to) });
    clearSwitchTimer(t.id);
    switchTimers.set(t.id, setTimeout(() => { switchTimers.delete(t.id); hard(); }, SWITCH_INTERRUPT_MS).unref());
  }).catch(hard);
}

/**
 * Close the session and move the task to the pending switch's account (target unusable or out now: dropped instead), by
 * agent.ts relaunch: what stops with the process goes into the switch note (with the sub-agents an interrupt stopped:
 * stoppedAgents), and it resumes on the new account. limit: the name of the account whose plan limit stopped the last turn.
 */
async function switchSession(s: SessionRef, resume: boolean, closeNow = false, limit?: string) {
  const taskId = s.taskId;
  const t = getTask(taskId);
  const sw = acct(t).switch;
  const d = dataOf(s);
  if (!sw || !d || ref(taskId)?.data !== d) return;
  clearSwitchTimer(taskId);
  const why = switchStop(t, s.model ?? undefined);
  if (why) return dropSwitch(t, why, ref(taskId));
  const from = accountName(d.accountId ?? acct(t).accountId);
  const to = accountName(sw.to);
  await relaunch(taskId, {
    ext: ACCOUNTS_EXT, resume, closeNow, denial: switchingDenial(to), carry: sw.to,
    note: (w) => switchNote({ from, to, by: sw.by, reason: sw.reason, ...w, ...(limit ? { limit } : {}) }),
    apply: (x) => setAcct(x, { accountId: sw.to, switch: undefined }),
    row: switchedRow(from, to, sw.reason),
    ...(sw.to !== MAIN_ACCOUNT ? { before: () => recheckShared(sw.to) } : {}),
  });
}

// ---------- the coordinator's account tools ----------
/** agent.ts addCoordinatorTools (index.ts wire): switch_account + confirm_account_switch, while accountToolsOn says so. */
export function coordinatorAccountTools(taskId: string): SdkMcpToolDefinition<any>[] {
  return accountToolsOn(getTask(taskId)) ? [switchAccountTool(taskId), confirmAccountSwitchTool(taskId)] : [];
}

const switchAccountTool = (taskId: string) =>
  tool("switch_account",
    "Move this task to another Claude account, e.g. when this one's plan limits run low. Your session resumes there with its " +
    `full context. Accounts: ${autoAccounts().map((a) => `${a.name} (${a.id})`).join(", ")}. Refused when the owner pinned the task.`,
    {
      to: z.string().describe('An account id, or "best" for the one with the most room'),
      when: z.enum(["next", "now"]).describe('"next": when your turn ends with nothing running; "now": at the end of this turn (running sub-agents stop)'),
      reason: z.string().describe('One short line, e.g. "5-hour window at 92%"'),
    },
    async ({ to, when, reason }) => {
      const s = ref(taskId);
      if (!s || s.state === "none") return toolReply("Your session is closing.", true);
      try { requestTaskAccount(taskId, { to, when, reason }, "coordinator"); } catch (e: any) { return toolReply(String(e?.message ?? e), true); }
      return toolReply(when === "now" ? CONFIRMED_REPLY : REQUESTED_REPLY);
    });

const confirmAccountSwitchTool = (taskId: string) =>
  tool("confirm_account_switch",
    `After your own switch_account "next": switch at this turn's end even if background work still runs. Then end your turn with one line.`,
    {},
    async () => {
      const t = getTask(taskId);
      const a = dataOf(ref(taskId))?.ask;
      const sw = acct(t).switch;
      if (!sw || !a?.delivered) return toolReply(NOT_ASKED, true);
      if (!a.confirmed) addEvent(taskId, { kind: "system", text: switchConfirmedRow(accountName(sw.to)) });
      a.confirmed = true;
      return toolReply(CONFIRMED_REPLY);
    });
