// Briefs = each agent's diary (data/briefs/<agentId>.md): Goal & plan, Now, Done, Remaining, Decisions, Important facts,
// Open questions. The agent keeps it current with mcp__dull__update_brief (every milestone, every plan or decision
// change); the server refreshes Now at every milestone report. A woken agent reads it plus a compact snapshot of the
// current state (wakeNote); a fresh session after a context reset continues from it alone (continuationNote).
import fs from "node:fs";
import path from "node:path";
import { tool } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import type { Brief, MilestoneReport, PendingRequest, Project, Question, Task, TaskEvent, TaskEventEnvelope } from "../../shared/types.ts";
import { isScriptOnly } from "../../shared/params.ts";
import { taskRef } from "../../shared/taskRef.ts";
import { autoStartAt } from "../../shared/dullProject.ts";
import { DATA_DIR } from "./store.ts";
import { isSelfProject } from "./seed.ts";
import { broadcast } from "./bus.ts";
import { clip, fileSafe, hhmm, now, oneLine } from "./util.ts";
import { currentStepText, stepStateLines, stepTitle } from "./steps.ts";
import { taskFilesSection } from "./uploads.ts";
import { waitingSection, type OwnerMsg } from "./ownerReplies.ts";

export interface BriefSections {
  goal: string[]; now: string[]; done: string[]; remaining: string[]; decisions: string[]; facts: string[]; openQuestions: string[];
}
type Key = keyof BriefSections;
/** File order. */
const KEYS: Key[] = ["goal", "now", "done", "remaining", "decisions", "facts", "openQuestions"];
const HEAD: Record<Key, string> = {
  goal: "Goal & plan", now: "Now", done: "Done", remaining: "Remaining", decisions: "Decisions", facts: "Important facts", openQuestions: "Open questions",
};
/** Older or looser headings that still parse (lower case). */
const ALIAS: Record<string, Key> = {
  "recent decisions": "decisions", goal: "goal", plan: "goal", "goal and plan": "goal", "important facts / gotchas": "facts",
  "important facts and gotchas": "facts", gotchas: "facts", facts: "facts", "to do": "remaining", todo: "remaining",
};
/**
 * Caps: items per section (Done and Decisions keep the newest = last), characters per item, characters in total
 * (≈1.5k tokens: enough for a fresh session to continue, still compact).
 */
export const BRIEF_LIMITS = { goal: 8, now: 5, done: 20, remaining: 15, decisions: 15, facts: 15, openQuestions: 8, line: 240, total: 6000 };
const KEEP_LAST: Key[] = ["done", "decisions"];
/** Over the total: drop the oldest Done, then the oldest Decisions, the oldest facts, then the ends of the rest. */
const TRIM: [Key, "first" | "last"][] = [
  ["done", "first"], ["decisions", "first"], ["facts", "first"], ["remaining", "last"], ["openQuestions", "last"], ["goal", "last"],
];

const emptySections = (): BriefSections => ({ goal: [], now: [], done: [], remaining: [], decisions: [], facts: [], openQuestions: [] });

// ---------- pure ----------
/** Markdown -> sections (bullets under the known headings; anything else is ignored). */
export function parseBrief(text: string): BriefSections {
  const s = emptySections();
  let cur: Key | null = null;
  for (const raw of text.split(/\r?\n/)) {
    const h = /^#{1,6}\s+(.+?)\s*$/.exec(raw);
    if (h) {
      const name = h[1].toLowerCase();
      cur = KEYS.find((k) => HEAD[k].toLowerCase() === name) ?? ALIAS[name] ?? null;
      continue;
    }
    const b = /^\s*[-*]\s+(.*\S)\s*$/.exec(raw);
    if (cur && b) s[cur].push(b[1]);
  }
  return s;
}

export function renderBrief(s: BriefSections): string {
  return KEYS.filter((k) => s[k]?.length).map((k) => `## ${HEAD[k]}\n${s[k].map((x) => `- ${x}`).join("\n")}`).join("\n\n");
}

/** Sections cut to the limits: one line per item, items per section, then the total (TRIM order). */
export function capBrief(s: Partial<BriefSections>): BriefSections {
  const out = emptySections();
  for (const k of KEYS) {
    const ys = (s[k] ?? []).map((x) => clip(oneLine(String(x ?? "")), BRIEF_LIMITS.line)).filter(Boolean);
    out[k] = KEEP_LAST.includes(k) ? ys.slice(-BRIEF_LIMITS[k]) : ys.slice(0, BRIEF_LIMITS[k]);
  }
  while (renderBrief(out).length > BRIEF_LIMITS.total) {
    const next = TRIM.find(([k]) => out[k].length);
    if (next) { if (next[1] === "first") out[next[0]].shift(); else out[next[0]].pop(); }
    else if (out.now.length > 1) out.now.pop();
    else break;
  }
  return out;
}

/** Given sections replace the old ones; omitted (undefined) sections stay. */
export const mergeBrief = (prev: BriefSections, patch: Partial<BriefSections>): BriefSections =>
  capBrief(Object.fromEntries(KEYS.map((k) => [k, patch[k] ?? prev[k]])) as unknown as BriefSections);

export { hhmm }; // moved to util.ts (pure modules use it too)

/** The Now section after a milestone report: the step and its status, the bullets, the ETA. */
export function nowFromReport(t: Task, r: MilestoneReport): string[] {
  const step = r.stepId === "task" ? "Whole task" : `Step "${stepTitle(t, r.stepId) ?? r.stepId}"`;
  return [`${step}: ${r.status} (${hhmm(r.at)})`, ...r.bullets, ...(r.etaAt ? [`ETA ${hhmm(r.etaAt)}`] : [])];
}

/**
 * Compact current state for a woken agent: one line per task (status, step, ETA or when a draft starts by itself, what
 * waits on the owner).
 */
export function stateSnapshot(tasks: Task[], projects: Project[], max = 30): string {
  const order = (t: Task) => (["waiting", "running", "queued", "paused", "review", "stopped", "failed", "draft", "done"].indexOf(t.status) + 1) || 10;
  const lines = [...tasks].sort((a, b) => order(a) - order(b) || b.updatedAt.localeCompare(a.updatedAt)).slice(0, max).map((t) => {
    const p = projects.find((x) => x.id === t.projectId);
    const project = p?.name ?? (t.folder ? `no project, in ${t.folder}` : "no project");
    const step = currentStepText(t);
    const autoAt = autoStartAt(t, !!p && isSelfProject(p));
    const eta = t.etaAt && (t.status === "running" || t.status === "waiting") ? ` · ETA ${hhmm(t.etaAt)}`
      : autoAt !== null ? ` · starts by itself at ${hhmm(new Date(autoAt).toISOString())}` : "";
    const asks = t.pending.map((p) => `${p.kind} "${clip(oneLine(p.summary || p.title), 80)}"`);
    const status = `${t.status}${t.pausedFor === "restart" ? " for the server restart" : t.pausedFor === "owner" ? " by the owner" : ""}${isScriptOnly(t) ? " · a build: scripts only, no agent" : ""}`;
    return `- "${t.title}" (${taskRef(t.num)}, ${t.id}) · ${project} · ${status}${step}${eta}${asks.length ? ` · waiting on the owner: ${asks.join("; ")}` : ""}`;
  });
  return lines.length ? lines.join("\n") : "(no tasks)";
}

const BUSY: Task["status"][] = ["running", "waiting", "queued", "paused"];
const OTHERS_MAX = 6;

/**
 * A woken coordinator's heads-up (design §8): the other tasks of its project (without one: of its folder) that are running,
 * waiting, queued or paused, at most 6, busiest first; "" when there are none. Pure.
 */
export function otherTasksNote(t: Pick<Task, "id" | "projectId" | "folder">, tasks: Task[]): string {
  const same = (x: Task) => (t.projectId ? x.projectId === t.projectId : !x.projectId && !!t.folder && x.folder === t.folder);
  const others = tasks.filter((x) => x.id !== t.id && BUSY.includes(x.status) && same(x))
    .sort((a, b) => BUSY.indexOf(a.status) - BUSY.indexOf(b.status) || b.updatedAt.localeCompare(a.updatedAt));
  if (!others.length) return "";
  const more = others.length > OTHERS_MAX ? [`- and ${others.length - OTHERS_MAX} more`] : [];
  return [
    `## Other running tasks in this ${t.projectId ? "project" : "folder"}`,
    "They may share files, branches, ports or devices with you: check before you change shared state.",
    ...others.slice(0, OTHERS_MAX).map((x) => `- ${taskRef(x.num)} "${clip(oneLine(x.title), 80)}" (${x.id}) · ${x.status}`),
    ...more,
  ].join("\n");
}

// ---------- files + SSE ----------
const BRIEFS_DIR = path.join(DATA_DIR, "briefs");
const briefFile = (agentId: string) => path.join(BRIEFS_DIR, `${fileSafe(agentId)}.md`);

/** The stored brief; text "" and updatedAt "" when there is none yet. */
export function readBrief(agentId: string): Brief {
  try {
    const f = briefFile(agentId);
    return { agentId, text: fs.readFileSync(f, "utf8"), updatedAt: fs.statSync(f).mtime.toISOString() };
  } catch { return { agentId, text: "", updatedAt: "" }; }
}

/** Merge sections into an agent's brief (capped), write it and emit `brief`. */
export function updateBrief(agentId: string, patch: Partial<BriefSections>): Brief {
  const text = renderBrief(mergeBrief(parseBrief(readBrief(agentId).text), patch));
  fs.mkdirSync(BRIEFS_DIR, { recursive: true });
  const f = briefFile(agentId);
  fs.writeFileSync(f + ".tmp", text);
  fs.renameSync(f + ".tmp", f);
  const b: Brief = { agentId, text, updatedAt: now() };
  broadcast("brief", b);
  return b;
}

/**
 * The server's own edit of a brief's text (a migration maps its paths to the new computer): written with the file's old
 * modification time, so it doesn't count as the agent's update (briefUpdatedSince), and emits `brief`. False = no brief,
 * or nothing changed.
 */
export function rewriteBrief(agentId: string, fn: (text: string) => string): boolean {
  const f = briefFile(agentId);
  let text: string;
  let st: fs.Stats;
  try { text = fs.readFileSync(f, "utf8"); st = fs.statSync(f); } catch { return false; }
  const next = fn(text);
  if (next === text) return false;
  fs.writeFileSync(f + ".tmp", next);
  fs.renameSync(f + ".tmp", f);
  fs.utimesSync(f, st.atime, st.mtime);
  broadcast("brief", { agentId, text: next, updatedAt: st.mtime.toISOString() } satisfies Brief);
  return true;
}

/** The server's own touch at each milestone: Now follows the latest report (no model call). */
export function touchBriefFromReport(agentId: string, t: Task, r: MilestoneReport) {
  try { updateBrief(agentId, { now: nowFromReport(t, r) }); } catch (e: any) { console.error(`brief ${agentId}:`, e.message); }
}

/** System prompt lines on keeping the brief = the diary (coordinators and the Dull agent). */
export const BRIEF_RULE =
  "- Your brief is your diary (mcp__dull__update_brief): one-line bullets in Goal & plan, Now, Done, Remaining, Decisions, " +
  "Important facts (gotchas, paths, commands, ids that matter) and Open questions. Passing a section replaces it; omitted sections stay. " +
  "Keep it current: update it at every milestone and whenever the plan or a decision changes. It is what a fresh session continues " +
  "from (after a context reset or a long sleep), so it must be enough to carry on without this conversation. The app refreshes Now " +
  "at each milestone report.";

/**
 * A woken agent's catch-up, sent as a hidden prefix of the message that wakes it (not in the system prompt: a resumed
 * session keeps its original system prompt and ignores a new append; verified 2026-11-13).
 */
export function wakeNote(agentId: string, snapshot: string, message: string): string {
  const brief = readBrief(agentId).text.trim();
  return [
    "[Dull] You just woke up: your session was closed and this message resumed it. Read your brief and the current " +
    "state below before answering; they are newer than your memory of this conversation.",
    `## Your brief\n${brief || "(empty)"}`,
    `## Current state (${hhmm(now())})\n${snapshot}`,
    "---",
    message,
  ].join("\n\n");
}

const RESET_LEAD =
  "[Dull] You are continuing after a context reset: your previous session was closed to keep the context small and " +
  "this is a fresh session. Your diary (brief) and the state below are what you know now; continue from them (re-read files " +
  "before you edit them). Keep the diary current as you go.";

const pendingLine = (p: PendingRequest) => `- ${p.kind}: ${p.title}${p.summary ? ` (${clip(oneLine(p.summary), 160)})` : ""}`;

/** Recent chat in a fresh session's note: the last `rows` rows, each clipped to `row`, the section at most `total` long. */
export const CHAT_LIMITS = { rows: 14, row: 400, total: 5000 };
type Resolved = Extract<TaskEvent, { kind: "request_resolved" }>;
const ownRow = (agentId: string | undefined) => !agentId?.startsWith("sub:");
const chatText = (s: string, n: number) => clip(oneLine(s), n);

/** The owner's answer to a question card, one line: their own words, else each question's pick (and note). */
function answerText(e: Resolved, qs: readonly Question[]): string {
  const a = e.answer;
  if (!a) return e.note ?? "";
  if (a.response) return a.response;
  return qs.map((q) => {
    const note = a.annotations?.[q.question]?.notes;
    return [a.answers[q.question], note && `note: ${note}`].filter(Boolean).join(" · ");
  }).filter(Boolean).join("; ");
}

/**
 * What the coordinator's chat showed (d-0089), from the task's log, oldest first: the owner's messages (not the ones a
 * user_withdrawn row took back), the coordinator's own text and its question cards with the owner's answer. Sub-agent
 * rows, tool-call text and the server's "[Dull] …" lines are left out. The last CHAT_LIMITS.rows rows, clipped; the
 * oldest go first when the whole is too long.
 */
export function recentChat(events: readonly Pick<TaskEventEnvelope, "seq" | "at" | "event">[]): string[] {
  const gone = new Set<number>();
  const answers = new Map<string, Resolved>();
  for (const { event: e } of events) {
    if (e.kind === "user_withdrawn") gone.add(e.seq);
    else if (e.kind === "request_resolved" && e.decision === "answered") answers.set(e.requestId, e);
  }
  const rows: string[] = [];
  const { row: max } = CHAT_LIMITS;
  for (const { seq, at, event: e } of events) {
    if (e.kind === "user" || e.kind === "text") {
      const files = e.kind === "user" && e.attachments?.length ? ` [attached: ${e.attachments.map((a) => a.name).join(", ")}]` : "";
      const said = `${e.text.trim()}${files}`.trim();
      if (!ownRow(e.agentId) || !said.trim() || said.trimStart().startsWith("[Dull]")) continue;
      if (e.kind === "user" && !gone.has(seq)) rows.push(`- ${hhmm(at)} Owner: ${chatText(said, max)}`);
      else if (e.kind === "text" && !e.parentToolUseId) rows.push(`- ${hhmm(at)} You${e.reply ? " (reply)" : ""}: ${chatText(e.text, max)}`);
    } else if (e.kind === "request" && e.request.kind === "question" && ownRow(e.request.agentId)) {
      const qs = e.request.questions ?? [];
      const resolved = answers.get(e.request.id);
      const answer = resolved ? oneLine(answerText(resolved, qs)) : "";
      const asked = qs.map((q) => q.question).join(" / ") || e.request.title;
      rows.push(`- ${hhmm(at)} You asked: ${chatText(asked, answer ? max / 2 : max)}${answer ? ` → Owner: ${clip(answer, max / 2)}` : ""}`);
    }
  }
  const out = rows.slice(-CHAT_LIMITS.rows);
  while (out.length > 1 && out.join("\n").length > CHAT_LIMITS.total) out.shift();
  return out;
}

const CHAT_LEAD = "What is here (and in earlier chat) is what reached the owner; your diary's Done is not proof you told them.";

/**
 * A coordinator's first message in a fresh session after a context reset: the task, its routine steps with their state,
 * the latest milestone report, what waits on the owner, the diary, the recent chat (recentChat rows), the owner's messages
 * still waiting for a reply (d-0135: Task.unanswered, quoted), the project's current state, then the message. lead: a
 * migration's fresh session on another computer has its own (migration.ts MIGRATION_LEAD).
 */
export function continuationNote(
  agentId: string, t: Task, snapshot: string, message: string, lead = RESET_LEAD, chat: readonly string[] = [],
  waiting: readonly OwnerMsg[] = [],
): string {
  const r = t.routine;
  const title = (id: string) => stepTitle(t, id) ?? id;
  const steps = stepStateLines(t, true);
  const last = t.reports.at(-1);
  const brief = readBrief(agentId).text.trim();
  const files = taskFilesSection(t); // the files the owner attached to the task (uploads.ts)
  return [
    lead,
    `## Task: ${t.title} (${taskRef(t.num)})\n${clip(t.description.trim(), 3000) || "(no description)"}${files ? `\n\n${files}` : ""}`,
    steps.length ? `## Steps${r ? ` (routine "${r.name}")` : ""}\n${steps.join("\n")}` : "",
    last ? `## Latest milestone report (${hhmm(last.at)})\n${title(last.stepId)}: ${last.status}${last.bullets.length ? `\n${last.bullets.map((b) => `- ${b}`).join("\n")}` : ""}${last.etaAt ? `\nETA ${hhmm(last.etaAt)}` : ""}` : "",
    t.pending.length ? `## Waiting on the owner\n${t.pending.map(pendingLine).join("\n")}` : "",
    `## Your diary\n${brief || "(empty)"}`,
    chat.length ? `## Recent chat (newest last)\n${CHAT_LEAD}\n${chat.join("\n")}` : "",
    waiting.length ? `## Unanswered messages\n${waitingSection(waiting)}` : "",
    `## Current state (${hhmm(now())})\n${snapshot}`,
    "---",
    message,
  ].filter(Boolean).join("\n\n");
}

/** The Dull agent's first message in a fresh session after a reset: its diary, the current state, the message. */
export function freshNote(agentId: string, snapshot: string, message: string): string {
  const brief = readBrief(agentId).text.trim();
  return [RESET_LEAD, `## Your diary\n${brief || "(empty)"}`, `## Current state (${hhmm(now())})\n${snapshot}`, "---", message].join("\n\n");
}

/** Whether the agent's brief was written at or after `ms` (a handoff may be confirmed only after the diary update). */
export function briefUpdatedSince(agentId: string, ms: number): boolean {
  const at = readBrief(agentId).updatedAt;
  return !!at && Date.parse(at) >= ms;
}
export const NOT_UPDATED =
  "Your brief (diary) wasn't updated since the handoff request, or the update failed. Update it with mcp__dull__update_brief " +
  "first (it answers \"Brief updated\"), then confirm again.";

/** mcp__dull__confirm_handoff: the agent's answer to a handoff request (agent.ts / dullAgent.ts record it). */
export const confirmHandoffTool = (onAnswer: (ready: boolean, note: string | undefined) => string | null) =>
  tool("confirm_handoff",
    "Only after the app asked for a context handoff: ready: true = your brief (diary) is fully up to date and a fresh session can continue " +
    "from it; ready: false + a one-line note = not now (the app asks again at a later turn end).",
    { ready: z.boolean(), note: z.string().optional().describe("Why not now (ready: false), one line") },
    async (a) => {
      const err = onAnswer(a.ready, a.note?.trim() || undefined);
      if (err) return { content: [{ type: "text" as const, text: err }], isError: true };
      return { content: [{ type: "text" as const, text: a.ready ? "Confirmed. End your turn now; a fresh session continues from your diary." : "Postponed. Carry on; the app asks again later." }] };
    });

/** The update_brief argument names, in diary order (for prompts and errors). */
export const BRIEF_ARGS = "goal, now, done, remaining, decisions, facts, openQuestions";

/**
 * update_brief input -> sections. Each section may come as an array of lines or as one markdown string (bullets or
 * lines); a deferred tool is sometimes called before its schema is loaded. Absent / unknown keys = not given.
 */
export function briefPatch(input: Record<string, unknown>): Partial<BriefSections> {
  const out: Partial<BriefSections> = {};
  for (const k of KEYS) {
    const v = input[k];
    if (Array.isArray(v)) out[k] = v.map((x) => String(x ?? ""));
    else if (typeof v === "string") out[k] = v.split(/\r?\n/).map((x) => x.replace(/^\s*[-*]\s+/, "").trim()).filter(Boolean);
  }
  return out;
}

/** mcp__dull__update_brief for one agent. */
export const briefTool = (agentId: string) => {
  const lines = z.union([z.array(z.string()), z.string()]).optional();
  return tool("update_brief",
    `Update your brief = your diary, what a fresh session continues from. Arguments (each an array of one-line strings): ${BRIEF_ARGS}. ` +
    "Passing a section replaces it; omitted sections stay.",
    {
      goal: lines.describe(`Goal & plan: the goal and the plan's outline (≤${BRIEF_LIMITS.goal})`),
      now: lines.describe(`Now: what you are doing / where things stand (≤${BRIEF_LIMITS.now})`),
      done: lines.describe(`Done: finished work, oldest first (the newest ${BRIEF_LIMITS.done} are kept)`),
      remaining: lines.describe(`Remaining: what is left, in order (≤${BRIEF_LIMITS.remaining})`),
      decisions: lines.describe(`Decisions worth remembering and why, oldest first (the newest ${BRIEF_LIMITS.decisions} are kept)`),
      facts: lines.describe(`Important facts / gotchas: paths, commands, ids, traps (≤${BRIEF_LIMITS.facts})`),
      openQuestions: lines.describe(`Open questions, for you or the owner (≤${BRIEF_LIMITS.openQuestions})`),
    },
    async (input) => {
      const patch = briefPatch(input);
      if (!Object.keys(patch).length)
        return { content: [{ type: "text", text: `No section given. Pass any of: ${BRIEF_ARGS} (arrays of one-line strings).` }], isError: true };
      const b = updateBrief(agentId, patch);
      return { content: [{ type: "text", text: `Brief updated (${b.text.length} chars).` }] };
    });
};
