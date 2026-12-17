// Runs Claude agents for tasks: one streaming-input query() per live task, approvals/questions bridged to the phone.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID, type UUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import {
  query, tool, createSdkMcpServer,
  type Options, type SDKMessage, type SDKUserMessage, type PermissionResult, type PermissionUpdate, type CanUseTool, type HookCallback,
  type AgentDefinition, type SdkMcpToolDefinition, type SDKRateLimitInfo, type SDKResultMessage,
} from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import type {
  PendingRequest, RespondBody, Task, RoutineChangeSuggestion, RoutineStep, Settings, ModelChoice, TaskEventEnvelope,
  PermissionChoice, ScriptRun, TaskStatus, TaskWorktree, QuestionAnswer, TaskLimitWait, WithdrawResult, Machine,
  Project, TaskMigration, Attachment, CommandApproval, TaskEvent, TaskRoutine,
} from "../../shared/types.ts";
import { db, getProject, getTask, saveTask, updateTask, deleteTask, addEvent, readEvents, recordLoginRateLimit, saveRoutine, onTaskSaved, FINISHED_STATUSES, preDullMigration, notesDir, agentGuard, setUsage, draftTask, readEventsWith, onLimitsChanged } from "./store.ts";
import {
  coordinatorId, subAgentId, subAgentModel, subAgentUpdate, getAgent, putAgent, syncTask, settleSubAgents, syncAll, nowText, withPending, subAgentsBusy, setContext,
  type TaskMessage,
} from "./agents.ts";
import { broadcast } from "./bus.ts";
import { now, newId, clip, oneLine, summarizeTool, resultText, badRequest, HttpError, answerInput, LOCAL_NAME, LOCAL_NAME_LOWER } from "./util.ts";
import { RENAMED_TOOLS } from "./legacy.ts";
import { capsForProject } from "./capabilities.ts";
import { saveCustomRoutine, selfTask } from "./routines.ts";
import { pickRoutine, picksRoutine, resolveForRun } from "./taskRoutine.ts";
import {
  afterBroken, afterDone, blockedOnOwner, blockerFor, dullCheckoutHolder, holdsDullQueue, isActive, nextQueued, pausedByOwner, queuedDetail, type PlanGate,
  type Blocker, type RunKind,
} from "./queue.ts";
import { folderMachines, folderOn, taskFolder, taskMachine } from "../../shared/folders.ts";
import { afterProjectPrefix, claudeProjectUrl, findProject, withProjectPrefix } from "../../shared/projects.ts";
import { coordinatorClaudeLink, updateProject } from "./projects.ts";
import { taskRef } from "../../shared/taskRef.ts";
import { createWorktree, gitToplevel, removeWorktree, worktreeSafety } from "./worktree.ts";
import {
  cleanupLine, movedNote, MOVING_DENIAL, movingResult, notEndedRow, removedNote, removedNoteDue, removesItself, removingResult, sessionBusy,
  settleAction, settleDelay, settleRetryMs, settles, stopTrigger, type CleanupTrigger,
} from "./cleanup.ts";
import { recordGuardBlock } from "./guardBlocks.ts";
import {
  draftFrom, extensions, extStopped, recheck as recheckExt, type ServerExtension, type SessionPlan, type SessionRef, type ToolCall,
} from "./extensions.ts";
import type { StoppedWork } from "./sessionNotes.ts";
import { baseEnv, loginName } from "./claudeLogin.ts";
import {
  archiveTaskSteps, fleetNudge, holdsForBackground, KEPT_LOCAL, missingReports, recordReport, reportGate, reportProgress, reviseTaskSteps,
  sendBackText, sentBackRow, TASK_STEP, type OnIntegration, turnEndStatus, waitsOnOwner, waitText, type BackgroundTask, type TurnEnd,
} from "./progress.ts";
import { archivedTops, stepStateLines } from "./steps.ts";
import { coordinatorTurnEnded, finishKind, ownerActed, schedulePush } from "./attention.ts";
import {
  briefTool, briefUpdatedSince, BRIEF_RULE, confirmHandoffTool, continuationNote, NOT_UPDATED, otherTasksNote, parseBrief, readBrief, recentChat,
  rewriteBrief, stateSnapshot, updateBrief, wakeNote,
} from "./briefs.ts";
import { bumpUnread, ownerMessage, parseAgentId, DULL_AGENT, WOKE_UP } from "./messages.ts";
import {
  addAsk, agentTools, AGENTS_RULE, awaitedBy, clearAsks, agentName, registerDeliverer, sendAgentMessage, TASK_REF_RULE,
} from "./agentMessages.ts";
import {
  contextMax, contextOf, contextUsed, continuesAfterHandoff, DEFAULT_CONTEXT_MAX, freshOnWake, handedOverRow, handoffDue, handoffNotice, handoffOffNote, handoffOffRow,
  handoffRequest, handoffWaitedFor, kTokens, postponedRow, resetRow, thresholdReached,
  compactEnv, COMPACTED_NOTE, inNotes, namedNotesSection, notesRule, type NotesEntry, remoteNotesDir, subAgentAsk, subAgentAskDue, subAgentAskLevel, subAgentAskRow, subAgentCompactedRow, teamRules,
  migratingAsk, migratingAskRow, TRAVEL_RULE,
} from "./context.ts";
import { costStep } from "./cost.ts";
import { checkToolCall } from "../../scripts/creds-guard.mjs";
import {
  addRestartRequest, answeredCardNote, bootWake, cardsAfterBoot, checkoutMoving, declinedCardNote, dropRestartRequests, keepsFleetWait, openCardsNote, pullInProgress, restartPending,
  restartRequests, restartStatusText, heldForRestart, subAsker, takeRestartNote, typeCheck,
} from "./restart.ts";
import { isSelfProject } from "./seed.ts";
import { findStep, flatSteps, type FlatStep } from "../../shared/routineTree.ts";
import {
  autopilotDoneBullets, autopilotFrom, autopilotNote, BEFORE_STEP, chainResult, outcomeText, runBefore, runChain, runLines, scriptsBusy, stopScripts,
  type ScriptResult,
} from "./scripts.ts";
import { buildFailure, buildLead, startAfterError } from "./builds.ts";
import { isScriptOnly, usualBuildMs } from "../../shared/params.ts";
import { notify } from "./notify.ts";
import { isFinal, staleFleetWaits, startCheck, withCheckFact } from "./integrations/jobs.ts";
import { lostPrLinks } from "./prs.ts";
import { relatedForNewCard, shareAnswer } from "./decisions.ts";
import { dropStaleAsks, infoOf, labelOf, refresh as refreshIntegration, waitsLive } from "./integrations/runner.ts";
import { activeIntegrations, getIntegration, integrations as allIntegrations, integrationTool, type Integration } from "./integrations/registry.ts";
import { blockedDenial, fleetStepRule, integrationSection, subAgentDenial } from "./integrations/prompt.ts";
import { splitAwait, toolMatches } from "./integrations/manifest.ts";
import { nothingDone, routineTools, type CommandGate } from "./routineTools.ts";
import { cardSlots, commandCard, MAX_OPEN_CARDS, reviewCommands } from "./commandReview.ts";
import { addToolRequest, dropToolRequest, requestMessage } from "./toolChanges.ts";
import { LIMITS_MIN_RUNNER, LOCAL_MACHINE, PROJECTS_WRITE_ASK, projectsReads, projectsWrites } from "../../shared/runner.ts";
import {
  isLimitHit, limitResumeNote, limitRow, limitUntil, limitWindow, machineLimitClears, machineOutPushText, machineWait, outUntil, planOutPushText,
  RESUME_NOW_ROW, turnLimit, type LimitInfo, type TurnLimit,
} from "./planLimit.ts";
import { loginLimit, machineCheckEvery, machineRequestWent, onMachineCheck, resumeMachine } from "./limitCheck.ts";
import {
  findMachine, isMac, listMachines, machineGate, machineName, onMachineOffline, onMachineOnline, onMachineRemoved, runnerAtLeast, setMachineLimit,
} from "./machines.ts";
import { RemoteQuery, type AgentQuery } from "./remoteQuery.ts";
import { resultTook } from "./reviewRuns.ts";
import { applyLifecycle, cancelInOrder, lifecycleOf, queuedView, sameQueued, settleWithdraw, withdrawnText, withdrawPlan, type OwnerRow } from "./queuedInputs.ts";
import { offlineAction, offlineNote, offlineRow } from "./offline.ts";
import { filesWhere, mergeAttachments, taskFilesSection, UPLOADS_DIR, userRow, withAttachments, type UserRow } from "./uploads.ts";
import { credsFolders, withCredsDir } from "./credsFolders.ts";
import { approvalRoots, askRuleMatched, autoApproves } from "./autoApprove.ts";
import {
  cancelledRow, cancelNote, confirmedRow, decide, FINISHED_ROW, INTERRUPTED_ROW, isMigratedNote, isPatient, MIGRATION_LEAD, migratedNote, migratedRow,
  migratingDenial, migrationFor, migrationTimings, requestedRow, requestText, scheduledRow, stayNote, STEPPED_IN_ROW, waitingRow,
  type LandHow, type MigrationAction, type MigrationDelta, type MigrationEvent, type MigrationView,
} from "./migration.ts";
import {
  foreignPaths, guardSkipGlobs, hitKey, hitLine, mapRoot, parseRepoProbe, portabilityNudge, repoProbeScript, unpushedRefusal,
} from "./portable.ts";
import { checkResult, runProbe } from "./probe.ts";
import { carrying, notesDelta, onCarried, sendNotesBeforeOpen, startCarry } from "./notesCarry.ts";
import { cleanAtTaskEnd, cleanWorktreesTool, leftoverNudgeFor } from "./worktreeSweep.ts";
import { isAncestorSync, landedState, liveHead, mainBlocker, pullsOff, REPO_ROOT } from "./autoPull.ts";
import { repoWorker, workerLabel } from "./projectPull.ts";
import { PAGE_TOOLS, mcpServersKey, noteMcpServers, seenMcpServers, subAgentMcpDenials } from "./subAgentMcp.ts";
import {
  coverReply, dropMessage, envelopeSeqs, openMessage, replyGaveUpRow, replyPlan, replyResult, replySendBackText, replySentBackRow,
  SILENT_TURN_REMINDER, type OpenMessage, type OwnerMsg,
} from "./ownerReplies.ts";

// ---------- push-based prompt stream ----------
export function inputQueue() {
  const items: SDKUserMessage[] = [];
  let wake: (() => void) | null = null;
  let closed = false;
  return {
    /** uuid: echoed back on the result of the turn that consumes it (user_message_uuids). */
    push(text: string, uuid?: UUID) { items.push({ type: "user", message: { role: "user", content: text }, parent_tool_use_id: null, ...(uuid ? { uuid } : {}) }); wake?.(); },
    close() { closed = true; wake?.(); },
    get closed() { return closed; },
    async *[Symbol.asyncIterator]() {
      while (true) {
        if (items.length) { yield items.shift()!; continue; }
        if (closed) return;
        await new Promise<void>((r) => (wake = r));
        wake = null;
      }
    },
  };
}

type Resolver = { resolve: (r: PermissionResult) => void; input: Record<string, unknown>; suggestions: PermissionUpdate[]; kind: PendingRequest["kind"]; toolUseId?: string };
interface Live {
  taskId: string;
  /** The SDK's query() on this PC, or a RemoteQuery on a paired machine (runQuery). */
  q: AgentQuery;
  /** Runs on a paired machine (its plan usage isn't this PC's). */
  remote: boolean;
  /** Each extension's SessionPlan.data, by id (SessionRef.data). */
  ext: Record<string, unknown>;
  /** SessionPlan.loginKey: the login it runs on in what the core keeps per login (mcpServersKey); null = the machine's. */
  loginKey: string | null;
  input: ReturnType<typeof inputQueue>;
  resolvers: Map<string, Resolver>;
  hiddenToolIds: Set<string>;
  stopRequested: boolean;
  /** The last result was an error/interrupt, so the SDK will throw at stream end; that throw is expected. */
  lastResultWasError: boolean;
  idleTimer: NodeJS.Timeout | null;
  /** The project's session env changed since this process started (its linked claude.ai Project, d-0172): close at the next idle moment. */
  envStale?: boolean;
  announced: boolean;
  /** Agent tool calls of this session: tool_use id -> input (model/effort for the sub-agent it spawns). */
  agentCalls: Map<string, Record<string, unknown>>;
  /** Agent tool_use id -> the sub-agent's AgentInfo id (its messages carry that id as parent_tool_use_id). */
  subByToolUse: Map<string, string>;
  /** Sub-agent AgentInfo id -> its latest context size and the soft asks sent (context.ts subAgentAskLevel). */
  subCtx: Map<string, { used: number; asked: number }>;
  /** Sub-agents (AgentInfo ids) asked to save their notes for a migration's handover (subAgentHooks; once each). */
  migrationAsked: Set<string>;
  /** "Now" row throttle: the value still to write (null = clear; undefined = nothing pending). */
  nextNow: Task["now"] | null | undefined;
  nowTimer: NodeJS.Timeout | null;
  /** The coordinator's own turn is in progress (a message was sent and its result hasn't come yet). */
  turnActive: boolean;
  /** SDK task ids of background sub-agents still running (background_tasks_changed: a level signal, replace semantics). */
  background: Set<string>;
  /** Every non-ambient background task of the session, sub-agents' shells and Monitors too (same message): holdsForBackground. */
  bgTasks: BackgroundTask[];
  /** settleSoon's grace timer: a background change settles the turn's end only after BG_SETTLE_MS. */
  bgSettle: NodeJS.Timeout | null;
  /** The session's model id (init), its context window (from a result's modelUsage) and the latest context size. */
  model?: string;
  ctxMax?: number;
  ctxUsed?: number;
  /**
   * A context handoff request is out (Settings.contextReset); answer = the agent's confirm_handoff. ride = asked at a
   * milestone, on report_progress's result inside the coordinator's turn (handoffAtMilestone): housekeeping only once confirmed.
   */
  handoff: { kind: "threshold" | "idle"; used: number; status: Task["status"]; at: number; ride?: boolean; answer?: { ready: boolean; note?: string } } | null;
  /** Once per session each: a milestone handoff was asked; the note that sub-agents block a due handoff was sent. */
  handoffRode: boolean;
  handoffNoticed: boolean;
  /** Messages that arrived during a handoff turn: they go to the fresh session (or back into this one if postponed). */
  held: string[];
  /** Started by a context reset, and the context size of its first response (no second reset if it began above the threshold). */
  fresh: boolean;
  firstUsed?: number;
  /** The coordinator logged a text row this turn (one Messages unread per turn at most: attention.ts turnUnread). */
  said: boolean;
  /** The coordinator's text since its last (visible) tool call this turn: a question's context (PendingRequest.context). */
  leadIn: string[];
  /** AskUserQuestion tool_use id -> its lead-in, for the question's canUseTool (the message may arrive before or after it). */
  askContexts: Map<string, string>;
  /** The shell's folder at each agent's latest Bash call ("" = the coordinator), from the guard hook: selfApproves. */
  shellCwds: Map<string, string>;
  /** The permission mode at each agent's latest tool call ("" = the coordinator), from the guard hook: selfApproves. */
  permModes: Map<string, string>;
  /**
   * The handover of a migration (Task.migration, docs/MACHINES.md §11) in this session: the request reached it (at
   * deliveredAt), as its own turn, or the app interrupted its turn and waits for that result. null = nothing asked here.
   */
  migration: { delivered: boolean; deliveredAt?: number; ownTurn: boolean; interrupting: boolean; uuid?: UUID } | null;
  /** What the coordinator's current turn saw of a plan limit (planLimit.ts turnLimit); reset at each result. */
  limit: TurnLimit | null;
  /**
   * integrationsOn at the open: the session has their tools, report_progress takes fleet evidence, and its task can't end
   * done or review without the reports they require.
   */
  integrations: OnIntegration[];
  /** This session was sent back once to file a usage report (progress.ts reportGate). */
  reportSentBack: boolean;
  /**
   * What went into this session's input that no result has answered yet (a result echoes the uuids its turn consumed:
   * user_message_uuids). text null = housekeeping (the opening message, a handover or handoff request): never carried on.
   * A move (land) carries the rest to the next session. owner: the owner's row of a message pushed while a turn ran or
   * others waited; queued: the CLI says it waits in its queue (Task.queuedInputs); withdrawing, cancelled: queuedInputs.ts.
   * seqs: the owner messages its envelopes carry. echoed: a result whose model never ran (num_turns 0) took it, so it waits
   * for the next result that ran, which takes it whether it echoes it again or not (reviewRuns.ts resultTook, d-0161).
   */
  inputs: {
    uuid: UUID; text: string | null; owner?: OwnerRow; queued?: boolean; withdrawing?: boolean; cancelled?: boolean; seqs?: number[]; echoed?: boolean;
  }[];
  /** The session's init advertised msg_lifecycle_v1 (command_lifecycle frames): only then a message shows Queued. */
  lifecycle: boolean;
  /** Owner rows the agent took in this session: withdrawing one answers "Already delivered" (409), not 404. */
  taken: Set<number>;
  /**
   * Owner messages (Task.unanswered seqs) the agent has taken in: the ones open at the open that its first message doesn't
   * carry (earlier sessions), then each result's inputs' envelopes (Live.inputs seqs). Only these are sent back unanswered.
   */
  tookIn: Set<number>;
  /** Owner messages given a partial reply in this session: not sent back while the turn's end still holds for work. */
  acked: Set<number>;
  /** The owner's Send now interrupted the turn (sendNow): its result is quiet and the task keeps running. Reset at each result. */
  diverting: boolean;
  /** new_worktree made one this turn: the session moves into it when the turn ends (guardHook refuses other tools until then). */
  moveTo?: TaskWorktree;
  /** remove_worktree found it safe: the worktree goes when a turn ends with the task no longer working. */
  removeAtEnd?: boolean;
  /** Opened with `resume` (the task's session id): its first result may carry the session's earlier total over (cost.ts costStep). */
  resumed: boolean;
  /** This process's last result total_cost_usd (null before its first result): later results add only the rise. */
  costSeen: number | null;
  /** Resolves when the session's stream has ended (consume's finally). */
  ended: Promise<void>;
  markEnded: () => void;
}
const live = new Map<string, Live>();
/** Tasks whose coordinator the owner messaged since its last turn end (message, Messages, relay, ask for summary). */
const ownerAsked = new Set<string>();
/** Tasks in autopilot or making their worktree (no session yet), with the messages that arrived meanwhile (for the session it opens). */
const autopilots = new Map<string, string[]>();
/** Tasks whose worktree is being removed, or whose session moves into a new one, with the messages that arrived meanwhile (delivered after). */
const cleaning = new Map<string, string[]>();
/** A session, autopilot or a script holds the task (delete stops it first). */
export const isLive = (taskId: string) => live.has(taskId) || autopilots.has(taskId) || scriptsBusy(taskId);
onTaskSaved((t) => syncTask(t, live.has(t.id)));

// ---------- prompts ----------
const REPORTING = [
  "- Report every milestone with mcp__dull__report_progress, so the user can follow on their phone without reading the transcript: " +
  "when you start a step (status \"active\"), when you finish it (\"done\", \"skipped\" or \"failed\"), when you are blocked on the user (\"waiting\"), and whenever you divert. " +
  "Each report: 1-3 short bullets, etaMinutes = your honest estimate of minutes until the whole task is finished (0 when done), risks if any.",
];
/** Queued to the coordinator by POST /api/tasks/:id/summary { mode: "ask" }. */
const SUMMARY_REQUEST =
  "The user asked for a fresh summary. At the next natural break (finish the action you're in first), call mcp__dull__report_progress " +
  `for the current step (or stepId "${TASK_STEP}") with up to 3 short bullets on where the whole task stands, your ETA and any risks. ` +
  "Then carry on where you were; if the task was already finished, just report and stop.";
/** Queued to the coordinator by POST /api/tasks/:id/steps/refresh. */
const STEPS_REQUEST =
  "The user asked you to refresh the task's steps. At the next natural break (finish the action you're in first), call " +
  "mcp__dull__revise_steps with the full step list as it should be from now on: keep finished steps that did real work, drop steps " +
  "that no longer apply (pending steps you won't do, stale or duplicate ones), mark what you are doing now active, and list what is " +
  "still ahead in order (a new step needs a new stepId and a title). If some finished steps belong to an earlier round of work " +
  "(before a follow-up), archive those first with mcp__dull__archive_steps, naming their stepIds: they fold into one Earlier work " +
  "row. Then carry on where you were; if nothing was running, update the steps and end your turn.";
const REVISE_RULE =
  "- When the user asks to refresh the steps, or the plan no longer fits the step list, call mcp__dull__revise_steps with the full list as it should be now.";
const ARCHIVE_RULE =
  "- When a follow-up starts new work on a task whose earlier steps are finished, call mcp__dull__archive_steps first: they fold into " +
  "one \"Earlier work\" row (kept, not deleted) and the counters show only the current work.";

/**
 * Self-improvement (docs/NESTED.md §3; owner, 2026-11-14: agent changes apply at once): a retro before the finish rule,
 * for tasks with a routine. It replaced suggest_routine_change in the prompt (the tool stays for older sessions).
 */
const RETRO_RULE =
  "- Before you finish, a short retro (a few minutes at most): steps you did with deterministic commands that worked → make them " +
  "script steps (the exact commands); steps that repeat another routine in the library (list_routines) → nest it (`use`); wrong, " +
  "missing or redundant steps → fix them; independent steps that could run at the same time → mark them parallel (flags.parallel on " +
  "the later ones). Save with mcp__dull__save_routine (the full step list and a one-line note). Changes " +
  "apply at once to future tasks, so keep scripts small, idempotent and safe to run unattended (no secrets, nothing destructive " +
  "outside the project). Skip it when nothing is worth changing.";

/** Tags on routines and tools (owner, 2026-11-14): read before changing a routine, kept accurate. */
const TAGS_RULE =
  "- Routines and tools carry tags naming the projects and specializations they're tied to (none = general-purpose). Read them " +
  "(list_routines, list_tools) before changing a routine: one tied to other projects or a specialization this task doesn't share → " +
  "nest it or make a new routine rather than bend it. Keep tags accurate: save_routine { tags } (the full set), set_tool_tags. A CLI you rely on " +
  "that list_tools lacks: register it with add_tool. A tool to delete, or whose description, usage or command is wrong: " +
  "request_tool_change (the owner decides through the Dull agent).";

/** Auto (owner, 2026-12-07; d-0134): a task started without a routine (taskRoutine.ts picksRoutine) picks its own. */
const AUTO_SECTION = [
  "## Routine: Auto",
  "No routine was picked for this task, so pick it yourself: after a first look at the task, read the library " +
  "(mcp__dull__list_routines; mcp__dull__get_routine for a close candidate) and adopt the one that fits with " +
  "mcp__dull__pick_routine { routineId }. Its steps, guidelines and how-to-work rules come back in the result: follow them as if " +
  "the task had started with it. None fits: work free-form by the rules below. A question, a one-line answer or a tiny change " +
  "needs no routine: skip picking.",
];

/** fleet: an integration is on for the task (integrationsOn); without one a step's fleet flag shows nothing. */
const stepFlagsText = (s: RoutineStep, fleet: boolean) =>
  `${s.flags?.askBeforeContinuing ? " [ask before continuing]" : ""}${s.flags?.subAgent ? ` [sub-agent: ${s.flags.subAgent}]` : ""}` +
  `${fleet && s.flags?.fleet ? " [fleet]" : ""}`;

/**
 * One step of the resolved tree for the prompt: "2.1. Title (stepId: s2.s1)", indented 3 spaces per level, with its flags
 * and detail ("2a. …" [parallel] for a member of a parallel group). A nested routine's step ends with the routine + version
 * its steps come from; a script step shows its command.
 */
function stepText({ step: s, depth, number, group }: FlatStep, fleet: boolean): string {
  const pad = "   ".repeat(depth);
  const nested = s.use && s.steps ? ` — nested routine "${s.use.name ?? s.use.routineId}" v${s.use.version}:` : "";
  const lines = [`${pad}${number}. ${s.title} (stepId: ${s.id})${group ? " [parallel]" : ""}${s.script ? " [script]" : ""}${stepFlagsText(s, fleet)}${nested}`];
  if (s.detail) lines.push(`${pad}   ${s.detail}`);
  if (s.script) {
    const shell = s.script.shell ?? "bash";
    const head = `${pad}   Script (${[shell, s.script.cwd && `in ${s.script.cwd}`, s.script.timeoutSec && `timeout ${s.script.timeoutSec}s`].filter(Boolean).join(", ")})`;
    const fence = "```";
    if (!s.script.run.includes("\n")) lines.push(`${head}: \`${s.script.run}\``);
    else lines.push(`${head}:`, ...[fence + shell, ...s.script.run.split("\n"), fence].map((l) => `${pad}   ${l}`));
  }
  return lines.join("\n");
}

const LAND_PR = path.resolve(import.meta.dirname, "../../scripts/land-pr.mts");
/** How a worktree task lands its branch: scripts/land-pr.mts only where this copy of Dull has it (the public copy doesn't). */
const landHow = () =>
  fs.existsSync(LAND_PR)
    ? "land your branch with scripts/land-pr.mts from this worktree"
    : "push your branch, open a pull request with gh from this worktree and get it merged with a merge commit (a squash leaves your commit off main)";
/** The Working folder line of a Dull task in its own worktree (owner, 2026-12-02: Dull tasks the owner starts run in parallel;
 *  2026-12-14, d-0174: request_restart once merged, woken to verify once the server runs the merged change). */
const dullWorktreeLine = () =>
  "Dull's live server runs from its main checkout, not from this worktree, and another Dull task may be working there: leave " +
  "the main checkout alone. Install dependencies here first (`bun install` in server/, web/ and runner/; never link node_modules " +
  "from the main checkout). Your server changes go live only once merged into main (`bun run build` only builds this " +
  `worktree's copy): ${landHow()}, then call request_restart; you are woken to verify once the server runs the merged change.`;

/**
 * The routine part of a coordinator's prompt: the routine, its steps and guidelines, and its How to work rules. systemAppend
 * and pick_routine's result (Auto, d-0134) both use it, so they never drift. scriptsByHand: the session opened without the
 * routine, so it has no run_script and the coordinator runs script steps' commands itself.
 */
function routineSection(r: TaskRoutine, ons: readonly Pick<Integration, "prefix">[], scriptsByHand = false): string[] {
  const fleet = ons.length > 0;
  const flat = flatSteps(r.steps);
  const nested = flat.filter((f) => f.step.use && f.step.steps);
  // Each nested routine's own guidelines, once per routine, after the routine's.
  const nestedGuidelines = nested
    .filter((f, i) => f.step.use!.guidelines && nested.findIndex((g) => g.step.use!.routineId === f.step.use!.routineId) === i)
    .map(({ step: s }) => `### Guidelines of nested routine "${s.use!.name ?? s.use!.routineId}"\n${s.use!.guidelines}`);
  const tags = r.routineId ? db.routines.find((x) => x.id === r.routineId)?.tags ?? [] : [];
  return [
    `## Routine: ${r.name}${r.baseVersion ? ` (v${r.baseVersion}${r.modified ? ", adjusted for this task" : ""})` : ""}`,
    tags.length ? `Tags: ${tags.join(", ")}` : "",
    r.whenToUse ? `When to use: ${r.whenToUse}` : "",
    "### Steps",
    flat.map((f) => stepText(f, fleet)).join("\n"),
    r.guidelines.trim() ? `### Guidelines\n${r.guidelines.trim()}` : "",
    ...nestedGuidelines,
    "## How to work",
    "- Work through the routine steps in order. Every step ends reported done, skipped (with the diverted reason) or failed; " +
    "a step you merged into another is still reported (done, or skipped with the reason).",
    ...REPORTING,
    REVISE_RULE,
    ARCHIVE_RULE,
    "- The routine is a guide, not a cage: skip a step that doesn't fit this task, and do necessary work even if no step covers it. " +
    "Whenever you divert from the routine, say so in that step's report with diverted { kind, reason }: \"skipped\" (status skipped), " +
    "\"changed\" (you do the step differently), or \"added\" (work no step covers: a new stepId like \"x1\" with a title).",
    ...(nested.length
      ? ["- A step that holds a nested routine (its steps are numbered under it) is done when its steps are: report the nested steps by their own ids " +
        `(e.g. ${nested[0].step.steps?.[0]?.id ?? "s2.s1"}); reporting the nested step itself done or skipped closes its open steps.`] : []),
    ...(flat.some((f) => f.group)
      ? ["- [parallel]: steps with the same number and letters (2a, 2b…) run in parallel: start them together — hand each to its own " +
        "sub-agent with the Agent tool and run_in_background: true (its [sub-agent: X] flag, else the fitting team member), " +
        (scriptsByHand ? "or run a script step's command yourself" : "or call run_script for a script step (one call runs every script step of the group at once)") +
        " — report each one active when it starts " +
        "and done / failed on its own, review each result, and start the next number only when every step of the group is finished. " +
        "[ask before continuing] on a member = ask once the whole group is finished."] : []),
    ...(!flat.some((f) => f.step.script) ? []
      : scriptsByHand
      ? ["- [script]: mcp__dull__run_script isn't in this session's tools (a later session gets it: then call it with the stepId and the " +
        "server runs the step). Until then, run a script step's command yourself as shown (shell, folder, timeout) and report the step " +
        "like any other; when it fails, do the step from its instructions (fallback)."]
      : ["- [script]: when you reach a script step, call mcp__dull__run_script with its stepId — the server runs it (and the script steps " +
        "right after it, until the next agent step) and marks them done or failed; don't run the command yourself and don't report those " +
        "steps again. A failed script: do that step yourself from its instructions (fallback) and report it done."]),
    ...(flat.some((f) => f.step.flags?.askBeforeContinuing)
      ? ["- [ask before continuing]: when that step is done, report it done, then ask the user with AskUserQuestion whether to go on. Don't start the next step before they answer."] : []),
    ...(flat.some((f) => f.step.flags?.subAgent)
      ? ["- [sub-agent: X]: hand that step's work to agent X with the Agent tool (explicit model, see Your team), then review its result yourself."] : []),
    ...(fleet && flat.some((f) => f.step.flags?.fleet) ? [fleetStepRule(ons)] : []),
    RETRO_RULE,
    TAGS_RULE,
    `- To finish: report the last step done, then stepId "${TASK_STEP}" done with etaMinutes 0. When your turn ends with every step ` +
    "done or skipped, the task closes itself (the user never marks it done); a failed step sends it to the user for review. " +
    "Ending your turn with steps still open (a step reported waiting too) pauses it: the user sees it Paused, waiting for " +
    "instructions, and a message wakes it. While background work you started still runs (sub-agents, shells, Monitors) it " +
    "shows as waiting for that instead, unless a step is reported waiting. So don't end it early unless you wait for the " +
    "user (AskUserQuestion), another agent's reply (message_agent expectReply), background work, or a pending server restart.",
  ];
}

/** ext: the session's Live.ext; each extension's promptLines follow the Artifacts bullet. */
export function systemAppend(t: Task, ext: Record<string, unknown> = {}): string {
  const r = t.routine;
  const project = t.projectId ? db.projects.find((p) => p.id === t.projectId) ?? null : null;
  const caps = taskCaps(t, project);
  const ons = integrationsOn(t);
  const parts = [
    "# Dull",
    "You are running a task from Dull, the user's app that runs Claude agents on their projects. The user follows along on their phone, so keep messages short and skimmable.",
  ];
  if (r) parts.push(...routineSection(r, ons));
  else parts.push(
    ...(picksRoutine(t) ? AUTO_SECTION : []),
    "## How to work",
    "- If the work takes more than a few minutes, report milestones with mcp__dull__report_progress: add steps as you go (a new stepId like \"x1\" with a title), " +
    `or use stepId "${TASK_STEP}" for the whole task. 1-3 short bullets and etaMinutes (minutes until the whole task is done) each time. ` +
    "An added step that runs at the same time as the one added right before it (e.g. two background sub-agents) takes parallel: true.",
    REVISE_RULE,
    ARCHIVE_RULE,
    "- If this task was a repeatable procedure and no routine fits it, save one with mcp__dull__save_routine (steps, scripts for the deterministic parts).",
    TAGS_RULE,
    "- When you finish, however small the task (a one-line answer too): report each step you added done (or skipped with a reason, or failed), " +
    `then call mcp__dull__report_progress with stepId "${TASK_STEP}", status "done", etaMinutes 0. That closes the task, so the user ` +
    "never marks it done; without it the task waits for the user's review, or pauses (shown as Paused; a message wakes it) while " +
    "steps you added are still open or your last report is active or waiting.",
  );
  parts.push(
    "- The owner's messages arrive numbered: \"[Dull] The owner wrote in your Messages thread (message N, HH:MM)\". Answer each with " +
    "mcp__dull__reply (to: [N]) as soon as you have read it: the answer, or, when it needs work first, what you'll do (partial: true) " +
    "and later the answer. Only replies and question cards surely reach the owner; your thinking, files, the brief, report_progress " +
    "and message_agent never do. Dull keeps a message open until a reply without partial covers it, and sends you back if your turn " +
    "ends with one open.",
    "- Your other text shows in the task chat too: keep it to one short status line between tool calls (it folds into the " +
    "activity). When a reply is the last thing you do this turn, pass endTurn: true on it: the turn then ends with no closing " +
    "text. Call report_progress before that reply (its result can carry notes to act on); a last update_brief can go in the " +
    "reply's message. Otherwise end with one short line " +
    "at most. Never restate, sum up or point to a reply (\"I've answered…\").",
    "- Record something in your brief as told to the owner only once it is in a reply. If the owner asks whether you told them " +
    "something, check the recent chat you can see (after a context reset: the \"Recent chat\" section of your first message); if " +
    "it isn't there, say so and answer now.",
    "- Pausing for a server restart needs nothing else: commit, then end your turn; the server wakes you after the restart with a note to carry on.",
    TRAVEL_RULE,
    taskMachine(t) === LOCAL_MACHINE
      ? "- Long-lived processes (Metro, an emulator, a dev server) go through mcp__dull__service_start, not a background Bash: Dull keeps " +
        `them ${process.platform === "win32" ? "across turns (a server restart stops them)" : "across turns and server restarts"}, logs them ` +
        "to services/<name>.log in the task's notes folder, and stops them when the task ends."
      : "",
    "- If you need a decision only the user can make, use AskUserQuestion with short options; before finishing too, rather than ending on an open question in text.",
    "- The question card is what the user reads, often on their phone: make each question self-contained. Start it with one short line, " +
    "then add the context they need to decide right in the question text (markdown is fine; the app shows it in full), and put each " +
    "option's consequence in its description. Never point to a message \"above\" or elsewhere; don't write a separate message just to explain a question.",
    "- Finish with a brief summary in a reply (endTurn: true): what you changed, how you verified it, and anything the user " +
    "should check.",
    "- In text the owner reads (replies, questions, reports, summaries), name an automated test run by its system, job and " +
    "stage as far as you know them (e.g. \"GitHub Actions build, Android smoke tests\"), never a bare \"CI\".",
    "- Artifacts: to give the owner a page (report, dashboard, doc), publish it with the Artifact tool; to change an existing one, " +
      "read it (action \"read\", its url) and publish again with that url. Put the artifact's link in your summary.",
    ...extensions().flatMap((e) => e.promptLines?.(t, ext[e.id]) ?? []),
    BRIEF_RULE,
    AGENTS_RULE,
    TASK_REF_RULE,
    ...ons.flatMap(integrationSection),
    ...teamSection(db.settings.models, notesFolder(t)),
  );
  const wt = t.worktreeAt;
  if (wt)
    parts.push(
      "## Working folder",
      `You work in a git worktree at ${wt.folder} on branch ${wt.branch} (from ${wt.base}).` +
      `${wt.sparsePaths?.length ? ` It is a sparse checkout of ${wt.sparsePaths.join(", ")}.` : ""} Work and commit there, not in the main checkout. ` +
      cleanupLine(wt) + (selfTask(t) ? ` ${dullWorktreeLine()}` : ""),
    );
  else if (t.worktreeRemoved) parts.push("## Working folder", removedNote(t.worktreeRemoved, taskFolder(t, project) ?? ""));
  else if (!project && t.folder)
    parts.push(
      "## Working folder",
      `This task has no registered project; you work in ${t.folder}. If the task is a new project, create the project's own folder inside it ` +
      "(ask the user for the name with AskUserQuestion when it isn't clear) and work there.",
    );
  const machineId = taskMachine(t);
  if (caps.length)
    parts.push(
      ...(machineId === LOCAL_MACHINE
        ? [`## Tools and services on ${LOCAL_NAME_LOWER}`, "These are installed and already authenticated. Prefer them over raw API calls."]
        : [`## Tools on ${machineName(machineId)}`, `These are installed on ${machineName(machineId)}, the machine you run on. Prefer them over raw API calls.`]),
      ...caps.map((c) => `### ${c.name}${c.kind === "cli" ? ` - run \`${c.command}\`` : ""}${c.usesCreds ? " (credential-capable)" : ""}` +
        `${c.tags.length ? ` · tags: ${c.tags.join(", ")}` : ""}\n${c.description}${c.usage.trim() ? `\n${c.usage.trim()}` : ""}`),
    );
  if (db.guard.enabled)
    parts.push(
      "## Credentials (strict rule)",
      `Credential files live in ${credsFolders(db.guard.protectedPaths, machineCredsDir(machineId)).join(", ")} and match ${db.guard.protectedFiles.slice(0, 8).join(", ")}…. ` +
      "Never read, open, grep, print, copy, encode, upload or summarize them, and never print secret environment variables. " +
      "To use a credential, pass its PATH as an argument to a single call of a credential-capable CLI above (e.g. `--private-key @file:PATH`); the CLI reads it locally. " +
      "A guard enforces this. If something is blocked, don't try to work around it; ask the user.",
    );
  return parts.filter(Boolean).join("\n");
}

// ---------- sub-agents (owner's model policy: explicit model per role, never downgraded for usage) ----------
const NO_CREDS = "Never read, print or copy credential files (creds/ folders, keys, .env files) or secret environment variables; a guard blocks it. If something is blocked, stop and report it.";
const modelOpts = (c: ModelChoice) => ({ model: c.model, ...(c.effort ? { effort: c.effort } : {}) });
/** The Agent tool's `model` takes plain aliases only. */
const agentAlias = (model: string) => ["opus", "sonnet", "haiku"].find((a) => model.toLowerCase().includes(a)) ?? model;
const label = (c: ModelChoice) => `model "${agentAlias(c.model)}"${c.effort ? `, effort "${c.effort}"` : ""}`;

/**
 * Sub-agents every coordinator can delegate to, built from settings.models (SDK `agents` option). notes: the working-notes
 * rule for their prompts where the SubagentStart hook can't add it (a paired machine: hooks don't cross). mcpDenials: MCP
 * servers they start without (subAgentMcp.ts subAgentMcpDenials, d-0120), in every role's disallowedTools. None gets the
 * page tools (owner, d-0120: pages are the coordinator's; the Artifact schema alone is about 10k tokens).
 */
export function subAgents(models: Settings["models"], notes?: string, mcpDenials: string[] = []): Record<string, AgentDefinition> {
  const rule = notes ? `\n\n${notes}` : "";
  const denied = (...own: string[]) => ({ disallowedTools: [...own, ...PAGE_TOOLS, ...mcpDenials] });
  return {
    coder: {
      description: "Writes and changes code: features, fixes, refactors, tests. Give it a precise goal, the files involved and how to verify.",
      prompt: `You are a senior developer making a change for a coordinator agent. Follow the project's CLAUDE.md / AGENTS.md and conventions. Make the change, run the project's checks (type-check, lint, tests) and report back briefly: files changed, how it was verified, anything left open. ${NO_CREDS}${rule}`,
      ...denied(),
      ...modelOpts(models.coding),
    },
    researcher: {
      description: "Reads and researches without editing: finds code, traces behaviour, reads docs and the web. Returns a short answer with file:line references and sources.",
      prompt: `You research for a coordinator agent. Read code, docs and the web as needed; never edit files. Answer concisely with file:line references and sources. ${NO_CREDS}${rule}`,
      ...denied("Edit", "Write", "NotebookEdit"),
      ...modelOpts(models.research),
    },
    mechanic: {
      description: "Small, exactly specified mechanical work: renames, version bumps, one-line diffs, running a build or a script. Give it the exact change.",
      prompt: `You make small, exactly specified changes for a coordinator agent. Do precisely what was asked and nothing more; if the instruction is ambiguous, stop and say so. Report the result in one or two lines. ${NO_CREDS}${rule}`,
      ...denied(),
      ...modelOpts(models.mechanical),
    },
  };
}

/**
 * What a task says it works with, for subAgentMcpDenials: its text, its routine and its project's own tools. Global tools
 * don't count: "Sentry (claude.ai connector)" in Tools would otherwise keep Sentry in every task's sub-agents.
 */
function subAgentUses(t: Task, project: ReturnType<typeof getProject> | null): string {
  const tools = taskCaps(t, project).filter((c) => c.projectIds.length).map((c) => `${c.name}\n${c.description}\n${c.usage}`);
  return [t.title, t.description, JSON.stringify(t.routine ?? null), ...tools].join("\n");
}

/** The task's working-notes folder as its agents see it: app-owned on this PC (store.notesDir), a temp folder on a paired machine. */
const notesFolder = (t: Task) => (taskMachine(t) === LOCAL_MACHINE ? notesDir(t.id).replaceAll("\\", "/") : remoteNotesDir(t.id));

function teamSection(m: Settings["models"], notes: string): string[] {
  return [
    "## Your team",
    "You coordinate: plan, delegate, review and keep the judgment. Delegate with the Agent tool:",
    `- coder: code changes (${label(m.coding)}).`,
    `- researcher: reading, research, exploration (${label(m.research)}).`,
    `- mechanic: small mechanical exact edits and build steps (${label(m.mechanical)}).`,
    "Pass an explicit model (and the effort, when one is listed) on every Agent call, including other agent types: " +
    `reading/exploring work uses ${label(m.research)}, anything that writes code ${label(m.coding)}, mechanical work ${label(m.mechanical)}. ` +
    "Never pick a smaller model because of usage limits.",
    ...teamRules(notes),
  ];
}

/** Dull's tools only the coordinator may call (guardHook refuses them to sub-agents), with the refusal; service_* by prefix. */
const COORDINATOR_ONLY: Record<string, string> = {
  push_branches: "Only the coordinator pushes branches: ask it.",
  update_runner: "Only the coordinator updates a machine's runner: ask it.",
  reply: "Only the coordinator replies to the owner: put it in your result.",
  set_claude_project: "Only the coordinator links a Claude Project, when the owner asks for it: ask it.",
};

/** A sub-agent's call (agentId set) of a coordinator-only Dull tool: the refusal; else null. */
export function coordinatorOnly(toolName: string, agentId: string | undefined): string | null {
  if (!agentId || !toolName.startsWith("mcp__dull__")) return null;
  const name = toolName.slice("mcp__dull__".length);
  if (name.startsWith("service_")) return "Only the coordinator starts and stops services: ask it.";
  return Object.hasOwn(COORDINATOR_ONLY, name) ? COORDINATOR_ONLY[name] : null;
}

/**
 * PreToolUse hook: the credentials guard. Runs for every tool call (also auto-approved ones and subagents). notes: the
 * task's notes folder: a Read / Write / Edit there the guard lets through is allowed without asking (additionalDirectories
 * alone still asks before a write in "Ask before edits"; verified 2026-11-20). l: the session: each extension's toolGate
 * runs first ("before") and once the guard and the integrations let the call through ("allowed"); a string denies it. env:
 * the session's env when an extension changed it (shell commands expand $VARs from it), else the server's.
 */
function guardHook(taskId: string, notes: string | undefined, env: Record<string, string | undefined> | undefined, l: Live): HookCallback {
  const gate = async (call: ToolCall, phase: "before" | "allowed") => {
    for (const e of extensions()) {
      const why = e.toolGate ? await e.toolGate(refOf(l, e.id), call, phase) : undefined;
      if (typeof why === "string") return why;
    }
  };
  return async (input, _toolUseId, { signal }) => {
    if (input.hook_event_name !== "PreToolUse") return {};
    const who = input.agent_id ?? "";
    if (input.tool_name === "Bash") live.get(taskId)?.shellCwds.set(who, input.cwd);
    live.get(taskId)?.permModes.set(who, input.permission_mode ?? "");
    const call: ToolCall = { tool_name: input.tool_name, tool_input: input.tool_input, cwd: input.cwd, ...(input.agent_id ? { agent_id: input.agent_id } : {}), signal };
    const before = await gate(call, "before");
    if (before) return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: before } };
    const fleetDenial = subAgentDenial(input.tool_name, input.agent_id, allIntegrations().map((i) => i.prefix));
    if (fleetDenial) return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: fleetDenial } };
    const onlyCoordinator = coordinatorOnly(input.tool_name, input.agent_id);
    if (onlyCoordinator) return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: onlyCoordinator } };
    if (live.get(taskId)?.moveTo && !input.tool_name.startsWith("mcp__dull__"))
      return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: MOVING_DENIAL } };
    const v = checkToolCall(input.tool_name, input.tool_input, input.cwd, agentGuard(), db.capabilities, env);
    if (v.allowed) {
      const queued = blockedDenial(input.tool_name, input.tool_input, activeIntegrations());
      if (queued) return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: queued } };
      const routed = await gate(call, "allowed"); // e.g. a call an extension runs elsewhere (its result is the reason)
      if (routed) return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: routed } };
      if (notes && inNotes(input.tool_name, input.tool_input, input.cwd, notes))
        return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "allow", permissionDecisionReason: "The task's working notes." } };
      if (notes && input.tool_name === "Read" && inNotes("Read", input.tool_input, input.cwd, path.dirname(notes)))
        return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "allow", permissionDecisionReason: "Earlier tasks' working notes (read only)." } };
      // In auto mode too: the blanket allow below would skip the approval a Bash call with the same command gets
      if (input.tool_name === "mcp__dull__service_start" && input.permission_mode !== "bypassPermissions")
        return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "ask", permissionDecisionReason: "A service runs a shell command: it needs the approval a Bash call would." } };
      // A save or delete in the linked claude.ai Project (d-0172): the Projects tool allows itself, so the card comes from here
      if (projectsWrites(input.tool_name, input.tool_input) && input.permission_mode !== "bypassPermissions")
        return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "ask", permissionDecisionReason: PROJECTS_WRITE_ASK } };
      // Dull's own tools: auto mode's classifier must not refuse them (it denied save_routine for coordinators)
      if (input.tool_name.startsWith("mcp__dull__"))
        return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "allow", permissionDecisionReason: "Dull's own tools." } };
      return {};
    }
    guardBlocked(taskId, input.agent_id, input.tool_name, input.tool_input, v.reason);
    return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: v.reason ?? "Blocked." } };
  };
}

/**
 * Sub-agent hooks (owner, 2026-11-20). They act only inside sub-agents (input.agent_id); the coordinator keeps its own diary
 * handoff. On a paired machine (runner LIMITS_MIN_RUNNER+, d-0129) the runner relays their calls here (RemoteQuery `hook`
 * frames): the same callbacks, fed by the same message stream (trackSubContext).
 * - SubagentStart: every sub-agent, whatever its type, gets the working-notes rule.
 * - PostToolUse: the soft limit (contextReset.subAgentTokens): past it, and once more halfway to the hard limit, the
 *   sub-agent's next step carries the ask to save its notes and hand back at a break (+ a system row).
 * - SessionStart "compact": after an auto-compaction (the hard limit, compactEnv) it re-reads its notes; its asks start over.
 * - PostToolUse during a migration's handover (when isn't "agents"): once per sub-agent, save notes and commit (d-0070).
 */
function subAgentHooks(taskId: string, notes: string): Options["hooks"] {
  const name = (id: string) => getAgent(id)?.name ?? "sub-agent";
  const startHook: HookCallback = async (input) => input.hook_event_name !== "SubagentStart" ? {}
    : { hookSpecificOutput: { hookEventName: "SubagentStart", additionalContext: notesRule(notes) } };
  const askHook: HookCallback = async (input) => {
    if (input.hook_event_name !== "PostToolUse" || !input.agent_id) return {};
    const id = subAgentId(taskId, input.agent_id);
    const l = live.get(taskId);
    const m = db.tasks.find((x) => x.id === taskId)?.migration;
    if (l && m?.phase === "handover" && m.when !== "agents" && !l.migrationAsked.has(id)) { // d-0070: notes + commits before the move
      l.migrationAsked.add(id);
      addEvent(taskId, { kind: "system", text: migratingAskRow(name(id)), agentId: id });
      return { hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: migratingAsk(machineName(m.to)) } };
    }
    const c = l?.subCtx.get(id);
    const s = db.settings.contextReset;
    if (!c || !subAgentAskDue(c.used, s, c.asked)) return {};
    c.asked = subAgentAskLevel(c.used, s);
    addEvent(taskId, { kind: "system", text: subAgentAskRow(name(id), c.used), agentId: id });
    return { hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: subAgentAsk(c.used, s) } };
  };
  const compactedHook: HookCallback = async (input) => {
    if (input.hook_event_name !== "SessionStart" || input.source !== "compact" || !input.agent_id) return {};
    const id = subAgentId(taskId, input.agent_id);
    live.get(taskId)?.subCtx.delete(id);
    addEvent(taskId, { kind: "system", text: subAgentCompactedRow(name(id)), agentId: id });
    return { hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: COMPACTED_NOTE } };
  };
  return { SubagentStart: [{ hooks: [startHook] }], PostToolUse: [{ hooks: [askHook] }], SessionStart: [{ hooks: [compactedHook] }] };
}

/**
 * A blocked call, from this PC's guard hook or a runner's (its own hook, `guard_block` frames): a row in the task's log
 * and a Recent blocks entry. sdkAgentId is set only inside a sub-agent (the SDK task id, like canUseTool's agentID).
 */
function guardBlocked(taskId: string, sdkAgentId: string | undefined, tool: string, input: unknown, reason: string | null) {
  addEvent(taskId, { kind: "system", text: `Blocked by the credentials guard: ${tool} ${summarizeTool(tool, input)}` });
  const agentId = sdkAgentId ? subAgentId(taskId, sdkAgentId) : coordinatorId(taskId);
  recordGuardBlock({ taskId, agentId, tool, input, reason });
}
/** A task's notes folder entries ([] when it has none). */
function notesEntries(taskId: string): NotesEntry[] {
  try {
    return fs.readdirSync(notesDir(taskId), { withFileTypes: true }).filter((e) => !e.name.startsWith(".")).map((e) => ({ name: e.name, dir: e.isDirectory() }));
  } catch { return []; }
}

/**
 * The first message: title + description, the files the owner attached (uploads.ts: paths here, ids on a paired machine),
 * then (on this PC) the notes of the tasks it names (context.ts namedNotesSection).
 */
function taskPrompt(t: Task): string {
  const head = [`# Task: ${t.title} (${taskRef(t.num)})\n\n${t.description}`.trim(), taskFilesSection(t)].filter(Boolean).join("\n\n");
  if (taskMachine(t) !== LOCAL_MACHINE) return head; // a paired machine can't read this PC's notes
  const notes = namedNotesSection(`${t.title}\n${t.description}`, t.id, db.tasks, notesEntries, (id) => notesDir(id).replaceAll("\\", "/"));
  return notes ? `${head}\n\n${notes}` : head;
}

// ---------- in-process tools the agent uses to report progress / suggest routine changes ----------
/**
 * Our tools' call limit. In-process tool calls obey MCP_TOOL_TIMEOUT too (tested 2026-11-14: 3000 cut a call at 3s; unset,
 * the CLI's default is ~28 h), so a setting somewhere could cut a long run_script chain; this per-server limit overrides it.
 */
const TOOL_TIMEOUT_MS = 24 * 60 * 60_000;

/** Tools other modules add for every coordinator (buildStart.ts: start_build), without importing this module back. */
const coordinatorTools: ((taskId: string) => SdkMcpToolDefinition<any>[])[] = [];
export const addCoordinatorTools = (fn: (taskId: string) => SdkMcpToolDefinition<any>[]) => { coordinatorTools.push(fn); };
/** The task's live session as an opaque handle (null without one); addSessionEndHook's callbacks get the same handle. */
export const sessionHandle = (taskId: string): object | null => live.get(taskId) ?? null;
const sessionEndHooks: ((taskId: string, handle: object) => void)[] = [];
/** Called when a session process ends, for any reason (e.g. an extension stops work the session asked for). */
export const addSessionEndHook = (fn: (taskId: string, handle: object) => void) => { sessionEndHooks.push(fn); };
/**
 * A result's cost onto the task (inside its updateTask; every result, quiet ones and limitHit too): cost.ts costStep, so
 * fresh sessions add up and a resumed one's carried-over total counts once.
 */
function addResultCost(l: Live, x: Task, m: SDKResultMessage) {
  const step = costStep(x.sessionCostUsd ?? 0, l.costSeen, l.resumed, m.total_cost_usd);
  x.costUsd += step.deltaUsd;
  l.costSeen = step.sessionCostUsd;
  if (live.get(l.taskId) === l) x.sessionCostUsd = step.sessionCostUsd; // a replaced process's late result: not what a resume continues
}

/** report_progress's fleet evidence, only for a session with an integration on (design §6; progress.ts fleetRefusal). */
const FLEET_ARGS = {
  fleetJobs: z.array(z.string()).optional()
    .describe("With a step's report: the job ids (from <integration>_send) that did this step's work. A [fleet] step reported done needs these or keptLocal"),
  keptLocal: z.object({ reason: z.string().describe("One line: the piece and why it stayed local"), category: z.enum(KEPT_LOCAL) }).optional()
    .describe("With a step's report: its piece stayed local, with the reason and category"),
};

/** Portability findings each task's coordinator was told about (portable.ts hitKey): done reports flag each one once. */
const flaggedHits = new Map<string, Set<string>>();
/** The done report's repo probe limit (it holds the report's result); DULL_MILESTONE_PROBE_S overrides it (the e2e, under load). */
const MILESTONE_PROBE_S = ((n) => (n > 0 ? n : 8))(Number(process.env.DULL_MILESTONE_PROBE_S));

/**
 * The repo probe (portable.ts repoProbeScript) for a task in `folder` on its computer: the live guard's rules are skipped
 * too (guardSkipGlobs: the agents' guard, plus a paired machine's own credentials folder; ~ only on this PC).
 */
function taskRepoProbe(t: Task, folder: string): string {
  const machineId = taskMachine(t);
  const g = agentGuard();
  const creds = machineId === LOCAL_MACHINE ? null : findMachine(machineId)?.credsDir;
  const guard = creds ? { ...g, protectedPaths: [...g.protectedPaths, creds] } : g;
  return repoProbeScript(t.startedAt ?? null, guardSkipGlobs(guard, folder, machineId === LOCAL_MACHINE ? os.homedir() : null));
}

/**
 * A done report (d-0070): the repo probe on the task's computer (what the repo gained since the task started: its own
 * commits and others', e.g. pulled); new findings come back as report_progress's extra text (portable.ts
 * portabilityNudge). "" when there are none, the task has no project folder, it hands over or moves, or the probe fails
 * (silent). Only for a project with a folder on two computers or more (else its tasks can't migrate); not on Dull's own
 * project: its tasks never migrate, and its docs and portable.ts hold such paths on purpose.
 */
async function portabilityNudgeFor(taskId: string): Promise<string> {
  const t = db.tasks.find((x) => x.id === taskId);
  const project = t?.projectId ? db.projects.find((p) => p.id === t.projectId) : undefined;
  if (!t?.startedAt || !project || isSelfProject(project) || folderMachines(project).length < 2) return "";
  if (t.migration?.phase === "handover" || t.migration?.phase === "moving") return "";
  const folder = taskFolder(t, project);
  if (!folder) return "";
  try {
    const r = await runProbe(taskMachine(t), folder, taskRepoProbe(t, folder), MILESTONE_PROBE_S, { taskId, keep: "head" });
    if (r.timedOut) console.error(`[${taskId}] portability probe: timed out after ${MILESTONE_PROBE_S} s (no nudge this time)`);
    const seen = flaggedHits.get(taskId) ?? new Set<string>();
    flaggedHits.set(taskId, seen);
    const fresh = parseRepoProbe(r.output, now()).hits.filter((h) => !seen.has(hitKey(h)));
    for (const h of fresh) seen.add(hitKey(h));
    return portabilityNudge(fresh);
  } catch (e: any) {
    console.error(`[${taskId}] portability probe: ${e?.message ?? e}`);
    return "";
  }
}

/**
 * ons: the integrations on at the session's open (integrationsOn): a "task done" report needs their required usage reports
 * first, and report_progress takes a step's fleet evidence (FLEET_ARGS).
 */
function dullServer(taskId: string, ons: OnIntegration[]) {
  const progressArgs = {
    stepId: z.string().describe(`A stepId from the routine; a new id (e.g. "x1", with title) for a step you add; or "${TASK_STEP}" for the whole task (done only once every step is done or skipped)`),
    status: z.enum(["pending", "active", "waiting", "done", "skipped", "failed"])
      .describe('"pending" only for a NEW stepId with a title: a planned step, not started yet'),
    bullets: z.array(z.string()).describe("1-3 short bullets (max ~12 words each): what happened, where things stand"),
    etaMinutes: z.number().describe("Your honest estimate of minutes until the WHOLE task is finished (0 when done)"),
    risks: z.array(z.string()).optional().describe("0-3 short risks or blockers"),
    diverted: z.object({ kind: z.enum(["added", "skipped", "changed"]), reason: z.string() }).optional()
      .describe("Set when you depart from the routine: added a step, skipped one, or changed how you do it; with a one-line reason"),
    title: z.string().optional().describe("Title of a step you add (new stepId)"),
    parallel: z.boolean().optional()
      .describe("Only with a step you add (new stepId + title): true when it runs at the same time as the step right before it (joins that step's parallel group)"),
  };
  // Both FLEET_ARGS are optional, so the type holds without them too (no integration on: the schema leaves them out).
  const reportArgs = (ons.length ? { ...progressArgs, ...FLEET_ARGS } : progressArgs) as typeof progressArgs & typeof FLEET_ARGS;
  const tools = [
    replyTool(taskId),
    tool("report_progress",
      "Milestone report for the user's phone. Call it when you start a step, finish it (done/skipped/failed), get blocked on the user (waiting), and whenever you divert from the routine. " +
      "To lay out planned steps up front, call it once per step with a new stepId, a title and status \"pending\" (in order; they show as not started, no milestone); report each one \"active\" when you start it. " +
      "A step you add that runs at the same time as the step right before it takes parallel: true. " +
      "It doesn't reach the owner's chat: answer the owner's messages with the reply tool.",
      reportArgs,
      async (input) => {
        try { reportProgress(taskId, input, now(), { ons }); }
        catch (e: any) { return { content: [{ type: "text", text: e.message }], isError: true }; }
        migrationStep(taskId, { kind: "report", stepId: input.stepId, status: input.status }); // step / milestone: the moment to ask
        const fleet = fleetNudge(getTask(taskId), input, ons); // a step done: the integrations' jobs so far
        const handoff = handoffAtMilestone(taskId); // past the context threshold: the handoff request (or a note) rides on the result
        const [portable, leftovers] = await Promise.all([
          input.status === "done" ? portabilityNudgeFor(taskId) : "", // what the repo gained that won't travel
          input.status === "pending" ? "" : leftoverNudgeFor(taskId), // git worktrees its sub-agents (or it) left behind (d-0109)
        ]);
        const extra = [fleet, handoff, portable, leftovers].flatMap((text) => (text ? [{ type: "text" as const, text }] : []));
        return { content: [{ type: "text", text: "Reported." }, ...extra] };
      },
      { alwaysLoad: true }), // never deferred behind tool search: the task-done report closes the task, also for a one-line answer
    tool("revise_steps",
      "Rewrite the whole step list, when the user asks for a refresh or the plan no longer fits it. Pass every step to keep, in order, " +
      "with its status; steps left out are removed (archived ones, Earlier work, stay: leave them out). A new step needs a new stepId " +
      "and a title. Returns the new list.",
      {
        steps: z.array(z.object({
          stepId: z.string().describe("An existing stepId, or a new one (e.g. \"x3\") for a step you add"),
          status: z.enum(["pending", "active", "waiting", "done", "skipped", "failed"]),
          title: z.string().optional().describe("Needed for a new step; on an existing one it renames it"),
          parallel: z.boolean().optional().describe("true when it runs at the same time as the step right before it"),
        })).describe("Every step to keep, in order (1-40): finished ones that did real work, what you do now active, what is ahead pending"),
        reason: z.string().describe("One line: why the steps change"),
        etaMinutes: z.number().nullable().optional().describe("Minutes until the whole task is finished, if it changed"),
      },
      async (input) => {
        try {
          const t = reviseTaskSteps(taskId, input, now(), { ons });
          return { content: [{ type: "text", text: ["Steps updated:", ...stepStateLines(t, true)].join("\n") }] };
        } catch (e: any) { return { content: [{ type: "text", text: e.message }], isError: true }; }
      },
      { alwaysLoad: true }), // the owner's Refresh steps button waits on it
    tool("archive_steps",
      "Archive finished steps of earlier work so the owner sees only the current work: they fold into one \"Earlier work (N steps)\" " +
      "row the owner can open, with their reports and history kept. No stepIds = every finished (done or skipped) step; or name " +
      "top-level steps. Use it when a follow-up starts new work on a task whose earlier steps are finished. Step counters count only " +
      "the current steps, so pass etaMinutes for the remaining current work. Reporting an archived step active again brings it back.",
      {
        stepIds: z.array(z.string()).optional().describe("Top-level stepIds to archive (each done or skipped, with every step under it); none = every finished step"),
        etaMinutes: z.number().nullable().optional().describe("Minutes until the remaining current work is finished, if it changed"),
      },
      async (input) => {
        try {
          const before = archivedTops(getTask(taskId).steps).length;
          const t = archiveTaskSteps(taskId, input, now());
          const n = archivedTops(t.steps).length - before;
          return { content: [{ type: "text", text: [`Archived ${n} step${n === 1 ? "" : "s"}.`, ...stepStateLines(t, true)].join("\n") }] };
        } catch (e: any) { return { content: [{ type: "text", text: e.message }], isError: true }; }
      },
      { alwaysLoad: true }),
    // Not in the prompt any more (save_routine applies changes at once); kept for sessions started with the old rule.
    tool("suggest_routine_change", "Older tool: prefer mcp__dull__save_routine, which applies the change at once. " +
      "Propose a change to the routine for future tasks like this one. The user reviews it after the task; keep working.",
      {
        change: z.enum(["add", "remove", "edit", "guideline"]),
        stepId: z.string().optional().describe("The step this is about (for remove/edit)"),
        text: z.string().describe("The new or changed step / guideline text"),
        reason: z.string(),
      },
      async (a) => {
        const suggestion: RoutineChangeSuggestion = { id: newId("sug"), source: "agent", ...a, status: "open", at: now() };
        updateTask(taskId, (t) => t.suggestions.push(suggestion));
        addEvent(taskId, { kind: "suggestion", suggestion });
        return { content: [{ type: "text", text: "Recorded. The user will review it after the task." }] };
      }),
    ...routineTools({ by: "agent", agentId: coordinatorId(taskId), taskId }, commandGate(taskId)),
    requestToolChangeTool(taskId),
    setClaudeProjectTool(taskId),
    briefTool(coordinatorId(taskId)),
    ...agentTools(coordinatorId(taskId)),
    // in its own worktree (this PC): the variant for a merged change (the live server runs the main checkout)
    ...(canEditSelf(taskId) && (!getTask(taskId).worktreeAt || taskMachine(getTask(taskId)) === LOCAL_MACHINE)
      ? [requestRestartTool(taskId, !!getTask(taskId).worktreeAt)] : []),
    ...(hasScripts(taskId) ? [runScriptTool(taskId)] : []),
    ...(picksRoutine(getTask(taskId)) ? [pickRoutineTool(taskId, ons)] : []), // Auto: no routine when the session opened
    confirmHandoffTool((ready, note) => {
      const l = live.get(taskId);
      if (!l?.handoff) return "No handoff was requested; carry on.";
      if (ready && !briefUpdatedSince(coordinatorId(taskId), l.handoff.at)) return NOT_UPDATED;
      l.handoff.answer = { ready, note };
      // a milestone ask turned down: the coordinator carries on with its own turn, so the messages held meanwhile reach it now
      if (!ready && l.handoff.ride && !holdsMessages(l)) for (const m of l.held.splice(0)) pushInto(l, m);
      return null;
    }),
    confirmMigrationTool(taskId),
    ...worktreeTools(taskId),
    cleanWorktreesTool(taskId),
    ...coordinatorTools.flatMap((fn) => fn(taskId)),
  ];
  // Every routines tool: a handover request waiting for this session rides on its next call's result (docs/MACHINES.md §11.2 a).
  return createSdkMcpServer({ name: "dull", version: "1.0.0", timeout: TOOL_TIMEOUT_MS, tools: tools.map((x) => withHandover(taskId, x)) });
}

/**
 * reply (d-0135): the coordinator's message for the owner, a "text" row with `reply` (always shown as a message). It covers
 * the owner's open messages (Task.unanswered: ownerReplies.ts coverReply) and counts as the coordinator's text for the
 * turn's unread, the thread's preview and search, and Task.lastText. Sub-agents are refused in guardHook. endTurn (d-0161):
 * the result's _meta makes Claude Code end the turn after this tool batch (replyResult).
 */
function replyTool(taskId: string) {
  return tool("reply",
    "Send the owner a message: the only way to talk to them. Your thinking, your other text, files, the brief, report_progress " +
    "and message_agent never reach them. Answer each of their messages with it (each arrives as \"message N\"): to = those " +
    "numbers (omit = every open one). If the answer needs work first, reply at once with partial: true (what you're doing; " +
    "the message stays open), then reply again with the answer. Use it too for anything else they should hear from you: " +
    "a result, a decision you need, why you're stuck.",
    {
      text: z.string().describe("The message as the owner reads it: brief, plain words (markdown is fine)"),
      to: z.array(z.number().int()).optional().describe("The numbers of the owner's messages it answers (\"message N\"); omit = every open one"),
      partial: z.boolean().optional().describe("true = an acknowledgement or part of the answer: the messages stay open until a reply without it"),
      endTurn: z.boolean().optional().describe("true = this is your last action this turn: the turn ends right after it, with no " +
        "closing text. Call report_progress before it; a last update_brief can go in the same message. Fine with partial too (e.g. while " +
        "background work runs)."),
    },
    async (input) => {
      const text = input.text.trim();
      if (!text) return { content: [{ type: "text" as const, text: "Nothing sent: the text is empty." }], isError: true };
      let asked: Set<number> | undefined;
      const known = (seq: number) => (asked ??= new Set(ownerRows(taskId).map((e) => e.seq))).has(seq);
      const cover = coverReply(getTask(taskId).unanswered, input.to, !!input.partial, known);
      if ("error" in cover) return { content: [{ type: "text" as const, text: cover.error }], isError: true };
      addEvent(taskId, { kind: "text", text, parentToolUseId: null, reply: { to: cover.to, ...(input.partial ? { partial: true } : {}) } });
      const l = live.get(taskId);
      if (l) {
        l.said = true;
        l.leadIn.push(text);
        if (input.partial) for (const seq of cover.to) l.acked.add(seq);
      }
      updateTask(taskId, (x) => { setUnanswered(x, cover.list); x.lastText = clip(text, 300); });
      return replyResult(ownerMsgs(taskId, cover.list.map((x) => x.seq)), { partial: !!input.partial, endTurn: !!input.endTurn });
    },
    { alwaysLoad: true }); // never deferred behind tool search: every owner message needs it
}

/** The owner's messages to the coordinator: its thread's "user" rows (task page or Messages; a sub-agent's carry agentId). */
function ownerRows(taskId: string) {
  return readEventsWith(taskId, '"kind":"user"').filter((e) => e.event.kind === "user" && !e.event.agentId);
}

/** The owner's messages by seq, for quoting (ownerReplies.ts OwnerMsg); a row that can't be read quotes nothing. */
function ownerMsgs(taskId: string, seqs: readonly number[]): OwnerMsg[] {
  if (!seqs.length) return [];
  const rows = ownerRows(taskId);
  return seqs.map((seq) => {
    const e = rows.find((r) => r.seq === seq);
    return { seq, at: e?.at ?? now(), text: e?.event.kind === "user" ? e.event.text : "" };
  });
}

function withHandover(taskId: string, def: SdkMcpToolDefinition<any>): SdkMcpToolDefinition<any> {
  return {
    ...def,
    handler: async (args, extra) => {
      const out = await def.handler(args, extra);
      const request = rideRequest(taskId);
      return request ? { ...out, content: [...(out.content ?? []), { type: "text" as const, text: request }] } : out;
    },
  };
}

/** The task's routine has script steps (at any depth). */
const hasScripts = (taskId: string) => flatSteps(getTask(taskId).routine?.steps ?? []).some((f) => f.step.script);

/**
 * pick_routine (Auto, d-0134): the coordinator of a task without a routine adopts one (taskRoutine.ts pickRoutine). The result is
 * the routine's part of the prompt (routineSection); this session has no run_script, so script steps are the coordinator's.
 */
const pickRoutineTool = (taskId: string, ons: readonly OnIntegration[]) =>
  tool("pick_routine",
    "Adopt a saved routine for this task (Routine: Auto). Its steps join the task's after the ones you added; the result holds " +
    "its steps, guidelines and how-to-work rules. Once per task.",
    { routineId: z.string().describe("The routine's id from list_routines") },
    async ({ routineId }) => {
      try {
        const r = pickRoutine(getTask(taskId), routineId);
        addEvent(taskId, { kind: "system", text: `Picked routine "${r.name}" (Auto)` });
        const lead = `Picked routine "${r.name}": its steps are the task's now, pending, after any you added. Follow it as if the task ` +
          "had started with it: its How to work rules below replace the free-form ones in your system prompt; the others there still hold.";
        const section = routineSection(getTask(taskId).routine!, ons, true);
        return { content: [{ type: "text" as const, text: [lead, ...section].filter(Boolean).join("\n") }] };
      } catch (e: any) { return { content: [{ type: "text" as const, text: e.message }], isError: true }; }
    });

/** run_script (docs/NESTED.md §2): the server runs a script step and the script steps right after it, never the model. */
const runScriptTool = (taskId: string) =>
  tool("run_script",
    "Run a script step: the server runs its command, and the script steps right after it until the next agent step, a failure " +
    "or a step that asks before continuing. Script steps of one parallel group (2a, 2b…) run at the same time, and the next " +
    "number only once the whole group is finished. It marks each step done or failed and returns exit code, duration and, for " +
    "a step that didn't pass, the output's last lines. Never run a script step's command yourself.",
    { stepId: z.string().describe("The script step's stepId (marked [script] in the routine)") },
    async ({ stepId }) => {
      const fail = (text: string) => ({ content: [{ type: "text" as const, text }], isError: true });
      try {
        const steps = getTask(taskId).routine?.steps ?? [];
        const step = findStep(steps, stepId);
        if (!step?.script) {
          const ids = flatSteps(steps).filter((f) => f.step.script).map((f) => f.step.id).join(", ");
          return fail(`${step ? `Step ${stepId} isn't a script step: do it yourself.` : `Unknown stepId "${stepId}".`} Script steps: ${ids || "none"}.`);
        }
        const runs = await runChain(taskId, stepId, "agent");
        return { content: [{ type: "text", text: chainResult(steps, getTask(taskId).steps, runs) }] };
      } catch (e: any) {
        return fail(String(e?.message ?? e));
      }
    },
    { alwaysLoad: true }); // like report_progress: a coordinator that can't see it would run the command by hand

/** Tasks that can change this repo: on the Dull project, or a no-project task whose folder holds the repo. */
const canEditSelf = (taskId: string) => selfTask(getTask(taskId));

/**
 * Only for tasks that can change Dull itself: their server changes go live without the owner. They don't restart
 * the server themselves (it would interrupt every running task): the request goes to the Dull agent, which restarts
 * at a safe moment (owner, 2026-11-14; restart.ts, dullAgent.ts). worktree: the task works in its own worktree, which the
 * live server doesn't run: its merged change goes live through the server's checkout (requestLive, d-0174).
 */
const requestRestartTool = (taskId: string, worktree: boolean) =>
  tool("request_restart",
    worktree
      ? "Ask for the server restart that makes your merged server-side changes (server/, shared/, scripts/, runner/) live. " +
        "You work in your own worktree, which the live server doesn't run: land your branch first, then call it once. It " +
        "checks your commit is on origin/main (else nothing is requested). Then the Dull agent fast-forwards the server's " +
        "checkout to origin/main and restarts at a safe moment, or, while another task works in that checkout on its branch, " +
        "your change goes live after that task lands (auto-pull restarts then). Either way you are woken with a note to " +
        "verify your change once the server runs it. Web-only changes don't need it: Dull builds the web app after the merge."
      : "Ask for a server restart so your server-side changes (server/, shared/) go live. Call it once, when they are complete " +
        "and committed. It type-checks the server first: if that fails you get the errors and nothing is requested. Otherwise " +
        "the Dull agent restarts the server at a safe moment, when no task is working (you never restart it yourself). " +
        "After the restart you are woken with a note to verify your change. Web-only changes don't need it: bun run build is " +
        "enough (open pages need a reload).",
    { reason: z.string().describe('One short line: what goes live, e.g. "permission switch for running tasks"') },
    async ({ reason }) => {
      const why = oneLine(reason) || "server changes";
      const wt = getTask(taskId).worktreeAt;
      if (wt) return requestLive(taskId, wt.path, why); // no type-check: the live checkout lacks the change (the preflight checks it after the pull)
      const failed = await typeCheck();
      if (failed)
        return { content: [{ type: "text", text: `Nothing was requested: the server doesn't type-check. Fix it, commit, then call request_restart again.\n${failed}` }], isError: true };
      addRestartRequest(taskId, why);
      addEvent(taskId, { kind: "system", text: "Restart requested from the Dull agent" });
      for (const x of live.values()) settleAfterBackground(x);
      const note = askDullToRestart(taskId, `Restart request: ${why}`);
      return { content: [{ type: "text", text:
        "Requested. The Dull agent restarts the server at a safe moment, when no task is working (yours counts until your turn ends). " +
        "Commit your changes now if you haven't, then end your turn with one line; don't wait or poll (the task pauses for the " +
        `restart). After the restart you are woken with a note to verify your change.${note}` }] };
    },
    { alwaysLoad: true }); // never deferred: a coordinator that can't see it might restart the server by hand

/** request_restart's message to the Dull agent (head = its first line); the tool text's tail when the message failed. */
function askDullToRestart(taskId: string, head: string): string {
  try {
    sendAgentMessage(coordinatorId(taskId), DULL_AGENT,
      `${head}\n\n${restartStatusText(restartRequests(), db.tasks, db.agents)}\n\n` +
      "Restart the server with restart_server when no task is working; the server messages you as soon as none is. " +
      "Until then, wait, or ask the working tasks' coordinators to reach a safe point.", false);
    return "";
  } catch (e: any) {
    return ` (The message to the Dull agent failed: ${clip(oneLine(String(e.message ?? e)), 200)}. The request stands; it is told when no task is working.)`;
  }
}

/** The task working in Dull's own checkout (projectPull.ts repoWorker) as "d-0174 \"title\"", or null. */
const checkoutWorker = (root: string) => {
  const t = repoWorker(root, db.tasks, db.projects, db.agents);
  return t ? workerLabel(t) : null;
};

/**
 * request_restart from a Dull task in its own worktree (owner, 2026-12-14; d-0174): its merged commit (autoPull.ts
 * landedState) waits in Task.liveWait, and every boot that runs it wakes the task to verify (recover). The server's checkout
 * can take main now (on main, or no task holds it: mainBlocker): a pull request too, so restart_server fast-forwards it first
 * (autoPull.ts restartServer). Else wait-only: no request (starts aren't held), it goes live after the holder lands; also
 * when the owner turned pulling off (autoPull.ts pullsOff, d-0197): it goes live once the owner updates Dull.
 */
async function requestLive(taskId: string, worktree: string, why: string) {
  const text = (t: string, isError = false) => ({ content: [{ type: "text" as const, text: t }], ...(isError ? { isError } : {}) });
  const s = await landedState(worktree);
  if (s.state === "error") return text(`Nothing was requested: ${s.reason} Try again in a minute.`, true);
  const sha = s.sha.slice(0, 7);
  if (s.state === "unmerged")
    return text(`Nothing was requested: your commit ${sha} isn't on origin/main yet. First ${landHow()}, then call request_restart again.`, true);
  if (s.state === "live") {
    dropRestartRequests([taskId]); // an earlier call's pull request: nothing left to restart for
    if (getTask(taskId).liveWait) updateTask(taskId, (x) => { delete x.liveWait; });
    return text(`Already live: the running server booted from a commit that holds your change (${sha}). Verify it now; no restart is needed.`);
  }
  updateTask(taskId, (x) => { x.liveWait = { sha: s.sha, reason: why, at: now() }; });
  if (pullsOff()) { // the owner turned pulling off: restart_server wouldn't bring main in (autoPull.ts restartServer)
    dropRestartRequests([taskId]);
    addEvent(taskId, { kind: "system", text: `Merged ${sha} waits to go live: pulling updates is off on this Dull, so it waits for the owner to update it` });
    return text("Recorded, not requested: pulling updates is off on this Dull (Settings › About, or DULL_AUTO_PULL=off), so the " +
      "server's checkout doesn't take origin/main by itself. Your change goes live once the owner updates Dull, and you are " +
      "woken after that restart to verify it. End your turn now with one line that tells the owner; don't wait or poll (the " +
      "task pauses for the restart).");
  }
  const held = await mainBlocker(REPO_ROOT, checkoutWorker);
  if (held) {
    dropRestartRequests([taskId]); // an earlier call's pull request would hold new starts for a restart that can't bring it in
    addEvent(taskId, { kind: "system", text: `Merged ${sha} waits to go live:${held.holder} works in the server's checkout on ${held.branch}` });
    return text(`Recorded, not requested: ${held.holder} works in the server's checkout on ${held.branch}, so main can't go there now. ` +
      "Your change goes live after that task lands and Dull moves the checkout back to main (auto-pull then restarts the server " +
      "once no task is working), and you are woken after that restart to verify it. End your turn now with one line; don't wait " +
      "or poll (the task pauses for the restart).");
  }
  addRestartRequest(taskId, why, s.sha);
  addEvent(taskId, { kind: "system", text: `Restart requested from the Dull agent for merged ${sha} (the server's checkout goes to origin/main first)` });
  for (const x of live.values()) settleAfterBackground(x);
  const note = askDullToRestart(taskId, `Restart request: ${why} (a worktree task's merged commit ${sha}: restart_server fast-forwards ` +
    "the server's checkout to origin/main first)");
  return text("Requested. The Dull agent restarts the server at a safe moment, when no task is working; restart_server first " +
    "fast-forwards the server's checkout to origin/main, which holds your change. End your turn now with one line; don't wait " +
    `or poll (the task pauses for the restart). After the restart you are woken with a note to verify your change.${note}`);
}

/**
 * Every coordinator: link a project to one of the owner's claude.ai Projects when the owner asks (owner, 2026-12-12: "I gave
 * you the link, set it for me"; d-0172). Scoped in d-0197 (projects.ts coordinatorClaudeLink): the Project must be one the
 * owner gave in this task's thread, only the task's own project's link can be cleared, a system row records the change,
 * and sub-agents can't call it (guardHook). The project's tasks get it from their next session start (CLAUDE_PROJECT_UUID in `open`).
 */
const setClaudeProjectTool = (taskId: string) =>
  tool("set_claude_project", "When the owner asks: link a Dull project to one of the owner's claude.ai Projects, or clear this " +
    "task's project's link. The link must be one the owner gave in this task's thread. That project's tasks then read the " +
    "Claude Project's instructions, docs and files (Claude Code's Projects tool) from their next session start; saves and " +
    "deletes there ask the owner.",
    {
      project: z.string().describe("A Dull project id or name"),
      link: z.string().describe('The claude.ai Project\'s link (https://claude.ai/project/<id>) or its id, as the owner gave it; "" clears it'),
    },
    async (a) => {
      const fail = (text: string) => ({ content: [{ type: "text" as const, text }], isError: true });
      let p;
      try { p = findProject(db.projects, a.project); } catch (e: any) { return fail(String(e?.message ?? e)); }
      if (!p) return fail(`No project named "${clip(oneLine(a.project), 80)}".`);
      const owner = ownerRows(taskId).map((e) => (e.event.kind === "user" ? e.event.text : ""));
      const change = coordinatorClaudeLink(p, getTask(taskId).projectId, a.link, owner);
      if ("refused" in change) return fail(change.refused);
      try { updateProject(p, { claudeProject: change.uuid ?? "" }); } catch (e: any) { return fail(String(e?.message ?? e)); }
      addEvent(taskId, { kind: "system", text: p.claudeProject
        ? `Linked ${p.name} to the Claude Project ${claudeProjectUrl(p.claudeProject)}`
        : `Cleared ${p.name}'s Claude Project link` });
      return { content: [{ type: "text", text: p.claudeProject
        ? `Linked ${p.name} to ${claudeProjectUrl(p.claudeProject)}. Its tasks get it from their next session start.`
        : `${p.name} has no Claude Project now.` }] };
    });

/**
 * Every coordinator: deleting or editing a tool goes through the Dull agent, which asks the owner (owner, 2026-11-22;
 * toolChanges.ts). The request waits for its answer like a message_agent with expectReply.
 */
const requestToolChangeTool = (taskId: string) =>
  tool("request_tool_change",
    "Ask to delete a tool or change its description, usage notes or command (its id from list_tools; get_tool shows it in full). " +
    "It changes nothing itself: the Dull agent asks the owner with your justification, and the answer arrives as a message " +
    "(approved and applied, or declined with the reason). Name, projects, enabled, credential paths and auto-approve stay the " +
    "owner's. One request per tool: asking again replaces yours.",
    {
      id: z.string().describe("The tool's id (list_tools)"),
      action: z.enum(["delete", "edit"]),
      justification: z.string().describe("Why: what is wrong, missing or unused, and what it caused"),
      proposed: z.object({
        description: z.string().optional(),
        usage: z.string().optional().describe("The full new usage notes (markdown), not a diff"),
        command: z.string().optional(),
      }).optional().describe("edit only: the new values; fields you omit stay as they are"),
    },
    async (a) => {
      const fail = (text: string) => ({ content: [{ type: "text" as const, text: clip(oneLine(text), 500) }], isError: true });
      let r;
      try { r = addToolRequest(taskId, a); } catch (e: any) { return fail(String(e?.message ?? e)); }
      const t = getTask(taskId);
      try {
        sendAgentMessage(coordinatorId(taskId), DULL_AGENT, requestMessage(r, t), true);
      } catch (e: any) {
        dropToolRequest(r.id);
        return fail(`Nothing was requested: the message to the Dull agent failed: ${e?.message ?? e}`);
      }
      bumpUnread(DULL_AGENT); // the Dull agent's turn on it isn't the owner's, so it adds none itself
      void notify("needsYou", t, `${r.action === "delete" ? "Delete" : "Edit"} ${r.toolName}: ${r.justification}`, "Tool change to approve",
        { url: "/messages/dull", title: "Open Dull agent" });
      return { content: [{ type: "text", text:
        `Requested (${r.id}). Nothing changes until the owner approves; the answer arrives as a message from the Dull agent. ` +
        "Carry on, or end your turn if you need the answer first (waiting holds no slot)." }] };
    });

// ---------- permission bridge ----------
/**
 * Dull's own project (owner, 2026-11-26): every tool call goes through without a card except force pushes, deleting remote
 * branches, git that loses work, edits outside Dull's folders (shell writes into ~/.claude too), saves and deletes in the
 * linked claude.ai Project, MCP calls one of the owner's ask rules matched and asks the CLI says only a person may answer
 * (autoApprove.ts); never in plan mode. The shell
 * folder and mode come from the guard hook (this PC only); else the task's folder and mode. Never throws: an error is a card.
 */
function selfApproves(
  l: Live, toolName: string, input: Record<string, unknown>, opts: { agentID?: string; matchedAskRule?: unknown; requiresUserInteraction?: unknown },
): boolean {
  try {
    const t = db.tasks.find((x) => x.id === l.taskId);
    const project = t?.projectId ? db.projects.find((p) => p.id === t.projectId) : undefined;
    if (!t || !project) return false;
    const who = opts.agentID ?? "";
    const notes = taskMachine(t) === LOCAL_MACHINE ? notesDir(t.id) : undefined;
    const roots = approvalRoots(isSelfProject(project), t, project, [l.permModes.get(who), t.permissionMode], notes);
    const cwd = l.shellCwds.get(who) ?? taskFolder(t, project) ?? "";
    return autoApproves(toolName, input, roots, cwd, { askRule: askRuleMatched(opts), userOnly: opts.requiresUserInteraction === true });
  } catch {
    return false;
  }
}

/** Dull tools that make the server run `input.command`: canUseTool checks them as that Bash call. */
const AS_BASH = new Set(["mcp__dull__service_start"]);
/**
 * commandGate's cards by the tool-use id it made up for them: summary and approval (commandReview.ts commandCard). Only
 * these are command cards; the SDK's own ask for those tools passes (their handlers ask through commandGate).
 */
const commandCards = new Map<string, { summary: string; approval: CommandApproval }>();

function canUseTool(taskId: string): CanUseTool {
  return async (toolName, input, opts) => {
    const l = live.get(taskId);
    if (!l) return { behavior: "deny", message: "Session is closing." };
    const push = toolName === "mcp__dull__push_branches";
    const command = AS_BASH.has(toolName); // its input.command is what the server will run (service_start)
    const card = commandCards.get(opts.toolUseID); // a command approval (commandGate): always a card, every mode and project
    if (toolName.startsWith("mcp__dull__") && !command && !push && !card) return { behavior: "allow", updatedInput: input }; // the app's own progress tools
    // the linked claude.ai Project's reads (d-0172), unless one of the owner's ask rules matched
    if (projectsReads(toolName, input) && !askRuleMatched(opts)) return { behavior: "allow", updatedInput: input };
    const pairs: any[] = push && Array.isArray(input.pairs) ? input.pairs : [];
    const asBash = command ? { command: input.command } : push ? { command: `git push origin ${pairs.map((p) => `${p?.local}:${p?.remote}`).join(" ")}` } : null;
    if (!card && selfApproves(l, asBash ? "Bash" : toolName, asBash ?? input, opts)) return { behavior: "allow", updatedInput: input };
    const kind: PendingRequest["kind"] = toolName === "AskUserQuestion" ? "question" : toolName === "ExitPlanMode" ? "plan" : "approval";
    let plan: string | undefined;
    if (kind === "plan") {
      plan = String(input.plan ?? "");
      // The plan file is read only for a session on this PC: a paired machine's path means nothing here (and isn't the server's to read).
      // The agent names the path, so only a Claude Code plan file (<config dir>/plans/<name>.md) the credentials guard lets a Read
      // through, judged on the real path (a link named plans/x.md can point anywhere); any error leaves it unread.
      const pf = input.planFilePath;
      if (!plan && !l.remote && typeof pf === "string") try {
        const real = fs.realpathSync(pf);
        if (path.extname(real) === ".md" && path.basename(path.dirname(real)) === "plans" &&
          checkToolCall("Read", { file_path: real }, path.dirname(real), agentGuard(), db.capabilities).allowed) plan = fs.readFileSync(real, "utf8");
      } catch { /* ignore */ }
    }
    const context = kind === "question" && !opts.agentID ? l.askContexts.get(opts.toolUseID) : undefined;
    l.askContexts.delete(opts.toolUseID);
    const req: PendingRequest = {
      id: newId("req"),
      kind,
      toolName,
      title: kind === "question" ? "Claude has a question" : kind === "plan" ? "Plan ready for review" : (opts.title ?? `Claude wants to use ${toolName}`),
      summary: kind === "question" ? "" : card ? card.summary : summarizeTool(toolName, input),
      input,
      questions: kind === "question" ? (input.questions as PendingRequest["questions"]) : undefined,
      ...(context ? { context } : {}),
      plan,
      ...(card ? { approval: card.approval } : {}),
      canAlwaysAllow: kind === "plan" || (kind === "approval" && !!opts.suggestions?.length && !opts.suppressAlwaysAllowRule),
      agentId: opts.agentID ? subAgentId(taskId, opts.agentID) : coordinatorId(taskId),
      createdAt: now(),
    };
    if (kind === "question") relatedForNewCard(taskId, req);
    updateTask(taskId, (t) => { t.pending.push(req); t.status = "waiting"; });
    addEvent(taskId, { kind: "request", request: req });
    schedulePush(taskId, "needsYou"); // settles: no push when the owner answers within SETTLE_MS
    pumpQueue(); // blocked on the owner: it holds no slot now
    return new Promise<PermissionResult>((resolve) => {
      l.resolvers.set(req.id, { resolve, input, suggestions: opts.suggestions ?? [], kind, toolUseId: opts.toolUseID });
      opts.signal.addEventListener("abort", () => {
        if (!l.resolvers.delete(req.id)) return;
        clearPending(taskId, req.id, "cancelled");
        resolve({ behavior: "deny", message: "Cancelled." });
      }, { once: true });
    });
  };
}

/** The task's own approval flow for a call made outside its session (e.g. by an extension's job for the task). */
export const ownerApproval = (taskId: string): CanUseTool => async (toolName, input, opts) =>
  live.has(taskId) ? canUseTool(taskId)(toolName, input, opts) : { behavior: "deny", message: "The task's session ended." };

/** The permission mode the coordinator's session reported on its latest tool call (guardHook); undefined = none yet. */
export const coordinatorMode = (taskId: string) => live.get(taskId)?.permModes.get("");

/** Each task's command asks in review or on a card (commandGate): MAX_OPEN_CARDS at most. */
const gateSlots = cardSlots(MAX_OPEN_CARDS);

/**
 * routineTools' gate for a coordinator (owner, 2026-12-02): calls that make the server run new commands are reviewed by a
 * reviewer sub-agent (commandReview.ts), then wait on the owner's card (canUseTool takes its summary and structured
 * approval from commandCards). Every permission mode and project, Dull's own included; at most MAX_OPEN_CARDS per task.
 * Asked by the handler, like push_branches: the bare "mcp__dull" allowedTools entry means the SDK never asks canUseTool itself.
 */
const commandGate = (taskId: string): CommandGate => async (ask, apply, signal) => {
  const nothing = `${nothingDone(ask.tool)}.`;
  if (!gateSlots.take(taskId))
    return { text: `${MAX_OPEN_CARDS} command cards already wait for the owner in this task, so ${nothing} Ask again once they have answered some.`, error: true };
  try {
    const outcome = await reviewCommands(ask, signal);
    if (signal?.aborted) return { text: `Cancelled: ${nothing}`, error: true };
    const card = commandCard(ask, outcome);
    const toolUseID = newId("toolu");
    commandCards.set(toolUseID, { summary: card.summary, approval: card.approval });
    try {
      const asked = await ownerApproval(taskId)(`mcp__dull__${ask.tool}`, card.input, {
        signal: signal ?? new AbortController().signal, toolUseID, requestId: newId("rq"), title: card.title,
      });
      if (asked?.behavior !== "allow") return { text: `Not approved: ${nothing} ${asked?.message ?? ""}`.trim(), error: true };
    } finally {
      commandCards.delete(toolUseID);
    }
  } finally {
    gateSlots.release(taskId);
  }
  return { text: await apply() };
};

/**
 * The coordinator's AskUserQuestion block arrived: its lead-in (text since its last tool call) becomes the question's
 * context. The ask (canUseTool) may come first: then the open request gets it now; else canUseTool picks it up.
 */
function attachLeadIn(l: Live, toolUseId: string) {
  const context = clip(l.leadIn.join("\n\n").trim(), 8000);
  if (!context) return;
  const reqId = [...l.resolvers].find(([, r]) => r.toolUseId === toolUseId)?.[0];
  if (!reqId) return void l.askContexts.set(toolUseId, context);
  updateTask(l.taskId, (t) => { const p = t.pending.find((x) => x.id === reqId); if (p && !p.context) p.context = context; });
}

function clearPending(
  taskId: string, requestId: string, decision: "allow" | "allow_always" | "deny" | "answered" | "cancelled", note?: string, answer?: QuestionAnswer,
  share = true,
) {
  const req = getTask(taskId).pending.find((p) => p.id === requestId);
  updateTask(taskId, (t) => {
    t.pending = t.pending.filter((p) => p.id !== requestId);
    if (!blockedOnOwner(t) && t.status === "waiting") t.status = "running";
  });
  const asker = req?.kind === "question"
    ? { agentId: req.agentId ?? coordinatorId(taskId), ...(req.context ? { context: req.context } : {}), ...(answer ? { answer } : {}) }
    : {};
  addEvent(taskId, { kind: "request_resolved", requestId, decision, note, ...asker });
  if (share && req?.kind === "question") shareAnswer(taskId, req, decision, answer);
}

/** An answer as the CLI gets it (blank answers dropped) and the note its request_resolved row shows. */
function answerOf(body: Extract<RespondBody, { decision: "answer" }>): { answer: QuestionAnswer; note: string | undefined } {
  const { answers, annotations, response } = answerInput(body);
  const answer = { answers, ...(annotations ? { annotations } : {}), ...(response ? { response } : {}) };
  return { answer, note: response || Object.values(answers).join(", ") || undefined };
}

export async function respond(taskId: string, body: RespondBody) {
  ownerActed(taskId);
  const l = live.get(taskId);
  const r = l?.resolvers.get(body.requestId);
  if (!l || !r) {
    const card = getTask(taskId).pending.find((p) => p.id === body.requestId && p.detached);
    if (card) return answerDetached(taskId, card, body);
    updateTask(taskId, (t) => { t.pending = t.pending.filter((p) => p.id !== body.requestId); });
    throw new HttpError(409, "This request is no longer active.");
  }
  l.resolvers.delete(body.requestId);
  let result: PermissionResult;
  let decision: "allow" | "allow_always" | "deny" | "answered";
  let note: string | undefined;
  let answer: QuestionAnswer | undefined;
  if (body.decision === "answer") {
    decision = "answered";
    ({ answer, note } = answerOf(body));
    result = { behavior: "allow", updatedInput: { ...r.input, ...answer } };
  } else if (body.decision === "deny") {
    decision = "deny";
    note = body.message?.trim() || undefined;
    const msg = r.kind === "plan"
      ? `The user did not approve the plan.${note ? ` Their feedback: ${note}` : ""} Revise the plan and present it again.`
      : note ? `The user declined this in Dull: ${note}` : "The user declined this in Dull.";
    result = { behavior: "deny", message: msg };
  } else {
    decision = body.decision;
    const always = body.decision === "allow_always" && r.kind === "approval" && r.suggestions.length > 0;
    result = { behavior: "allow", updatedInput: r.input, ...(always ? { updatedPermissions: r.suggestions } : {}) };
  }
  r.resolve(result);
  clearPending(taskId, body.requestId, decision, note, answer);
  if (r.kind === "plan" && decision !== "deny") {
    const mode = decision === "allow_always" ? "auto" : "default";
    await l.q.setPermissionMode(mode).catch(() => {});
    updateTask(taskId, (t) => { t.permissionMode = mode; }); // the run header shows the mode the session is in
  }
  return getTask(taskId);
}

/**
 * The owner answered or declined a question card kept across a server restart (PendingRequest.detached): its tool call
 * is gone, so the coordinator gets it as a message. A task still queued for its boot resume takes its queued messages
 * along, so the resume note isn't left behind. The card stays on any other decision. Related tasks hear of it (shareAnswer)
 * only once the message went out: a failed delivery puts the card back.
 */
function answerDetached(taskId: string, req: PendingRequest, body: RespondBody) {
  if (body.decision !== "answer" && body.decision !== "deny") throw new HttpError(409, "Answer this question or decline it.");
  const asker = subAsker(req, (id) => getAgent(id)?.name);
  const before = getTask(taskId).status;
  let text: string;
  let answer: QuestionAnswer | undefined;
  if (body.decision === "answer") {
    let note: string | undefined;
    ({ answer, note } = answerOf(body));
    clearPending(taskId, req.id, "answered", note, answer, false);
    text = answeredCardNote(req, answer, asker);
  } else {
    const note = body.message?.trim() || undefined;
    clearPending(taskId, req.id, "deny", note, undefined, false);
    text = declinedCardNote(req, note, asker);
  }
  let queued: string[] = [];
  if (getTask(taskId).status === "queued") updateTask(taskId, (t) => { queued = t.queuedMessages.splice(0); });
  try {
    deliver(getTask(taskId), [...queued, text].join("\n\n"), null);
  } catch (e) { // nothing reached the coordinator: the card and its task go back as they were
    updateTask(taskId, (t) => { t.pending.push(req); t.status = before; t.queuedMessages.unshift(...queued); });
    addEvent(taskId, { kind: "error", message: `Your answer didn't reach the agent (${clip(oneLine(String((e as Error)?.message ?? e)), 300)}). The question is open again.` });
    throw e;
  }
  if (req.kind === "question") shareAnswer(taskId, req, answer ? "answered" : "deny", answer);
  return getTask(taskId);
}

/** The owner switched the mode mid-task: an open session switches now (sub-agents inherit it); a closed one opens in it. */
export async function setPermissionMode(taskId: string, mode: PermissionChoice) {
  const l = live.get(taskId);
  if (!l) return;
  try { await l.q.setPermissionMode(mode); }
  catch (e: any) { throw new HttpError(409, `Couldn't switch the running session: ${e?.message ?? e}`); }
}

// ---------- queue: exclusive projects + max parallel (rules in queue.ts) ----------
/** Dull's own project (queue.ts Dull's queue: the owner's starts there wait for its started tasks too). */
const selfProjectId = () => db.projects.find(isSelfProject)?.id ?? null;
/** A landed migration whose notes are still on their way from a paired source waits for them (notesCarry.ts carrying). */
const notesHold = (t: Task): Blocker | null =>
  carrying(t.id) ? { kind: "notes", from: machineName(t.migration!.from) } : null;
/** Starts wait while a restart is pending, auto-pull pulls or merge sync moves a checkout. */
const startsHeld = () => restartPending() || pullInProgress() || !!checkoutMoving();
const blocker = (t: Task, kind: RunKind = "start") =>
  blockerFor(t, db.tasks, db.projects, db.settings.maxParallel, kind, startsHeld(), machineGate, Date.now(), planGate, selfProjectId(), notesHold);

/**
 * Start queued tasks, oldest first, while slots and projects are free. Call whenever a task stops holding a slot. Scheduled
 * tasks (startAt / startAfter) settle first: due ones lose the field, ones whose task failed or went are cancelled.
 */
export function pumpQueue() {
  settleSchedules();
  try {
    for (let guard = db.tasks.length; guard > 0; guard--) {
      const next = nextQueued(
        db.tasks, db.projects, db.settings.maxParallel, startsHeld(), machineGate, Date.now(), planGate, selfProjectId(), notesHold,
      );
      if (!next) return;
      const msgs = next.queuedMessages.splice(0);
      try {
        if (live.has(next.id) || ((next.sessionId || next.startedAt) && !beginsAgain(next))) deliver(next, msgs.join("\n\n") || "Continue.", null);
        else begin(next, msgs);
      } catch (e: any) {
        updateTask(next.id, (t) => { t.status = "failed"; t.error = e.message; });
      }
    }
  } finally {
    syncLimitWaits();
    armStartTimer();
    armLimitTimer();
    refreshQueuedWhy();
  }
}

/** Task.queuedWhy: what each queued task waits for now (the holder may have changed), saved only on a change, no row. */
function refreshQueuedWhy() {
  for (const t of db.tasks) {
    const b = t.status === "queued" ? blocker(t) : null;
    const why = b ? queuedDetail(b, (t.projectId && db.projects.find((p) => p.id === t.projectId)?.name) || t.folder || "no project") : undefined;
    if (t.queuedWhy === why) continue;
    if (why) t.queuedWhy = why;
    else delete t.queuedWhy;
    saveTask(t, false);
  }
}

// ---------- scheduling: Task.startAt / startAfter (owner, 2026-11-18; builds use it) ----------
const waitsToStart = (t: Task) => t.status === "queued" && !t.startedAt && !!(t.startAt || t.startAfter);
let startTimer: NodeJS.Timeout | null = null;

/** One timer for the earliest startAt of a waiting task: it pumps the queue then (re-armed by every pump). */
function armStartTimer() {
  if (startTimer) clearTimeout(startTimer);
  startTimer = null;
  const next = Math.min(...db.tasks.filter((t) => waitsToStart(t) && t.startAt).map((t) => Date.parse(t.startAt!)).filter(Number.isFinite));
  if (!Number.isFinite(next)) return;
  startTimer = setTimeout(() => { startTimer = null; pumpQueue(); }, Math.min(Math.max(0, next - Date.now()) + 250, 2 ** 31 - 1));
  startTimer.unref();
}

/**
 * Waiting tasks: a startAt that has come and a startAfter task that is done or ready for review are cleared (a row says
 * what it waits for now, if anything); a startAfter task that failed, was stopped or deleted cancels the waiting task.
 */
function settleSchedules() {
  const at = Date.now();
  for (const t of db.tasks.filter(waitsToStart)) {
    const after = t.startAfter ? db.tasks.find((x) => x.id === t.startAfter) : undefined;
    const broken = t.startAfter ? afterBroken(after) : null;
    if (broken) { cancelWaiting(t, after?.title ?? null, broken); continue; }
    const timeDue = !!t.startAt && Date.parse(t.startAt) <= at;
    const afterDue = !!t.startAfter && afterDone(after);
    if (!timeDue && !afterDue) continue;
    updateTask(t.id, (x) => { if (timeDue) delete x.startAt; if (afterDue) delete x.startAfter; });
    const b = blocker(t);
    if (b) addEvent(t.id, { kind: "status", status: "queued", detail: queuedDetail(b, t.projectId ? getProject(t.projectId).name : t.folder ?? "no project") });
  }
}

/** The task a waiting task waited for failed, was stopped or deleted: it never starts (stopped, a row, a push). */
function cancelWaiting(t: Task, afterTitle: string | null, why: string) {
  const line = `${afterTitle ? `"${clip(afterTitle, 80)}"` : "The task it waited for"} ${why}, so it didn't start.`;
  updateTask(t.id, (x) => {
    x.status = "stopped";
    x.finishedAt = now();
    x.queuedMessages = [];
    x.lastText = `Cancelled: ${line}`;
    delete x.startAt;
    delete x.startAfter;
  });
  addEvent(t.id, { kind: "status", status: "stopped", detail: `Cancelled: ${line}` });
  void notify("failed", t, line, t.build ? "Build cancelled" : "Task cancelled");
}

/**
 * A task changed status: the queue runs when others wait for it (startAfter: start, or cancel), or when it stopped holding
 * Dull's queue or its line (paused or queued before, e.g. Mark done on a paused task).
 */
const lastStatus = new Map<string, TaskStatus>(db.tasks.map((t) => [t.id, t.status]));
onTaskSaved((t) => {
  const was = lastStatus.get(t.id);
  lastStatus.set(t.id, t.status);
  if (was === t.status) return;
  const freed = (was === "paused" || was === "queued") && !holdsDullQueue(t);
  if (freed || db.tasks.some((x) => x.startAfter === t.id && waitsToStart(x))) setImmediate(pumpQueue);
});

/**
 * PATCH /api/tasks/:id changed a waiting task's startAt / startAfter (e.g. Start now = both cleared): a row says what it
 * waits for now, then the queue runs (it starts when nothing holds it).
 */
export function reschedule(taskId: string): Task {
  const t = getTask(taskId);
  if (t.status !== "queued" || t.startedAt) return t;
  const b = blocker(t);
  if (b) addEvent(t.id, { kind: "status", status: "queued", detail: queuedDetail(b, t.projectId ? getProject(t.projectId).name : t.folder ?? "no project") });
  pumpQueue();
  return getTask(taskId);
}

// A paired machine said hello: its queued tasks may run now.
onMachineOnline(() => pumpQueue());

/** `lead` opens its status row (e.g. AUTO_STARTED). */
function queue(t: Task, b: Blocker, message?: string, lead?: string) {
  const waited = !!t.limitWait;
  const detail = queuedDetail(b, t.projectId ? getProject(t.projectId).name : t.folder ?? "no project");
  updateTask(t.id, (x) => {
    x.status = "queued";
    x.queuedWhy = detail;
    if (message) x.queuedMessages.push(message);
    if (b.kind === "plan") x.limitWait = limitWaitFrom(b, x.limitWait);
    else delete x.limitWait;
  });
  addEvent(t.id, { kind: "status", status: "queued", detail: lead ? `${lead}. ${detail}` : detail });
  if (b.kind === "time") armStartTimer();
  if (b.kind !== "plan") return;
  if (!waited) pushIfAllOut(t.id);
  armLimitTimer();
}

// ---------- plan limits (rules + texts in planLimit.ts; an extension has its say through gate / limitPush / resumeNow / limitHit) ----------
/** A task waits for a login at most this long between checks when no reset time is known. */
const LIMIT_RECHECK_MS = 5 * 60_000;

/** Open requests of a session that closes at a plan limit get this. */
const LIMIT_DENIAL = "Stopped: the usage limit was reached. The task continues later.";

/**
 * The coordinator's turn stopped at its login's plan limit: the login is out until the reset (a paired machine: its own
 * login, Machine.limit, d-0132; an extension's login: its limitHit marks it), and a row says so instead of the result (no
 * failed status, push or routine stat). A handoff turn of a task with nothing to do (`rest`: its status before that turn)
 * just ends the session: the task keeps its status. A paired machine's task waits for its login; an extension may take the
 * session over; else it waits for the reset. It resumes with a note either way.
 */
function limitHit(l: Live, hit: LimitInfo, m: SDKResultMessage, rest: TaskStatus | null) {
  const taskId = l.taskId;
  const machineId = l.remote ? taskMachine(getTask(taskId)) : null;
  const nowMs = Date.now();
  let ext: { name: string; takeOver(): boolean } | undefined;
  if (machineId) setMachineLimit(machineId, { until: limitUntil(hit.resetsAt, nowMs), at: now(), window: limitWindow(hit.window) });
  else ext = forExt(l, (e, s) => e.limitHit?.(s, hit) || undefined).find((x) => x !== undefined);
  if (!machineId && !ext) setUsage({ limitedUntil: limitUntil(hit.resetsAt, nowMs), limitedAt: now(), limitedWindow: limitWindow(hit.window) });
  const from = machineId ? machineName(machineId) : ext?.name ?? loginName();
  addEvent(taskId, { kind: "system", text: limitRow(from, hit.resetsAt, nowMs) });
  updateTask(taskId, (x) => {
    addResultCost(l, x, m); x.turns += m.num_turns; delete x.now; delete x.awaiting;
    if (rest) { x.status = rest; if (FINISHED_STATUSES.includes(rest)) x.finishedAt ??= now(); }
  });
  if (rest) return l.input.close(); // the next message wakes it (it waits for a login then)
  if (machineId) return waitAtLimit(l, from); // its machine's own login: nothing to move to
  if (ext?.takeOver()) return;
  waitAtLimit(l, from);
}

/**
 * Nothing to move to at a plan limit: the session closes (open requests denied, scripts stopped, asks forgotten) and the
 * task waits in the queue for its login (Task.limitWait, the all-out push, the reset timer). It resumes with the limit
 * note first, then what no turn took and the messages held meanwhile.
 */
function waitAtLimit(l: Live, from: string) {
  const taskId = l.taskId;
  const note = limitResumeNote({ login: from, ...stoppedWork(l, getTask(taskId)) });
  const held = closeForMove(l, false, LIMIT_DENIAL);
  clearAsks(coordinatorId(taskId));
  updateTask(taskId, (x) => {
    x.status = "queued";
    x.pending = x.pending.filter((p) => p.detached);
    x.queuedMessages.unshift(note, ...held);
  });
  settleSubAgents(taskId);
  const t = getTask(taskId);
  const b = blocker(t);
  if (b) queue(t, b);
  pumpQueue();
}

/**
 * The queue's plan gate: a task on a paired machine waits while that machine's own login is at its plan limit
 * (Machine.limit); one on this PC as the first extension's gate says, else while the server's login is out. Not a build
 * without a session: it runs its scripts first (one whose agent ran resumes that session, so it waits too).
 */
function planGate(t: Task): PlanGate | null {
  if (t.build && !t.sessionId) return null;
  const machineId = taskMachine(t);
  if (machineId !== LOCAL_MACHINE) {
    const m = findMachine(machineId);
    return m?.limit ? machineWait(m, Date.now(), machineCheckEvery(machineId)) : null;
  }
  for (const e of extensions()) {
    const g = e.gate?.(t); // the first extension that answers decides
    if (g) return g === "pass" ? null : g;
  }
  const nowMs = Date.now();
  const resetsAt = outUntil(db.usage, nowMs);
  return resetsAt ? { name: null, resetsAt, checkEveryMs: loginLimit.every(nowMs) } : null;
}

/** Task.limitWait for the blocker; `since` and `told` carry over from the wait it replaces. */
const limitWaitFrom = (b: PlanGate, prev: TaskLimitWait | undefined): TaskLimitWait => ({
  name: b.name, ...(b.loginKey ? { loginKey: b.loginKey } : {}), ...(b.machineId ? { machineId: b.machineId } : {}), resetsAt: b.resetsAt, checkEveryMs: b.checkEveryMs,
  since: prev?.since ?? now(), ...(prev?.told ? { told: true } : {}),
});
/** The saved wait still says what the gate says (login or machine, reset, the check's interval). */
const sameWait = (w: TaskLimitWait, g: PlanGate) =>
  (w.name ?? null) === g.name && w.loginKey === g.loginKey && w.machineId === g.machineId && w.resetsAt === g.resetsAt &&
  (w.checkEveryMs ?? null) === g.checkEveryMs;

/** Each queued task's limitWait follows its blocker: set while it waits at a plan limit, else dropped (a row names the new wait). */
function syncLimitWaits() {
  for (const t of db.tasks.filter((x) => x.status === "queued")) {
    const b = blocker(t);
    const w = t.limitWait;
    if (b?.kind !== "plan") {
      if (!w) continue;
      updateTask(t.id, (x) => { delete x.limitWait; });
      if (b) addEvent(t.id, { kind: "status", status: "queued", detail: queuedDetail(b, t.projectId ? getProject(t.projectId).name : t.folder ?? "no project") });
      continue;
    }
    if (w && sameWait(w, b)) continue;
    updateTask(t.id, (x) => { x.limitWait = limitWaitFrom(b, w); });
    if (!w) pushIfAllOut(t.id);
  }
}

/** The all-out push went out and no request on this PC went through since: a task that stops at the limit again is the same episode. */
let allOutTold = false;
/** The same per paired machine (its own login): its push went out and no request there went through since. */
const machineTold = new Set<string>();

/**
 * A task started waiting at a plan limit: the one Needs-you push (an extension's limitPush, else the server's login's).
 * A wait for a paired machine's own login: one push per episode of that machine ("Claude plan limit reached on Mac").
 */
function pushIfAllOut(taskId: string) {
  const t = getTask(taskId);
  const w = t.limitWait;
  if (!w || w.told) return;
  const nowMs = Date.now();
  if (w.machineId) {
    const id = w.machineId;
    const others = db.tasks.filter((x) => x.id !== taskId && x.status === "queued" && x.limitWait?.machineId === id);
    if (others.some((x) => x.limitWait!.told)) return;
    updateTask(taskId, (x) => { if (x.limitWait) x.limitWait.told = true; });
    if (machineTold.has(id)) return;
    machineTold.add(id);
    const { title, line } = machineOutPushText({ machine: machineName(id), resetsAt: w.resetsAt, waiting: others.length + 1, nowMs });
    return void notify("needsYou", t, line, title);
  }
  const ext = extensions().map((e) => e.limitPush?.(t)).find((p) => p !== undefined); // the first extension's say; false: it holds this push back
  if (ext === false || allOutTold) return; // one push per episode: only the wait that sent it is told
  updateTask(taskId, (x) => { if (x.limitWait) x.limitWait.told = true; });
  allOutTold = true;
  const others = db.tasks.filter((x) => x.id !== taskId && x.status === "queued" && x.limitWait && !x.limitWait.machineId);
  const { title, line } = ext ?? planOutPushText({ resetsAt: w.resetsAt, waiting: others.length + 1, nowMs });
  void notify("needsYou", t, line, title);
}

/** A request of the session went through (an ok result, an allowed rate_limit_event): its login's limit episode is over. */
function requestWent(l: Live) {
  if (!l.remote) { allOutTold = false; return; }
  const machineId = taskMachine(getTask(l.taskId));
  machineTold.delete(machineId);
  machineRequestWent(machineId);
}

/** A rate_limit_event of a session on a paired machine: one that went through may clear the machine's mark (machineLimitClears). */
function machineRateLimit(l: Live, info: SDKRateLimitInfo) {
  if (info.status === "rejected") return;
  requestWent(l);
  const machineId = taskMachine(getTask(l.taskId));
  const limit = findMachine(machineId)?.limit;
  if (!limit || !machineLimitClears(limit, info)) return;
  setMachineLimit(machineId, null);
  pumpForWaits();
}

let limitTimer: NodeJS.Timeout | null = null;
/** One timer for the earliest reset a queued task waits for (+1 s; unknown or past: a check in 5 minutes): it pumps the queue. */
function armLimitTimer() {
  if (limitTimer) clearTimeout(limitTimer);
  limitTimer = null;
  const nowMs = Date.now();
  const due = db.tasks
    .flatMap((t) => (t.status === "queued" && t.limitWait ? [Date.parse(t.limitWait.resetsAt ?? "")] : []))
    .map((ms) => (ms > nowMs ? ms + 1000 : nowMs + LIMIT_RECHECK_MS));
  if (!due.length) return;
  limitTimer = setTimeout(() => { limitTimer = null; pumpQueue(); }, Math.min(Math.min(...due) - nowMs, 2 ** 31 - 1));
  limitTimer.unref();
}

let limitPump: NodeJS.Timeout | null = null;
/** The queue runs soon (once per second at most) while a task waits at a plan limit: a login may be free now. */
export function pumpForWaits() {
  if (limitPump || !db.tasks.some((t) => t.status === "queued" && t.limitWait)) return;
  limitPump = setTimeout(() => { limitPump = null; pumpQueue(); }, 1000);
  limitPump.unref();
}
// A login's limit cleared or the login came back; or what a waiting task waits for changed (store.ts limitsChanged).
onLimitsChanged(() => pumpForWaits());
// A paired machine's limit mark cleared, or the check's view of it changed (limitCheck.ts).
onMachineCheck(() => pumpForWaits());
onTaskSaved((t) => {
  const w = t.status === "queued" ? t.limitWait : undefined;
  if (!w) return;
  const g = planGate(t);
  if (!g || !sameWait(w, g)) pumpForWaits();
});

/**
 * The owner's Resume now on a task held by a plan limit: the out marks it waits for go (an extension's resumeNow, else the
 * server's login; a paired machine's: resumeMachine) and the queue runs. A limit that still holds refuses the first request (no tokens) and
 * the task is held again.
 */
export function resumeNow(taskId: string): Task {
  const t = getTask(taskId);
  const w = t.status === "queued" ? t.limitWait : undefined;
  if (!w) throw badRequest("The task isn't held by a usage limit.");
  addEvent(taskId, { kind: "system", text: RESUME_NOW_ROW });
  const nowMs = Date.now();
  if (w.machineId) resumeMachine(w.machineId);
  else if (!extensions().map((e) => e.resumeNow?.(t)).some(Boolean) && outUntil(db.usage, nowMs)) loginLimit.resume(); // each extension's; none took it: the login's
  pumpQueue();
  return getTask(taskId);
}

// ---------- lifecycle ----------
const AUTO_STARTED = "Started by itself: 5 minutes without changes";

/** Now, but after every other autoQueuedAt: drafts that start by themselves in one go keep their order in Dull's queue. */
function nextAutoQueuedAt(): string {
  const last = Math.max(0, ...db.tasks.map((x) => (x.autoQueuedAt ? Date.parse(x.autoQueuedAt) : 0)).filter(Number.isFinite));
  return new Date(Math.max(Date.now(), last + 1)).toISOString();
}

/**
 * Start (or continue) a task. by "auto": a draft on Dull's own project started by itself 5 minutes after its last change
 * (autoStart.ts), a scheduled job's run or a follow-up it filed (schedules.ts): no ownerActed, and it joins its project's
 * line (Task.autoQueuedAt, queue.ts). `lead` opens an auto start's status row (default AUTO_STARTED).
 */
export function start(taskId: string, by: "owner" | "auto" = "owner", lead?: string): Task {
  const t = getTask(taskId);
  const auto = by === "auto";
  if (!auto) ownerActed(taskId);
  if (!t.projectId && !t.folder) throw badRequest("Pick a project or a folder first.");
  if (["running", "waiting", "queued"].includes(t.status)) throw badRequest("Task is already running or queued.");
  if (cleaning.has(taskId)) return message(taskId, "Continue.", false); // waits for its worktree's removal
  const folder = workFolder(t); // no folder on its computer (or gone on this PC): a 400 now, not a failure when it leaves the queue
  if (needsWorktree(t)) {
    if (taskMachine(t) !== LOCAL_MACHINE) throw badRequest(WORKTREE_HERE_ONLY);
    if (!gitToplevel(folder)) throw badRequest(`${folder} isn't in a git repository, so it can't get a worktree.`);
  }
  // Start on a failed build: its scripts run again from the failed step (a message asks an agent instead).
  if (t.build && t.error && !t.sessionId && t.turns === 0) updateTask(taskId, (x) => { x.error = null; });
  if (beginsAgain(t)) { // stopped in autopilot, or a worktree task before its first session: it carries on (no "Continue." message, which would open a session)
    const b = blocker(t, "message");
    if (b) queue(t, b);
    else begin(t, []);
    return getTask(taskId);
  }
  if (t.build && t.startedAt && !t.sessionId && t.turns === 0)
    throw badRequest("Nothing is left to run in this build: start a new one (Build again), or message it to ask an agent.");
  if (t.sessionId || t.startedAt) return message(taskId, "Continue.", false); // resumes (or continues fresh after a context reset)
  if (t.startAfter) {
    const e = startAfterError(t.startAfter, db.tasks, t.id);
    if (e) throw badRequest(e);
  }
  if (t.projectId && !t.build) t.title = withProjectPrefix(t.title, getProject(t.projectId).name); // before its session gets the title
  saveCustomRoutine(taskId); // the owner's custom routine joins the library when the task starts
  // Nested routines resolve now (latest version unless pinned) and never change under the agent; one state per node.
  resolveForRun(t);
  const routine = db.routines.find((r) => r.id === t.routine?.routineId);
  if (routine) { routine.stats.runs++; routine.stats.lastRunAt = now(); saveRoutine(routine); }
  if (auto) t.autoQueuedAt = nextAutoQueuedAt();
  else delete t.autoQueuedAt;
  saveTask(t);
  const row = auto ? lead ?? AUTO_STARTED : undefined;
  const b = blocker(t);
  if (b) { queue(t, b, undefined, row); return getTask(taskId); }
  begin(t, [], row);
  return getTask(taskId);
}

/**
 * Start the work: autopilot when the first step to do is a script, else the coordinator's session with the task prompt.
 * `lead` opens the "Started with routine" row (its own row before a worktree or autopilot). A Dull task that would share
 * Dull's checkout with another started Dull task gets its own worktree first (queue.ts dullCheckoutHolder).
 */
function begin(t: Task, extra: string[], lead?: string) {
  if (t.startAt || t.startAfter) updateTask(t.id, (x) => { delete x.startAt; delete x.startAfter; }); // its wait is over
  const holder = dullCheckoutHolder(t, db.tasks, selfProjectId());
  if (holder) {
    updateTask(t.id, (x) => { x.worktree = true; });
    t = getTask(t.id);
    addEvent(t.id, { kind: "system", text: `${taskRef(holder.num)} "${clip(holder.title, 80)}" works in Dull's checkout, so this task gets its own worktree.` });
  }
  const leadRow = () => { if (lead) addEvent(t.id, { kind: "status", status: "running", detail: lead }); };
  if (needsWorktree(t)) {
    workFolder(t); // a missing folder is a 400 now, not a failed creation later
    leadRow();
    void makeWorktree(t.id, extra);
    return;
  }
  const from = t.routine ? autopilotFrom(t.routine.steps, t.steps) : null;
  if (from) {
    workFolder(t); // a missing folder is a 400 now, not a failed script later
    leadRow();
    void autopilot(t.id, from, extra);
    return;
  }
  if (t.build) return buildStuck(t); // a build never opens a session by itself
  openFirst(t, [taskPrompt(t), ...extra]);
  const started = t.routine ? `Started with routine "${t.routine.name}"` : "Started on Auto: the coordinator picks the routine";
  addEvent(t.id, { kind: "status", status: "running", detail: lead ? `${lead}. ${started}` : started });
}

/**
 * A task's first session (begin, autopilot). With integrations on (integrationsOn), each one not ready is connected first
 * (design §4; at most 20 s, the task held like autopilot meanwhile), then their states go into the coordinator's brief and
 * first message. Other tasks open at once.
 */
function openFirst(t: Task, parts: string[]) {
  const ons = integrationsOn(t);
  if (!ons.length) return void open(t, parts.join("\n\n"), null);
  if (ons.every((i) => { const s = infoOf(i.id); return !s?.on || s.state === "ready"; })) return openChecked(t, parts, ons);
  workFolder(t); // a missing folder is a 400 now, not a failure after the check
  void checkThenOpen(t.id, parts, ons);
}

const checkingText = (ons: readonly Integration[]) => `Checking ${ons.map((i) => i.name).join(", ")}`;

async function checkThenOpen(taskId: string, parts: string[], ons: Integration[]) {
  const held: string[] = [];
  const checking = checkingText(ons);
  autopilots.set(taskId, held);
  updateTask(taskId, (x) => {
    x.status = "running"; x.error = null; x.finishedAt = null; x.startedAt ??= now();
    x.now = { agentId: coordinatorId(taskId), text: checking, since: now() };
  });
  await Promise.all(ons.map((i) => refreshIntegration(i.id, 20_000).catch(() => undefined)));
  if (autopilots.get(taskId) !== held) return;
  autopilots.delete(taskId);
  const t = db.tasks.find((x) => x.id === taskId);
  if (!t || t.status !== "running") return; // stopped (or deleted) meanwhile: no session
  try {
    if (t.now?.text === checking) updateTask(taskId, (x) => { delete x.now; });
    openChecked(getTask(taskId), [...parts, ...held], ons);
  } catch (e: any) {
    const error = String(e?.message ?? e);
    updateTask(taskId, (x) => { x.status = "failed"; x.error = error; x.finishedAt = now(); delete x.now; });
    addEvent(taskId, { kind: "error", message: error });
    addEvent(taskId, { kind: "status", status: "failed" });
    schedulePush(taskId, "failed");
    pumpQueue();
  }
}

/** The session opens with each start check's line; their facts then go into the coordinator's brief (merged) and a row each. */
function openChecked(t: Task, parts: string[], ons: readonly Integration[]) {
  const at = now();
  const checks = ons.map((i) => ({ name: i.name, ...startCheck(labelOf(i), infoOf(i.id) ?? { on: false, state: "off" }, at) }));
  open(t, [...parts, ...checks.map((c) => c.line)].join("\n\n"), null);
  const id = coordinatorId(t.id);
  try { updateBrief(id, { facts: checks.reduce((facts, c) => withCheckFact(facts, c.fact, c.name), parseBrief(readBrief(id).text).facts) }); }
  catch (e: any) { console.error(`brief ${id}:`, e?.message ?? e); }
  for (const c of checks) addEvent(t.id, { kind: "system", text: c.fact });
}

/**
 * A started task that never had a session (its autopilot was interrupted by a restart, or stopped) and whose next step is
 * a script: it continues with autopilot, which runs that script (again) before any session opens.
 */
const resumesAutopilot = (t: Task) =>
  !!t.startedAt && !t.sessionId && t.turns === 0 && !live.has(t.id) && !!t.routine && !(t.build && t.error) &&
  autopilotFrom(t.routine.steps, t.steps) !== null;

// ---------- worktree (Task.worktree, owner, 2026-11-21): made before anything runs in it ----------
const WORKTREE_HERE_ONLY = "Worktrees run on this computer only for now.";
const MAKING_WORKTREE = "Creating a worktree";
/** The task works in a git worktree that isn't made yet: begin makes it first. Never again once one was removed (worktreeRemoved). */
const needsWorktree = (t: Task) => !!t.worktree && !t.worktreeAt && !t.worktreeRemoved;

/**
 * A started task with no session that starts over with begin instead of a fresh session from the diary: its autopilot runs
 * on, or a worktree task never had a session (its worktree is made first when missing: the creation failed, or it was
 * stopped or cut off by a restart while making it; its first session gets the task prompt).
 */
const beginsAgain = (t: Task) =>
  resumesAutopilot(t) || (!!t.startedAt && !!t.worktree && !t.sessionId && t.turns === 0 && !live.has(t.id));

/** Worktrees are made one at a time, so two tasks never take the same free name. */
let worktreeChain: Promise<unknown> = Promise.resolve();
function serially<T>(run: () => Promise<T>): Promise<T> {
  const next = worktreeChain.then(run);
  worktreeChain = next.catch(() => {});
  return next;
}

/**
 * Make the task's worktree (worktree.ts createWorktree, no model call), then begin in it. The task is running meanwhile and
 * held like autopilot (`autopilots`: messages wait for the first session, a stop opens nothing, delete stops it). A stop
 * doesn't cut git short: a worktree made after it is kept for the next start. A failure fails the task; Start tries again.
 * Started again while still making it (stopped, then Start or a message): it runs on and begins when the worktree is ready.
 */
async function makeWorktree(taskId: string, extra: string[]) {
  const making = { agentId: coordinatorId(taskId), text: MAKING_WORKTREE, since: now() };
  const creating = autopilots.get(taskId);
  if (creating) {
    creating.push(...extra);
    updateTask(taskId, (x) => { x.status = "running"; x.error = null; x.finishedAt = null; x.now = making; });
    addEvent(taskId, { kind: "status", status: "running", detail: MAKING_WORKTREE });
    return;
  }
  const held: string[] = [];
  autopilots.set(taskId, held);
  updateTask(taskId, (x) => { x.status = "running"; x.error = null; x.finishedAt = null; x.startedAt ??= now(); x.now = making; });
  addEvent(taskId, { kind: "status", status: "running", detail: MAKING_WORKTREE });
  let made: Awaited<ReturnType<typeof createWorktree>> | null = null;
  let error = "";
  try {
    const t = getTask(taskId);
    const folder = workFolder(t);
    const title = (t.projectId && afterProjectPrefix(t.title, getProject(t.projectId).name)) || t.title;
    made = await serially(() => createWorktree(folder, title, { fallbackName: taskId, cleanup: "auto" }));
  } catch (e: any) {
    error = String(e?.message ?? e);
  }
  if (autopilots.get(taskId) !== held) return;
  autopilots.delete(taskId);
  const t = db.tasks.find((x) => x.id === taskId);
  if (!t) return made ? void removeDeleted(taskId, made.worktree) : console.error(`[${taskId}] deleted while making its worktree: ${error}`);
  const waiting = [...extra, ...held];
  if (t.status === "queued" && waiting.length) updateTask(taskId, (x) => { x.queuedMessages.push(...waiting); }); // started again, then queued
  if (!made) {
    addEvent(taskId, { kind: "error", message: `Couldn't create the worktree: ${clip(oneLine(error), 500)}` });
    if (t.status !== "running") return; // stopped meanwhile (or waiting in the queue: it tries again when it leaves)
    updateTask(taskId, (x) => { x.status = "failed"; x.error = error; x.finishedAt = now(); delete x.now; });
    addEvent(taskId, { kind: "status", status: "failed", detail: "No worktree, so nothing ran" });
    schedulePush(taskId, "failed");
    pumpQueue();
    return;
  }
  const wt = made.worktree;
  updateTask(taskId, (x) => { x.worktreeAt = wt; delete x.now; });
  addEvent(taskId, { kind: "system", text: made.row });
  if (t.status !== "running") return; // stopped meanwhile: nothing opens; the next start begins in the worktree
  try {
    begin(getTask(taskId), waiting);
  } catch (e: any) {
    const msg = String(e?.message ?? e);
    updateTask(taskId, (x) => { x.status = "failed"; x.error = msg; x.finishedAt = now(); delete x.now; });
    addEvent(taskId, { kind: "error", message: msg });
    addEvent(taskId, { kind: "status", status: "failed" });
    schedulePush(taskId, "failed");
    pumpQueue();
  }
}

// ---------- worktree cleanup (owner, 2026-11-21; PRODUCT §20; rules and texts in cleanup.ts) ----------
/** A done task's settle before its "auto" worktree goes (in memory: recover arms them again). */
const settleTimers = new Map<string, NodeJS.Timeout>();
/** How long a removal or a move waits for the task's session (and scripts) to end. */
const SESSION_END_MS = 60_000;

onTaskSaved((t) => {
  if (!settles(t)) cancelSettle(t.id);
  else if (!settleTimers.has(t.id)) armSettle(t.id);
});

function armSettle(taskId: string, delay = settleDelay(getTask(taskId).finishedAt, Date.now())) {
  cancelSettle(taskId);
  const timer = setTimeout(() => {
    settleTimers.delete(taskId);
    const t = db.tasks.find((x) => x.id === taskId);
    if (!t) return;
    const busy = sessionBusy(live.get(taskId)) || subAgentsBusy(taskId) || scriptsBusy(taskId) || autopilots.has(taskId);
    const action = settleAction(t, { busy, cleaning: cleaning.has(taskId) });
    if (action === "later") armSettle(taskId, settleRetryMs());
    else if (action === "remove") void cleanUp(taskId, "done");
  }, delay);
  timer.unref();
  settleTimers.set(taskId, timer);
}

function cancelSettle(taskId: string) {
  clearTimeout(settleTimers.get(taskId));
  settleTimers.delete(taskId);
}

/** Resolves once no session, autopilot or script holds the task; false when one still does after `ms`. */
async function untilIdle(taskId: string, ms = SESSION_END_MS): Promise<boolean> {
  const until = Date.now() + ms;
  while (live.has(taskId) || autopilots.has(taskId) || scriptsBusy(taskId)) {
    if (Date.now() > until) return false;
    await sleep(200);
  }
  return true;
}

/**
 * Remove the task's worktree when the trigger's rule says so (cleanup.ts removesItself; "tool" = the coordinator's
 * remove_worktree). Its session closes and the removal waits until it has ended (and any script), then runs on the one
 * git chain (`serially`) with worktree.ts's safety checks. Messages meanwhile wait in `cleaning` and go on afterwards, to
 * a session in the main checkout. Kept (uncommitted or unpushed work, or the session didn't end): a row, and it turns "ask".
 */
async function cleanUp(taskId: string, trigger: CleanupTrigger | "tool") {
  const t = db.tasks.find((x) => x.id === taskId);
  const wt = t?.worktreeAt;
  if (!t || !wt || cleaning.has(taskId) || taskMachine(t) !== LOCAL_MACHINE) return;
  if (trigger !== "tool" && !removesItself(wt, trigger)) return;
  cancelSettle(taskId);
  const held: string[] = [];
  cleaning.set(taskId, held);
  let row = notEndedRow(wt);
  let removed = false;
  try {
    const l = live.get(taskId);
    // what its session didn't take yet goes on after the removal (a stop drops it, like the held messages); while input
    // waits the session closes at once, or the CLI would start a turn on it in the worktree
    const carry = l !== undefined && !l.stopRequested;
    const waits = carry && l.inputs.length > 0;
    if (carry) held.push(...leftovers(l));
    closeSession(taskId);
    if (waits) l.q.close();
    if (await untilIdle(taskId)) ({ row, removed } = await serially(() => removeWorktree(wt)));
  } catch (e: any) {
    row = `Worktree kept: ${clip(oneLine(String(e?.message ?? e)), 300)}`;
  }
  if (cleaning.get(taskId) === held) cleaning.delete(taskId);
  if (!db.tasks.some((x) => x.id === taskId)) return void console.log(`[${taskId}] deleted while its worktree was being removed: ${row}`);
  updateTask(taskId, (x) => {
    if (x.worktreeAt?.path !== wt.path) return;
    if (!removed) { x.worktreeAt = { ...x.worktreeAt, cleanup: "ask" }; return; }
    delete x.worktreeAt;
    x.worktreeRemoved = { path: wt.path, branch: wt.branch, at: now(), ...(trigger === "tool" ? { told: true } : {}) };
  });
  addEvent(taskId, { kind: "system", text: row });
  if (held.length) deliverHeld(taskId, held);
}

/** The task was deleted: its worktree goes whatever its cleanup (the safety checks still apply), once nothing runs in it. Logged only. */
async function removeDeleted(taskId: string, wt: TaskWorktree) {
  const row = (await untilIdle(taskId))
    ? await serially(() => removeWorktree(wt)).then((r) => r.row, (e: Error) => `Worktree kept: ${e.message}`)
    : notEndedRow(wt);
  console.log(`[${taskId}] deleted: ${row}`);
}

/** Messages that waited for a removal or a move: one delivery (a wake in the main checkout, or into the moved session). */
function deliverHeld(taskId: string, held: string[]) {
  try {
    deliver(getTask(taskId), held.join("\n\n"), null);
  } catch (e: any) {
    addEvent(taskId, { kind: "error", message: `Couldn't deliver the messages that waited: ${clip(oneLine(String(e?.message ?? e)), 300)}` });
  }
}

/** remove_worktree's removal, at a turn's end that leaves the task no longer working. A plain Stop drops it (the worktree stays). */
function removeAfterTurn(l: Live, stopped: boolean) {
  if (!l.removeAtEnd) return;
  if (stopped) return void (l.removeAtEnd = false);
  const t = db.tasks.find((x) => x.id === l.taskId);
  if (!t || sessionBusy(l) || subAgentsBusy(t.id) || !(isTurnEnd(t.status) || t.status === "failed")) return; // a later turn end
  l.removeAtEnd = false;
  void cleanUp(t.id, "tool");
}

/**
 * new_worktree's turn ended: the session closes and resumes at once in the new worktree (same session id: a resume works
 * from any cwd, data/notes/t_AbCd1234/resume-cwd.md), with a short note first. Housekeeping: the status stays running, no
 * result or status row, no push. Input no turn took (the session then closes at once: a turn on it would run in the main
 * checkout) and messages that wait in `cleaning` meanwhile go along with the note.
 */
function moveSession(l: Live, wt: TaskWorktree) {
  const taskId = l.taskId;
  const held = closeForMove(l, false, MOVING_DENIAL);
  cleaning.set(taskId, held);
  void Promise.race([l.ended, sleep(SESSION_END_MS)]).then(() => {
    if (cleaning.get(taskId) === held) cleaning.delete(taskId);
    const t = db.tasks.find((x) => x.id === taskId);
    if (!t) return;
    recheckExt(t);
    if (t.status !== "running") return void (held.length && deliverHeld(taskId, held)); // stopped meanwhile: the next session opens in the worktree
    try {
      open(t, [movedNote(wt), ...held].join("\n\n"), null);
    } catch (e) {
      reopenFailed(taskId, e);
    }
  });
}

/**
 * new_worktree's move didn't happen (its turn failed or was stopped): this session, still in the main checkout, ends, so the
 * next message resumes in the worktree. Input no turn took, and messages meanwhile, go there once it has ended.
 */
function endDroppedMove(l: Live) {
  const taskId = l.taskId;
  const held = closeForMove(l, false, MOVING_DENIAL);
  if (getTask(taskId).pending.some((p) => !p.detached)) updateTask(taskId, (x) => { x.pending = x.pending.filter((p) => p.detached); }); // their requests were denied
  recheckExt(getTask(taskId));
  cleaning.set(taskId, held);
  void Promise.race([l.ended, sleep(SESSION_END_MS)]).then(() => {
    if (cleaning.get(taskId) === held) cleaning.delete(taskId);
    if (held.length && db.tasks.some((x) => x.id === taskId)) deliverHeld(taskId, held);
  });
}

const toolReply = (text: string, isError = false) => ({ content: [{ type: "text" as const, text }], ...(isError ? { isError: true } : {}) });

/** This PC's coordinators: remove_worktree while the task has a worktree, new_worktree once its worktree was removed. */
function worktreeTools(taskId: string): SdkMcpToolDefinition<any>[] {
  const t = getTask(taskId);
  if (taskMachine(t) !== LOCAL_MACHINE) return [];
  return t.worktreeAt ? [removeWorktreeTool(taskId)] : t.worktreeRemoved ? [newWorktreeTool(taskId)] : [];
}

/** Tasks whose coordinator's new_worktree is making one (one at a time per task). */
const makingWorktree = new Set<string>();

const newWorktreeTool = (taskId: string) =>
  tool("new_worktree",
    "Make a new git worktree for this task (the server does it with git) and move your session into it. Use it on a " +
    "follow-up that needs code changes after your worktree was removed. Your session moves when this turn ends: end your " +
    "turn right after it with one short line; you then carry on in the worktree, same conversation. It is not removed by " +
    "itself: before you finish, ask the owner with AskUserQuestion whether to remove it, and on yes call mcp__dull__remove_worktree.",
    {
      base: z.string().optional()
        .describe('What it branches from: a pushed branch to continue it, e.g. "origin/feature/x"; default the repo\'s usual base, as at the task\'s start'),
      branch: z.string().optional().describe('The new branch\'s name, e.g. "feature/x-follow-up"; default "worktree-<name>"'),
    },
    async ({ base, branch }) => {
      const t = getTask(taskId);
      const l = live.get(taskId);
      if (!l || l.input.closed) return toolReply("Your session is closing.", true);
      if (t.worktreeAt || makingWorktree.has(taskId)) return toolReply(`This task has a worktree already${t.worktreeAt ? `: ${t.worktreeAt.folder}` : ""}.`, true);
      if (l.background.size || subAgentsBusy(taskId))
        return toolReply("Sub-agents are still running, and moving the session would end them. Call new_worktree again once they have finished.", true);
      let folder: string;
      try { folder = workFolder(t); } catch (e: any) { return toolReply(String(e?.message ?? e), true); }
      if (!gitToplevel(folder)) return toolReply(`${folder} isn't in a git repository, so it can't get a worktree.`, true);
      const title = (t.projectId && afterProjectPrefix(t.title, getProject(t.projectId).name)) || t.title;
      makingWorktree.add(taskId);
      let made: Awaited<ReturnType<typeof createWorktree>>;
      try {
        made = await serially(() => createWorktree(folder, title, { fallbackName: taskId, base, branch, cleanup: "ask" }));
      } catch (e: any) {
        return toolReply(`Couldn't create the worktree: ${clip(oneLine(String(e?.message ?? e)), 500)}`, true);
      } finally {
        makingWorktree.delete(taskId);
      }
      const wt = made.worktree;
      if (!db.tasks.some((x) => x.id === taskId)) { void removeDeleted(taskId, wt); return toolReply("The task was deleted.", true); }
      updateTask(taskId, (x) => { x.worktreeAt = wt; });
      addEvent(taskId, { kind: "system", text: made.row });
      if (live.get(taskId) === l && !l.input.closed && !l.stopRequested) l.moveTo = wt; // else the next session opens there
      return toolReply(movingResult(wt));
    },
    { alwaysLoad: true });

const removeWorktreeTool = (taskId: string) =>
  tool("remove_worktree",
    "Remove this task's git worktree and its branch, after the owner said yes (AskUserQuestion). Only when nothing in it is " +
    "uncommitted or on no remote: else you get what is left, to commit and push, or to tell the owner. It goes when your " +
    "turn ends with the task finished or paused; a follow-up then works in the main checkout.",
    {},
    async () => {
      const t = getTask(taskId);
      const l = live.get(taskId);
      const wt = t.worktreeAt;
      if (!wt) return toolReply("This task has no worktree now.", true);
      if (!l || l.input.closed) return toolReply("Your session is closing.", true);
      const s = await worktreeSafety(wt);
      if (!s.safe) return toolReply(`Not removed: ${s.why.join(", ")}. Commit and push what should stay (or tell the owner), then call remove_worktree again.`, true);
      if (live.get(taskId) !== l || l.input.closed) return toolReply("Your session is closing.", true);
      l.removeAtEnd = true;
      return toolReply(removingResult(taskFolder({ ...t, worktreeAt: undefined }, t.projectId ? getProject(t.projectId) : null) ?? ""));
    },
    { alwaysLoad: true });

/**
 * Autopilot (docs/NESTED.md §2; owner, 2026-11-14): the first step to do is a script, so the server runs the script steps
 * before any session opens. The task is running meanwhile (it holds its slot and its project). When every step is done or
 * skipped after it, the task finishes with no agent session; else the coordinator opens with the results, and with the
 * messages that waited. A stop kills the script and opens nothing.
 */
async function autopilot(taskId: string, fromId: string, extra: string[]) {
  const mine: string[] = [];
  autopilots.set(taskId, mine);
  const build = !!getTask(taskId).build;
  updateTask(taskId, (x) => { x.status = "running"; x.error = null; x.finishedAt = null; x.startedAt ??= now(); if (build) x.etaAt = buildEta(x); });
  addEvent(taskId, { kind: "status", status: "running", detail: build ? "Build: running scripts, no agent" : "Autopilot: running scripts" });
  let runs: ScriptResult[] = [];
  try {
    runs = build ? await buildRuns(taskId, fromId) : await runChain(taskId, fromId, "autopilot");
  } catch (e: any) {
    console.error(`[${taskId}] autopilot: ${e?.message ?? e}`);
  }
  if (autopilots.get(taskId) !== mine) return; // replaced: the task moved to another computer and its scripts run there
  const held = mine;
  autopilots.delete(taskId);
  const t = db.tasks.find((x) => x.id === taskId);
  if (!t || t.status !== "running") return; // stopped (or deleted) meanwhile: no session
  const messages = [...extra, ...held];
  if (t.build) return endBuild(t, runs, messages);
  try {
    if (!messages.length && runs.length && t.steps.every((s) => s.status === "done" || s.status === "skipped")) return finishByScripts(t, runs);
    const note = runs.length ? autopilotNote(t.routine?.steps ?? [], t.steps, runs) : null;
    if (note) addEvent(taskId, { kind: "system", text: note.headline });
    openFirst(t, [taskPrompt(t), ...messages, ...(note ? [note.text] : [])]);
  } catch (e: any) {
    const error = String(e?.message ?? e);
    updateTask(taskId, (x) => { x.status = "failed"; x.error = error; delete x.now; });
    addEvent(taskId, { kind: "error", message: error });
    addEvent(taskId, { kind: "status", status: "failed" });
    schedulePush(taskId, "failed");
    pumpQueue();
  }
}

/**
 * Autopilot ran every step (the caller checked: each one done or skipped): the task finishes done, like a turn that ends
 * with every step done, with a report for the phone.
 */
function finishByScripts(t: Task, runs: ScriptRun[]) {
  const at = now();
  const bullets = autopilotDoneBullets(t.routine?.steps ?? [], runs);
  recordReport(t.id, { stepId: TASK_STEP, status: "done", bullets, etaAt: at, source: "script", at }, (x) => {
    x.status = "done";
    x.finishedAt = at;
    x.etaAt = at;
    x.lastText = x.result?.summary ?? bullets[0];
    delete x.now;
  });
  const done = getTask(t.id);
  bumpDoneOnce(done);
  addEvent(t.id, { kind: "status", status: "done", detail: t.build ? "Build ready: every step ran as a script" : "Every step ran as a script" });
  endMigration(done, FINISHED_ROW, false);
  schedulePush(t.id, "done");
  pumpQueue();
}

// ---------- builds (docs/PRODUCT.md §18): scripts only, never a session by itself ----------
/** A build's expected end from its usual duration (shared/params.ts usualBuildMs); null when it has no done run yet. */
function buildEta(t: Task): string | null {
  const routine = db.routines.find((r) => r.id === t.routine?.routineId);
  const ms = routine ? usualBuildMs(db.tasks, routine, t.params) : null;
  return ms === null ? null : new Date(Date.now() + ms).toISOString();
}

/**
 * A build's run: its before-script on this PC first (Routine.build.before, every time a run starts or resumes), then every
 * script step from `fromId` on, batch by batch (parallel steps at the same time, docs/PARALLEL.md §3; an "ask before
 * continuing" flag or a nested parallel member doesn't stop a build: it goes on from the next open step), until a run
 * doesn't pass or the task stops.
 */
async function buildRuns(taskId: string, fromId: string): Promise<ScriptResult[]> {
  const t = getTask(taskId);
  const runs: ScriptResult[] = [];
  const before = db.routines.find((r) => r.id === t.routine?.routineId)?.build?.before;
  if (before) {
    const project = t.projectId ? db.projects.find((p) => p.id === t.projectId) : undefined;
    const run = await runBefore(t, before, project?.path || null);
    runs.push(run);
    if (run.outcome !== "ok") return runs;
  }
  for (let from: string | null = fromId; from;) {
    if (db.tasks.find((x) => x.id === taskId)?.status !== "running") break;
    const chain = await runChain(taskId, from, "autopilot");
    runs.push(...chain);
    if (!chain.length || chain.some((r) => r.outcome !== "ok")) break;
    const cur = db.tasks.find((x) => x.id === taskId);
    from = cur?.routine ? autopilotFrom(cur.routine.steps, cur.steps) : null;
  }
  return runs;
}

/**
 * A build's scripts are over (the task still running): a run that didn't pass fails it, every step done finishes it, and
 * nothing opens a session. Messages that came meanwhile go to a coordinator after that (someone asked an agent).
 */
function endBuild(t: Task, runs: ScriptResult[], messages: string[]) {
  const bad = runs.find((r) => r.outcome !== "ok"); // a parallel batch may have several: the first one says why
  if (bad) {
    const what = bad.stepId === BEFORE_STEP ? "Before the build" : findStep(t.routine?.steps ?? [], bad.stepId)?.title ?? bad.stepId;
    failBuild(t, buildFailure(what, outcomeText(bad), bad.scan.line));
  } else if (t.steps.every((s) => s.status === "done" || s.status === "skipped")) finishByScripts(t, runs);
  else return buildStuck(t, messages);
  if (messages.length) wakeForBuild(t.id, messages);
}

/** A build whose next step isn't a script (its routine changed since): it fails instead of opening a session. */
function buildStuck(t: Task, messages: string[] = []) {
  const next = flatSteps(t.routine?.steps ?? []).find((f) => !f.step.steps?.length && !["done", "skipped"].includes(t.steps.find((s) => s.stepId === f.step.id)?.status ?? "pending"));
  if (!next) finishByScripts(t, []);
  else failBuild(t, `Step ${next.number} "${clip(next.step.title, 60)}" isn't a script step: a build runs scripts only.`);
  if (messages.length) wakeForBuild(t.id, messages);
}

function failBuild(t: Task, error: string) {
  updateTask(t.id, (x) => { x.status = "failed"; x.error = error; x.finishedAt = now(); x.etaAt = null; delete x.now; });
  addEvent(t.id, { kind: "error", message: error });
  addEvent(t.id, { kind: "status", status: "failed", detail: "Build failed (no agent opened)" });
  bumpRoutineStat(getTask(t.id), "failed");
  schedulePush(t.id, "failed");
  pumpQueue();
}

/** Messages that waited for a build's scripts: they open a coordinator now, as a message to the finished build would. */
function wakeForBuild(taskId: string, messages: string[]) {
  try {
    deliver(getTask(taskId), messages.join("\n\n"), null);
  } catch (e: any) {
    addEvent(taskId, { kind: "error", message: `Couldn't open an agent for the messages: ${clip(oneLine(String(e?.message ?? e)), 300)}` });
  }
}

/** What a coordinator opened on a build no agent touched reads first: its script runs (the latest of each) and how it ended. */
function buildLeadFor(t: Task): string {
  const latest = new Map<string, ScriptRun>();
  for (const e of readEvents(t.id)) if (e.event.kind === "script") latest.set(e.event.run.stepId, e.event.run);
  const steps = t.routine?.steps ?? [];
  const order = [BEFORE_STEP, ...flatSteps(steps).map((f) => f.step.id)];
  const runs = order.flatMap((id) => { const r = latest.get(id); return r ? [r] : []; });
  return buildLead(t, machineName(taskMachine(t)), runLines(steps, runs));
}

/**
 * The folder a task works in (its worktree's once made, else its project's folder on the task's computer, else
 * Task.folder); 400 when there is none or it is gone. A paired machine's folder isn't on this PC: its runner checks it
 * (inside its roots) when the session opens.
 */
export function workFolder(t: Task): string {
  const project = t.projectId ? getProject(t.projectId) : null;
  const machineId = taskMachine(t);
  const cwd = taskFolder(t, project);
  if (!cwd) throw badRequest(project ? `${project.name} has no folder on ${machineName(machineId)}.` : "Pick a project or a folder first.");
  if (machineId === LOCAL_MACHINE && !fs.existsSync(cwd))
    throw badRequest(t.worktreeAt ? `Worktree folder not found: ${cwd}` : project ? `Project folder not found: ${cwd}` : `Folder not found: ${cwd}`);
  return cwd;
}

/** A paired machine's credentials folder as its runner reported it (null: none reported); undefined for this PC. */
const machineCredsDir = (machineId: string) => (machineId === LOCAL_MACHINE ? undefined : findMachine(machineId)?.credsDir ?? null);

/**
 * The tools of a task's prompt and auto-approve rules. On a paired machine: only the CLIs its runner found there
 * (Machine.tools), with that machine's path as the command and its credentials folder in place of this PC's in the
 * notes (docs/MACHINES.md §1, §5); notes describe this PC, so they stay out. Dull's own work never gets a tool an integration
 * needs (owner: "Dull's own work never goes to the fleet").
 */
export function taskCaps(t: Task, project: ReturnType<typeof getProject> | null) {
  const self = selfTask(t);
  const caps = capsForProject(db.capabilities, project).filter((c) => !self || !integrationTool(c));
  const machineId = taskMachine(t);
  if (machineId === LOCAL_MACHINE) return caps;
  const tools = findMachine(machineId)?.tools ?? [];
  const local = (s: string) => withCredsDir(s, db.guard.protectedPaths, machineCredsDir(machineId));
  return caps.flatMap((c) => {
    const hit = c.kind === "cli" ? tools.find((x) => x.capabilityId === c.id && x.found && x.path) : undefined;
    return hit ? [{ ...c, command: hit.path!, description: local(c.description), usage: local(c.usage) }] : [];
  });
}

/**
 * The integrations on for a task (docs/INTEGRATIONS.md): its coordinator gets their prompt section and tools
 * (integrations/tools.ts, reports.ts) and their report gate. On here, never Dull's own work, and one with requiresTool only
 * where that tool is among the task's tools (taskCaps: a tool scoped to some projects, or missing on a paired machine,
 * scopes the integration the same way).
 */
export function integrationsOn(t: Task): Integration[] {
  const active = activeIntegrations();
  if (!active.length || selfTask(t)) return [];
  const caps = taskCaps(t, t.projectId ? db.projects.find((p) => p.id === t.projectId) ?? null : null);
  return active.filter((i) => !i.manifest.requiresTool || caps.some((c) => toolMatches(c, i.manifest.requiresTool!)));
}

/** integrationsOn as the gates need it (Live.integrations). */
const onIntegrations = (t: Task): OnIntegration[] =>
  integrationsOn(t).map((i) => ({ id: i.id, name: i.name, prefix: i.prefix, reportRequired: !!i.manifest.report?.required }));

/**
 * The seam (docs/MACHINES.md §1): this PC runs the SDK's query(); a paired machine runs it through its runner, with the
 * same options (whitelisted there), the same canUseTool and MCP server (relayed), and its own guard hook (blocks come back
 * through guardBlocked).
 */
function runQuery(t: Task, l: Live, params: { prompt: AsyncIterable<SDKUserMessage>; options: Options }): AgentQuery {
  const machineId = taskMachine(t);
  if (machineId === LOCAL_MACHINE) return query(params);
  // a migration landing there: its notes folder goes first (notes_put; the `open` frame follows once the relays connect)
  sendNotesBeforeOpen(db.tasks.find((x) => x.id === t.id) ?? t, machineId);
  return new RemoteQuery(machineId, t.id, params, {
    onGuardBlock: (b) => guardBlocked(t.id, b.agentId, String(b.tool), b.input, b.reason ?? null),
    onLost: (_reason, busy) => machineLost(l, busy),
  });
}

/**
 * A paired machine's connection went away while this session was open (RemoteQuery, before its query ends). A working task
 * pauses, like a server restart does it (recover): the live entry goes first (the ending query's consume loop then leaves
 * the task alone), the task waits in the queue with a resume note first (+ messages held meanwhile), the owner's open
 * requests are dropped (asked again), asks and awaited replies are forgotten, a run_script there ends (stopped), a row says
 * so, the coordinator and its sub-agents sleep. The queue's machine blocker holds it until the machine says hello again;
 * then pumpQueue resumes the session there (resume: sessionId, the wake path). An idle session just ends (offline.ts).
 * No pumpQueue here: the connection is still being torn down (the machine reads online until onMachineOffline).
 */
function machineLost(l: Live, busy: boolean) {
  if (live.get(l.taskId) !== l) return;
  const t = db.tasks.find((x) => x.id === l.taskId);
  if (!t) return;
  if (t.migration) { // the handover can't finish there: it lands now (no confirmation possible)
    const a = decide(t.migration, { kind: "source-offline" }, migrationView(t), MIGRATE);
    if (a.do === "land") return land(t, a.how, { closeNow: true, pump: false });
  }
  const view = { busy, asks: l.resolvers.size, background: l.background.size, turnActive: l.turnActive, handoff: !!l.handoff };
  if (offlineAction(t.status, view) === "quiet") return;
  const machineId = taskMachine(t);
  const name = machineName(machineId);
  live.delete(t.id);
  syncQueued(t.id);
  if (l.idleTimer) clearTimeout(l.idleTimer);
  if (l.nowTimer) clearTimeout(l.nowTimer);
  l.nextNow = undefined;
  l.resolvers.clear(); // gone with the machine (the query aborts them): no "cancelled" rows; the agent asks again
  l.input.close();
  stopScripts(t.id);
  clearAsks(coordinatorId(t.id));
  ownerAsked.delete(t.id);
  const held = l.held.splice(0);
  updateTask(t.id, (x) => {
    x.status = "queued";
    x.pending = x.pending.filter((p) => p.detached);
    delete x.now;
    delete x.awaiting;
    x.queuedMessages.unshift(offlineNote(name, isMac(machineId)), ...held);
  });
  addEvent(t.id, { kind: "system", text: offlineRow(name) });
  const why = findMachine(machineId)?.status === "revoked" ? "revoked" : "offline";
  addEvent(t.id, { kind: "status", status: "queued", detail: queuedDetail({ kind: "machine", machine: { name, why } }, "") });
  settleSubAgents(t.id);
}

// A paired machine's connection ended: tasks in autopilot there (scripts, no session) wait for it too; their scripts run
// again when it is back (resumesAutopilot). Then the queue: that machine's slots are free (its tasks wait for it).
onMachineOffline((machineId) => {
  for (const [taskId, held] of autopilots) {
    const t = db.tasks.find((x) => x.id === taskId);
    if (!t || t.status !== "running" || taskMachine(t) !== machineId) continue;
    const name = machineName(machineId);
    stopScripts(taskId);
    updateTask(taskId, (x) => { x.status = "queued"; delete x.now; x.queuedMessages.push(...held.splice(0)); });
    addEvent(taskId, { kind: "system", text: `${offlineRow(name)} Its scripts run again when it is back.` });
    addEvent(taskId, { kind: "status", status: "queued", detail: queuedDetail({ kind: "machine", machine: { name, why: "offline" } }, "") });
  }
  // Migrations away from it without a live session there (machineLost handled those): they land now, without a handover.
  for (const t of db.tasks) if (t.migration && taskMachine(t) === machineId && !live.has(t.id)) migrationStep(t.id, { kind: "source-offline" });
  pumpQueue();
});

// A migration's target came online: a scheduled one (keep) applies its `when` from now. A machine removed: none go there.
onMachineOnline((machineId) => {
  for (const t of db.tasks) if (t.migration?.to === machineId && t.migration.phase === "scheduled") migrationStep(t.id, { kind: "schedule" });
});
onMachineRemoved((machineId, name) => {
  for (const t of db.tasks) if (t.migration?.to === machineId) endMigration(t, cancelledRow(name));
});

/**
 * Start a session process. mode: start = a new task (firstMessage = the task prompt); wake = the session was closed and a
 * message resumes it (the brief + current state go in front of the message, and a system row); fresh = a new session after
 * a context reset (firstMessage is already the continuation note).
 */
function open(
  t: Task, firstMessage: string, shownAsUser: UserRow | null, mode: "start" | "wake" | "fresh" = "start", carry?: { id: string; value: unknown },
): TaskEventEnvelope | undefined {
  if (needsWorktree(t)) throw new Error("Its worktree isn't made yet.");
  const project = t.projectId ? getProject(t.projectId) : null;
  const cwd = workFolder(t);
  const wake = mode === "wake";
  const input = inputQueue();
  let markEnded!: () => void;
  const ended = new Promise<void>((resolve) => (markEnded = resolve));
  // each extension's say on the session (first: before anything of it exists), e.g. the login it runs on
  const local = taskMachine(t) === LOCAL_MACHINE;
  const plans: (SessionPlan & { ext: string })[] = [];
  for (const e of extensions()) {
    const p = e.sessionPlan?.(t, { mode, local, ...(carry?.id === e.id ? { carry: carry.value } : {}) });
    if (p) plans.push({ ...p, ext: e.id });
  }
  const ext: Record<string, unknown> = Object.fromEntries(plans.filter((p) => p.data !== undefined).map((p) => [p.ext, p.data]));
  const loginKey = plans.find((p) => p.loginKey)?.loginKey ?? null;
  const envOf = (base: Record<string, string | undefined>) => plans.reduce((e, p) => (p.env ? p.env(e) : e), base);
  const l: Live = {
    taskId: t.id, q: null as unknown as AgentQuery, remote: !local, ext, loginKey, input, resolvers: new Map(), hiddenToolIds: new Set(),
    stopRequested: false, lastResultWasError: false, idleTimer: null, announced: false,
    agentCalls: new Map(), subByToolUse: new Map(), subCtx: new Map(), migrationAsked: new Set(), nextNow: undefined, nowTimer: null, turnActive: true, background: new Set(), bgTasks: [], bgSettle: null,
    handoff: null, handoffRode: false, handoffNoticed: false, held: [], fresh: mode === "fresh", said: false, leadIn: [], askContexts: new Map(), shellCwds: new Map(), permModes: new Map(),
    // a session opened during a handover (a wake, a context reset) gets the request on its next tool call or at its turn's end
    migration: t.migration?.phase === "handover" ? { delivered: false, ownTurn: false, interrupting: false } : null,
    limit: null,
    inputs: [], lifecycle: false, taken: new Set(), tookIn: new Set(), acked: new Set(), diverting: false, ended, markEnded, integrations: onIntegrations(t), reportSentBack: false,
    resumed: !!t.sessionId, costSeen: null, // resumed: exactly when the `resume` option below is set
  };
  live.set(t.id, l);
  syncQueued(t.id);
  const coordinator = db.settings.models.coordinator;
  const effort = t.effort ?? coordinator.effort;
  // Working notes: this PC's sessions get the app-owned folder (readable + writable without asking). The sub-agent hooks
  // (notes rule, soft asks): here, and on a paired machine whose runner relays them (LIMITS_MIN_RUNNER+, RemoteQuery); an
  // older runner takes no hooks, so its agents get the rule in their prompts.
  const notes = l.remote ? null : notesDir(t.id);
  const limits = !l.remote || runnerAtLeast(taskMachine(t), LIMITS_MIN_RUNNER);
  if (notes) for (const d of [notes, UPLOADS_DIR]) fs.mkdirSync(d, { recursive: true });
  // CLAUDE_CODE_ARTIFACT: the CLI withholds the Artifact tool from SDK sessions unless it is set ("sdk_default_off");
  // compactEnv: the hard context limit (auto-compaction), which also reaches the session's sub-agents (on a paired machine:
  // relayed by a runner LIMITS_MIN_RUNNER+).
  // CLAUDE_CODE_SILENT_TURN_REMINDER_TEXT: Claude Code's reminder after a while without visible text (a reply doesn't count),
  // retargeted so it never asks for a restated reply (ownerReplies.ts SILENT_TURN_REMINDER; relayed like compactEnv).
  // CLAUDE_PROJECT_UUID: the project's linked claude.ai Project (Project.claudeProject, d-0172): Claude Code's Projects tool
  // attaches to it and the session gets its instructions (relayed like compactEnv, by a runner 0.11.3+).
  // The extensions' env (SessionPlan.env): the guard expands $VARs from it too.
  const env: Record<string, string | undefined> = {
    ...envOf(baseEnv()), CLAUDE_CODE_ARTIFACT: "1", ...compactEnv(db.settings.contextReset), CLAUDE_CODE_SILENT_TURN_REMINDER_TEXT: SILENT_TURN_REMINDER,
    ...(project?.claudeProject ? { CLAUDE_PROJECT_UUID: project.claudeProject } : {}),
  };
  const guardEnv = plans.some((p) => p.env) ? envOf(baseEnv()) : undefined;
  const planOptions = Object.assign({}, ...plans.map((p) => p.options ?? {})) as SessionPlan["options"];
  const hookOptions = Object.assign({}, ...plans.map((p) => p.guardHook ?? {})) as SessionPlan["guardHook"];
  l.q = runQuery(t, l, {
    prompt: input,
    options: {
      cwd,
      settingSources: ["user", "project", "local"],
      systemPrompt: { type: "preset", preset: "claude_code", append: systemAppend(t, l.ext) }, // ignored on resume (the session keeps its own)
      model: t.model || coordinator.model,
      ...(effort ? { effort } : {}),
      agents: subAgents(db.settings.models, limits ? undefined : notesRule(notesFolder(t)),
        subAgentMcpDenials(seenMcpServers(mcpServersKey(taskMachine(t), loginKey)), subAgentUses(t, project))),
      agentProgressSummaries: true, // ~30s one-line summary per running sub-agent (task_progress.summary -> AgentInfo.activity)
      permissionMode: t.permissionMode,
      includePartialMessages: true,
      mcpServers: { dull: dullServer(t.id, l.integrations) },
      canUseTool: canUseTool(t.id),
      hooks: { PreToolUse: [{ hooks: [guardHook(t.id, notes ?? undefined, guardEnv, l)], ...hookOptions }], ...(limits ? subAgentHooks(t.id, notesFolder(t)) : {}) },
      ...(notes ? { additionalDirectories: [notes, UPLOADS_DIR] } : {}), // the owner's attachments: Read there never asks
      allowedTools: ["mcp__dull", ...taskCaps(t, project).filter((c) => c.kind === "cli" && c.autoApprove).map((c) => `Bash(${c.command} *)`)],
      ...planOptions,
      resume: t.sessionId ?? undefined,
      title: t.sessionId ? undefined : t.title,
      env,
      stderr: (d) => { if (/error/i.test(d)) console.error(`[${t.id}] ${d.trim()}`); },
    },
  });
  // its worktree was removed: told once, on the first message after it (cleanup.ts removedNote)
  const note = removedNoteDue(t) ? `[Dull] ${removedNote(t.worktreeRemoved!, cwd)}\n\n` : "";
  const message = note + firstMessage + plans.map((p) => (p.note ? `\n\n${p.note}` : "")).join("");
  const first = wake ? wakeFor(t, message) : message;
  const cards = openCardsNote(t.pending, (id) => getAgent(id)?.name); // last, after "continue where you left off"
  send(l, cards ? `${first}\n\n${cards}` : first, false);
  const carried = new Set(envelopeSeqs(first)); // open before this session and not in its first message: taken in earlier
  l.tookIn = new Set((getTask(t.id).unanswered ?? []).map((x) => x.seq).filter((s) => !carried.has(s)));
  const landed = t.migration?.phase === "waiting" && taskMachine(t) === t.migration.to ? t.migration : null; // migrated: here now
  updateTask(t.id, (x) => {
    x.status = "running"; x.error = null; x.finishedAt = null; x.startedAt ??= now();
    delete x.awaiting; // a turn starts; set again at its end if still waiting
    for (const p of plans) p.saved?.(x);
    if (landed) delete x.migration;
    if (note && x.worktreeRemoved) x.worktreeRemoved.told = true;
  });
  if (landed) addEvent(t.id, { kind: "system", text: migratedRow(machineName(landed.from), machineName(landed.to), landed.sync) });
  const row = shownAsUser ? addEvent(t.id, shownAsUser) : undefined;
  if (wake) addEvent(t.id, { kind: "system", text: WOKE_UP });
  for (const p of plans) if (p.row) addEvent(t.id, { kind: "system", text: p.row });
  consume(l);
  if (getTask(t.id).migration?.phase === "scheduled") migrationStep(t.id, { kind: "schedule" }); // e.g. after autopilot: it can be asked now
  return row;
}

/** Its own task and the project's (or, without one, the folder's) other open tasks, one line each. */
const projectSnapshot = (t: Task) =>
  stateSnapshot(db.tasks.filter((x) => x.id === t.id || (x.projectId === t.projectId && (t.projectId || x.folder === t.folder) && x.status !== "done")), db.projects);

/** A woken coordinator's catch-up: its brief + the project's state, and the project's other busy tasks. */
const wakeFor = (t: Task, message: string) =>
  wakeNote(coordinatorId(t.id), [projectSnapshot(t), otherTasksNote(t, db.tasks)].filter(Boolean).join("\n\n"), message);

/**
 * A fresh session's first message after a context reset: task, steps, latest report, pending requests, diary, recent chat,
 * the owner's open messages (Task.unanswered, gave-up ones too; not the ones the message itself carries), state.
 */
const continuationFor = (t: Task, message: string, lead?: string) => {
  const carried = envelopeSeqs(message);
  const waiting = ownerMsgs(t.id, (t.unanswered ?? []).map((x) => x.seq).filter((seq) => !carried.includes(seq)));
  return continuationNote(coordinatorId(t.id), t, projectSnapshot(t), message, lead, recentChat(readEvents(t.id)), waiting);
};

// ---------- context reset with a confirmed handoff (rules in context.ts) ----------
/** Ask for a handoff if one is due now (a turn just ended, or the process is about to idle-close). True = asked. */
function maybeHandoff(l: Live, at: "turn-end" | "idle"): boolean {
  const t = db.tasks.find((x) => x.id === l.taskId);
  const s = db.settings.contextReset;
  if (!t || l.input.closed || l.stopRequested || live.get(t.id) !== l || blocksHandoff(l)) return false;
  if (t.migration?.phase === "handover" || t.migration?.phase === "moving") return false; // the migration's handover is the handoff
  const due = handoffDue({
    used: l.ctxUsed, settings: s, at, turnActive: l.turnActive, background: l.background.size > 0 || subAgentsBusy(t.id),
    ownerPending: blockedOnOwner(t), inFlight: !!l.handoff, startedAbove: l.fresh && (l.firstUsed ?? 0) >= s.tokens, handedOver: !!t.handoffAt,
  });
  if (!due) return false;
  const kind = at === "idle" ? "idle" : "threshold";
  l.handoff = { kind, used: l.ctxUsed!, status: t.status, at: Date.now() };
  l.turnActive = true;
  notWaiting(t.id);
  if (l.idleTimer) { clearTimeout(l.idleTimer); l.idleTimer = null; }
  addEvent(t.id, { kind: "system", text: `Handoff requested · context ${kTokens(l.ctxUsed!)}` });
  send(l, handoffRequest(kind, l.ctxUsed!, s), false);
  return true;
}

/**
 * At a milestone (a report_progress call inside the coordinator's turn) past the context threshold: the handoff request
 * rides on the report's result, once per session, so a coordinator whose turns never end in time (background sub-agents
 * running on) still hands over near the threshold. Only while steps stay open (a report that finished the task leaves it
 * to the turn-end rule) and with no sub-agent running: closing the session would kill them, and it makes the call the
 * coordinator's own (sub-agents inherit the routines tools). While they run: a note instead, once per session, to hold off
 * on new background sub-agents. null = nothing to add.
 */
function handoffAtMilestone(taskId: string): string | null {
  const l = live.get(taskId);
  const t = db.tasks.find((x) => x.id === taskId);
  const s = db.settings.contextReset;
  if (!l || !t || l.input.closed || l.stopRequested || l.handoff || !l.turnActive || blocksHandoff(l)) return null;
  if (t.migration?.phase === "handover" || t.migration?.phase === "moving") return null; // the migration's handover is the handoff
  const startedAbove = l.fresh && (l.firstUsed ?? 0) >= s.tokens;
  if (s.tokens <= 0 || !l.ctxUsed || l.ctxUsed < s.tokens || startedAbove) return null;
  if (l.background.size > 0 || subAgentsBusy(t.id)) {
    if (l.handoffNoticed) return null;
    l.handoffNoticed = true;
    return handoffNotice(l.ctxUsed, s);
  }
  if (l.handoffRode || blockedOnOwner(t) || turnEndStatus(t, false).status !== "paused") return null;
  const due = handoffDue({ used: l.ctxUsed, settings: s, at: "milestone", turnActive: true, background: false, ownerPending: false, inFlight: false, startedAbove });
  if (!due) return null;
  const used = l.ctxUsed;
  l.handoffRode = true;
  l.handoff = { kind: "threshold", used, status: t.status, at: Date.now(), ride: true };
  addEvent(t.id, { kind: "system", text: `Handoff requested · context ${kTokens(used)}` });
  return handoffRequest("threshold", used, s, true);
}

/** A turn end that waited for a handoff no longer due (handoffWaitedFor): once per notice, the coordinator is told to carry on. */
function carryOnWithoutHandoff(l: Live) {
  l.handoffNoticed = false;
  addEvent(l.taskId, { kind: "system", text: handoffOffRow(l.ctxUsed) });
  pushInto(l, handoffOffNote(l.ctxUsed, db.settings.contextReset), false);
}

/** A handoff ask that makes its turn housekeeping: a turn-end or idle ask, or a milestone ask (ride) once confirmed. */
const handoffTurn = (h: Live["handoff"]) => !!h && (!h.ride || !!h.answer?.ready);

/** The handoff turn ended: reset to a fresh session, mark an idle handoff, or note the postponement. */
function finishHandoff(l: Live, h: NonNullable<Live["handoff"]>) {
  let t = getTask(l.taskId);
  // A turn-end ask: the quiet turn's end set done, review or paused (turnEndStatus, pausedFor with it): a handoff from
  // another status (stopped, failed, running for a reply) keeps that one; from done/review/paused the turn end's rule
  // stands. A confirmed milestone ask (ride) asked mid-turn: that turn really ended, so its turn-end status stands.
  if (!h.ride && isTurnEnd(t.status) && !isTurnEnd(h.status))
    t = updateTask(t.id, (x) => { x.status = h.status; if (FINISHED_STATUSES.includes(h.status)) x.finishedAt ??= now(); });
  const held = l.held.splice(0);
  // The handoff turn flipped the status to running (markRunning), so the push the previous turn end scheduled was dropped
  // at fire time: re-arm it for the status now, wherever no fresh turn starts (schedulePush skips what was told already).
  const rearmPush = () => { const kind = finishKind(getTask(t.id)); if (kind) schedulePush(t.id, kind); };
  const busy = l.background.size > 0 || subAgentsBusy(t.id); // closing the session now would kill them
  if (!h.answer?.ready || busy) {
    addEvent(t.id, { kind: "system", text: postponedRow(h.answer?.ready ? "background sub-agents are still running" : h.answer?.note) });
    if (held.length) { for (const m of held) pushInto(l, m); return; }
    if (h.kind === "idle") l.input.close(); // close as the idle timer would; a later wake resumes
    else armIdleTimer(l);
    rearmPush();
    return;
  }
  if (h.kind === "idle") {
    if (held.length) { for (const m of held) pushInto(l, m); return; } // the owner came back meanwhile: keep the session
    updateTask(t.id, (x) => { x.handoffAt = now(); });
    addEvent(t.id, { kind: "system", text: handedOverRow(h.used, db.settings.contextReset.idleHours) });
    l.input.close();
    rearmPush();
    return;
  }
  // threshold: close this session (the task's state stays as it is), clear it, and continue in a fresh one at once while
  // the task has work of its own (running, or paused with steps open); else the next message or Start continues fresh
  live.delete(t.id); // the old consume loop sees itself replaced and leaves the task alone
  syncQueued(t.id);
  l.input.close();
  setTimeout(() => l.q.close(), 5000).unref();
  updateTask(t.id, (x) => { x.sessionId = null; delete x.handoffAt; });
  setContext(coordinatorId(t.id), null);
  addEvent(t.id, { kind: "system", text: resetRow(h.used) });
  recheckExt(t);
  const after = getTask(t.id);
  if (held.length || continuesAfterHandoff(after)) continueFresh(after, held.join("\n\n") || CONTINUE_MESSAGE);
  else rearmPush();
}

/** The fresh session's message after a threshold handoff when no message waited for it. */
export const CONTINUE_MESSAGE =
  "Continue the task where the previous session left off. If it ended waiting for the owner's answer, ask again in one line and end your turn.";
/** A fresh session after a handoff that sent no init by then never started: the task fails (a message or Start retries). */
export const CONTINUE_MS = 5 * 60_000;

/**
 * Open the fresh session after a confirmed threshold handoff. It fails the task (rather than leaving it "running" with
 * no session) when the session can't open, or when no init arrives within CONTINUE_MS. A message or Start then
 * continues fresh again (deliver: started, no session).
 */
function continueFresh(t: Task, message: string) {
  try {
    open(t, continuationFor(t, message), null, "fresh");
  } catch (e: any) {
    const why = clip(oneLine(String(e?.message ?? e)), 300);
    return freshNotStarted(t.id, live.get(t.id), `The fresh session after the context handoff didn't start: ${why}. Send a message or press Start to try again.`);
  }
  const l = live.get(t.id);
  setTimeout(() => {
    if (!l || l.stopRequested || live.get(t.id) !== l || db.tasks.find((x) => x.id === t.id)?.sessionId) return; // stopped, replaced, ended, or its init came
    freshNotStarted(t.id, l, "The fresh session after the context handoff didn't start within 5 minutes. Send a message or press Start to try again.");
  }, CONTINUE_MS).unref();
}

/** The fresh session after a handoff didn't start: its live entry goes (its consume loop then leaves the task alone), the task fails. */
function freshNotStarted(taskId: string, l: Live | undefined, error: string) {
  if (l) {
    if (live.get(taskId) === l) live.delete(taskId);
    syncQueued(taskId);
    l.input.close();
    try { l.q?.close(); } catch { /* never got going */ }
    if (l.idleTimer) clearTimeout(l.idleTimer);
    if (l.nowTimer) clearTimeout(l.nowTimer);
    l.idleTimer = l.nowTimer = null;
    l.nextNow = undefined;
  }
  if (!db.tasks.some((x) => x.id === taskId)) return;
  updateTask(taskId, (x) => { x.status = "failed"; x.error = error; x.finishedAt = now(); delete x.now; });
  addEvent(taskId, { kind: "error", message: error });
  addEvent(taskId, { kind: "status", status: "failed" });
  schedulePush(taskId, "failed");
  pumpQueue();
}

/** Push a message into a live session: a new turn (or seen during the current one). carry false = housekeeping (Live.inputs). */
function pushInto(l: Live, text: string, carry = true): UUID {
  if (l.idleTimer) { clearTimeout(l.idleTimer); l.idleTimer = null; }
  l.stopRequested = false;
  l.lastResultWasError = false;
  l.turnActive = true;
  notWaiting(l.taskId);
  return send(l, text, carry);
}

/** A coordinator turn starts or runs: the task waits on nobody meanwhile (Task.awaiting is set again at its end if still waiting). */
function notWaiting(taskId: string) {
  if (db.tasks.find((x) => x.id === taskId)?.awaiting) updateTask(taskId, (x) => { delete x.awaiting; });
}

/** Into the session's input with a uuid, tracked until a result echoes it (Live.inputs). */
function send(l: Live, text: string, carry: boolean): UUID {
  const uuid = randomUUID();
  const seqs = envelopeSeqs(text); // the owner messages it carries: taken in when a result answers it (Live.tookIn)
  l.inputs.push({ uuid, text: carry ? text : null, ...(seqs.length ? { seqs } : {}) });
  l.input.push(text, uuid);
  return uuid;
}

/** An input the CLI dropped that nobody took back (queuedInputs.ts lost): sent again, still the owner's row. */
function resendLost(l: Live, x: Live["inputs"][number]) {
  const i = l.inputs.indexOf(x);
  if (live.get(l.taskId) !== l || l.input.closed || x.text === null || i < 0) return;
  l.inputs.splice(i, 1);
  const uuid = send(l, x.text, true);
  if (!x.owner) return;
  l.taken.delete(x.owner.seq);
  const y = l.inputs.find((v) => v.uuid === uuid);
  if (y) y.owner = x.owner;
}

/** Query.cancelAsyncMessage: in the SDK at runtime, not in sdk.d.ts. A paired machine's session has none (no new runner op). */
type CancelsQueued = { cancelAsyncMessage(uuid: string): Promise<boolean> };
function canceller(l: Live): CancelsQueued | null {
  const q = l.q as unknown as Partial<CancelsQueued> | null; // null until open() has made the query
  return !l.remote && typeof q?.cancelAsyncMessage === "function" ? (q as CancelsQueued) : null;
}

/** Task.queuedInputs from the task's live session, none without one: call after anything that changes Live.inputs or `live`. */
function syncQueued(taskId: string) {
  const t = db.tasks.find((x) => x.id === taskId);
  if (!t) return;
  const l = live.get(taskId);
  const list = l ? queuedView(l.inputs, !!canceller(l)) : [];
  if (sameQueued(t.queuedInputs, list)) return;
  if (list.length) t.queuedInputs = list;
  else delete t.queuedInputs;
  saveTask(t, false);
}

// ---------- migration to another computer (docs/MACHINES.md §11; rules + texts in migration.ts) ----------
const MIGRATE = migrationTimings();
/** Each migration's deadline (Task.migration.stepInAt), in memory: cleared on cancel, land, drop and delete. */
const migrationTimers = new Map<string, NodeJS.Timeout>();

function armDeadline(taskId: string, ms: number | null) {
  clearTimeout(migrationTimers.get(taskId));
  migrationTimers.delete(taskId);
  if (ms !== null)
    migrationTimers.set(taskId, setTimeout(() => { migrationTimers.delete(taskId); migrationStep(taskId, { kind: "deadline" }); }, ms).unref());
}
const isoIn = (ms: number) => new Date(Date.now() + ms).toISOString();

/** POST /api/tasks/:id/migrate: scheduled (400 when it can't move), then its `when` applies (migration.ts decide). */
export function migrate(taskId: string, body: unknown): Task {
  const t = getTask(taskId);
  if (t.build) throw badRequest("A build runs on its routine's computer: start a new build instead of moving this one.");
  const project = t.projectId ? getProject(t.projectId) : null;
  const m = migrationFor((body ?? {}) as Record<string, unknown>, {
    task: t, project, selfProject: !!project && isSelfProject(project), at: now(),
    target: (id) => {
      if (id === LOCAL_MACHINE) return { name: machineName(id), status: "online", update: "ok" };
      const x = findMachine(id);
      return x ? { name: x.name, status: x.status, update: x.update } : null;
    },
  });
  if (typeof m === "string") throw badRequest(m);
  ownerActed(taskId);
  updateTask(taskId, (x) => { x.migration = m; });
  addEvent(taskId, { kind: "system", text: scheduledRow(m, machineName(m.to), !machineGate(m.to)) });
  migrationStep(taskId, { kind: "schedule" });
  return getTask(taskId);
}

/** DELETE /api/tasks/:id/migrate: 400 when none is scheduled, 409 while it moves (its session is closing). */
export function cancelMigration(taskId: string): Task {
  const t = getTask(taskId);
  const m = t.migration;
  if (!m) throw badRequest("No migration is scheduled.");
  if (m.phase === "moving") throw new HttpError(409, `It is already moving to ${machineName(m.to)}.`);
  ownerActed(taskId);
  endMigration(t, cancelledRow(machineName(m.to)));
  return getTask(taskId);
}

/** What migration.ts decide sees of a task and its coordinator's session. */
function migrationView(t: Task): MigrationView {
  const l = live.get(t.id);
  return {
    status: t.status,
    targetOnline: !machineGate(t.migration!.to),
    session: !l || l.input.closed ? "none" : l.turnActive ? "busy" : "idle",
    canWake: !l && !autopilots.has(t.id) && t.status !== "queued" && !!t.startedAt && !blocker(t, "message"),
    autopilot: autopilots.has(t.id),
    delivered: !!l?.migration?.delivered, ownTurn: !!l?.migration?.ownTurn, interrupting: !!l?.migration?.interrupting,
    requestQueued: !!l?.migration?.uuid && l.inputs.some((x) => x.uuid === l.migration!.uuid),
  };
}

/** An event for the task's migration, if it has one: decide, then act. */
function migrationStep(taskId: string, e: MigrationEvent, opts?: LandOpts) {
  const t = db.tasks.find((x) => x.id === taskId);
  if (!t?.migration) return;
  const a: MigrationAction = decide(t.migration, e, migrationView(t), MIGRATE);
  if (a.do === "request") requestHandover(t, a.via, a.stepInMs);
  else if (a.do === "interrupt") interruptForHandover(t, a.stepInMs);
  else if (a.do === "land") land(t, a.how, opts);
  else if (a.do === "drop") endMigration(t, FINISHED_ROW, false);
}

/** The request as the coordinator reads it (its lead follows `when` while the task works). */
function handoverText(t: Task): string {
  const m = t.migration!;
  const project = t.projectId ? db.projects.find((p) => p.id === t.projectId) : undefined;
  return requestText({
    from: machineName(m.from), to: machineName(m.to), when: m.when, working: t.status === "running" || t.status === "waiting",
    stepInAt: m.stepInAt, interrupted: m.interrupted, fromFolder: (project && folderOn(project, m.from)) || undefined,
  });
}

/**
 * Ask the coordinator to hand over: the task enters handover (row, deadline), then the request goes out on one channel: the
 * busy turn's next routines tool result (rideRequest), pushed as its own turn into the idle session, or a wake that opens one.
 */
function requestHandover(t: Task, via: "tool" | "push" | "wake", stepInMs: number | null) {
  const first = t.migration!.phase !== "handover";
  const stepInAt = stepInMs === null ? undefined : isoIn(stepInMs);
  t = updateTask(t.id, (x) => {
    const { stepInAt: _old, ...m } = x.migration!;
    x.migration = { ...m, phase: "handover", requestedAt: m.requestedAt ?? now(), ...(stepInAt ? { stepInAt } : {}) };
  });
  armDeadline(t.id, stepInMs);
  if (first) addEvent(t.id, { kind: "system", text: requestedRow(machineName(t.migration!.to), stepInAt) });
  const l = live.get(t.id);
  if (via === "tool") { if (l) l.migration = { delivered: false, ownTurn: false, interrupting: false }; return; }
  const text = handoverText(t);
  const asked = () => ({ delivered: true, deliveredAt: Date.now(), ownTurn: true, interrupting: false });
  if (via === "push" && l) { l.migration = { ...asked(), uuid: pushInto(l, text, false) }; return; }
  try { deliver(t, text, null); } // wake: a session opens for the handover (a resume, or fresh after a context reset)
  catch (e: any) { console.error(`[${t.id}] migration wake: ${e?.message ?? e}`); return land(getTask(t.id), "direct"); }
  const woke = live.get(t.id);
  if (woke) woke.migration = asked();
}

/** The request for this tool call's result, once per session: only in the coordinator's turn, never a context-handoff turn. */
function rideRequest(taskId: string): string | null {
  const l = live.get(taskId);
  const t = db.tasks.find((x) => x.id === taskId);
  if (!l?.migration || l.migration.delivered || !l.turnActive || l.handoff || t?.migration?.phase !== "handover") return null;
  l.migration.delivered = true;
  l.migration.deliveredAt = Date.now();
  return handoverText(t);
}

/**
 * The busy turn ran out of grace: the owner's open requests are denied (asked again after the move), the turn is
 * interrupted, and its quiet result brings the request as its own turn (afterInterrupt). The deadline guards a lost result.
 */
function interruptForHandover(t: Task, stepInMs: number) {
  const l = live.get(t.id);
  if (!l) return land(t, "direct");
  const denial = migratingDenial(machineName(t.migration!.to));
  for (const [id, r] of l.resolvers) { r.resolve({ behavior: "deny", message: denial }); clearPending(t.id, id, "cancelled", denial); }
  l.resolvers.clear();
  l.migration = { delivered: !!l.migration?.delivered, ownTurn: false, interrupting: true };
  updateTask(t.id, (x) => { x.migration = { ...x.migration!, interrupted: true, stepInAt: isoIn(stepInMs) }; });
  armDeadline(t.id, stepInMs);
  addEvent(t.id, { kind: "system", text: INTERRUPTED_ROW });
  l.q.interrupt().catch(() => {
    if (live.get(t.id) === l && getTask(t.id).migration?.phase === "handover") land(getTask(t.id), "forced");
  });
}

/** The interrupted turn's (quiet) result came: the request now as its own turn, unless the migration ended meanwhile. */
function afterInterrupt(l: Live) {
  const t = getTask(l.taskId);
  if (t.migration?.phase !== "handover") { l.migration = null; return; }
  requestHandover(t, "push", MIGRATE.handover);
}

/** Tasks whose confirm_migration is running its checks (up to ~80 s): a second call meanwhile is refused. */
const confirming = new Set<string>();
/** The confirm's repo probe and the machine check (seconds); the findings the confirm keeps for the migrated note. */
const CONFIRM_PROBE_S = 20;
const MACHINE_CHECK_S = 60;
const CONFIRM_HITS = 15;
const ANSWER_HITS = 8;

/**
 * mcp__dull__confirm_migration (docs/MACHINES.md §11.1): refuses unless the request reached it and the diary was updated
 * since, then checks the repo and the target before the move (confirmChecked).
 */
const confirmMigrationTool = (taskId: string) =>
  tool("confirm_migration",
    "Only after the app asked you to hand over for a migration to another computer: your work is committed and pushed (or you " +
    "can't: pass unpushed with why) and your brief (diary) is up to date. It checks the push; then end your turn with one line; a " +
    "fresh session continues there.",
    {
      sync: z.string().describe(`One line: how the next session gets the work, e.g. "pushed feat/x (abc1234) to origin", "nothing to sync", "no remote: work only on ${LOCAL_NAME}"`),
      unpushed: z.string().optional()
        .describe("Only when you can't push: one line, why commits stay off the remote (without it the confirm refuses while commits are off the remote)"),
    },
    async ({ sync, unpushed }) => {
      const l = live.get(taskId);
      const m = getTask(taskId).migration;
      if (m?.phase !== "handover" || !l?.migration?.delivered) return toolFail("No migration was requested; carry on.");
      if (!briefUpdatedSince(coordinatorId(taskId), l.migration.deliveredAt ?? 0)) return toolFail(NOT_UPDATED);
      if (confirming.has(taskId)) return toolFail("Your confirm_migration is still checking the repo: wait for its answer.");
      confirming.add(taskId);
      try { return await confirmChecked(taskId, l, sync, unpushed); }
      finally { confirming.delete(taskId); }
    });

const toolFail = (text: string) => ({ content: [{ type: "text" as const, text }], isError: true });

/**
 * The confirm past its guards (d-0070): the repo probe on the task's computer (since the task started) refuses while commits
 * are off the remote, unless `unpushed` says why; the project's machine check runs on `to`. Then phase moving with what
 * they found (git, portability, check, unpushed), the row and the answer (uncommitted files, findings). The deadline
 * pauses while they run (they take up to ~80 s): the refusal gets back the time that was left, the move its own deadline.
 */
async function confirmChecked(taskId: string, l: Live, sync: string, unpushed: string | undefined) {
  const line = clip(oneLine(sync), 200) || "nothing to sync";
  const why = clip(oneLine(unpushed ?? ""), 200);
  const t = getTask(taskId);
  const m = t.migration!;
  const leftMs = m.stepInAt ? Math.max(0, Date.parse(m.stepInAt) - Date.now()) : null;
  armDeadline(taskId, null);
  const same = () => {
    const cur = db.tasks.find((x) => x.id === taskId)?.migration;
    return cur?.at === m.at && cur.phase === "handover";
  };
  const still = () => live.get(taskId) === l && same();
  /** The deadline gets back the time that was left (stepInAt moves with it, so the app shows when it fires). */
  const rearm = () => {
    if (leftMs !== null) updateTask(taskId, (x) => { x.migration = { ...x.migration!, stepInAt: isoIn(leftMs) }; });
    armDeadline(taskId, leftMs);
  };
  const ended = () => {
    if (same() && !migrationTimers.has(taskId)) rearm(); // its session went meanwhile: the deadline still guards
    return toolFail("The migration ended meanwhile (cancelled, or the task moved without your handover): carry on.");
  };
  const project = t.projectId ? getProject(t.projectId) : null;
  const folder = taskFolder(t, project);
  const probe = folder
    ? parseRepoProbe((await runProbe(taskMachine(t), folder, taskRepoProbe(t, folder), CONFIRM_PROBE_S, { taskId, keep: "head" })).output, now())
    : null;
  if (!still()) return ended();
  const git = probe?.git ?? undefined;
  const refusal = git && !why ? unpushedRefusal(git) : null;
  if (refusal) {
    rearm();
    return toolFail(refusal);
  }
  const check = project?.machineCheck ? await machineCheckOn(m.to, project, taskId) : undefined;
  if (!still()) return ended();
  const hits = (probe?.hits ?? []).slice(0, CONFIRM_HITS);
  const keepWhy = why && (!git || !!unpushedRefusal(git)); // pushed after all: no "not pushed" line
  updateTask(taskId, (x) => {
    x.migration = {
      ...x.migration!, phase: "moving", sync: line, stepInAt: isoIn(MIGRATE.moving),
      ...(keepWhy ? { unpushed: why } : {}), ...(git ? { git } : {}), ...(hits.length ? { portability: hits } : {}), ...(check ? { check } : {}),
    };
  });
  armDeadline(taskId, MIGRATE.moving);
  addEvent(taskId, { kind: "system", text: confirmedRow(line, git) });
  const from = machineName(m.from);
  const more = hits.length > ANSWER_HITS ? `; and ${hits.length - ANSWER_HITS} more` : "";
  const text = [
    `Confirmed. End your turn now with one line; a fresh session continues on ${machineName(m.to)} from your diary.`,
    git?.dirty ? `Heads-up: ${git.dirty === 1 ? "1 uncommitted file stays" : `${git.dirty} uncommitted files stay`} on ${from}.` : "",
    hits.length ? `Portability issues in what this task added (they are listed for the next session): ${hits.slice(0, ANSWER_HITS).map(hitLine).join("; ")}${more}.` : "",
  ].filter(Boolean).join("\n");
  return { content: [{ type: "text" as const, text }] };
}

/** The project's machine check (Project.machineCheck) on `to`, in the project's folder there (TaskMigration.check). */
async function machineCheckOn(to: string, project: Project, taskId: string): Promise<NonNullable<TaskMigration["check"]>> {
  const command = project.machineCheck!;
  const gate = machineGate(to);
  if (gate) return { command, ok: false, output: gate.why === "offline" ? `${gate.name} is offline` : `${gate.name}: ${gate.why}` };
  const folder = folderOn(project, to);
  if (!folder) return { command, ok: false, output: `${project.name} has no folder on ${machineName(to)}` };
  return checkResult(command, await runProbe(to, folder, command, MACHINE_CHECK_S, { taskId, guard: true }), MACHINE_CHECK_S);
}

/**
 * While the coordinator hands over, messages wait for the next session (pushed into this one they could start a turn in a
 * session about to close): during a handover with a deadline (at most grace + handover), and after the confirm.
 * Opportunity and agents let the coordinator take its time (migration.ts isPatient), so messages still reach it until it
 * confirms or has its own turn.
 * An extension may hold them too (its own move of the session: they go to the session it opens next).
 */
function holdsMessages(l: Live): boolean {
  const t = db.tasks.find((x) => x.id === l.taskId);
  const m = t?.migration;
  if (m?.phase === "moving") return true;
  if (forExt(l, (e, s) => e.holdsMessages?.(s)).some(Boolean)) return true;
  const s = l.migration;
  return m?.phase === "handover" && !!s && (s.ownTurn || s.interrupting || !isPatient(m.when));
}

/** ended: the confirming session ended by itself (already out of `live`): its leftovers still go along. */
interface LandOpts { closeNow?: boolean; pump?: boolean; ended?: Live }

/**
 * Land (docs/MACHINES.md §11.1, no model call): the session closes (forced or closeNow: at once), scripts stop, the task waits
 * queued on `to` with the migrated note first (+ the session's leftovers: messages no turn consumed, then those held
 * meanwhile; the offline resume note for `from` goes): no session, requests, Now, awaited replies or context; phase
 * waiting, with what the confirm found (sync, unpushed, git, portability, check). The diary's paths are mapped to the
 * project's folder on `to`, and the notes folder starts on its way (notesCarry.ts startCarry: the queue holds the task
 * while a paired source sends it). The queue opens it there (a fresh session from the diary, open() clears the
 * migration). pump false: the source's connection is still being torn down (machineLost).
 */
function land(t: Task, how: LandHow, opts: LandOpts = {}) {
  const m = t.migration;
  if (!m) return;
  armDeadline(t.id, null);
  const l = live.get(t.id);
  const held = l ? closeForMove(l, how === "forced" || !!opts.closeNow) : opts.ended ? leftovers(opts.ended) : [];
  stopScripts(t.id);
  clearAsks(coordinatorId(t.id));
  ownerAsked.delete(t.id);
  const from = machineName(m.from);
  const to = machineName(m.to);
  const stale = offlineNote(from, isMac(m.from));
  updateTask(t.id, (x) => {
    x.machineId = m.to === LOCAL_MACHINE ? null : m.to;
    if (m.to !== LOCAL_MACHINE) for (const e of extensions()) e.toMachine?.(x); // what only this computer's sessions use
    x.sessionId = null;
    x.status = "queued";
    x.pending = x.pending.filter((p) => p.detached);
    delete x.handoffAt;
    delete x.now;
    delete x.awaiting;
    x.queuedMessages = [...held, ...x.queuedMessages.filter((q) => q !== stale)];
    const { requestedAt: _r, stepInAt: _s, interrupted: _i, notes: _n, notesWhy: _w, ...kept } = m;
    x.migration = { ...kept, phase: "waiting" };
  });
  landedHow.set(t.id, how);
  mapDiary(getTask(t.id));
  startCarry(t.id);
  updateTask(t.id, (x) => { x.queuedMessages = [migratedNoteFor(x), ...x.queuedMessages]; });
  recheckExt(t);
  setContext(coordinatorId(t.id), null);
  settleSubAgents(t.id);
  if (how === "forced") addEvent(t.id, { kind: "system", text: STEPPED_IN_ROW });
  if (opts.pump !== false) pumpQueue();
  const after = getTask(t.id);
  if (after.status !== "queued" || after.migration?.phase !== "waiting") return; // it opened on `to` already
  addEvent(t.id, { kind: "system", text: waitingRow(to) });
  const b = blocker(after);
  if (b) addEvent(t.id, { kind: "status", status: "queued", detail: queuedDetail(b, after.projectId ? getProject(after.projectId).name : "") });
}

/** How each migration landed (the migrated note's lead when it is rebuilt); after a restart: confirmed with a sync, else direct. */
const landedHow = new Map<string, LandHow>();

/** The project's folder on the migration's two computers ("" when it has none there, or the task has no project). */
function migrationFolders(t: Task, m: TaskMigration) {
  const project = t.projectId ? db.projects.find((p) => p.id === t.projectId) : undefined;
  return { project, from: (project && folderOn(project, m.from)) || "", to: (project && folderOn(project, m.to)) || "" };
}

/** The coordinator's diary with the project's folder on `from` mapped to the one on `to` (portable.ts mapRoot), not as its update. */
function mapDiary(t: Task) {
  const f = migrationFolders(t, t.migration!);
  if (!f.from || !f.to || f.from === f.to) return;
  try { rewriteBrief(coordinatorId(t.id), (text) => mapRoot(text, f.from, f.to)); }
  catch (e: any) { console.error(`[${t.id}] diary not mapped: ${e?.message ?? e}`); }
}

/** A computer as AppState.machines shows it (this PC: machines.ts localMachine, with its os line and detected CLIs). */
const machineOf = (id: string): Machine | undefined => (id === LOCAL_MACHINE ? listMachines()[0] : findMachine(id));

/** The project's enabled CLI tools found on `from` but not on `to` (Machine.tools; capabilities.ts detection for this PC). */
function toolsMissing(project: Project | null, from: Machine | undefined, to: Machine | undefined): string[] {
  const found = (x: Machine | undefined, id: string) => !!x?.tools.some((c) => c.capabilityId === id && c.found);
  return capsForProject(db.capabilities, project).filter((c) => c.kind === "cli" && found(from, c.id) && !found(to, c.id)).map((c) => c.name);
}

/**
 * A landed task's migrated note (migration.ts migratedNote) with what differs on `to` (MigrationDelta), from the task's
 * state now: rebuilt when its notes arrive (onCarried below).
 */
function migratedNoteFor(t: Task): string {
  const m = t.migration!;
  const f = migrationFolders(t, m);
  const src = machineOf(m.from);
  const dst = machineOf(m.to);
  const command = f.project?.machineCheck;
  const delta: MigrationDelta = {
    fromOs: src?.os ?? "", toOs: dst?.os ?? "", fromFolder: f.from, toFolder: f.to,
    ...(m.git ? { git: m.git } : {}), ...(m.unpushed ? { unpushed: m.unpushed } : {}),
    toolsMissing: toolsMissing(f.project ?? null, src, dst),
    check: m.check ?? (command ? { command, ran: false } : null),
    foreign: foreignPaths(readBrief(coordinatorId(t.id)).text, { toWindows: m.to === LOCAL_MACHINE && process.platform === "win32" }),
    hits: m.portability ?? [],
    briefMapped: !!f.from && !!f.to && f.from !== f.to,
    notes: notesDelta(t),
  };
  const how = landedHow.get(t.id) ?? (m.sync ? "confirmed" : "direct");
  return migratedNote({ from: machineName(m.from), to: machineName(m.to), folder: f.to, how, sync: m.sync, delta });
}

// A paired source's notes arrived (or settled as left): the queued migrated note says so, then the queue may open the task.
onCarried((taskId) => {
  const t = db.tasks.find((x) => x.id === taskId);
  if (t?.status === "queued" && t.migration?.phase === "waiting" && t.queuedMessages.some(isMigratedNote)) {
    updateTask(taskId, (x) => {
      const i = x.queuedMessages.findIndex(isMigratedNote);
      if (i >= 0) x.queuedMessages[i] = migratedNoteFor(x);
    });
  }
  pumpQueue();
});

/**
 * The coordinator's session ends for a move (to another computer, or into a worktree): out of `live` first (its consume loop
 * then leaves the task alone), open requests denied with `why`. Returns its leftovers. Closed at once while input is
 * unanswered: the CLI would start a turn on it in the closing session.
 */
function closeForMove(l: Live, closeNow: boolean, why = "The task is moving to another computer."): string[] {
  live.delete(l.taskId);
  if (l.idleTimer) clearTimeout(l.idleTimer);
  if (l.nowTimer) clearTimeout(l.nowTimer);
  l.nextNow = undefined;
  for (const r of l.resolvers.values()) r.resolve({ behavior: "deny", message: why });
  l.resolvers.clear();
  l.input.close();
  if (closeNow || l.inputs.length) l.q.close();
  else setTimeout(() => l.q.close(), 5000).unref();
  return leftovers(l);
}

/** What a session leaves the next one: the messages no turn consumed (housekeeping aside), then those held for it. */
function leftovers(l: Live) {
  const out = [...l.inputs.splice(0).flatMap((x) => (x.text === null ? [] : [x.text])), ...l.held.splice(0)];
  syncQueued(l.taskId);
  return out;
}

/**
 * A migration ends before the task opens on `to` (cancel, stop, the task finished, its target removed): timers cleared, the
 * row. Not landed: a coordinator the request reached is told to carry on here (tell), and gets the messages held meanwhile.
 * Waiting (landed): back to `from`, the migrated note replaced by the stay note, then the queue (a fresh session there).
 */
function endMigration(t: Task, row: string, tell = true) {
  const m = t.migration;
  if (!m) return;
  armDeadline(t.id, null);
  const to = machineName(m.to);
  if (m.phase === "waiting") {
    const folder = (t.projectId && folderOn(getProject(t.projectId), m.from)) || "";
    updateTask(t.id, (x) => {
      x.machineId = m.from === LOCAL_MACHINE ? null : m.from;
      const rest = x.queuedMessages.filter((q) => !isMigratedNote(q));
      x.queuedMessages = x.status === "queued" ? [stayNote(to, machineName(m.from), folder), ...rest] : [];
      delete x.migration;
    });
    addEvent(t.id, { kind: "system", text: row });
    pumpQueue();
    return;
  }
  updateTask(t.id, (x) => { delete x.migration; });
  addEvent(t.id, { kind: "system", text: row });
  const l = live.get(t.id);
  if (!l) return;
  const told = !!l.migration && (l.migration.delivered || l.migration.interrupting);
  l.migration = l.migration?.interrupting ? { delivered: false, ownTurn: false, interrupting: true } : null; // its result stays quiet
  const held = l.held.splice(0);
  try { if (tell && told) deliver(getTask(t.id), cancelNote(to), null, false); }
  catch (e: any) { console.error(`[${t.id}] migration cancel note: ${e?.message ?? e}`); }
  for (const msg of held) pushInto(l, msg);
  recheckExt(getTask(t.id)); // e.g. an extension's move that waited for the migration
}

// ---------- the session API (extensions.ts: what an extension sees of a session, and what it may do with it) ----------
/** An extension's view of a live session: data = its SessionPlan.data; the rest reads the session as it is when read. */
function refOf(l: Live, extId: string): SessionRef {
  const task = () => db.tasks.find((x) => x.id === l.taskId);
  return {
    taskId: l.taskId,
    data: l.ext[extId],
    get model() { return l.model ?? null; },
    get state(): SessionRef["state"] { return l.input.closed ? "none" : l.turnActive ? "busy" : "idle"; },
    get inTurn() { return l.turnActive; },
    get running() {
      const background = l.background.size > 0 || l.bgTasks.length > 0 || !!l.bgSettle;
      return subAgentsBusy(l.taskId) || scriptsBusy(l.taskId) || (background && task()?.status === "running");
    },
    get blocked() {
      const phase = task()?.migration?.phase;
      return !!l.handoff || phase === "handover" || phase === "moving" || !!l.moveTo || cleaning.has(l.taskId);
    },
    get stopped() { return l.stopRequested; },
  };
}

/** The task's live session as extension extId sees it; null without one. */
export function sessionRef(taskId: string, extId: string): SessionRef | null {
  const l = live.get(taskId);
  return l ? refOf(l, extId) : null;
}
/** Every live session as extension extId sees it. */
export const sessionRefs = (extId: string): SessionRef[] => [...live.values()].map((l) => refOf(l, extId));

/** A session hook of every extension, in load order: fn gets the extension and its view of the session. */
const forExt = <R>(l: Live, fn: (e: ServerExtension, s: SessionRef) => R): R[] => extensions().map((e) => fn(e, refOf(l, e.id)));
/** No context handoff is asked of the session meanwhile (an extension's own housekeeping, e.g. a move it is making). */
const blocksHandoff = (l: Live) => forExt(l, (e, s) => e.blocksHandoff?.(s)).some(Boolean);

/** Interrupt the live session's turn: its open requests are denied with `denial`, then `between` runs, then the SDK's interrupt. */
export function interruptTurn(taskId: string, denial: string, between?: () => void): Promise<unknown> {
  const l = live.get(taskId);
  if (!l) return Promise.resolve();
  for (const [id, r] of l.resolvers) { r.resolve({ behavior: "deny", message: denial }); clearPending(taskId, id, "cancelled", denial); }
  l.resolvers.clear();
  between?.();
  return l.q.interrupt();
}

/** A housekeeping message into the live session (no owner's input). */
export function pushNote(taskId: string, text: string) {
  const l = live.get(taskId);
  if (l) pushInto(l, text, false);
}

/** The messages held for the live session go in now, unless a handoff or something else still holds them. */
export function releaseHeld(taskId: string) {
  const l = live.get(taskId);
  if (l && !l.handoff && !holdsMessages(l)) for (const msg of l.held.splice(0)) pushInto(l, msg);
}

/** The live session's sub-agents mid-work (none without one): for a note that resumes it. */
export function subAgentsAtWork(taskId: string): StoppedWork["agents"] {
  const l = live.get(taskId);
  return l ? stoppedAgents(l) : [];
}

/** This task's sub-agents mid-work, for a resume note: the Agent call's description and the SDK agent id SendMessage takes. */
function stoppedAgents(l: Live): StoppedWork["agents"] {
  const prefix = subAgentId(l.taskId, "");
  return db.agents
    .filter((a) => a.taskId === l.taskId && a.role === "subagent" && (a.status === "working" || a.status === "needs-you"))
    .map((a) => {
      const call = [...l.subByToolUse].find(([, id]) => id === a.id);
      const description = call ? l.agentCalls.get(call[0])?.description : undefined;
      return {
        name: a.name, agentId: a.id.slice(prefix.length),
        ...(a.subagentType ? { type: a.subagentType } : {}), ...(typeof description === "string" ? { description } : {}),
      };
    });
}

/**
 * What stops with the session's process, for the note that resumes it: sub-agents mid-work (first those an extension's
 * interrupt stopped: stoppedAgents), background tasks, a run_script run (stopped here), integration jobs.
 */
function stoppedWork(l: Live, t: Task): StoppedWork {
  const known = forExt(l, (e, s) => e.stoppedAgents?.(s) ?? []).flat();
  const open = (t.fleet ?? []).filter((j) => !isFinal(j.state) && !!j.integration && activeIntegrations().some((i) => i.id === j.integration));
  return {
    agents: [...known, ...stoppedAgents(l).filter((a) => !known.some((x) => x.agentId === a.agentId))],
    background: l.bgTasks.filter((b) => b.type !== "local_agent"),
    scripts: stopScripts(t.id) ? ["the script run_script started"] : [],
    // Dull holds their jobs (it connects for every task): nothing to pick up, their news still reaches the session
    integrations: [...new Set(open.map((j) => j.integration!))].map((id) => ({
      name: getIntegration(id)?.name ?? id, openJobs: open.filter((j) => j.integration === id).map((j) => j.id),
    })),
  };
}

/** What relaunch does around closing the session and opening the next. */
export interface Relaunch {
  /** The extension that relaunches: its sessionPlan gets `carry` when the next session opens. */
  ext: string;
  carry?: unknown;
  /** Resume at once; else only when input was left over (the next message resumes it). */
  resume: boolean;
  /** Close the process now (an interrupted turn whose result never came), not after its last output. */
  closeNow?: boolean;
  /** What the session's open requests get. */
  denial: string;
  /** The next session's first message, from what stops with the process (called before it closes). */
  note(w: StoppedWork): string;
  /** In the update that closes the session: the extension's own fields. */
  apply?(x: Task): void;
  /** A system row once it closed. */
  row?: string;
  /** Once the old process ended, before the next opens (a failure is ignored). */
  before?(): Promise<unknown>;
}

/**
 * Close the task's live session and open the next at once (an extension moves it): what stops with
 * the process goes into the note; messages meanwhile wait in `cleaning`. It resumes with the note when `resume` or input
 * was left over, never for a stopped or done task (a stopped one drops that input); else the next message resumes it.
 */
export async function relaunch(taskId: string, o: Relaunch): Promise<void> {
  const l = live.get(taskId);
  if (!l) return;
  const note = o.note(stoppedWork(l, getTask(taskId)));
  const held = closeForMove(l, !!o.closeNow, o.denial);
  updateTask(taskId, (x) => { o.apply?.(x); x.pending = x.pending.filter((p) => p.detached); delete x.now; });
  if (o.row) addEvent(taskId, { kind: "system", text: o.row });
  cleaning.set(taskId, held);
  await Promise.race([l.ended, sleep(SESSION_END_MS)]);
  settleSubAgents(taskId); // before the new session can start sub-agents
  if (o.before) await o.before().catch(() => {});
  if (cleaning.get(taskId) === held) cleaning.delete(taskId);
  const after = db.tasks.find((x) => x.id === taskId);
  if (!after || l.stopRequested || after.status === "stopped" || pausedByOwner(after)) return; // a Stop (or Pause) drops the messages that waited
  if (after.status === "done" || !(o.resume || held.length)) return void (held.length && deliverHeld(taskId, held));
  const message = [note, ...held].join("\n\n");
  const carry = { id: o.ext, value: o.carry };
  try {
    if (after.sessionId) open(after, message, null, "start", carry);
    else open(after, continuationFor(after, message), null, "fresh", carry);
  } catch (e) {
    reopenFailed(taskId, e);
  }
}

/** A session that moves (into a worktree, an extension's move) couldn't open again: the task fails. */
function reopenFailed(taskId: string, e: unknown) {
  const error = String((e as Error)?.message ?? e);
  updateTask(taskId, (x) => { x.status = "failed"; x.error = error; x.finishedAt = now(); delete x.now; });
  addEvent(taskId, { kind: "error", message: error });
  addEvent(taskId, { kind: "status", status: "failed" });
  schedulePush(taskId, "failed");
  pumpQueue();
}

function consume(l: Live) {
  (async () => {
    let error: string | null = null;
    try {
      for await (const m of l.q) onMessage(l, m);
    } catch (e: any) {
      if (!l.stopRequested && !l.lastResultWasError) error = String(e?.message ?? e);
    } finally {
      l.markEnded();
      for (const fn of sessionEndHooks) try { fn(l.taskId, l); } catch (e: any) { console.error(`[${l.taskId}] session end: ${e?.message ?? e}`); }
      if (l.idleTimer) clearTimeout(l.idleTimer);
      if (l.nowTimer) clearTimeout(l.nowTimer);
      if (l.bgSettle) clearTimeout(l.bgSettle);
      l.nextNow = undefined;
      for (const r of l.resolvers.values()) r.resolve({ behavior: "deny", message: "Session ended." });
      const replaced = live.get(l.taskId) !== l; // a resumed session already took over this task
      if (!replaced) live.delete(l.taskId);
      const t = replaced ? undefined : db.tasks.find((x) => x.id === l.taskId);
      if (t) {
        const wasActive = t.status === "running" || t.status === "waiting";
        t.pending = l.stopRequested ? [] : t.pending.filter((p) => p.detached);
        delete t.now;
        delete t.awaiting;
        delete t.queuedInputs;
        if (!l.held.length && !t.queuedMessages.length) delete t.stepsRefresh; // no result will answer it
        clearAsks(coordinatorId(t.id));
        if (wasActive) { // an owner's Pause left it paused already, so not here
          if (l.stopRequested) t.status = "stopped";
          else if (!error && t.pending.length) t.status = "waiting"; // a detached question card
          else if (!error) setTurnEnd(t); // the session ended mid-turn: the turn's end rule, like a result
        }
        if (error) { t.status = "failed"; t.error = error; addEvent(t.id, { kind: "error", message: error }); }
        if ((wasActive || error) && FINISHED_STATUSES.includes(t.status)) t.finishedAt = now();
        saveTask(t); // -> coordinator "asleep" (no live process)
        if (error) schedulePush(t.id, "failed");
        ownerAsked.delete(t.id); // no result will answer it
        settleSubAgents(t.id);
        if (wasActive && t.status === "done") bumpDoneOnce(t);
        if (wasActive || error) addEvent(t.id, { kind: "status", status: t.status, ...(t.status === "paused" ? { detail: pausedDetail(t) } : {}) });
        pumpQueue();
        if (t.migration?.phase === "moving") land(t, "confirmed", { ended: l }); // it confirmed, then its session ended by itself
        recheckExt(t);
        if (!l.stopRequested && t.status !== "stopped" && !pausedByOwner(t) && l.held.length) deliverHeld(t.id, l.held.splice(0));
      }
    }
  })();
}

function onMessage(l: Live, m: SDKMessage) {
  const taskId = l.taskId;
  const lifecycle = lifecycleOf(m);
  if (lifecycle) {
    const { changed, taken, lost } = applyLifecycle(l.inputs, lifecycle, l.lifecycle);
    if (taken !== undefined) { l.taken.add(taken); l.tookIn.add(taken); }
    if (lost) resendLost(l, lost);
    if (changed || lost) syncQueued(taskId);
    return;
  }
  switch (m.type) {
    case "system":
      if (m.subtype === "init") {
        const init = m;
        l.model = init.model;
        l.lifecycle = !!init.capabilities?.includes("msg_lifecycle_v1");
        if (getTask(taskId).sessionId !== init.session_id) updateTask(taskId, (t) => { t.sessionId = init.session_id; });
        noteMcpServers(mcpServersKey(taskMachine(getTask(taskId)), l.loginKey), (init.mcp_servers ?? []).map((s) => s.name)); // the next sessions' sub-agents
        if (!l.announced) {
          l.announced = true;
          const mcp = init.mcp_servers.filter((s) => s.name !== "dull").map((s) => `${s.name}${s.status === "connected" ? "" : ` (${s.status})`}`);
          addEvent(taskId, { kind: "system", text: `${init.model} · ${init.cwd} · ${init.skills.length} skills${mcp.length ? ` · MCP: ${mcp.join(", ")}` : ""}` });
        }
      } else if (m.subtype === "task_started" || m.subtype === "task_progress" || m.subtype === "task_updated" || m.subtype === "task_notification") {
        onTaskMessage(l, m);
      } else if (m.subtype === "background_tasks_changed") {
        const tasks = m.tasks.filter((x) => !x.ambient);
        l.background = new Set(tasks.filter((x) => x.task_type === "local_agent").map((x) => x.task_id));
        l.bgTasks = tasks.map((x) => ({ type: x.task_type, description: x.description }));
        settleSoon(l);
      }
      break;
    case "stream_event":
      if (m.parent_tool_use_id) break;
      markRunning(l, true);
      if (m.event.type === "content_block_delta" && m.event.delta.type === "text_delta")
        broadcast("delta", { taskId, text: m.event.delta.text });
      break;
    case "assistant": {
      markRunning(l, !m.parent_tool_use_id);
      if (!m.parent_tool_use_id) trackContext(l, contextUsed(m.message.usage));
      else trackSubContext(l, m.parent_tool_use_id, contextUsed(m.message.usage));
      const apiError: unknown = (m as any).api_error; // untyped wire fields (planLimit.ts LimitMessage)
      l.limit = turnLimit(l.limit, { kind: "assistant", parentToolUseId: m.parent_tool_use_id, apiError, apiErrorParams: (m as any).api_error_params });
      const planLimit = !m.parent_tool_use_id && apiError === "usage_limit_reached"; // the limit row at the result says it
      for (const b of m.message.content) {
        if (b.type === "text" && b.text.trim() && !handoffTurn(l.handoff) && !planLimit) { // a handoff turn is housekeeping: no thread rows
          const sub = m.parent_tool_use_id ? l.subByToolUse.get(m.parent_tool_use_id) : undefined; // its Messages thread
          addEvent(taskId, { kind: "text", text: b.text, parentToolUseId: m.parent_tool_use_id, ...(sub ? { agentId: sub } : {}) });
          if (!m.parent_tool_use_id) {
            l.said = true;
            l.leadIn.push(b.text.trim());
            updateTask(taskId, (t) => { t.lastText = clip(b.text.trim(), 300); });
          }
        } else if (b.type === "tool_use") {
          if (b.name.startsWith("mcp__dull__")) { l.hiddenToolIds.add(b.id); continue; } // housekeeping: keeps the lead-in
          if (!m.parent_tool_use_id) {
            if (b.name === "AskUserQuestion") attachLeadIn(l, b.id);
            l.leadIn = [];
          }
          if (b.name === "Agent" || b.name === "Task") l.agentCalls.set(b.id, (b.input ?? {}) as Record<string, unknown>);
          addEvent(taskId, { kind: "tool", toolUseId: b.id, name: b.name, summary: summarizeTool(b.name, b.input), input: b.input, parentToolUseId: m.parent_tool_use_id });
          const agentId = (m.parent_tool_use_id && l.subByToolUse.get(m.parent_tool_use_id)) || coordinatorId(taskId);
          setNow(l, { agentId, text: nowText(b.name, b.input), since: now() });
        }
      }
      if (m.error && !planLimit) addEvent(taskId, { kind: "error", message: `API error: ${m.error}` });
      break;
    }
    case "user": {
      const content = m.message.content;
      if (Array.isArray(content))
        for (const b of content as any[])
          if (b.type === "tool_result" && !l.hiddenToolIds.has(b.tool_use_id)) {
            const full = resultText(b.content);
            const preview = clip(full, 600);
            const prs = lostPrLinks(full, preview);
            addEvent(taskId, { kind: "tool_result", toolUseId: b.tool_use_id, isError: !!b.is_error, preview, ...(prs.length ? { prs } : {}) });
          }
      break;
    }
    case "result": {
      // the messages this turn consumed (user_message_uuids); a turn whose model never ran holds the owner's (resultTook)
      const [took, rest] = resultTook(l.inputs, m);
      l.inputs = rest;
      for (const x of took) for (const s of x.seqs ?? []) l.tookIn.add(s);
      if (!l.inputs.length && !l.held.length && getTask(taskId).stepsRefresh) updateTask(taskId, (x) => { delete x.stepsRefresh; });
      syncQueued(taskId);
      const ok = m.subtype === "success" && !m.is_error;
      const text = m.subtype === "success" ? m.result : (m.errors?.join("\n") || m.subtype);
      l.lastResultWasError = !ok;
      const asked = l.handoff;
      l.handoff = null;
      // this result ends a handoff turn; a milestone ask that wasn't confirmed leaves the coordinator's own turn: an ordinary end
      const handoff = handoffTurn(asked) ? asked : null;
      if (asked && !handoff) addEvent(taskId, { kind: "system", text: postponedRow(asked.answer?.note) });
      const said = l.said;
      l.said = false;
      const moving = getTask(taskId).migration?.phase === "moving" && !l.stopRequested; // it confirmed a migration: the task lands on `to`
      const interrupted = !!l.migration?.interrupting && !ok && !l.stopRequested; // the app interrupted it for the handover
      if (l.migration) l.migration.interrupting = false;
      // the owner's Send now interrupted it (sendNow): the queued message runs next; a turn that ended anyway is an ordinary end
      const diverted = l.diverting && !ok && !l.stopRequested && !interrupted;
      // a turn that ended on its own just before the interrupt landed: the interrupt hits the next turn, the owner's queued
      // message, so that one is quiet too (its message, taken in, is then sent back by the reply gate's fallback below)
      l.diverting = l.diverting && ok && !l.stopRequested && l.inputs.some((x) => x.owner);
      // new_worktree made one this turn: the session moves into it now (a handoff asked meanwhile waits for a later turn end);
      // a Send now keeps it for the next turn's end
      const move = l.moveTo && ok && !l.stopRequested && !moving && !interrupted ? l.moveTo : null;
      const dropped = !!l.moveTo && !move && !moving && !interrupted && !diverted; // it failed or was stopped: this session ends below
      if (!diverted) l.moveTo = undefined;
      const hit = l.stopRequested || moving || interrupted || diverted ? null : isLimitHit(l.limit, {
        ok, text, apiError: (m as any).api_error, apiErrorParams: (m as any).api_error_params, apiErrorStatus: m.subtype === "success" ? m.api_error_status : null,
      });
      l.limit = null;
      if (ok) requestWent(l);
      if (hit) { // stopped at the login's plan limit: no result row, no failed status
        l.nextNow = undefined;
        l.leadIn = [];
        l.turnActive = false;
        limitHit(l, hit, m, handoff && !handoff.ride && handoff.status !== "running" && handoff.status !== "waiting" ? handoff.status : null);
        break;
      }
      const extSaysQuiet = forExt(l, (e, s) => e.quietTurn?.(s, ok)).some(Boolean); // every extension's, always (each updates its own state)
      const extQuiet = !moving && !interrupted && !diverted && !move && !dropped && extSaysQuiet; // e.g. an extension's move confirmed, or interrupted for it
      // housekeeping: no result row, status row, unread or notification
      const quiet = (!!handoff && ok && !l.stopRequested) || moving || interrupted || diverted || !!move || extQuiet;
      if (!quiet) addEvent(taskId, { kind: "result", ok, text: clip(text, 4000), costUsd: m.total_cost_usd, durationMs: m.duration_ms, turns: m.num_turns });
      l.nextNow = undefined; // the turn is over: no "Now" (background sub-agents set it again)
      l.leadIn = [];
      l.turnActive = false;
      const max = contextMax(m.modelUsage, l.model);
      if (max && max !== l.ctxMax) { l.ctxMax = max; trackContext(l, 0); }
      if (interrupted) { // the task's status stays: the handover request comes next, as its own turn
        updateTask(taskId, (x) => { addResultCost(l, x, m); x.turns += m.num_turns; delete x.now; });
        afterInterrupt(l);
        break;
      }
      if (diverted) { // the task's status stays: the owner's message runs next, as its own turn
        l.said ||= said; // its text still counts toward the unread of the turn that ends
        updateTask(taskId, (x) => {
          addResultCost(l, x, m); x.turns += m.num_turns; delete x.now; x.pending = x.pending.filter((p) => l.resolvers.has(p.id) || p.detached);
        });
        if (!l.inputs.length) settleAfterBackground(l); // the message went into the stopped turn: no turn comes, the end applies now
        break;
      }
      if (move) {
        updateTask(taskId, (x) => {
          addResultCost(l, x, m); x.turns += m.num_turns; x.error = null; x.pending = x.pending.filter((p) => p.detached); delete x.now;
        });
        moveSession(l, move);
        break;
      }
      if (extQuiet) { // the task's status stays: the extension's housekeeping goes on (its move now, or it was cancelled meanwhile)
        dropStaleAsks(taskId);
        const asks = l.stopRequested ? [] : awaitedBy(coordinatorId(taskId)); // pushInto cleared Task.awaiting for this turn
        updateTask(taskId, (x) => {
          addResultCost(l, x, m); x.turns += m.num_turns; x.pending = x.pending.filter((p) => p.detached); delete x.now;
          if (asks.length && ok && x.status === "running") x.awaiting = asks;
        });
        forExt(l, (e, s) => e.turnEnd?.(s, { ok }));
        if (live.get(taskId) === l && !l.input.closed) { // nothing switched (blocked, or cancelled meanwhile): the turn's end applies
          if (l.held.length && !holdsMessages(l)) for (const msg of l.held.splice(0)) pushInto(l, msg);
          if (!l.inputs.length) settleAfterBackground(l);
        }
        break;
      }
      dropStaleAsks(taskId); // a fleet job that ended or is gone: nothing to wait for
      const waitingOn = l.stopRequested ? [] : awaitedBy(coordinatorId(taskId)); // agents it asked (message_agent expectReply), open fleet jobs
      let wait: string | null = null;
      let sendBack = false;
      let carryOn = false;
      // the owner's messages it took in and left unanswered (ownerReplies.ts): back to answer them, unless another input
      // runs next (checked at that turn's end) or this end is housekeeping
      const replyGate = ok && !l.stopRequested && !quiet && !dropped && !handoff && !l.input.closed && !l.inputs.length;
      let replyBack: number[] = [];
      let gaveUp: number[] = [];
      const t = updateTask(taskId, (t) => {
        addResultCost(l, t, m);
        t.turns += m.num_turns;
        // Background sub-agents outlive the coordinator's turn: their open requests stay, and the task keeps running for them.
        // Detached question cards stay too.
        t.pending = t.pending.filter((p) => l.resolvers.has(p.id) || p.detached);
        delete t.now;
        if (waitingOn.length && ok) t.awaiting = waitingOn; // running, but holds no slot until a reply wakes it
        else delete t.awaiting;
        if (l.stopRequested) { if (!pausedByOwner(t)) t.status = "stopped"; } // an owner's Pause stays paused (a Stop after it wins)
        else if (ok) {
          const end = turnEndStatus(t, restartAhead(t));
          const agentsBusy = l.background.size > 0;
          const ownerWait = waitsOnOwner(t);
          if (replyGate) {
            // a partial reply waits while the end holds for work or for the owner
            const holds = blockedOnOwner(t) || waitingOn.length > 0 || holdsForBackground(end, agentsBusy, l.bgTasks, ownerWait) || t.pending.length > 0;
            const plan = replyPlan(t.unanswered, (seq) => l.tookIn.has(seq), (seq) => holds && l.acked.has(seq));
            setUnanswered(t, plan.list);
            ({ sendBack: replyBack, gaveUp } = plan);
          }
          if (replyBack.length) t.status = "running"; // back to answer the owner
          else if (blockedOnOwner(t)) t.status = "waiting";
          else if (waitingOn.length || holdsForBackground(end, agentsBusy, l.bgTasks, ownerWait)) {
            t.status = "running";
            const shown = holdsForBackground(end, false, l.bgTasks, ownerWait) ? l.bgTasks : l.bgTasks.filter((x) => x.type === "local_agent");
            wait = waitText(shown, agentsBusy, waitingOn.map(agentName));
            if (wait) t.now = { agentId: coordinatorId(taskId), text: wait, since: now() };
          } else if (t.pending.length) t.status = "waiting"; // detached question cards: it waits for the owner's answer
          else {
            const missing = missingReports(l.integrations, t.integrationReports);
            const gate = quiet || moving || l.input.closed ? "end" : reportGate(end.status, missing.length > 0, l.reportSentBack);
            if (gate === "send-back") { sendBack = true; t.status = "running"; } // back to file the usage report
            else {
              if (gate === "missing") markMissing(t, missing);
              setTurnEnd(t, end);
              if (gate === "end" && !quiet && !dropped && !l.input.closed && !l.removeAtEnd && !t.migration && !extensions().some((e) => e.busy?.(t))
                && !l.held.length && handoffWaitedFor({ noticed: l.handoffNoticed, used: l.ctxUsed, settings: db.settings.contextReset, task: t })) {
                carryOn = true; // it ended the turn to wait for a handoff that isn't due: told to carry on, never paused
                t.status = "running";
              }
            }
          }
          t.error = null;
        } else { t.status = "failed"; t.error = clip(text, 1000); }
        if (FINISHED_STATUSES.includes(t.status)) t.finishedAt = now(); // saveTask clears it for the others
      });
      if (moving) { land(t, "confirmed"); break; }
      if (quiet) {
        finishHandoff(l, handoff!);
        pumpQueue();
        const cur = live.get(taskId); // a handover request that waited for this handoff turn: the idle session it left gets it now
        if (cur && !cur.turnActive && !cur.input.closed) migrationStep(taskId, { kind: "turn-end", status: getTask(taskId).status });
        forExt(l, (e, s) => e.turnEnd?.(s, { ok }));
        break;
      }
      if (gaveUp.length) addEvent(taskId, { kind: "system", text: replyGaveUpRow(ownerMsgs(taskId, gaveUp)) });
      if (replyBack.length) { // no status row, push or unread yet: the turn that answers ends it (its text counts then)
        l.said ||= said;
        sendBackForReply(l, replyBack);
        break;
      }
      if (sendBack) {
        coordinatorTurnEnded(taskId, ownerAsked.delete(taskId), said);
        sendBackForReport(l);
        break;
      }
      if (carryOn) {
        coordinatorTurnEnded(taskId, ownerAsked.delete(taskId), said);
        carryOnWithoutHandoff(l);
        break;
      }
      // settled with no handoff due (a waiting step, a review end, a card): the notice is spent
      if (t.status !== "running" && !thresholdReached(l.ctxUsed, db.settings.contextReset)) l.handoffNoticed = false;
      if (t.status === "failed") bumpRoutineStat(t, "failed");
      if (t.status === "done") bumpDoneOnce(t);
      // a Stop's or Pause's own row said why already
      const detail = t.status === "done" ? finishedItself(t) : t.status === "paused" && !l.stopRequested ? pausedDetail(t) : t.status === "running" ? wait ?? undefined : undefined;
      addEvent(taskId, { kind: "status", status: t.status, ...(detail ? { detail } : {}) });
      coordinatorTurnEnded(taskId, ownerAsked.delete(taskId), said); // at most one Messages unread per turn
      const stopped = l.stopRequested;
      const told = stopped ? undefined : finishKind(t); // review, paused (not for the restart), done, failed
      if (told) schedulePush(taskId, told);
      l.stopRequested = false;
      if (dropped) { endDroppedMove(l); pumpQueue(); break; } // the next message resumes in the new worktree
      armIdleTimer(l);
      pumpQueue();
      if (handoff) { // a handoff turn that failed or was stopped
        for (const msg of l.held.splice(0)) pushInto(l, msg);
        forExt(l, (e, s) => e.turnEnd?.(s, { ok }));
      } else {
        migrationStep(taskId, { kind: "turn-end", status: t.status }); // the moment for a handover, or the task finished (dropped)
        if (l.held.length && !holdsMessages(l)) for (const msg of l.held.splice(0)) pushInto(l, msg); // the migration holding them ended
        removeAfterTurn(l, stopped); // remove_worktree said yes: it goes now (the session closes, so no handoff)
        if (t.status === "done" || t.status === "review") void cleanAtTaskEnd(taskId); // finished sub-agents' clean, merged trees (d-0109)
        forExt(l, (e, s) => e.turnEnd?.(s, { ok }));
        if (ok) maybeHandoff(l, "turn-end"); // context ≥ the threshold: ask for the diary + confirm (never mid-turn)
      }
      break;
    }
    case "rate_limit_event":
      l.limit = turnLimit(l.limit, { kind: "rate-limit", info: m.rate_limit_info });
      if (l.remote) { machineRateLimit(l, m.rate_limit_info); break; } // a paired machine's plan isn't this PC's usage meter
      if (m.rate_limit_info.status !== "rejected") requestWent(l);
      if (!forExt(l, (e, s) => e.rateLimit?.(s, m.rate_limit_info)).some(Boolean)) recordLoginRateLimit(m.rate_limit_info); // else an extension's login
      break;
  }
}

/** Sub-agent lifecycle from the SDK's task_* messages (only local_agent tasks: Agent tool calls, not background shells). */
function onTaskMessage(l: Live, m: TaskMessage) {
  const taskId = l.taskId;
  const toolUseId = "tool_use_id" in m ? m.tool_use_id : undefined;
  const call = toolUseId ? l.agentCalls.get(toolUseId) : undefined;
  if (m.subtype === "task_started") {
    const isAgent = m.task_type ? m.task_type === "local_agent" : !!(m.subagent_type || call);
    if (!isAgent || m.ambient) return;
    if (toolUseId) l.subByToolUse.set(toolUseId, subAgentId(taskId, m.task_id));
  }
  const t = getTask(taskId);
  const coordinator = { model: t.model || db.settings.models.coordinator.model, effort: t.effort ?? db.settings.models.coordinator.effort };
  const parent = m.subtype === "task_started" && m.parent_task_id ? subAgentId(taskId, m.parent_task_id) : null;
  const next = subAgentUpdate(getAgent(subAgentId(taskId, m.task_id)), m, {
    taskId, at: now(),
    choice: subAgentModel("subagent_type" in m ? m.subagent_type : undefined, call, db.settings.models, coordinator),
    parentId: parent && getAgent(parent) ? parent : coordinatorId(taskId),
  });
  if (next) putAgent({ ...next, status: withPending(next.status, t.pending.some((p) => p.agentId === next.id)) });
  if (m.subtype === "task_notification") settleSoon(l); // fallback when background_tasks_changed isn't sent
}

/** AgentInfo.context from the latest main-loop response (used 0 = keep the last size, e.g. when only the window changed). */
function trackContext(l: Live, used: number) {
  if (used > 0) { l.ctxUsed = used; l.firstUsed ??= used; }
  if (!l.ctxUsed) return;
  const id = coordinatorId(l.taskId);
  l.ctxMax ??= getAgent(id)?.context?.max ?? DEFAULT_CONTEXT_MAX;
  setContext(id, contextOf(l.ctxUsed, l.ctxMax, now()));
}

/**
 * A sub-agent's latest context size, from its own responses' usage (foreground and background sub-agents' messages both
 * stream with parent_tool_use_id; verified 2026-11-20). The soft ask reads it in the PostToolUse hook (subAgentHooks).
 */
function trackSubContext(l: Live, parentToolUseId: string, used: number) {
  const id = l.subByToolUse.get(parentToolUseId);
  if (!id || !used) return;
  const c = l.subCtx.get(id);
  if (c) c.used = used;
  else l.subCtx.set(id, { used, asked: 0 });
}

/** The "Now" row, throttled: the first change is written at once, then at most one write per NOW_MS. */
const NOW_MS = 1500;
function setNow(l: Live, next: Task["now"] | null) {
  l.nextNow = next;
  if (!l.nowTimer) writeNow(l);
}
function writeNow(l: Live) {
  l.nowTimer = null;
  const n = l.nextNow;
  if (n === undefined || !db.tasks.some((t) => t.id === l.taskId)) return;
  l.nextNow = undefined;
  updateTask(l.taskId, (t) => { if (n) t.now = n; else delete t.now; });
  l.nowTimer = setTimeout(() => writeNow(l), NOW_MS);
}

/**
 * Background work changed: settleAfterBackground after BG_SETTLE_MS, re-armed on each change. When a background task ends,
 * its list shrinks just before the CLI starts the coordinator's turn for the notification: settling at once flashed Paused.
 */
const BG_SETTLE_MS = 3000;
function settleSoon(l: Live) {
  if (l.bgSettle) clearTimeout(l.bgSettle);
  l.bgSettle = setTimeout(() => {
    l.bgSettle = null;
    if (live.get(l.taskId) === l) settleAfterBackground(l);
  }, BG_SETTLE_MS);
}

/**
 * The background work changed: if the coordinator isn't in a turn, nobody is asking and no background sub-agent runs, the
 * turn's end rule applies now (turnEndStatus: done, review or paused), unless other background work still holds it
 * (holdsForBackground): then the coordinator's "Now" row shows the current wait.
 */
function settleAfterBackground(l: Live) {
  const t = db.tasks.find((x) => x.id === l.taskId);
  if (!t || l.turnActive || t.status !== "running" || blockedOnOwner(t) || t.awaiting?.length || l.background.size || subAgentsBusy(t.id)) return;
  const end = turnEndStatus(t, restartAhead(t));
  if (holdsForBackground(end, false, l.bgTasks, waitsOnOwner(t))) {
    const text = waitText(l.bgTasks, false, []);
    const id = coordinatorId(t.id);
    if (text && t.now?.text !== text)
      updateTask(t.id, (x) => { x.now = { agentId: id, text, since: x.now?.agentId === id ? x.now.since : now() }; });
    return;
  }
  if (t.pending.length) { // detached question cards: it waits for the owner's answer
    t.status = "waiting";
    delete t.now;
    saveTask(t);
    addEvent(t.id, { kind: "status", status: "waiting" });
    armIdleTimer(l);
    pumpQueue();
    migrationStep(t.id, { kind: "turn-end", status: "waiting" });
    forExt(l, (e, s) => e.settled?.(s));
    return;
  }
  if (!l.input.closed && !l.inputs.length) { // nothing holds now: a partial reply waits no longer (ownerReplies.ts)
    const plan = replyPlan(t.unanswered, (seq) => l.tookIn.has(seq), () => false);
    setUnanswered(t, plan.list);
    if (plan.gaveUp.length) addEvent(t.id, { kind: "system", text: replyGaveUpRow(ownerMsgs(t.id, plan.gaveUp)) });
    if (plan.sendBack.length) {
      delete t.now;
      saveTask(t);
      return sendBackForReply(l, plan.sendBack);
    }
  }
  const missing = missingReports(l.integrations, t.integrationReports);
  const gate = l.input.closed ? "end" : reportGate(end.status, missing.length > 0, l.reportSentBack);
  if (gate === "send-back") { // the "Now" row no longer waits for background work, as at a turn's end
    delete t.now;
    saveTask(t);
    return sendBackForReport(l);
  }
  if (gate === "missing") markMissing(t, missing);
  const status = setTurnEnd(t, end);
  if (status !== "paused") t.finishedAt = now();
  delete t.now;
  saveTask(t);
  if (status === "done") bumpDoneOnce(t);
  addEvent(t.id, { kind: "status", status, detail: status === "paused" ? pausedDetail(t) : "Background sub-agents finished" });
  const kind = finishKind(t); // a pause for the restart tells nothing
  if (kind) schedulePush(t.id, kind); // settles: the coordinator's follow-up turn usually flips it back to running first
  armIdleTimer(l);
  pumpQueue();
  migrationStep(t.id, { kind: "turn-end", status }); // no longer working: the moment for a handover (or done: dropped)
  removeAfterTurn(l, false);
  if (status === "done" || status === "review") void cleanAtTaskEnd(t.id); // finished sub-agents' clean, merged trees (d-0109)
  forExt(l, (e, s) => e.settled?.(s));
}

/**
 * A turn ended with owner messages it took in still unanswered (ownerReplies.ts replyPlan): the coordinator goes back to
 * answer them with reply, the owner sees a small row. The task keeps running.
 */
function sendBackForReply(l: Live, seqs: readonly number[]) {
  const msgs = ownerMsgs(l.taskId, seqs);
  addEvent(l.taskId, { kind: "system", text: replySentBackRow(msgs) });
  pushInto(l, replySendBackText(msgs), false);
}

/** A done or review end without a required usage report (reportGate): the coordinator goes back to file it, once per session. */
function sendBackForReport(l: Live) {
  l.reportSentBack = true;
  const missing = missingReports(l.integrations, db.tasks.find((x) => x.id === l.taskId)?.integrationReports);
  addEvent(l.taskId, { kind: "system", text: sentBackRow(missing) });
  pushInto(l, sendBackText(missing), false);
}

/** It ended (done or review) without these required reports after being sent back once: flagged for the Dull agent. Mutates t. */
function markMissing(t: Task, missing: readonly OnIntegration[]) {
  const at = now();
  t.integrationReportMissing = { ...t.integrationReportMissing, ...Object.fromEntries(missing.map((o) => [o.id, at])) };
}

/** A restart is pending, or `t`'s merged change waits for the one that brings it live (Task.liveWait): its turn end pauses for it. */
const restartAhead = (t: Pick<Task, "liveWait">) => restartPending() || !!t.liveWait;

/** A turn's end with nothing left to wait for: done, review or paused (progress.ts turnEndStatus), pausedFor with it. Mutates t. */
function setTurnEnd(t: Task, end = turnEndStatus(t, restartAhead(t))): TurnEnd["status"] {
  t.status = end.status;
  if (end.pausedFor) t.pausedFor = end.pausedFor;
  else delete t.pausedFor;
  return end.status;
}

/** A task in a turn-end status: the turn's end rule (setTurnEnd) put it there. */
const isTurnEnd = (s: Task["status"]) => s === "done" || s === "review" || s === "paused";

const PAUSED_BY_OWNER = "Paused by you";

/** Status row detail for a paused task. */
const pausedDetail = (t: Task) =>
  t.pausedFor === "restart" ? "Paused for the server restart" : t.pausedFor === "owner" ? PAUSED_BY_OWNER : "Paused, waiting for instructions";

/**
 * A queued follow-up (coordinator) or a background sub-agent can make work happen after a result; flip the task back to
 * running, a paused or done one too (not one the owner just stopped, paused or marked done: all set stopRequested).
 * saveTask clears finishedAt and pausedFor.
 */
function markRunning(l: Live, coordinator: boolean) {
  if (coordinator) { l.turnActive = true; notWaiting(l.taskId); } // also a turn the CLI starts itself (a background notification)
  if (l.idleTimer) { clearTimeout(l.idleTimer); l.idleTimer = null; }
  const t = getTask(l.taskId);
  const ownerHeld = l.stopRequested && (t.status === "stopped" || t.status === "done" || pausedByOwner(t));
  if (!ownerHeld && (t.status === "review" || t.status === "failed" || t.status === "paused" || t.status === "stopped" || t.status === "done"
    || (t.status === "waiting" && !blockedOnOwner(t))))
    updateTask(l.taskId, (x) => { x.status = "running"; });
}

/** How soon a session whose env changed (`Live.envStale`) closes once idle. */
const ENV_STALE_CLOSE_MS = 5_000;

/**
 * A project's session env changed (its linked claude.ai Project, d-0172): a live process keeps the env it started with, so
 * each of the project's live sessions closes at its next idle moment (the idle close's rules, after ENV_STALE_CLOSE_MS) and
 * the next message resumes it with the new env.
 */
export function reopenProjectSessions(projectId: string) {
  for (const l of live.values()) {
    if (db.tasks.find((x) => x.id === l.taskId)?.projectId !== projectId) continue;
    l.envStale = true;
    if (!l.turnActive) armIdleTimer(l); // mid-turn: the turn's end arms it
  }
}

function armIdleTimer(l: Live) {
  if (l.idleTimer) clearTimeout(l.idleTimer);
  const mins = db.settings.idleCloseMinutes;
  if (mins <= 0 && !l.envStale) return;
  l.idleTimer = setTimeout(() => {
    l.idleTimer = null;
    if (l.background.size || subAgentsBusy(l.taskId)) return armIdleTimer(l); // closing the process would kill running background sub-agents
    const t = db.tasks.find((x) => x.id === l.taskId);
    if (!t || t.status === "running" || (t.status === "waiting" && blockedOnOwner(t)) || l.handoff) return;
    if (maybeHandoff(l, "idle")) return; // a big session: diary + confirm first; the handoff turn's end closes it
    l.input.close();
  }, l.envStale ? ENV_STALE_CLOSE_MS : mins * 60_000);
}

function bumpRoutineStat(t: Task, key: "done" | "failed") {
  const r = db.routines.find((x) => x.id === t.routine?.routineId);
  if (r) { r.stats[key]++; saveRoutine(r); }
}

/** Status row detail when a turn's end finishes the task by itself. */
const finishedItself = (t: Task) => (t.steps.length ? "Every step done or skipped" : "The coordinator reported the task done");

/** A task counts once toward its routine's done stat, however often it is reopened and finishes again. Call before logging the done status. */
function bumpDoneOnce(t: Task) {
  if (readEvents(t.id).some((e) => e.event.kind === "status" && e.event.status === "done")) return;
  bumpRoutineStat(t, "done");
}

/**
 * Follow-up from the user: push into the live session, resume a closed one, or queue behind an exclusive project. The
 * coordinator gets it wrapped with where to answer (ownerMessage); fromOwner false = Start's plain "Continue.", sent as is.
 * files: the owner's attachments (uploads.ts): their section goes after the text; a draft adds them to Task.attachments.
 */
export function message(taskId: string, text: string, fromOwner = true, files: Attachment[] = []): Task {
  const t = getTask(taskId);
  text = text.trim();
  if (!text && !files.length) throw badRequest("Empty message.");
  ownerActed(taskId);
  if (t.status === "draft") {
    const all = mergeAttachments(t.attachments, files);
    t.description = [t.description, text].filter(Boolean).join("\n\n");
    if (all.length) t.attachments = all;
    saveTask(t);
    return start(taskId);
  }
  ownerAsked.add(taskId);
  const said = withAttachments(text, files, { where: filesWhere(t) });
  deliver(t, fromOwner ? (seq, at) => ownerMessage(said, seq, at) : said, userRow(text, files));
  return getTask(taskId);
}

/** "Ask for fresh summary": a queued message asking the coordinator for a report_progress at its next break (resumes a closed session). */
export function askSummary(taskId: string): Task {
  const t = getTask(taskId);
  if (!t.startedAt && !live.has(taskId)) throw badRequest("The task hasn't started yet.");
  if (t.status === "done") throw badRequest("The task is done. Use Summarize from log instead.");
  if (isScriptOnly(t) && !live.has(taskId)) throw badRequest("This build runs scripts with no agent: it reports when its scripts end. Ask an agent to have one look at it.");
  ownerActed(taskId);
  ownerAsked.add(taskId);
  addEvent(taskId, { kind: "system", text: "You asked for a fresh summary" });
  deliver(t, SUMMARY_REQUEST, null);
  return getTask(taskId);
}

/** "Refresh steps": a queued message asking the coordinator for revise_steps at its next break; Task.stepsRefresh until it answers. */
export function refreshSteps(taskId: string): Task {
  const t = getTask(taskId);
  if (!t.startedAt && !live.has(taskId)) throw badRequest("The task hasn't started yet.");
  if (t.status === "done") throw badRequest("The task is done.");
  if (isScriptOnly(t) && !live.has(taskId)) throw badRequest("This build runs scripts with no agent: its steps follow its scripts. Ask an agent to have one look at it.");
  if (t.stepsRefresh) throw new HttpError(409, "Already asked. Waiting for the coordinator to update the steps.");
  ownerActed(taskId);
  ownerAsked.add(taskId);
  addEvent(taskId, { kind: "system", text: "You asked to refresh the steps" });
  deliver(t, STEPS_REQUEST, null);
  return updateTask(taskId, (x) => { x.stepsRefresh = { at: now() }; });
}

/** Messages: the owner writes in a coordinator's thread (files: their attachments). Returns the logged user row. */
export function messageCoordinator(taskId: string, text: string, files: Attachment[] = []): TaskEventEnvelope {
  const t = getTask(taskId);
  text = text.trim();
  if (!text && !files.length) throw badRequest("Empty message.");
  if (!t.startedAt && !live.has(taskId)) throw badRequest("This task hasn't started yet. Start it from the task page.");
  ownerActed(taskId);
  ownerAsked.add(taskId);
  const said = withAttachments(text, files, { where: filesWhere(t) });
  return deliver(t, (seq, at) => ownerMessage(said, seq, at), userRow(text, files))!;
}

export const ALREADY_DELIVERED = "Already delivered: the agent has read it.";
const withdrawing = new Set<string>();

/**
 * POST /api/tasks/:id/queued/:seq/withdraw: the owner takes back a queued message (Delete), and with andLater every later
 * one (Edit), oldest first, until one the agent took in meanwhile. Each gets a user_withdrawn row; the texts come back.
 */
export async function withdrawQueued(taskId: string, seq: number, andLater: boolean): Promise<WithdrawResult> {
  const t = getTask(taskId);
  const l = live.get(taskId);
  if (!t.queuedInputs?.some((x) => x.seq === seq)) {
    if (l?.taken.has(seq)) throw new HttpError(409, ALREADY_DELIVERED);
    throw new HttpError(404, "That message isn't queued.");
  }
  if (!l || l.input.closed) throw new HttpError(409, "The agent's session has ended.");
  const c = canceller(l);
  if (!c) throw new HttpError(409, "This session runs on a paired machine: its queued messages can't be taken back.");
  if (withdrawing.has(taskId)) throw new HttpError(409, "Already taking messages back. Try again in a moment.");
  const plan = withdrawPlan(l.inputs, seq, andLater);
  if (!plan) throw new HttpError(404, "That message isn't queued.");
  withdrawing.add(taskId);
  for (const x of plan) x.withdrawing = true;
  const out = await cancelInOrder(plan, (x) => (live.get(taskId) === l ? c.cancelAsyncMessage(x.uuid) : Promise.resolve(false)), (x) => {
    const i = l.inputs.indexOf(x);
    if (i < 0) return false;
    l.inputs.splice(i, 1);
    addEvent(taskId, { kind: "user_withdrawn", seq: x.owner!.seq });
    updateTask(taskId, (y) => { setUnanswered(y, dropMessage(y.unanswered, x.owner!.seq)); }); // gone: nothing to answer
    return true;
  }).finally(() => withdrawing.delete(taskId));
  const settled = settleWithdraw(l.inputs, plan, out);
  if (settled.taken !== undefined) l.taken.add(settled.taken);
  for (const x of settled.lost) resendLost(l, x);
  syncQueued(taskId);
  if (!out.withdrawn.length) throw new HttpError(409, out.error ? `Couldn't take it back: ${clip(oneLine(out.error), 200)}` : ALREADY_DELIVERED);
  if (live.get(taskId) === l && !l.turnActive && !l.inputs.length) settleAfterBackground(l); // it came after the turn's end: nothing else will start
  return { withdrawn: out.withdrawn.map((x) => x.owner!.seq), text: withdrawnText(out.withdrawn.map((x) => x.owner!)) };
}

export const SENT_NOW_ROW = "You sent your message now: the agent stopped what it was doing to read it";
const NOT_QUEUED = "That message isn't queued.";

/**
 * POST /api/tasks/:id/queued/:seq/now (d-0135, Send now): the owner's queued message runs next. A plain interrupt stops the
 * coordinator's turn; the CLI keeps its queue, so the message stays queued and runs as the next turn (its result is quiet:
 * Live.diverting). The turn's open cards are denied (a background sub-agent's stay); one interrupt only, never on a card's
 * deny, so it can't hit the message's own turn. A session without command_lifecycle frames takes any owner message it
 * hasn't answered yet.
 */
export async function sendNow(taskId: string, seq: number): Promise<Task> {
  getTask(taskId);
  const l = live.get(taskId);
  if (l?.taken.has(seq)) throw new HttpError(409, ALREADY_DELIVERED);
  const x = l?.inputs.find((i) => i.owner?.seq === seq);
  if (!l || !x || x.cancelled || (l.lifecycle && !x.queued)) throw new HttpError(404, NOT_QUEUED);
  if (x.withdrawing) throw new HttpError(409, "It is being taken back.");
  if (!l.turnActive || l.input.closed) throw new HttpError(409, "No turn is running: the agent reads it next anyway.");
  if (l.diverting) return getTask(taskId); // already stopping the turn for a message
  l.diverting = true;
  const pending = getTask(taskId).pending;
  for (const [id, r] of [...l.resolvers]) {
    const ref = parseAgentId(pending.find((p) => p.id === id)?.agentId ?? "");
    if (ref?.kind === "subagent" && l.background.has(ref.sdkTaskId)) continue; // a background sub-agent's card outlives the turn
    r.resolve({ behavior: "deny", message: "The owner sent a message instead: read it first." });
    l.resolvers.delete(id);
    clearPending(taskId, id, "cancelled");
  }
  addEvent(taskId, { kind: "system", text: SENT_NOW_ROW });
  try { await l.q.interrupt(); } catch (e: any) {
    l.diverting = false;
    throw new HttpError(409, `Couldn't stop the turn: ${clip(oneLine(String(e?.message ?? e)), 200)}`);
  }
  return getTask(taskId);
}

/**
 * Messages: the owner writes to a sub-agent. Sub-agents can't take messages directly (SDK), so the coordinator relays it
 * with SendMessage (to = the SDK task id, which is the Agent tool's agentId). The owner's row lands in the sub-agent's thread.
 */
export function relayToSubAgent(taskId: string, sdkTaskId: string, text: string, files: Attachment[] = []): TaskEventEnvelope {
  const t = getTask(taskId);
  const sub = getAgent(subAgentId(taskId, sdkTaskId));
  if (!sub) throw new HttpError(404, "Sub-agent not found");
  text = text.trim();
  if (!text && !files.length) throw badRequest("Empty message.");
  ownerActed(taskId);
  ownerAsked.add(taskId);
  const row = addEvent(taskId, userRow(text, files, sub.id));
  addEvent(taskId, { kind: "system", text: `Relaying your message to ${sub.name}` });
  deliver(t,
    `The user sent a message to your sub-agent "${sub.name}" (agentId ${sdkTaskId}) from Dull:\n\n${withAttachments(text, files, { where: filesWhere(t) })}\n\n` +
    `Forward it verbatim with SendMessage (to: "${sdkTaskId}"); that continues the agent with its context, also when it already finished. ` +
    "Don't do the work yourself. When it answers, give the user its answer in 1-3 lines. If it can't be reached, say so in one line.",
    null);
  return row;
}

// A message from another agent (agentMessages.ts; rows already logged): straight into the session or a wake, like the owner's.
registerDeliverer("coordinator", (targetId, text, server) => {
  const taskId = targetId.slice("task:".length);
  if (server && heldForRestart(getTask(taskId))) { // the boot (or the restart called off) wakes it with this
    updateTask(taskId, (x) => { x.queuedMessages.push(text); });
    return "Held until after the server restart.";
  }
  deliver(getTask(taskId), text, null);
  const t = getTask(taskId);
  if (t.status !== "queued") return undefined;
  const b = blocker(t, "message");
  const why = b ? ` ${queuedDetail(b, t.projectId ? getProject(t.projectId).name : t.folder ?? "no project").replace(/\.?$/, ".")}` : "";
  return `It is queued.${why} It gets the message when it runs again.`;
});

/** Task.unanswered (ownerReplies.ts), absent when none is open. Mutates x. */
function setUnanswered(x: Task, list: OpenMessage[]) {
  if (list.length) x.unanswered = list;
  else delete x.unanswered;
}

/**
 * Push / resume / start (or queue). message = what the agent gets: a text, or for the owner's own message to the
 * coordinator a builder of its envelope from the row's seq and time (the row is logged first and opens in Task.unanswered);
 * shown = the user row the thread shows (the owner's raw
 * text and files; the text may be "" with files), null for none; returns that row. A message to a started task never
 * waits for the working-tasks limit, only for another task in its exclusive project; a never-started task obeys the start rules.
 */
export function deliver(
  t: Task, message: string | ((seq: number, at: string) => string), shown: UserRow | null, carry = true,
): TaskEventEnvelope | undefined {
  // an owner message to the coordinator (a builder): its row first (the envelope names its number), open until a reply covers it
  const first = typeof message === "string" ? undefined : addEvent(t.id, shown!);
  if (first) updateTask(t.id, (x) => { setUnanswered(x, openMessage(x.unanswered, first.seq)); });
  let text = typeof message === "string" ? message : message(first!.seq, first!.at);
  const row = () => first ?? (shown ? addEvent(t.id, shown) : undefined);
  const toOpen = first ? null : shown; // open() logs it after the session's first send; already logged: nothing
  const own = text;
  if (heldForRestart(t) && t.queuedMessages.length) { // server lines held for the restart (the deliverer above) come first
    const held = t.queuedMessages.slice();
    updateTask(t.id, (x) => { x.queuedMessages = []; });
    text = [...held, text].join("\n\n");
  }
  const waiting = cleaning.get(t.id); // its worktree is being removed, or its session moves: after that
  if (waiting) { waiting.push(text); return row(); }
  const held = autopilots.get(t.id);
  // for the session autopilot (or the worktree's creation) opens; stopped while making the worktree, the message carries it on
  if (held && !(needsWorktree(t) && t.status !== "running")) { held.push(text); return row(); }
  const active = isActive(t) && live.has(t.id); // a waiting task asleep on a detached card still checks its machine
  const b = active ? null : blocker(t, t.startedAt ? "message" : "start");
  if (b) {
    queue(t, b, text);
    return row();
  }
  if (t.awaiting) updateTask(t.id, (x) => { delete x.awaiting; }); // a turn starts; set again at its end if still waiting
  const l = live.get(t.id);
  if (l && !l.input.closed) {
    // after the handoff turn (a milestone ask turned down holds nothing: the coordinator's own turn goes on), or for the next session
    if ((l.handoff && !(l.handoff.ride && l.handoff.answer?.ready === false)) || holdsMessages(l)) { l.held.push(text); return row(); }
    const busy = l.turnActive || l.inputs.length > 0; // an idle session with nothing waiting takes it at once: it never shows Queued
    const uuid = pushInto(l, text, carry);
    const logged = row();
    const sent = busy && logged && shown && text === own ? l.inputs.find((x) => x.uuid === uuid) : undefined;
    if (sent) sent.owner = { seq: logged!.seq, text: shown!.text };
    if (!active || (t.status === "waiting" && !blockedOnOwner(t))) updateTask(t.id, (x) => { x.status = "running"; x.finishedAt = null; });
    return logged;
  }
  if (t.sessionId && freshOnWake(t.handoffAt, now(), db.settings.contextReset.idleHours)) {
    // handed over at an idle close, long enough ago: a fresh session from the diary instead of a resume
    const used = getAgent(coordinatorId(t.id))?.context?.used ?? 0;
    updateTask(t.id, (x) => { x.sessionId = null; delete x.handoffAt; });
    setContext(coordinatorId(t.id), null);
    const logged = row();
    addEvent(t.id, { kind: "system", text: resetRow(used) });
    open(getTask(t.id), continuationFor(getTask(t.id), text), null, "fresh");
    return logged;
  }
  if (t.sessionId) {
    if (t.handoffAt) updateTask(t.id, (x) => { delete x.handoffAt; }); // a sooner wake resumes the handed-over session
    return open(t, text, toOpen, "wake") ?? first; // asleep: wake it (resume + brief + current state)
  }
  // after a context reset (or a session that never got going): continue fresh; an interrupted or stopped autopilot runs on,
  // and a worktree task that never had a session begins (its worktree first when missing)
  if (t.startedAt && !beginsAgain(t)) {
    const landed = t.migration?.phase === "waiting"; // migrated here: its note (and what queued with it) first, its own lead
    const joined = landed ? [...t.queuedMessages.splice(0), text].join("\n\n") : text;
    const lead = landed ? MIGRATION_LEAD : t.build && !t.turns ? buildLeadFor(t) : undefined; // a build no agent touched yet
    return open(t, continuationFor(t, joined, lead), toOpen, "fresh") ?? first;
  }
  const logged = row();
  begin(t, [text]);
  return logged;
}

/** Stop (an interrupt: the next message resumes it) or Force stop (hard); cleanup false: no worktree removal (removeTask's own). */
export async function stop(taskId: string, hard = false, cleanup = true) {
  const t = getTask(taskId);
  const trigger = cleanup ? stopTrigger(t.status, !!(t.sessionId || t.startedAt), hard) : null;
  const out = await stopTask(taskId, hard);
  if (trigger) void cleanUp(taskId, trigger);
  return out;
}

/**
 * POST /api/tasks/:id/pause (the owner's Pause, d-0133): a soft Stop that leaves the task paused (pausedFor "owner", "Paused
 * by you"): the turn interrupted, cards and scripts stopped, the session and worktree kept, no push; a message resumes it.
 */
export async function pause(taskId: string) {
  const t = getTask(taskId);
  if (t.status !== "running" && t.status !== "waiting") throw badRequest("Only a running or waiting task can pause.");
  if (isScriptOnly(t) && !live.has(taskId)) throw badRequest("A build with no agent can't pause. Stop it instead.");
  return stopTask(taskId, false, "paused");
}

/** Stop or Pause (as "paused": ends paused for the owner, never from the queue: pause refuses a queued task). */
async function stopTask(taskId: string, hard: boolean, as: "stopped" | "paused" = "stopped") {
  const t = getTask(taskId);
  ownerActed(taskId);
  cleaning.get(taskId)?.splice(0); // messages that waited for a removal or a move: dropped by the stop, like autopilot's
  extStopped(t); // e.g. an extension's interrupt deadline
  if (t.migration && t.migration.phase !== "waiting") endMigration(t, cancelledRow(machineName(t.migration.to)), false); // not landed: dropped
  clearAsks(coordinatorId(taskId));
  if (t.awaiting) updateTask(taskId, (x) => { delete x.awaiting; });
  const scripted = stopScripts(taskId); // a running script (autopilot or run_script) is killed: outcome "stopped"
  if (t.status === "queued") {
    updateTask(taskId, (x) => {
      x.status = x.sessionId || x.startedAt || x.build ? "stopped" : "draft"; // a build that never ran: cancelled, not a draft
      const project = x.status === "draft" ? db.projects.find((p) => p.id === x.projectId) : undefined;
      if (project) x.title = afterProjectPrefix(x.title, project.name) ?? x.title;
      x.finishedAt = now();
      delete x.startAt;
      delete x.startAfter;
      if (x.status === "draft") delete x.autoQueuedAt; // it joins Dull's queue again as a new entry
      x.pending = [];
      x.queuedMessages = x.migration ? x.queuedMessages.filter(isMigratedNote) : []; // landed on `to`: its next session still gets the note
    });
    addEvent(taskId, { kind: "status", status: getTask(taskId).status, detail: "Removed from queue" });
    return getTask(taskId);
  }
  // stopped, or paused for the owner (finishedAt: saveTask clears it for paused)
  const end = (x: Task) => {
    x.status = as; x.pending = []; x.finishedAt = now(); delete x.now;
    if (as === "paused") x.pausedFor = "owner";
  };
  const row: TaskEvent = { kind: "status", status: as, detail: as === "paused" ? PAUSED_BY_OWNER : hard ? "Force-stopped by you" : "Stopped by you" };
  const l = live.get(taskId);
  if (!l) {
    const paused = t.status === "paused";
    const moving = cleaning.has(taskId) && t.status === "running"; // between the sessions of a move
    if (t.status === "running" || t.status === "waiting" || paused) updateTask(taskId, end);
    if (scripted || autopilots.has(taskId) || paused || moving || t.status === "waiting") { // autopilot, a move or an asleep paused or waiting task: no session to end, so the stop is logged here
      addEvent(taskId, row);
      pumpQueue();
    }
    return getTask(taskId);
  }
  l.stopRequested = true;
  if (hard) { // a soft stop's interrupt keeps the CLI's queue: the frames settle those marks
    for (const x of l.inputs) x.queued = false;
    syncQueued(taskId);
  }
  const why = as === "paused" ? "Paused by the user." : "Stopped by the user.";
  for (const [id, r] of l.resolvers) { r.resolve({ behavior: "deny", message: why, interrupt: true }); clearPending(taskId, id, "cancelled"); }
  l.resolvers.clear();
  updateTask(taskId, end);
  addEvent(taskId, row);
  if (!l.turnActive) armIdleTimer(l); // held by background work: no result comes to arm it
  if (hard) l.q.close();
  else await l.q.interrupt().catch(() => l.q.close());
  pumpQueue();
  return getTask(taskId);
}

/**
 * DELETE /api/tasks/:id and the Dull agent's delete_draft: a live task is force-stopped first, then the task goes
 * with its events and agents (store.deleteTask: task_deleted + agent_deleted SSE). 404 for an unknown task.
 */
export async function removeTask(taskId: string) {
  const t = getTask(taskId);
  if (isLive(taskId)) await stop(taskId, true, false);
  else extStopped(t);
  cancelSettle(taskId);
  armDeadline(taskId, null);
  deleteTask(taskId);
  for (const w of db.tasks.filter((x) => x.startAfter === taskId && waitsToStart(x))) cancelWaiting(w, t.title, "was deleted");
  if (removesItself(t.worktreeAt, "deleted") && taskMachine(t) === LOCAL_MACHINE) void removeDeleted(taskId, t.worktreeAt); // its worktree goes too
  pumpQueue(); // it may have held Dull's queue or a line
}

/**
 * POST /api/tasks/:id/draft (Move to draft): a stopped task starts over as a draft with the same setup and number; its
 * run (session, events, agents, worktree) goes like a delete. Builds can't (Build again instead).
 */
export async function toDraft(taskId: string): Promise<Task> {
  const t = getTask(taskId);
  if (t.status !== "stopped") throw badRequest("Only a stopped task can go back to a draft.");
  if (t.build) throw badRequest("A build can't go back to a draft. Use Build again instead.");
  const project = t.projectId ? db.projects.find((p) => p.id === t.projectId) : undefined;
  const title = (project && afterProjectPrefix(t.title, project.name)) || t.title;
  const d = draftTask(title, t.description, project?.id ?? null, project ? (t.machineId ?? null) : null);
  Object.assign(d, {
    num: t.num, folder: t.folder, routine: t.routine && structuredClone(t.routine), permissionMode: t.permissionMode,
    model: t.model, effort: t.effort,
  });
  if (t.worktree) d.worktree = true;
  if (t.autoRoutine) d.autoRoutine = true;
  if (t.attachments?.length) d.attachments = t.attachments;
  draftFrom(t, d); // each extension copies what the draft keeps of its own fields (extensions.ts)
  await removeTask(taskId);
  return saveTask(d);
}

/** A draft that never ran (no session, never started): the only kind the Dull agent may delete. */
export const freshDraft = (t: Task) => t.status === "draft" && !t.sessionId && !t.startedAt;

export function closeSession(taskId: string) {
  const l = live.get(taskId);
  if (!l) return;
  l.stopRequested = true;
  l.input.close();
  setTimeout(() => { if (live.get(taskId) === l) l.q.close(); }, 5000).unref();
}

/** Mark done: the owner closes a task left for review or paused (open, waiting or failed steps, or none). A done task stays as it is. */
export function complete(taskId: string) {
  const t = getTask(taskId);
  if (t.status === "done") return t;
  if (t.status === "running" || t.status === "waiting") throw badRequest("Stop the task before marking it done.");
  ownerActed(taskId);
  closeSession(taskId);
  clearAsks(coordinatorId(taskId));
  const m = t.migration;
  armDeadline(taskId, null);
  updateTask(taskId, (x) => { x.status = "done"; x.finishedAt = now(); x.queuedMessages = []; x.pending = []; delete x.awaiting; delete x.migration; });
  if (m && m.phase !== "waiting") addEvent(taskId, { kind: "system", text: cancelledRow(machineName(m.to)) });
  bumpDoneOnce(t);
  addEvent(taskId, { kind: "status", status: "done" });
  return getTask(taskId);
}

/**
 * On boot: anything that was mid-run lost its process. It resumes by itself through the queue (so the limits and
 * exclusive projects hold), told why: the restart's note (restart.ts), else the server was stopped or crashed. The tasks
 * that asked for the restart (request_restart) are woken too, also when their turn had ended, to verify their change
 * (not one the owner stopped), and so is every task that paused for the restart (Task.pausedFor). Rules: restart.ts bootWake.
 * Open question cards stay for the owner, detached; approvals and plans are asked again (restart.ts cardsAfterBoot).
 * A task whose Task.liveWait commit is in `bootHead` (the commit this server booted from) is woken like a requester and
 * its liveWait cleared, on any boot; one paused for the restart whose liveWait isn't met stays paused for it (only a row;
 * queued when it holds server lines, d-0174).
 * Returns the tasks woken for a met liveWait and whether auto-pull restarted (index.ts tells the Dull agent: liveMetText).
 */
export function recover(bootHead: string | null = liveHead()): { liveMet: Task[]; byAutoPull: boolean } {
  const note = takeRestartNote();
  const liveMet: Task[] = [];
  for (const t of db.tasks) {
    if (t.migration?.phase === "handover" || t.migration?.phase === "moving") { // its session is gone: it moves without a handover
      land(t, t.migration.sync ? "confirmed" : "direct", { pump: false });
      continue;
    }
    recheckExt(t);
    // no session yet: its worktree is made again, or its scripts run again
    const again = t.status !== "running" && t.status !== "waiting" ? false : needsWorktree(t) ? "worktree" : resumesAutopilot(t) ? "scripts" : false;
    // <id>_wait outlives the boot (asks are memory-only) for jobs still open; while their integrations run here, a task
    // waiting only on such jobs, nothing cut off, keeps waiting
    const stale = staleFleetWaits(t.awaiting ?? [], t.fleet);
    const awaiting = (t.awaiting ?? []).filter((a) => !stale.includes(a));
    const fleets = awaiting.filter((a) => !!splitAwait(a));
    for (const a of fleets) addAsk(coordinatorId(t.id), a);
    // its merged change (request_restart from its worktree) is in the commit this server booted from
    const met = !!t.liveWait && !!bootHead && isAncestorSync(t.liveWait.sha, bootHead);
    const fleetWait = !met && fleets.every(waitsLive) && keepsFleetWait({ ...t, awaiting }, note, again !== false || subAgentsBusy(t.id));
    const wake = fleetWait ? null : bootWake(t, note, again, met);
    if (t.pending.length) t.pending = cardsAfterBoot(t.pending);
    if (met) delete t.liveWait; // also when it isn't woken (stopped, paused by the owner)
    if (wake?.waits) { // paused for a restart that didn't bring its merged change: it stays paused for the one that does
      // server lines held for the restart go in now (saveTask drops pausedFor); its turn end pauses again (restartAhead)
      if (t.queuedMessages.length) t.status = "queued";
      saveTask(t);
      addEvent(t.id, { kind: "system", text: wake.row });
    } else if (wake) {
      if (met) liveMet.push(t);
      t.status = "queued";
      // the boot that migrated pre-Dull data: a resumed session still has the old tool names in its prompt
      if (wake.message) t.queuedMessages.unshift(preDullMigration ? `${wake.message} ${RENAMED_TOOLS}` : wake.message);
      saveTask(t);
      addEvent(t.id, { kind: "system", text: wake.row });
    }
    if (fleetWait) {
      const ids = fleets.map((a) => splitAwait(a)!.job).join(", ");
      const names = [...new Set(fleets.map((a) => infoOf(splitAwait(a)!.id)?.name ?? splitAwait(a)!.id))].join(", ");
      if (stale.length) {
        const text = waitText([], false, awaiting.map(agentName));
        t.awaiting = awaiting;
        if (text) t.now = { agentId: coordinatorId(t.id), text, since: t.now?.since ?? now() };
      }
      addEvent(t.id, { kind: "system", text: `The server restarted. Still waiting for ${names}: ${ids}.` });
    } else {
      delete t.now;
      delete t.awaiting; // the other asks were in memory
    }
    if (met && !wake) saveTask(t);
    if (settles(t)) armSettle(t.id); // a done task's worktree settle was in memory
  }
  syncAll(); // coordinators from tasks (all asleep now), sub-agents that were running -> asleep
  pumpQueue();
  return { liveMet, byAutoPull: note?.by === "auto-pull" };
}

/**
 * These requesters no longer wait for the pending restart (it was called off, or restart_server dropped their pull
 * request): each paused for it only loses pausedFor and gets the server lines held for it. One with a Task.liveWait stays
 * paused for the restart that brings its merged change live (d-0174).
 */
export function releaseFromRestart(taskIds: string[]) {
  for (const t of db.tasks.filter((x) => taskIds.includes(x.id) && x.status === "paused" && x.pausedFor === "restart" && !x.liveWait)) {
    const held = t.queuedMessages.slice(); // server lines held for the restart: nothing holds them now
    updateTask(t.id, (x) => { delete x.pausedFor; x.queuedMessages = []; });
    try { if (held.length) deliver(getTask(t.id), held.join("\n\n"), null); }
    catch (e: any) { addEvent(t.id, { kind: "error", message: `Couldn't wake it: ${clip(oneLine(String(e?.message ?? e)), 300)}` }); }
  }
}

/**
 * The pending server restart was called off (restart_server's preflight failed, or cancel_restart; the requests are
 * cleared already): tasks paused for it stop waiting. A requester only loses pausedFor (it stays paused; its row and the
 * Dull agent's message tell it why); any other gets a row and a hidden message that wakes it to carry on. A task with a
 * Task.liveWait keeps waiting, paused for the restart that brings its merged change live (d-0174).
 */
export function restartCalledOff(why: string, requesterIds: string[]) {
  releaseFromRestart(requesterIds);
  for (const t of db.tasks.filter((x) => x.status === "paused" && x.pausedFor === "restart")) {
    if (requesterIds.includes(t.id) || t.liveWait) continue; // a liveWait waits for the restart that brings its change (d-0174)
    addEvent(t.id, { kind: "system", text: "The server restart was called off. Carrying on." });
    try {
      deliver(t, `The server restart you paused for was called off (${why}). Carry on where you left off.`, null);
    } catch (e: any) {
      addEvent(t.id, { kind: "error", message: `Couldn't wake it: ${clip(oneLine(String(e?.message ?? e)), 300)}` });
      updateTask(t.id, (x) => { delete x.pausedFor; });
    }
  }
}
