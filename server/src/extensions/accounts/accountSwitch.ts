// Moving a task's coordinator to another Claude account (M2). Pure: whether a request may switch (planSwitch; room rules
// in shared/extensions/accounts/accounts.ts), what each event does to a pending switch (decideSwitch) and the texts. agent.ts acts on it.
import type { Task } from "../../../../shared/types.ts";
import type { AccountSwitchWhen, ClaudeAccount, AccountsTask, TaskAccountSwitch } from "../../../../shared/extensions/accounts/types.ts";
import { bestAccount, MAIN_ACCOUNT, MAIN_ACCOUNT_NAME, MAIN_RESERVE, mainHeld, reserveOn } from "../../../../shared/extensions/accounts/accounts.ts";
import { stoppedLines, type StoppedWork } from "../../sessionNotes.ts";
import { clip, oneLine } from "../../util.ts";

export type SwitchBy = TaskAccountSwitch["by"];

// ---------- requests ----------
export interface SwitchRequest { to: unknown; when?: unknown; by: SwitchBy; reason?: string }

export interface SwitchContext {
  /** The task's ext.accounts fields (taskExt.ts acct). */
  task: AccountsTask;
  /** The paired machine's name when the task runs on one (then every request is refused); null = this PC. */
  remote: string | null;
  accounts: Pick<ClaudeAccount, "id" | "name" | "useInAuto" | "usage">[];
  /** Why the account can't be used now ("not logged in", "its folder is missing" …), null = usable. Unknown ids aren't asked. */
  unusable: (id: string) => string | null;
  /** The coordinator's model (for "best": the model family's weekly window counts). */
  model?: string;
  at: string;
}

export interface SwitchPlan {
  /** The new ext.accounts lock (undefined = unchanged). */
  lock?: boolean;
  /** Drop the pending switch (a replaced one is dropped by `switch` itself). */
  cancel?: boolean;
  /** The switch to start (replaces a pending one); null/undefined = none. */
  switch?: TaskAccountSwitch | null;
  /** The pending switch it replaces (its `to`), for the row. */
  replaces?: string;
}

const REASON_MAX = 200;
const DEFAULT_REASON: Record<SwitchBy, string> = {
  owner: "Picked by the owner",
  dull: "Asked by the owner through the Dull agent",
  auto: "More room on that account",
  coordinator: "Asked by the coordinator",
};
/** Who asked, as the coordinator reads it. */
const BY_TEXT: Record<SwitchBy, string> = { owner: "the owner", dull: "the Dull agent, for the owner", auto: "Dull", coordinator: "you" };
/** Who asked, in the task log. */
const BY_ROW: Record<SwitchBy, string> = { owner: "the owner", dull: "the Dull agent", auto: "Dull", coordinator: "the coordinator" };

const reasonOf = (req: SwitchRequest) =>
  (typeof req.reason === "string" ? clip(oneLine(req.reason), REASON_MAX) : "") || DEFAULT_REASON[req.by];

/**
 * POST /api/tasks/:id/account, switch_account, switch_task_account, Auto -> what changes, or why not (the refusal text).
 * The coordinator moves only to an account in Auto (the owner opts each one in); the owner and the Dull agent to any.
 */
export function planSwitch(req: SwitchRequest, c: SwitchContext): SwitchPlan | string {
  const name = (id: string) => c.accounts.find((a) => a.id === id)?.name ?? id;
  const current = c.task.accountId ?? null;
  const pending = c.task.switch;
  const coordinator = req.by === "coordinator";
  const pin: SwitchPlan = req.by === "owner" || req.by === "dull" ? { lock: true } : {};
  if (c.remote !== null) return `This task runs on ${c.remote}: it uses that computer's own Claude login.`;
  if (coordinator && c.task.lock) return `The owner pinned this task to ${current ? name(current) : "its account"}: it stays there.`;
  const when = req.when ?? "next";
  if (when !== "next" && when !== "now") return 'when must be "next" or "now".';
  let to = typeof req.to === "string" ? req.to.trim() : "";
  if (!to) return "Pick an account (to).";
  if (to === "auto" && !coordinator) return { lock: false, cancel: !!pending };
  const nowMs = Date.parse(c.at);
  if (to === "best" && coordinator) {
    const best = bestAccount(c.accounts, c.unusable, current, c.model, nowMs, reserveOn(c.accounts, c.unusable, nowMs));
    if (!best) return "No account has room now.";
    if (best === current) return `You already run on the account with the most room (${name(best)}).`;
    to = best;
  } else {
    if (!c.accounts.some((a) => a.id === to)) return "Unknown account.";
    const why = c.unusable(to);
    if (why) return `${name(to)} can't be used now (${why}).`;
  }
  if (to === current) return coordinator ? `You already run on ${name(to)}.` : { ...pin, cancel: !!pending };
  if (coordinator && !c.accounts.find((a) => a.id === to)?.useInAuto) return `${name(to)} is not in Auto: only the owner can move this task there.`;
  if (coordinator && to === MAIN_ACCOUNT && mainHeld(c.accounts, c.unusable, c.model, nowMs)) {
    return `${reserveText(name(to))}: pick another account. Your Artifact calls run on Main from any account; for a claude.ai connector step, call mcp__dull__main_job.`;
  }
  const reason = reasonOf(req);
  if (pending && to === pending.to) {
    if (when === "now" && pending.when === "next") {
      return { switch: { to, when, by: req.by, reason, requestedAt: pending.requestedAt, phase: pending.phase } };
    }
    return pin;
  }
  return {
    ...pin,
    switch: { to, when, by: req.by, reason, requestedAt: c.at, phase: "pending" },
    ...(pending ? { replaces: pending.to } : {}),
  };
}

/** Why Auto and the coordinator leave a held Main alone. */
export const reserveText = (main: string) => `${main} keeps its last ${Math.round(MAIN_RESERVE * 100)}% for pages and connectors`;

// ---------- when to act ----------
export interface SwitchView {
  /** none = no live session (or its input is closed); idle = open between turns; busy = in a turn. */
  session: "none" | "idle" | "busy";
  /** Sub-agents working, a script running, or background tasks of the session while the task runs (switchRunning). */
  running: boolean;
  /** A handoff turn, a migration handover / moving, or a worktree move or removal is under way. */
  blocked: boolean;
  /** The coordinator asked for the switch itself (switch_account). */
  delivered: boolean;
  /** The coordinator called confirm_account_switch. */
  confirmed: boolean;
  /** The app interrupted the turn for a "now" switch and waits for its result. */
  interrupting: boolean;
  /** The owner stopped the task (never resume it). */
  stopped: boolean;
}

export type SwitchEvent = { kind: "request" } | { kind: "turn-end"; ok: boolean } | { kind: "settled" };

export type SwitchAction =
  | { do: "none" }
  /** No session: accountId = to now (the next open uses it). */
  | { do: "set" }
  /** Close the session now; resume = reopen at once with the switch note, else the next message resumes it. */
  | { do: "switch"; resume: boolean }
  | { do: "interrupt" };

const NONE: SwitchAction = { do: "none" };

/** SwitchView.running: the session's background work holds a switch only while the task runs (progress.ts holdsForBackground). */
export function switchRunning(status: Task["status"], p: { background: boolean; subAgents: boolean; scripts: boolean }): boolean {
  return p.subAgents || p.scripts || (p.background && status === "running");
}

export function decideSwitch(sw: Pick<TaskAccountSwitch, "when">, e: SwitchEvent, v: SwitchView): SwitchAction {
  if (v.session === "none") return { do: "set" };
  if (v.blocked) return NONE;
  const now = sw.when === "now";
  if (v.stopped) return now || !v.running ? { do: "switch", resume: false } : NONE;
  const close = (resume: boolean): SwitchAction => ({ do: "switch", resume });
  switch (e.kind) {
    case "request":
      if (v.session === "busy") return now && !v.confirmed && !v.interrupting ? { do: "interrupt" } : NONE;
      return now || !v.running ? close(v.running || v.delivered) : NONE;
    case "turn-end":
      if (v.confirmed || v.interrupting || now) return close(true);
      return v.running ? NONE : close(v.delivered);
    case "settled":
      return v.running ? NONE : close(v.delivered);
  }
}

/** The result of that turn is housekeeping: no result/status rows, no push. */
export const quietTurn = (v: SwitchView, ok: boolean) => !v.stopped && (v.confirmed || (v.interrupting && !ok));

// ---------- texts ----------
/** The switch and what the closed process stopped (sessionNotes.ts StoppedWork). */
export interface SwitchNote extends StoppedWork {
  from: string;
  to: string;
  by: SwitchBy;
  reason: string;
  /** The from account's name when the last turn stopped at its usage limit (M3). */
  limit?: string;
}

/** The first message of the resumed session. */
export function switchNote(n: SwitchNote): string {
  return [
    `[Dull] Your Claude account changed from ${n.from} to ${n.to} (${n.reason}, ${BY_TEXT[n.by]}). ` +
      "Your Claude process restarted; this session keeps its full context.",
    ...(n.limit ? [`Your last turn stopped at ${n.limit}'s usage limit.`] : []),
    ...stoppedLines(n),
    "Then continue the task where you left off.",
  ].join("\n");
}

// rows (task log, quiet system rows); account names, not ids
const WHEN_ROW: Record<AccountSwitchWhen, string> = { next: "next good moment", now: "now" };
export const requestedRow = (to: string, when: AccountSwitchWhen, by: SwitchBy, reason: string, replaces?: string) =>
  `Account switch to ${to} requested${reason === DEFAULT_REASON[by] ? "" : ` by ${BY_ROW[by]}`} · ${WHEN_ROW[when]} · ${reason}` +
  (replaces ? ` · replaces the switch to ${replaces}` : "");
export const confirmedRow = (to: string) => `The coordinator is ready for the switch to ${to}`;
export const interruptedRow = (to: string) => `The app interrupted the turn to switch to ${to}`;
export const switchedRow = (from: string, to: string, reason: string) => `Switched from ${from} to ${to} · ${reason}`;
export const cancelledRow = (to: string, by?: SwitchBy) => `Account switch to ${to} cancelled${by ? ` by ${BY_ROW[by]}` : ""}`;
export const refusedRow = (text: string) => `Account switch refused: ${text}`;
export const droppedRow = (to: string, why: string) => `Account switch to ${to} dropped: ${why}`;
/** pinned: the task keeps its account (locked), so the next open tries it again. */
export const fallbackRow = (name: string, why: string, main = MAIN_ACCOUNT_NAME, pinned = false) =>
  `${name} can't be used now (${why}): this session runs on ${main}.${pinned ? ` The task stays pinned to ${name}.` : ""}`;
export const lockRow = (locked: boolean, name: string) => (locked ? `Pinned to ${name}` : "Auto may move this task again");

export const SWITCHING_DENIAL = "Dull is switching this task to another Claude account. End your turn now with one line.";
export const SUB_AGENT_SWITCH_DENIAL = "Only the coordinator switches the task's account.";
export const switchingDenial = (to: string) => `The task is switching to ${to}. Ask again after the switch if it is still needed.`;
export const CONFIRMED_REPLY =
  "Confirmed. End your turn now with one line. Dull switches the account and resumes this session with a note.";
export const NOT_ASKED = "No account switch of yours is pending. Carry on.";
/** switch_account "next": the coordinator's own request. */
export const REQUESTED_REPLY =
  "Requested. Dull switches when your turn ends with nothing running. To switch sooner: finish the edit you are in, call " +
  "confirm_account_switch and end your turn.";
export const cancelNote = (to: string) => `[Dull] The account switch to ${to} was cancelled. Carry on.`;
export const droppedNote = (to: string, why: string) => `[Dull] The account switch to ${to} was dropped (${why}). Carry on.`;
