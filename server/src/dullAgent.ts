// The Dull agent: the app-wide agent pinned on top of Messages (agentId "dull"). It has no file, shell or web tools,
// only its own MCP tools over the app state, so it can't read the data folder or anything else on disk. One streaming
// session, resumed across messages and server restarts (sessionId in data/dull-agent.json); closed when idle.
import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { query, tool, createSdkMcpServer, type Query, type SDKMessage, type SDKResultMessage, type HookCallback } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import type { AgentInfo, Attachment, DullRespondBody, EffortLevel, Project, PullEvery, ReviewModelUsage, Task, TaskStatus, ThreadEntry, Usage } from "../../shared/types.ts";
import { defaultMachine, folderMachines, folderOn, taskMachine } from "../../shared/folders.ts";
import { LOCAL_MACHINE } from "../../shared/runner.ts";
import { baseEnv } from "./claudeLogin.ts";
import { claudeProjectUrl, findProject } from "../../shared/projects.ts";
import { findTask, taskRef } from "../../shared/taskRef.ts";
import { listMachines, machineName } from "./machines.ts";
import { db, DATA_DIR, saveTask, draftTask, recordLoginRateLimit, onTaskSaved, addEvent, agentGuard, PULL_EVERY, taskIdOf } from "./store.ts";
import { inputQueue, pumpQueue, releaseFromRestart, removeTask, stop as stopTask, restartCalledOff, start as startTask } from "./agent.ts";
import { dullTools } from "./extensions.ts";
import {
  busyForRestart, clearRestartRequests, pulledRestart, pullInProgress, restarting, restartRequests, restartStatusText, waitForCheckout, wakeForRestart,
} from "./restart.ts";
import { pullNow, restartServer, startPassOpen, takeStartPass, type PullNowHooks, type RestartServer } from "./autoPull.ts";
import { repoWorker, workerLabel } from "./projectPull.ts";
import { agentTools, AGENTS_RULE, registerDeliverer, sendAgentMessage, TASK_REF_RULE } from "./agentMessages.ts";
import { getAgent, putAgent, coordinatorId, nowText, setContext, onAgentSaved } from "./agents.ts";
import {
  contextMax, contextOf, contextUsed, DEFAULT_CONTEXT_MAX, freshOnWake, handedOverRow, handoffDue, handoffRequest, kTokens, postponedRow, resetRow,
  compactEnv,
} from "./context.ts";
import { addThreadEntry, bumpUnread, DULL_AGENT, WOKE_UP } from "./messages.ts";
import { BRIEF_RULE, briefTool, briefUpdatedSince, confirmHandoffTool, freshNote, hhmm, NOT_UPDATED, readBrief, stateSnapshot, wakeNote } from "./briefs.ts";
import { badRequest, clip, exampleFolder, LOCAL_NAME, LOCAL_NAME_LOWER, now, oneLine } from "./util.ts";
import { recordGuardBlock } from "./guardBlocks.ts";
import { stepStateLines, stepTitle } from "./steps.ts";
import { checkAsk, routineTools, whyMissing } from "./routineTools.ts";
import { dullCommandGate, mergeFrom, ownerAsks, respondCard, type MessageFrom } from "./dullApprovals.ts";
import { declineToolRequest, deleteToolAs, toolRequests, toolRequestsText, updateToolAs, updateToolAsk } from "./toolChanges.ts";
import { changeError, editedText, unqueueError } from "./taskChanges.ts";
import { startBuildTool } from "./buildStart.ts";
import { dullScheduleTools, listSchedulesTool, saveScheduleTool } from "./schedules.ts";
import { updateRunnerTool } from "./runnerUpdate.ts";
import { sweepWorktreesTool } from "./worktreeSweep.ts";
import { attachmentsOf, readAttachmentTool, userRow, withAttachments } from "./uploads.ts";
import { createProject, KINDS, machineCheckOf, updateProject } from "./projects.ts";
import { isSelfProject } from "./seed.ts";
import { autoStartAt } from "../../shared/dullProject.ts";
import { draftTools, dullRule, foldingIntegrations, ownDraftChange, reportDigest } from "./integrations/reports.ts";
import { applyRoutine, routineForTask, setTaskRoutine } from "./taskRoutine.ts";
import { onSelfProject } from "./routines.ts";
import { answered, failRuns, finishRun, usageDelta, usageTotals, type UsageTotals } from "./reviewRuns.ts";
import { checkToolCall } from "../../scripts/creds-guard.mjs";

const STATE_FILE = path.join(DATA_DIR, "dull-agent.json");
/**
 * sessionId = the session to resume; handoffAt = handed over at an idle close; reset = the next session starts fresh from
 * the diary; usage = the SDK's cumulative per-model totals at that session's last result (a resume continues from them);
 * promptHash = the system prompt that session works from (promptCatchUp).
 */
let state: {
  sessionId: string | null; handoffAt?: string; reset?: boolean; usage?: { sessionId: string; totals: UsageTotals }; promptHash?: string;
} = (() => {
  try { return JSON.parse(fs.readFileSync(STATE_FILE, "utf8")); } catch { return { sessionId: null }; }
})();
function saveState() {
  fs.writeFileSync(STATE_FILE + ".tmp", JSON.stringify(state, null, 2));
  fs.renameSync(STATE_FILE + ".tmp", STATE_FILE);
}

interface Live {
  q: Query;
  input: ReturnType<typeof inputQueue>;
  idleTimer: NodeJS.Timeout | null;
  /** Messages pushed whose result hasn't come yet (working while > 0). */
  open: number;
  closing: boolean;
  /** Resumed an old session; if it fails before init, start fresh once. */
  resumed: boolean;
  gotInit: boolean;
  first: string;
  model?: string;
  ctxMax?: number;
  ctxUsed?: number;
  /** A context handoff request is out; answer = the agent's confirm_handoff. */
  handoff: { kind: "threshold" | "idle"; used: number; at: number; answer?: { ready: boolean; note?: string } } | null;
  /** Messages that arrived during a handoff turn (with the review runs they carry and who sent them). */
  held: Held[];
  /** Started fresh after a context reset; the context size of its first response. */
  fresh: boolean;
  firstUsed?: number;
  /** It logged a text row this turn. */
  said: boolean;
  /** The review runs riding on `first`, and who sent it (a failed resume opens again with them). */
  firstRuns: string[];
  firstFrom: MessageFrom;
  /**
   * Pushed messages whose result hasn't come yet, by uuid (reviewRuns.answered), with who sent each: the owner-only tools
   * run only while the owner's own message is among them and nothing else is (ownerOk).
   */
  sent: { uuid: string; runIds: string[]; from: MessageFrom }[];
  /** The effort the session was opened with (settings may change later). */
  effort?: EffortLevel;
  /** The SDK's cumulative per-model totals at the last result (or what a resume continues from). */
  totals: UsageTotals;
}
type Held = { text: string; runIds: string[]; from: MessageFrom };
/** A message from another agent or the server (never the owner's OK). */
const OTHER: MessageFrom = { other: true };
let live: Live | null = null;
/**
 * The owner messaged it since its last turn end. Its turn that answers gets one Messages unread (owner, 2026-11-14);
 * turns the owner didn't start (restart wakes, routine reviews, other agents' messages) get none.
 */
let ownerAsked = false;

// ---------- AgentInfo ----------
/** Its status (the session's: working / idle / asleep); context and its open approval cards (pending) carry over. */
function setStatus(status: AgentInfo["status"], activity?: string) {
  const c = db.settings.models.coordinator;
  const prev = getAgent(DULL_AGENT);
  putAgent({
    id: DULL_AGENT, taskId: null, role: "dull", name: "Dull", model: c.model, ...(c.effort ? { effort: c.effort } : {}),
    status, ...(activity ? { activity } : {}), startedAt: prev?.startedAt ?? now(), ...(prev?.context ? { context: prev.context } : {}),
    ...(prev?.pending?.length ? { pending: prev.pending } : {}),
  });
}

/** AgentInfo.context from the latest response (used 0 = keep the last size). */
function trackContext(l: Live, used: number) {
  if (used > 0) { l.ctxUsed = used; l.firstUsed ??= used; }
  if (!l.ctxUsed) return;
  l.ctxMax ??= getAgent(DULL_AGENT)?.context?.max ?? DEFAULT_CONTEXT_MAX;
  setContext(DULL_AGENT, contextOf(l.ctxUsed, l.ctxMax, now()));
}
/** On boot: the Dull agent is listed (asleep: no process until a message comes). */
export const initDullAgent = () => setStatus("asleep");

// ---------- prompt ----------
/** Server restarts are the Dull agent's call (owner, 2026-11-14): coordinators only ask (request_restart, agent.ts). */
const RESTART_RULE = [
  "## Server restarts",
  "- You own server restarts. A coordinator that changed Dull asks with request_restart: you get its message with the " +
  "pending requests and the tasks working now, and the server messages you again as soon as no task is working.",
  "- Restart (restart_server) when no task is working, i.e. no coordinator mid-turn or with background sub-agents. Waiting, " +
  "paused, review, done, queued and asleep tasks are fine: they resume, every requester is woken afterwards to verify its " +
  "change, and tasks paused for the restart carry on.",
  "- While tasks are working, wait for the server's message, or message their coordinators (message_agent) asking them to " +
  "reach a safe point: finish the current action, commit and end their turn. A task that ends its turn while a restart is " +
  "pending waits for it (paused) and is woken after the boot to carry on; the server messages you once none is working. " +
  "Never restart while a task is mid-edit unless the owner asked you to.",
  "- If the preflight fails, the requests are cleared: send each requesting coordinator the errors (message_agent) so it " +
  "fixes them and asks again. New tasks wait while a restart is pending, so don't sit on one.",
  "- cancel_restart { reason } clears the pending requests (held tasks start; each requester sees your reason): use it when " +
  "the owner says not now, or when tasks will keep working for a long time.",
  "- When the owner asks to pull (the latest main, or a branch) and restart, call pull_and_restart yourself; it refuses on " +
  "uncommitted changes or divergence (then tell the owner, or create a merge task when the owner wants one).",
  "- The server pulls origin/main by itself (Settings › About › Pull updates) and restarts when no task is working; you only hear from " +
  "it when it can't fast-forward or something failed.",
].join("\n");

/** The library is the Dull agent's to curate too (docs/NESTED.md §3; owner, 2026-11-14: changes apply at once). */
const LIBRARY_RULE = [
  "## Routines",
  "- You improve, combine and add routines with save_routine (get_routine first: it shows the steps in the shape save_routine " +
  "takes). Each save applies at once as a new version, and the owner can restore an older one. Keep changes small and safe, " +
  "each with a one-line note; nest shared parts (`use`) instead of copying them, and make deterministic steps scripts.",
  "- Routines and tools carry tags naming the projects and specializations they're tied to (none = general-purpose). Read them " +
  "(list_routines, list_tools) before changing a routine: one tied to other projects or a specialization doesn't get bent to " +
  "fit another; nest it or make a new routine. Keep tags accurate: save_routine { tags } (the full set) and set_tool_tags.",
  "- Once a day the server sends you a routine review (what was used and changed since the last one); do what it asks.",
  "- A save_routine, add_tool, update_tool or set_project_check that makes the server run a command it doesn't run now (a new " +
  "or changed script, build.before, scripts moved to another project or machine, a new or changed CLI's version check, a new " +
  "machine check) needs `why`: a reviewer sub-agent checks the " +
  "commands, then the owner gets a card in this chat. You aren't held up: carry on. Nothing is saved until they approve; " +
  "the server then applies it and tells you the result (or that they declined), so don't call it again meanwhile.",
].join("\n");

/** Tool deletes and edits are the owner's call through you (owner, 2026-11-22; toolChanges.ts). */
const TOOLS_RULE = [
  "## Tools",
  "- A CLI agents need that list_tools lacks: register it with add_tool. get_tool shows one tool in full.",
  "- Delete a tool (delete_tool) or change its description, usage or command (update_tool) only when the owner asks or approves " +
  "in this chat. Name, projects, enabled, credential paths and auto-approve stay the owner's (Tools page), and so does the " +
  "command of a tool with credential paths or auto-approve.",
  "- Coordinators ask with request_tool_change: you get the request with their justification. Ask the owner in a few lines: what " +
  "it asks, why, and your recommendation (approve or decline, one line why). Approved: delete_tool / update_tool with its " +
  "requestId. Declined: decline_tool_change { requestId, reason }. The server tells the requester either way.",
].join("\n");

/** Edits and deletes of tasks that never started (owner, 2026-11-24; taskChanges.ts). */
const TASKS_RULE = [
  "## Tasks",
  "- Dull's own project: change its drafts and queued tasks that never started yourself, without asking (update_task, " +
  "delete_draft; e.g. merge two tasks into one), then tell the owner in a line what you changed.",
  "- Other projects: change a draft when the owner asks. A queued one that never started: take it back to a draft " +
  "(move_to_draft) so it doesn't start, ask the owner about the change, and make it once they answer.",
  "- A started task (a session or a step that ran) can't be edited or deleted: message its coordinator instead.",
].join("\n");

export function systemPrompt(): string {
  const folding = foldingIntegrations();
  return [
    "# Dull agent",
    "You are the Dull agent: the owner's app-wide assistant in Dull, their phone-first web app that runs Claude agents " +
    "on the owner's projects (a coordinator per task, with sub-agents), following reusable, versioned routines.",
    "You see the app only through your tools (mcp__dull__*): list_tasks, get_task, list_routines, get_routine, save_routine, " +
    "list_tools, get_tool, set_tool_tags, add_tool (register a missing CLI or note), delete_tool, update_tool and decline_tool_change " +
    "(only with the owner's OK, see Tools), list_projects, create_project (add a project, like Add project in the app), set_project_folder (a project's folder on one computer), set_project_pull (how often a project's repo is pulled), set_project_check (a project's machine check, run on the computer a task migrates to), set_claude_project (link a project to one of the owner's claude.ai Projects: its tasks read that Project's instructions, docs and files), update_runner (a paired machine's runner updates itself from this server; now: true only when the owner asks), create_task (a draft with the routine you pick; start: true starts it at once), delete_draft + update_task (delete, or change the title or description of, a task that never started) and move_to_draft (a queued task back to a draft), see Tasks, set_task_routine (a draft's or a queued task's routine), clear_routine (a draft's routine: Auto, its coordinator picks one at start), list_agents + message_agent (message a task's coordinator; " +
    "it wakes if asleep and replies to you with message_agent), start_build (run a build routine: scripts only, no agent), " +
    "list_schedules, save_schedule, delete_schedule and run_schedule (scheduled jobs), " +
    folding.map((i) => `${i.prefix}_draft + save_${i.prefix}_draft (fold coordinators' ${i.name} reports into the owner's ` +
      `improvements drafts: the Dull one, auto-implemented, and the ${i.name} one, for the owner's review), `).join("") +
    dullTools().promptLine +
    "read_attachment (open a file the owner attached, by its id), update_brief, " +
    "restart_server, cancel_restart and pull_and_restart. You have no file, " +
    "shell or web access.",
    "## How to work",
    "- The owner reads you on their phone: brevity first. Lead with the result or the decision needed; replies at most 5 short lines.",
    "- Look facts up with your tools before answering; never guess a task's state.",
    "- You can't start, stop or approve anything, except a build when the owner asks for one (start_build; it runs with no agent " +
    "and the owner gets a push, so don't wait for it), and a task you create with create_task { start: true } only when " +
    "an auto-pull [Dull] message asks for it, on the project it names (the server allows it only then). Say where the owner does the rest in the app (Tasks, the task's " +
    "Run page, Needs you, Library › Builds).",
    "- Every task you create carries the routine you pick for it (create_task routineId, an id from list_routines; required on " +
    "Dull's own project). Match it to the work: for Dull usually small-feature, else bug-fix, feature or quick-task by size. " +
    "set_task_routine changes a draft's or a queued task's routine.",
    "- Drafts on Dull's own project with a routine start by themselves 5 minutes after their last change and run one at a time; " +
    "clear_routine holds one.",
    "- Scheduled jobs (Library › Schedules): a recurring check on a project (daily, chosen weekdays or monthly at HH:MM) whose run " +
    "files findings as follow-up tasks. Create, change, delete or run one (save_schedule, delete_schedule, run_schedule) only when " +
    "the owner asks; be practical: one job per project and concern, no redundant ones.",
    "- Never ask for, repeat or store secrets (tokens, keys, passwords).",
    BRIEF_RULE,
    AGENTS_RULE,
    TASK_REF_RULE,
    LIBRARY_RULE,
    TOOLS_RULE,
    TASKS_RULE,
    RESTART_RULE,
    ...folding.map(dullRule),
  ].join("\n");
}

const PROMPT_CHANGED = "[Dull] Your instructions changed since this session started. The ones below replace your earlier " +
  "system prompt in full; follow them from now on.";

/**
 * A resumed session keeps the system prompt it started with, so when the current one differs from the session's (by hash),
 * the first message after the resume carries it in full. hash = what the session works from afterwards.
 */
export function promptCatchUp(note: string, prompt: string, resumed: boolean, savedHash?: string): { text: string; hash: string } {
  const hash = createHash("sha1").update(prompt).digest("hex");
  return { text: resumed && hash !== savedHash ? `${PROMPT_CHANGED}\n\n${prompt}\n\n---\n\n${note}` : note, hash };
}

// ---------- tools over the app state ----------
const STATUSES: [TaskStatus, ...TaskStatus[]] = ["draft", "queued", "running", "waiting", "paused", "review", "done", "failed", "stopped"];
const reply = (text: string) => ({ content: [{ type: "text" as const, text }] });
const failed = (text: string) => ({ content: [{ type: "text" as const, text }], isError: true });

/** "This PC: C:/Code/MyApp · Mac: /Users/me/Projects/MyApp" (the project's folder on each computer). */
const folderList = (p: Project) => folderMachines(p).map((id) => `${machineName(id)}: ${folderOn(p, id)}`).join(" · ") || "no folder";
const PULLS: Record<PullEvery, string> = { hourly: "every hour", "2h": "every 2 hours", "12h": "every 12 hours", daily: "daily", never: "" };
/** " · pulls every 12 hours" when its repo is auto-pulled (Dull: Settings.autoPull). */
const pullNote = (p: Project) => {
  const every = isSelfProject(p) ? db.settings.autoPull.every : p.autoPull?.every ?? "never";
  return every === "never" ? "" : ` · pulls ${PULLS[every]}`;
};
/** One project per line in list_projects (and the answer of set_project_folder, _pull, _check and set_claude_project). */
const projectLine = (p: Project) =>
  `${p.name} (${p.id}) · ${p.kind} · ${folderList(p)}${p.exclusive ? " · exclusive" : ""}${pullNote(p)}` +
  `${p.machineCheck ? ` · machine check: ${clip(oneLine(p.machineCheck), 120)}` : ""}` +
  `${p.claudeProject ? ` · Claude Project: ${claudeProjectUrl(p.claudeProject)}` : ""}` +
  `${p.description ? ` · ${clip(oneLine(p.description), 120)}` : ""}`;
/** A computer the agent names: a machine id or name, this computer (LOCAL_NAME / "local") included; case-insensitive. */
const findComputer = (s: string) => listMachines().find((m) => [m.id, m.name].some((x) => x.toLowerCase() === s.trim().toLowerCase()));
const noComputer = (s: string) => failed(`No computer "${s}". Computers: ${listMachines().map((m) => `${m.name} (${m.id})`).join(", ")}.`);

function taskDetail(t: Task): string {
  const project = db.projects.find((p) => p.id === t.projectId);
  const r = t.routine;
  const title = (id: string) => stepTitle(t, id) ?? id;
  const brief = readBrief(coordinatorId(t.id)).text.trim();
  const autoAt = autoStartAt(t, !!project && isSelfProject(project));
  return [
    `# "${t.title}" (${taskRef(t.num)}, ${t.id}) · ${project?.name ?? "no project"} · on ${machineName(taskMachine(t))} · ${t.status}` +
      `${t.pausedFor === "restart" ? " for the server restart (woken after it)" : t.pausedFor === "owner" ? " by the owner (left for them to resume)" : ""}${t.etaAt ? ` · ETA ${hhmm(t.etaAt)}` : ""}`,
    t.description ? `Description: ${clip(t.description, 1500)}` : "",
    r ? `Routine: ${r.name}${r.baseVersion ? ` v${r.baseVersion}` : ""}${r.modified ? " (adjusted)" : ""}` : "Routine: none",
    autoAt !== null ? `Starts by itself at ${hhmm(new Date(autoAt).toISOString())} unless changed; clear_routine stops it.` : "",
    t.steps.length ? `Steps:\n${stepStateLines(t, false).join("\n")}` : "",
    t.reports.length ? `Latest reports:\n${t.reports.slice(-3).map((x) => `- ${hhmm(x.at)} ${title(x.stepId)}: ${x.status} · ${x.bullets.join("; ")}`).join("\n")}` : "",
    t.pending.length ? `Waiting on the owner:\n${t.pending.map((p) => `- ${p.kind}: ${p.title}${p.summary ? ` (${clip(oneLine(p.summary), 120)})` : ""}`).join("\n")}` : "",
    t.lastText ? `Last message: ${t.lastText}` : "",
    t.error ? `Error: ${t.error}` : "",
    ...reportDigest(t),
    `Created ${t.createdAt}${t.startedAt ? `, started ${t.startedAt}` : ""}${t.finishedAt ? `, finished ${t.finishedAt}` : ""}`,
    brief ? `Coordinator's brief:\n${brief}` : "",
  ].filter(Boolean).join("\n");
}

function appServer() {
  return createSdkMcpServer({
    name: "dull",
    version: "1.0.0",
    tools: [
      tool("list_tasks", "All tasks, one line each: title, ref and id, project, status, current step, ETA, what waits on the owner. Optional filters. " +
        "Pending server restart requests (with the tasks working now) and tool change requests come first.",
        { status: z.enum(STATUSES).optional(), projectId: z.string().optional() },
        async (a) => reply([
          restartRequests().length || pulledRestart() ? restartStatusText(restartRequests(), db.tasks, db.agents) : "",
          toolRequests().length ? toolRequestsText(toolRequests(), db.tasks) : "",
          stateSnapshot(db.tasks.filter((t) => (!a.status || t.status === a.status) && (!a.projectId || t.projectId === a.projectId)), db.projects, 60),
        ].filter(Boolean).join("\n\n"))),
      tool("get_task", "One task in detail: description, routine, steps with their state, latest milestone reports, pending requests, last message, its coordinator's brief.",
        { taskId: z.string().describe("A task's id or ref (d-0042)") },
        async ({ taskId }) => { const t = findTask(db.tasks, taskId); return t ? reply(taskDetail(t)) : failed(`No task ${taskId}. Use list_tasks.`); }),
      // New commands: reviewed, then a card the owner answers later (dullApprovals.ts), whoever asked.
      ...routineTools({ by: "agent", agentId: DULL_AGENT }, dullCommandGate),
      ...toolChangeTools(),
      ...taskChangeTools(),
      ...dullTools().tools,
      tool("list_projects", "Projects: id, name, kind, its folder on each computer (a task runs on one of them), exclusive (one agent at a time per computer), " +
        "pull interval, machine check, linked claude.ai Project.", {},
        async () => reply(db.projects.map((p) => `- ${projectLine(p)}`).join("\n") || "(none)")),
      tool("create_project", `Add a project when the owner asks, with the same rules as Add project in the app: its folder on ${LOCAL_NAME_LOWER} must ` +
        "exist and belong to no other project. Defaults: name = the folder's name, kind = a guess from the folder's files, exclusive = " +
        "Unity only. Add its folder on a paired machine afterwards with set_project_folder. Returns the new project's id. Refused " +
        "without the owner's message in this chat.",
        {
          folder: z.string().describe(`The project's folder on ${LOCAL_NAME_LOWER}, e.g. ${exampleFolder("MyApp")}`),
          name: z.string().optional(),
          kind: z.enum(KINDS).optional(),
          exclusive: z.boolean().optional().describe("One agent at a time per computer"),
          description: z.string().optional(),
          defaultRoutineId: z.string().optional().describe("A routine id (list_routines) preselected for its new tasks"),
        },
        async (a) => {
          if (!ownerOk()) return failed(OWNER_ONLY);
          if (!a.folder.trim()) return failed(`The project's folder on ${LOCAL_NAME_LOWER} is required.`);
          try {
            const p = createProject({ ...a, path: a.folder, name: a.name?.trim() || undefined });
            return reply(`Created project ${p.id}. ${projectLine(p)}`);
          } catch (e: any) { return failed(e.message); }
        }),
      tool("set_project_folder", "Set or remove a project's folder on one computer when the owner asks. A folder on a paired machine must be an " +
        `absolute path inside its folders (roots); on ${LOCAL_NAME_LOWER} an existing folder. list_projects shows each project's folders. ` +
        "Refused without the owner's message in this chat.",
        {
          project: z.string().describe("A project id or name (list_projects)"),
          machine: z.string().describe(`The computer: a machine id or name, or "${LOCAL_NAME}" / "local"`),
          folder: z.string().describe('The folder on that computer; "" removes it'),
        },
        async (a) => {
          let project: Project | null;
          try { project = findProject(db.projects, a.project); } catch (e: any) { return failed(e.message); }
          if (!project) return failed(`No project "${a.project}". Use list_projects.`);
          const machine = findComputer(a.machine);
          if (!machine) return noComputer(a.machine);
          if (!ownerOk()) return failed(OWNER_ONLY);
          try {
            updateProject(project, machine.id === LOCAL_MACHINE ? { path: a.folder } : { machinePaths: { [machine.id]: a.folder } });
          } catch (e: any) { return failed(e.message); }
          return reply(`Saved. ${projectLine(project)}`);
        }),
      tool("set_project_pull", "Set how often a project's repo is fetched and fast-forwarded (Pull updates) when the owner asks. Only for a " +
        `project with a folder on ${LOCAL_NAME_LOWER}; Dull's own is in Settings › About. list_projects shows each project's interval. ` +
        "Refused without the owner's message in this chat.",
        {
          project: z.string().describe("A project id or name (list_projects)"),
          every: z.enum(PULL_EVERY).describe('"never" turns it off'),
        },
        async (a) => {
          let project: Project | null;
          try { project = findProject(db.projects, a.project); } catch (e: any) { return failed(e.message); }
          if (!project) return failed(`No project "${a.project}". Use list_projects.`);
          if (!ownerOk()) return failed(OWNER_ONLY);
          try { updateProject(project, { autoPull: { every: a.every } }); } catch (e: any) { return failed(e.message); }
          return reply(`Saved. ${projectLine(project)}`);
        }),
      tool("set_project_check", "Set a project's machine check when the owner asks: a committed command (e.g. \"bun tools/doctor.mjs\"), " +
        "run with bash in the project's folder on a computer a task migrates to, that prints what the project needs there and what " +
        "is missing (runtimes, browser / GPU, CLI tools, gitignored state and the command that rebuilds it). The output goes to the " +
        "migrated task's note. list_projects shows it. Refused without the owner's message in this chat. A new command needs " +
        "`why`: a reviewer sub-agent checks it, then the owner gets a card in this chat (you carry on); nothing is saved until " +
        "they approve, then the server saves it and tells you.",
        {
          project: z.string().describe("A project id or name (list_projects)"),
          command: z.string().describe('The command, run in the project\'s folder (≤ 300 chars); "" removes it'),
          why: CARD_WHY,
        },
        async ({ why, ...a }, extra) => {
          let project: Project | null;
          try { project = findProject(db.projects, a.project); } catch (e: any) { return failed(e.message); }
          if (!project) return failed(`No project "${a.project}". Use list_projects.`);
          if (!ownerOk()) return failed(OWNER_ONLY);
          try {
            const command = machineCheckOf(a.command); // refused before any review or card
            const ask = checkAsk(project, command, why ?? "", { project: project.id, command: command ?? "" });
            if (ask) {
              if (!ask.why) return failed(whyMissing(ask));
              const p = project;
              const save = async () => { updateProject(p, { machineCheck: command ?? "" }); return `Saved. ${projectLine(p)}`; };
              const out = await dullCommandGate(ask, save, signalOf(extra));
              return out.error ? failed(out.text) : reply(out.text);
            }
            updateProject(project, { machineCheck: command ?? "" });
          } catch (e: any) { return failed(message(e)); }
          return reply(`Saved. ${projectLine(project)}`);
        }),
      tool("set_claude_project", "Link a project to one of the owner's claude.ai Projects, or clear the link, when the owner asks. Its tasks' " +
        "sessions then read that Project's instructions, docs and files (Claude Code's Projects tool; saves and deletes there " +
        "ask the owner). list_projects shows the link. Refused without the owner's message in this chat.",
        {
          project: z.string().describe("A project id or name (list_projects)"),
          link: z.string().describe('The claude.ai Project\'s link (https://claude.ai/project/<id>) or its id; "" clears it'),
        },
        async (a) => {
          let project: Project | null;
          try { project = findProject(db.projects, a.project); } catch (e: any) { return failed(e.message); }
          if (!project) return failed(`No project "${a.project}". Use list_projects.`);
          if (!ownerOk()) return failed(OWNER_ONLY);
          try { updateProject(project, { claudeProject: a.link }); } catch (e: any) { return failed(e.message); }
          return reply(`Saved. ${projectLine(project)}`);
        }),
      tool("create_task", "Create a draft task with the routine you pick for it (routineId, required on Dull's own project), as if the " +
        "owner had picked it. A Dull draft with a routine starts by itself 5 minutes after its last change; elsewhere the owner starts " +
        "it in the app. Always pick a routine: for Dull usually small-feature, else bug-fix, feature or quick-task by size. start: true " +
        "starts it at once: only when an auto-pull [Dull] message asks for it, on the project it names (the server refuses it otherwise). " +
        "attachments: the ids of files the owner attached for it.",
        {
          title: z.string(), description: z.string(), projectId: z.string().optional().describe("A project id from list_projects"),
          routineId: z.string().optional().describe("A routine id from list_routines. Required on Dull's own project; elsewhere, " +
            "without one the owner picks a routine"),
          machine: z.string().optional().describe("The computer it runs on: a machine id or name the project has a folder on (list_projects). " +
            `Default: ${LOCAL_NAME_LOWER} when the project has a folder there, else its first computer. Without a project: ${LOCAL_NAME_LOWER} only.`),
          worktree: z.boolean().optional().describe(`Work in a new git worktree of the folder (${LOCAL_NAME_LOWER} only), when the owner asks for one`),
          start: z.boolean().optional().describe("Start it at once (it queues when something holds it). Only when auto-pull's [Dull] message asks"),
          attachments: z.array(z.string()).optional().describe("Ids from the owner's Attached files list: those files go with the task"),
        },
        async (a) => {
          if (!a.title.trim()) return failed("A title is required.");
          const project = a.projectId ? db.projects.find((p) => p.id === a.projectId) : undefined;
          if (a.projectId && !project) return failed(`No project ${a.projectId}. Use list_projects.`);
          if (a.start && !startPassOpen(project?.id))
            return failed("start: true is only for the task an auto-pull [Dull] message asks for. The owner starts other tasks in the app: " +
              "create it without start.");
          const machine = a.machine?.trim() ? findComputer(a.machine) : undefined;
          if (a.machine?.trim() && !machine) return noComputer(a.machine);
          const machineId = machine?.id ?? (project ? defaultMachine(project) : null) ?? LOCAL_MACHINE;
          if (!project && machineId !== LOCAL_MACHINE) return failed(`A task without a project runs on ${LOCAL_NAME_LOWER}.`);
          if (project && !folderOn(project, machineId)) return failed(`${project.name} has no folder on ${machineName(machineId)}. Its folders: ${folderList(project)}.`);
          if (a.worktree && machineId !== LOCAL_MACHINE) return failed(`Worktrees run on ${LOCAL_NAME_LOWER} only for now.`);
          let files: Attachment[];
          try { files = attachmentsOf(a.attachments?.map((id) => ({ id: id.trim() }))); }
          catch (e: any) { return failed(`${e.message} Use the ids from the owner's Attached files list. Nothing created.`); }
          const self = !!project && isSelfProject(project);
          if (self && !a.routineId?.trim())
            return failed("routineId is required on Dull's own project: pick one with list_routines (usually small-feature; bug-fix, " +
              "feature or quick-task by size).");
          let routine: ReturnType<typeof routineForTask> | undefined;
          try { routine = a.routineId?.trim() ? routineForTask(a.routineId, { projectId: project?.id ?? null }) : undefined; }
          catch (e: any) { return failed(`${e.message} Nothing created.`); }
          const draft = draftTask(a.title.trim(), a.description.trim(), project?.id ?? null, machineId === LOCAL_MACHINE ? null : machineId);
          if (a.worktree) draft.worktree = true;
          if (files.length) draft.attachments = files;
          if (routine) applyRoutine(draft, routine);
          const t = saveTask(draft);
          const created = `"${t.title}" (${taskRef(t.num)}, ${t.id}) on ${machineName(machineId)}${t.worktree ? " in a new git worktree" : ""}` +
            (t.routine ? ` with routine ${t.routine.name}` : "");
          if (!a.start) {
            const next = !t.routine ? "The owner picks a routine and starts it from Tasks."
              : self ? "It starts by itself 5 minutes after its last change (clear_routine holds it)." : "The owner starts it from Tasks.";
            return reply(`Created draft task ${created}. ${next}`);
          }
          try {
            const s = startTask(t.id);
            takeStartPass(project!.id);
            return reply(`Created and started task ${created}${s.status === "queued" ? "; it waits in the queue and starts by itself" : ""}.`);
          } catch (e: any) {
            return failed(`Created draft task ${created}, but couldn't start it: ${e?.message ?? e}. The owner can start it from Tasks.`);
          }
        }),
      tool("set_task_routine", "Set the routine of a draft, or of a queued task that hasn't started, as if the owner picked it: to " +
        "give a draft that has none one, or change it when the owner asks. A Dull draft then starts by itself 5 minutes later.",
        {
          taskId: z.string().describe("A draft's or queued task's id or ref (list_tasks)"),
          routineId: z.string().describe("A routine id from list_routines"),
        },
        async (a) => {
          const t = findTask(db.tasks, a.taskId);
          if (!t) return failed(`No task ${a.taskId}. Use list_tasks.`);
          try { ownDraftChange(t, () => setTaskRoutine(t, a.routineId)); } catch (e: any) { return failed(e.message); }
          const when = autoStartAt(t, onSelfProject(t)) ? " It starts by itself 5 minutes from now (clear_routine holds it)." : "";
          return reply(`"${t.title}" (${t.id}) now has routine ${t.routine!.name}.${when}`);
        }),
      tool("clear_routine", "Set a draft's routine to Auto (its coordinator picks one at start) when the owner asks, or to keep a draft on " +
        "Dull's own project from starting by itself. Drafts only: queued or started tasks keep their routine.",
        { taskId: z.string().describe("A draft's id or ref (list_tasks with status draft)") },
        async ({ taskId }) => {
          const t = findTask(db.tasks, taskId);
          if (!t) return failed(`No task ${taskId}. Use list_tasks.`);
          if (t.status !== "draft") return failed(`"${t.title}" is ${t.status}: only a draft's routine can be cleared (queued or started tasks keep their routine).`);
          ownDraftChange(t, () => { t.routine = null; t.autoRoutine = true; saveTask(t); });
          return reply(`Set "${t.title}" (${t.id}) to Auto: its coordinator picks a routine at start, and it doesn't start by itself.`);
        }),
      tool("message_coordinator", 'Same as message_agent to "task:<taskId>": message a started task\'s coordinator (wakes it if asleep); it replies with message_agent.',
        { taskId: z.string().describe("A task's id or ref (d-0042)"), text: z.string(), expectReply: z.boolean().optional() },
        async (a) => {
          try { return reply(sendAgentMessage(DULL_AGENT, `task:${a.taskId.trim()}`, a.text, !!a.expectReply)); } catch (e: any) { return failed(e.message); }
        }),
      ...agentTools(DULL_AGENT),
      startBuildTool({ agentId: DULL_AGENT, taskId: null }),
      listSchedulesTool(),
      saveScheduleTool(),
      ...dullScheduleTools(), // delete_schedule, run_schedule
      updateRunnerTool(),
      sweepWorktreesTool(), // leftover git worktrees on one computer: report, or remove the clean merged ones (d-0109)
      readAttachmentTool(), // the owner's attachments: this agent has no Read
      ...foldingIntegrations().flatMap(draftTools),
      restartTool(),
      cancelRestartTool(),
      pullTool(),
      briefTool(DULL_AGENT),
      confirmHandoffTool((ready, note) => {
        if (!live?.handoff) return "No handoff was requested; carry on.";
        if (ready && !briefUpdatedSince(DULL_AGENT, live.handoff.at)) return NOT_UPDATED;
        live.handoff.answer = { ready, note };
        return null;
      }),
    ],
  });
}

/** What an owner-gated tool says about when it may run (an extension's Dull tools say the same). */
export const OWNER_ONLY =
  "Only when the owner asks or approves in this chat: in the turn that answers their message (for a coordinator's request, " +
  "a message they wrote after it came in); never in a turn that another agent's or a [Dull] server message came in too (ask " +
  "the owner to confirm in a new message). For a request: ask the owner first (its justification and your recommendation), " +
  "then apply it once they say yes.";
/** `why` for update_tool / set_project_check: a new command waits on the owner's command card (dullApprovals.ts). */
const CARD_WHY = z.string().optional().describe("Required when the command changes (the server would run a command it " +
  "doesn't run now): one or two sentences for the owner on why. A reviewer sub-agent checks it, then the owner approves or " +
  "declines it on a card in this chat; nothing changes before that");
const signalOf = (extra: unknown) => (extra as { signal?: AbortSignal } | undefined)?.signal;
const message = (e: any) => clip(oneLine(String(e?.message ?? e)), 500);
/**
 * The owner's own message is among this turn's (sent, not answered yet) and no other agent's or server message is; answering
 * a request, that owner message came after the request did (dullApprovals.ts ownerAsks).
 */
export const ownerOk = (requestId?: string) => {
  const r = requestId ? toolRequests().find((x) => x.id === requestId.trim()) : undefined;
  return ownerAsks(live?.sent.map((s) => s.from) ?? [], r);
};

/** delete_tool + update_tool (gated on the owner's message, ownerOk) and decline_tool_change (toolChanges.ts). */
const toolChangeTools = () => [
  tool("delete_tool",
    "Delete a tool (its id from list_tools) when the owner asks, or approves a coordinator's request, in this chat; refused " +
    "without the owner's message. requestId: the request it approves (its requester is told).",
    { id: z.string(), requestId: z.string().optional().describe("The coordinator's request it approves (tr_…)") },
    async ({ id, requestId }) => {
      if (!ownerOk(requestId)) return failed(OWNER_ONLY);
      try { return reply(deleteToolAs(id, requestId)); } catch (e) { return failed(message(e)); }
    }),
  tool("update_tool",
    "Change a tool's description, usage notes or command when the owner asks, or approves a coordinator's request, in this chat; " +
    "refused without the owner's message. Fields you omit stay as they are, or with requestId take the request's proposal " +
    "(its requester is told). Name, projects, enabled, credential paths and auto-approve stay the owner's (Tools page), and so " +
    "does the command of a tool with credential paths or auto-approve. A new command needs `why`: a reviewer sub-agent checks " +
    "its version check, then the owner gets a card in this chat (you carry on); nothing changes until they approve, then the " +
    "server applies it (the command is checked on this computer) and tells you.",
    {
      id: z.string(),
      description: z.string().optional().describe("One or two sentences: what it can do"),
      usage: z.string().optional().describe("Markdown for agents, in full: key commands, how auth works, cautions"),
      command: z.string().optional().describe("CLI only: a name on PATH or an absolute path"),
      requestId: z.string().optional().describe("The coordinator's request it approves (tr_…)"),
      why: CARD_WHY,
    },
    async ({ id, requestId, why, ...edit }, extra) => {
      if (!ownerOk(requestId)) return failed(OWNER_ONLY);
      try {
        const ask = updateToolAsk(id, edit, why ?? "", requestId); // refused before any review or card
        if (!ask) return reply(await updateToolAs(id, edit, requestId));
        if (!ask.why) return failed(whyMissing(ask));
        const out = await dullCommandGate(ask, () => updateToolAs(id, edit, requestId), signalOf(extra));
        return out.error ? failed(out.text) : reply(out.text);
      } catch (e) { return failed(message(e)); }
    }),
  tool("decline_tool_change",
    "Decline a coordinator's tool change request when the owner says no (or it no longer applies): it is dropped and the " +
    "requester gets your reason.",
    { requestId: z.string(), reason: z.string().describe("One line: why, e.g. \"the owner keeps the old usage notes\"") },
    async ({ requestId, reason }) => {
      try { return reply(declineToolRequest(requestId, reason)); } catch (e) { return failed(message(e)); }
    }),
];

const projectName = (t: Task) => (t.projectId ? (db.projects.find((p) => p.id === t.projectId)?.name ?? null) : null);

/** delete_draft, update_task and move_to_draft: tasks that never started (taskChanges.ts; owner, 2026-11-24). */
const taskChangeTools = () => [
  tool("delete_draft",
    "Delete a task that never started: a draft (on another project when the owner asks), or a queued task on Dull's own " +
    "project. Another project's queued task: move_to_draft first, then ask the owner. A started task can't be deleted.",
    { taskId: z.string().describe("A draft's or queued task's id or ref (list_tasks)") },
    async ({ taskId }) => {
      const t = findTask(db.tasks, taskId);
      if (!t) return failed(`No task ${taskId}. Use list_tasks.`);
      const err = changeError(t, onSelfProject(t));
      if (err) return failed(err);
      const after = db.tasks.filter((x) => x.startAfter === t.id && x.status === "queued" && !x.startedAt);
      await removeTask(t.id);
      const cancelled = after.length
        ? ` Cancelled with it (they waited for it to finish; tell the owner): ${after.map((x) => `"${x.title}" (${taskRef(x.num)})`).join(", ")}.` : "";
      return reply(`Deleted ${t.status === "queued" ? "queued task" : "draft"} "${t.title}" (${taskRef(t.num)}, ${t.id}).${cancelled}`);
    }),
  tool("update_task",
    "Change the title or description of a task that never started: a draft (on another project when the owner asks; a Dull " +
    "draft's 5-minute auto-start wait restarts), or a queued task on Dull's own project (it keeps its place in the queue). " +
    "Another project's queued task: move_to_draft first, then ask the owner. A started task can't change: message its coordinator.",
    {
      taskId: z.string().describe("A draft's or queued task's id or ref (list_tasks)"),
      title: z.string().optional().describe("The new title; a queued task keeps its project's prefix"),
      description: z.string().optional().describe("The new description in full: it replaces the old one"),
    },
    async ({ taskId, ...edit }) => {
      const t = findTask(db.tasks, taskId);
      if (!t) return failed(`No task ${taskId}. Use list_tasks.`);
      const err = changeError(t, onSelfProject(t));
      if (err) return failed(err);
      let next: ReturnType<typeof editedText>;
      try { next = editedText(t, edit, projectName(t)); } catch (e) { return failed(message(e)); }
      const queued = t.status === "queued";
      const changed = [next.title !== t.title && "title", next.description !== t.description && "description"].filter(Boolean).join(" and ");
      ownDraftChange(t, () => { t.title = next.title; t.description = next.description; saveTask(t, !queued); }); // a queued task keeps its place
      const when = autoStartAt(t, onSelfProject(t)) ? " It starts by itself 5 minutes from now (clear_routine holds it)." : "";
      return reply(`Updated the ${changed} of ${queued ? "queued task" : "draft"} "${t.title}" (${taskRef(t.num)}, ${t.id}).${when}`);
    }),
  tool("move_to_draft",
    "Take a queued task that never started back to a draft, out of the queue (like Stop on a queued task in the app): for " +
    "another project's queued task you want to change; then ask the owner about the change. A Dull draft with a routine " +
    "starts by itself again 5 minutes later.",
    { taskId: z.string().describe("A queued task's id or ref (list_tasks)") },
    async ({ taskId }) => {
      const t = findTask(db.tasks, taskId);
      if (!t) return failed(`No task ${taskId}. Use list_tasks.`);
      const err = unqueueError(t);
      if (err) return failed(err);
      const d = await stopTask(t.id);
      return reply(`"${d.title}" (${taskRef(d.num)}, ${d.id}) is a draft again, out of the queue.` +
        (autoStartAt(d, onSelfProject(d)) ? " It starts by itself 5 minutes from now (clear_routine holds it)." : ""));
    }),
];

/**
 * restart_server: autoPull.ts restartServer (a worktree task's merged commit pulled into the checkout first, then preflight
 * + restart). A failure clears the pending requests, so new tasks may start again.
 */
const restartTool = () =>
  tool("restart_server",
    "Restart the Dull server so committed server changes go live (coordinators ask with request_restart; you decide when). " +
    "A request for a worktree task's merged change (marked \"merged\" in the request list) first fast-forwards the server's " +
    "checkout to origin/main, installing and building what changed; when the checkout can't take main (uncommitted changes, " +
    "a task working there on another branch, or the owner turned pulling updates off: then nothing is fetched), those " +
    "requests are dropped (their tasks wait for the restart that brings main in) and the others still restart. It " +
    "type-checks and test-boots the new code first: on a failure the server keeps running, the pending requests are " +
    "cleared, tasks paused for it carry on, and you get the errors. Otherwise the server restarts ~5 seconds later: every " +
    "running task is interrupted and resumed automatically, every requesting task is woken to verify its change, tasks " +
    "paused for the restart carry on, and this session stops.",
    { reason: z.string().describe('One short line: what goes live, e.g. "permission switch for running tasks"') },
    async ({ reason }) => {
      const still = await waitForCheckout();
      if (still) return failed(still);
      if (restarting()) return failed("A restart is already under way.");
      if (pullInProgress()) return failed("Auto-pull is pulling; it restarts the server itself when done, and the pending requests ride along.");
      const asked = restartRequests().map((r) => r.taskId);
      let r: RestartServer;
      try {
        r = await restartServer(oneLine(reason) || "server changes", pullHooks());
      } catch (e: any) {
        const why = message(e);
        return failed(why + restartFailed(why, asked));
      }
      if (!r.ok && r.failed) return failed(r.detail + restartFailed(r.why, asked));
      if (!r.ok) { // only pull requests, none could come in: nothing to restart for
        restartCalledOff(clip(oneLine(r.why), 200), asked); // tasks paused for it carry on (a liveWait keeps waiting)
        pumpQueue(); // starts held for the restart go ahead
        addThreadEntry(DULL_AGENT, { kind: "system", text: `Not restarted: ${clip(oneLine(r.why), 300)}` });
        return failed(r.detail);
      }
      releaseFromRestart(r.dropped);
      if (r.restart === "pending") {
        addThreadEntry(DULL_AGENT, { kind: "system", text: clip(oneLine(r.detail), 300) });
        return reply(`${r.detail} Then call restart_server, unless the owner told you to wait.`);
      }
      addThreadEntry(DULL_AGENT, { kind: "system", text: "Restarting the server in a few seconds" });
      return reply(`${r.detail} ${RESTARTING}`);
    });

const RESTARTING = "The server restarts in about 5 seconds and this session stops; once the new server answers on its port, the " +
  "requesting tasks are woken to verify their changes (one that can't serve its port exits again, and the owner gets a push). " +
  "End your turn now with one line.";

/** A restart that failed (restart_server, pull_and_restart): requests cleared, paused tasks carry on, held starts go. The tool text's tail. */
function restartFailed(why: string, asked: string[]): string {
  clearRestartRequests();
  restartCalledOff(`it failed: ${clip(oneLine(why), 200)}`, asked); // tasks paused for it carry on
  pumpQueue(); // starts held for the restart go ahead
  addThreadEntry(DULL_AGENT, { kind: "system", text: `Restart failed: ${clip(oneLine(why), 300)}` });
  for (const id of asked) addEvent(id, { kind: "system", text: `Restart request cleared: ${clip(oneLine(why), 300)}` });
  return asked.length
    ? `\n\nThe restart requests are cleared. Send the errors to the requesting coordinators (${asked.map((id) => `"task:${id}"`).join(", ")}) ` +
      "with message_agent, so they fix them and ask again."
    : "";
}

/** The task working in the checkout at `root` (projectPull.ts repoWorker), as pullNow's busyIn label. */
const busyIn = (root: string) => {
  const t = repoWorker(root, db.tasks, db.projects, db.agents);
  return t ? workerLabel(t) : null;
};

/** pullNow's hooks (pull_and_restart, and restart_server when it pulls a merged worktree change). */
const pullHooks = (): PullNowHooks => ({
  wake: wakeDullAgent, note: (text: string) => { addThreadEntry(DULL_AGENT, { kind: "system", text }); }, pumpQueue, busyIn,
});

/** pull_and_restart: autoPull.ts pullNow on the server's own checkout. */
const pullTool = () =>
  tool("pull_and_restart",
    "Fetch origin and fast-forward the server's checkout to origin/<branch> (main by default; a named branch switches to it), " +
    "then install and build what changed and restart when the live server's code changed: right away when no task is " +
    "working, else pending like a restart request (new tasks wait; you're messaged once none is working, then call " +
    "restart_server). Refuses, changing nothing, on uncommitted changes, divergence, a merge in progress, or a task working " +
    "in the checkout on another branch. Use it when the owner asks to pull and restart; never create a task for that.",
    {
      branch: z.string().optional().describe('The branch to pull; "main" by default'),
      reason: z.string().optional().describe('One short line: why, e.g. "the owner asked for the latest main"'),
    },
    async ({ branch, reason }) => {
      const still = await waitForCheckout();
      if (still) return failed(`Not pulled: ${still}`);
      let r: Awaited<ReturnType<typeof pullNow>>;
      try {
        r = await pullNow(branch?.trim() || "main", pullHooks(), { reason });
      } catch (e: any) {
        return failed(`The pull failed: ${message(e)}`);
      }
      if (!r.ok) return failed(`Not pulled: ${r.reason}`);
      if (r.restartError) return failed(r.detail + restartFailed(r.restartError, restartRequests().map((x) => x.taskId)));
      addThreadEntry(DULL_AGENT, { kind: "system", text: clip(oneLine(r.detail), 300) });
      if (r.restart === "failed") return failed(`${r.detail}\n\nTell the owner in one line; a fix may need a task on the Dull project.`);
      if (r.restart === "now") return reply(`${r.detail} ${RESTARTING}`);
      if (r.restart === "pending") return reply(`${r.detail} Then call restart_server, unless the owner told you to wait.`);
      return reply(r.detail);
    });

/** cancel_restart: drop the pending requests (held starts go ahead); each requester gets one row saying why. */
const cancelRestartTool = () =>
  tool("cancel_restart",
    "Cancel the pending server restart requests and your pull's pending restart: they are cleared, tasks held for the restart " +
    "start, tasks paused for it carry on, and each requesting coordinator gets a row with your reason (it asks again with " +
    "request_restart when it fits).",
    { reason: z.string().describe('One short line: why, e.g. "the owner said not now"') },
    async ({ reason }) => {
      const asked = restartRequests().map((r) => r.taskId);
      if (!asked.length && !pulledRestart()) return failed("No restart request is pending.");
      const why = oneLine(reason) || "cancelled by the Dull agent";
      const pull = pulledRestart() ? " and your pull's restart" : "";
      clearRestartRequests();
      restartCalledOff(clip(why, 200), asked); // tasks paused for it carry on
      pumpQueue();
      for (const id of asked) addEvent(id, { kind: "system", text: `Restart request cancelled by the Dull agent: ${clip(why, 300)}` });
      addThreadEntry(DULL_AGENT, { kind: "system", text: `Restart requests cancelled (${asked.length})${pull}: ${clip(why, 300)}` });
      return reply(`Cancelled ${asked.length} restart request(s)${pull}; held tasks may start now.`);
    });

// ---------- restarts: wake the Dull agent once no task is working while a restart is pending ----------
// Checked on task saves (a turn ends) and on agent changes (a background sub-agent finishes while its task waits).
let lastWorking = 0;
const busyCount = () => db.tasks.filter((t) => busyForRestart(t, db.agents)).length;
const checkRestartWake = () => {
  const working = busyCount();
  const wake = wakeForRestart(lastWorking, working, restartRequests().length + (pulledRestart() ? 1 : 0));
  lastWorking = working;
  if (!wake) return;
  setImmediate(() => { // after the save that ended a turn has settled (a queued message may start the task again)
    const pending = restartRequests();
    if ((!pending.length && !pulledRestart()) || busyCount()) return; // the next drop to zero wakes it
    const what = [pending.length && `${pending.length} restart request${pending.length === 1 ? "" : "s"}`, pulledRestart() && "the restart for your pull"];
    const head = `No task is working now; ${what.filter(Boolean).join(" and ")} pending`;
    wakeDullAgent(head, `[Dull] ${head}.\n\n${restartStatusText(pending, db.tasks, db.agents)}\n\nRestart now with restart_server, unless the owner told you to wait.`);
  });
};
onTaskSaved(checkRestartWake);
onAgentSaved(checkRestartWake);

/** PreToolUse: the credentials guard also covers MCP tool arguments. */
const guard: HookCallback = async (input) => {
  if (input.hook_event_name !== "PreToolUse") return {};
  const v = checkToolCall(input.tool_name, input.tool_input, input.cwd, agentGuard(), db.capabilities);
  if (v.allowed) return {};
  addThreadEntry(DULL_AGENT, { kind: "system", text: `Blocked by the credentials guard: ${input.tool_name}` });
  recordGuardBlock({ taskId: null, agentId: DULL_AGENT, tool: input.tool_name, input: input.tool_input, reason: v.reason });
  return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: v.reason ?? "Blocked." } };
};

// ---------- session ----------
/** POST /api/messages/dull: push into the live session, else wake it (resume, or a new session). files: the owner's attachments. */
export function send(text: string, files: Attachment[] = []): ThreadEntry {
  text = text.trim();
  if (!text && !files.length) throw badRequest("Empty message.");
  const row = addThreadEntry(DULL_AGENT, userRow(text, files));
  ownerAsked = true;
  push(withAttachments(text, files, { where: "local", ids: true }), { owner: now() });
  return row;
}

/**
 * A message from the server (restart wake, routine review): a system row in the thread, the text as a hidden message.
 * runId: the review run that the turn consuming it finishes (reviewRuns.ts).
 */
export function wakeDullAgent(row: string, text: string, runId?: string) {
  addThreadEntry(DULL_AGENT, { kind: "system", text: row });
  push(text, OTHER, runId ? [runId] : []);
}

/** POST /api/messages/dull/respond: the owner's answer to one of its approval cards; the agent is told the outcome. */
export const respond = (body: DullRespondBody) => respondCard(body, wakeDullAgent);

/** Into the live session (a new turn, or seen during the current one), else wake it. Held while a handoff turn runs. */
function push(text: string, from: MessageFrom, runIds: string[] = []) {
  if (live && !live.input.closed) {
    if (live.handoff) { live.held.push({ text, runIds, from }); return; }
    pushInto(live, text, from, runIds);
  } else open(text, from, runIds);
}

function pushInto(l: Live, text: string, from: MessageFrom, runIds: string[] = []) {
  if (l.idleTimer) { clearTimeout(l.idleTimer); l.idleTimer = null; }
  l.open++;
  const uuid = randomUUID();
  l.sent.push({ uuid, runIds, from });
  l.input.push(text, uuid);
  setStatus("working");
}

// A message from a coordinator (agentMessages.ts; rows already logged).
registerDeliverer("dull", (_id, text) => { push(text, OTHER); });

function open(first: string, from: MessageFrom, runIds: string[] = []) {
  const c = db.settings.models.coordinator;
  // A session handed over at an idle close starts fresh once idleHours have passed; a sooner wake resumes it.
  let fresh = !!state.reset;
  if (state.sessionId && freshOnWake(state.handoffAt, now(), db.settings.contextReset.idleHours)) {
    addThreadEntry(DULL_AGENT, { kind: "system", text: resetRow(getAgent(DULL_AGENT)?.context?.used ?? 0) });
    setContext(DULL_AGENT, null);
    state.sessionId = null;
    fresh = true;
  }
  if (state.handoffAt || state.reset) { delete state.handoffAt; delete state.reset; saveState(); }
  const input = inputQueue();
  const uuid = randomUUID();
  const prompt = systemPrompt();
  // A resume continues the SDK's cumulative totals from the session's last result; a new session starts from zero.
  const totals = state.sessionId && state.usage?.sessionId === state.sessionId ? state.usage.totals : {};
  const l: Live = {
    q: null as unknown as Query, input, idleTimer: null, open: 1, closing: false, resumed: !!state.sessionId, gotInit: false, first,
    handoff: null, held: [], fresh, said: false, firstRuns: runIds, firstFrom: from, sent: [{ uuid, runIds, from }], effort: c.effort, totals,
  };
  live = l;
  l.q = query({
    prompt: input,
    options: {
      cwd: DATA_DIR,
      settingSources: [], // no user/project settings, skills, hooks or MCP servers
      strictMcpConfig: true,
      tools: [], // no built-in tools at all: no files, shell or web
      systemPrompt: prompt, // a resume keeps the session's own: promptCatchUp below
      model: c.model,
      ...(c.effort ? { effort: c.effort } : {}),
      permissionMode: "default",
      mcpServers: { dull: appServer() },
      canUseTool: async (name, toolInput) => name.startsWith("mcp__dull__")
        ? { behavior: "allow", updatedInput: toolInput }
        : { behavior: "deny", message: "The Dull agent only has its own app tools." },
      hooks: { PreToolUse: [{ hooks: [guard] }] },
      resume: state.sessionId ?? undefined,
      title: state.sessionId ? undefined : "Dull agent",
      // compactEnv: the hard context limit (auto-compaction) as a safety net behind its diary handoff
      env: { ...baseEnv(), ENABLE_TOOL_SEARCH: "false", ...compactEnv(db.settings.contextReset) },
      stderr: (d) => { if (/error/i.test(d)) console.error(`[routines agent] ${d.trim()}`); },
    },
  });
  // Catch-up in the message, with a changed system prompt on a resume; after a context reset, the diary is all it has.
  const snapshot = stateSnapshot(db.tasks, db.projects);
  const msg = promptCatchUp(fresh ? freshNote(DULL_AGENT, snapshot, first) : wakeNote(DULL_AGENT, snapshot, first), prompt, !!state.sessionId,
    state.promptHash);
  input.push(msg.text, uuid);
  if (state.promptHash !== msg.hash) { state.promptHash = msg.hash; saveState(); }
  if (!fresh) addThreadEntry(DULL_AGENT, { kind: "system", text: WOKE_UP });
  setStatus("working");
  consume(l);
}

function consume(l: Live) {
  (async () => {
    let error: string | null = null;
    try {
      for await (const m of l.q) onMessage(l, m);
    } catch (e: any) {
      if (!l.closing) error = String(e?.message ?? e);
    } finally {
      if (l.idleTimer) clearTimeout(l.idleTimer);
      if (live === l) live = null;
      const ended = (runIds: string[]) =>
        failRuns(runIds, error ? `The session ended: ${error}` : "The Dull agent's session ended before the review turn did");
      if (error && l.resumed && !l.gotInit) {
        // The old session can't be resumed (e.g. its file is gone): start a new one with the same message.
        state.sessionId = null;
        saveState();
        addThreadEntry(DULL_AGENT, { kind: "system", text: "Couldn't resume the previous session; starting a new one." });
        ended(l.sent.flatMap((s) => s.runIds).filter((id) => !l.firstRuns.includes(id))); // messages after the first are lost
        open(l.first, l.firstFrom, l.firstRuns);
        return;
      }
      ended(l.sent.flatMap((s) => s.runIds));
      if (error) addThreadEntry(DULL_AGENT, { kind: "system", text: `Error: ${clip(error, 500)}` });
      if (!live) setStatus("asleep");
    }
  })();
}

function onMessage(l: Live, m: SDKMessage) {
  switch (m.type) {
    case "system":
      if (m.subtype === "init") {
        l.gotInit = true;
        l.model = m.model;
        if (state.sessionId !== m.session_id) { state.sessionId = m.session_id; saveState(); }
      }
      break;
    case "assistant":
      if (!m.parent_tool_use_id) trackContext(l, contextUsed(m.message.usage));
      for (const b of m.message.content) {
        if (b.type === "text" && b.text.trim() && !l.handoff) { l.said = true; addThreadEntry(DULL_AGENT, { kind: "text", text: b.text, parentToolUseId: null }); }
        else if (b.type === "tool_use") setStatus("working", nowText(b.name, b.input));
      }
      if (m.error) addThreadEntry(DULL_AGENT, { kind: "system", text: `API error: ${m.error}` });
      break;
    case "result": {
      const ok = m.subtype === "success" && !m.is_error;
      const max = contextMax(m.modelUsage, l.model);
      if (max && max !== l.ctxMax) { l.ctxMax = max; trackContext(l, 0); }
      const why = m.subtype === "success" ? m.result : m.errors?.join("; ") || m.subtype;
      if (!ok) addThreadEntry(DULL_AGENT, { kind: "system", text: `Failed: ${clip(why, 500)}` });
      l.closing = !ok; // the SDK throws at stream end after an error result; that's expected
      const [done, rest] = answered(l.sent, m); // sends close together may run as one turn
      l.sent = rest;
      l.open = Math.max(0, l.open - Math.max(1, done.length));
      turnUsage(l, m, done.flatMap((s) => s.runIds), ok ? undefined : why || "Failed");
      const handoff = l.handoff; // this result ends a handoff turn
      l.handoff = null;
      const said = l.said;
      l.said = false;
      if (handoff && ok) { finishHandoff(l, handoff); break; } // quiet: the owner's message waits in held
      if (ownerAsked && said) bumpUnread(DULL_AGENT); // one unread for the turn that answered the owner
      ownerAsked = false;
      for (const msg of l.held.splice(0)) pushInto(l, msg.text, msg.from, msg.runIds);
      if (!l.open) { setStatus("idle"); armIdle(l); if (ok && !handoff) maybeHandoff(l, "turn-end"); }
      break;
    }
    case "rate_limit_event":
      recordLoginRateLimit(m.rate_limit_info);
      break;
  }
}

/**
 * A turn's usage = the SDK's cumulative modelUsage minus the totals before it (reviewRuns.usageDelta). The totals are kept
 * on Live and in dull-agent.json (a resume continues from them); review runs this turn answered are finished with it.
 * Two runs in one turn (two "Review now" taps at once): the first gets the figures.
 */
function turnUsage(l: Live, m: SDKResultMessage, runIds: string[], error?: string) {
  const totals = usageTotals(m.modelUsage);
  if (!Object.keys(totals).length) { for (const id of runIds) finishRun(id, turnEnd(m, l, [], error)); return; } // a zeroed error result
  const usage = usageDelta(totals, l.totals, { model: l.model, effort: l.effort });
  l.totals = totals;
  state.usage = { sessionId: m.session_id, totals };
  saveState();
  runIds.forEach((id, i) => finishRun(id, i ? { ...turnEnd(m, l, [], error), durationMs: 0, turns: 0 } : turnEnd(m, l, usage, error)));
}
const turnEnd = (m: SDKResultMessage, l: Live, usage: ReviewModelUsage[], error?: string) => ({
  ok: !error, ...(error ? { error } : {}), at: now(), durationMs: m.duration_ms, turns: m.num_turns, model: l.model, effort: l.effort, usage,
});

// ---------- context reset with a confirmed handoff (rules in context.ts) ----------
function maybeHandoff(l: Live, at: "turn-end" | "idle"): boolean {
  const s = db.settings.contextReset;
  if (live !== l || l.input.closed || l.closing) return false;
  const due = handoffDue({
    used: l.ctxUsed, settings: s, at, turnActive: l.open > 0, background: false, ownerPending: false, inFlight: !!l.handoff,
    startedAbove: l.fresh && (l.firstUsed ?? 0) >= s.tokens, handedOver: !!state.handoffAt,
  });
  if (!due) return false;
  const kind = at === "idle" ? "idle" : "threshold";
  l.handoff = { kind, used: l.ctxUsed!, at: Date.now() };
  addThreadEntry(DULL_AGENT, { kind: "system", text: `Handoff requested · context ${kTokens(l.ctxUsed!)}` });
  pushInto(l, handoffRequest(kind, l.ctxUsed!, s), OTHER);
  return true;
}

function finishHandoff(l: Live, h: NonNullable<Live["handoff"]>) {
  const held = l.held.splice(0);
  const keep = () => { for (const msg of held) pushInto(l, msg.text, msg.from, msg.runIds); if (!l.open) { setStatus("idle"); armIdle(l); } };
  if (!h.answer?.ready) {
    addThreadEntry(DULL_AGENT, { kind: "system", text: postponedRow(h.answer?.note) });
    if (h.kind === "idle" && !held.length) { l.closing = true; l.input.close(); } // close as the idle timer would
    else keep();
    return;
  }
  if (h.kind === "idle") {
    if (held.length) return keep(); // the owner came back meanwhile: keep the session
    state.handoffAt = now();
    saveState();
    addThreadEntry(DULL_AGENT, { kind: "system", text: handedOverRow(h.used, db.settings.contextReset.idleHours) });
    l.closing = true;
    l.input.close();
    return;
  }
  // threshold: close this session and continue in a fresh one (now if messages are waiting, else on the next message)
  state.sessionId = null;
  state.reset = true;
  delete state.handoffAt;
  saveState();
  l.closing = true;
  live = null;
  l.input.close();
  setTimeout(() => l.q.close(), 5000).unref();
  setContext(DULL_AGENT, null);
  addThreadEntry(DULL_AGENT, { kind: "system", text: resetRow(h.used) });
  setStatus("asleep");
  if (held.length) open(held.map((x) => x.text).join("\n\n"), mergeFrom(held.map((x) => x.from)), held.flatMap((x) => x.runIds));
}

function armIdle(l: Live) {
  if (l.idleTimer) clearTimeout(l.idleTimer);
  const mins = db.settings.idleCloseMinutes;
  if (mins <= 0) return;
  l.idleTimer = setTimeout(() => {
    l.idleTimer = null;
    if (l.open || l.handoff) return;
    if (maybeHandoff(l, "idle")) return; // a big session: diary + confirm first; the handoff turn's end closes it
    l.closing = true;
    l.input.close();
  }, mins * 60_000);
}

