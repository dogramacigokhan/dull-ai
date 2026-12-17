// mcp__dull__main_job (owner, 2026-11-23): pages (Artifact) and claude.ai connectors run only on the Main account. A
// coordinator on another account asks for exactly those steps; Dull runs a separate session on Main in the task's folder
// with only that kind's tools (mainJobRules.ts jobToolDecision, in a PreToolUse hook and canUseTool), no turn or time cap.
// The call waits for the job. Rows in the coordinator's thread (an ext row per job: mainJobRules.ts jobRow). Stop: REST,
// the call's abort signal, or the end of the session that asked for it. The coordinator's own Artifact and
// ArtifactComments calls run here as page jobs too (routePage, owner 2026-11-27).
import fs from "node:fs";
import path from "node:path";
import { Router } from "express";
import { query, tool, type CanUseTool, type HookCallback, type Query, type SDKMessage, type SDKResultMessage } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import type { PermissionChoice } from "../../../../shared/types.ts";
import type { MainJob } from "../../../../shared/extensions/accounts/types.ts";
import { MAIN_ACCOUNT } from "../../../../shared/extensions/accounts/accounts.ts";
import { checkToolCall } from "../../../../scripts/creds-guard.mjs";
import { ownerApproval, sessionHandle, workFolder } from "../../agent.ts";
import { sessionAccount } from "./accountSession.ts";
import { addEvent, agentGuard, db, getTask, notesDir, readEvents, updateTask } from "../../store.ts";
import { adb, markAccountOut, recordRateLimit } from "./store.ts";
import { agentEnv, mainName, whyUnusable } from "./accounts.ts";
import { isLimitHit, limitRow, limitUntil, limitWindow, outUntil, turnLimit, type TurnLimit } from "../../planLimit.ts";
import { coordinatorId } from "../../agents.ts";
import { recordGuardBlock } from "../../guardBlocks.ts";
import {
  artifactPaths, CALL_CANCELLED, connectorReply, failedReply, inFiles, JOB_MODELS, jobAppend, jobPrompt, jobRequest, jobTitle, jobToolDecision,
  lastPageResult, limitReply, mainOutReply, mainUnusableReply, NO_DID, PAGE_TOOLS, pageUrlIn, ROUTE_LIMIT_MS, ROUTE_TIMED_OUT, routedEditsText,
  routedInstruction, routedPlan, routedReason, routedUrlLine, SERVER_RESTARTED, SESSION_ENDED, splitDid, staleJobs, STOPPED_BY_OWNER, stoppedReply,
  withoutDid, jobRow, type JobToolDecision, type MainJobInput, type MainJobRequest,
} from "./mainJobRules.ts";
import { clip, HttpError, newId, now, oneLine, summarizeTool } from "../../util.ts";

interface Running { taskId: string; session: object; q: Query; why: string | null }
/** The Main jobs running now, by MainJob.id. */
const running = new Map<string, Running>();

/** Stop a running job (its query closes; the waiting call answers with why). false = not running. */
function stopJob(jobId: string, why: string): boolean {
  const r = running.get(jobId);
  if (!r) return false;
  r.why ??= why;
  r.q.close();
  return true;
}

/** agent.ts addSessionEndHook (index.ts wire): the jobs a session asked for stop with it. */
export function stopSessionJobs(_taskId: string, handle: object) {
  for (const [id, r] of running) if (r.session === handle) stopJob(id, SESSION_ENDED);
}

/** The extension's init, at server start: a job whose row is still running died with the old server process. */
export function stopStaleJobs() {
  for (const t of db.tasks) {
    if (t.status !== "running" && t.status !== "waiting" && t.status !== "queued") continue;
    try {
      for (const job of staleJobs(readEvents(t.id))) addEvent(t.id, jobRow({ ...job, status: "stopped", outcome: SERVER_RESTARTED, finishedAt: now() }));
    } catch (e: any) { console.error(`[${t.id}] Main jobs at start: ${e?.message ?? e}`); }
  }
}

const reply = (text: string, isError = false) => ({ content: [{ type: "text" as const, text }], ...(isError ? { isError: true } : {}) });

/** Built-in tools kept out of a job's context; the gate decides each call. A deny list: `tools` might drop Artifact (unchecked). */
const NOT_IN_JOBS = [
  "Agent", "Task", "AskUserQuestion", "Bash", "CronCreate", "CronDelete", "CronList", "Edit", "EnterPlanMode", "EnterWorktree", "ExitPlanMode",
  "ExitWorktree", "Glob", "Grep", "ListAgents", "LSP", "Monitor", "NotebookEdit", "RemoteTrigger", "ReportFindings", "ScheduleWakeup",
  "SendMessage", "Skill", "TaskStop", "TodoWrite", "WebFetch", "WebSearch", "Workflow", "Write", "ArtifactData", "ArtifactCheck",
];

/**
 * The job's tool gate: jobToolDecision, then Dull's credentials guard. The hook is authoritative (it runs for every call).
 * canUseTool lets Read and ToolSearch through; any other allowed call goes to the task's owner approval, like on Main.
 */
function jobGate(taskId: string, req: MainJobRequest, cwd: string) {
  const decide = (name: string, input: unknown): JobToolDecision & { guard?: true } => {
    const d = jobToolDecision(req.kind, req.files, name, input, cwd);
    if (!d.allow) return d;
    const v = checkToolCall(name, input, cwd, agentGuard(), db.capabilities);
    return v.allowed ? d : { allow: false, reason: v.reason ?? "Blocked.", guard: true };
  };
  const hook: HookCallback = async (input) => {
    if (input.hook_event_name !== "PreToolUse") return {};
    const d = decide(input.tool_name, input.tool_input);
    if (d.allow) return {};
    if (d.guard) {
      addEvent(taskId, { kind: "system", text: `Blocked by the credentials guard: ${input.tool_name} ${summarizeTool(input.tool_name, input.tool_input)}` });
      recordGuardBlock({ taskId, agentId: coordinatorId(taskId), tool: input.tool_name, input: input.tool_input, reason: d.reason });
    }
    return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: d.reason } };
  };
  const ask = ownerApproval(taskId);
  const canUseTool: CanUseTool = async (name, input, opts) => {
    const d = decide(name, input);
    if (!d.allow) return { behavior: "deny", message: d.reason };
    if (name === "Read" || name === "ToolSearch") return { behavior: "allow", updatedInput: input };
    return ask(name, input, { ...opts, title: `Main job wants to use ${name}` });
  };
  return { hook, canUseTool };
}

/**
 * One Main job, start to end: the rows, the session on Main, the result. The answer is the tool result. route (routePage):
 * the folder to run in when it is the task's work folder or inside it, and the list the job's messages go to.
 */
async function runJob(taskId: string, session: object, input: MainJobInput, signal?: AbortSignal, route?: { cwd: string; messages: SDKMessage[] }) {
  const req = jobRequest(input);
  if ("error" in req) return reply(req.error, true);
  const name = mainName();
  const unusable = whyUnusable(MAIN_ACCOUNT);
  if (unusable) return reply(mainUnusableReply(name, unusable), true);
  const out = outUntil(db.usage, Date.now());
  if (out) return reply(mainOutReply(limitRow(name, out, Date.now())), true);
  if (signal?.aborted) return reply(stoppedReply(CALL_CANCELLED), true);
  let cwd: string;
  let mode: PermissionChoice;
  try {
    const t = getTask(taskId);
    const folder = workFolder(t);
    cwd = route && inFiles(route.cwd, [folder]) ? route.cwd : folder;
    mode = t.permissionMode;
  } catch (e: any) { return reply(failedReply(String(e?.message ?? e)), true); }

  const job: MainJob = { id: newId("mj"), kind: req.kind, title: jobTitle(req.instruction), status: "running", model: req.model, startedAt: now() };
  addEvent(taskId, jobRow(job));
  const gate = jobGate(taskId, req, cwd);
  let q: Query;
  try {
    q = query({
      prompt: jobPrompt(req),
      options: {
        cwd,
        // user settings only: a project's CLAUDE.md, hooks, MCP servers (.mcp.json) and local settings stay out of Main's session
        settingSources: ["user"],
        systemPrompt: { type: "preset", preset: "claude_code", append: jobAppend(req.kind) },
        model: req.model,
        ...(req.effort ? { effort: req.effort } : {}),
        permissionMode: mode,
        disallowedTools: req.kind === "page" ? NOT_IN_JOBS : [...NOT_IN_JOBS, ...PAGE_TOOLS],
        canUseTool: gate.canUseTool,
        hooks: { PreToolUse: [{ hooks: [gate.hook] }] },
        title: `Main job: ${job.title}`,
        // CLAUDE_CODE_ARTIFACT: the CLI withholds the Artifact tool from SDK sessions unless it is set
        env: { ...agentEnv(MAIN_ACCOUNT), CLAUDE_CODE_ARTIFACT: "1" },
        stderr: (d) => { if (/error/i.test(d)) console.error(`[${taskId} ${job.id}] ${d.trim()}`); },
      },
    });
  } catch (e: any) {
    const why = String(e?.message ?? e);
    addEvent(taskId, jobRow({ ...job, status: "failed", outcome: clip(oneLine(why), 200), finishedAt: now() }));
    return reply(failedReply(why), true);
  }
  const r: Running = { taskId, session, q, why: null };
  running.set(job.id, r);
  const cancel = () => stopJob(job.id, CALL_CANCELLED);
  signal?.addEventListener("abort", cancel, { once: true });

  let limit: TurnLimit | null = null;
  let result: SDKResultMessage | null = null;
  let thrown: string | null = null;
  try {
    for await (const m of q) {
      route?.messages.push(m);
      if (m.type === "rate_limit_event") {
        limit = turnLimit(limit, { kind: "rate-limit", info: m.rate_limit_info });
        recordRateLimit(m.rate_limit_info, MAIN_ACCOUNT);
      } else if (m.type === "assistant") {
        limit = turnLimit(limit, { kind: "assistant", parentToolUseId: m.parent_tool_use_id, apiError: (m as any).api_error, apiErrorParams: (m as any).api_error_params });
      } else if (m.type === "result") result = m;
    }
  } catch (e: any) {
    thrown = String(e?.message ?? e);
  } finally {
    running.delete(job.id);
    signal?.removeEventListener("abort", cancel);
    q.close();
  }

  const costUsd = result?.total_cost_usd;
  if (costUsd) updateTask(taskId, (t) => { t.costUsd += costUsd; }); // the session's results never include it (cost.ts)
  const end = (status: MainJob["status"], outcome: string, extra: Partial<MainJob> = {}) =>
    addEvent(taskId, jobRow({ ...job, status, outcome: clip(oneLine(outcome), 200), finishedAt: now(), ...(costUsd ? { costUsd } : {}), ...extra }));

  const ok = !!result && result.subtype === "success" && !result.is_error;
  if (r.why && !ok) {
    end("stopped", r.why);
    return reply(stoppedReply(r.why), true);
  }
  const text = !result ? (thrown ?? "The session ended without a result.") : result.subtype === "success" ? result.result : (result.errors?.join("\n") || result.subtype);
  if (!ok) {
    const hit = result ? isLimitHit(limit, {
      ok, text, apiError: (result as any).api_error, apiErrorParams: (result as any).api_error_params,
      apiErrorStatus: result.subtype === "success" ? result.api_error_status : null,
    }) : null;
    if (hit) {
      const nowMs = Date.now();
      markAccountOut(MAIN_ACCOUNT, limitUntil(hit.resetsAt, nowMs), limitWindow(hit.window));
      const outcome = limitRow(name, hit.resetsAt, nowMs);
      end("failed", outcome);
      return reply(limitReply(outcome), true);
    }
    end("failed", text || "It failed.");
    return reply(failedReply(text || "no reason given."), true);
  }
  const outcome = splitDid(text).did ?? NO_DID;
  if (req.kind === "page") {
    end("done", outcome);
    return reply(text.trim() || `Did: ${outcome}`);
  }
  try {
    const file = path.join(notesDir(taskId), "main-jobs", `${job.id}.md`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
    end("done", outcome, { resultPath: file });
    return reply(connectorReply(outcome, text, file));
  } catch (e: any) {
    const why = `Could not save the result: ${e?.message ?? e}`;
    end("failed", why);
    return reply(failedReply(`${why}\n\n${text}`), true);
  }
}

const routedPagesFile = (taskId: string) => path.join(notesDir(taskId), "routed-pages.json");

/** The pages a task's routed publishes went to: file (absolute) -> page url. A missing or bad file = none. */
function routedPages(taskId: string): Record<string, string> {
  try {
    const v: unknown = JSON.parse(fs.readFileSync(routedPagesFile(taskId), "utf8"));
    if (!v || typeof v !== "object" || Array.isArray(v)) return {};
    return Object.fromEntries(Object.entries(v).filter((e): e is [string, string] => typeof e[1] === "string"));
  } catch { return {}; }
}

function rememberPage(taskId: string, file: string, url: string) {
  try {
    fs.mkdirSync(notesDir(taskId), { recursive: true });
    fs.writeFileSync(routedPagesFile(taskId), JSON.stringify({ ...routedPages(taskId), [file]: url }, null, 2));
  } catch (e: any) { console.error(`[${taskId}] routed pages: ${e?.message ?? e}`); }
}

/**
 * An off-Main coordinator's Artifact or ArtifactComments call (agent.ts guardHook), run on Main as a page job: the text
 * for the hook's deny reason. A publish goes out as routedPlan says, and its page is remembered for the next one. Never
 * throws; a job still running after ROUTE_LIMIT_MS is stopped.
 */
export async function routePage(taskId: string, tool: string, input: unknown, cwd: string, signal: AbortSignal): Promise<string> {
  const name = mainName();
  try {
    if ((input as Record<string, unknown> | null)?.edits) return routedEditsText(name);
    const session = sessionHandle(taskId);
    if (!session) return routedReason(tool, name, "the task has no live session.", true);
    const plan = routedPlan(tool, input, cwd, routedPages(taskId));
    const added = plan.addedUrl ? `${routedUrlLine(plan.addedUrl)}\n` : "";
    const late = AbortSignal.timeout(ROUTE_LIMIT_MS);
    const instruction = routedInstruction(tool, plan.input, plan.readFirst);
    const messages: SDKMessage[] = [];
    const files = artifactPaths(plan.input, cwd);
    const r = await runJob(taskId, session, { kind: "page", instruction, files }, AbortSignal.any([signal, late]), { cwd, messages });
    const call = lastPageResult(messages, !!plan.readFirst);
    if (!call && r.isError && late.aborted) return added + routedReason(tool, name, ROUTE_TIMED_OUT, true);
    const failed = call ? call.isError : !!r.isError;
    const text = call?.text ?? (failed ? r.content[0]!.text : withoutDid(r.content[0]!.text));
    const url = plan.file && !failed ? pageUrlIn(text) : null;
    if (url) rememberPage(taskId, plan.file!, url);
    return added + routedReason(tool, name, text, failed);
  } catch (e: any) {
    return routedReason(tool, name, clip(oneLine(String(e?.message ?? e)), 500), true);
  }
}

const DESCRIPTION =
  "Run one claude.ai connector step, or page work of several steps, on the Main Claude account. This task runs on another " +
  "account, which has no claude.ai connectors (Jira, Confluence, Slack, Google, Figma…): only Main has them. Your own " +
  "Artifact and ArtifactComments calls already run on Main by themselves, so use kind page only for page work of several " +
  "steps. Give it exactly those steps and nothing else, never the rest of the work. kind page: publish or update pages from " +
  "files you wrote, read their comments or post the replies you wrote. Each job is a new session, so to update an existing page say " +
  "\"overwrite the live version\" when your file already holds its latest content (else it stops on a version conflict). " +
  "kind connector: read through the connectors what the task needs " +
  "(write only what the task asks for); the full answer is saved to a file in your notes folder, and you get its path and " +
  "its start. It can't open attachments (a Jira PDF, image or log): the connector gives only an attachment's name, size, " +
  "uploader, date and download link, and the job has no shell to download it. When the answer is in an attachment, ask the " +
  "owner to save the file in your task folder or paste its text, then read it yourself (Read opens PDFs). " +
  "The job knows nothing of your task: the instruction says exactly what to do and what to return (the page " +
  "links, the data). files: the absolute paths it may read, e.g. the page's HTML and its files (a folder = everything in " +
  "it). It can't run commands or change files. The call waits until the job is done and returns its answer.";

/** mcp__dull__main_job for one coordinator session (`session`: the jobs it starts end with it). */
export function mainJobTool(taskId: string, session: object) {
  return tool("main_job", DESCRIPTION,
    {
      kind: z.enum(["page", "connector"]).describe("page: Artifact pages and their comments; connector: claude.ai connectors"),
      instruction: z.string().describe("Exactly what to do and what to return"),
      files: z.array(z.string()).optional().describe("Absolute paths the job may read (a folder = everything in it)"),
      model: z.enum(JOB_MODELS).optional().describe("Default: page haiku, connector sonnet"),
      effort: z.enum(["low", "medium", "high", "xhigh", "max"]).optional(),
    },
    async (a, extra) => {
      try {
        return await runJob(taskId, session, a, (extra as { signal?: AbortSignal } | undefined)?.signal);
      } catch (e: any) {
        return reply(failedReply(clip(oneLine(String(e?.message ?? e)), 500)), true);
      }
    });
}

/**
 * agent.ts addCoordinatorTools (index.ts wire): a coordinator on this PC whose session runs on an account other than Main
 * (2+ accounts) gets main_job. The factory runs in agent.ts open() once the session is live, so the handle is that session.
 */
export function mainJobTools(taskId: string) {
  const account = sessionAccount(taskId);
  const session = sessionHandle(taskId);
  return adb.accounts.length >= 2 && account && account !== MAIN_ACCOUNT && session ? [mainJobTool(taskId, session)] : [];
}

// ---------- REST ----------
export const mainJobRoutes = Router();
mainJobRoutes.post("/tasks/:id/main-jobs/:jobId/stop", (req, res) => {
  if (running.get(req.params.jobId)?.taskId !== req.params.id || !stopJob(req.params.jobId, STOPPED_BY_OWNER))
    throw new HttpError(404, "That Main job isn't running.");
  res.status(204).end();
});
