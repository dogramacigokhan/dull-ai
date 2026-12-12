// The job model and its words (pure): an adapter's job view as a patch on a FleetJob, when a change wakes the coordinator
// and what it hears, how events route to the task that sent a job, and the start check. runner.ts acts on these.
import type { FleetFull, FleetJob, FleetStep, IntegrationInfo, Task } from "../../../shared/types.ts";
import { splitAwait } from "./manifest.ts";
import { clip, hhmm, oneLine } from "../util.ts";

/** What texts name an integration by: its name, and its tools' prefix ("<prefix>_status"). */
export interface Label { id: string; name: string; prefix: string }

/** What one read of a job says; owner null = nobody holds it. Authoritative for what it holds. */
export interface JobPatch {
  id: string;
  title?: string;
  state?: string;
  owner?: string | null;
  repo?: string;
  /** null = the view gave none: the send's work branch stays. */
  branch?: string | null;
  steps?: FleetStep[];
  /** null = the view gave none: clear the old one, unless the job is final. */
  line?: string | null;
  /** The view's verdict (then also its line): not kept on the job, only compared (changeText). */
  verdict?: string;
  /** The view's `waiting` reason (its line while it waits, without a verdict): only compared (changeText). */
  waiting?: string;
  url?: string;
  result?: string;
  links?: string[];
}

export interface ViewMessage { id: string; from: string; at?: string; body: string }

const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
const MAX_LINKS = 8;
const HTTPS = /^https:\/\/\S+$/;
const URL_IN_TEXT = /https:\/\/[^\s<>"'`]+/g;

export const isFinal = (state: string) => state === "done" || state.startsWith("drop");

/** The https URLs in a text, each without trailing punctuation or markdown ("**", ")", ".", ";", "]"…). */
export function urlsIn(text: string): string[] {
  return [...text.matchAll(URL_IN_TEXT)].map((m) => m[0].replace(/[).,\]*;:!?'">]+$/, "")).filter((u) => HTTPS.test(u));
}

/** A view's links, unique, at most 8: its `links` (strings, or objects with a url), its `prs`, the https URLs in the result. */
export function viewLinks(o: Record<string, unknown>, result: string | undefined): string[] {
  const list = (v: unknown) => (Array.isArray(v)
    ? v.map((l) => str(typeof l === "string" ? l : l && typeof l === "object" ? (l as Record<string, unknown>).url : undefined)) : []);
  const all = [...list(o.links), ...list(o.prs), ...urlsIn(result ?? "")].filter((u): u is string => !!u && HTTPS.test(u));
  return [...new Set(all)].slice(0, MAX_LINKS);
}

/** An adapter's job view as a patch; id = the job asked for (the view must be that one). null = not a view of it. */
export function parseJobView(raw: unknown, id: string): JobPatch | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  if ((str(o.id) ?? id) !== id) return null;
  const p: JobPatch = { id };
  const title = str(o.title), state = str(o.state), repo = str(o.repo), url = str(o.url);
  if (title) p.title = title;
  if (state) p.state = state;
  if ("owner" in o) p.owner = str(o.owner) ?? null;
  if (repo) p.repo = repo;
  if ("branch" in o) p.branch = str(o.branch) ?? null;
  if (url && HTTPS.test(url)) p.url = url;
  if (Array.isArray(o.steps))
    p.steps = o.steps.flatMap((s): FleetStep[] => {
      const label = str(s?.label), status = str(s?.status), line = str(s?.line);
      return label && status ? [{ label, status, ...(line ? { line } : {}) }] : [];
    });
  const waiting = str(o.waiting) ?? (o.waiting && typeof o.waiting === "object" ? str((o.waiting as Record<string, unknown>).why) : undefined);
  const verdict = str(o.verdict);
  if (verdict) p.verdict = verdict;
  if (waiting) p.waiting = waiting;
  const result = str(o.result);
  const links = viewLinks(o, result);
  if (result) p.result = result;
  if (links.length) p.links = links;
  p.line = verdict ?? (state === "waiting" ? waiting : undefined) ?? (state && isFinal(state) ? result : undefined)
    ?? p.steps?.findLast((s) => s.line)?.line ?? null;
  return p;
}

/** The messages a job view holds (`messages`): an id, a body and a sender each, in the view's order. */
export function viewMessages(raw: unknown): ViewMessage[] {
  const list = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>).messages : undefined;
  if (!Array.isArray(list)) return [];
  return list.flatMap((e): ViewMessage[] => {
    if (!e || typeof e !== "object") return [];
    const o = e as Record<string, unknown>;
    const id = str(o.id) ?? "", body = str(o.body) ?? "", from = str(o.from) ?? "unknown";
    const at = typeof o.at === "string" && Number.isFinite(Date.parse(o.at)) ? o.at : undefined;
    return id && body ? [{ id: clip(id, 80), from, ...(at ? { at } : {}), body }] : [];
  });
}

const sameJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** The job with the patch applied (a new object), or the same job when nothing changed. */
export function applyPatch(job: FleetJob, p: JobPatch, at: string): FleetJob {
  if (p.id !== job.id) return job;
  const next: FleetJob = { ...job };
  if (p.title) next.title = p.title;
  if (p.state) next.state = p.state;
  if (p.owner === null) delete next.owner;
  else if (p.owner) next.owner = p.owner;
  if (p.repo) next.repo = p.repo;
  if (p.branch) next.branch = p.branch;
  if (p.steps) next.steps = p.steps;
  if (p.line) next.line = p.line;
  else if (p.line === null && !isFinal(next.state)) delete next.line;
  if (p.url) next.url = p.url;
  if (p.result) next.result = p.result;
  if (p.links?.length) next.links = p.links;
  return sameJson(job, next) ? job : { ...next, seenAt: at };
}

// ---------- waking ----------
/** A task its jobs' news may wake: started, not over for good and not paused by the owner (a task in review wakes too). */
export const wakes = (t: Pick<Task, "status" | "pausedFor">) =>
  !(["draft", "done", "failed", "stopped"] as Task["status"][]).includes(t.status) && !(t.status === "paused" && t.pausedFor === "owner");

/** A job of a task by integration and id. */
export const jobIn = (t: Pick<Task, "fleet"> | undefined, integration: string, id: string) =>
  t?.fleet?.find((j) => j.id === id && j.integration === integration);

/** The task that sent job `id` of the integration. */
export const jobOwner = <T extends Pick<Task, "fleet">>(tasks: readonly T[], integration: string, id: string): T | undefined =>
  tasks.find((t) => !!jobIn(t, integration, id));

export interface AdapterEvent { jobId?: string; messageId?: string; text: string }
export interface RoutedEvents { taskId: string; lines: { job: string; text: string; messageId?: string }[] }

/** An `events` answer's events (text required, the rest optional strings); junk dropped. */
export function parseEvents(out: Record<string, unknown>): AdapterEvent[] {
  if (!Array.isArray(out.events)) return [];
  return out.events.flatMap((e): AdapterEvent[] => {
    if (!e || typeof e !== "object") return [];
    const o = e as Record<string, unknown>;
    const text = str(o.text), jobId = str(o.jobId), messageId = str(o.messageId);
    return text ? [{ text, ...(jobId ? { jobId } : {}), ...(messageId ? { messageId } : {}) }] : [];
  });
}

/**
 * The job an event is about: its `jobId` when a task sent that job, else the first job id in its text (`scan`: the
 * manifest's jobId pattern, global) that a task sent ("t-128: t-14 done" reaches t-14's task); undefined = nobody's.
 */
export function eventJob(e: AdapterEvent, tasks: readonly Pick<Task, "fleet">[], integration: string, scan?: RegExp): string | undefined {
  if (e.jobId && jobOwner(tasks, integration, e.jobId)) return e.jobId;
  if (!scan) return undefined;
  for (const m of e.text.matchAll(new RegExp(scan.source, "g")))
    for (const id of new Set([m[0], m[0].replace(/\.+$/, "")])) if (id && jobOwner(tasks, integration, id)) return id;
  return undefined;
}

/**
 * Events by task: one about a job (eventJob) goes to the task that sent it when that task may be woken; the rest (no job,
 * nobody's job, a finished task) stay unrouted.
 */
export function routeEvents(events: readonly AdapterEvent[], tasks: readonly Task[], integration: string, scan?: RegExp):
  { routed: RoutedEvents[]; unrouted: string[] } {
  const routed = new Map<string, RoutedEvents>();
  const unrouted: string[] = [];
  for (const e of events) {
    const job = eventJob(e, tasks, integration, scan);
    const t = job ? jobOwner(tasks, integration, job) : undefined;
    if (!job || !t || !wakes(t)) { unrouted.push(e.jobId && !e.text.includes(e.jobId) ? `${e.jobId}: ${e.text}` : e.text); continue; }
    const r = routed.get(t.id) ?? { taskId: t.id, lines: [] };
    r.lines.push({ job, text: e.text, ...(e.messageId ? { messageId: e.messageId } : {}) });
    routed.set(t.id, r);
  }
  return { routed: [...routed.values()], unrouted };
}

/** A task's routed lines split: `heard` = a message its job's coordinator already got, `fresh` = the rest. */
export function splitHeard(t: Pick<Task, "fleet">, integration: string, r: RoutedEvents): { fresh: RoutedEvents["lines"]; heard: RoutedEvents["lines"] } {
  const fresh: RoutedEvents["lines"] = [], heard: RoutedEvents["lines"] = [];
  for (const l of r.lines) (l.messageId && jobIn(t, integration, l.job)?.heard?.includes(l.messageId) ? heard : fresh).push(l);
  return { fresh, heard };
}

const LINE_MAX = 1500;
const DETAIL_TAIL = /(?:^|\s+)Detail: (https:\/\/\S+)\s*$/;

/** A line clipped to `max`; one that ends with `Detail: <https url>` keeps that tail: its head clipped, then ` … Detail: <url>`. */
export function clipLine(line: string, max = LINE_MAX): string {
  if (line.length <= max) return line;
  const m = line.match(DETAIL_TAIL);
  if (!m) return clip(line, max);
  const tail = ` … Detail: ${m[1]}`;
  const room = max - tail.length;
  return room < 1 ? clip(line, max) : line.slice(0, m.index).slice(0, room).trimEnd() + tail;
}

export const jobLabel = (l: Label, job: Pick<FleetJob, "title"> | undefined, id: string) =>
  `${l.name} ${id}${job?.title ? ` "${clip(oneLine(job.title), 80)}"` : ""}`;

/** What the coordinator gets for its routed events: one `[Dull] <name> j-4 "<title>": <text>` per event. */
export function eventsText(l: Label, t: Pick<Task, "fleet">, r: RoutedEvents): string {
  return r.lines.map((e) => `[Dull] ${jobLabel(l, jobIn(t, l.id, e.job), e.job)}: ${clipLine(e.text)}`).join("\n");
}

/** A done job's branch on GitHub as Dull checked it at the job's end (FleetJob.origin). */
export function originText(o: NonNullable<FleetJob["origin"]>): string {
  if (o.error) return `couldn't check branch ${o.branch} on origin: ${o.error}`;
  return o.sha ? `branch ${o.branch} is on origin at ${o.sha.slice(0, 11)} (Dull checked)` : `branch ${o.branch} is not on origin (Dull checked)`;
}

const plural = (n: number, word: string) => `${word}${n === 1 ? "" : "s"}`;

/** The done wake's line about the saved full result: what it holds and its path, then each file it couldn't read and why. */
export function fullSummary(full: FleetFull): string {
  const parts = [
    "done result",
    full.messages.length && `${plural(full.messages.length, "message")} ${full.messages.join(", ")}`,
    full.files.length && `${full.files.length} linked ${plural(full.files.length, "file")}`,
  ].filter(Boolean);
  return [`Full result (${parts.join(", ")}): ${full.path}`, ...(full.unread ?? []).map((u) => `Couldn't read ${u.path}: ${u.why}`)].join(" · ");
}

/**
 * A job's news: `[Dull] <name> j-4 "<title>": <state> · <line> · <branch> · <url>`. A final job with `origin` gets its
 * branch on origin right after the state; with a result or links, the result's start (300) and its first link; with its
 * full result saved, what that holds and its path, then that <prefix>_status { id } prints it.
 */
export function newsText(l: Label, job: FleetJob, branch?: string): string {
  const final = isFinal(job.state);
  const origin = final && job.origin ? originText(job.origin) : undefined;
  const result = final && job.result ? clip(oneLine(job.result), 300) : undefined;
  const line = job.line && !(result && job.line === job.result) ? clip(oneLine(job.line), 400) : undefined;
  const link = final ? job.links?.find((u) => u !== job.url) : undefined;
  const full = final && job.full ? fullSummary(job.full) : undefined;
  const hint = full ? `${l.prefix}_status { id: "${job.id}" } prints it.`
    : final && (job.result || job.links?.length) ? `${l.prefix}_status { id: "${job.id}" } gives the full result and links.` : undefined;
  const parts = [job.state, origin, line, origin ? undefined : branch, job.url, result, link, full, hint].filter(Boolean);
  return `[Dull] ${jobLabel(l, job, job.id)}: ${parts.join(" · ")}`;
}

/**
 * The coordinator's line when a job's state or verdict changed, a job still waiting got a new reason or a link appeared;
 * null = saved without a wake (step lines, holder, branch). A task in review wakes only when a job ends (endsNow).
 */
export function changeText(l: Label, t: Pick<Task, "status">, before: FleetJob, after: FleetJob, verdict?: string, why?: string): string | null {
  if (!wakes(t)) return null;
  const news = endsNow(before, after) || (t.status !== "review" && (before.state !== after.state ||
    (!!verdict && verdict !== before.line) || (!!after.url && after.url !== before.url) ||
    (after.state === "waiting" && !!why && why !== before.line)));
  if (!news) return null;
  return newsText(l, after, after.branch && after.branch !== before.branch ? `branch ${after.branch}` : undefined);
}

/** A read ends the job: final now and open before, or final before with `watch` and now another final state or a new result. */
export function endsNow(before: Pick<FleetJob, "state" | "result" | "watch">, next: Pick<FleetJob, "state" | "result">): boolean {
  if (!isFinal(next.state)) return false;
  if (!isFinal(before.state)) return true;
  return !!before.watch && (next.state !== before.state || (!!next.result && next.result !== before.result));
}

/** A job as a read saves it: its `watch` goes once it is open again or the read ended it. */
export function trimWatch(job: FleetJob, ends: boolean): FleetJob {
  if (!job.watch || (isFinal(job.state) && !ends)) return job;
  const { watch: _, ...rest } = job;
  return rest;
}

/** What a task waiting on an integration's jobs hears when it is down (a connect failed) or off. */
export function downText(l: Label, s: Pick<IntegrationInfo, "state" | "line">): string {
  return `[Dull] ${l.name} is ${s.state}${s.line ? `: ${s.line}` : ""}. Your jobs keep running there; check with ${l.prefix}_status, ` +
    "and tell the owner if it stays down.";
}

const DOWN_EVERY_MS = 6 * 3600_000;
/** A task hears an integration is down at most once per 6 hours (`last` = when it last did, ISO). */
export const downDue = (last: string | undefined, at: number) => !last || !(at - Date.parse(last) < DOWN_EVERY_MS);

/** The waits among `waits` on an integration job nothing will wake: not among the task's jobs, or final without `watch`. */
export function staleFleetWaits(waits: readonly string[], fleet: readonly Pick<FleetJob, "id" | "integration" | "state" | "watch">[] | undefined): string[] {
  return waits.filter((a) => {
    const w = splitAwait(a);
    if (!w) return false;
    const job = fleet?.find((j) => j.id === w.job && j.integration === w.id);
    return !job || (isFinal(job.state) && !job.watch);
  });
}

/** The tasks waiting on one of their jobs of that integration (<id>_wait; `awaited` = a task's coordinator's asks) that news may wake. */
export const fleetWaiters = <T extends Pick<Task, "id" | "status">>(tasks: readonly T[], awaited: (taskId: string) => string[], integration: string) =>
  tasks.filter((t) => wakes(t) && awaited(t.id).some((a) => splitAwait(a)?.id === integration));

// ---------- task start check (agent.ts openFirst) ----------
/**
 * An integration when a task's first session opens: the fact for the coordinator's brief and the line for its first message.
 * Blocked (not ready): the owner is asked before the plan, and pieces stay local with category "runner refused".
 */
export function startCheck(l: Label, s: Pick<IntegrationInfo, "state" | "line" | "on">, at: string): { fact: string; line: string } {
  const checked = `checked ${hhmm(at)}`;
  if (s.on && s.state === "ready") return {
    fact: `${l.name}: ready${s.line ? ` (${s.line})` : ""} (${checked}) → ${l.prefix}_send`,
    line: `[Dull] ${l.name}: ready${s.line ? ` (${s.line})` : ""} (${checked}). Plan each piece "${l.name} or local" and send the ` +
      `${l.name} pieces with mcp__dull__${l.prefix}_send.`,
  };
  const why = `${s.on ? s.state : "off"}${s.line ? `: ${s.line}` : ""}`;
  return {
    fact: `${l.name} BLOCKED: ${why} (${checked})`,
    line: `[Dull] ${l.name} BLOCKED: ${why} (${checked}). Before you plan, ask the owner with AskUserQuestion (wait for ` +
      `${l.name}, or go on without it). While it is blocked, pieces stay local with category "runner refused"` +
      " (in your usage report, if it asks for one).",
  };
}

/** The brief's facts with that integration's start-check fact in place of an earlier one. */
export const withCheckFact = (facts: string[], fact: string, name: string) =>
  [...facts.filter((f) => !f.startsWith(`${name}: `) && !f.startsWith(`${name} BLOCKED: `)), fact];

// ---------- <prefix>_status ----------
const RETURNS_WORD: Record<string, string> = { result: "a result", commits: "commits", branch: "a branch", "draft-pr": "a draft PR" };
export const returnsWord = (r: string) => RETURNS_WORD[r] ?? r;

/** A send field's value in a line: lists joined with ",", objects as JSON, clipped. */
const fieldText = (v: unknown) => clip(Array.isArray(v) ? v.map(String).join(",") : typeof v === "object" && v ? JSON.stringify(v) : String(v), 80);

/** One job for <prefix>_status: id, title, state and holder, where it works, its branch on origin, its latest line, its last steps. */
export function jobText(j: FleetJob): string {
  const where = [
    j.repo && `repo ${j.repo}`,
    j.branch && `branch ${j.branch}${j.base ? ` off ${j.base}` : ""}`,
    j.returns && `returns ${returnsWord(j.returns)}`,
    ...Object.entries(j.fields ?? {}).map(([k, v]) => `${k} ${fieldText(v)}`),
  ].filter(Boolean);
  const steps = j.steps?.slice(-4).map((s) => `${s.label} ${s.status}`).join(" · ");
  return [
    `- ${j.id} "${clip(oneLine(j.title), 100)}": ${j.state}${j.owner ? ` by ${j.owner}` : ""}${where.length ? ` · ${where.join(" · ")}` : ""}`,
    j.origin && `  origin: ${originText(j.origin)}`,
    j.line && `  ${clip(oneLine(j.line), 400)}`,
    steps && `  steps: ${steps}`,
    j.url && `  ${j.url}`,
    ...(j.links?.slice(0, 3).map((u) => `  ${u}`) ?? []),
    j.full && `  full result: ${j.full.path}`,
  ].filter(Boolean).join("\n");
}

const RESULT_MAX = 4000;
const FULL_MAX = 12_000;

/**
 * <prefix>_status { id }'s part after jobText: the saved full result (`fullText`, the file's text; null = unreadable) when
 * it fits, else its path and the done result; the files it couldn't read, the links one per line, the branch.
 */
export function jobDetail(j: FleetJob, fullText: string | null = null): string {
  const links = j.links ?? [];
  const result = j.result ? `Result:\n${clip(j.result, RESULT_MAX)}` : `Result: ${isFinal(j.state) ? "none given" : `none yet (${j.state})`}`;
  const full = !j.full ? [result]
    : fullText !== null && fullText.length <= FULL_MAX ? [`Full result (saved at ${j.full.path}):\n${fullText}`]
    : [`Full result: ${j.full.chars} chars saved at ${j.full.path}: Read it.`, result];
  return [
    ...full,
    ...(j.full?.unread ?? []).map((u) => `Couldn't read ${u.path}: ${u.why}`),
    links.length ? `Links:\n${links.map((u) => `- ${u}`).join("\n")}` : "Links: none",
    j.branch && `Branch: ${j.branch}${j.base ? ` off ${j.base}` : ""}`,
  ].filter(Boolean).join("\n");
}

/**
 * The job a coordinator names among `jobs`: the same id (any case), else the one job whose id ends in "-<given>" or
 * "_<given>" (an agent writing "14" for "t-14"). Pure.
 */
export function findJob<T extends Pick<FleetJob, "id">>(jobs: readonly T[], given: string): T | undefined {
  const g = given.trim();
  if (!g) return undefined;
  const same = jobs.find((j) => j.id.toLowerCase() === g.toLowerCase());
  if (same) return same;
  const tail = jobs.filter((j) => j.id.length > g.length && j.id.endsWith(g) && /[-_]/.test(j.id[j.id.length - g.length - 1]));
  return tail.length === 1 ? tail[0] : undefined;
}
