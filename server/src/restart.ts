// Self-restart (PRODUCT §11). `bun start` runs server/supervisor.mjs, which starts this server again when it exits
// with RESTART_EXIT. A restart (Settings → Restart server, or the Dull agent's restart_server tool) first proves the
// new code boots: a type-check, then a boot on a spare port with empty temp data. A broken change fails there and the
// running server stays up. Running tasks are left "running" on purpose: agent.recover() resumes them on the next boot,
// told why by the note written here.
// Coordinators that change Dull don't restart it themselves (owner, 2026-11-14): their request_restart records a
// request here and messages the Dull agent, which restarts at a safe moment (no task working). The requests live
// in memory: a restart takes them into its note (their tasks are woken after the boot to verify), a failed one clears them.
// A task whose turn ends while a request is pending pauses for the restart (Task.pausedFor, progress.ts turnEndStatus):
// it holds no slot, so the restart can happen, and bootWake carries it on after the boot (owner, 2026-11-15).
// A Dull task in its own worktree asks once its branch is merged (owner, 2026-12-14; d-0174): its merged commit waits in
// Task.liveWait (persisted, unlike the requests), and its request carries the commit (RestartRequest.pull) so restart_server
// fast-forwards the server's checkout to origin/main first (autoPull.ts restartServer). Such a request stays out of the
// note: every boot whose commit holds the liveWait wakes the task to verify (agent.recover, bootWake `met`), whoever
// restarted; until then the task stays paused for the restart.
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import type { AgentInfo, PendingRequest, QuestionAnswer, Task } from "../../shared/types.ts";
import { taskRef } from "../../shared/taskRef.ts";
import { addEvent, DATA_DIR, db } from "./store.ts";
import { isWorking, pausedByOwner } from "./queue.ts";
import { splitAwait } from "./integrations/manifest.ts";
import { killScriptsSync } from "./scripts.ts";
import { clip, HttpError, now } from "./util.ts";
import { deleteEnvVar, envVar } from "./legacy.ts";
import { notLoadedLines } from "./extensions.ts";

export const RESTART_EXIT = 75; // server/supervisor.mjs
export const supervised = envVar("SUPERVISED") === "1"; // the pre-Dull supervisor sets ROUTINES_SUPERVISED
// Only the supervisor's own child is supervised: a server an agent or a test starts from here (it inherits this env) isn't.
deleteEnvVar("SUPERVISED");
const SERVER_DIR = path.resolve(import.meta.dirname, "..");
const NOTE_FILE = path.join(DATA_DIR, "restart.json");
const BOOT_TIMEOUT_MS = 45_000;
const OUTPUT_SETTLE_MS = 200; // the test boot answered: its last output may still be on its way through the pipe

/**
 * Why the server restarted; the next boot reads it once (agent.recover). byTaskIds = the tasks that asked (woken to
 * verify their change), reasons = each one's own reason. byTaskId: a note written before 2026-11-14 (one requester).
 * by "auto-pull": auto-pull's own restart (autoPull.ts apply): the boot tells the Dull agent which merged changes it
 * brought live (d-0174).
 */
export interface RestartNote {
  reason: string; byTaskIds?: string[]; reasons?: Record<string, string>; at: string; byTaskId?: string | null; by?: "auto-pull";
}

/**
 * A coordinator's request_restart, waiting for the Dull agent to restart at a safe moment. pull (d-0174): a worktree task's
 * merged commit: restart_server fast-forwards the server's checkout to origin/main first when its HEAD lacks it. A pull
 * request never goes into the note: the task's Task.liveWait wakes it at the boot that runs its commit.
 */
export interface RestartRequest { taskId: string; reason: string; at: string; pull?: string }

/** The Dull agent's pull_and_restart moved the checkout while tasks worked: pending like a request until it restarts. */
export interface PulledRestart { reason: string; at: string }

// ---------- pure ----------
/** The requests after `r` arrives: one per task (a repeat replaces its reason and keeps its place). */
export function withRequest(list: RestartRequest[], r: RestartRequest): RestartRequest[] {
  return list.some((x) => x.taskId === r.taskId) ? list.map((x) => (x.taskId === r.taskId ? r : x)) : [...list, r];
}

/** The tasks a note says asked for the restart (an old note: its single byTaskId). */
export const noteTaskIds = (n: RestartNote | null): string[] => (n ? n.byTaskIds ?? (n.byTaskId ? [n.byTaskId] : []) : []);

/**
 * The note a restart writes (pure): the requesters and their reasons, but not pull requests (a worktree task's merged
 * commit: its Task.liveWait wakes it at the boot that runs the commit, d-0174). by: auto-pull's own restart.
 */
export function restartNote(reason: string, asked: RestartRequest[], at: string, by?: RestartNote["by"]): RestartNote {
  const mine = asked.filter((r) => !r.pull);
  return { reason, byTaskIds: mine.map((r) => r.taskId), reasons: Object.fromEntries(mine.map((r) => [r.taskId, r.reason])), at, ...(by ? { by } : {}) };
}

/**
 * The Dull agent hears which tasks a boot woke to verify their merged change (their Task.liveWait met; recover). After
 * auto-pull's own restart it is woken (row + message: nobody else told it), after any other restart a row is enough. null:
 * none woken.
 */
export function liveMetText(woken: Pick<Task, "num" | "title">[], byAutoPull: boolean): { row: string; message: string | null } | null {
  if (!woken.length) return null;
  const names = woken.map((t) => `${taskRef(t.num)} "${t.title}"`).join(", ");
  const row = `${byAutoPull ? "Auto-pull's restart brought" : "The server now runs"} merged changes live: woken to verify ${names}`;
  return {
    row,
    message: byAutoPull
      ? `[Dull] ${row}. Auto-pull restarted the server once no task was working, and the boot ran their merged commits. ` +
        "No action is needed unless the owner asks."
      : null,
  };
}

/**
 * Whether a restart now would cut `t`'s work short: its coordinator is working (queue.ts isWorking), or one of its
 * sub-agents still is, e.g. a background one while the coordinator waits on the owner or on another agent's reply (a
 * restart kills it mid-work). Waiting on the owner alone is fine: a question card stays (cardsAfterBoot) and its answer
 * comes as a message; an approval or a plan is asked again after the boot. So is a paused task (its turn ended): the
 * boot wakes it again when it paused for the restart.
 */
export const busyForRestart = (t: Task, agents: AgentInfo[]) =>
  isWorking(t) || agents.some((a) => a.taskId === t.id && a.role === "subagent" && a.status === "working");

/** Wake the Dull agent: requests are pending and the number of busy tasks (busyForRestart) just dropped to zero (once per drop). */
export const wakeForRestart = (prevWorking: number, working: number, pending: number) => pending > 0 && prevWorking > 0 && working === 0;

/** What the Dull agent decides on: the pending requests, its own pull's restart, the tasks working now (busyForRestart) and those paused for it. */
export function restartStatusText(
  requests: RestartRequest[], tasks: Task[], agents: AgentInfo[], pull: PulledRestart | null = pulledRestart(),
): string {
  const title = (id: string) => tasks.find((t) => t.id === id)?.title ?? id;
  const working = tasks.filter((t) => busyForRestart(t, agents));
  const forRestart = tasks.filter((t) => t.status === "paused" && t.pausedFor === "restart");
  // a liveWait with no request (the checkout was held): only a restart that runs its merged commit wakes it, so it's no reason to restart
  const waitsOnly = (t: Task) => !!t.liveWait && !requests.some((r) => r.taskId === t.id);
  const paused = forRestart.filter((t) => !waitsOnly(t));
  const waiting = forRestart.filter(waitsOnly);
  const note = (t: Task) =>
    !isWorking(t) ? " (its sub-agents are still working)" : requests.some((r) => r.taskId === t.id) ? " (a requester, ending its turn)" : "";
  return [
    ...(requests.length || !pull ? [`Restart requests pending (${requests.length}):`] : []),
    ...requests.map((r) => `- "${title(r.taskId)}" (task:${r.taskId}): ${r.reason}${r.pull ? " (merged; needs the checkout fast-forwarded to origin/main)" : ""}`),
    ...(pull ? [`The Dull agent pulled ${pull.reason}: it restarts once no task is working.`] : []),
    working.length
      ? `Working now (${working.length}): ${working.map((t) => `"${t.title}" (task:${t.id})${note(t)}`).join(", ")}`
      : "No task is working now.",
    ...(paused.length ? [`Paused for the restart (woken after it): ${paused.map((t) => `"${t.title}" (task:${t.id})`).join(", ")}`] : []),
    ...(waiting.length
      ? [`Waiting for their merged change to go live (woken by the restart that runs it once the checkout has main; no reason to restart now): ` +
        waiting.map((t) => `"${t.title}" (task:${t.id})`).join(", ")]
      : []),
  ].join("\n");
}

/**
 * A task paused for the pending restart: a server line for it (an integration's news, agentMessages
 * deliverToCoordinator) waits in its queuedMessages and comes with the boot's wake, or when the restart is called off,
 * so it doesn't wake the task and hold the restart up. Agent and owner messages still wake it.
 */
export const heldForRestart = (t: Pick<Task, "status" | "pausedFor">) => t.status === "paused" && t.pausedFor === "restart";

/**
 * A task's boot (agent.recover): it goes to the queue with `message` first in its queuedMessages (null: none) and a system
 * `row`. waits (d-0174): the restart didn't bring its merged change (Task.liveWait): it stays paused for the restart, with
 * the row (agent.recover queues it only for server lines held for the restart; its turn end pauses for it again).
 */
export interface BootWake { message: string | null; row: string; waits?: true }

const INTERRUPTED = "Whatever was in flight was interrupted (a tool call, a command, running sub-agents): check where it got to before relying on it";

/**
 * What the boot does with a task (pure; null = it stays as it is). note = the restart's note (null: stopped by hand, a
 * crash, the PC restarted). again = a running task with no session yet whose scripts run again, or whose worktree is made
 * again (no message: the session it opens gets the task prompt).
 * - running / waiting: resumed, told why. A waiting task whose cards are all detached (an earlier boot) had ended its
 *   turn on them: it stays waiting, like a turn-ended task.
 * - a requester (note.byTaskIds, or `met`: its Task.liveWait commit is in the boot commit, d-0174) whose turn had ended
 *   (review, done, failed, queued, paused; not stopped, nor paused by the owner): woken to verify its change; paused for the
 *   restart, it then carries on with its open steps.
 * - paused for the restart with a liveWait the boot didn't meet: not woken (waits): it stays paused for the boot that runs it.
 * - paused for the restart (Task.pausedFor) without an unmet liveWait, on any boot: woken to carry on. A plain paused task,
 *   or one the owner paused, waits for a message.
 */
export function bootWake(
  t: Pick<Task, "id" | "status" | "startedAt" | "pausedFor" | "liveWait"> & { pending?: PendingRequest[] }, note: RestartNote | null,
  again: "scripts" | "worktree" | false = false, met = false,
): BootWake | null {
  const mine = met && t.liveWait ? t.liveWait.reason : note && noteTaskIds(note).includes(t.id) ? note.reasons?.[t.id] ?? note.reason : null;
  const onCards = t.status === "waiting" && !!t.pending?.length && t.pending.every((p) => p.detached);
  if (!onCards && (t.status === "running" || t.status === "waiting")) {
    const why = note ? `The server restarted (${note.reason})` : "The server stopped while this was running";
    const row = again === "scripts" ? "Running its scripts again." : again === "worktree" ? "Creating its worktree again." : "Resuming.";
    return { message: again ? null : resumeNote(note, mine, true), row: `${why}. ${row}` };
  }
  const forRestart = t.status === "paused" && t.pausedFor === "restart";
  if (mine !== null && t.startedAt && !pausedByOwner(t) && (onCards || ["review", "done", "failed", "queued", "paused"].includes(t.status)))
    return { message: resumeNote(note, mine, false, forRestart), row: "The server restarted with your change. Verifying it." };
  if (forRestart && t.liveWait && !met)
    return { message: null, row: "The server restarted without your merged change yet; waiting for the restart that brings it live.", waits: true };
  if (forRestart)
    return {
      message: `The Dull server restarted${note ? ` (${note.reason})` : ""} while you were paused for it. Carry on where you left off.`,
      row: "The server restarted. Carrying on.",
    };
  return null;
}

/**
 * A running task whose turn ended waiting only on its integration jobs (<id>_wait) keeps waiting across a boot: the jobs
 * run on the other side and their news wakes it. Not when it asked for this restart, or the boot cut work of its off (`cutOff`:
 * sub-agents, background shells, its worktree or scripts made again): then bootWake resumes it. Pure.
 */
export function keepsFleetWait(t: Pick<Task, "id" | "status" | "awaiting">, note: RestartNote | null, cutOff: boolean): boolean {
  return t.status === "running" && !!t.awaiting?.length && t.awaiting.every((a) => !!splitAwait(a)) &&
    !cutOff && !noteTaskIds(note).includes(t.id);
}

/**
 * The message that resumes (wasWorking) or wakes a task after a boot; a requester (mine = its reason: it asked for this
 * restart, or its liveWait is met) is told to verify its change first.
 */
function resumeNote(r: RestartNote | null, mine: string | null, wasWorking: boolean, carryOn = false) {
  if (mine !== null) // only a boot whose port check passed (portCheck.ts) gets this far
    return `The server restarted with your change, and the new server answers on its port: ${mine}. ` +
      (carryOn ? "Verify it, then carry on with your open steps." : "Verify it, then report.") +
      (wasWorking ? ` You were still working when it restarted. ${INTERRUPTED}, then continue where you left off.` : "");
  return `${r ? `The Dull server restarted (${r.reason})` : "The Dull server stopped (stopped by hand, a crash, or the PC restarted)"} ` +
    `while you were working, and this message resumes your session. ${INTERRUPTED}, then continue where you left off.`;
}

/** Boot (agent.recover): question cards stay, detached (their tool calls ended with the server); approvals and plans go (asked again). */
export const cardsAfterBoot = (pending: PendingRequest[]): PendingRequest[] =>
  pending.filter((p) => p.kind === "question").map((p) => ({ ...p, detached: true }));

/** The name of the sub-agent that asked `p` (agentId "sub:…"); undefined when the coordinator asked. */
export const subAsker = (p: PendingRequest, nameOf: (agentId: string) => string | undefined) =>
  p.agentId?.startsWith("sub:") ? nameOf(p.agentId) ?? "sub-agent" : undefined;

const firstLine = (q: { question: string }) => `"${clip(q.question.trim().split("\n")[0].trim(), 200)}"`;

/** A card's questions: each one's first line, header and option labels. */
const cardText = (p: PendingRequest) =>
  (p.questions ?? []).map((q) => {
    const extra = [q.header, q.options?.length ? `options: ${q.options.map((o) => o.label).join(", ")}` : ""].filter(Boolean).join("; ");
    return `${firstLine(q)}${extra ? ` (${extra})` : ""}`;
  }).join(" and ");

/**
 * Appended to a coordinator's first message in a new session (agent.ts open) while the task holds detached question
 * cards: what is still open and who asked, and not to ask again. null when there are none.
 */
export function openCardsNote(cards: PendingRequest[], nameOf: (agentId: string) => string | undefined): string | null {
  const open = cards.filter((p) => p.detached);
  if (!open.length) return null;
  const line = (p: PendingRequest) => {
    const sub = subAsker(p, nameOf);
    return `- ${sub ? `Your sub-agent "${sub}" asked` : "You asked"} ${cardText(p)}${sub ? ". It stopped with the restart." : ""}`;
  };
  const ended = open.length === 1 ? "that AskUserQuestion tool call, but the card stays" : "those AskUserQuestion tool calls, but the cards stay";
  return [
    "[Dull] Still open for the owner, from before the server restart:",
    ...open.map(line),
    `The restart ended ${ended} open in Dull for the owner. Don't ask again: the answer comes to you as a message. ` +
      "Meanwhile carry on with work that doesn't need it, or end your turn.",
  ].join("\n");
}

const askedBy = (asker?: string) => (asker ? `the question your sub-agent "${asker}" asked` : "the question you asked");

/**
 * The message that brings the owner's answer to a detached card (agent.ts respond). asker: the sub-agent that asked
 * (subAsker). A free-form response replaces the picks, like the CLI does.
 */
export function answeredCardNote(req: PendingRequest, answer: QuestionAnswer, asker?: string): string {
  const qs = req.questions ?? [];
  const lines = answer.response
    ? [...qs.map((q) => `- ${firstLine(q)}`), `Their reply, in their own words: ${answer.response}`]
    : qs.map((q) => {
      const note = answer.annotations?.[q.question]?.notes;
      return `- ${firstLine(q)}: ${answer.answers[q.question] ?? "(no answer)"}${note ? ` (note: ${note})` : ""}`;
    });
  return [
    `[Dull] The owner answered ${askedBy(asker)} before the server restart. The restart ended that tool call, so the answer comes as this message:`,
    ...lines,
    asker ? `"${asker}" stopped with the restart: carry its work on with this answer. Don't ask again.` : "Carry on with this answer. Don't ask again.",
  ].join("\n");
}

/** The message when the owner declines a detached card (agent.ts respond); note = theirs. */
export function declinedCardNote(req: PendingRequest, note: string | undefined, asker?: string): string {
  return [
    `[Dull] The owner declined to answer ${askedBy(asker)} before the server restart: ${(req.questions ?? []).map(firstLine).join(", ")}.` +
      (note ? ` Their note: ${note}` : ""),
    asker ? `"${asker}" stopped with the restart: carry its work on without this answer. Don't ask it again.` : "Carry on without it. Don't ask it again.",
  ].join("\n");
}

// ---------- requests ----------
let requests: RestartRequest[] = [];
/** The pending requests (a deleted task's request is dropped). */
export const restartRequests = () => requests.filter((r) => db.tasks.some((t) => t.id === r.taskId));
/** pull: a worktree task's merged commit (RestartRequest.pull). */
export const addRestartRequest = (taskId: string, reason: string, pull?: string) => {
  requests = withRequest(requests, { taskId, reason, at: now(), ...(pull ? { pull } : {}) });
};
export const clearRestartRequests = () => { requests = []; pulled = null; };
/** Drops these tasks' requests (restart_server couldn't bring main in for their merged commits, autoPull.ts restartServer). */
export const dropRestartRequests = (taskIds: string[]) => { requests = requests.filter((r) => !taskIds.includes(r.taskId)); };

let pulled: PulledRestart | null = null;
export const setPulledRestart = (reason: string) => { pulled = { reason, at: now() }; };
export const pulledRestart = () => pulled;
/** New starts wait and ending turns pause (agent.ts): a coordinator asked for a restart, or the Dull agent's pull needs one. */
export const restartPending = () => restartRequests().length > 0 || !!pulled;

let busy = false;
export const restarting = () => busy;

let pulling = false;
/** Auto-pull (autoPull.ts) is pulling: new starts wait until it restarts or ends. */
export const pullInProgress = () => pulling;
export const setPullInProgress = (v: boolean) => { pulling = v; };

let moving: string | null = null;
/** The checkout merge sync (mergeSync.ts) is fast-forwarding, or null: new starts wait, restarts wait for it (waitForCheckout). */
export const checkoutMoving = () => moving;
export const setCheckoutMoving = (root: string | null) => { moving = root; };

const CHECKOUT_WAIT_MS = 2 * 60_000;
/** Waits while merge sync moves a checkout: null once none moves, else the refusal text after `ms`. */
export async function waitForCheckout(ms = CHECKOUT_WAIT_MS): Promise<string | null> {
  for (const end = Date.now() + ms; moving; await new Promise((r) => setTimeout(r, 500)))
    if (Date.now() >= end) return `A merge fast-forward is still moving ${moving}; try again in a minute.`;
  return null;
}

/**
 * Preflight, then exit for the supervisor after `delayMs` (time for the reply to reach the caller). The pending requests
 * go into the note, so their tasks are woken after the boot (pull requests don't: restartNote). Throws 409 with the reason
 * when it can't: the server keeps running and the requests stay (the caller decides). While auto-pull pulls, only its own
 * restart (fromPull) goes; "auto-pull" = auto-pull's own (apply), marked in the note. A merge fast-forward is waited for, up
 * to `waitMs`.
 */
export async function restart(reason: string, delayMs: number, fromPull: boolean | "auto-pull" = false, waitMs = CHECKOUT_WAIT_MS) {
  const still = fromPull ? null : await waitForCheckout(waitMs);
  if (still) throw new HttpError(409, still);
  if (pulling && !fromPull) throw new HttpError(409, "Auto-pull is pulling; it restarts the server itself when done.");
  if (!supervised) throw new HttpError(409, "The server wasn't started with bun start (the supervisor), so it can't come back by itself. Restart it by hand.");
  if (busy) throw new HttpError(409, "A restart is already under way.");
  busy = true;
  try {
    const failed = await preflight();
    if (failed) throw new HttpError(409, `The server kept running: the new code failed the preflight.\n${failed}`);
  } catch (e) {
    busy = false;
    throw e;
  }
  const asked = restartRequests();
  if (pulled) reason = `${reason}; the Dull agent pulled ${pulled.reason}`;
  const note = restartNote(reason, asked, now(), fromPull === "auto-pull" ? "auto-pull" : undefined);
  fs.writeFileSync(NOTE_FILE, JSON.stringify(note));
  for (const id of noteTaskIds(note)) addEvent(id, { kind: "system", text: "Restarting the server with your change in a few seconds" });
  console.log(`Restarting (${reason})`);
  setTimeout(() => exitNow(RESTART_EXIT), delayMs);
}

/** recover(): the note of the restart that just happened, or null (stopped by hand, a crash, the PC restarted). */
export function takeRestartNote(): RestartNote | null {
  try {
    const note = JSON.parse(fs.readFileSync(NOTE_FILE, "utf8")) as RestartNote;
    fs.rmSync(NOTE_FILE);
    return note;
  } catch {
    return null;
  }
}

/**
 * Exit without touching task statuses, so the next boot resumes them. First kill everything this server started, each
 * tree while it is intact: Claude Code's shells (an agent's running command) don't end with the server by themselves
 * (tested 2026-11-13), and the SDK kills its own process on exit, which would leave them orphaned. Running script steps
 * (scripts.ts) go first: what Git Bash forked off them is outside the server's Windows tree. On macOS and Linux running
 * services (services.ts) and their trees are spared: the next boot adopts them. On Windows they go too.
 */
export function exitNow(code: number): never {
  killScriptsSync();
  if (process.platform === "win32")
    spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
      `Get-CimInstance Win32_Process -Filter "ParentProcessId=${process.pid}" | Where-Object { $_.ProcessId -ne $PID } | ForEach-Object { taskkill /PID $_.ProcessId /T /F *> $null }`]);
  else killPosix(descendants(psTable(), process.pid, servicePids()));
  process.exit(code);
}

const servicePids = () => new Set(db.tasks.flatMap((t) => (t.services ?? []).filter((s) => s.state === "running").map((s) => s.pid)));

/**
 * Every process below rootPid in `ps -A -o pid=,ppid=` output (one "pid ppid" pair per line), children before
 * grandchildren. Collected once from a snapshot, so a tree whose parent dies mid-kill is still found. A pid in `skip`
 * is never listed, and neither is anything below it.
 */
export function descendants(psText: string, rootPid: number, skip: ReadonlySet<number> = new Set()): number[] {
  const kids = new Map<number, number[]>();
  for (const line of psText.split("\n")) {
    const [pid, ppid] = line.trim().split(/\s+/).map(Number);
    if (!Number.isInteger(pid) || !Number.isInteger(ppid) || pid === rootPid) continue;
    kids.set(ppid, [...(kids.get(ppid) ?? []), pid]);
  }
  const out: number[] = [];
  const seen = new Set([rootPid, ...skip]);
  for (let todo = [rootPid]; todo.length; ) {
    for (const kid of kids.get(todo.shift()!) ?? []) {
      if (seen.has(kid)) continue;
      seen.add(kid);
      out.push(kid);
      todo.push(kid);
    }
  }
  return out;
}

const psTable = () => spawnSync("ps", ["-A", "-o", "pid=,ppid="], { encoding: "utf8" }).stdout ?? "";

function killPosix(pids: number[]) {
  for (const pid of pids) try { process.kill(pid, "SIGKILL"); } catch { /* gone */ }
}

// ---------- preflight ----------

/** null when the new code type-checks and boots; else what went wrong (the tail of the output). */
async function preflight(): Promise<string | null> {
  return (await typeCheck()) ?? smokeBoot();
}

/** The server's type-check alone (about a second): request_restart runs it so a broken change is reported at once. */
export async function typeCheck(): Promise<string | null> {
  const tsc = await run([path.join(SERVER_DIR, "node_modules/typescript/bin/tsc"), "--noEmit", "-p", SERVER_DIR], 120_000);
  return tsc.code === 0 ? null : `Type-check failed:\n${tail(tsc.out)}`;
}

function run(args: string[], timeoutMs: number): Promise<{ code: number | null; out: string }> {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, args, { cwd: SERVER_DIR, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (out += d));
    const timer = setTimeout(() => killTree(p.pid), timeoutMs);
    p.on("close", (code) => { clearTimeout(timer); resolve({ code, out }); });
  });
}

/**
 * The test boot answered; `out` = what it printed. It still fails the preflight when an extension on disk didn't load
 * (extensions.ts loadExtensions logs each one): the restarted server would run without it, tasks included.
 */
export function bootVerdict(out: string): string | null {
  const lines = notLoadedLines(out);
  if (!lines.length) return null;
  return `The new server boots without ${lines.length === 1 ? "an extension" : `${lines.length} extensions`} found on disk:\n${lines.join("\n")}`;
}

/**
 * Boot the new code on a spare port with empty temp data (no tasks, so no agents start) and wait for it to answer.
 * Extensions load as on the live server (the env is inherited): one that doesn't load fails it (bootVerdict).
 */
async function smokeBoot(): Promise<string | null> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dull-preflight-")); // no "creds" in the path (the guard)
  const data = path.join(dir, "data");
  const secrets = path.join(dir, "secrets");
  fs.mkdirSync(data);
  fs.mkdirSync(secrets);
  const port = await freePort();
  // On loopback, whatever DULL_HOST the live server has: bound to a LAN / VPN address it wouldn't answer the probe below.
  const env: NodeJS.ProcessEnv = {
    ...process.env, PORT: String(port), DULL_HOST: "127.0.0.1", DULL_DATA: data, DULL_SECRETS_DIR: secrets, DULL_SUPERVISED: "",
  };
  delete env.ROUTINES_HOST;
  const p = spawn(process.execPath, ["src/index.ts"], { cwd: SERVER_DIR, env, stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  p.stdout.on("data", (d) => (out += d));
  p.stderr.on("data", (d) => (out += d));
  try {
    const deadline = Date.now() + BOOT_TIMEOUT_MS;
    while (Date.now() < deadline) {
      if (p.exitCode !== null) return `The new server stopped while booting (code ${p.exitCode}):\n${tail(out)}`;
      const up = await fetch(`http://127.0.0.1:${port}/api/auth`, { signal: AbortSignal.timeout(2000) }).then((r) => r.ok, () => false);
      if (up) {
        await new Promise((r) => setTimeout(r, OUTPUT_SETTLE_MS));
        return bootVerdict(out);
      }
      await new Promise((r) => setTimeout(r, 400));
    }
    return `The new server didn't answer within ${BOOT_TIMEOUT_MS / 1000}s:\n${tail(out)}`;
  } finally {
    killTree(p.pid);
    try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); } catch { /* temp; ignore */ }
  }
}

export function killTree(pid: number | undefined) {
  if (!pid) return;
  if (process.platform === "win32") spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore" });
  else killPosix([pid, ...descendants(psTable(), pid)]);
}

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const s = net.createServer().once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address() as net.AddressInfo;
      s.close(() => resolve(port));
    });
  });

const tail = (s: string, lines = 30) => s.trim().split(/\r?\n/).slice(-lines).join("\n");
