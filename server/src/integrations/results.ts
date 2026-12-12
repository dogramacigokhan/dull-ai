// A job's full result (d-0054): when Dull sees one of an integration's jobs end, it saves the done result, the messages on
// the job (the view's `messages`) and, with the adapter's `files` op, the text files it links, as one markdown file in the
// task's notes folder: data/notes/<task id>/fleet/<job id>.md. The done wake-up names it (jobs.ts newsText); <prefix>_status
// { id } prints it (tools.ts).
import fs from "node:fs";
import path from "node:path";
import type { FleetFull, FleetJob } from "../../../shared/types.ts";
import type { Label, ViewMessage } from "./jobs.ts";
import { addEvent, db, notesDir } from "../store.ts";
import { clip, fileSafe, hhmm, now, oneLine } from "../util.ts";

export const FILE_MAX = 60_000;
export const MAX_FILES = 8;

export interface LinkedFiles { files: { path: string; text: string }[]; unread: { path: string; why: string }[] }

/** A `files` answer as text files (≤ 8, each ≤ 60 000 chars) and the ones it couldn't read; junk dropped. Pure. */
export function parseFiles(out: Record<string, unknown> | null): LinkedFiles {
  const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => !!x && typeof x === "object") : []);
  const files = list(out?.files).flatMap((f) =>
    typeof f.path === "string" && f.path.trim() && typeof f.text === "string" ? [{ path: clip(f.path.trim(), 300), text: clip(f.text, FILE_MAX) }] : []);
  const unread = list(out?.unread).flatMap((f) =>
    typeof f.path === "string" && f.path.trim() ? [{ path: clip(f.path.trim(), 300), why: clip(oneLine(String(f.why ?? "unreadable")), 200) }] : []);
  return {
    files: files.slice(0, MAX_FILES),
    unread: [...unread, ...files.slice(MAX_FILES).map((f) => ({ path: f.path, why: `not read: over ${MAX_FILES} files` }))],
  };
}

/** The saved file's markdown: the done result, the messages, the linked files (or why one wasn't read), the links. Pure. */
export function fullText(l: Label, job: FleetJob, messages: ViewMessage[], linked: LinkedFiles, at: string): string {
  const message = (m: ViewMessage) => `### ${[m.id, m.from, m.at && hhmm(m.at)].filter(Boolean).join(" · ")}\n${m.body}`;
  const file = (f: { path: string; text: string }) => `### ${f.path}\n${f.text.trimEnd()}`;
  const unread = (u: { path: string; why: string }) => `### ${u.path}\nCouldn't read it: ${u.why}.`;
  const files = [...linked.files.map(file), ...linked.unread.map(unread)];
  const links = job.links ?? [];
  return [
    `# ${l.name} ${job.id} "${clip(oneLine(job.title), 200)}": ${job.state}\n` +
    `Saved by Dull ${hhmm(at)} from the ${l.name} adapter. ${l.prefix}_status { id: "${job.id}" } prints it.`,
    `## Done result\n${job.result?.trim() || "(none given)"}`,
    messages.length && `## Messages (${messages.length})\n${messages.map(message).join("\n\n")}`,
    files.length && `## Linked files (${files.length})\n${files.join("\n\n")}`,
    links.length && `## Links\n${links.map((u) => `- ${u}`).join("\n")}`,
  ].filter(Boolean).join("\n\n") + "\n";
}

const taskExists = (taskId: string) => db.tasks.some((x) => x.id === taskId);

/**
 * A final job's full result saved to <notesDir(task)>/fleet/<job id>.md: the FleetFull and the message ids folded in. null =
 * nothing to save (no result, messages, files or links), the task is gone, or the write failed (an error row in its log).
 * Never throws.
 */
export function saveFull(taskId: string, l: Label, job: FleetJob, messages: ViewMessage[], linked: LinkedFiles):
  { full: FleetFull; messages: string[] } | null {
  try {
    if (!job.result && !messages.length && !job.links?.length && !linked.files.length && !linked.unread.length) return null;
    if (!taskExists(taskId)) return null;
    const at = now();
    const text = fullText(l, job, messages, linked, at);
    const file = path.join(notesDir(taskId), "fleet", `${fileSafe(job.id)}.md`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file + ".tmp", text);
    fs.renameSync(file + ".tmp", file);
    const full: FleetFull = {
      path: file, at, chars: text.length, messages: messages.map((m) => m.id), files: linked.files.map((f) => f.path),
      ...(linked.unread.length ? { unread: linked.unread } : {}),
    };
    return { full, messages: full.messages };
  } catch (e: any) {
    try { if (taskExists(taskId)) addEvent(taskId, { kind: "error", message: `Couldn't save ${l.name} ${job.id}'s full result: ${clip(oneLine(String(e?.message ?? e)), 300)}` }); }
    catch { /* never throws */ }
    return null;
  }
}
