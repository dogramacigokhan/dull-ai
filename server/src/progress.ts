// Milestone reports: the coordinator's report_progress calls (and "Summarize from log") -> step states, ETA, Task.reports.
import type { KeptLocal, KeptLocalCategory, MilestoneReport, StepFleet, StepState, StepStatus, Task } from "../../shared/types.ts";
import { findStep, parentId, rollUpAncestors } from "../../shared/routineTree.ts";
import { addEvent, getTask, updateTask } from "./store.ts";
import { broadcast } from "./bus.ts";
import { clip, oneLine } from "./util.ts";
import { notify } from "./notify.ts";
import { coordinatorId } from "./agents.ts";
import { touchBriefFromReport } from "./briefs.ts";
import { currentState, deepest, stepTitle } from "./steps.ts";
import { findJob } from "./integrations/jobs.ts";

/** stepId for a report about the whole task (no step changes), e.g. a requested summary. */
export const TASK_STEP = "task";
const MAX_REPORTS = 100;
const MAX_ETA_MIN = 7 * 24 * 60;

/** What the coordinator sends with mcp__dull__report_progress. */
export interface ProgressInput {
  stepId: string;
  /** "pending" only adds a planned step: a new stepId with a title, not started yet (owner, 2026-11-16). */
  status: StepStatus;
  bullets: string[];
  /** Minutes until the whole task is finished, from the coordinator's estimate. */
  etaMinutes: number | null;
  risks?: string[];
  diverted?: { kind: "added" | "skipped" | "changed"; reason: string };
  /** Title of a step the coordinator adds (stepId not in the routine). */
  title?: string;
  /** A step the coordinator adds: it runs alongside the step right before it (joins its parallel group; docs/PARALLEL.md). */
  parallel?: boolean;
  /** Tasks with an integration on (design §6): the ids of the task's FleetJobs that did this step's work (StepState.fleet). */
  fleetJobs?: string[];
  /** Tasks with an integration on: this step's piece stayed local, why and its category (StepState.fleet). */
  keptLocal?: KeptLocal;
}

/** Expected finish: report time + etaMinutes (clamped to 0..7 days). null when unknown. */
export function etaFrom(at: string, minutes: number | null | undefined): string | null {
  if (typeof minutes !== "number" || !Number.isFinite(minutes)) return null;
  const ms = Date.parse(at);
  if (Number.isNaN(ms)) return null;
  return new Date(ms + Math.round(Math.min(Math.max(minutes, 0), MAX_ETA_MIN) * 60_000)).toISOString();
}

const lines = (xs: string[] | undefined, max: number, len: number) =>
  (xs ?? []).map((x) => clip(oneLine(String(x ?? "")), len)).filter(Boolean).slice(0, max);

/** Report input -> MilestoneReport (≤3 one-line bullets, ≤3 risks). */
export function toReport(input: ProgressInput, at: string): MilestoneReport {
  const risks = lines(input.risks, 3, 160);
  return {
    stepId: input.stepId, status: input.status, bullets: lines(input.bullets, 3, 200),
    etaAt: etaFrom(at, input.etaMinutes), ...(risks.length ? { risks } : {}), source: "coordinator", at,
  };
}

const FINISHED: StepStatus[] = ["done", "skipped", "failed"];
const OPEN: StepStatus[] = ["pending", "active", "waiting"];
const DONE: StepStatus[] = ["done", "skipped"];

/** Where a turn's end leaves a task (turnEndStatus); pausedFor only with "paused". */
export interface TurnEnd { status: "done" | "review" | "paused"; pausedFor?: "restart" }

/**
 * Where a task goes when a turn ends ok with nothing left to wait for (no owner request, awaited reply or background work
 * that holds it: holdsForBackground), in this order (owner, 2026-11-14 / 2026-11-15 / 2026-11-16). Without steps, "the
 * report" = the coordinator's latest report ("Summarize from log" reports don't count). Pure.
 * 1. done: every step done or skipped; without steps, the report is stepId "task" done. It finishes itself.
 * 2. review: a step failed (without steps: the report failed).
 * 3. paused for the restart: a server restart is pending (restart.ts requests); the server wakes it after the boot.
 * 4. paused: steps still open, a step reported waiting too (without steps: the report active or waiting). Not for review
 *    (owner, 2026-11-16: Mark done on a waiting step closed a task mid-run); the owner sees it Paused and a message wakes it.
 * 5. review: no steps and no report (a plain answer).
 */
export function turnEndStatus(t: Pick<Task, "steps" | "reports">, restartPending: boolean): TurnEnd {
  const steps = t.steps.length > 0;
  const last = t.reports.findLast((r) => r.source !== "log");
  const reported = (status: StepStatus) => last?.stepId === TASK_STEP && last.status === status;
  const has = (status: StepStatus) => (steps ? t.steps.some((s) => s.status === status) : reported(status));
  if (steps ? t.steps.every((s) => s.status === "done" || s.status === "skipped") : reported("done")) return { status: "done" };
  if (has("failed")) return { status: "review" };
  if (restartPending) return { status: "paused", pausedFor: "restart" };
  if (steps || reported("active") || reported("waiting")) return { status: "paused" };
  return { status: "review" };
}

/** A non-ambient background task of the coordinator's session (background_tasks_changed), a sub-agent's own ones too. */
export interface BackgroundTask { type: string; description: string }

/**
 * Background work keeps a task running past a turn's end (owner, 2026-11-22). Pure. Background sub-agents always do; any
 * other background task (a shell, a Monitor, a workflow) only where the end would be a plain pause with no step reported
 * waiting (ownerWait, waitsOnOwner): a done or review end, a pause for the restart and a coordinator blocked on the owner
 * stand (a leftover dev server never keeps a finished task open or hides a question).
 */
export function holdsForBackground(end: TurnEnd, agentsBusy: boolean, tasks: BackgroundTask[], ownerWait = false): boolean {
  return agentsBusy || (tasks.length > 0 && end.status === "paused" && !end.pausedFor && !ownerWait);
}

/** A step (without steps: the latest report) is reported waiting: the coordinator says it is blocked on the owner. Pure. */
export function waitsOnOwner(t: Pick<Task, "steps" | "reports">): boolean {
  if (t.steps.length) return t.steps.some((s) => s.status === "waiting");
  const last = t.reports.findLast((r) => r.source !== "log");
  return last?.stepId === TASK_STEP && last.status === "waiting";
}

const TASK_LABELS: Record<string, string> = { local_agent: "sub-agent", local_bash: "shell", local_workflow: "workflow", mcp_task: "MCP task" };
const taskLabel = (type: string) => TASK_LABELS[type] ?? (type.replace(/^local_/, "").replace(/_/g, " ") || "task");
const MAX_LISTED = 3;

/**
 * What a running task waits for once its turn ended ("Now" row, status row detail); null = nothing. Pure. Replies keep
 * "Waiting for a reply from X"; background tasks read "Waiting for background work: <description> (sub-agent), …" (≤3,
 * then "and N more"); busy sub-agents with no task list (an older CLI): "Waiting for background sub-agents".
 */
export function waitText(tasks: BackgroundTask[], agentsBusy: boolean, replyFrom: string[]): string | null {
  const named = tasks.map((x) => {
    const d = clip(oneLine(x.description), 60);
    return d ? `${d} (${taskLabel(x.type)})` : taskLabel(x.type);
  });
  const more = named.length > MAX_LISTED ? ` and ${named.length - MAX_LISTED} more` : "";
  const bg = named.length ? `background work: ${named.slice(0, MAX_LISTED).join(", ")}${more}` : agentsBusy ? "background sub-agents" : "";
  if (replyFrom.length) return `Waiting for a reply from ${replyFrom.join(", ")}${bg ? `, and for ${bg}` : ""}`;
  return bg ? `Waiting for ${bg}` : null;
}

/**
 * The refusal for a "task done" report while steps are still pending, active or waiting; null when it may be recorded.
 * Names only open steps with no open steps below them (a nested routine's parent closes with its steps). Pure.
 */
export function prematureTaskDone(t: Pick<Task, "steps" | "routine">, input: Pick<ProgressInput, "stepId" | "status">): string | null {
  if (input.stepId !== TASK_STEP || input.status !== "done") return null;
  const open = deepest(t.steps, OPEN);
  if (!open.length) return null;
  const names = open.map((s) => `${s.stepId} "${stepTitle(t, s.stepId) ?? s.stepId}"`).join(", ");
  return `${open.length === 1 ? "Step" : "Steps"} ${names} ${open.length === 1 ? "is" : "are"} not finished. ` +
    "Report each one first (done, or skipped with a reason), then report the task done.";
}

/** An integration on for a session (agent.ts integrationsOn at its open): what the report gate and the fleet evidence need. */
export interface OnIntegration { id: string; name: string; prefix: string; reportRequired: boolean }

// The usage report gate (design §5; owner: "A non-minor task, except on the Dull project, can't finish or go to review
// without the usage report; missing it sends the coordinator back to file one"). Only for integrations with report.required
// on for the session (agent.ts integrationsOn at its open: never Dull's own work). "minor task" is a report too.
/** The integrations whose required report the task lacks. Pure. */
export const missingReports = (ons: readonly OnIntegration[], reports: Task["integrationReports"]) =>
  ons.filter((o) => o.reportRequired && !reports?.[o.id]);

const reportCalls = (missing: readonly OnIntegration[]) => missing.map((o) => `mcp__dull__${o.prefix}_report`).join(" and ");
export const reportFirstText = (missing: readonly OnIntegration[]) =>
  `No ${missing.map((o) => o.name).join(" / ")} usage report yet: call ${reportCalls(missing)} first (a minor task writes only ` +
  `"minor task" in used), then report stepId "${TASK_STEP}" done again.`;
export const sendBackText = (missing: readonly OnIntegration[]) =>
  `[Dull] This task can't end without your ${missing.map((o) => o.name).join(" / ")} usage report. Call ${reportCalls(missing)} ` +
  "now: each job sent and what came back, each piece kept local with its reason and category, what worked, friction, next time " +
  `(a minor task writes only "minor task" in used). Then report stepId "${TASK_STEP}" done (when the work is done) and end your turn.`;
export const sentBackRow = (missing: readonly OnIntegration[]) => `Sent back to file the ${missing.map((o) => o.name).join(" / ")} usage report`;

/** Layer 1, report_progress: the refusal for a "task done" report while a required report is missing; else null. Pure. */
export function reportFirst(input: Pick<ProgressInput, "stepId" | "status">, ons: readonly OnIntegration[], reports: Task["integrationReports"]): string | null {
  if (input.stepId !== TASK_STEP || input.status !== "done") return null;
  const missing = missingReports(ons, reports);
  return missing.length ? reportFirstText(missing) : null;
}

/**
 * Layer 2, a turn's end with nothing left to wait for (agent.ts, settleAfterBackground too): a done or review end without a
 * required report (`missing`: some is) sends the coordinator back once per session (sentBack); after that it ends as before,
 * flagged missing (Task.integrationReportMissing). A pause or nothing missing: it just ends. Pure.
 */
export function reportGate(end: TurnEnd["status"], missing: boolean, sentBack: boolean): "end" | "send-back" | "missing" {
  if (!missing || end === "paused") return "end";
  return sentBack ? "missing" : "send-back";
}

// The `fleet` step flag and the per-milestone integration line (design §6-7; owner: "reporting such a step done needs a job
// or a one-line reason with a category"). ons = the integrations on at the session's open; without any, the flag and the
// evidence are ignored. The evidence goes with a step's report, never stepId "task".
export const KEPT_LOCAL = [
  "packages", "unpushed", "secrets/local tool", "quick iteration", "runner refused", "fleet can't", "other",
] as const satisfies readonly KeptLocalCategory[];

/** The given job ids as the task's own (findJob: "14" for "t-14" too), duplicates and blanks dropped; unknown ones kept as given. */
const fleetIds = (xs: string[] | undefined, fleet: Task["fleet"]) =>
  [...new Set((xs ?? []).map((x) => String(x ?? "").trim()).filter(Boolean).map((x) => findJob(fleet ?? [], x)?.id ?? x))];

const sendTools = (ons: readonly OnIntegration[]) => ons.map((o) => `${o.prefix}_send`).join(" / ");

/**
 * The refusal for a step report's fleet evidence; null when it may be recorded. Pure. fleetJobs must all be the task's
 * FleetJobs; a keptLocal needs a reason; a `fleet` step reported done needs fleetJobs or keptLocal (given now or earlier on
 * the step), unless it is done already (e.g. rolled up from its children). Skipped and failed need nothing.
 */
export function fleetRefusal(t: Pick<Task, "steps" | "routine" | "fleet">, input: ProgressInput, ons: readonly OnIntegration[]): string | null {
  if (!ons.length || input.stepId === TASK_STEP) return null;
  const jobs = fleetIds(input.fleetJobs, t.fleet);
  const known = (t.fleet ?? []).map((j) => j.id);
  const unknown = jobs.filter((id) => !known.includes(id));
  if (unknown.length)
    return `${unknown.join(", ")} ${unknown.length === 1 ? "is" : "are"} not among this task's jobs (${known.join(", ") || "none yet"}). ` +
      `fleetJobs takes the job ids you sent with ${sendTools(ons)} (${ons.map((o) => `${o.prefix}_status`).join(" / ")} lists them).`;
  if (input.keptLocal && !oneLine(input.keptLocal.reason ?? "")) return "keptLocal needs a reason: one line on the piece and why it stayed local.";
  const routine = t.routine;
  if (input.status !== "done" || !routine || t.steps.find((s) => s.stepId === input.stepId)?.status === "done") return null;
  const isFleet = (id: string) => !!findStep(routine.steps, id)?.flags?.fleet;
  const had = (id: string) => { const f = t.steps.find((s) => s.stepId === id)?.fleet; return !!(f?.jobs?.length || f?.keptLocal); };
  if (isFleet(input.stepId) && !jobs.length && !input.keptLocal && !had(input.stepId)) return fleetFix(input.stepId, ons);
  // its open steps below close with it (applyProgress): a [fleet] one among them needs its own evidence first
  const child = t.steps.find((s) => s.stepId.startsWith(`${input.stepId}.`) && OPEN.includes(s.status) && isFleet(s.stepId) && !had(s.stepId));
  return child ? `${fleetFix(child.stepId, ons)} Then report ${input.stepId} done.` : null;
}

const fleetFix = (stepId: string, ons: readonly OnIntegration[]) =>
  `Step ${stepId} is a [fleet] step: report it done with fleetJobs (the job ids from ${sendTools(ons)} that did it) or ` +
  `keptLocal { reason, category } (category: ${KEPT_LOCAL.join(" | ")}).`;

/** The reported step's StepState.fleet after its evidence: job ids added to its earlier ones, a keptLocal replaces the earlier one. Pure. */
export function withFleet(steps: StepState[], input: ProgressInput, fleet: Task["fleet"], on: boolean): StepState[] {
  const jobs = fleetIds(input.fleetJobs, fleet);
  if (!on || input.stepId === TASK_STEP || (!jobs.length && !input.keptLocal)) return steps;
  return steps.map((s) => {
    if (s.stepId !== input.stepId) return s;
    const all = [...new Set([...(s.fleet?.jobs ?? []), ...jobs])];
    const keptLocal = input.keptLocal
      ? { reason: clip(oneLine(input.keptLocal.reason), 200), category: input.keptLocal.category } : s.fleet?.keptLocal;
    const f: StepFleet = { ...(all.length ? { jobs: all } : {}), ...(keptLocal ? { keptLocal } : {}) };
    return { ...s, fleet: f };
  });
}

/**
 * The integrations' line on a step-done report's result (owner: "ask for the usage status per milestone, not only at the
 * end"). Pure. The task's jobs so far with their states, and once 2+ steps are done with none sent, the nudge (not when the
 * reported step's piece stayed local with a keptLocal). null: no integration on, stepId "task", or not a done report.
 */
export function fleetNudge(
  t: Pick<Task, "steps" | "fleet">, input: Pick<ProgressInput, "stepId" | "status" | "keptLocal">, ons: readonly OnIntegration[],
): string | null {
  if (!ons.length || input.stepId === TASK_STEP || input.status !== "done") return null;
  const jobs = (t.fleet ?? []).filter((j) => !j.integration || ons.some((o) => o.id === j.integration));
  const soFar = `${ons.map((o) => o.name).join(" / ")} so far: ${jobs.map((j) => `${j.id} ${j.state}`).join(", ") || "none sent"}.`;
  const done = deepest(t.steps, ["done"]).length;
  const kept = !!input.keptLocal || !!t.steps.find((s) => s.stepId === input.stepId)?.fleet?.keptLocal;
  if (jobs.length || done < 2 || kept) return soFar;
  return `${soFar} No job sent yet after ${done} steps: send a piece with ${sendTools(ons)}, or note in your brief why each piece ` +
    "stays local (category).";
}

/**
 * Step states after one report. Pure. Known step: status, startedAt (first start), finishedAt (done/skipped/failed;
 * cleared when reopened), one-line report, diverted (a skip is always a diversion). Unknown stepId with a title or
 * diverted.kind "added": inserted after the step where work is (the last non-pending one), else first; `parallel` makes it
 * run alongside the step before it (StepState.parallel; ignored for a known step).
 * Nested routines (ids "s2.s1"): a step reported done or skipped closes its open steps the same way (skipped ones say
 * "with <its title>", from titleOf), then every ancestor of the reported step rolls up from its children.
 * A script step (isScript) the coordinator reports active, done or failed is its own work (via "agent": a fallback or by
 * hand), unless it reports done a step whose script the server ran ok (via "script" stays).
 * Status "pending" lays out a PLANNED step (owner, 2026-11-16): only a new stepId with a title; it is created not started
 * (no startedAt, no report line), after the step where work is and after the planned steps added before it, so a plan
 * reported one step at a time keeps its order. "pending" for an existing step throws.
 * stepId "task": no step changes. Throws for an unknown stepId otherwise.
 * Archived steps (settleArchived): reporting one, or a step under one, open or failed brings its unit back as current work.
 */
export function applyProgress(
  steps: StepState[], input: ProgressInput, at: string, titleOf: (stepId: string) => string | undefined = () => undefined,
  isScript: (stepId: string) => boolean = () => false,
): StepState[] {
  if (input.stepId === TASK_STEP && input.status === "pending") throw new Error(`Status "pending" is for a planned step, not "${TASK_STEP}".`);
  if (input.stepId === TASK_STEP) return steps;
  const report = clip(oneLine(lines(input.bullets, 3, 200).join("; ")), 200) || undefined;
  const diverted = input.diverted?.kind
    ? { kind: input.diverted.kind, reason: clip(oneLine(input.diverted.reason ?? ""), 200) }
    : input.status === "skipped" ? { kind: "skipped" as const, reason: report ?? "" } : undefined;
  const update = (s: StepState): StepState => {
    const next: StepState = { ...s, status: input.status };
    if (input.status === "pending") return diverted ? { ...next, diverted } : next; // planned: not started, nothing to report yet
    if (input.status !== "skipped" && !next.startedAt) next.startedAt = at;
    if (FINISHED.includes(input.status)) next.finishedAt = at;
    else delete next.finishedAt;
    if (report) next.report = report;
    if (diverted) next.diverted = diverted;
    const scriptRanOk = s.via === "script" && s.script?.outcome === "ok" && s.status === "done" && input.status === "done";
    if (input.status !== "skipped" && isScript(s.stepId) && !scriptRanOk) next.via = "agent";
    return next;
  };
  const i = steps.findIndex((s) => s.stepId === input.stepId);
  if (i >= 0 && input.status === "pending")
    throw new Error(`Step "${input.stepId}" already exists: status "pending" only adds a planned step (a new stepId with a title). ` +
      "Report it \"active\" when you start it.");
  if (i >= 0) {
    const out = steps.map((s, j) => (j === i ? update(s) : s));
    const closed = input.status === "done" || input.status === "skipped"
      ? closeBelow(out, input.stepId, input.status, at, `with ${titleOf(input.stepId) ? `"${titleOf(input.stepId)}"` : input.stepId}`) : out;
    return settleArchived(rollUpAncestors(closed, input.stepId, at));
  }
  const title = clip(oneLine(input.title ?? ""), 120);
  if (!title && input.status === "pending") throw new Error(`A planned step (status "pending") needs a title: "${input.stepId}" has none.`);
  if (!title && input.diverted?.kind !== "added")
    throw new Error(`Unknown stepId "${input.stepId}". Valid ids: ${steps.map((s) => s.stepId).join(", ") || "(none)"}, or "${TASK_STEP}" for the whole task. To add a step, pass a new stepId with a title.`);
  const added = update({ stepId: input.stepId, status: "pending", title: title || input.stepId, ...(input.parallel === true ? { parallel: true } : {}) });
  let at_ = -1;
  steps.forEach((s, j) => { if (s.status !== "pending") at_ = j; });
  // a planned step also goes after the planned (added, not started) steps right behind the current work: the plan's order
  if (input.status === "pending") while (steps[at_ + 1]?.status === "pending" && steps[at_ + 1].title !== undefined) at_++;
  return settleArchived(rollUpAncestors([...steps.slice(0, at_ + 1), added, ...steps.slice(at_ + 1)], input.stepId, at));
}

/** The open steps below `id` finish with its status (done also gets a start); skipped ones are diversions with `reason`. */
function closeBelow(steps: StepState[], id: string, status: "done" | "skipped", at: string, reason: string): StepState[] {
  return steps.map((s) => {
    if (!s.stepId.startsWith(`${id}.`) || !OPEN.includes(s.status)) return s;
    const next: StepState = { ...s, status, finishedAt: at };
    if (status === "done") next.startedAt ??= at;
    else next.diverted = { kind: "skipped", reason };
    return next;
  });
}

const MAX_REVISED = 40;
const STARTS: StepStatus[] = ["active", "waiting", "done", "failed"];

/** What the coordinator sends with mcp__dull__revise_steps: the whole step list as it should be from now on. */
export interface ReviseInput {
  steps: { stepId: string; status: StepStatus; title?: string; parallel?: boolean }[];
  reason: string;
  etaMinutes?: number | null;
}

/**
 * The step list after a revise_steps call (owner, 2026-11-25: "clear the irrelevant old steps and reflect what is going on
 * currently"). Pure; throws a fix-it message, nothing changes. The list's order is the new order; steps left out are removed.
 * A listed step keeps its fields with the new status: startedAt on its first start (not pending or skipped), finishedAt set
 * when it finishes (kept if it already had that status) and cleared while open, title renames, parallel sets, a skip
 * without a diversion gets one with the reason. A new stepId needs a title and is a diversion "added". A nested id needs
 * its parent listed before it; listed parents then roll up from their children.
 * Archived steps are not part of it (d-0062): kept as they are, first, in their old order; listing one throws.
 */
export function reviseSteps(steps: StepState[], input: ReviseInput, at: string): StepState[] {
  const archived = steps.filter((s) => s.archivedAt);
  const list = input.steps.map((e) => ({ ...e, stepId: e.stepId.trim() }));
  const reason = clip(oneLine(input.reason ?? ""), 200);
  if (!list.length || list.length > MAX_REVISED)
    throw new Error(`Pass 1 to ${MAX_REVISED} steps (got ${list.length}): every step to keep, in order.`);
  if (!reason) throw new Error("Give a reason: one line on why the steps change.");
  const seen = new Set<string>();
  const out = list.map((e) => {
    if (!e.stepId) throw new Error("Every step needs a stepId.");
    if (e.stepId === TASK_STEP) throw new Error(`"${TASK_STEP}" is the whole task, not a step: list the steps only.`);
    if (seen.has(e.stepId)) throw new Error(`Step "${e.stepId}" is listed twice: list each step once.`);
    if (archived.some((s) => s.stepId === e.stepId))
      throw new Error(`Step "${e.stepId}" is archived (Earlier work): leave it out of revise_steps. To work on it again, report it active with mcp__dull__report_progress.`);
    const parent = parentId(e.stepId);
    if (parent && !seen.has(parent)) throw new Error(`Step "${e.stepId}" is nested under "${parent}": list "${parent}" before it.`);
    seen.add(e.stepId);
    const title = clip(oneLine(e.title ?? ""), 120);
    const old = steps.find((s) => s.stepId === e.stepId);
    if (!old && !title) throw new Error(`New step "${e.stepId}" needs a title.`);
    const next: StepState = old ? { ...old, status: e.status } : { stepId: e.stepId, status: e.status, title, diverted: { kind: "added", reason } };
    if (STARTS.includes(e.status)) next.startedAt ??= at;
    if (!FINISHED.includes(e.status)) delete next.finishedAt;
    else if (old?.status !== e.status || !old.finishedAt) next.finishedAt = at;
    if (title) next.title = title;
    if (e.parallel !== undefined) next.parallel = e.parallel;
    if (e.status === "skipped" && !next.diverted) next.diverted = { kind: "skipped", reason };
    return next;
  });
  return list.reduce((acc, e) => (parentId(e.stepId) ? rollUpAncestors(acc, e.stepId, at) : acc), [...archived, ...out]);
}

/** Each step's top-level step: its farthest ancestor in the list (itself when its parent isn't listed). Its unit = it + every step under it. */
function unitTops(steps: StepState[]): Map<string, string> {
  const ids = new Set(steps.map((s) => s.stepId));
  const top = (id: string): string => { const p = parentId(id); return p && ids.has(p) ? top(p) : id; };
  return new Map(steps.map((s) => [s.stepId, top(s.stepId)]));
}

/**
 * Earlier work (owner, 2026-11-25, d-0062: hide the old finished steps so he sees only the current work): archive finished
 * units, archivedAt = at on every member; nothing is removed or moved. Pure; throws a fix-it message, nothing changes.
 * No stepIds: every current unit that is all done or skipped. stepIds: top-level, current, all done or skipped (a failed
 * step stays visible: it sends the task to review). Returns the top-level ids archived.
 */
export function archiveSteps(steps: StepState[], input: { stepIds?: string[] }, at: string): { steps: StepState[]; archived: string[] } {
  const tops = unitTops(steps);
  const members = (top: string) => steps.filter((s) => tops.get(s.stepId) === top);
  const currentTops = steps.filter((s) => tops.get(s.stepId) === s.stepId && !s.archivedAt);
  const open = (top: string) => members(top).find((s) => !DONE.includes(s.status));
  const ids = [...new Set((input.stepIds ?? []).map((id) => id.trim()))];
  let archived: string[];
  if (!ids.length) {
    archived = currentTops.filter((s) => !open(s.stepId)).map((s) => s.stepId);
    if (!archived.length)
      throw new Error("No finished steps to archive: a step (with every step under it) must be done or skipped, and not archived yet.");
  } else {
    for (const id of ids) {
      const s = steps.find((x) => x.stepId === id);
      if (!s) throw new Error(`Unknown stepId "${id}". Current top-level steps: ${currentTops.map((x) => x.stepId).join(", ") || "(none)"}.`);
      const top = tops.get(id)!;
      if (top !== id) throw new Error(`Step "${id}" is nested: archive its parent "${top}" (with every step under it).`);
      if (s.archivedAt) throw new Error(`Step "${id}" is already archived (Earlier work).`);
      const o = open(id);
      if (o) throw new Error(`Step "${id}" can't be archived: only done or skipped steps can (${o.stepId} is ${o.status}).`);
    }
    archived = ids;
  }
  const chosen = new Set(archived);
  return { steps: steps.map((s) => (chosen.has(tops.get(s.stepId)!) ? { ...s, archivedAt: at } : s)), archived };
}

/**
 * The archive invariant (d-0062), after every step change. Pure. A unit whose top-level step is archived stays archived
 * while every member is done or skipped (each member carries the top's archivedAt); otherwise it is current work again
 * (archivedAt cleared on every member). A step under a current top-level step has no archivedAt.
 */
export function settleArchived(steps: StepState[]): StepState[] {
  const tops = unitTops(steps);
  const byId = new Map(steps.map((s) => [s.stepId, s]));
  const finished = new Map<string, boolean>();
  for (const s of steps) {
    const top = tops.get(s.stepId)!;
    finished.set(top, (finished.get(top) ?? true) && DONE.includes(s.status));
  }
  return steps.map((s) => {
    const top = tops.get(s.stepId)!;
    const want = finished.get(top) ? byId.get(top)!.archivedAt : undefined;
    if (s.archivedAt === want) return s;
    const next = { ...s };
    if (want) next.archivedAt = want;
    else delete next.archivedAt;
    return next;
  });
}

/** Append a report to the task (oldest first, capped), log it as a TaskEvent and emit the `report` SSE. */
export function recordReport(taskId: string, report: MilestoneReport, mutate?: (t: Task) => void): Task {
  const t = updateTask(taskId, (x) => {
    mutate?.(x);
    x.reports.push(report);
    if (x.reports.length > MAX_REPORTS) x.reports.splice(0, x.reports.length - MAX_REPORTS);
  });
  addEvent(taskId, { kind: "report", report });
  broadcast("report", { taskId, report });
  touchBriefFromReport(coordinatorId(taskId), t, report); // the coordinator's brief: Now follows the latest milestone
  if (report.source !== "log") void notify("milestone", t, report.bullets.join("; ")); // Pushover; off by default
  return t;
}

/**
 * The coordinator's report_progress call: steps, ETA and the report in one task update. Throws (nothing recorded) on an
 * unknown step, a "task done" while steps are still open, and with integrations on (ons: integrationsOn at the session's
 * open) on a "task done" without a required usage report or a step report whose fleet evidence is refused (fleetRefusal).
 */
export function reportProgress(taskId: string, input: ProgressInput, at: string, opts: { ons?: readonly OnIntegration[] } = {}): MilestoneReport {
  const t = getTask(taskId);
  const ons = opts.ons ?? [];
  const refusal = prematureTaskDone(t, input) ?? reportFirst(input, ons, t.integrationReports) ?? fleetRefusal(t, input, ons);
  if (refusal) throw new Error(refusal);
  const applied = applyProgress(t.steps, input, at, (id) => stepTitle(t, id), (id) => !!(t.routine && findStep(t.routine.steps, id)?.script));
  const steps = withFleet(applied, input, t.fleet, ons.length > 0);
  const report = toReport(input, at);
  if (input.status === "pending") {
    // a planned step: the step list (and ETA) change, but it is no milestone: no feed report, notification or brief update
    updateTask(taskId, (x) => { x.steps = steps; x.etaAt = report.etaAt; });
    addEvent(taskId, { kind: "step", stepId: input.stepId, status: "pending", note: "planned" });
    return report;
  }
  recordReport(taskId, report, (t) => { t.steps = steps; t.etaAt = report.etaAt; });
  return report;
}

/**
 * The coordinator's revise_steps call: the new step list (reviseSteps), the ETA when given, the refresh request answered, a system row.
 * With integrations on, a step it newly finishes as done passes fleetRefusal first (revise_steps carries no evidence).
 */
export function reviseTaskSteps(taskId: string, input: ReviseInput, at: string, opts: { ons?: readonly OnIntegration[] } = {}): Task {
  const before = getTask(taskId);
  const steps = reviseSteps(before.steps, input, at);
  for (const s of steps) {
    const was = before.steps.find((o) => o.stepId === s.stepId)?.status ?? "pending";
    if (s.status !== "done" || was === "done") continue;
    const view = { ...before, steps: steps.map((x) => (x === s ? { ...x, status: was } : x)) };
    const refusal = fleetRefusal(view, { stepId: s.stepId, status: "done", bullets: [], etaMinutes: null }, opts.ons ?? []);
    if (refusal) throw new Error(`${refusal} revise_steps takes no evidence: report ${s.stepId} done with mcp__dull__report_progress first, then call revise_steps again.`);
  }
  const t = updateTask(taskId, (x) => {
    x.steps = steps;
    if (input.etaMinutes !== undefined) x.etaAt = etaFrom(at, input.etaMinutes);
    delete x.stepsRefresh;
  });
  addEvent(taskId, { kind: "system", text: `Steps updated: ${clip(oneLine(input.reason), 200)}` });
  return t;
}

/** The coordinator's archive_steps call (archiveSteps): the steps, the ETA when given (current work only), a system row. */
export function archiveTaskSteps(taskId: string, input: { stepIds?: string[]; etaMinutes?: number | null }, at: string): Task {
  const { steps, archived } = archiveSteps(getTask(taskId).steps, input, at);
  const t = updateTask(taskId, (x) => {
    x.steps = steps;
    if (input.etaMinutes !== undefined) x.etaAt = etaFrom(at, input.etaMinutes);
  });
  const n = archived.length;
  addEvent(taskId, { kind: "system", text: `Archived ${n} finished step${n === 1 ? "" : "s"} (Earlier work)` });
  return t;
}

/** The step a summary is about: the active one (the deepest, in a nested routine), else the last one touched, else the whole task. */
export function currentStep(t: Task): { stepId: string; status: StepStatus } {
  const s = currentState(t.steps) ?? t.steps.findLast((x) => x.status !== "pending");
  if (s) return { stepId: s.stepId, status: s.status };
  const status: StepStatus = t.status === "running" ? "active" : t.status === "waiting" ? "waiting" : t.status === "failed" ? "failed"
    : t.status === "review" || t.status === "done" ? "done" : "pending";
  return { stepId: TASK_STEP, status };
}
