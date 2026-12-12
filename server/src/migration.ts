// Migrating a started task to another computer (docs/MACHINES.md §11; owner, 2026-11-15). Pure: whether a request may
// migrate (migrationFor), what each event does to a migration (decide), the timings, and the texts the coordinator, the
// next session and the task log get. agent.ts acts on it (migrate, cancelMigration, the session's handover, land).
import type {
  HandoverGit, MachineStatus, MigrationWhen, PortabilityHit, Project, RunnerUpdate, StepStatus, Task, TaskMigration, TaskStatus,
} from "../../shared/types.ts";
import { folderOn, taskMachine } from "../../shared/folders.ts";
import { gitLine, hitLine } from "./portable.ts";
import { hhmm, LOCAL_NAME } from "./util.ts";
import { envVar, startsWithMarked } from "./legacy.ts";

// ---------- timings ----------
/** GRACE: a busy turn's time before the app interrupts it; HANDOVER: a turn of its own to confirm; MOVING: the confirming turn's end. */
export interface MigrationTimings { grace: number; handover: number; moving: number }

/** 2 min / 3 min / 1 min; DULL_MIGRATE_GRACE_MS / _HANDOVER_MS / _MOVING_MS override them (the e2e). */
export function migrationTimings(env: Record<string, string | undefined> = process.env): MigrationTimings {
  const ms = (v: string | undefined, fallback: number) => (Number(v) > 0 ? Number(v) : fallback);
  return {
    grace: ms(envVar("MIGRATE_GRACE_MS", env), 120_000),
    handover: ms(envVar("MIGRATE_HANDOVER_MS", env), 180_000),
    moving: ms(envVar("MIGRATE_MOVING_MS", env), 60_000),
  };
}

// ---------- the request ----------
/** A computer as a migrate request sees it (this PC: online, ok). */
export interface TargetInfo { name: string; status: MachineStatus; update: RunnerUpdate }

export interface MigrateContext {
  task: Pick<Task, "status" | "startedAt" | "projectId" | "machineId" | "migration" | "worktree">;
  project: Pick<Project, "name" | "path" | "machinePaths"> | null;
  /** The project is Dull itself (this PC only). */
  selfProject: boolean;
  /** A computer by id; null = unknown. */
  target: (id: string) => TargetInfo | null;
  at: string;
}

const WHENS: MigrationWhen[] = ["now", "agents", "opportunity", "step", "milestone"];
/** `when`s with no step-in while the task works: the coordinator (or its sub-agents finishing) picks the moment. */
export const isPatient = (when: MigrationWhen) => when === "opportunity" || when === "agents";
const MOVABLE: TaskStatus[] = ["running", "waiting", "queued", "paused"];

/** POST /api/tasks/:id/migrate { to, when?, whileOffline? } -> the migration to schedule, or why not (the 400's message). */
export function migrationFor(body: { to?: unknown; when?: unknown; whileOffline?: unknown }, c: MigrateContext): TaskMigration | string {
  const { task: t, project: p } = c;
  const to = typeof body.to === "string" ? body.to.trim() : "";
  const when = body.when ?? "now";
  const whileOffline = body.whileOffline ?? "keep";
  if (!to) return "Pick the computer to move it to (to).";
  if (!WHENS.includes(when as MigrationWhen)) return `when must be one of: ${WHENS.join(", ")}.`;
  if (whileOffline !== "keep" && whileOffline !== "pause") return 'whileOffline must be "keep" or "pause".';
  if (!t.startedAt) return "The task hasn't started: pick its computer in its setup instead.";
  if (!MOVABLE.includes(t.status)) return `A ${t.status} task can't move: only a running, waiting, queued or paused one.`;
  if (!p) return `A task without a project runs on ${LOCAL_NAME} only.`;
  if (c.selfProject) return `The Dull project runs on ${LOCAL_NAME} only.`;
  if (t.worktree) return `A task in a git worktree runs on ${LOCAL_NAME} only.`;
  if (t.migration) return `A migration to ${c.target(t.migration.to)?.name ?? t.migration.to} is already scheduled.`;
  const target = c.target(to);
  if (!target) return "Unknown computer.";
  const from = taskMachine(t);
  if (to === from) return `It already runs on ${target.name}.`;
  if (target.status === "revoked") return `${target.name} is revoked: pair it again first.`;
  if (target.update === "needed") return `${target.name} needs a runner update first.`;
  if (!folderOn(p, to)) return `${p.name} has no folder on ${target.name}.`;
  return { to, from, when: when as MigrationWhen, whileOffline, phase: "scheduled", at: c.at };
}

/** `when` applies now: `to` can take work, or the task may wait for it (pause). keep + offline = scheduled, not armed. */
export const isArmed = (m: Pick<TaskMigration, "whileOffline">, targetOnline: boolean) => targetOnline || m.whileOffline === "pause";

// ---------- what happens when ----------
export type LandHow = "confirmed" | "forced" | "direct";

/**
 * schedule = POST …/migrate, `to` came online (keep) or a session opened; report = the coordinator's report_progress; turn-end
 * = its turn ended (or its background sub-agents finished) with that status; deadline = stepInAt passed; source-offline = the
 * task's computer went away. (`to` going offline changes nothing: keep waits again at the next trigger, the rest go on.)
 */
export type MigrationEvent =
  | { kind: "schedule" }
  | { kind: "report"; stepId: string; status: StepStatus }
  | { kind: "turn-end"; status: TaskStatus }
  | { kind: "deadline" }
  | { kind: "source-offline" };

/** What agent.ts knows of the task and its coordinator's session. */
export interface MigrationView {
  status: TaskStatus;
  /** `to` can take work now (this PC always can). */
  targetOnline: boolean;
  /** busy = in a turn; idle = open between turns; none = no live session (asleep, queued, autopilot). */
  session: "busy" | "idle" | "none";
  /** No session, and a message may wake one now (its computer online, nothing blocks a message, not queued). */
  canWake: boolean;
  /** Scripts run before any session (autopilot): nobody to ask, nothing to move until a session opens or it finishes. */
  autopilot: boolean;
  /** handover: the request reached this session; it was its own turn (pushed while idle, at a turn end, or a wake). */
  delivered: boolean;
  ownTurn: boolean;
  /** handover: the app interrupted the turn and waits for its result. */
  interrupting: boolean;
  /** handover: the request pushed as its own turn still waits in the session's input behind another message's turn. */
  requestQueued: boolean;
}

/**
 * request = ask the coordinator to hand over: via tool = on the result of its next mcp__dull__* call (never pushed into a
 * busy turn: it would only be seen at its end), push = as its own turn into the idle session, wake = open one for it;
 * stepInMs = when the app steps in (null: never, the coordinator picks its moment). interrupt = the busy turn ran out of
 * grace. land = move it to `to` now. drop = the task finished: no migration.
 */
export type MigrationAction =
  | { do: "none" }
  | { do: "request"; via: "tool" | "push" | "wake"; stepInMs: number | null }
  | { do: "interrupt"; stepInMs: number }
  | { do: "land"; how: LandHow }
  | { do: "drop" };

const NONE: MigrationAction = { do: "none" };
const STEP_ENDS: StepStatus[] = ["done", "skipped", "failed"];

/** The rules of docs/MACHINES.md §11.2–§11.4 (confirm and cancel are plain guards in agent.ts). */
export function decide(m: TaskMigration, e: MigrationEvent, v: MigrationView, t: MigrationTimings): MigrationAction {
  const armed = isArmed(m, v.targetOnline);
  const working = v.autopilot || v.status === "running" || v.status === "waiting";
  // A task that isn't working moves at once whatever `when` says; opportunity and agents have no deadline while it works.
  const stepIn = (own: boolean, stillWorking: boolean) => (isPatient(m.when) && stillWorking ? null : own ? t.handover : t.grace);
  const push = (stillWorking: boolean): MigrationAction => ({ do: "request", via: "push", stepInMs: stepIn(true, stillWorking) });
  switch (e.kind) {
    case "schedule":
      if (m.phase !== "scheduled" || !armed || v.autopilot) return NONE;
      if (working && (m.when === "step" || m.when === "milestone")) return NONE; // its next report is the moment
      if (v.session === "busy") return { do: "request", via: "tool", stepInMs: stepIn(false, true) };
      if (v.session === "idle") return push(working);
      return v.canWake ? { do: "request", via: "wake", stepInMs: t.handover } : { do: "land", how: "direct" };
    case "report": {
      if (m.phase !== "scheduled" || !armed) return NONE;
      const moment = m.when !== "step" || (e.stepId !== "task" && STEP_ENDS.includes(e.status)); // "task" = progress.ts TASK_STEP
      return moment ? { do: "request", via: "tool", stepInMs: stepIn(false, true) } : NONE;
    }
    case "turn-end": {
      if (e.status === "done") return { do: "drop" };
      if (m.phase === "moving") return { do: "land", how: "confirmed" };
      const still = e.status === "running" || e.status === "waiting"; // background sub-agents, an awaited reply, an ask
      if (m.phase === "scheduled") return armed && !still ? push(false) : NONE;
      if (m.phase !== "handover" || v.requestQueued) return NONE; // a queued request: its own turn comes next
      // not delivered yet (the turn ended first), or a busy turn ended without confirming: now as its own turn
      if (!v.delivered || (!v.ownTurn && !still)) return push(still);
      // its own turn ended without a confirm and nothing works on: no point waiting (opportunity / agents: no deadline at all)
      return v.ownTurn && !still ? { do: "land", how: "forced" } : NONE;
    }
    case "deadline":
      if (m.phase === "moving") return { do: "land", how: "confirmed" }; // the confirming turn didn't end: closed now
      if (m.phase !== "handover") return NONE;
      if (v.ownTurn || v.interrupting) return { do: "land", how: "forced" };
      if (v.session === "busy") return { do: "interrupt", stepInMs: t.handover };
      if (v.session === "idle") return { do: "request", via: "push", stepInMs: t.handover };
      return { do: "land", how: v.delivered ? "forced" : "direct" };
    case "source-offline":
      return m.phase === "handover" || m.phase === "moving" || (m.phase === "scheduled" && armed)
        ? { do: "land", how: m.sync ? "confirmed" : "direct" } : NONE;
  }
}

// ---------- texts ----------
export interface RequestText {
  from: string;
  to: string;
  when: MigrationWhen;
  /** The task is still working (a turn in flight): `when` shapes the lead; else it hands over now. */
  working: boolean;
  stepInAt?: string;
  interrupted?: boolean;
  /** The project's folder on `from` (the diary's paths are mapped from it). */
  fromFolder?: string;
}

/** The hidden message that asks the coordinator to hand over (on a tool result, pushed, or waking it). */
export function requestText(r: RequestText): string {
  const lead = r.interrupted ? "The app interrupted your turn for this: hand over now."
    : !r.working ? "Hand over now."
    : r.when === "agents" ? "Start no new sub-agents and let the running ones finish (until then carry on with your own work); once none is running, hand over:"
    : r.when === "opportunity" ? "Hand over at your next clean moment (the edit or step you are in finished); until then carry on with the task. When you are ready:"
    : r.when === "step" ? "Your step just ended: hand over now, before you start the next one."
    : r.when === "milestone" ? "At this milestone report: hand over now."
    : "Hand over now: finish only what you are in the middle of.";
  const subAgents = r.when === "agents" ? "" : " Background sub-agents still running: ask each one (SendMessage) to save its notes file and " +
    "commit its own paths now (git commit -- <paths>), give them about a minute, then stop the ones still running (TaskStop); closing " +
    "this session ends them.";
  const folder = r.fromFolder ? `Dull maps ${r.fromFolder} to the folder on ${r.to}` : `Dull maps the project folder to the one on ${r.to}`;
  return [
    `[Dull] Migration: the owner is moving this task from ${r.from} to ${r.to}, where a fresh session continues it from your diary. ${lead}`,
    `1. Finish only the edit you are in and start nothing new.${subAgents}`,
    "2. Make what the next session needs travel with the repo: scripts from your session scratchpad that later steps still run go " +
    "into the repo's tools folder (the project's runtime, repo-relative paths, lint-clean); gitignored state the work relies on (a " +
    "mirror, a cache, downloads) needs a committed command that rebuilds it. Throwaway probes stay behind.",
    `3. Commit your work (a WIP commit is fine) and push it to the project's remote so ${r.to} can pull it, on a branch of its own if ` +
    "it isn't on one. confirm_migration checks the push: it refuses while commits are off the remote, unless you pass unpushed with why.",
    "4. Bring your brief (diary) up to date with mcp__dull__update_brief { goal, now, done, remaining, decisions, facts, openQuestions } " +
    "(arrays of one-line strings), including the branch and the last commit: the next session knows only the diary. Write paths " +
    `repo-relative (${folder}) and name the rebuild commands for gitignored state.`,
    "5. Then call mcp__dull__confirm_migration { sync } (sync = one line: how the next session gets the work, e.g. \"pushed feat/x " +
    `(abc1234) to origin\", \"nothing to sync\", \"no remote: work only on ${r.from}\"; add unpushed = why, only if you can't push) and ` +
    "end your turn with one line.",
    ...(r.stepInAt ? [`The app steps in at ${hhmm(r.stepInAt)}: then the task moves without your handover, and work not committed and pushed stays on ${r.from}.`] : []),
  ].join("\n");
}

/** The continuation's lead for the fresh session on `to` (instead of briefs.ts RESET_LEAD); the migrated note ends it. */
export const MIGRATION_LEAD =
  "[Dull] You are continuing in a fresh session on another computer: the owner migrated this task (the note at the end " +
  "says from where and how the work comes over). Your diary (brief) and the state below are what you know now; continue from " +
  "them (re-read files before you edit them). Keep the diary current as you go.";

/**
 * What differs on the new computer (d-0070), listed in the migrated note: OS, folder, the repo at the handover, CLIs and
 * paths missing here, the project's machine check, portability findings, the notes folder. toFolder = the note's folder.
 */
export interface MigrationDelta {
  fromOs: string;
  toOs: string;
  fromFolder: string;
  toFolder: string;
  git?: HandoverGit;
  unpushed?: string;
  toolsMissing: string[];
  /** Run on `to` at the confirm (ok or not); ran false = the project has one but it didn't run; null = the project has none. */
  check: { command: string; ok: boolean; output: string } | { command: string; ran: false } | null;
  /** Absolute paths in the (mapped) diary that can't exist here. */
  foreign: string[];
  hits: PortabilityHit[];
  /** The diary's paths were mapped from fromFolder to toFolder. */
  briefMapped: boolean;
  notes: { state: "carried"; dir: string; count: number } | { state: "left"; why: string; fromDir: string } | { state: "carrying" } | null;
}

/** Findings the migrated note lists. */
const NOTE_HITS = 8;

/** The migrated note's "Machine differences" lines (each "- …"; only those with content). */
function deltaLines(d: MigrationDelta, from: string): string[] {
  const out: string[] = [];
  if (d.toOs) out.push(`- This computer: ${d.toOs}${d.fromOs ? ` (you were on ${d.fromOs})` : ""}.`);
  if (d.toFolder && d.fromFolder && d.toFolder !== d.fromFolder) {
    out.push(`- Project folder: ${d.toFolder} (was ${d.fromFolder})${d.briefMapped ? "; paths in your diary were mapped" : ""}.`);
  }
  if (d.git) out.push(`- Repo at the handover: ${gitLine(d.git)}.${d.unpushed ? ` Not pushed: ${d.unpushed}.` : ""}`);
  else if (d.unpushed) out.push(`- Not pushed at the handover: ${d.unpushed}.`);
  if (d.toolsMissing.length) out.push(`- CLI tools not found here: ${d.toolsMissing.join(", ")}.`);
  const c = d.check;
  if (!c) {
    out.push("- This project has no machine check yet (Project › Machine check): if something the work needs is missing here " +
      "(a browser or GPU, a CLI, gitignored state), say so to the owner in one line.");
  } else if ("ran" in c) {
    out.push(`- Run the project's machine check first: \`${c.command}\` (what this computer lacks, and how to rebuild missing state).`);
  } else if (c.ok) {
    out.push(`- Machine check (\`${c.command}\`) here said:\n\`\`\`\n${c.output}\n\`\`\``);
  } else if (c.output.includes("\n") || c.output.length > 200) {
    out.push(`- Machine check (\`${c.command}\`) didn't pass here: run it after you pull (this clone may predate it). It said:\n\`\`\`\n${c.output}\n\`\`\``);
  } else {
    out.push(`- Machine check (\`${c.command}\`) didn't run here (${c.output}): run it after you pull (this clone may predate it).`);
  }
  if (d.foreign.length) out.push(`- Paths in your diary that don't exist here: ${d.foreign.join(", ")}: rebuild them or use repo-relative ones.`);
  if (d.hits.length) {
    const more = d.hits.length > NOTE_HITS ? `; and ${d.hits.length - NOTE_HITS} more` : "";
    out.push(`- Portability issues the handover left (fix them first): ${d.hits.slice(0, NOTE_HITS).map(hitLine).join("; ")}${more}.`);
  }
  const n = d.notes;
  if (n?.state === "carried") out.push(`- Your notes folder: ${n.dir} (${n.count} file${n.count === 1 ? "" : "s"} from ${from}).`);
  else if (n?.state === "left") out.push(`- Your notes stayed on ${from} (${n.fromDir})${n.why ? `: ${n.why}` : ""}.`);
  else if (n?.state === "carrying") out.push(`- Your notes folder is on its way from ${from}.`);
  return out;
}

const MIGRATED = "[Dull] You are continuing on";
/** The first queued message of a landed task: where it is now, how the work comes over, and (delta) what differs here. */
export function migratedNote(n: { from: string; to: string; folder: string; how: LandHow; sync?: string; delta?: MigrationDelta }): string {
  const how = n.how === "confirmed" ? `Your previous session handed over: “${n.sync ?? "nothing to sync"}”.`
    : n.how === "forced" ? `Your previous session didn't confirm the handover (the app stepped in), so work it hadn't committed and pushed may be only on ${n.from}.`
    : `Your previous session had ended; work it hadn't committed and pushed may be only on ${n.from}.`;
  const note = [
    `${MIGRATED} ${n.to} in a fresh session: the owner migrated this task from ${n.from}. Your folder there: ${n.folder}.`,
    how,
    "Bring the work over first (git fetch, the branch and commits your diary names, git status), then continue the task where it " +
    "left off. If work is missing, say so to the owner in one line.",
  ].join(" ");
  const lines = n.delta ? deltaLines(n.delta, n.from) : [];
  return lines.length ? `${note}\n\nMachine differences:\n${lines.join("\n")}` : note;
}
export const isMigratedNote = (s: string) => startsWithMarked(s, MIGRATED); // also a pre-Dull queued note

/** Cancelled after the request reached the coordinator / after the handover (the task waited on `to`). */
export const cancelNote = (to: string) => `[Dull] The owner cancelled the migration to ${to}: carry on here.`;
export const stayNote = (to: string, from: string, folder: string) =>
  `[Dull] The owner cancelled the migration to ${to}: you stay on ${from}, in ${folder}. Continue where your previous ` +
  "session left off (your diary says where the work is).";

/** The owner's open requests when the app interrupts the turn. */
export const migratingDenial = (to: string) => `The owner is migrating this task to ${to}; ask again after the move if still needed.`;

// rows (task log, quiet system rows)
const WHEN_ROW: Record<MigrationWhen, string> = { now: "now", agents: "after the running sub-agents", step: "next step", milestone: "next milestone", opportunity: "when the agent is ready" };
export function scheduledRow(m: Pick<TaskMigration, "when" | "whileOffline">, to: string, targetOnline: boolean): string {
  const offline = targetOnline ? "" : m.whileOffline === "keep" ? ` · after ${to} is online` : ` · pauses until ${to} is online`;
  return `Migration to ${to} scheduled · ${WHEN_ROW[m.when]}${offline}`;
}
export const requestedRow = (to: string, stepInAt?: string) =>
  `Handover requested · migrating to ${to}${stepInAt ? ` · the app steps in at ${hhmm(stepInAt)}` : ""}`;
export const confirmedRow = (sync: string, git?: HandoverGit) => `Handover confirmed · ${sync}${git ? ` · ${gitLine(git)}` : ""}`;
export const INTERRUPTED_ROW = "The app interrupted the turn for the handover";
export const STEPPED_IN_ROW = "The app stepped in: no handover confirmed";
export const waitingRow = (to: string) => `Handed over · waiting for ${to}`;
export const migratedRow = (from: string, to: string, sync?: string) => `Migrated from ${from} to ${to}${sync ? ` · ${sync}` : ""}`;
export const cancelledRow = (to: string) => `Migration to ${to} cancelled`;
export const FINISHED_ROW = "Migration cancelled: the task finished";
