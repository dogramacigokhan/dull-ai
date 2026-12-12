// Task refs (owner, 2026-11-23, "Rename task ids"): every task has a number, shown as "d-0042" before its title and linked
// to the task wherever it appears in text; old "t_" ids in text link too. Pure helpers shared by the server and the web app.
// Server: import from "../../shared/taskRef.ts"; web: "@shared/taskRef".
import type { Task } from "./types.ts";

/** "d-0042": the task's number padded to 4 digits (longer past 9999). */
export const taskRef = (num: number): string => `d-${String(num).padStart(4, "0")}`;

/** The number in a ref the owner or an agent typed ("d-0042", "d-42", "D42"); anything else null. */
export function parseTaskRef(s: string): number | null {
  const m = /^d-?(\d{1,9})$/i.exec(s.trim());
  const n = m ? Number(m[1]) : 0;
  return n >= 1 ? n : null;
}

/** The task a ref or an id names: its `id`, or a typed ref by number. */
export function findTask<T extends Pick<Task, "id" | "num">>(tasks: readonly T[], refOrId: string): T | undefined {
  const s = refOrId.trim();
  const byId = tasks.find((t) => t.id === s);
  if (byId) return byId;
  const n = parseTaskRef(s);
  return n === null ? undefined : tasks.find((t) => t.num === n);
}

const ID_CHAR = "A-Za-z0-9_\\-";
/** "d-0042" or a "t_" id (newId: 8 base64url chars), not inside a longer word, id or path segment. */
const MENTION = new RegExp(`(?<![${ID_CHAR}/.])(?:d-\\d{4,}|t_[${ID_CHAR}]{8})(?![${ID_CHAR}])`, "g");

/** Text split around the task mentions in it ("see d-0042" -> ["see ", { mention: "d-0042" }]); the caller links the known ones. */
export function splitTaskMentions(text: string): (string | { mention: string })[] {
  const parts: (string | { mention: string })[] = [];
  let at = 0;
  for (const m of text.matchAll(MENTION)) {
    if (m.index > at) parts.push(text.slice(at, m.index));
    parts.push({ mention: m[0] });
    at = m.index + m[0].length;
  }
  if (at < text.length) parts.push(text.slice(at));
  return parts;
}
