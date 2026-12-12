// Runs the integrations that are on (docs/INTEGRATIONS.md; owner, 2026-11-24 "Second name for Dull" for the first one):
// each connects once for every task's work (retried every 5 minutes while not ready, at a task's start and on Settings'
// Retry), runs one `events` long poll after another that hands each event naming a job to the coordinator of the task
// that sent it, and reads its open jobs every poll.jobSeconds, telling the coordinator what changed. When a job ends, its
// full result is saved first (results.ts), then one wake names it. Every adapter call goes through client.ts.
import fs from "node:fs";
import { Router } from "express";
import type { FleetJob, IntegrationInfo, Task } from "../../../shared/types.ts";
import { runOp, type Op, type OpResult } from "./client.ts";
import {
  applyPatch, changeText, downDue, downText, endsNow, eventsText, fleetWaiters, isFinal, jobIn, newsText, parseEvents, parseJobView,
  routeEvents, splitHeard, staleFleetWaits, trimWatch, viewMessages, wakes, type AdapterEvent, type Label, type RoutedEvents,
} from "./jobs.ts";
import { awaitKey, hasOp, pollOf, splitAwait } from "./manifest.ts";
import { migrateIntegrationFields } from "./migrate.ts";
import {
  activeIntegrations, changed, connOf, detectedOf, eligible, getIntegration, iconOf, info, infoList, integrations, isOn, scan,
  setConn, setDetected, setEnabled, setToldDown, signature, toldDownOf, type Integration,
} from "./registry.ts";
import { parseFiles, saveFull, type LinkedFiles } from "./results.ts";
import { coordinatorId } from "../agents.ts";
import { awaitedBy, clearAsk, deliverToCoordinator } from "../agentMessages.ts";
import { remoteBranch } from "../gh.ts";
import { envVar } from "../legacy.ts";
import { addEvent, db, onGuardOrCapsChanged, persist, updateTask } from "../store.ts";
import { clip, hhmm, now, oneLine } from "../util.ts";

const RETRY_MS = 5 * 60_000;
const DETECT_MS = 10 * 60_000;
const BACKOFF_MS = 10 * 60_000;
const KEEP_UNROUTED = 20;
const HEARD_MAX = 50;
/** DULL_INTEGRATION_POLL_MS (tests): read open jobs this often instead of each manifest's poll.jobSeconds. */
const TEST_POLL_MS = Number(envVar("INTEGRATION_POLL_MS")) || 0;

export const labelOf = (i: Pick<Integration, "id" | "name" | "prefix">): Label => ({ id: i.id, name: i.name, prefix: i.prefix });

interface Run {
  retry: NodeJS.Timeout | null;
  connecting: Promise<IntegrationInfo> | null;
  looping: boolean;
  failedAt: number;
  unrouted: { at: string; line: string }[];
  lastPoll: number;
  polling: boolean;
  detectedAt: number;
}
const runs = new Map<string, Run>();
const runOf = (id: string): Run => {
  let r = runs.get(id);
  if (!r) runs.set(id, r = { retry: null, connecting: null, looping: false, failedAt: 0, unrouted: [], lastPoll: 0, polling: false, detectedAt: 0 });
  return r;
};

/** The integration by id while it is on here; undefined = gone, off or unavailable. */
const live = (id: string) => { const i = getIntegration(id); return i && isOn(i) ? i : undefined; };
export const infoOf = (id: string): IntegrationInfo | undefined => { const i = getIntegration(id); return i && info(i); };

// ---------- adapter calls ----------
/** One op; "not connected" (exit 4) connects again and, once ready, retries it once. */
export async function call(i: Integration, op: Op, opts: { jobId?: string; input?: unknown; timeoutMs?: number } = {}): Promise<OpResult> {
  const r = await runOp(i, op, opts);
  if (r.ok || r.kind !== "not-connected" || op === "connect" || op === "detect") return r;
  const s = await connect(i.id, true);
  return s.state === "ready" ? runOp(i, op, opts) : r;
}

/** `detect` now: its answer kept (data/integrations.json) and shown; an error counts as unavailable. */
async function detectNow(i: Integration) {
  runOf(i.id).detectedAt = Date.now();
  const r = await runOp(i, "detect");
  const at = now();
  if (r.ok) {
    const line = typeof r.out.line === "string" ? r.out.line : undefined;
    setDetected(i.id, { available: r.out.available === true, ...(line ? { line } : {}), at });
  } else setDetected(i.id, { available: false, line: r.reason, at });
}

// ---------- connect ----------
function scheduleConnect(id: string, ms: number) {
  const run = runOf(id);
  if (run.retry) clearTimeout(run.retry);
  run.retry = setTimeout(() => { run.retry = null; void connect(id); }, ms);
  run.retry.unref();
}

/**
 * Connect (or again), one at a time: ready starts the events loop; else tried again in 5 minutes, and the tasks waiting
 * on its jobs are told (tellDown). Never left "connecting": a throw ends it as an error. `lost` = an op said "not
 * connected" (the state goes refused at once, like a lost session).
 */
export function connect(id: string, lost = false): Promise<IntegrationInfo> {
  const i = live(id);
  const run = runOf(id);
  if (!i) {
    if (getIntegration(id)) setConn(id, "off");
    tellDown(id);
    return Promise.resolve(infoOf(id) ?? offInfo(id));
  }
  run.connecting ??= (async () => {
    if (run.retry) { clearTimeout(run.retry); run.retry = null; }
    setConn(id, lost ? "refused" : "connecting", lost ? "not connected: connecting again" : undefined);
    const r = await runOp(i, "connect").catch((e: any): OpResult => ({ ok: false, kind: "error", reason: String(e?.message ?? e), code: 1, stderr: "" }));
    const line = r.ok ? (typeof r.out.line === "string" ? r.out.line : "") : r.reason;
    const state = !live(id) ? "off" : r.ok ? (r.out.ready === true ? "ready" : "refused") : r.kind === "error" ? "error" : "refused";
    setConn(id, state, line, now());
    if (state === "ready") void eventsLoop(id);
    else {
      if (state !== "off") scheduleConnect(id, RETRY_MS);
      tellDown(id);
    }
    return infoOf(id) ?? offInfo(id);
  })().finally(() => { run.connecting = null; });
  return run.connecting;
}

const offInfo = (id: string): IntegrationInfo => ({
  id, name: id, description: "", hasIcon: false, source: "data", available: false, enabled: false, on: false, state: "off",
  ops: [], reportRequired: false, sendRepo: false, returns: [],
});

/** The integration now: ready as is, else a connect (or the one under way) waited for at most maxMs (a task's start, Retry). */
export async function refresh(id: string, maxMs = 20_000): Promise<IntegrationInfo> {
  const cur = infoOf(id);
  if (!cur || !cur.on || cur.state === "ready") return cur ?? offInfo(id);
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<IntegrationInfo>((resolve) => { timer = setTimeout(() => resolve(infoOf(id) ?? offInfo(id)), maxMs); });
  try { return await Promise.race([connect(id), late]); } finally { clearTimeout(timer); }
}

/**
 * It is down (a connect failed) or off: each task waiting on its jobs hears it (the jobs run on), at most once per 6 hours
 * (downDue; the times kept in data/integrations.json, older ones dropped).
 */
function tellDown(id: string) {
  const i = getIntegration(id);
  if (!i) return;
  const waiters = fleetWaiters(db.tasks, (taskId) => awaitedBy(coordinatorId(taskId)), id);
  if (!waiters.length) return;
  const at = Date.now();
  const told = Object.fromEntries(Object.entries(toldDownOf(id)).filter(([, last]) => !downDue(last, at)));
  const due = waiters.filter((t) => downDue(told[t.id], at));
  if (!due.length) return;
  for (const t of due) told[t.id] = new Date(at).toISOString();
  setToldDown(id, told);
  const text = downText(labelOf(i), info(i));
  for (const t of due) tell(i, t.id, [], text);
}

// ---------- delivery ----------
/** Events that named no job of a task that may be woken, newest last (the last 20; <prefix>_status). */
export const unroutedLines = (id: string) => [...runOf(id).unrouted];

/** The coordinator no longer waits on these jobs: its asks and Task.awaiting lose them, and the jobs their `watch`. */
export function clearWaits(taskId: string, integration: string, jobs: string[]) {
  const keys = new Set(jobs.map((j) => awaitKey(integration, j)));
  for (const k of keys) clearAsk(coordinatorId(taskId), k);
  const t = db.tasks.find((x) => x.id === taskId);
  const watched = (j: FleetJob) => !!j.watch && j.integration === integration && jobs.includes(j.id);
  if (t?.awaiting?.some((a) => keys.has(a)) || t?.fleet?.some(watched))
    updateTask(taskId, (x) => {
      x.awaiting = x.awaiting?.filter((a) => !keys.has(a));
      if (!x.awaiting?.length) delete x.awaiting;
      if (x.fleet?.some(watched)) x.fleet = x.fleet.map((j) => { if (!watched(j)) return j; const { watch: _, ...rest } = j; return rest; });
    });
}

/** The coordinator's asks lose the jobs that are final or gone (a turn's end; any save of its jobs). */
export function dropStaleAsks(taskId: string) {
  const id = coordinatorId(taskId);
  for (const a of staleFleetWaits(awaitedBy(id), db.tasks.find((x) => x.id === taskId)?.fleet)) clearAsk(id, a);
}

/**
 * A task's jobs were saved: its coordinator stops waiting on jobs that are final or gone. Asleep on one (Task.awaiting is
 * set only between turns), it hears that job's end now; in a turn it reads the news itself.
 */
export function fleetSaved(taskId: string) {
  dropStaleAsks(taskId);
  const t = db.tasks.find((x) => x.id === taskId);
  if (!t) return;
  const asleep = staleFleetWaits(t.awaiting ?? [], t.fleet).flatMap((a) => splitAwait(a) ?? []);
  for (const id of new Set(asleep.map((w) => w.id))) {
    const jobs = asleep.filter((w) => w.id === id).map((w) => w.job);
    const i = getIntegration(id);
    const ended = (t.fleet ?? []).filter((j) => j.integration === id && jobs.includes(j.id));
    if (i && wakes(t) && ended.length) tell(i, t.id, jobs, ended.map((j) => newsText(labelOf(i), j)).join("\n"));
    else clearWaits(t.id, id, jobs);
  }
}

/** One delivery about a task's jobs: their waits cleared, a row in its log, then the text (it wakes). */
function tell(i: Integration, taskId: string, jobs: string[], text: string) {
  clearWaits(taskId, i.id, jobs);
  addEvent(taskId, { kind: "system", text: clip(text.replace(/^\[Dull\] /gm, ""), 1000) });
  try { deliverToCoordinator(taskId, text); }
  catch (e: any) { addEvent(taskId, { kind: "error", message: `Couldn't pass the ${i.name} news on: ${clip(oneLine(String(e?.message ?? e)), 300)}` }); }
}

function keepUnrouted(id: string, lines: string[]) {
  const run = runOf(id);
  for (const line of lines) run.unrouted.push({ at: now(), line: clip(line, 1500) });
  run.unrouted.splice(0, Math.max(0, run.unrouted.length - KEEP_UNROUTED));
}

/** Events with a message the coordinator already got: a row in the task's log each, no wake. */
function dropHeard(i: Integration, taskId: string, lines: RoutedEvents["lines"]) {
  for (const l of lines) addEvent(taskId, { kind: "system", text: `${i.name} ${l.job}: ${l.messageId} already given (no wake)` });
}

/**
 * An `events` answer to the coordinators it names, one tell per task. Events with a message it already got are dropped; a
 * job a new message names is read first (once even when final: a reopen lands as open), after any read of it under way
 * (when it has ended, its done wake folds the message in); the messages told join their jobs' `heard`.
 */
async function handOut(i: Integration, events: AdapterEvent[]) {
  const { routed, unrouted: rest } = routeEvents(events, db.tasks, i.id, i.jobScan);
  keepUnrouted(i.id, rest);
  for (const r of routed) {
    const t = db.tasks.find((x) => x.id === r.taskId);
    if (!t) continue;
    const first = splitHeard(t, i.id, r);
    dropHeard(i, t.id, first.heard);
    for (const job of new Set(first.fresh.filter((l) => l.messageId).map((l) => l.job)))
      if (jobIn(t, i.id, job)) await readJob(i.id, t.id, job, { wake: true, final: true });
    const cur = db.tasks.find((x) => x.id === r.taskId);
    if (!cur) continue;
    const { fresh, heard } = splitHeard(cur, i.id, { taskId: cur.id, lines: first.fresh });
    dropHeard(i, cur.id, heard);
    if (!fresh.length) continue;
    if (!wakes(cur)) { keepUnrouted(i.id, fresh.map((l) => `${l.job}: ${l.text}`)); continue; }
    const jobs = [...new Set(fresh.map((l) => l.job))];
    for (const job of jobs) markHeard(i.id, cur.id, job, fresh.flatMap((l) => (l.job === job && l.messageId ? [l.messageId] : [])));
    tell(i, cur.id, jobs, eventsText(labelOf(i), cur, { taskId: cur.id, lines: fresh }));
  }
}

const sleep = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms).unref(); });

/**
 * One `events` call after another while ready (a quick empty one is followed by a 30 s pause); a failed one (after the
 * reconnect-and-retry for "not connected") = error and a reconnect in 30 s (5 minutes when it keeps failing).
 */
async function eventsLoop(id: string) {
  const run = runOf(id);
  if (run.looping) return;
  run.looping = true;
  try {
    for (;;) {
      const i = live(id);
      if (!i || connOf(id).state !== "ready") return;
      const from = Date.now();
      const secs = pollOf(i.manifest).eventsSeconds;
      const r = await call(i, "events", { input: { timeoutSeconds: secs }, timeoutMs: (secs + 120) * 1000 });
      let got = 0;
      if (r.ok) {
        const events = parseEvents(r.out);
        got = events.length;
        try { await handOut(i, events); }
        catch (e: any) { console.error(`Integration ${id}: couldn't hand out its events: ${String(e?.message ?? e)}`); }
      } else if (connOf(id).state === "ready") {
        setConn(id, "error", r.reason, now());
        scheduleConnect(id, Date.now() - run.failedAt > RETRY_MS ? 30_000 : RETRY_MS);
        run.failedAt = Date.now();
      }
      if (Date.now() - from < 10_000 && connOf(id).state === "ready") await sleep(got ? 1000 : 30_000);
    }
  } finally {
    run.looping = false;
  }
}

// ---------- jobs ----------
const locks = new Map<string, Promise<unknown>>();
const backoff = new Map<string, number>();

/** fn after the last one queued on the same key has ended: one at a time per key. */
function exclusive<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const run = (locks.get(key) ?? Promise.resolve()).then(fn);
  const tail = run.catch(() => {});
  locks.set(key, tail);
  void tail.then(() => { if (locks.get(key) === tail) locks.delete(key); });
  return run;
}

/** A job's `heard` with `ids` added: unique, the newest 50. */
export const withHeard = (heard: string[] | undefined, ids: string[]) => [...(heard ?? []).filter((id) => !ids.includes(id)), ...ids].slice(-HEARD_MAX);

/** The coordinator got these messages of a job: they join its `heard`. */
function markHeard(integration: string, taskId: string, jobId: string, ids: string[]) {
  const t = db.tasks.find((x) => x.id === taskId);
  if (!ids.length || !jobIn(t, integration, jobId)) return;
  updateTask(taskId, (x) => {
    x.fleet = x.fleet?.map((j) => (j.id === jobId && j.integration === integration ? { ...j, heard: withHeard(j.heard, ids) } : j));
  });
}

const jobOf = (integration: string, taskId: string, jobId: string) => jobIn(db.tasks.find((x) => x.id === taskId), integration, jobId);

/** A done job's branch on GitHub now (gh.ts remoteBranch), as FleetJob.origin; null = no branch or repo to check. */
async function branchOrigin(job: FleetJob): Promise<NonNullable<FleetJob["origin"]> | null> {
  if (!job.branch || !job.repo || !/^[\w.-]+\/[\w.-]+$/.test(job.repo)) return null;
  const r = await remoteBranch(job.repo, job.branch);
  const at = now();
  if (r.kind === "found") return { branch: job.branch, at, sha: r.sha };
  return r.kind === "missing" ? { branch: job.branch, at } : { branch: job.branch, at, error: r.line };
}

/** The adapter's `files` for a job that ended (only with that op); empty when it hasn't one or it failed (then why). */
async function linkedFiles(i: Integration, jobId: string): Promise<LinkedFiles> {
  if (!hasOp(i.manifest, "files")) return { files: [], unread: [] };
  const r = await call(i, "files", { jobId });
  return r.ok ? parseFiles(r.out) : { files: [], unread: [{ path: "(files)", why: r.reason }] };
}

/**
 * A fresh `job <id>` of one of a task's jobs, saved; one read at a time per job (the poll, the events loop and the tools).
 * A final job is left as is unless `full` or `final` (read once: a reopen saved, no re-save). Its `watch` goes once it is
 * open again or ends here (trimWatch). When it ends here (endsNow; or `full` and its full result misses a message the
 * view has, or isn't saved yet), its full result is saved first (results.ts), then the job in one save with it: nobody sees
 * it final without its full result. An end as done also checks its branch on GitHub (`origin`). Only an end here joins the
 * messages in it to `heard` (folded into the done wake). wake: a change worth it goes to the coordinator. false = not read.
 */
export function readJob(integration: string, taskId: string, jobId: string, opts: { wake: boolean; full?: boolean; final?: boolean }): Promise<boolean> {
  return exclusive(`${integration} ${taskId} ${jobId}`, async () => {
    const i = getIntegration(integration);
    const was = jobOf(integration, taskId, jobId);
    if (!i || !was) return false;
    if (isFinal(was.state) && !opts.full && !opts.final) return true;
    const r = await call(i, "job", { jobId });
    const p = r.ok ? parseJobView(r.out, jobId) : null;
    const before = jobOf(integration, taskId, jobId);
    if (!p || !before || !r.ok) return false;
    const at = now();
    const next = applyPatch(before, p, at);
    const messages = viewMessages(r.out);
    const ends = endsNow(before, next);
    const due = ends || (!!opts.full && isFinal(next.state) && (!next.full || messages.some((m) => !next.full?.messages.includes(m.id))));
    const [saved, origin] = await Promise.all([
      due ? linkedFiles(i, jobId).then((files) => saveFull(taskId, labelOf(i), next, messages, files)) : null,
      ends && next.state === "done" ? branchOrigin(next) : null,
    ]);
    const t = db.tasks.find((x) => x.id === taskId);
    const cur = jobIn(t, integration, jobId);
    if (!t || !cur) return false;
    const patched = applyPatch(cur, p, at);
    let after = patched;
    if (saved) after = { ...after, full: saved.full, ...(ends && saved.messages.length ? { heard: withHeard(patched.heard, saved.messages) } : {}) };
    if (origin) after = { ...after, origin };
    after = trimWatch(after, ends);
    if (after === cur) return true;
    updateTask(taskId, (x) => { x.fleet = x.fleet?.map((j) => (j.id === jobId && j.integration === integration ? after : j)); });
    const text = opts.wake ? changeText(labelOf(i), t, before, after, p.verdict, p.waiting) : null;
    if (text) tell(i, taskId, [jobId], text);
    fleetSaved(taskId);
    return true;
  });
}

/**
 * <prefix>_reopen worked: the job is back in doing without its old full result, origin (the file stays, overwritten at its
 * next end) and watch, heard kept, once any read under way is over; then a fresh read without a wake.
 */
export async function markReopened(integration: string, taskId: string, jobId: string): Promise<boolean> {
  await exclusive(`${integration} ${taskId} ${jobId}`, async () => {
    updateTask(taskId, (x) => {
      x.fleet = x.fleet?.map((j) => {
        if (j.id !== jobId || j.integration !== integration) return j;
        const { full: _, origin: __, watch: ___, ...rest } = j;
        return { ...rest, state: "doing", seenAt: now() };
      });
    });
  });
  return readJob(integration, taskId, jobId, { wake: false });
}

/** `job` for each open job of a task that may be woken, and each final one it still waits on with `watch`; an unreadable one waits 10 minutes. */
async function pollJobs(id: string) {
  const run = runOf(id);
  if (run.polling || connOf(id).state !== "ready" || !live(id)) return;
  run.polling = true;
  run.lastPoll = Date.now();
  try {
    for (const t of [...db.tasks]) {
      if (!wakes(t) || !t.fleet?.some((j) => j.integration === id)) continue;
      const waits = awaitedBy(coordinatorId(t.id));
      for (const j of t.fleet) {
        if (j.integration !== id) continue;
        const key = `${id} ${t.id} ${j.id}`;
        const final = isFinal(j.state);
        if (final && !(j.watch && waits.includes(awaitKey(id, j.id)))) continue;
        if ((backoff.get(key) ?? 0) > Date.now()) continue;
        if (connOf(id).state !== "ready") return;
        if (await readJob(id, t.id, j.id, { wake: true, final })) backoff.delete(key);
        else backoff.set(key, Date.now() + BACKOFF_MS);
      }
    }
  } finally {
    run.polling = false;
  }
}

// ---------- lifecycle ----------
/** Older task fields folded into the generic ones for the integrations known now (migrate.ts); saved when any changed. */
function migrateTasks() {
  const known = integrations().map((i) => ({ id: i.id, jobRe: i.jobRe }));
  let any = false;
  for (const t of db.tasks) if (migrateIntegrationFields(t, known)) any = true;
  if (any) persist("tasks");
}

/** Brings one integration in line with its gate: off = stopped and its waiters told; on = detected, then connected. */
async function recheck(id: string, forceDetect = false) {
  const i = getIntegration(id);
  if (!i) return;
  const run = runOf(id);
  if (!eligible(i)) {
    if (run.retry) { clearTimeout(run.retry); run.retry = null; }
    setConn(id, "off");
    tellDown(id);
    return;
  }
  if (forceDetect || !detectedOf(id) || Date.now() - run.detectedAt > DETECT_MS) await detectNow(i);
  if (!isOn(i)) {
    if (run.retry) { clearTimeout(run.retry); run.retry = null; }
    setConn(id, "off");
    tellDown(id);
    return;
  }
  if (connOf(id).state === "off") void connect(id);
}

const recheckAll = (forceDetect = false) => Promise.all(integrations().map((i) => recheck(i.id, forceDetect).catch(() => {})));

/** Reads every integration.json again: new ids migrate older task fields, every one is checked again (a new detect). */
export async function rescan() {
  scan();
  migrateTasks();
  for (const id of runs.keys()) if (!getIntegration(id)) { const r = runs.get(id)!; if (r.retry) clearTimeout(r.retry); runs.delete(id); }
  await recheckAll(true);
  return infoList();
}

let sig = "";
/**
 * Boot (index.ts): scan, migrate, detect and connect what is on; a rescan when a manifest or guide changes (checked once a
 * minute), a detect every 10 minutes, open jobs read every poll.jobSeconds, a recheck when the tools or the guard change.
 */
export function startIntegrations() {
  scan();
  sig = signature();
  migrateTasks();
  onGuardOrCapsChanged(() => setImmediate(() => { void recheckAll(); changed(); }));
  setInterval(() => {
    const next = signature();
    if (next !== sig) { sig = next; void rescan(); } else void recheckAll();
  }, 60_000).unref();
  setInterval(() => {
    for (const i of activeIntegrations()) {
      const every = TEST_POLL_MS || pollOf(i.manifest).jobSeconds * 1000;
      if (Date.now() - runOf(i.id).lastPoll >= every) void pollJobs(i.id).catch(() => {});
    }
  }, TEST_POLL_MS || 5_000).unref();
  void recheckAll(true);
}

/** A boot's waits: does this integration wait (an <id>:<job> entry) survive? Its integration is on here. */
export const waitsLive = (a: string) => { const w = splitAwait(a); return !!w && !!live(w.id); };

// ---------- REST (shared/types.ts) ----------
export const integrationRoutes = Router();
integrationRoutes.get("/integrations", (_req, res) => { res.json(infoList()); });
integrationRoutes.post("/integrations/rescan", async (_req, res) => { sig = signature(); res.json(await rescan()); });
integrationRoutes.post("/integrations/:id/connect", async (req, res) => {
  const i = getIntegration(req.params.id);
  if (!i) return void res.status(404).json({ error: "No such integration" });
  if (eligible(i) && !isOn(i)) await recheck(i.id, true);
  res.json(await refresh(i.id, 30_000));
});
integrationRoutes.patch("/integrations/:id", async (req, res) => {
  const i = getIntegration(req.params.id);
  if (!i) return void res.status(404).json({ error: "No such integration" });
  if (typeof req.body?.enabled !== "boolean") return void res.status(400).json({ error: "enabled must be true or false" });
  setEnabled(i.id, req.body.enabled);
  await recheck(i.id, req.body.enabled);
  res.json(info(i));
});
integrationRoutes.get("/integrations/:id/icon", (req, res) => {
  const i = getIntegration(req.params.id);
  const file = i && iconOf(i.dir, i.manifest.icon);
  if (!file) return void res.status(404).json({ error: "No icon" });
  res.type(/\.webp$/i.test(file) ? "image/webp" : "image/png").set("Cache-Control", "no-cache").send(fs.readFileSync(file));
});

/** For the start check's log rows: "<name> ready (line) · checked hh:mm". */
export const stateLine = (s: IntegrationInfo) =>
  `${s.name}: ${s.on ? s.state : "off"}${s.line ? ` (${s.line})` : ""}${s.checkedAt ? `, checked ${hhmm(s.checkedAt)}` : ""}`;
