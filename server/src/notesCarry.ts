// A task's notes folder moves with a migration (owner, 2026-11-25, d-0070; docs/MACHINES.md §11.6). The server's copy
// (store.notesDir) is the hub: at land the folder is fetched from a paired source (notes_get) into it; when the task opens
// on a paired target it is sent there (notes_put, right before `open`), with the project's folder mapped (portable.ts
// mapRoot); a target on this PC gets the hub copy mapped in place. Task.migration.notes / notesWhy record the outcome.
// A fetch in flight lives in memory only: after a server restart carrying() starts it again (once the source is back,
// within RESUME_WAIT_MS), so a task never stays held by a carry nobody runs. A paired source that is offline at land but
// was seen lately (machines.ts machineSeenLately: a blip, or the server restarted and its runner hasn't reconnected yet) is
// waited for the same way. Credential-looking files are never read or written (runner/src/pure.ts isCredentialFile, with
// the guard's protectedFiles).
import type { Task, TaskMigration } from "../../shared/types.ts";
import { LOCAL_MACHINE, NOTES_MIN_RUNNER, remoteNotesDir, type NotesFiles } from "../../shared/runner.ts";
import { folderOn } from "../../shared/folders.ts";
import { readNotes, writeNotes } from "../../runner/src/notes.ts";
import {
  findMachine, machineName, machineOnline, machineSeenLately, onMachineOnline, requestNotes, runnerAtLeast, sendNotes, versionAtLeast,
} from "./machines.ts";
import { mapRoot } from "./portable.ts";
import { db, notesDir, updateTask } from "./store.ts";

/** How long a paired source may take to send the notes before the carry settles as "left". */
export const CARRY_MS = 30_000;
/** How long a "carrying" task waits for its source to come back online (after a restart, or a source seen lately at land). */
export const RESUME_WAIT_MS = 60_000;
const UPDATE_HINT = "update it (dull-runner update)";

let settledHook: (taskId: string) => void = () => {};
/**
 * agent.ts registers what follows a carry that settled later (rebuild the migrated note, pumpQueue). Called once per fetch
 * from a paired source, after migration.notes is "carried" / "left"; never from inside startCarry (an at-once outcome is
 * already on the task when startCarry returns).
 */
export function onCarried(fn: (taskId: string) => void) { settledHook = fn; }

// ---------- pure ----------
export interface CarryInput {
  from: string;
  to: string;
  fromName: string;
  toName: string;
  /** `from` is this PC or its runner is connected. */
  fromOnline: boolean;
  /** A paired `from` that isn't connected was seen lately (machines.ts machineSeenLately): likely back in moments. */
  fromSeenLately: boolean;
  /** Machine.runnerVersion of a paired from / to (null: never said hello); ignored for this PC. */
  fromRunner: string | null;
  toRunner: string | null;
}
export type CarryPlan = { notes: "carried" } | { notes: "left"; why: string } | { notes: "fetch" } | { notes: "wait" };

/**
 * What happens to the notes at land: a paired target whose runner can't take them -> left (on `from`, or in the hub when
 * `from` is this PC); from this PC -> carried at once (the hub is its notes folder); a paired source -> fetch, unless its
 * runner can't send them -> left; offline -> wait for it (≤ RESUME_WAIT_MS; its version is checked when it is back) when
 * it was seen lately, else left.
 */
export function planCarry(x: CarryInput): CarryPlan {
  const old = (v: string | null) => !versionAtLeast(v, NOTES_MIN_RUNNER);
  if (x.to !== LOCAL_MACHINE && old(x.toRunner)) return { notes: "left", why: `${x.toName}'s runner ${x.toRunner ?? "(unknown)"} can't take notes: ${UPDATE_HINT}` };
  if (x.from === LOCAL_MACHINE) return { notes: "carried" };
  if (!x.fromOnline) return x.fromSeenLately ? { notes: "wait" } : { notes: "left", why: `${x.fromName} is offline` };
  if (old(x.fromRunner)) return { notes: "left", why: `${x.fromName}'s runner ${x.fromRunner ?? "(unknown)"} can't send notes: ${UPDATE_HINT}` };
  return { notes: "fetch" };
}

/** Each text mapped from one project folder to the other (mapRoot); the same object when there is nothing to map. */
export function mapNotes(files: NotesFiles, from: string | null, to: string | null): NotesFiles {
  if (!from || !to || from === to) return files;
  const out: NotesFiles = {};
  for (const [rel, text] of Object.entries(files)) out[rel] = mapRoot(text, from, to);
  return out;
}

// ---------- the task's folders ----------
/** The guard's protected file names: the hub copy never holds or sends one (on top of CREDENTIAL_FILES). */
const guardFiles = () => db.guard.protectedFiles;
const slashes = (p: string) => p.replaceAll("\\", "/");
/** The task's notes folder on that computer: the hub here, the temp folder on a paired machine. */
export const notesFolderOn = (taskId: string, machineId: string) =>
  machineId === LOCAL_MACHINE ? slashes(notesDir(taskId)) : remoteNotesDir(taskId);

/** The project's folder on the migration's two computers (null when it has none there, or the task has no project). */
function projectFolders(t: Task, m: TaskMigration): { from: string | null; to: string | null } {
  const p = t.projectId ? db.projects.find((x) => x.id === t.projectId) : undefined;
  return { from: p ? folderOn(p, m.from) : null, to: p ? folderOn(p, m.to) : null };
}

/**
 * The migrated note's notes line (migration.ts MigrationDelta.notes) for a landed task (migration phase waiting); null
 * before startCarry ran. count = the files the hub copy holds (what a paired target gets).
 */
export function notesDelta(t: Task):
  | { state: "carried"; dir: string; count: number } | { state: "left"; why: string; fromDir: string } | { state: "carrying" } | null {
  const m = t.migration;
  if (!m?.notes) return null;
  if (m.notes === "carrying") return { state: "carrying" };
  if (m.notes === "left") return { state: "left", why: m.notesWhy ?? "", fromDir: notesFolderOn(t.id, m.from) };
  let count = 0;
  try { count = Object.keys(readNotes(notesDir(t.id), guardFiles()).files).length; } catch { /* unreadable hub: 0 */ }
  return { state: "carried", dir: notesFolderOn(t.id, m.to), count };
}

// ---------- carries ----------
/** Fetches in flight (or waiting for the source after a restart): task id -> its migration's `at`. */
const inFlight = new Map<string, string>();
/** Resumed after a restart, waiting for `from` to come online: task id -> its give-up timer. */
const resumeWait = new Map<string, { from: string; timer: NodeJS.Timeout }>();

const migrationOf = (taskId: string) => db.tasks.find((x) => x.id === taskId)?.migration;
/** The landed migration this carry belongs to is still the task's (not cancelled, not opened, not another one). */
const stillCarrying = (taskId: string, at: string) => {
  const m = migrationOf(taskId);
  return !!m && m.phase === "waiting" && m.at === at && m.notes === "carrying" && inFlight.get(taskId) === at;
};

function setNotes(taskId: string, notes: NonNullable<TaskMigration["notes"]>, why?: string) {
  updateTask(taskId, (x) => {
    if (!x.migration) return;
    x.migration.notes = notes;
    if (why) x.migration.notesWhy = why;
    else delete x.migration.notesWhy;
  });
}

/** A fetch whose migration is gone (cancelled, opened, another one): only forgotten. */
const forget = (taskId: string, at: string) => { if (inFlight.get(taskId) === at) inFlight.delete(taskId); };

/** A fetch ended: the outcome on the task, then the hook (agent.ts: rebuild the note, pumpQueue). */
function settle(taskId: string, at: string, notes: "carried" | "left", why?: string) {
  if (!stillCarrying(taskId, at)) return forget(taskId, at);
  inFlight.delete(taskId);
  setNotes(taskId, notes, why);
  console.log(`[${taskId}] notes ${notes}${why ? `: ${why}` : ""}`);
  try { settledHook(taskId); } catch (e) { console.error(`[${taskId}] notes carried hook: ${(e as Error)?.message ?? e}`); }
}

/** Ask the paired source for the folder; into the hub (same names overwritten, others kept), mapped when it lands here. */
function fetchNotes(taskId: string, m: TaskMigration) {
  const at = m.at;
  inFlight.set(taskId, at);
  requestNotes(m.from, taskId, CARRY_MS).then(
    (files) => {
      if (!stillCarrying(taskId, at)) return forget(taskId, at);
      try {
        writeNotes(notesDir(taskId), files, guardFiles());
        if (m.to === LOCAL_MACHINE) { const { from, to } = projectFolders(db.tasks.find((x) => x.id === taskId)!, m); mapHub(taskId, from, to); }
      } catch (e) {
        return settle(taskId, at, "left", `Couldn't write the notes here: ${(e as Error)?.message ?? e}`);
      }
      settle(taskId, at, "carried");
    },
    (e) => settle(taskId, at, "left", String((e as Error)?.message ?? e)),
  );
}

/** The hub copy mapped in place (the task opens on this PC): only the files that change are written. */
function mapHub(taskId: string, from: string | null, to: string | null) {
  if (!from || !to || from === to) return;
  const { files } = readNotes(notesDir(taskId), guardFiles());
  const mapped = mapNotes(files, from, to);
  const changed = Object.fromEntries(Object.entries(mapped).filter(([rel, text]) => text !== files[rel]));
  if (Object.keys(changed).length) writeNotes(notesDir(taskId), changed, guardFiles());
}

/**
 * At land (Task.migration phase "waiting"): start bringing the notes toward `to`. Sets migration.notes ("carrying" while a
 * paired source is asked, or waited for when it was seen lately; "carried" / "left" + notesWhy at once otherwise); the
 * onCarried hook follows a fetch once it settled. Call it after the task is queued with its landed migration and before
 * pumpQueue (the queue's blocker asks carrying()); build the migrated note after it (notesDelta). A second call for the
 * same migration does nothing.
 */
export function startCarry(taskId: string): void {
  const t = db.tasks.find((x) => x.id === taskId);
  const m = t?.migration;
  if (!t || !m || m.phase !== "waiting") return;
  if (m.notes === "carrying") { carrying(taskId); return; } // in flight, or resumed after a restart
  if (m.notes) return; // settled already
  const plan = planCarry({
    from: m.from, to: m.to, fromName: machineName(m.from), toName: machineName(m.to), fromOnline: machineOnline(m.from),
    fromSeenLately: m.from !== LOCAL_MACHINE && machineSeenLately(m.from),
    fromRunner: findMachine(m.from)?.runnerVersion ?? null, toRunner: findMachine(m.to)?.runnerVersion ?? null,
  });
  if (plan.notes === "fetch" || plan.notes === "wait") {
    setNotes(taskId, "carrying");
    if (plan.notes === "fetch") fetchNotes(taskId, m);
    else resume(taskId, m); // back within RESUME_WAIT_MS: fetched then, else left
    return;
  }
  setNotes(taskId, plan.notes, plan.notes === "left" ? plan.why : undefined);
}

/**
 * The notes are on their way from a paired source: the queue holds the task (≤ CARRY_MS, then it settles as "left"; while
 * the source is waited for, ≤ RESUME_WAIT_MS more). A "carrying" migration nobody fetches (the server restarted meanwhile)
 * is fetched again here once its source is online (≤ RESUME_WAIT_MS, then "left"). Never changes the task synchronously
 * (the queue may be iterating).
 */
export function carrying(taskId: string): boolean {
  const m = migrationOf(taskId);
  if (!m || m.phase !== "waiting" || m.notes !== "carrying") return false;
  if (inFlight.get(taskId) !== m.at) resume(taskId, m);
  return true;
}

function resume(taskId: string, m: TaskMigration) {
  inFlight.set(taskId, m.at);
  if (machineOnline(m.from)) { fetchNotes(taskId, m); return; }
  const timer = setTimeout(() => {
    resumeWait.delete(taskId);
    settle(taskId, m.at, "left", `${machineName(m.from)} is offline (it didn't come back within ${Math.round(RESUME_WAIT_MS / 1000)} s)`);
  }, RESUME_WAIT_MS);
  timer.unref?.();
  resumeWait.set(taskId, { from: m.from, timer });
}

onMachineOnline((machineId) => {
  for (const [taskId, w] of [...resumeWait]) {
    if (w.from !== machineId) continue;
    clearTimeout(w.timer);
    resumeWait.delete(taskId);
    const m = migrationOf(taskId);
    if (!m || !stillCarrying(taskId, m.at)) { inFlight.delete(taskId); continue; } // gone while it waited
    if (!runnerAtLeast(machineId, NOTES_MIN_RUNNER)) {
      settle(taskId, m.at, "left", `${machineName(machineId)}'s runner ${findMachine(machineId)?.runnerVersion ?? "(unknown)"} can't send notes: ${UPDATE_HINT}`);
    } else fetchNotes(taskId, m);
  }
});

/**
 * Right before the task's session opens on paired machine `machineId` while its migration lands there: send the hub copy
 * (mapped from the source folder to that machine's) as `notes_put`, when its runner takes it (NOTES_MIN_RUNNER). True =
 * sent (or nothing to send); false = not sent (the notes stay in the hub; logged).
 */
export function sendNotesBeforeOpen(t: Task, machineId: string): boolean {
  const m = t.migration;
  if (!m || m.phase !== "waiting" || m.notes !== "carried" || m.to !== machineId || machineId === LOCAL_MACHINE) return false;
  let files: NotesFiles;
  try {
    files = readNotes(notesDir(t.id), guardFiles()).files;
  } catch (e) {
    console.error(`[${t.id}] notes not sent to ${machineName(machineId)}: ${(e as Error)?.message ?? e}`);
    return false;
  }
  if (!Object.keys(files).length) return true;
  const { from, to } = projectFolders(t, m);
  const ok = sendNotes(machineId, t.id, mapNotes(files, from, to));
  if (!ok) console.error(`[${t.id}] notes not sent: ${machineName(machineId)} is offline or its runner is older than ${NOTES_MIN_RUNNER}`);
  return ok;
}
