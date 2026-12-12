// Daily routine review (docs/NESTED.md §3; owner, 2026-11-14): once a day at Settings.curation.at the server wakes the
// Dull agent with the routines used and changed since the last review, and it curates the library with save_routine.
// lastAt is persisted when a review starts, so a restart neither skips nor doubles one; a fresh install waits for its
// first `at` (since = the server's boot).
import type { CurationSettings, Routine, StepState, Task } from "../../shared/types.ts";
import { db, persist, curationPatch } from "./store.ts";
import { broadcast } from "./bus.ts";
import { stepTitle } from "./steps.ts";
import { authorText } from "./routineTools.ts";
import { addRun, failRuns } from "./reviewRuns.ts";
import { foldingIntegrations } from "./integrations/reports.ts";
import { clip, oneLine } from "./util.ts";

const BOOT = new Date();

// ---------- pure ----------
/** The latest `at` ("HH:MM", local time) at or before `now`: today's, else yesterday's. */
export function lastOccurrence(at: string, now: Date): Date {
  const [h, m] = at.split(":").map(Number);
  const d = new Date(now);
  d.setHours(h, m, 0, 0);
  if (d > now) d.setDate(d.getDate() - 1);
  return d;
}

/** A review is due when enabled and the latest `at` came after `since` (the last review, else the server's boot). */
export function reviewDue(c: CurationSettings, now: Date, since: Date | string): boolean {
  return c.enabled && lastOccurrence(c.at, now).getTime() > new Date(since).getTime();
}

const ENDED: Task["status"][] = ["done", "review", "failed", "stopped"];
/** `s2 "Build" ×2, s3 "Ship"` */
const tally = (items: string[]) =>
  [...items.reduce((m, x) => m.set(x, (m.get(x) ?? 0) + 1), new Map<string, number>())].map(([x, n]) => (n > 1 ? `${x} ×${n}` : x)).join(", ");
/** "tags: unity, mygame" | "untagged" ("" for a routine no longer in the library) */
const tagNote = (r: Routine | undefined) => (!r ? "" : r.tags.length ? `tags: ${r.tags.join(", ")}` : "untagged");

/**
 * What the Dull agent reviews (compact; null = nothing was used or changed since): the tasks with a saved routine that
 * finished since (by routine + version: runs by status, steps that failed, script fallbacks = script steps whose latest
 * run didn't pass), and the routine versions made since, with who made them.
 */
export const reviewNote = (d: { tasks: Task[]; routines: Routine[] }, since: string): string | null => review(d, since).note;

/** The review note and how many routines it names (used or changed since). */
export function review(d: { tasks: Task[]; routines: Routine[] }, since: string): { note: string | null; routines: number } {
  const t0 = Date.parse(since);
  const after = (iso: string | null | undefined) => !!iso && Date.parse(iso) > t0;
  const groups = new Map<string, Task[]>();
  for (const t of d.tasks) {
    if (!t.routine?.routineId || !ENDED.includes(t.status) || !after(t.finishedAt)) continue;
    const key = `${t.routine.routineId}@${t.routine.baseVersion ?? 0}`;
    groups.set(key, [...(groups.get(key) ?? []), t]);
  }
  const step = (t: Task, s: StepState) => `${s.stepId} "${clip(stepTitle(t, s.stepId) ?? s.stepId, 40)}"`;
  const used = [...groups.values()].map((ts) => {
    const tr = ts[0].routine!;
    const statuses = ENDED.map((s) => [s, ts.filter((t) => t.status === s).length] as const).filter(([, n]) => n).map(([s, n]) => `${n} ${s}`).join(", ");
    const failedSteps = tally(ts.flatMap((t) => t.steps.filter((s) => s.status === "failed").map((s) => step(t, s))));
    const fallbacks = tally(ts.flatMap((t) => t.steps.filter((s) => s.script && s.script.outcome !== "ok")
      .map((s) => `${step(t, s)} (${s.script!.outcome}${s.script!.exitCode !== null ? ` exit ${s.script!.exitCode}` : ""})`)));
    const saved = d.routines.find((r) => r.id === tr.routineId);
    return [
      `- ${saved?.name ?? tr.name} (${tr.routineId}) v${tr.baseVersion ?? "?"}: ${ts.length} run${ts.length === 1 ? "" : "s"} (${statuses})`,
      failedSteps && `failed steps: ${failedSteps}`,
      fallbacks && `script fallbacks: ${fallbacks}`,
      `tasks: ${ts.slice(0, 5).map((t) => t.id).join(", ")}${ts.length > 5 ? "…" : ""}`,
      tagNote(saved),
    ].filter(Boolean).join(" · ");
  });
  // A version's time: versionAt (current) or its history `at`. A current version from before versionAt has no reliable
  // time (updatedAt moves with every run), so it isn't listed.
  const made = d.routines.flatMap((r) =>
    [
      ...(r.versionAt ? [{ version: r.version, note: r.versionNote ?? "", author: r.versionAuthor, at: r.versionAt }] : []),
      ...r.history,
    ].filter((v) => after(v.at)).map((v) => ({ r, v })))
    .sort((a, b) => a.v.at.localeCompare(b.v.at));
  const versions = made.map(({ r, v }) => `- ${r.name} (${r.id}) v${v.version} by ${authorText(v.author, d.tasks)}${v.note ? `: ${clip(oneLine(v.note), 160)}` : ""}` +
    `${r.archived && v.version === r.version ? " (archived)" : ""} · ${tagNote(r)}`);
  if (!used.length && !versions.length) return { note: null, routines: 0 };
  const ids = new Set([...[...groups.values()].map((ts) => ts[0].routine!.routineId), ...made.map(({ r }) => r.id)]);
  return {
    note: [
      `Since ${since}:`,
      used.length ? `Routines used (tasks finished since, by routine version):\n${used.join("\n")}` : "No routine was used.",
      versions.length ? `New versions:\n${versions.join("\n")}` : "No routine changed.",
    ].join("\n"),
    routines: ids.size,
  };
}

/** The review's bullet for an integration's usage reports (only where one folds reports: manifest improvements). */
const reviewReports = (i: { name: string; prefix: string }) => `- ${i.name} usage reports: keep the wording and tags the routines ` +
  `that write them ask for (${i.prefix}_report). Dull and communication fixes go into the Dull draft (auto-implemented), fixes ` +
  `for ${i.name} itself into its separate draft for the owner's review (save_${i.prefix}_draft description / integrationDescription).`;

/** In the message, not the system prompt: the Dull agent's resumed session keeps the prompt it started with. */
export const reviewInstructions = (folding: readonly { name: string; prefix: string }[]) => [
  "Review the routine library (list_routines, get_routine; get_task for a run's details) and improve it with save_routine:",
  "- Tags first: give untagged routines and tools (list_tools) the projects and specializations they're tied to, or leave them " +
  "untagged when general-purpose; keep tags accurate (save_routine { tags }, set_tool_tags). Merge only routines whose tags fit together.",
  "- Merge duplicates into one routine and nest shared parts (`use`); archive what a merge replaces.",
  "- Steps agents keep doing with the same commands → script steps (those exact commands).",
  "- Scripts that keep falling back → fix them, or revert them (get_routine with a version shows an older one).",
  "- Independent steps that could run at the same time (e.g. iOS and Android builds) → mark them parallel (flags.parallel on the later ones).",
  "- Archive routines unused for long and superseded by another.",
  "- Small, safe changes only, each with a one-line note; leave what works alone.",
  ...folding.map(reviewReports),
  "Then reply with at most 3 lines: what you changed, or that nothing needed changing.",
].join("\n");

export function reviewMessage(note: string | null, since: string, asked: boolean): string {
  return [
    asked ? "[Dull] The owner asked for a routine review now." : "[Dull] Daily routine review.",
    note ?? `Nothing was used or changed since ${since}.`,
    "---",
    reviewInstructions(foldingIntegrations()),
  ].join("\n\n");
}

// ---------- the review ----------
/** Hands the review to the Dull agent: a thread row, the hidden message, and the run the turn finishes (reviewRuns.ts). */
type Deliver = (row: string, text: string, runId: string) => void;

/**
 * Start a review: lastAt = now (persisted, settings SSE), then the note goes to the Dull agent as a hidden message
 * with a thread row. The daily one is skipped when nothing was used or changed (no tokens); one the owner asked for
 * always goes. Either way it is a ReviewRun (skipped, or running until the agent's turn ends). Returns whether it was
 * delivered.
 */
export function runReview(asked: boolean, deliver: Deliver, at = new Date()): boolean {
  const since = db.settings.curation.lastAt ?? BOOT.toISOString();
  db.settings.curation = curationPatch(db.settings.curation, {}, at.toISOString());
  persist("settings");
  broadcast("settings", db.settings);
  const { note, routines } = review(db, since);
  if (!note && !asked) {
    addRun({ at: at.toISOString(), asked, status: "skipped", routines: 0 });
    console.log(`Daily routine review skipped: no routine used or changed since ${since}.`);
    return false;
  }
  const run = addRun({ at: at.toISOString(), asked, status: "running", routines });
  try {
    deliver(asked ? "Routine review (asked)" : "Daily routine review", reviewMessage(note, since, asked), run.id);
  } catch (e: any) {
    failRuns([run.id], `Not delivered: ${e?.message ?? e}`);
    throw e;
  }
  return true;
}

/** On boot: checks every minute whether the daily review is due. */
export function startCuration(deliver: Deliver) {
  setInterval(() => {
    try {
      const c = db.settings.curation;
      if (reviewDue(c, new Date(), c.lastAt ?? BOOT)) runReview(false, deliver);
    } catch (e: any) {
      console.error(`Routine review failed: ${e?.message ?? e}`);
    }
  }, 60_000).unref();
}
