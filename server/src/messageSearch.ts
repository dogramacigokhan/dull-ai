// Messages search (GET /api/messages/search): every thread's text in memory, one bucket per task log (coordinator and
// sub-agents) plus the Dull agent's log. Built on the first search from disk, then kept current by onThreadRow.
import fs from "node:fs";
import path from "node:path";
import type { MessageHit, MessageSearch, TaskEvent, TaskEventEnvelope, ThreadEntry } from "../../shared/types.ts";
import { db, DATA_DIR } from "./store.ts";
import { DULL_AGENT, onThreadRow, readOwnLog, threadOf } from "./messages.ts";
import { oneLine } from "./util.ts";

export interface SearchRow {
  agentId: string;
  seq: number;
  at: string;
  text: string;
  lower: string;
}

const MAX_HITS = 60;
const SNIPPET = 160;
const BEFORE = 40;

/** What a thread row says, as one line; null = nothing to search. */
export function rowText(ev: TaskEvent): string | null {
  let text: string | undefined;
  switch (ev.kind) {
    case "user": // with the attached files' names (a files-only row is found by them)
      text = [ev.text, ...(ev.attachments ?? []).map((a) => a.name)].join(" ");
      break;
    case "text":
    case "system":
    case "agent_message":
      text = ev.text;
      break;
    case "request":
      if (ev.request.kind === "question")
        text = [ev.request.title, ...(ev.request.questions ?? []).map((q) => q.question)].join(" · ");
      break;
  }
  const line = text && oneLine(text);
  return line || null;
}

/** The query's words, lower case; [] = too short to search. */
export function queryWords(q: string): string[] {
  return q.trim().length < 2 ? [] : q.toLowerCase().split(/\s+/).filter(Boolean);
}

/** One line around the first word's first match. */
export function snippetOf(text: string, lower: string, words: readonly string[]): string {
  const at = Math.min(...words.map((w) => lower.indexOf(w)).filter((i) => i >= 0));
  let start = Number.isFinite(at) ? Math.max(0, at - BEFORE) : 0;
  if (start > 0) {
    const space = text.indexOf(" ", start);
    if (space >= 0 && space < at) start = space + 1;
  }
  const end = Math.min(text.length, start + SNIPPET);
  return `${start > 0 ? "…" : ""}${text.slice(start, end)}${end < text.length ? "…" : ""}`;
}

/** Rows holding every word, newest first, capped at `max`; total = all of them. */
export function searchRows(buckets: Iterable<readonly SearchRow[]>, words: readonly string[], max = MAX_HITS): MessageSearch {
  if (!words.length) return { hits: [], total: 0 };
  const found: SearchRow[] = [];
  for (const rows of buckets) for (const r of rows) if (words.every((w) => r.lower.includes(w))) found.push(r);
  const hits: MessageHit[] = found
    .toSorted((a, b) => (a.at === b.at ? b.seq - a.seq : a.at < b.at ? 1 : -1))
    .slice(0, max)
    .map((r) => ({ agentId: r.agentId, seq: r.seq, at: r.at, snippet: snippetOf(r.text, r.lower, words) }));
  return { hits, total: found.length };
}

/** Adds one thread row to its bucket; a user_withdrawn row takes the owner's message it names back out. */
export function indexRow(rows: SearchRow[], e: ThreadEntry) {
  const ev = e.event;
  if (ev.kind === "user_withdrawn") {
    const i = rows.findIndex((r) => r.agentId === e.agentId && r.seq === ev.seq);
    if (i >= 0) rows.splice(i, 1);
    return;
  }
  const text = rowText(ev);
  if (text) rows.push({ agentId: e.agentId, seq: e.seq, at: e.at, text, lower: text.toLowerCase() });
}

// ---------- the index ----------
/** taskId or "dull" -> its rows. null until the first search. */
let index: Map<string, SearchRow[]> | null = null;
const KINDS = ['"kind":"user"', '"kind":"text"', '"kind":"system"', '"kind":"agent_message"', '"kind":"request"', '"kind":"user_withdrawn"'];

function taskRows(taskId: string): SearchRow[] {
  const rows: SearchRow[] = [];
  let raw = "";
  try { raw = fs.readFileSync(path.join(DATA_DIR, "events", `${taskId}.jsonl`), "utf8"); } catch { return rows; }
  for (const line of raw.split("\n")) {
    // tool rows are most of a log: skip them before parsing
    if (!line || !KINDS.some((k) => line.includes(k))) continue;
    let env: TaskEventEnvelope;
    try { env = JSON.parse(line); } catch { continue; }
    const agentId = threadOf(taskId, env.event);
    if (agentId) indexRow(rows, { seq: env.seq, agentId, at: env.at, event: env.event });
  }
  return rows;
}

function build(): Map<string, SearchRow[]> {
  const map = new Map<string, SearchRow[]>();
  const dull: SearchRow[] = [];
  for (const e of readOwnLog(DULL_AGENT)) indexRow(dull, e);
  map.set(DULL_AGENT, dull);
  for (const t of db.tasks) map.set(t.id, taskRows(t.id));
  return map;
}

const bucketOf = (agentId: string) => (agentId === DULL_AGENT ? DULL_AGENT : /^(?:task|sub):([^:]+)/.exec(agentId)?.[1]);

onThreadRow((e) => {
  if (!index) return; // the first search reads it from disk
  const key = bucketOf(e.agentId);
  if (!key) return;
  let rows = index.get(key);
  if (!rows) index.set(key, (rows = []));
  indexRow(rows, e);
});

/** GET /api/messages/search?q= */
export function searchMessages(q: string): MessageSearch {
  const words = queryWords(q);
  if (!words.length) return { hits: [], total: 0 };
  index ??= build();
  const live = new Set(db.tasks.map((t) => t.id));
  for (const key of index.keys()) if (key !== DULL_AGENT && !live.has(key)) index.delete(key); // deleted tasks
  return searchRows(index.values(), words);
}
