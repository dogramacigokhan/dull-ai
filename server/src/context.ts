// Context window tracking (AgentInfo.context) and the context-reset handoff rules (pure; agent.ts and dullAgent.ts
// act on them). No extra model calls: `used` comes from the latest main-loop response's usage, `max` from the SDK's
// modelUsage.contextWindow at each result. Also the sub-agents' limits and working notes (owner, 2026-11-20).
import path from "node:path";
import type { AgentContext, ContextResetSettings, Task } from "../../shared/types.ts";
import { waitsOnOwner } from "./progress.ts";
import { findTask, splitTaskMentions, taskRef } from "../../shared/taskRef.ts";

/** Until a result names the model's window. */
export const DEFAULT_CONTEXT_MAX = 200_000;

type UsageLike = { input_tokens?: number | null; cache_read_input_tokens?: number | null; cache_creation_input_tokens?: number | null } | null | undefined;

/** Tokens in the context at one response: input + cache read + cache creation (0 when the usage is missing). */
export function contextUsed(usage: UsageLike): number {
  if (!usage) return 0;
  return (usage.input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0);
}

/**
 * The session model's context window from a result's modelUsage (keyed by model id; sub-agents' models are in it too):
 * the entry for `model` (exact, else one whose key contains it or the other way round), else undefined.
 */
export function contextMax(modelUsage: Record<string, { contextWindow?: number }> | undefined, model: string | undefined): number | undefined {
  if (!modelUsage || !model) return undefined;
  const m = model.toLowerCase();
  const entry = modelUsage[model] ?? Object.entries(modelUsage).find(([key]) => key.toLowerCase().includes(m) || m.includes(key.toLowerCase()))?.[1];
  return entry?.contextWindow && entry.contextWindow > 0 ? entry.contextWindow : undefined;
}

/** "412k" */
export const kTokens = (n: number) => (n >= 1_000_000 ? `${+(n / 1_000_000).toFixed(2)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));

export const contextOf = (used: number, max: number, at: string): AgentContext => ({ used, max, at });

// ---------- context reset with a confirmed handoff (Settings.contextReset) ----------
/** What decides whether to ask an agent for a handoff now. */
export interface HandoffCheck {
  /** Latest context size (undefined = not known yet). */
  used: number | undefined;
  settings: ContextResetSettings;
  /**
   * turn-end = a turn just ended (threshold); milestone = a step boundary inside the turn (a report_progress call, threshold);
   * idle = the process is about to idle-close.
   */
  at: "turn-end" | "milestone" | "idle";
  /** The agent's turn is in progress: never mid-turn, except at a milestone (the request rides on the report's result). */
  turnActive: boolean;
  /** Background sub-agents still run (closing would kill them). */
  background: boolean;
  /** A request waits on the owner. */
  ownerPending: boolean;
  /** A handoff request is already out. */
  inFlight: boolean;
  /** This session was itself started by a reset and began at or above the threshold: another reset wouldn't shrink it. */
  startedAbove?: boolean;
  /** idle: already handed over at an idle close (not twice). */
  handedOver?: boolean;
}

/** Ask for a handoff now? turn-end / milestone: context ≥ tokens; idle: context ≥ idleMinTokens (small sessions just resume). */
export function handoffDue(c: HandoffCheck): boolean {
  if ((c.turnActive && c.at !== "milestone") || c.background || c.ownerPending || c.inFlight || !c.used) return false;
  if (c.at !== "idle") return c.settings.tokens > 0 && c.used >= c.settings.tokens && !c.startedAbove;
  return c.settings.idleHours > 0 && !c.handedOver && c.used >= c.settings.idleMinTokens;
}

/** A wake of a session handed over at an idle close: fresh (from the diary) once idleHours have passed, else resume. */
export function freshOnWake(handoffAt: string | undefined, at: string, idleHours: number): boolean {
  if (!handoffAt || idleHours <= 0) return false;
  return Date.parse(at) - Date.parse(handoffAt) >= idleHours * 3_600_000;
}

/**
 * After a confirmed threshold handoff: does the fresh session start at once? Yes while the task still has work of its own:
 * running, or a plain pause (steps still open), with no request on the owner, no awaited reply and no step reported waiting
 * (blocked on the owner, or the owner paused it). Not for review or done (the owner's turn), a pause for the server restart
 * (the restart wakes it), stopped, failed or waiting.
 */
export function continuesAfterHandoff(t: Pick<Task, "status" | "pausedFor" | "pending" | "awaiting" | "steps" | "reports">): boolean {
  if (t.pending.some((p) => !p.detached) || t.awaiting?.length || waitsOnOwner(t)) return false;
  return t.status === "running" || (t.status === "paused" && !t.pausedFor);
}

/**
 * A coordinator told a handoff is coming (handoffNotice) ended its turn in a plain pause with none due: its context fell
 * below the threshold (its own session auto-compacted at the hard limit) or the reset was turned off. It may have ended
 * the turn only to wait for the ask, so the app tells it to carry on instead of leaving the task paused.
 */
export function handoffWaitedFor(c: {
  noticed: boolean; used: number | undefined; settings: ContextResetSettings;
  task: Pick<Task, "status" | "pausedFor" | "pending" | "awaiting" | "steps" | "reports">;
}): boolean {
  return c.noticed && c.task.status === "paused" && continuesAfterHandoff(c.task) && !thresholdReached(c.used, c.settings);
}

/** The context is at or above the reset threshold (a threshold handoff can be due). */
export const thresholdReached = (used: number | undefined, s: ContextResetSettings) => s.tokens > 0 && !!used && used >= s.tokens;

/** The hidden message that asks for the handoff. milestone: asked at a step boundary, riding on report_progress's result. */
export function handoffRequest(kind: "threshold" | "idle", used: number, settings: ContextResetSettings, milestone = false): string {
  const why = kind === "threshold"
    ? `your session's context is ${kTokens(used)} tokens (the reset threshold is ${kTokens(settings.tokens)}), so the app will continue in a fresh session`
    : `your session is about to close for inactivity with ${kTokens(used)} tokens of context; a wake after ${settings.idleHours}h starts a fresh session`;
  return [
    `[Dull] Context handoff: ${why}. ${milestone ? "It is asked at this milestone (a step boundary). " : ""}Before anything else:`,
    "1. Bring your brief (diary) fully up to date with mcp__dull__update_brief { goal, now, done, remaining, decisions, facts, " +
    "openQuestions } (each an array of one-line strings: goal & plan, where things stand, finished work, what is left, decisions and " +
    "why, important facts / gotchas such as paths, commands, ids, open questions): everything a fresh session needs to carry on " +
    "without this conversation. Check that it answered \"Brief updated\".",
    "2. Then call mcp__dull__confirm_handoff { ready: true }. If you can't hand over right now (something the diary can't capture " +
    "yet), call it with ready: false and a one-line reason instead.",
    milestone
      ? "Do no other work and don't write to the owner: this is housekeeping. After the confirm, end your turn with one line; " +
        "a fresh session continues the task at once."
      : "Do no other work in this turn and don't write to the owner: this is housekeeping.",
  ].join("\n");
}

/**
 * The once-per-session note when the context is past the threshold but background sub-agents block the handoff (closing the
 * session would kill them): hold off on new ones, so the handoff can happen at the next milestone or turn end.
 */
export const handoffNotice = (used: number, settings: ContextResetSettings) =>
  `[Dull] Context: your session is at ${kTokens(used)} tokens, past the ${kTokens(settings.tokens)} reset threshold, so a ` +
  "context handoff is due. It needs a moment with no sub-agents running: don't start new background sub-agents unless the work " +
  "can't wait. Once the running ones finish, the app asks you to update your diary and hand over (at your next milestone report " +
  "or turn end). Keep working until the ask arrives; never end your turn just to wait for it. If your context gets compacted " +
  "first, no handoff is needed: carry on.";

/** The note after a turn end that waited for a handoff no longer due (handoffWaitedFor): carry on. */
export const handoffOffNote = (used: number | undefined, settings: ContextResetSettings) =>
  "[Dull] Context: no handoff is coming. " +
  (settings.tokens > 0
    ? `Your session is at ${kTokens(used ?? 0)} tokens, below the ${kTokens(settings.tokens)} reset threshold (its context was compacted). `
    : "The context reset was turned off. ") +
  "If you ended your turn to wait for the handoff, carry on with the task now. If you're waiting for the owner, report that " +
  "step waiting and end your turn in one line.";

/** System rows. */
export const resetRow = (used: number) => `Context reset · ${kTokens(used)} → fresh session · handed over via the diary`;
export const handedOverRow = (used: number, idleHours: number) => `Handed over via the diary · ${kTokens(used)} · a wake after ${idleHours}h starts fresh`;
export const postponedRow = (note: string | undefined) => `Handoff postponed: ${note?.trim() || "no confirmation"}`;
export const handoffOffRow = (used: number | undefined) => `No handoff due · context ${kTokens(used ?? 0)} · told to carry on`;

// ---------- sub-agents: small agents, working notes, soft ask, hard limit (owner, 2026-11-20) ----------
/**
 * Every current model has a 1M-token context window: the hard limit becomes CLAUDE_AUTOCOMPACT_PCT_OVERRIDE, a percentage
 * of the window. The CLI takes it of the window minus its output reserve (≈ 20k), so 45% compacts at ≈ 441k, not 450k.
 * Revisit if a model with another window is used for coordinators or sub-agents.
 */
export const MODEL_WINDOW = 1_000_000;
/** The hard limit stays this far above the coordinator's handoff threshold: the diary handoff comes first. */
const COMPACT_MARGIN = 50_000;

/** The hard limit in tokens (0 = off): compactTokens, raised to tokens + 50k while the coordinator's handoff is on. */
export function compactAt(s: ContextResetSettings): number {
  if (s.compactTokens <= 0) return 0;
  return Math.max(s.compactTokens, s.tokens > 0 ? s.tokens + COMPACT_MARGIN : 0);
}

/** CLAUDE_AUTOCOMPACT_PCT_OVERRIDE (1..100) for the hard limit; undefined = off (the CLI's own threshold). */
export function compactPct(s: ContextResetSettings): number | undefined {
  const at = compactAt(s);
  return at > 0 ? Math.min(100, Math.max(1, Math.round((at / MODEL_WINDOW) * 100))) : undefined;
}

/**
 * The env for a session's query(): the CLI reads it process-wide, so it also compacts every sub-agent of the session
 * (verified 2026-11-20, SDK 0.3.323: a Haiku sub-agent compacted at the override and got SessionStart "compact").
 */
export function compactEnv(s: ContextResetSettings): Record<string, string> {
  const pct = compactPct(s);
  return pct ? { CLAUDE_AUTOCOMPACT_PCT_OVERRIDE: String(pct) } : {};
}

/**
 * How many soft asks a sub-agent at `used` tokens is due: 1 past subAgentTokens, 2 halfway between it and the hard limit
 * (only while compaction is on and above the soft limit). 0 = off or below.
 */
export function subAgentAskLevel(used: number, s: ContextResetSettings): 0 | 1 | 2 {
  if (s.subAgentTokens <= 0 || used < s.subAgentTokens) return 0;
  const hard = compactAt(s);
  return hard > s.subAgentTokens && used >= (s.subAgentTokens + hard) / 2 ? 2 : 1;
}

/** Ask now? Each level once; a jump past both sends one ask (the caller then records the level it reached). */
export const subAgentAskDue = (used: number, s: ContextResetSettings, asked: number) => subAgentAskLevel(used, s) > asked;

/** The soft ask, added to the sub-agent's next step (PostToolUse additionalContext). */
export function subAgentAsk(used: number, s: ContextResetSettings): string {
  const hard = compactAt(s);
  return [
    `[Dull] Context: you're at ${kTokens(used)} tokens (soft limit ${kTokens(s.subAgentTokens)}), and every step re-reads all of it. ` +
    "At your next natural break (a sub-task done, tests green, or before starting a new area; not mid-edit):",
    "1. Bring your notes file up to date (findings with how they were verified, decisions, dead ends, files changed, what's left).",
    "2. Then, if what's left is more than a short finish, stop and hand back. Your final report says you stopped at the context " +
    "limit, what's done and verified, what's left, and where the notes are; the coordinator continues with a fresh agent. " +
    "If you're close to done, finish first.",
    ...(hard ? [`At about ${kTokens(hard)} tokens your context is compacted automatically; your notes file is what carries the details through.`] : []),
    "This overrides any project rule about context budgets.",
  ].join("\n");
}

/** After a sub-agent's auto-compaction (SessionStart "compact" additionalContext). */
export const COMPACTED_NOTE =
  "[Dull] Your context was just compacted. Re-read your notes file before continuing, and re-check anything in it that could have changed.";

/**
 * Where a task's working notes go. A local task: its app-owned folder (store.notesDir; reads and writes there never ask).
 * A paired machine: the server's path doesn't exist there and hooks don't cross, so a temp folder on that machine.
 */
export { remoteNotesDir } from "../../shared/runner.ts";

/** A Read / Write / Edit of a file inside the notes folder (the guard hook lets it through without asking). */
export function inNotes(tool: string, input: unknown, cwd: string, dir: string): boolean {
  const file = (input as { file_path?: unknown } | null)?.file_path;
  if (!["Read", "Write", "Edit", "MultiEdit"].includes(tool) || typeof file !== "string" || !file) return false;
  const rel = path.relative(dir, path.resolve(cwd, file));
  return !!rel && !rel.startsWith("..") && !path.isAbsolute(rel);
}

/**
 * Isolated sub-agents (d-0109; owner, 2026-12-03): coordinators merged their branches and left the trees behind, each with
 * its own node_modules. Dull lists leftovers at each milestone and removes finished sub-agents' clean, merged trees at the
 * task's end (worktreeSweep.ts).
 */
export const WORKTREE_RULES = [
  "- Let sub-agents share your working tree. Use Agent isolation \"worktree\" only when the main tree must stay frozen (a " +
  "build, emulator or dev server runs from it) or parallel agents edit the same files.",
  "- Right after merging a worktree sub-agent's branch, call mcp__dull__clean_worktrees; pass `paths` for trees you made " +
  "yourself. Before ending a turn, none of your finished sub-agents' trees or trees you made remain; one that " +
  "clean_worktrees refuses stays: name it in your report. Never touch another task's tree, even when `git worktree list` " +
  "shows it, and never remove a worktree with raw `git worktree remove`: with a node_modules junction or symlink inside, " +
  "on Windows it empties the linked folder.",
];

/** The coordinator's rules for its team ("Your team"): small sub-agents, and knowledge carried forward in notes. */
export const teamRules = (notesDir: string) => [
  "Keep sub-agents small: an agent's whole context is re-read on every call, so a long-lived agent costs far more per step than a fresh one.",
  "- Give each sub-agent one milestone it can finish in one go; split bigger work up front.",
  "- Once a sub-agent has reported back, give follow-up work to a fresh agent with a short brief. SendMessage a finished agent " +
  "only for a quick question about its own work.",
  "- If a sub-agent hands back at its context limit, continue with a fresh agent and pass it the notes file.",
  "- Dull's context limits (its ask that a sub-agent save its notes and hand back, and the automatic compaction) override any " +
  "project rule about context budgets.",
  ...WORKTREE_RULES,
  "Carry knowledge forward so nobody repeats the same research:",
  `- Give each sub-agent doing more than a quick lookup or a small edit a notes file under ${notesDir}/ (one per piece of work, ` +
  "e.g. settings-page.md). Pass it the earlier notes that matter for its work.",
  "- Notes are leads, not facts: they record what was found, where, and how it was checked. Before relying on anything that may " +
  "have changed since (code, data, build or device state), check it again with one targeted look. Don't redo an investigation a note already settled.",
  "- Keep durable conclusions in your brief (facts, decisions), so they survive your own context reset.",
];

/** Every sub-agent's notes rule (SubagentStart additionalContext; with a runner older than LIMITS_MIN_RUNNER in our own agents' prompts). */
export const notesRule = (notesDir: string) => [
  "[Dull] Working notes: for work beyond a quick lookup or a small edit, keep a notes file current (the one your brief names; " +
  `otherwise ${notesDir}/<short-name>.md, named in your final report). Write it for whoever continues after you: a fresh agent, ` +
  "or you after your context is compacted.",
  "- Findings, each with where (file:line, command, URL), how it was verified, and the commit or state it was checked against.",
  "- Decisions and why; dead ends and why they failed, so they aren't retried.",
  "- Files changed; what is done and verified; what is left, in order.",
  "Update it at natural breaks, not after every step, and keep it short (one line per item). Without a file-writing tool, put " +
  "these notes at the end of your final report instead. Notes from earlier agents are leads, not facts: before relying on one " +
  "that could have changed since, confirm it with one targeted check; don't redo an investigation a note already settled.",
].join("\n");

/** Every coordinator's rule on what travels between computers (d-0070, docs/MACHINES.md §11.6): only the repo does. */
export const TRAVEL_RULE =
  "- Tooling and state travel only through the repo (the task may move to another computer): throwaway probes stay in the " +
  "session scratchpad; a script a later step, agent or task runs again goes into the repo's tools folder (the project's " +
  "runtime, repo-relative paths, lint-clean, committed); gitignored state the work relies on gets a committed command that " +
  "rebuilds it; briefs, notes and sub-agent briefs use repo-relative paths.";

/** A running sub-agent's ask while its task hands over for a migration (PostToolUse additionalContext, once per sub-agent). */
export const migratingAsk = (to: string) =>
  `[Dull] This task is migrating to ${to}: save your notes file and commit your own work now (git commit -- <your paths>), ` +
  "then end with a short report; the coordinator stops you shortly.";

/** System rows. */
export const migratingAskRow = (name: string) => `Sub-agent ${name} · asked to save its notes for the migration`;
export const subAgentAskRow =(name: string, used: number) => `Sub-agent ${name} at ${kTokens(used)} · asked to save notes and hand back at a break`;
export const subAgentCompactedRow = (name: string) => `Sub-agent ${name} compacted its context · told to re-read its notes`;

/** One entry of a notes folder (agent.ts lists it with fs). */
export interface NotesEntry { name: string; dir: boolean }
type Named = Pick<Task, "id" | "num" | "title">;

const NAMED_MAX = 8;
const ENTRIES_MAX = 20;

/**
 * The tasks a task's text names (d-0042 refs, t_ ids) that left working notes, as a section of its first message (owner,
 * 2026-11-24: researchers kept rediscovering what an earlier task wrote down). `list(id)` = that task's notes folder ([]
 * when missing); `folder(id)` = its path. At most 8 tasks and 20 entries each; null when none has notes.
 */
export function namedNotesSection(
  text: string, selfId: string, tasks: readonly Named[], list: (id: string) => NotesEntry[], folder: (id: string) => string,
): string | null {
  const seen = new Set<string>([selfId]);
  const blocks: string[] = [];
  for (const part of splitTaskMentions(text)) {
    if (typeof part === "string" || blocks.length >= NAMED_MAX) continue;
    const t = findTask(tasks, part.mention);
    if (!t || seen.has(t.id)) continue;
    seen.add(t.id);
    const entries = list(t.id).slice().sort((a, b) => a.name.localeCompare(b.name));
    if (!entries.length) continue;
    const shown = entries.slice(0, ENTRIES_MAX).map((e) => (e.dir ? `${e.name}/` : e.name));
    const more = entries.length > ENTRIES_MAX ? ` (+${entries.length - ENTRIES_MAX} more)` : "";
    blocks.push(`- ${taskRef(t.num)} "${t.title}" (${t.id}): ${folder(t.id)}/\n  ${shown.join(", ")}${more}`);
  }
  if (!blocks.length) return null;
  return [
    "## Notes from the tasks named above",
    "Earlier tasks left working notes. Read the ones that matter before researching again (leads, not facts: re-check " +
    "anything that may have changed), and pass them to your sub-agents.",
    ...blocks,
  ].join("\n");
}
