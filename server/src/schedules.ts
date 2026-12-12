// Scheduled jobs (owner, 2026-12-11, d-0158; docs/PRODUCT.md §44): at each occurrence of a schedule's cadence the server
// creates a task on its project (its description + a job context: last run, follow-ups filed, the job's notes) and starts
// it as an auto start, so it waits in its project's line (queue.ts). Never two runs at once: an occurrence while the last
// run is unfinished is skipped (lastSkip). The run's coordinator files findings as follow-up tasks on the job's project
// (file_task) and keeps the job's notes (save_schedule_notes); every coordinator and the Dull agent can list schedules, and
// all but a run's or a follow-up's coordinator can save them.
// Pure parts (validateCreate, applyPatch, pickMachine, jobContext, openDuplicate, ...) are unit-tested; cadence maths is
// shared/schedules.ts.
import { Router } from "express";
import { tool } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import type { Project, Routine, Schedule, ScheduleMachine, Task, TaskStatus } from "../../shared/types.ts";
import {
  cadenceError, cadenceLabel, MAX_FOLLOW_UPS, MAX_SCHEDULE_NOTES, nextOccurrence, normalizeCadence, scheduleDue, WEEKDAYS,
} from "../../shared/schedules.ts";
import { defaultMachine, folderMachines, folderOn, taskMachine } from "../../shared/folders.ts";
import { LOCAL_MACHINE } from "../../shared/runner.ts";
import { findProject } from "../../shared/projects.ts";
import { taskRef } from "../../shared/taskRef.ts";
import { db, deleteSchedule, deleteTask, draftTask, saveSchedule, saveTask } from "./store.ts";
import { addCoordinatorTools, start } from "./agent.ts";
import { machineGate, machineName } from "./machines.ts";
import { applyRoutine, routineForTask } from "./taskRoutine.ts";
import { notify } from "./notify.ts";
import { badRequest, clip, HttpError, LOCAL_NAME, newId, notFound, oneLine } from "./util.ts";

export const MAX_NAME = 120;
export const MAX_DESCRIPTION = 20_000;
/** Follow-ups the job context lists (newest first). */
const MAX_LISTED = 15;
export type FireBy = "cadence" | "owner";

// ---------- pure ----------
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const pad = (n: number) => String(n).padStart(2, "0");
/** "11 Dec" (server local time). */
export const dayMonth = (d: Date) => `${d.getDate()} ${MONTHS[d.getMonth()]}`;
/** "Mon 8 Dec 05:00" (server local time). */
export const stamp = (d: Date) => `${WEEKDAYS[d.getDay()]} ${dayMonth(d)} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
/** A run's task title before start() puts "<Project>: " in front: "Production health · 11 Dec". */
export const runTitle = (s: Pick<Schedule, "name">, at: Date) => `${s.name} · ${dayMonth(at)}`;
/** The next occurrence as stored (Schedule.nextAt): null when off. */
export const nextAtOf = (s: Pick<Schedule, "enabled" | "cadence">, after: Date): string | null =>
  s.enabled ? nextOccurrence(s.cadence, after)?.toISOString() ?? null : null;

/** What validateCreate / applyPatch check against: the server's state (liveCtx) or a test's. */
export interface ScheduleCtx {
  projects: readonly Project[];
  /** Paired machines' ids: a fixed computer other than "local". */
  machineIds: readonly string[];
  /** The routine `ref` (id or name) as a run's routine on that project: its id. Throws a message when it can't be one. */
  routineId: (ref: string, projectId: string) => string;
  now: Date;
}

const has = (b: Record<string, unknown>, k: string) => b[k] !== undefined;

/** The fields of `b` applied to `s` (a copy), each checked; creating = the required ones must be there. Throws 400. */
function withFields(s: Schedule, b: Record<string, unknown>, ctx: ScheduleCtx, creating: boolean): Schedule {
  const next: Schedule = { ...s };
  if (creating || has(b, "name")) {
    const name = typeof b.name === "string" ? oneLine(b.name) : "";
    if (!name) throw badRequest("Give the job a name.");
    if (name.length > MAX_NAME) throw badRequest(`The name is ${name.length} characters; at most ${MAX_NAME}.`);
    next.name = name;
  }
  if (creating || has(b, "description")) {
    const d = typeof b.description === "string" ? b.description.trim() : "";
    if (!d) throw badRequest("Say what the job checks (description).");
    if (d.length > MAX_DESCRIPTION) throw badRequest(`The description is ${d.length} characters; at most ${MAX_DESCRIPTION}.`);
    next.description = d;
  }
  if (creating || has(b, "projectId")) {
    const p = typeof b.projectId === "string" ? ctx.projects.find((x) => x.id === b.projectId) : undefined;
    if (!p) throw badRequest(typeof b.projectId === "string" && b.projectId ? `No project ${b.projectId}.` : "Pick a project.");
    next.projectId = p.id;
  }
  if (has(b, "machine")) {
    const m = b.machine;
    if (typeof m !== "string" || !(m === "auto" || m === LOCAL_MACHINE || ctx.machineIds.includes(m)))
      throw badRequest(`No computer "${String(m)}": "auto", "${LOCAL_MACHINE}" (${LOCAL_NAME}) or a paired machine's id.`);
    next.machine = m;
  }
  if (creating || has(b, "projectId") || has(b, "machine")) {
    const p = ctx.projects.find((x) => x.id === next.projectId);
    if (!p) throw badRequest("Its project is gone: pick another.");
    if (next.machine === "auto" ? !folderMachines(p).length : !folderOn(p, next.machine))
      throw badRequest(next.machine === "auto" ? `${p.name} has no folder on any computer.` : `${p.name} has no folder on that computer.`);
  }
  if (has(b, "routineId")) {
    const r = b.routineId;
    if (r !== null && typeof r !== "string") throw badRequest("routineId must be a routine id, or null for Auto.");
    next.routineId = typeof r === "string" && r.trim() ? r.trim() : null;
  }
  if (next.routineId && (has(b, "routineId") || has(b, "projectId"))) {
    try { next.routineId = ctx.routineId(next.routineId, next.projectId); } catch (e: any) { throw badRequest(String(e?.message ?? e)); }
  }
  if (creating || has(b, "cadence")) {
    const c = b.cadence as Schedule["cadence"] | undefined;
    const why = cadenceError(c);
    if (why) throw badRequest(why);
    next.cadence = normalizeCadence(c!);
  }
  if (has(b, "followUps")) {
    if (b.followUps !== "queue" && b.followUps !== "draft") throw badRequest('followUps must be "queue" or "draft".');
    next.followUps = b.followUps;
  }
  if (has(b, "enabled")) {
    if (typeof b.enabled !== "boolean") throw badRequest("enabled must be true or false.");
    next.enabled = b.enabled;
  }
  if (has(b, "notes")) {
    if (typeof b.notes !== "string") throw badRequest("notes must be text.");
    if (b.notes.length > MAX_SCHEDULE_NOTES) throw badRequest(`The notes are ${b.notes.length} characters; at most ${MAX_SCHEDULE_NOTES}.`);
    next.notes = b.notes;
  }
  return next;
}

const asBody = (body: unknown) => (body && typeof body === "object" ? body : {}) as Record<string, unknown>;

/** POST /api/schedules (ScheduleCreate): a new schedule, armed now (an occurrence already passed today doesn't fire). Throws 400. */
export function validateCreate(body: unknown, ctx: ScheduleCtx): Schedule {
  const at = ctx.now.toISOString();
  const blank: Schedule = {
    id: newId("sch"), name: "", projectId: "", description: "", routineId: null, cadence: { every: "day", at: "00:00" }, machine: "auto",
    followUps: "queue", enabled: true, notes: "", createdAt: at, updatedAt: at, armedAt: at,
  };
  const s = withFields(blank, asBody(body), ctx, true);
  return { ...s, nextAt: nextAtOf(s, ctx.now) };
}

/**
 * PATCH /api/schedules/:id (SchedulePatch): `s` with the patch (a copy). A cadence change or switching it on re-arms it
 * (armedAt = now: a time already passed never fires); nextAt recomputed. Throws 400.
 */
export function applyPatch(s: Schedule, patch: unknown, ctx: ScheduleCtx): Schedule {
  const next = withFields(s, asBody(patch), ctx, false);
  const at = ctx.now.toISOString();
  if (JSON.stringify(next.cadence) !== JSON.stringify(s.cadence) || (!s.enabled && next.enabled)) next.armedAt = at;
  return { ...next, updatedAt: at, nextAt: nextAtOf(next, ctx.now) };
}

/**
 * The computer a run goes to: a fixed one as it is ("local" = this PC); "auto" = the
 * project's usual computer (shared/folders.ts defaultMachine) when it is online, else the first other computer with the
 * project's folder that is, else the usual one (it waits queued until that is online: machineGate).
 */
export function pickMachine(machine: ScheduleMachine, project: Pick<Project, "path" | "machinePaths">, isOnline: (id: string) => boolean): string {
  if (machine !== "auto") return machine;
  const usual = defaultMachine(project);
  if (usual && isOnline(usual)) return usual;
  return folderMachines(project).find(isOnline) ?? usual ?? LOCAL_MACHINE;
}

const RUN_OPEN: readonly TaskStatus[] = ["queued", "running", "waiting", "paused"];
/** The schedule's last run while it is unfinished (an occurrence then is skipped, Run now refused); one back in draft isn't. */
export function unfinishedRun(s: Pick<Schedule, "lastTaskId">, tasks: readonly Task[]): Task | undefined {
  const t = s.lastTaskId ? tasks.find((x) => x.id === s.lastTaskId) : undefined;
  return t && RUN_OPEN.includes(t.status) ? t : undefined;
}

const OPEN: readonly TaskStatus[] = ["draft", "queued", "running", "waiting", "paused", "review"];
const titleKey = (title: string, projectName: string) => {
  const t = title.trim().toLowerCase();
  const prefix = `${projectName.trim().toLowerCase()}: `;
  return (t.startsWith(prefix) ? t.slice(prefix.length) : t).trim();
};
/** An unfinished task of the project with the same title (case and a leading "<Project>: " ignored): file_task refuses a copy. */
export function openDuplicate(title: string, project: Pick<Project, "id" | "name">, tasks: readonly Task[]): Task | undefined {
  const key = titleKey(title, project.name);
  return tasks.find((t) => t.projectId === project.id && OPEN.includes(t.status) && titleKey(t.title, project.name) === key);
}

const JOB_RULES = [
  "- Look, triage and file. Don't fix, commit, push, reply to reviews or change any console: follow-up tasks do the work.",
  `- File each real finding with file_task (at most ${MAX_FOLLOW_UPS} per run): a self-contained description with the evidence (links, ` +
    "counts, versions, stack lines), what to do, and a routine when one fits. Don't refile anything listed above unless it got worse.",
  "- Before you finish, save the notes with save_schedule_notes: known issues and their tasks, baselines, what you checked.",
  "- Nothing found: finish with a few lines.",
];

/** The section appended to a run's description: what the job is, its last run, the follow-ups it filed, its notes, the rules. */
export function jobContext(s: Schedule, lastRun: Task | undefined, filed: readonly Task[], by: FireBy): string {
  const last = lastRun
    ? `- Last run: ${taskRef(lastRun.num)} · ${lastRun.status} · ${stamp(new Date(lastRun.startedAt ?? lastRun.createdAt))} (look at what changed since then)`
    : "- Last run: none, this is the first run.";
  const ups = filed.slice(0, MAX_LISTED).map((t) => `  - ${taskRef(t.num)} "${t.title}" · ${t.status}`);
  return [
    "---",
    "## Scheduled job context",
    `- Job: "${s.name}" · ${cadenceLabel(s.cadence)} · ${by === "owner" ? "Run now by the owner" : "run by schedule"}`,
    last,
    ups.length ? `- Follow-ups this job filed (newest first):\n${ups.join("\n")}` : "- Follow-ups this job filed: none yet.",
    "### Notes from earlier runs",
    s.notes.trim() || "None yet.",
    "### How a job run works",
    ...JOB_RULES,
  ].join("\n");
}

// ---------- the server's state ----------
const online = (id: string) => machineGate(id) === null;
const message = (e: any) => clip(oneLine(String(e?.message ?? e)), 400);

export const liveCtx = (): ScheduleCtx => ({
  projects: db.projects, machineIds: db.machines.map((m) => m.id), now: new Date(),
  routineId: (ref, projectId) => routineForTask(ref, { projectId }).id,
});

export function getSchedule(id: string): Schedule {
  const s = db.schedules.find((x) => x.id === id);
  if (!s) throw notFound("Schedule");
  return s;
}
/** GET /api/state: by project name, then name. */
export function sortedSchedules(): Schedule[] {
  const name = (id: string) => db.projects.find((p) => p.id === id)?.name ?? "";
  return [...db.schedules].sort((a, b) => name(a.projectId).localeCompare(name(b.projectId)) || a.name.localeCompare(b.name));
}
export const createSchedule = (body: unknown) => saveSchedule(validateCreate(body, liveCtx()));
export const updateSchedule = (id: string, patch: unknown) => saveSchedule(applyPatch(getSchedule(id), patch, liveCtx()));

/** How long overlap skips go on (the unfinished run's age) before one push says the job is waiting. */
export const STUCK_MS = 24 * 60 * 60_000;

/**
 * The "<job> is waiting" push of an overlap skip is due: the unfinished run `busy` is over a day old and wasn't pushed for
 * yet (Schedule.stuckPushedFor: once per stuck run, not every occurrence).
 */
export const stuckPushDue = (s: Pick<Schedule, "stuckPushedFor">, busy: Pick<Task, "id" | "createdAt">, at: Date) =>
  s.stuckPushedFor !== busy.id && at.getTime() - Date.parse(busy.createdAt) > STUCK_MS;

/** The reason part of a lastSkip ("Skipped Mon 8 Dec 05:00: <reason>."). */
const reasonOf = (skip: string | undefined) => (skip ? skip.slice(skip.indexOf(": ") + 2).replace(/\.$/, "") : "");

/** An occurrence that made no task: lastSkip says why; a new reason (not the overlap) pushes once. */
function skipped(s: Schedule, at: Date, why: string, push: boolean): null {
  const before = reasonOf(s.lastSkip);
  s.lastSkip = `Skipped ${stamp(at)}: ${why}.`;
  s.nextAt = nextAtOf(s, at);
  saveSchedule(s);
  if (push && before !== why)
    void notify("failed", { id: s.id, title: s.name }, `${s.name}: ${why}.`, "Scheduled job skipped", { url: "/schedules", title: "Schedules" });
  return null;
}

/**
 * One run of `s`: by "cadence" (the ticker; lastFiredAt is saved before the task is made, so a restart neither skips nor
 * doubles it) or "owner" (Run now: outside the cadence; refused with 409 / 400 instead of a skip). Returns the started
 * task, or null when the occurrence was skipped.
 */
export function fire(s: Schedule, by: FireBy): Task | null {
  const at = new Date();
  const busy = unfinishedRun(s, db.tasks);
  if (busy) {
    const why = `the last run (${taskRef(busy.num)}) is still ${busy.status}`;
    if (by === "owner") throw new HttpError(409, `It didn't start: ${why}.`);
    s.lastFiredAt = at.toISOString();
    if (stuckPushDue(s, busy, at)) {
      s.stuckPushedFor = busy.id;
      void notify("needsYou", { id: s.id, title: s.name }, `${s.name} is waiting: its last run ${taskRef(busy.num)} is still ${busy.status}.`,
        "Scheduled job waiting", { url: `/tasks/${busy.id}`, title: taskRef(busy.num) });
    }
    return skipped(s, at, why, false);
  }
  if (by === "cadence") {
    s.lastFiredAt = at.toISOString();
    saveSchedule(s);
  }
  const project = db.projects.find((p) => p.id === s.projectId);
  let machineId = LOCAL_MACHINE;
  let routine: Routine | undefined;
  let why = "";
  if (!project) why = "its project is gone";
  else {
    machineId = pickMachine(s.machine, project, online);
    if (!folderOn(project, machineId))
      why = folderMachines(project).length ? `${project.name} has no folder on ${machineName(machineId)}` : `${project.name} has no folder on any computer`;
    else if (s.routineId) {
      try { routine = routineForTask(s.routineId, { projectId: project.id }); } catch (e) { why = `its routine can't run (${message(e)})`; }
    }
  }
  if (why || !project) {
    if (by === "owner") throw badRequest(`It didn't start: ${why}.`);
    return skipped(s, at, why, true);
  }
  let made: string | undefined;
  let run: Task;
  try {
    const lastRun = s.lastTaskId ? db.tasks.find((x) => x.id === s.lastTaskId) : undefined;
    const filed = db.tasks.filter((x) => x.filedBy?.scheduleId === s.id).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const t = draftTask(runTitle(s, at), `${s.description}\n\n${jobContext(s, lastRun, filed, by)}`, project.id, machineId === LOCAL_MACHINE ? null : machineId);
    made = t.id;
    t.scheduleId = s.id;
    if (routine) applyRoutine(t, routine);
    else t.autoRoutine = true;
    saveTask(t);
    run = start(t.id, "auto", by === "owner" ? `Run now: schedule "${s.name}"` : `Started by schedule "${s.name}" (${cadenceLabel(s.cadence)})`);
  } catch (e) {
    if (made && db.tasks.some((x) => x.id === made)) try { deleteTask(made); } catch { /* the skip below still records it */ }
    if (by === "owner") throw e;
    console.error(`Schedule ${s.id} "${s.name}" couldn't start its run: ${message(e)}`);
    return skipped(s, at, `couldn't start (${message(e)})`, true);
  }
  s.lastTaskId = run.id;
  delete s.lastSkip;
  delete s.stuckPushedFor;
  s.nextAt = nextAtOf(s, at);
  saveSchedule(s);
  return run;
}

// ---------- ticker ----------
let ticking = false;
/** Every minute: each due schedule fires (one at a time); the others' nextAt is kept current. */
export function tick() {
  if (ticking) return;
  ticking = true;
  try {
    const at = new Date();
    for (const s of [...db.schedules]) {
      if (!db.schedules.includes(s)) continue;
      try {
        if (scheduleDue(s, at)) fire(s, "cadence");
        else {
          const next = nextAtOf(s, at);
          if (s.nextAt !== next) { s.nextAt = next; saveSchedule(s); }
        }
      } catch (e) {
        console.error(`Schedule ${s.id} "${s.name}" failed in the ticker: ${message(e)}`);
      }
    }
  } finally {
    ticking = false;
  }
}

/**
 * Boot (index.ts): the first tick a minute after boot, once paired runners have reconnected (Auto then sees their
 * computers online), then every minute. A tick refreshes nextAt; an occurrence missed while down fires once.
 */
export function initSchedules() {
  setInterval(tick, 60_000).unref();
}

// ---------- REST ----------
export const scheduleRoutes = Router();
scheduleRoutes.post("/schedules", (req, res) => { res.status(201).json(createSchedule(req.body)); });
scheduleRoutes.patch("/schedules/:id", (req, res) => { res.json(updateSchedule(req.params.id, req.body)); });
scheduleRoutes.delete("/schedules/:id", (req, res) => {
  getSchedule(req.params.id);
  deleteSchedule(req.params.id); // its run tasks stay
  res.status(204).end();
});
scheduleRoutes.post("/schedules/:id/run", (req, res) => { res.status(201).json(fire(getSchedule(req.params.id), "owner")); });

// ---------- follow-ups (file_task) ----------
export interface FileTaskInput { title: string; description: string; routineId?: string }

/**
 * file_task for the job run `jobId`: a follow-up task on the job's own project and computer, queued (auto start) or a draft
 * (Schedule.followUps). Throws a message for the agent.
 */
export function fileTask(jobId: string, a: FileTaskInput): string {
  const job = db.tasks.find((t) => t.id === jobId);
  const s = job?.scheduleId ? db.schedules.find((x) => x.id === job.scheduleId) : undefined;
  if (!job || !s) throw new Error("This run's schedule is gone: nothing filed. Put the finding in your final message.");
  const count = db.tasks.filter((t) => t.filedBy?.taskId === job.id).length;
  if (count >= MAX_FOLLOW_UPS)
    throw new Error(`This run filed ${count} tasks, the most one run may: put the rest in the notes (save_schedule_notes) and your final message.`);
  const title = clip(oneLine(a.title ?? ""), 200);
  const description = (a.description ?? "").trim();
  if (!title || !description) throw new Error("A title and a self-contained description are required.");
  const project = db.projects.find((p) => p.id === job.projectId);
  if (!project) throw new Error("This job's project is gone: nothing filed.");
  const dup = openDuplicate(title, project, db.tasks);
  if (dup) throw new Error(`Already open: ${taskRef(dup.num)} "${dup.title}" (${dup.status}). Don't file it again; keep it in the notes.`);
  const machineId = taskMachine(job);
  if (!folderOn(project, machineId)) throw new Error(`${project.name} has no folder on ${machineName(machineId)}: nothing filed.`);
  let routine: Routine | undefined;
  if (a.routineId?.trim()) routine = routineForTask(a.routineId, { projectId: project.id }); // given: refused when it can't run
  else if (project.defaultRoutineId) {
    try { routine = routineForTask(project.defaultRoutineId, { projectId: project.id }); } catch { /* gone or archived: Auto */ }
  }
  const footer = `Filed by the scheduled job "${s.name}" (${taskRef(job.num)}) on ${dayMonth(new Date())}.`;
  const t = draftTask(title, `${description}\n\n${footer}`, project.id, machineId === LOCAL_MACHINE ? null : machineId);
  t.filedBy = { taskId: job.id, scheduleId: s.id };
  if (routine) applyRoutine(t, routine);
  else t.autoRoutine = true;
  saveTask(t);
  const head = `Filed ${taskRef(t.num)} "${title}"${routine ? ` with routine ${routine.name}` : " on Auto"}`;
  if (s.followUps === "draft") return `${head}: saved as a draft for the owner.`;
  try {
    const st = start(t.id, "auto", `Filed by ${taskRef(job.num)} (scheduled job "${s.name}"), started by itself`);
    return st.status === "queued"
      ? `${head}: queued; it starts by itself once no ${project.name} work runs on ${machineName(machineId)}. Don't wait for it.`
      : `${head}: it started on ${machineName(machineId)}. Don't wait for it.`;
  } catch (e) {
    return `${head}, left as a draft for the owner: it couldn't start (${message(e)}).`;
  }
}

// ---------- tools ----------
const reply = (text: string) => ({ content: [{ type: "text" as const, text }] });
const failed = (text: string) => ({ content: [{ type: "text" as const, text }], isError: true });

/** One line of list_schedules. */
export function scheduleLine(s: Schedule): string {
  const project = db.projects.find((p) => p.id === s.projectId);
  const routine = s.routineId ? db.routines.find((r) => r.id === s.routineId) : undefined;
  const last = s.lastTaskId ? db.tasks.find((t) => t.id === s.lastTaskId) : undefined;
  return [
    `${s.id} "${s.name}"`,
    project?.name ?? "project gone",
    cadenceLabel(s.cadence),
    `routine ${s.routineId ? routine?.name ?? `${s.routineId} (gone)` : "Auto"}`,
    `computer ${s.machine === "auto" ? "Auto" : machineName(s.machine)}`,
    s.followUps === "draft" ? "findings: drafts" : "findings: queued tasks",
    s.enabled ? `on, next ${s.nextAt ? stamp(new Date(s.nextAt)) : "none"}` : "off",
    last ? `last run ${taskRef(last.num)} ${last.status}` : s.lastTaskId ? "last run deleted" : "no runs yet",
    s.lastSkip ?? "",
  ].filter(Boolean).join(" · ");
}

/** A computer an agent named: "auto", this PC ("local" or its name) or a paired machine's id or name; else as given (refused). */
function machineKey(x: string): string {
  const k = x.trim().toLowerCase();
  if (k === "auto") return "auto";
  if (k === LOCAL_MACHINE || k === LOCAL_NAME.toLowerCase()) return LOCAL_MACHINE;
  return db.machines.find((m) => m.id.toLowerCase() === k || m.name.toLowerCase() === k)?.id ?? x.trim();
}

const cadenceShape = z.object({
  every: z.enum(["day", "week", "month"]),
  at: z.string().describe("HH:MM, 24-hour, the server's local time"),
  days: z.array(z.number()).optional().describe("every week: weekdays, 0 = Sunday … 6 = Saturday"),
  monthDay: z.number().optional().describe("every month: 1-28"),
});

export function listSchedulesTool() {
  return tool("list_schedules", "The scheduled jobs (Library › Schedules), one line each: id, name, project, when, routine, computer, " +
    "what findings become, on/off and the next run, the last run and why an occurrence was skipped.",
    { projectId: z.string().optional().describe("Only this project's (id or name)") },
    async (a) => {
      let list = sortedSchedules();
      if (a.projectId?.trim()) {
        let p: Project | null;
        try { p = findProject(db.projects, a.projectId); } catch (e) { return failed(message(e)); }
        if (!p) return failed(`No project "${a.projectId.trim()}".`);
        list = list.filter((s) => s.projectId === p!.id);
      }
      return reply(list.length ? list.map(scheduleLine).join("\n") : "No scheduled jobs.");
    });
}

export function saveScheduleTool() {
  return tool("save_schedule", "Create or change a scheduled job (Library › Schedules): only when the owner asks for a scheduled job. " +
    "No id = create (name, projectId, description and cadence required); an id = change only the fields given. At each time the " +
    "server creates a task \"<name> · <date>\" on the project with the description (what to check, where, what counts as a finding) " +
    "and starts it by itself in the project's line; its coordinator files findings as follow-up tasks. Changing the cadence or " +
    "switching it on never fires a time already passed.",
    {
      id: z.string().optional().describe("A schedule id (list_schedules) to change; omit to create one"),
      name: z.string().optional().describe("Short, e.g. \"Production health\""),
      projectId: z.string().optional().describe("A project id or name"),
      description: z.string().optional().describe("What the job checks, where, and what counts as a finding (markdown)"),
      routineId: z.string().optional().describe("A routine id or name (list_routines) every run starts with; \"auto\" = none, the run's coordinator picks"),
      cadence: cadenceShape.optional(),
      machine: z.string().optional().describe(`"auto" (default: the project's usual computer, another online one if it's offline), "${LOCAL_MACHINE}" (${LOCAL_NAME}) or a machine id or name`),
      followUps: z.enum(["queue", "draft"]).optional().describe("queue (default): follow-ups start by themselves when the project is free; draft: they wait for the owner"),
      enabled: z.boolean().optional(),
      notes: z.string().optional().describe(`The job's notes (its memory between runs), ≤ ${MAX_SCHEDULE_NOTES} characters`),
    },
    async (a) => {
      try {
        const body: Record<string, unknown> = {};
        for (const k of ["name", "description", "cadence", "followUps", "enabled", "notes"] as const) if (a[k] !== undefined) body[k] = a[k];
        if (a.projectId !== undefined) body.projectId = findProject(db.projects, a.projectId)?.id ?? a.projectId.trim();
        if (a.routineId !== undefined) body.routineId = ["", "auto", "none"].includes(a.routineId.trim().toLowerCase()) ? null : a.routineId;
        if (a.machine !== undefined) body.machine = machineKey(a.machine);
        const s = a.id?.trim() ? updateSchedule(a.id.trim(), body) : createSchedule(body);
        return reply(`${a.id?.trim() ? "Saved" : "Created"}: ${scheduleLine(s)}`);
      } catch (e) {
        return failed(message(e));
      }
    });
}

/** The Dull agent's extra schedule tools: delete one, run one now. */
export function dullScheduleTools() {
  return [
    tool("delete_schedule", "Delete a scheduled job when the owner asks (its run tasks stay).",
      { id: z.string().describe("A schedule id (list_schedules)") },
      async ({ id }) => {
        const s = db.schedules.find((x) => x.id === id.trim());
        if (!s) return failed(`No schedule ${id}. Use list_schedules.`);
        deleteSchedule(s.id);
        return reply(`Deleted "${s.name}"; its run tasks stay.`);
      }),
    tool("run_schedule", "Run a scheduled job now, outside its cadence, when the owner asks (like Run now in Library › Schedules). " +
      "Refused while its last run is unfinished.",
      { id: z.string().describe("A schedule id (list_schedules)") },
      async ({ id }) => {
        const s = db.schedules.find((x) => x.id === id.trim());
        if (!s) return failed(`No schedule ${id}. Use list_schedules.`);
        try {
          const t = fire(s, "owner")!;
          return reply(`Started ${taskRef(t.num)} "${t.title}" (${t.id}): ${t.status}${t.status === "queued" ? ", it starts by itself in its project's line" : ""}.`);
        } catch (e) {
          return failed(message(e));
        }
      }),
  ];
}

function fileTaskTool(taskId: string) {
  return tool("file_task", `File one finding of this scheduled job as a follow-up task (at most ${MAX_FOLLOW_UPS} per run). The ` +
    "description must stand on its own: the evidence (links, counts, versions, stack lines) and what to do. It is refused when an " +
    "unfinished task of the project has the same title. Depending on the job, it starts by itself once the project is free (after " +
    "this run) or waits as a draft for the owner: don't wait for it.",
    {
      title: z.string().describe("Short and specific, e.g. \"Fix crash in checkout on Android 15\""),
      description: z.string().describe("Self-contained: evidence and what to do (markdown)"),
      routineId: z.string().optional().describe("A routine id or name (list_routines) that fits; omit = the project's default, else Auto"),
    },
    async (a) => {
      try { return reply(fileTask(taskId, a)); } catch (e) { return failed(message(e)); }
    });
}

function saveNotesTool(taskId: string) {
  return tool("save_schedule_notes", `Replace this scheduled job's notes, its memory for the next run (≤ ${MAX_SCHEDULE_NOTES} ` +
    "characters): known issues and the tasks filed for them, baselines (counts, versions), what you checked. Save them before you finish.",
    { notes: z.string() },
    async ({ notes }) => {
      const job = db.tasks.find((t) => t.id === taskId);
      const s = job?.scheduleId ? db.schedules.find((x) => x.id === job.scheduleId) : undefined;
      if (!s) return failed("This run's schedule is gone: nothing saved.");
      if (notes.length > MAX_SCHEDULE_NOTES)
        return failed(`The notes are ${notes.length} characters; at most ${MAX_SCHEDULE_NOTES}: shorten them (keep open issues, their tasks and baselines).`);
      s.notes = notes;
      saveSchedule(s);
      return reply(`Saved the notes of "${s.name}" (${notes.length} characters).`);
    });
}

// Every coordinator can list schedules. Saving one (when the owner asks) is for the others: a job run's and a follow-up's
// coordinator read untrusted text (reviews, crash reports), so they don't get save_schedule. A job run's coordinator files
// findings and keeps the job's notes.
addCoordinatorTools((taskId) => {
  const t = db.tasks.find((x) => x.id === taskId);
  if (t?.scheduleId) return [listSchedulesTool(), fileTaskTool(taskId), saveNotesTool(taskId)];
  return [listSchedulesTool(), ...(t?.filedBy ? [] : [saveScheduleTool()])];
});
