import express, { type Request, type Response, type NextFunction } from "express";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
  About, AppState, Capability, GuardCheck, GuardConfig, ModelRole, NotificationSettings, NotifyEvent, NotifyLevel, PermissionChoice, RespondBody,
  Settings, SettingsPatch, StoredInspection,
} from "../../shared/types.ts";
import {
  db, DATA_DIR, agentGuard, persist, flush, getProject, getTask, saveTask, draftTask, updateTask, saveProject, deleteProject, readEvents, saveCapability,
  deleteCapability, getCapability, setGuard, EFFORTS, MODEL_ROLES, modelChoice, contextResetPatch, curationPatch, isPullEvery, recostTasks,
} from "./store.ts";
import { detect, newCapability } from "./capabilities.ts";
import { isSelfProject, projectOut } from "./seed.ts";
import { checkToolCall } from "../../scripts/creds-guard.mjs";
import { addClient, broadcast, send } from "./bus.ts";
import * as agent from "./agent.ts"; // before limitCheck.ts: it imports agent.ts back (usage.ts -> assist.ts), and loading it first throws (TDZ)
import { messagesRouter } from "./messagesRoutes.ts";
import { systemRoutes, startSampler, history } from "./system.ts";
import { integrationRoutes, startIntegrations } from "./integrations/runner.ts";
import { infoList } from "./integrations/registry.ts";
import { applyTaskFields, clientConnected, extensionRoutes, extState, loadExtensions, startExtensions } from "./extensions.ts";
import "./integrations/tools.ts"; // registers the coordinators' <integration>_* tools
import "./integrations/reports.ts"; // registers the coordinators' <integration>_report tools
import { startServices } from "./services.ts"; // also registers the coordinators' service_* tools
import "./pushBranches.ts"; // registers the coordinators' push_branches tool
import "./runnerUpdate.ts"; // registers the coordinators' update_runner tool (the Dull agent has it too)
import { notificationRoutes, initNotifications } from "./notify.ts";
import { initAttention } from "./attention.ts";
import { authRoutes, isLoopback, passwordSet, requireSession } from "./auth.ts";
import { sameOrigin, securityHeaders } from "./security.ts";
import { addThreadEntry, DULL_AGENT, listConversations, pruneConversations } from "./messages.ts";
import { initDullAgent, wakeDullAgent } from "./dullAgent.ts";
import { runReview, startCuration } from "./curation.ts";
import { recordBootHead, startAutoPull } from "./autoPull.ts";
import { projectPullTick } from "./projectPull.ts";
import { startMergeSync } from "./mergeSync.ts";
import { initReviewRuns } from "./reviewRuns.ts";
import { exitNow, liveMetText, restart, supervised } from "./restart.ts";
import { BOOT_NONCE, checkOwnPort, keepPortFromChildren, NONCE_PATH, portFailed } from "./portCheck.ts";
import { suggestRoutine, optimizeRoutine, summarizeFromLog, inspectProject, loadModels } from "./assist.ts";
import { initPlanUsage, planUsageOnConnect } from "./usage.ts";
import { checkLogin, initLogin } from "./claudeLogin.ts";
import { initLimitCheck } from "./limitCheck.ts";
import { initWakeUp } from "./wakeUp.ts";
import { initAutoStart } from "./autoStart.ts";
import {
  createRoutine, updateRoutine, restoreRoutine, normalizeTaskRoutine, saveTaskRoutine, applyOptimization, discardOptimization, setSuggestionStatus,
} from "./routines.ts";
import { normalizeTags } from "../../shared/tags.ts";
import { HttpError, badRequest, clip, exampleFolder, now, oneLine, pick, secretsDir, secretsDirWarnings } from "./util.ts";
import { currentUrls, listensOnAll, platformOf, serverPort } from "./addresses.ts";
import { folderOn, taskMachine } from "../../shared/folders.ts";
import { LOCAL_MACHINE } from "../../shared/runner.ts";
import { handleUpgrade, initMachines, listMachines, machineRoutes, runnerRoutes } from "./machines.ts";
import { createProject, inspections, taskMachineOf, updateProject } from "./projects.ts";
import { bundleRoutes, runnerBundle } from "./bundle.ts";
import { installRoutes } from "./runnerInstall.ts";
import { buildRoutes } from "./buildStart.ts";
import { initSchedules, scheduleRoutes, sortedSchedules } from "./schedules.ts"; // also registers the coordinators' schedule tools
import { prRoutes } from "./prs.ts";
import { parseStartAt, startAfterError } from "./builds.ts";
import { envVar } from "./legacy.ts";
import { attachmentsOf, attachmentTools, uploadRoutes } from "./uploads.ts";

const PORT = serverPort();
/** The address to listen on: all interfaces by default (phone, runners); DULL_HOST=127.0.0.1 = this computer only. */
const HOST = envVar("HOST") || "0.0.0.0";
/** The built web app; DULL_WEB_DIST = another build (a throwaway server serving a temp build, e.g. the e2e's shots). */
const WEB_DIST = path.resolve(envVar("WEB_DIST") || path.join(import.meta.dirname, "../../web/dist"));
const MODES: PermissionChoice[] = ["default", "plan", "auto"];
const ABOUT = {
  version: JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, "../package.json"), "utf8")).version ?? "0.0.0",
  dataDir: DATA_DIR.replace(/\\/g, "/"),
  secretsDir: secretsDir().replace(/\\/g, "/"),
  supervised,
  port: PORT,
  platform: platformOf(process.platform),
};
/** Settings › About; its addresses read now (Wi-Fi or a VPN may have come up since boot). */
const about = (): About => ({ ...ABOUT, urls: currentUrls(HOST, PORT) });

const app = express();
app.disable("x-powered-by");
app.use(securityHeaders); // every response: no framing, nosniff, same-origin Referer (security.ts)
// The boot's port check asks this (portCheck.ts); everything else waits for boot(), which runs once the check passed.
app.get(NONCE_PATH, (_req, res) => { res.type("text").send(BOOT_NONCE); });
let booted = false;
app.use((_req, res, next) => { if (booted) return next(); res.status(503).json({ error: "Dull is starting." }); });
app.use("/api", sameOrigin); // a cross-site write (Origin ≠ Host) gets 403, sign-in included (security.ts)
const json = express.json({ limit: "2mb" });
app.use((req, res, next) => (req.path === "/api/uploads" ? next() : json(req, res, next))); // uploads are raw bytes (uploads.ts)
app.use(bundleRoutes); // GET /runner/bundle.json + /runner/version.json (public, nothing secret): the runner's code for install / update (bundle.ts)
app.use(installRoutes); // GET /runner/install.sh, install.ps1, bootstrap.mjs (public): the runner's one-line installer (runnerInstall.ts)

// ---------- auth: one password -> an HttpOnly session cookie (auth.ts) ----------
app.use("/api", authRoutes); // GET /api/auth, setup, login, logout (public); change password (signed in)
app.use("/api", runnerRoutes); // runners pair and probe their token with their own auth (machines.ts), never the cookie
app.use("/api", requireSession);

// ---------- state + stream ----------
app.get("/api/me", (_req, res) => res.status(204).end());
app.get("/api/state", (_req, res) => {
  const state: AppState = {
    projects: db.projects.map(projectOut), machines: listMachines(), routines: db.routines, tasks: db.tasks, schedules: sortedSchedules(), agents: db.agents, conversations: listConversations(),
    usage: db.usage, login: db.login, settings: db.settings, models: db.models,
    capabilities: db.capabilities, guard: db.guard, globalGuardInstalled: globalGuardInstalled(), guardBlocks: db.guardBlocks, integrations: infoList(),
    ext: extState(), about: about(),
  };
  res.json(state);
});
app.post("/api/login/check", async (_req, res) => { res.json(await checkLogin()); }); // the server's own Claude login read again
app.get("/api/stream", (_req, res) => {
  addClient(res);
  const latest = history.get("10m").at(-1); // the PC meters show at once, not after the next 2s tick
  if (latest) send(res, "system", latest);
  planUsageOnConnect(); // the plan meters are fetched again when a minute old (SSE "usage" brings them)
  clientConnected(); // each extension's connected(): its own figures may follow (SSE "ext")
});

// ---------- projects ----------
app.post("/api/projects/inspect", async (req, res) => {
  if (typeof req.body?.path !== "string" || !req.body.path.trim()) throw badRequest("Path is required.");
  const result = await inspectProject(req.body.path.trim());
  const stored: StoredInspection = { ...result, at: now() };
  inspections.set(result.path.toLowerCase(), stored);
  const project = db.projects.find((p) => p.path && p.path.toLowerCase() === result.path.toLowerCase()); // this PC's folders only
  if (project) { project.inspection = stored; saveProject(project); }
  res.json(result);
});
app.post("/api/projects", (req, res) => { res.json(projectOut(createProject(req.body))); });
app.patch("/api/projects/:id", (req, res) => { res.json(projectOut(updateProject(getProject(req.params.id), req.body))); });
app.delete("/api/projects/:id", (req, res) => {
  if (isSelfProject(getProject(req.params.id))) throw badRequest("This is Dull itself, so it stays in the list.");
  if (db.tasks.some((t) => t.projectId === req.params.id && ["running", "waiting", "queued"].includes(t.status)))
    throw badRequest("Stop this project's running tasks first.");
  deleteProject(req.params.id);
  res.status(204).end();
});

// ---------- routines ----------
app.post("/api/routines", (req, res) => res.json(createRoutine(req.body ?? {})));
app.patch("/api/routines/:id", (req, res) => res.json(updateRoutine(req.params.id, req.body ?? {})));
app.delete("/api/routines/:id", (req, res) => { updateRoutine(req.params.id, { archived: true }); res.status(204).end(); });
app.post("/api/routines/:id/restore", (req, res) => res.json(restoreRoutine(req.params.id, req.body?.version)));
app.post("/api/routines/review", (_req, res) => { runReview(true, wakeDullAgent); res.status(202).end(); }); // the owner asked: always goes
app.get("/api/routines/review/runs", (_req, res) => res.json(db.reviewRuns)); // review stats, newest first (reviewRuns.ts)

// ---------- builds (buildStart.ts): start a build routine's run, list its project's branches ----------
app.use("/api", buildRoutes);
// ---------- scheduled jobs (schedules.ts): create, edit, delete, Run now ----------
app.use("/api", scheduleRoutes);

// ---------- tasks ----------
/** Task.folder from a request: a trimmed absolute path, or null (empty / null clears it). */
function taskFolder(v: unknown): string | null {
  const folder = v == null ? "" : String(v).trim();
  if (!folder) return null;
  if (!path.isAbsolute(folder)) throw badRequest(`The folder must be an absolute path, e.g. ${exampleFolder("my-app")}.`);
  return folder;
}
/** Task.worktree from a request: true or false (undefined = unchanged). */
function worktreeFlag(v: unknown): boolean | undefined {
  if (v !== undefined && typeof v !== "boolean") throw badRequest("worktree must be true or false.");
  return v;
}
const WORKTREE_HERE_ONLY = "Worktrees run on this computer only for now.";
app.post("/api/tasks", (req, res) => {
  const b = req.body ?? {};
  if (!String(b.title ?? "").trim()) throw badRequest("Title is required.");
  const project = b.projectId ? getProject(b.projectId) : null;
  const worktree = worktreeFlag(b.worktree);
  const files = attachmentsOf(b.attachments); // before draftTask takes a number
  const t = draftTask(String(b.title).trim(), String(b.description ?? "").trim(), project?.id ?? null, taskMachineOf(project, b.machineId));
  if (b.folder !== undefined) t.folder = taskFolder(b.folder);
  if (files.length) t.attachments = files;
  if (worktree) {
    if (taskMachine(t) !== LOCAL_MACHINE) throw badRequest(WORKTREE_HERE_ONLY);
    t.worktree = true;
  }
  const afterSave = applyTaskFields(t, b.ext, true); // each extension's part of `ext` (extensions.ts)
  if (typeof afterSave === "string") throw badRequest(afterSave);
  saveTask(t);
  for (const run of afterSave) run();
  res.json(t);
});
app.patch("/api/tasks/:id", async (req, res) => {
  const t = getTask(req.params.id);
  const b = req.body ?? {};
  const setupLocked = t.status !== "draft";
  // Scheduling (checked before anything changes): a draft, or a task waiting in the queue that hasn't started; null clears.
  const rescheduled = b.startAt !== undefined || b.startAfter !== undefined;
  const startAt = b.startAt !== undefined ? parseStartAt(b.startAt, Date.now()) : undefined;
  const startAfter = b.startAfter === undefined ? undefined : b.startAfter == null || b.startAfter === "" ? null : String(b.startAfter).trim();
  if (rescheduled) {
    if (t.status !== "draft" && !(t.status === "queued" && !t.startedAt)) throw badRequest("The task already started: its start time can't change.");
    const e = startAfter ? startAfterError(startAfter, db.tasks, t.id) : null;
    if (e) throw badRequest(e);
  }
  const worktree = worktreeFlag(b.worktree);
  const files = b.attachments === undefined ? undefined : attachmentsOf(b.attachments); // the whole list (null / [] = none)
  if (setupLocked && worktree !== undefined && worktree !== !!t.worktree) throw badRequest("The worktree setting can't change after the task started.");
  if (b.title !== undefined) t.title = String(b.title).trim() || t.title;
  if (b.description !== undefined) t.description = String(b.description);
  if (files) { if (files.length) t.attachments = files; else delete t.attachments; }
  const projectChanged = b.projectId !== undefined && (b.projectId || null) !== t.projectId;
  if (b.projectId !== undefined) {
    if (setupLocked && projectChanged) throw badRequest("The project can't change after the task started.");
    if (b.projectId) getProject(b.projectId);
    t.projectId = b.projectId || null;
  }
  const project = t.projectId ? getProject(t.projectId) : null;
  if (b.machineId !== undefined) {
    const machineId = taskMachineOf(project, b.machineId);
    if (setupLocked && machineId !== (t.machineId ?? null)) throw badRequest("The computer can't change after the task started.");
    t.machineId = machineId;
  } else if (projectChanged) // a draft: it keeps its computer when the new project has a folder there, else the new default
    t.machineId = project && folderOn(project, taskMachine(t)) ? (t.machineId ?? null) : taskMachineOf(project, undefined);
  if ((worktree ?? t.worktree) && taskMachine(t) !== LOCAL_MACHINE) throw badRequest(WORKTREE_HERE_ONLY);
  if (worktree !== undefined) { if (worktree) t.worktree = true; else delete t.worktree; }
  // each extension's part of `ext`, and its say on the fields set above; its side effects run once the task is saved
  const afterSave = applyTaskFields(t, b.ext, false);
  if (typeof afterSave === "string") throw badRequest(afterSave);
  if (b.folder !== undefined) {
    const folder = taskFolder(b.folder);
    if (setupLocked && folder !== t.folder) throw badRequest("The folder can't change after the task started.");
    t.folder = folder;
  }
  if (b.routine !== undefined) {
    if (setupLocked) throw badRequest("The routine can't change after the task started. Use Save as routine or Improve routine instead.");
    t.routine = normalizeTaskRoutine(b.routine, !!project && isSelfProject(project));
    if (t.routine) delete t.autoRoutine;
    else t.autoRoutine = true; // Auto: its coordinator picks one at start (pick_routine)
  }
  if (b.permissionMode !== undefined) {
    if (!MODES.includes(b.permissionMode)) throw badRequest("Unknown permission mode.");
    if (b.permissionMode !== t.permissionMode) await agent.setPermissionMode(t.id, b.permissionMode);
    t.permissionMode = b.permissionMode;
  }
  if (b.model !== undefined) t.model = b.model || null;
  if (b.effort !== undefined) {
    if (b.effort !== null && !EFFORTS.includes(b.effort)) throw badRequest("Unknown effort level.");
    t.effort = b.effort;
  }
  if (startAt !== undefined) { if (startAt) t.startAt = startAt; else delete t.startAt; }
  if (startAfter !== undefined) { if (startAfter) t.startAfter = startAfter; else delete t.startAfter; }
  saveTask(t);
  for (const run of afterSave) run();
  res.json(rescheduled ? agent.reschedule(t.id) : t);
});
app.delete("/api/tasks/:id", async (req, res) => { await agent.removeTask(req.params.id); res.status(204).end(); });
app.post("/api/tasks/:id/draft", async (req, res) => res.json(await agent.toDraft(req.params.id)));
app.get("/api/tasks/:id/events", (req, res) => { getTask(req.params.id); res.json(readEvents(req.params.id)); });
app.post("/api/tasks/:id/suggest", async (req, res) => res.json(await suggestRoutine(req.params.id)));
app.post("/api/tasks/:id/start", (req, res) => res.json(agent.start(req.params.id)));
app.post("/api/tasks/:id/summary", async (req, res) => {
  const mode = req.body?.mode;
  if (mode === "ask") return res.json(agent.askSummary(req.params.id));
  if (mode !== "log") throw badRequest('mode must be "ask" or "log".');
  await summarizeFromLog(req.params.id);
  res.json(getTask(req.params.id));
});
app.post("/api/tasks/:id/steps/refresh", (req, res) => res.json(agent.refreshSteps(req.params.id)));
app.post("/api/tasks/:id/message", (req, res) =>
  res.json(agent.message(req.params.id, String(req.body?.text ?? ""), true, attachmentsOf(req.body?.attachments))));
app.post("/api/tasks/:id/queued/:seq/withdraw", async (req, res) =>
  res.json(await agent.withdrawQueued(req.params.id, Number(req.params.seq), req.body?.andLater === true)));
// Send now (d-0135): interrupt the running turn so the queued owner message runs next; 409 taken in / no turn, 404 not queued.
app.post("/api/tasks/:id/queued/:seq/now", async (req, res) => res.json(await agent.sendNow(req.params.id, Number(req.params.seq))));
app.post("/api/tasks/:id/stop", async (req, res) => res.json(await agent.stop(req.params.id, !!req.body?.hard)));
// The owner's Pause (d-0133): a soft stop that leaves the task paused (pausedFor "owner"); 400 unless running or waiting with an agent.
app.post("/api/tasks/:id/pause", async (req, res) => res.json(await agent.pause(req.params.id)));
// Migrate a started task to another computer (docs/MACHINES.md §11): schedule (400 when it can't move), cancel (409 while moving).
app.post("/api/tasks/:id/migrate", (req, res) => res.json(agent.migrate(req.params.id, req.body ?? {})));
app.delete("/api/tasks/:id/migrate", (req, res) => res.json(agent.cancelMigration(req.params.id)));
app.post("/api/tasks/:id/resume-now", (req, res) => res.json(agent.resumeNow(req.params.id)));
app.post("/api/tasks/:id/respond", async (req, res) => {
  const b = req.body as RespondBody;
  if (!b?.requestId || !["allow", "allow_always", "deny", "answer"].includes(b.decision)) throw badRequest("Bad response.");
  res.json(await agent.respond(req.params.id, b));
});
app.post("/api/tasks/:id/complete", (req, res) => res.json(agent.complete(req.params.id)));
app.post("/api/tasks/:id/optimize", async (req, res) => res.json(await optimizeRoutine(req.params.id)));
app.post("/api/tasks/:id/apply-optimization", (req, res) => res.json(applyOptimization(req.params.id, !!req.body?.asNewRoutine, req.body?.name)));
app.post("/api/tasks/:id/save-routine", (req, res) => res.json(saveTaskRoutine(req.params.id, req.body?.name || undefined)));
app.delete("/api/tasks/:id/optimization", (req, res) => res.json(discardOptimization(req.params.id)));
app.patch("/api/tasks/:id/suggestions/:sid", (req, res) => res.json(setSuggestionStatus(req.params.id, req.params.sid, req.body?.status)));

// ---------- capabilities ----------
const CAP_FIELDS: (keyof Capability)[] = ["name", "kind", "command", "description", "usage", "projectIds", "tags", "usesCreds", "autoApprove", "enabled"];
app.post("/api/capabilities", async (req, res) => {
  const b = pick<Capability>(req.body, CAP_FIELDS);
  if (!b.name?.trim()) throw badRequest("Name is required.");
  const c = newCapability({ ...b, name: b.name }, db.capabilities);
  c.detected = await detect(c);
  res.json(saveCapability(c));
});
app.patch("/api/capabilities/:id", async (req, res) => {
  const c = getCapability(req.params.id);
  const b = pick<Capability>(req.body, CAP_FIELDS);
  const commandChanged = b.command !== undefined && b.command !== c.command;
  if (b.tags !== undefined) b.tags = normalizeTags(b.tags);
  Object.assign(c, b);
  if (commandChanged) c.detected = await detect(c);
  res.json(saveCapability(c));
});
app.delete("/api/capabilities/:id", (req, res) => { getCapability(req.params.id); deleteCapability(req.params.id); res.status(204).end(); });
app.post("/api/capabilities/:id/detect", async (req, res) => {
  const c = getCapability(req.params.id);
  c.detected = await detect(c);
  res.json(saveCapability(c));
});

// ---------- credentials guard ----------
const strList = (v: unknown) => (Array.isArray(v) ? v.map((x) => String(x).trim()).filter(Boolean) : undefined);
app.patch("/api/guard", (req, res) => {
  const b = req.body ?? {};
  const g: Partial<GuardConfig> = {};
  if (typeof b.enabled === "boolean") g.enabled = b.enabled;
  for (const k of ["protectedPaths", "protectedFiles", "allowPaths", "passEnv"] as const) { const l = strList(b[k]); if (l) g[k] = [...new Set(l)]; }
  res.json(setGuard(g));
});
app.post("/api/guard/check", (req, res) => {
  const b = req.body as GuardCheck;
  if (!b?.toolName) throw badRequest("toolName is required.");
  res.json(checkToolCall(b.toolName, b.input ?? {}, String((b.input as any)?.cwd ?? os.homedir()), agentGuard(), db.capabilities));
});

function globalGuardInstalled() {
  try { return fs.readFileSync(path.join(os.homedir(), ".claude", "settings.json"), "utf8").includes("creds-guard.mjs"); } catch { return false; }
}

// ---------- settings ----------
// Every notification event and level (a Record, so a new one in shared/types.ts must be added here).
const NOTIFY_EVENTS: Record<NotifyEvent, true> = { needsYou: true, failed: true, done: true, milestone: true };
const NOTIFY_LEVELS: Record<NotifyLevel, true> = { off: true, quiet: true, normal: true, high: true };
/** A PATCH's notifications.events into `into`: known events with a known level only, anything else ignored. */
function notifyEventsPatch(into: NotificationSettings["events"], v: unknown) {
  if (!v || typeof v !== "object") return;
  for (const [event, level] of Object.entries(v))
    if (Object.hasOwn(NOTIFY_EVENTS, event) && typeof level === "string" && Object.hasOwn(NOTIFY_LEVELS, level)) into[event as NotifyEvent] = level as NotifyLevel;
}
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
/** undefined = unchanged, null = off, else { from, to } as "HH:MM". */
function quietHoursPatch(v: unknown): { from: string; to: string } | null | undefined {
  if (v === undefined || v === null) return v;
  const q = v as { from?: unknown; to?: unknown };
  if (typeof q.from !== "string" || typeof q.to !== "string" || !HHMM.test(q.from) || !HHMM.test(q.to))
    throw badRequest('Quiet hours need "HH:MM" times.');
  return { from: q.from, to: q.to };
}

app.patch("/api/settings", (req, res) => {
  const body = (req.body ?? {}) as SettingsPatch;
  const b = pick<Settings>(body, ["defaultPermissionMode", "idleCloseMinutes", "maxParallel", "autoAskAi", "jiraUrl"]);
  if (b.defaultPermissionMode && !MODES.includes(b.defaultPermissionMode)) throw badRequest("Unknown permission mode.");
  if (b.autoAskAi !== undefined && typeof b.autoAskAi !== "boolean") throw badRequest("autoAskAi must be true or false.");
  if (b.jiraUrl !== undefined) {
    const site = String(b.jiraUrl).trim();
    b.jiraUrl = (!site || /^https?:\/\//i.test(site) ? site : `https://${site}`).replace(/\/+$/, "");
    if (b.jiraUrl && !URL.canParse(b.jiraUrl)) throw badRequest("The Jira site isn't a web address.");
  }
  if (body.autoPull !== undefined && !isPullEvery(body.autoPull?.every)) throw badRequest('autoPull.every must be "hourly", "2h", "12h", "daily" or "never".');
  if (b.idleCloseMinutes !== undefined) b.idleCloseMinutes = Math.max(0, Math.min(24 * 60, Number(b.idleCloseMinutes) || 0));
  if (b.maxParallel !== undefined) b.maxParallel = Math.max(0, Math.min(20, Math.round(Number(b.maxParallel)) || 0)); // 0 = no limit
  const quietHours = quietHoursPatch(body.notifications?.quietHours);
  const pushover = body.notifications?.pushover;
  if (pushover !== undefined && typeof pushover !== "boolean") throw badRequest("notifications.pushover must be true or false.");
  // Each given role replaces that role's choice (so dropping `effort` clears it).
  const models = Object.entries(body.models ?? {}).map(([role, v]) => {
    if (!MODEL_ROLES.includes(role as ModelRole)) throw badRequest(`Unknown model role: ${role}`);
    const choice = modelChoice(v);
    if (!choice) throw badRequest(`Pick a model for ${role}.`);
    return [role as ModelRole, choice] as const;
  });
  for (const [role, choice] of models) db.settings.models[role] = choice;
  if (body.contextReset) db.settings.contextReset = contextResetPatch(db.settings.contextReset, body.contextReset);
  if (body.curation) db.settings.curation = curationPatch(db.settings.curation, body.curation); // lastAt stays the server's
  if (body.autoPull) db.settings.autoPull = { ...db.settings.autoPull, every: body.autoPull.every }; // the rest is the server's
  if (body.notifications) {
    const n = db.settings.notifications;
    const { events, publicUrl } = pick<NotificationSettings>(body.notifications, ["events", "publicUrl"]);
    if (publicUrl !== undefined) n.publicUrl = String(publicUrl).trim();
    if (pushover !== undefined) n.pushover = pushover; // the Pushover switch (keys kept)
    if (quietHours === null) delete n.quietHours; // turned off
    else if (quietHours) n.quietHours = quietHours;
    notifyEventsPatch(n.events, events);
  }
  Object.assign(db.settings, b);
  persist("settings");
  broadcast("settings", db.settings);
  res.json(db.settings);
  if (b.maxParallel !== undefined) agent.pumpQueue(); // a higher limit frees slots
});

app.post("/api/server/restart", async (_req, res) => {
  await restart("from Settings", 1000); // at once, also with tasks working (the owner's call); pending requests ride along
  res.status(202).json({ ok: true });
});

app.use("/api", uploadRoutes); // POST /api/uploads, GET /api/uploads/:id/:name: the owner's attachments (uploads.ts)
agent.addCoordinatorTools(attachmentTools); // read_attachment for tasks on a paired machine (uploads.ts can't import agent.ts: a cycle)
app.use("/api", machineRoutes); // pairing codes, rename, revoke, remove (machines.ts)
app.use("/api", messagesRouter); // messages + briefs (messagesRoutes.ts)
app.use("/api", systemRoutes); // GET /api/system (system.ts)
app.use("/api", notificationRoutes); // Pushover keys + test, web push key + devices + test (notify.ts)
app.use("/api", prRoutes); // GET /api/prs: open PRs linked to tasks (prs.ts)
app.use("/api", integrationRoutes); // /api/integrations: found adapters, rescan, connect, switch, icon (integrations/runner.ts)
app.use("/api/x", extensionRoutes); // /api/x/<id>/…: each loaded extension's own routes (extensions.ts)
app.use("/api", (_req, res) => res.status(404).json({ error: "Not found" }));

// ---------- web app ----------
if (fs.existsSync(WEB_DIST)) {
  // The service worker (sw.js, d-0150) only shows web pushes: no fetch handler, it caches nothing. So the HTTP cache is
  // the only cache: the page, the manifest and sw.js are revalidated on every load (a new build shows at once, a new
  // service worker installs at once), Vite's hashed /assets/* never change, icons keep 1h.
  const cacheControl = (p: string) =>
    /\.(html|webmanifest)$/.test(p) || path.relative(WEB_DIST, p) === "sw.js" ? "no-cache"
    : path.relative(WEB_DIST, p).startsWith(`assets${path.sep}`) ? "public, max-age=31536000, immutable"
    : undefined;
  app.use(express.static(WEB_DIST, { index: false, maxAge: "1h", setHeaders: (res, p) => { const cc = cacheControl(p); if (cc) res.setHeader("Cache-Control", cc); } }));
  app.use((req, res, next) => {
    if (req.method !== "GET" && req.method !== "HEAD") return next();
    res.setHeader("Cache-Control", "no-cache"); // the SPA fallback = index.html
    res.sendFile(path.join(WEB_DIST, "index.html"), { dotfiles: "allow" }); // the repo may sit under a dot folder (.claude/worktrees/…)
  });
} else {
  app.get("/", (_req, res) => res.type("text").send("Dull server is running. Build the web app (bun run build in web/) or use the Vite dev server."));
}

app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
  const status = err instanceof HttpError ? err.status : err?.type === "entity.parse.failed" ? 400 : 500;
  if (status >= 500) console.error(err);
  res.status(status).json({ error: err?.message ?? "Server error" });
});

// ---------- boot: only once the server answers on its own port (the listen below), so one that can't serve resumes nothing ----------
async function boot() {
  // server/src/extensions/<id>/: imported, init run (first: nothing else has started, and recover's queue asks them).
  // One that didn't load: the server runs without it, so the owner is told in the Dull agent's thread (the log has the line too).
  for (const f of await loadExtensions())
    addThreadEntry(DULL_AGENT, { kind: "system", text: `Extension ${f.id} not loaded, so the server runs without it (a restart is refused until it loads): ${clip(oneLine(f.why), 300)}` });
  runnerBundle(); // the runner bundle runners update from: a snapshot of runner/ as this server booted (bundle.ts)
  initMachines(); // paired machines start offline until their runner connects (before recover: its queue checks them)
  startIntegrations(); // adapters found, older task fields migrated, then detect + connect (before recover: its waits check them)
  const recost = recostTasks(); // older tasks' cost from their logs, once (before recover: a resume continues their session's total)
  if (recost.checked) console.log(`Task costs recomputed from their logs: ${recost.raised} of ${recost.checked} rose`);
  const bootHead = recordBootHead(); // the commit this server runs: auto-pull diffs from it, recover meets Task.liveWait with it
  const recovered = agent.recover(bootHead);
  initAutoStart((id) => { agent.start(id, "auto"); }); // drafts on Dull's own project with a routine start 5 minutes after their last change
  initSchedules(); // scheduled jobs: a tick shortly after boot, then every minute (schedules.ts)
  initDullAgent();
  // tasks this boot woke to verify their merged change (d-0174): woken after auto-pull's own restart, else a row
  const met = liveMetText(recovered.liveMet, recovered.byAutoPull);
  if (met?.message) wakeDullAgent(met.row, met.message);
  else if (met) addThreadEntry(DULL_AGENT, { kind: "system", text: met.row });
  initReviewRuns(); // a review still running was cut off by the restart
  startCuration(wakeDullAgent); // the daily routine review (Settings.curation)
  const pullHooks = { wake: wakeDullAgent, note: (text: string) => addThreadEntry(DULL_AGENT, { kind: "system", text }), pumpQueue: agent.pumpQueue };
  startAutoPull(pullHooks, () => projectPullTick(pullHooks)); // Settings.autoPull, then Project.autoPull
  startMergeSync({ pumpQueue: agent.pumpQueue }); // a task's PR merged: its project's main/master checkout fast-forwarded when free (mergeSync.ts)
  pruneConversations();
  startSampler(); // PC stats every 2s (system.ts)
  startServices(); // adopts the services that outlived the last server, then sweeps every 30 s (services.ts)
  initNotifications(); // settings.notifications.configured + devices from the secrets files
  initAttention(); // pushes that were settling when the server stopped settle again (attention.ts)
  flush();
  // Detect capabilities that were never checked (seeded on first run)
  Promise.all(db.capabilities.filter((c) => !c.detected).map(async (c) => { c.detected = await detect(c); saveCapability(c); })).catch(() => {});
  loadModels().catch((e) => console.error("Could not load model list:", e.message));
  initLogin(); // the server's own Claude login now, then every 10 minutes (claudeLogin.ts)
  initPlanUsage(); // the login's plan meters now, then kept fresh while a client is connected
  initLimitCheck(); // a task held by a plan limit resumes when its login's meters show room again (limitCheck.ts)
  initWakeUp(supervised); // a Team plan: one Haiku message starts the next 5-hour window when the last one ends
  startExtensions(); // each extension's timers and loops
  booted = true;
}

// Express 5 hands a failed bind (the port is taken) to this callback: then the server must not claim to listen.
const server = app.listen(PORT, HOST, (err?: Error) => {
  if (err) return void portFailed(PORT, `it can't listen there (${err.message})`);
  keepPortFromChildren(PORT); // Windows: no child process inherits the listening socket (before anything is spawned)
  void checkOwnPort(PORT, HOST).then(async (why) => {
    if (why) return portFailed(PORT, why);
    await boot();
    const all = listensOnAll(HOST);
    const urls = [...(all || isLoopback(HOST) || HOST === "localhost" ? [`http://localhost:${PORT}`] : []), ...currentUrls(HOST, PORT)];
    console.log(`Dull server on ${HOST}:${PORT} (it answers there: port check passed)`);
    for (const url of urls) console.log(`  ${url}/`);
    if (!passwordSet()) console.log(`  No password yet: open http://localhost:${PORT}/ on this computer to create it.`);
    for (const w of secretsDirWarnings()) console.warn(`  Warning: ${w}`);
  });
});
// runners' WebSocket (/api/runner/ws, Bearer token); anything else is closed, and everything until boot() ran
server.on("upgrade", (req, socket, head) => { if (booted) handleUpgrade(req, socket, head); else socket.destroy(); });
// Stopped by hand or crashed: running tasks keep their status, so the next start resumes them (agent.recover), and
// nothing the server started runs on (exitNow). The supervisor starts it again after a crash.
for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, () => exitNow(0));
for (const ev of ["uncaughtException", "unhandledRejection"] as const)
  process.on(ev, (e) => { console.error(`Crashed (${ev}):`, e); exitNow(1); });

