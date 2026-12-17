// Shared contract between server/ and web/. Plain types only (no runtime code), so both sides can import it.

// ---------- projects ----------
export type ProjectKind = "unity" | "react-native" | "web" | "js-game" | "other";

export interface Project {
  id: string;
  name: string;
  /**
   * The project's folder on this PC (an absolute path, forward slashes: D:/Projects/MyGame or /Users/me/Projects/MyGame); "" = it has no
   * folder here (a project only on a paired machine). Inspect runs on this folder only. A project has a folder on at
   * least one computer: `path` or an entry of `machinePaths` (owner, 2026-11-15; docs/MACHINES.md §7).
   */
  path: string;
  /**
   * Its folder on each paired machine: Machine.id -> an absolute POSIX path there inside that machine's roots
   * (/Users/me/Projects/MyApp; not checked on this PC, the runner checks it again when a session opens). A task picks
   * one of the project's computers (Task.machineId). Absent / {} = only this PC.
   */
  machinePaths?: Record<string, string>;
  kind: ProjectKind;
  description: string;
  /** Only one agent turn may run at a time (e.g. Unity: one agent driving the Editor). Others wait in "queued". */
  exclusive: boolean;
  /** The owner's default routine for new tasks in this project (/new may preselect it); null/absent = none. */
  defaultRoutineId?: string | null;
  /**
   * The latest Inspect of this folder, stored by POST /api/projects/inspect (also when the project is added right
   * after one), so cards show the facts without a tap. Inspect itself still runs only on a tap (it starts a process).
   * Dropped when the project's path changes.
   */
  inspection?: StoredInspection;
  createdAt: string;
  /**
   * Auto-pull of the repo of its folder on this PC (owner, 2026-11-22; PRODUCT §11); absent = never. Not on the Dull project
   * (its setting is Settings.autoPull). PATCH takes { every } only; the rest is server-written.
   */
  autoPull?: ProjectPullSettings;
  /**
   * Machine check (owner, 2026-11-25, d-0070): a committed command, run with bash in the project's folder on a computer
   * (e.g. "bun tools/doctor.mjs"), that prints what this project needs from that computer and what is missing there:
   * runtimes and SDKs, browser / GPU, CLI tools, gitignored state (mirrors, caches) with the command that rebuilds it.
   * Read-only. Dull runs it on the target when a task migrates and puts its output in the migrated note. Absent = none.
   */
  machineCheck?: string;
  /**
   * The owner's claude.ai Project linked to this one (owner, 2026-12-12, d-0172): its uuid, lower case. Its task sessions
   * get env CLAUDE_PROJECT_UUID, so Claude Code's Projects tool reads that Project's instructions, docs and files (reads
   * go through without a card; project_write / project_delete keep the approval card). PATCH takes a claude.ai project
   * link (https://claude.ai/project/<uuid>) or the bare uuid; "" / null clears it; anything else is a 400. Absent = none.
   */
  claudeProject?: string;
  /**
   * The built-in Dull project (its folder is this app's repo): this PC only, can't be removed. Set by the server on
   * every project it sends (GET /api/state, SSE "project", POST / PATCH answers), never stored; absent = any other project.
   */
  self?: true;
}

/** Result of POST /api/projects/inspect: what the agent will see in that folder (no model call). */
export interface ProjectInspection {
  path: string;
  exists: boolean;
  suggestedName: string;
  suggestedKind: ProjectKind;
  hasClaudeMd: boolean;
  skills: string[];
  agents: string[];
  mcpServers: { name: string; status: string }[];
}

/** A ProjectInspection kept on its Project, with when it ran. */
export type StoredInspection = ProjectInspection & { at: string };

// ---------- models ----------
export type EffortLevel = "low" | "medium" | "high" | "xhigh" | "max";

/**
 * Who a model setting is for (owner's policy, docs/PRODUCT.md §5):
 * coordinator - the agent that runs a task (and the Dull agent)   opus · xhigh
 * coding      - coding sub-agents ("coder")                           opus · xhigh
 * research    - reading / research / exploration ("researcher")      sonnet
 * mechanical  - small mechanical exact diffs ("mechanic")             haiku
 * suggest     - routine pick on "Ask AI" (one-shot; owner, 2026-11-13) opus · medium
 * assist      - routine optimizer, after a run (one-shot)             opus · xhigh
 * summary     - "Summarize from log" one-shot                         sonnet
 * Models are never downgraded because of usage limits; the UI only warns.
 */
export type ModelRole = "coordinator" | "coding" | "research" | "mechanical" | "suggest" | "assist" | "summary";

export interface ModelChoice {
  /** Plain alias ("opus", "sonnet", "haiku") or a full model id. */
  model: string;
  /** Omitted = the model's default effort. */
  effort?: EffortLevel;
}

// ---------- routines ----------
/**
 * The routine groups (owner, 2026-11-18: revamped from mock / small-fix / big-feature, which load as quick / feature /
 * design). UI labels: "Quick", "Features", "Design", "Research", "Release", "Content".
 * quick = one contained change or answer in one session (fixes, small features, polish); feature = multi-step builds with
 * a plan and milestones (new apps too); design = mocks and visual directions before code; research = investigate, compare,
 * measure, nothing shipped (spikes, reports); release = builds, store uploads, store assets, App Review; content =
 * marketing, outreach, copy and translations.
 */
export type RoutineCategory = "quick" | "feature" | "design" | "research" | "release" | "content";

export interface StepFlags {
  /** The coordinator stops after this step and asks the owner before going on. */
  askBeforeContinuing?: boolean;
  /** Sub-agent the coordinator should hand this step to, e.g. "coder", "researcher", "mechanic", "Explore". */
  subAgent?: string;
  /**
   * Runs at the same time as the step before it (joins that step's parallel group; docs/PARALLEL.md). Never on a list's
   * first step (normalizers drop it there). A group = a head step without the flag + every following sibling with it.
   */
  parallel?: boolean;
  /**
   * A piece meant for an integration (docs/INTEGRATIONS.md; owner, 2026-11-24): reporting the step done needs one of the
   * task's fleet jobs or why it stayed local (report_progress fleetJobs / keptLocal, kept as StepState.fleet). Ignored where
   * no integration is on for the task (none installed, its tool missing, Dull's own project).
   */
  fleet?: boolean;
}

/**
 * A scripted step (docs/NESTED.md §2): the server runs this command instead of the agent doing the step. When it
 * fails (non-zero exit, timeout, blocked by the credentials guard) the agent does the step itself from `detail`.
 */
export interface StepScript {
  /** The command; may span lines. Longer logic belongs in a file in the project repo that this command calls. */
  run: string;
  /** Default "bash" (Git Bash on Windows, like the agents' Bash tool). */
  shell?: "bash" | "pwsh";
  /** Folder relative to the task's folder (the project's, or Task.folder); default the folder itself. */
  cwd?: string;
  /** Seconds before the script is killed and the step falls back to the agent. Default 600, max 3600. */
  timeoutSec?: number;
}

/** A nested routine (docs/NESTED.md §1): the step runs another saved routine's steps. */
export interface StepUse {
  routineId: string;
  /**
   * Saved routine: a pinned version; absent = the routine's latest version when a task starts (owner, 2026-11-14).
   * Task snapshot (resolved at start): the version used.
   */
  version?: number;
  /** Task snapshots only (filled when resolved at start): the nested routine's name and guidelines. */
  name?: string;
  guidelines?: string;
}

/**
 * A routine step is one of three kinds, derived from its fields (shared/routineTree.ts `stepKind`): a nested routine
 * (`use`), a script (`script`), else an agent step. `use` and `script` never come together.
 */
export interface RoutineStep {
  id: string;
  title: string;
  /** Optional instructions for the step (for a script step: what it does, so the agent can do it by hand on a fallback). */
  detail: string;
  flags?: StepFlags;
  use?: StepUse;
  script?: StepScript;
  /**
   * Task snapshots only: a nested routine's steps, resolved when the task starts, with ids prefixed by the parent's
   * ("s2" → "s2.s1", "s2.s2", deeper "s2.s2.s1"). Saved routines hold only the `use` reference.
   */
  steps?: RoutineStep[];
}

/**
 * Who made a routine version (docs/NESTED.md §3). Absent = the owner (and every version from before 2026-11-14).
 * agent = an agent's save_routine (a coordinator after its run, or the Dull agent, e.g. its daily review); applied at
 * once (owner, 2026-11-14: fully automatic), undone with Restore. optimizer = an applied "Improve routine" proposal.
 */
export interface VersionAuthor {
  by: "owner" | "agent" | "optimizer";
  /** by "agent": the AgentInfo id ("task:<taskId>" or "dull"). */
  agentId?: string;
  /** The task it came from, when there is one (a coordinator's change, an optimizer proposal). */
  taskId?: string;
}

export interface RoutineVersion {
  version: number;
  author?: VersionAuthor;
  whenToUse: string;
  steps: RoutineStep[];
  guidelines: string;
  /** Why this version was made, e.g. "Optimized after task 'Fix the settings crash'" */
  note: string;
  /** When this version was made (Routine.versionAt; for versions from before 2026-11-14 the routine's updatedAt then). */
  at: string;
}

export interface Routine {
  id: string;
  name: string;
  /** Owner-editable; not versioned (like name). */
  category: RoutineCategory;
  /** Plain-language description of tasks this routine fits. The suggester matches on it. */
  whenToUse: string;
  steps: RoutineStep[];
  /** Extra rules for the agent, markdown. */
  guidelines: string;
  /** Empty = fits any project. */
  projectKinds: ProjectKind[];
  /**
   * Projects and specializations this routine is tied to, e.g. ["mygame", "unity", "app-store"] (owner, 2026-11-14):
   * agents read them to decide whether to change a routine or make a new one, and keep them accurate. Normalized by
   * `normalizeTags` (shared/tags.ts); not versioned (like category); owner and agents edit them. Old data loads as [].
   */
  tags: string[];
  version: number;
  /** Why the current version was made (moves into history with it). */
  versionNote?: string;
  /** Who made the current version (moves into history with it); absent = the owner. */
  versionAuthor?: VersionAuthor;
  /**
   * When the current version was made (moves into history as its `at`). updatedAt also moves on stats and name changes,
   * so it isn't the version's time. Absent on versions made before 2026-11-14 (use updatedAt).
   */
  versionAt?: string;
  /** Older versions, newest first. The current version is the top-level fields. */
  history: RoutineVersion[];
  stats: { runs: number; done: number; failed: number; lastRunAt?: string };
  archived: boolean;
  createdAt: string;
  updatedAt: string;
  /**
   * The choices a run of this routine takes (≤ 6; owner, 2026-11-18): each becomes env DULL_PARAM_<KEY> of every script
   * step of the task (Task.params). Not versioned (like tags / category); POST / PATCH take it ([] clears).
   */
  params?: RoutineParam[];
  /**
   * A build routine (Library › Builds; owner, 2026-11-18; docs/PRODUCT.md §18): it runs on that project's folder on that
   * computer, every leaf step (nested routines resolved) is a script step (a save is refused otherwise), and its tasks never
   * open an agent session by themselves. Not versioned; POST / PATCH take it (null clears). Started with startBuild
   * (POST /api/builds/:routineId/start, MCP start_build).
   */
  build?: RoutineBuild;
  /**
   * The owner's favorite (owner, 2026-11-18): shown in the one-line favorites row above the groups (Pick a routine, the
   * library) and starred on its tile. Owner only (PATCH /api/routines/:id { favorite }); not versioned; absent = false.
   */
  favorite?: boolean;
}

/**
 * choice = one of `options` (2-8); branch = a git branch name (the page lists GET /api/builds/:routineId/branches, free text
 * when it has none); toggle = "on" | "off".
 */
export type RoutineParamKind = "choice" | "branch" | "toggle";

export interface RoutineParamOption {
  /** What the scripts get (DULL_PARAM_<KEY>), e.g. "development". */
  value: string;
  /** Shown on the page and in the task title, e.g. "Development". */
  label: string;
  /** One line under the picker while this option is picked. */
  hint?: string;
}

export interface RoutineParam {
  /**
   * ^[A-Z][A-Z_]*$ (no digits: the runner forwards only DULL_[A-Z_]+), unique in the routine. Env DULL_PARAM_<KEY>.
   * <branch param key>_COMMIT is taken (DULL_PARAM_<KEY>_COMMIT = a pinned commit, Task.pinnedCommits).
   */
  key: string;
  label: string;
  kind: RoutineParamKind;
  /** One line under the picker. */
  hint?: string;
  /** choice only (required, 2-8, unique values). */
  options?: RoutineParamOption[];
  /**
   * choice: one of the option values (absent on save = the first); toggle: "on" | "off" (absent = "off"); branch: a safe git
   * ref name (shared/params.ts isSafeBranch; required).
   */
  default: string;
}

/** Routine.build: where a build runs. The project must exist and have a folder on that computer. */
export interface RoutineBuild {
  projectId: string;
  /** A paired Machine.id; null = this PC. */
  machineId: string | null;
  /**
   * A script that runs on THIS PC whenever a build task's run starts (after its startAt / startAfter wait, before its first
   * step runs on the build machine; again when an interrupted run resumes), e.g. "make sure the web tool is up". Same
   * guard, env and DULL_PARAM_* as a script step on this PC; logged as a "script" event with stepId "before" (not a
   * routine step). A run that isn't ok fails the build ("Before the build: <outcome>\n<line>", push "Build failed", no
   * agent). The project must have a folder on this PC.
   */
  before?: BuildBefore;
}

/** Routine.build.before: like a StepScript, but always on this PC and with a shorter default timeout. */
export interface BuildBefore {
  run: string;
  /** Default "bash" (Git Bash). */
  shell?: "bash" | "pwsh";
  /** Folder relative to the project's folder on this PC; default that folder. */
  cwd?: string;
  /** Default 120, max 3600. */
  timeoutSec?: number;
}

// ---------- tasks ----------
/** Claude Code permission modes the app offers. "acceptEdits" was dropped for "auto" (owner, 2026-11-13); old data loads as "auto". */
export type PermissionChoice = "default" | "plan" | "auto";

/**
 * draft   - created, not started
 * queued  - start requested, waiting for an exclusive project to free up, for a slot (Settings.maxParallel) or for its machine (offline / revoked / update needed: "Waiting for Mac")
 * running - agent turn in progress, background sub-agents still working, other background work (a shell, a Monitor) where
 *           the turn would end paused (owner, 2026-11-22), or waiting for another agent's reply (Task.awaiting; that holds
 *           no slot); past a turn's end Task.now says what it waits for
 * waiting - agent turn paused on an approval or a question from the user (see Task.pending)
 * paused  - (owner, 2026-11-15) agent turn ended ok with steps still open and nothing for the user to answer: not done, not
 *           for review, holds no slot; a message (or, with Task.pausedFor "restart", the server after its next boot) wakes it;
 *           also the owner's Pause (Task.pausedFor "owner", d-0133)
 * review  - agent turn finished with a failed step or a step reported waiting (or, without steps, no report at all); user
 *           can read, send a follow-up, mark done, or improve the routine
 * done    - finished: a turn ended with every step done or skipped, or without steps after a "task" done report (by itself),
 *           or the user marked it done; a message reopens it
 * failed  - agent run errored
 * stopped - user stopped it, or the server restarted mid-run (send a message to resume)
 */
export type TaskStatus = "draft" | "queued" | "running" | "waiting" | "paused" | "review" | "done" | "failed" | "stopped";

/** The routine as used by this task: a snapshot the user may have edited before starting. */
export interface TaskRoutine {
  /** null = a custom routine not saved yet (it is saved when the task starts). */
  routineId: string | null;
  name: string;
  whenToUse: string;
  steps: RoutineStep[];
  guidelines: string;
  baseVersion: number | null;
  /** True when the snapshot differs from the saved routine version it came from. */
  modified: boolean;
  /**
   * True when the owner defined this routine for this task (no saved routine behind it). When the task
   * starts it is saved to the library as a new Routine, routineId then points at it and custom stays true.
   */
  custom: boolean;
  /** Category for a custom routine when it is saved: the owner's pick, else the suggester's, else "quick". */
  category?: RoutineCategory;
}

/**
 * pending - not started    active - in progress    waiting - blocked on the owner (ask-before-continuing, a question…)
 * done    - finished       skipped - not needed     failed  - could not be completed
 */
export type StepStatus = "pending" | "active" | "waiting" | "done" | "skipped" | "failed";
export interface StepState {
  stepId: string;
  status: StepStatus;
  note?: string;
  /** Only for steps the coordinator added (diverted.kind = "added"): not in the routine snapshot. */
  title?: string;
  /**
   * Only for steps the coordinator added (like `title`; report_progress `parallel: true`): runs alongside the step before
   * it in Task.steps (joins its parallel group). A step's flag = `parallel ?? its snapshot step's flags.parallel`
   * (shared/routineTree.ts joinedStates).
   */
  parallel?: boolean;
  startedAt?: string;
  finishedAt?: string;
  /** One line from the latest milestone report about this step. */
  report?: string;
  /** Set when the coordinator departed from the routine for this step, with its reason. */
  diverted?: { kind: "added" | "skipped" | "changed"; reason: string };
  /** Script steps: who did it. "script" = the server ran it; "agent" = the agent did it (the script failed: a fallback). */
  via?: "script" | "agent";
  /** Script steps: the latest run (full output in the task log's "script" event). */
  script?: Pick<ScriptRun, "outcome" | "exitCode" | "durationMs" | "at">;
  /** `fleet` steps: what the coordinator reported with the step done (only where an integration is on for the task). */
  fleet?: StepFleet;
  /**
   * When the coordinator archived it (owner, 2026-11-25; d-0062; archive_steps): a finished step (done or skipped) of earlier
   * work, kept with its history but folded into one "Earlier work (N steps)" row; step counters and numbers count only the
   * other (current) steps. Set on a top-level step and every step nested under it alike. Cleared on the whole unit when
   * any of them is reported open or failed again (it is current work once more).
   */
  archivedAt?: string;
}

/**
 * Why a piece that could have gone to an integration stayed local (report_progress keptLocal; the same words as the usage
 * report's "Kept local" list). other = a reason none of these covers ("fleet can't" and "other" say what in reason).
 */
export type KeptLocalCategory =
  | "packages" | "unpushed" | "secrets/local tool" | "quick iteration" | "runner refused" | "fleet can't" | "other";
export interface KeptLocal {
  /** One line: the piece and why it stayed here. */
  reason: string;
  category: KeptLocalCategory;
}

/** A `fleet` step's evidence: the t-Ns of the task's fleet jobs that did it, or why it stayed local (at least one of them). */
export interface StepFleet {
  /** Job ids ("j-4"), each one of the task's FleetJobs. */
  jobs?: string[];
  keptLocal?: KeptLocal;
}

/**
 * One run of a script step by the server (docs/NESTED.md §2; server/src/scripts.ts). Logged as a "script" TaskEvent.
 * outcome: ok = exit 0; failed = non-zero exit; timeout = killed at StepScript.timeoutSec; blocked = refused by the
 * credentials guard (never started); error = could not start (no shell, bad folder); stopped = the task was stopped.
 */
export interface ScriptRun {
  /** The script step's id; "before" = a build's before-script on this PC (Routine.build.before), which is no step. */
  stepId: string;
  outcome: "ok" | "failed" | "timeout" | "blocked" | "error" | "stopped";
  /** null when it never started or was killed. */
  exitCode: number | null;
  durationMs: number;
  /** The last lines of stdout + stderr (≤ 40 lines, ≤ 4000 chars); for blocked / error the reason. */
  output: string;
  command: string;
  shell: "bash" | "pwsh";
  /** The absolute folder it ran in. */
  cwd: string;
  /** autopilot = the server ran it on its own (no agent); agent = the coordinator's run_script call. */
  by: "autopilot" | "agent";
  /** When it started (ISO). */
  at: string;
}
// Nested steps (docs/NESTED.md §1): Task.steps holds one StepState per node of the resolved tree, parents included
// ("s2", "s2.s1", …; a parent's id is its child's id up to the last dot). A parent's state rolls up from its children's.

/** What the coordinator sends at every milestone (step started/done/diverted). The latest one drives Summary. */
export interface MilestoneReport {
  stepId: string;
  status: StepStatus;
  /** At most 3 short bullets. */
  bullets: string[];
  /** Expected finish of the whole task (ISO), from the coordinator's estimate; null = unknown. */
  etaAt: string | null;
  risks?: string[];
  /**
   * coordinator = sent by the coordinator (report_progress, also when asked for a fresh summary);
   * log = "Summarize from log" one-shot (no step/ETA changes); script = the server's autopilot (a task whose every step
   * ran as a script finishes with this "task" done report and no agent session). Absent = coordinator.
   */
  source?: "coordinator" | "log" | "script";
  at: string;
}

export interface QuestionOption {
  label: string;
  description: string;
  /** A mockup / code snippet / comparison for this option (plain text, monospace; may be an HTML fragment). */
  preview?: string;
}
/**
 * One AskUserQuestion question. `question` may be long (several lines, markdown): the app shows its first line and the
 * rest on tap. Newer CLIs also send `kind` ("choice" when absent; "text" = free text, no options; "number" = min..max),
 * a helper line (`description`) and the text/number fields; older ones never do.
 */
export interface Question {
  question: string;
  header: string;
  options: QuestionOption[];
  multiSelect: boolean;
  kind?: "choice" | "text" | "number";
  description?: string;
  placeholder?: string;
  min?: number;
  max?: number;
  step?: number;
  defaultValue?: number;
  unit?: string;
}

/** Something the agent is blocked on. Answer with POST /api/tasks/:id/respond. */
export interface PendingRequest {
  id: string;
  kind: "approval" | "question" | "plan";
  toolName: string;
  /** Human sentence, e.g. "Claude wants to edit src/app.ts" */
  title: string;
  /** Short one-line preview (command, file path…) */
  summary: string;
  input: Record<string, unknown>;
  /** kind = question */
  questions?: Question[];
  /**
   * kind = question: what the coordinator wrote right before asking (its text since its last tool call, markdown), so
   * the question shows with its explanation. Absent when it wrote nothing.
   */
  context?: string;
  /** kind = plan: the plan markdown from ExitPlanMode */
  plan?: string;
  /** A command approval (owner, 2026-12-02): what the agent asks the server to run unattended (CommandApproval). */
  approval?: CommandApproval;
  /** True when "always allow" is offered */
  canAlwaysAllow: boolean;
  /** AgentInfo id of the agent asking: "task:<taskId>" (the coordinator) or "sub:<taskId>:<id>" (a sub-agent). */
  agentId?: string;
  /**
   * kind = question only: its tool call ended with a server restart. The card stays for the owner, and the answer reaches
   * the coordinator as a message (agent.ts respond).
   */
  detached?: boolean;
  /**
   * kind = question: the question cards of related tasks (sharing a PR or a branch with this one), still open or answered
   * in the last 3 days, open ones first, then the newest (≤ 5), so the owner sees an earlier answer before giving one
   * (d-0075). Kept current while this card is open: answered, or dropped when declined or cancelled.
   */
  related?: RelatedQuestion[];
  createdAt: string;
}

/**
 * A command approval card's content (owner, 2026-12-02; server/src/commandReview.ts commandCard): a new or changed command
 * an agent wants the server to run unattended, reviewed by a reviewer sub-agent, then approved or declined by the owner.
 * Built by the server, never by the agent. Every string is plain text, never markdown (the app shows it verbatim):
 * control, bidi and invisible characters in agent or model text are replaced by visible markers such as ⟨U+202E⟩.
 */
export interface CommandApproval {
  /** The tool the agent called. */
  tool: "save_routine" | "add_tool" | "update_tool" | "set_project_check";
  /** The routine's, tool's or project's name (agent-chosen): one line, clipped. */
  name: string;
  /** One line on the whole change (may hold agent-chosen names), clipped. */
  change: string;
  /** Each new command, complete and in order: the card shows them first and in full. */
  commands: ApprovalCommand[];
  /** The agent's reason in its own words: its claim, not a fact. Lines kept, clipped. */
  why: string;
  /** The reviewer sub-agent's opinion (advisory: it read the agent's reason and can be wrong), or why there is none. */
  review: CommandReview | { failed: string };
}

/** One command on a command approval card. */
export interface ApprovalCommand {
  /** The command line, verbatim (multi-line allowed; markers for control and invisible characters). */
  run: string;
  shell: "bash" | "pwsh";
  /** Where and how it runs: computer, folder, shell, timeout, the owner's checkpoint before it, params. One line. */
  where: string;
  /** The command it takes over from at the same place (step, build.before, a tool's version check, a machine check). */
  replaces?: string;
  /** Where and how it ran before, when only that changed (the same command line). */
  wasWhere?: string;
}

/** The reviewer sub-agent's answer on a command approval (CommandApproval.review). */
export interface CommandReview {
  /** What the commands do and where, in plain words for the owner. */
  description: string;
  risk: "low" | "medium" | "high";
  verdict: "looks fine" | "concerns";
  /** One line each; [] when none. */
  concerns: string[];
}

/** A related task's question card, as PendingRequest.related shows it (d-0075). */
export interface RelatedQuestion {
  taskId: string;
  requestId: string;
  askedAt: string;
  /** What the two tasks share, PRs first: "#123", "feature/x" (≤ 3). */
  via: string[];
  /** Each question's first line and, once answered, the owner's answer to it: the pick, then " · note: …" when they added one. */
  questions: { question: string; answer?: string }[];
  /** When the owner answered; absent = still open. */
  answeredAt?: string;
  /** The owner's own-words reply to the whole card (the agent then gets only this, not the picks). */
  reply?: string;
}

export interface RoutineChangeSuggestion {
  id: string;
  source: "agent" | "user";
  change: "add" | "remove" | "edit" | "guideline";
  stepId?: string;
  text: string;
  reason: string;
  /**
   * open → accepted (PATCH …/suggestions/:sid { status: "accepted" }: the server applies the change to the task's saved
   * routine as a new version) or dismissed. An accepted one stays accepted.
   */
  status: "open" | "accepted" | "dismissed";
  /** The routine version the accept created. */
  acceptedVersion?: number;
  at: string;
}

/** A routine the suggester writes: a new one, or a saved one tailored for this task (RoutineSuggestion.kind). */
export interface NewRoutineDraft {
  name: string;
  whenToUse: string;
  /** Tailored: a step kept from the base (same title) keeps the base step's nested routine or script (and its flags). */
  steps: { title: string; detail: string; flags?: StepFlags; use?: StepUse; script?: StepScript }[];
  guidelines: string;
}

/**
 * existing - a saved routine as it is
 * tailored - a saved routine adjusted for this task (steps added, removed, reordered or rewritten; guidelines)
 * new      - a routine written for this task (saved to the library when the task starts, like a custom one)
 */
export type SuggestionKind = "existing" | "tailored" | "new";

/**
 * Output of POST /api/tasks/:id/suggest ("Ask AI"; owner, 2026-11-13): one pick by an Opus agent (settings.models.suggest)
 * that read every routine (steps included) and isn't limited to them. existing: routineId set, newRoutine null;
 * tailored: routineId = the base AND newRoutine = the tailored version (its name defaults to the base's); new: routineId
 * null + newRoutine. No match scores. (The instant "Best match" is computed in the web app and never stored.)
 */
export interface RoutineSuggestion {
  kind: SuggestionKind;
  routineId: string | null;
  newRoutine: NewRoutineDraft | null;
  /** The pick's category (existing / tailored: the base's; new: the category to save it under). The UI opens this tab. */
  category: RoutineCategory;
  /** One line on why it fits this task. */
  reason: string;
  /** Suggested project when the task had none. */
  projectId: string | null;
  /** Model that made the pick, e.g. "opus". */
  suggestedBy: string;
  at: string;
}

/** Output of POST /api/tasks/:id/optimize: a proposed next version of the routine. */
export interface RoutineOptimization {
  routineId: string | null;
  summary: string;
  whenToUse: string;
  steps: RoutineStep[];
  guidelines: string;
  /** Human-readable list of what changed and why. */
  changes: { kind: "add" | "remove" | "edit" | "reorder" | "guideline"; text: string }[];
  at: string;
}

/**
 * When a migration starts (owner, 2026-11-15): now = the coordinator hands over at once (the app steps in when it doesn't);
 * opportunity = the coordinator picks a clean moment; step = when the current step ends (its next done / skipped /
 * failed report); milestone = at its next progress report. agents (owner, 2026-11-25, d-0070) = after the running
 * sub-agents finish: asked at once, it starts no new ones and hands over once they are done (no step-in while it works,
 * like opportunity). With any other when, running sub-agents are asked to save their notes and commit before they are stopped.
 */
export type MigrationWhen = "now" | "agents" | "opportunity" | "step" | "milestone";

/**
 * The source repo at the handover (d-0070): what `git` said in the task's folder on `from` when the coordinator confirmed,
 * after its push. Server-written (confirm_migration's probe); the next session reads it in its migrated note.
 */
export interface HandoverGit {
  /** The checked-out branch ("HEAD" when detached). */
  branch: string;
  /** Short sha (8) of HEAD. */
  head: string;
  /** Its upstream, e.g. "origin/main" (information: the push check is `ahead`); null = none (a local-only branch). */
  upstream: string | null;
  /** Short sha of the upstream as `from` knows it after the push (git rev-parse @{u}); null with no upstream. */
  upstreamHead: string | null;
  /**
   * Commits on HEAD not on any remote branch (git rev-list --count HEAD --not --remotes; 0 = all pushed somewhere, e.g. to
   * origin/feat while the upstream is origin/main). confirm_migration refuses while it is > 0.
   */
  ahead: number;
  /** Uncommitted entries (git status --porcelain lines: changed, staged, untracked, not ignored). */
  dirty: number;
  /** The repo has at least one remote. */
  hasRemote: boolean;
  at: string;
}

/**
 * One portability finding (d-0070): something a task added to the repo that won't work on another computer. Found in the
 * lines and files the repo gained since the task started (committed or not; tests and logs aside).
 * windows-tool = a .ps1 / .bat / .cmd file or a powershell / cmd.exe call; absolute-path = a drive letter or a home folder
 * (D:/…, C:\Users\…, /Users/<name>/…, /home/<name>/…); temp-path = a session scratchpad or temp folder (AppData/Local/Temp,
 * /tmp/claude…, /private/tmp/…).
 */
export interface PortabilityHit {
  kind: "windows-tool" | "absolute-path" | "temp-path";
  /** Repo-relative, forward slashes. */
  file: string;
  /** The line in the file (absent for a whole file, e.g. a new .ps1). */
  line?: number;
  /** The offending bit, ≤ 120 chars. */
  text: string;
}

/**
 * A started task moving to another computer (docs/MACHINES.md §11). The coordinator hands over (diary, commit + push,
 * confirm_migration), its session closes, and a fresh session continues on `to` from the diary.
 */
export interface TaskMigration {
  /** The computer it moves to (Machine.id; "local" = this PC). */
  to: string;
  /** The computer it leaves (its machine when the migration was scheduled). */
  from: string;
  when: MigrationWhen;
  /**
   * While `to` is offline: keep = the task works on here and `when` applies once `to` is online; pause = the handover
   * happens at `when`, then the task waits for `to`. Default keep.
   */
  whileOffline: "keep" | "pause";
  /**
   * scheduled = waiting for `when` (keep: also for `to` to come online); handover = the coordinator was asked to hand
   * over; moving = it confirmed (or the app stepped in) and its session is closing; waiting = handed over, the task waits
   * (queued) on `to`. Cancelable in every phase but moving.
   */
  phase: "scheduled" | "handover" | "moving" | "waiting";
  /** When it was scheduled. */
  at: string;
  /** handover: when the coordinator was asked. */
  requestedAt?: string;
  /** handover / moving: when the app steps in without the coordinator's confirmation (absent: no limit, e.g. opportunity). */
  stepInAt?: string;
  /** The app interrupted the coordinator's turn to get the handover (its last chance before the app moves the task without one). */
  interrupted?: boolean;
  /** How the next session gets the work (the coordinator's confirm_migration), e.g. "pushed feat/x (abc1234) to origin". */
  sync?: string;
  /** confirm_migration: why commits stay off the remote, when the coordinator can't push (it confirms anyway). */
  unpushed?: string;
  /** The source repo at the confirm (its probe); absent = not confirmed, or the folder isn't a git repo. */
  git?: HandoverGit;
  /** The portability findings at the confirm (≤ 15), listed in the migrated note. */
  portability?: PortabilityHit[];
  /**
   * The project's machine check (Project.machineCheck) as run on `to` at the confirm: its output's tail (≤ 3000 chars),
   * or why it didn't run ("Mac is offline", "timed out after 60 s", "exit 1: …"). Absent = the project has none, or no confirm ran (a forced or direct land: the next session is told to run it).
   */
  check?: { command: string; ok: boolean; output: string };
  /**
   * The task's notes folder on the way to `to` (server-written at land, docs/MACHINES.md §11.6): carrying = being fetched
   * from `from` (the queue holds the task meanwhile); carried = in the server's copy, mapped and sent when it opens on `to`;
   * left = it stays on `from` (why in notesWhy: its runner is too old, it is offline, it failed).
   */
  notes?: "carrying" | "carried" | "left";
  notesWhy?: string;
}

/** A FleetJob's state as its integration reports it (docs/INTEGRATIONS.md job view). Other values pass through as plain strings. */
export type FleetState = "open" | "doing" | "waiting" | "review" | "done" | "dropped" | (string & {});

/** One step of a FleetJob, as its integration's job view lists it. */
export interface FleetStep {
  label: string;
  /** The integration's word, e.g. todo, running, passed, failed, skipped, blocked. */
  status: string;
  line?: string;
}

/**
 * What a job sent through an integration brings back (its manifest's send.returns; the coordinator picks one): a result
 * only (findings, a pass/fail table), commits on the work branch, a new branch, or a draft PR.
 */
export type FleetReturns = "result" | "commits" | "branch" | "draft-pr";

/**
 * A fleet job's full result (d-0054, server/src/integrations/results.ts): its done result, the messages on it (the job
 * view's `messages`) and the text files its adapter's `files` op returned, saved as markdown in the task's notes folder when
 * Dull saw the job end. The done wake-up names it; <id>_status { id } prints it.
 */
export interface FleetFull {
  /** Absolute path of the saved file: <notesDir(task)>/fleet/<job id>.md. */
  path: string;
  /** When it was saved (ISO). */
  at: string;
  /** Its length in characters. */
  chars: number;
  /** The message ids in it, oldest first. */
  messages: string[];
  /** The linked files read into it (the adapter's paths, e.g. reports/run-42.md). */
  files: string[];
  /** Linked files it couldn't read: the path and why ("not found: moved or deleted"). Absent = none. */
  unread?: { path: string; why: string }[];
}

/**
 * A piece of work a task's coordinator sent to an integration (docs/INTEGRATIONS.md; owner, 2026-11-23) with <id>_send:
 * a job the other system works on. Server-written (server/src/integrations/), read with the adapter's `job` op every
 * poll.jobSeconds while open; its changes and the events naming it wake the coordinator. Never sent by clients.
 */
export interface FleetJob {
  /** The integration's job id, e.g. "j-4". */
  id: string;
  /** The integration it went to (IntegrationInfo.id). Absent only in data saved before integrations (the load fills it). */
  integration?: string;
  title: string;
  state: FleetState;
  /** Who holds it on the other side, e.g. "agent-4"; absent while open. */
  owner?: string;
  /** GitHub "owner/name" it works on (send.repo integrations). */
  repo?: string;
  /** The work branch: the send's workBranch until the job view names another. */
  branch?: string;
  /** Its steps in order, as last seen. */
  steps?: FleetStep[];
  /** The latest line on it: its verdict, why it waits, a step's line or the done result. */
  line?: string;
  /** Its page on the integration's side (https), when the job view gives one. */
  url?: string;
  /** The done result in full, once the job is done. <id>_status { id } prints it whole; the done wake-up carries its start. */
  result?: string;
  /** Its https links, unique, at most 8: the job view's `links` and `prs`, URLs in the result. Absent = none seen. */
  links?: string[];
  /** A final job's full result, saved when Dull saw it end (integrations/results.ts). Absent = not saved (yet). */
  full?: FleetFull;
  /** Message ids the coordinator already got (a wake, or folded into `full`), newest 50. */
  heard?: string[];
  /** AgentInfo id of the agent that sent it: "task:<taskId>". */
  by: string;
  /** The base branch the send names. */
  base?: string;
  /** What the send asks to come back. */
  returns?: FleetReturns;
  /** The send's extra fields (the manifest's send.fields) as the adapter took them, e.g. { needs: ["android"] }. */
  fields?: Record<string, unknown>;
  /**
   * <id>_wait on this job while it was final (done or dropped): its next message, reopen or end wakes the coordinator,
   * then it clears. When it was set (ISO).
   */
  watch?: string;
  /**
   * (d-0058) `branch` on GitHub as Dull checked it when the job ended done (gh api, integrations/runner.ts): its head
   * `sha`, none = not on origin, or `error` = the check failed. The done wake-up states it before the job's own text.
   */
  origin?: { branch: string; at: string; sha?: string; error?: string };
  sentAt: string;
  /** When Dull last learned something about it. */
  seenAt: string;
}

/**
 * A long-lived process a coordinator started with service_start (d-0058, server/src/services.ts): Metro on a port, a booted
 * emulator, a dev server. The Dull server owns it, not a Bash call: it runs in its own process group, outlives turns and
 * server restarts, logs to `log`, and is stopped when the task ends (done, failed, stopped or deleted). Server-written.
 */
export interface TaskService {
  /** Unique per task, e.g. "metro". */
  name: string;
  command: string;
  cwd: string;
  /** The port it serves on, as given; two running services never share one. */
  port?: number;
  pid: number;
  /** The process's start time as `ps -o lstart=` prints it, so a reused pid is never taken for it. Absent on Windows. */
  pidStart?: string;
  /** Absolute path: <notesDir(task)>/services/<name>.log. */
  log: string;
  state: "running" | "exited" | "stopped";
  startedAt: string;
  endedAt?: string;
  /** Exit code when it exited by itself and Dull saw it (null = by a signal, or found gone after a restart). */
  exitCode?: number | null;
  /** Why it was stopped: "service_stop", "the task ended", "the task was deleted". */
  stoppedBy?: string;
}

/**
 * An integration's connection (docs/INTEGRATIONS.md): off = not on here (manifest invalid, switched off, its tool missing,
 * another platform, or `detect` says unavailable). connecting = a `connect` is under way. ready = connected; its `events`
 * loop runs. refused = `connect` said no (ready false or exit 2). error = the adapter failed otherwise.
 */
export type IntegrationState = "off" | "connecting" | "ready" | "refused" | "error";

/**
 * One integration Dull found (server/src/integrations/registry.ts): an adapter folder with an integration.json under
 * <repo>/integrations/ or <data>/integrations/ (the data folder's wins on an id clash). Server-written.
 */
export interface IntegrationInfo {
  /** The manifest's id; for an invalid manifest the folder's name. Its coordinator tools are <id>_send … (dashes as "_"). */
  id: string;
  name: string;
  description: string;
  /** GET /api/integrations/:id/icon serves its icon. */
  hasIcon: boolean;
  /** Where its folder is: the repo's integrations/ or the data folder's. */
  source: "repo" | "data";
  /** Its `detect` said available (false also before the first detect, or while it isn't eligible to run one). */
  available: boolean;
  /** `detect`'s line, e.g. "v2.3 at /usr/local/bin/x", or why it isn't available. */
  availableLine?: string;
  /** The owner's switch (Settings › Integrations): a manifest with `disabled: true` starts off. */
  enabled: boolean;
  /** The Tools entry it needs (manifest requiresTool), when any. */
  requiresTool?: string;
  /** It may run here: valid, enabled, this platform, its tool enabled, detect available. */
  on: boolean;
  state: IntegrationState;
  /** The adapter's line from the last connect or failure. */
  line?: string;
  /** When it last connected or tried to (ISO). */
  checkedAt?: string;
  /** Optional operations it supports: say, drop, reopen, files. */
  ops: string[];
  /** Routines with this tag are hidden on Dull's own project. */
  routineTag?: string;
  /** A task it is on for can't finish without its usage report (<id>_report). */
  reportRequired: boolean;
  /** A send carries repo, base and workBranch. */
  sendRepo: boolean;
  /** What its jobs may hand back. */
  returns: FleetReturns[];
  /** Why its integration.json is invalid (then nothing else runs); absent = valid. */
  problem?: string;
}

/**
 * A coordinator's end-of-task usage report for one integration (owner, 2026-11-23; tool <id>_report, only where that
 * integration is on). With the manifest's `improvements`, the Dull agent folds reports into drafts (integrations/reports.ts).
 */
export interface IntegrationReport {
  at: string;
  /** How it used the integration: the jobs it sent, or why it sent none. */
  used: string;
  worked: string;
  didnt: string;
  /** How Dull, the communication between agents or the integration itself could work better. */
  improve: string;
  /** The improvements draft it was folded into ("none": read, nothing to add); absent = not folded yet. */
  draftId?: string;
}

/**
 * Task.limitWait: the Claude login the task runs on is at its plan limit, so it waits in the queue instead of failing;
 * the server starts it again at the reset, or earlier when the limit check (d-0132) sees room ("Held by the usage limit ·
 * checking every minute · resets 17:00", "Held by Mac's usage limit · …"). Server-written; cleared when it runs again or
 * is stopped.
 */
export interface TaskLimitWait {
  /** Whose limit it is, as the status line names it ("Held by Mac's usage limit"); null = "the usage limit". */
  name: string | null;
  /** ISO: the earliest time the login is expected back; null = unknown (checked again every few minutes). */
  resetsAt: string | null;
  since: string;
  /** This wait sent the "plan limit reached" push (one per episode, while any task still waits). */
  told?: boolean;
  /**
   * d-0132: the task runs on this paired machine and waits for that machine's own Claude login (Machine.limit).
   * Absent = the login of this PC.
   */
  machineId?: string;
  /** An extension's own key for the login it waits for (its PlanGate's; the core only compares it). Absent = the server's own login, or a machine's. */
  loginKey?: string;
  /**
   * d-0132: how often Dull checks whether the limit has cleared (the zero-token usage call; it resumes the task within
   * about this long of an early reset, e.g. the owner's quota reset). null = it can't check (no plan meters for that
   * login, a runner too old for the check): it waits for the reset or the owner's Resume now. Absent = an older wait.
   */
  checkEveryMs?: number | null;
}

export interface Task {
  id: string;
  /**
   * The task's number (owner, 2026-11-23): shown as its ref "d-0042" (shared/taskRef.ts) before the title, and a link to
   * the task wherever it appears in text. One more than the last new task's, from a saved counter, so a deleted task's
   * number is never reused; tasks from before it were numbered by createdAt. `id` stays the internal key.
   */
  num: number;
  /**
   * Plain text. A task with a project gets "<project name>: " in front when it first leaves draft (Start, also one that
   * queues or waits for a time; not a build), unless it already starts with it (owner, 2026-11-21).
   */
  title: string;
  description: string;
  /**
   * Files the owner attached to the description (d-0096): the New task form, Edit task, or a message to a draft (appended).
   * The first message lists them for the coordinator (shared/attachments.ts). Absent = none.
   */
  attachments?: Attachment[];
  projectId: string | null;
  /**
   * Where a task without a project runs (owner, 2026-11-13): an absolute folder on this PC, either an unregistered project
   * or a parent folder where the agent creates a new project. Ignored when projectId is set.
   */
  folder: string | null;
  /**
   * The computer the task runs on (owner, 2026-11-15): a paired Machine.id the task's project has a folder on (its cwd =
   * that folder); absent / null = this PC. Picked while the task is a draft (default: this PC when the project has a
   * folder here, else its first machine with one); once it starts only a migration (Task.migration) changes it. A task
   * without a project runs on this PC.
   */
  machineId?: string | null;
  /**
   * Work in a new git worktree (owner, 2026-11-21): picked on a draft (POST / PATCH; locked once started, like projectId),
   * this PC only. When the task first starts, the server creates it before any script or session runs, with git and no
   * model call, the way Claude Code's --worktree does (server/src/worktree.ts). Absent / false = the folder itself.
   */
  worktree?: boolean;
  /** The worktree once created: every session, script and resume of the task then works in its `folder`. */
  worktreeAt?: TaskWorktree;
  /** The last worktree removed; the server doesn't make another by itself. told = the coordinator has been told. */
  worktreeRemoved?: { path: string; branch: string; at: string; told?: boolean };
  routine: TaskRoutine | null;
  /**
   * A draft whose owner (or the Dull agent's clear_routine) chose "Auto" (owner, 2026-12-07, d-0134; was "No routine"):
   * Start applies no routine (no best match or AI pick) and the coordinator picks one itself (pick_routine), or works
   * free-form when none fits. PATCH { routine: null } sets it, a routine clears it. On Dull's own project a draft without
   * a routine never starts by itself (shared/dullProject.ts).
   */
  autoRoutine?: true;
  /**
   * Server-written: when a draft on Dull's own project started by itself, 5 minutes after its last change
   * (shared/dullProject.ts autoStartAt). Until it begins it waits in Dull's queue: one at a time, in this order, behind any
   * started Dull task on its computer that isn't over (running, waiting, paused or queued) and behind tasks the owner
   * started (queue.ts). Cleared when it goes back to a draft.
   */
  autoQueuedAt?: string;
  status: TaskStatus;
  permissionMode: PermissionChoice;
  /** Coordinator model override for this task; null = settings.models.coordinator.model. */
  model: string | null;
  /** Coordinator effort override for this task; null = settings.models.coordinator.effort. */
  effort: EffortLevel | null;
  sessionId: string | null;
  steps: StepState[];
  /** Milestone reports, oldest first (the last one drives Summary). */
  reports: MilestoneReport[];
  /** Expected finish (ISO) from the latest report; null = unknown. */
  etaAt: string | null;
  /**
   * Server-written (owner, 2026-11-25): the owner asked the coordinator to refresh the step list (POST …/steps/refresh); the
   * button stays off while set. Cleared when the coordinator calls revise_steps, at a turn end that consumed every input
   * (it had its turn with the request), when its session ends with nothing held for the next one, and when the task stops,
   * fails, finishes or goes back to a draft.
   */
  stepsRefresh?: { at: string };
  /** What the task's agents are doing right now (the "Now" row), from the latest tool call; past a turn's end, what it waits for. */
  now?: { agentId: string; text: string; since: string };
  pending: PendingRequest[];
  suggestions: RoutineChangeSuggestion[];
  routineSuggestion: RoutineSuggestion | null;
  optimization: RoutineOptimization | null;
  /** Last assistant text, trimmed to ~300 chars, for list previews. */
  lastText: string;
  error: string | null;
  /** The task's whole cost: every session's (fresh ones after a context reset add up) plus what extensions' rows cost (server cost.ts). */
  costUsd: number;
  /**
   * Server-written (d-0129): the current session's cumulative cost as its CLI last reported it (a resume may carry it over,
   * then only the rise counts). Absent = saved before it and not yet recomputed from the log (store.ts, once at load).
   */
  sessionCostUsd?: number;
  turns: number;
  /** User messages waiting to be delivered (e.g. while queued). */
  queuedMessages: string[];
  /**
   * Server-written, only while status is "queued": why it waits now (queue.ts queuedDetail, e.g. `Waiting for "X" (paused)
   * to finish in Dull.`), refreshed whenever the queue runs. The task card shows it.
   */
  queuedWhy?: string;
  /**
   * Server-written, in memory only (never persisted, empty after a restart): the owner's messages that sit in the live
   * agent session's input queue, sent while a turn was running and not yet taken in by the agent (the SDK's command
   * lifecycle says "queued", no "started" yet). Oldest first; seq = the owner's "user" row (task page or the
   * coordinator's Messages thread). withdrawable = the session can take it back (a session on this computer; a paired
   * machine's shows Queued only). Gone as soon as the agent takes it in, it is withdrawn, or the session ends. Absent = none.
   */
  queuedInputs?: { seq: number; withdrawable: boolean }[];
  /**
   * Server-written, persisted (d-0135): the owner's messages to the coordinator (their "user" rows: task page or Messages
   * thread) that no `reply` without partial has covered yet, oldest first. sentBack = how many times a turn ended with it
   * still open and Dull sent the coordinator back to answer it (at most REPLY_SEND_BACKS); gaveUp = it reached that limit
   * and the turn ended anyway: the owner's row shows "Not answered". A later reply still covers it. Absent = none open.
   */
  unanswered?: { seq: number; sentBack: number; gaveUp?: boolean }[];
  /**
   * Agents (AgentInfo ids) the coordinator asked with message_agent { expectReply: true } and hasn't heard back from,
   * set when its turn ends. While set the task stays "running" but holds no slot (Settings.maxParallel).
   */
  awaiting?: string[];
  /** Server-written: the pieces of work its coordinator sent to integrations (FleetJob), oldest first. Absent = none. */
  fleet?: FleetJob[];
  /** Server-written: the long-lived processes its coordinator started with service_start (TaskService). Absent = none. */
  services?: TaskService[];
  /** Server-written: the coordinator's usage report per integration id (<id>_report); a later call replaces it. */
  integrationReports?: Record<string, IntegrationReport>;
  /**
   * Server-written (owner, 2026-11-24), per integration id with report.required: when the task ended (done or review)
   * without that report although its coordinator was sent back once to write one; the Dull agent sees it. Cleared when the
   * report arrives.
   */
  integrationReportMissing?: Record<string, string>;
  /**
   * Server-written, on an improvements draft the Dull agent writes for an integration (its manifest's `improvements`): when
   * it last wrote it, a fingerprint of the draft's owner-editable fields then (a different one now = the owner edited it, so
   * the next save makes a new draft), and which draft it is (owner, 2026-11-24): "dull" = Dull and communication items on
   * Dull's own project (auto-implemented), "integration" = items for the integration itself on its improvements.projectId
   * (the owner reviews it before starting).
   */
  integrationDraft?: { integration: string; writtenAt: string; print: string; kind: "dull" | "integration" };
  /**
   * When the coordinator's session was handed over through its brief at an idle close (Settings.contextReset): a wake
   * after `idleHours` starts a fresh session from the brief instead of resuming; a sooner wake resumes and clears it.
   */
  handoffAt?: string;
  /**
   * Server-written (server/src/attention.ts; owner, 2026-11-14): what the owner has been told about this task since they
   * last acted on it (started, messaged, answered, stopped, marked done; that clears it). push = the Pushover kinds sent,
   * unread = the finish kinds that already got a Messages unread, due = the push waiting to settle (re-armed on boot).
   */
  told?: { push: PushKind[]; unread: PushKind[]; due?: PushKind };
  /**
   * Only while status is "paused" (owner, 2026-11-15): "restart" = the turn ended while a server restart was pending (or
   * while its Task.liveWait waits for one), so the task waits for it ("Waiting for restart") and the server wakes it after
   * the boot with a note to carry on (with an unmet liveWait it only drops pausedFor then, d-0174).
   * "owner" (d-0133) = the owner paused it (POST /api/tasks/:id/pause: the turn interrupted, the session and worktree
   * kept, no slot held, no push, not in Needs you, "Paused by you"); a message (Resume sends "Continue") carries it on.
   */
  pausedFor?: "restart" | "owner";
  /**
   * Server-written (owner, 2026-12-14; d-0174): a Dull task that worked in its own worktree landed its branch and called
   * request_restart: `sha` = its merged HEAD (on origin/main), which the live server doesn't run yet; `reason` = its
   * request's one line; `at` = when. Every boot whose commit holds `sha` wakes the task to verify its change and clears it
   * (also after a crash or a manual stop); a boot without it leaves it waiting. Persisted, unlike the restart requests.
   */
  liveWait?: { sha: string; reason: string; at: string };
  /** A migration to another computer, from scheduled until the session opens there (docs/MACHINES.md §11). */
  migration?: TaskMigration;
  /** Only while status is "queued": it waits for its Claude login to be under its plan limit again (TaskLimitWait). */
  limitWait?: TaskLimitWait;
  /**
   * Fields extensions keep on the task (docs/EXTENSIONS.md), by extension id; the core stores and sends them as they are.
   * POST /api/tasks and PATCH /api/tasks/:id take `ext: { [id]: … }` and hand each part to its extension. Absent = none.
   */
  ext?: Record<string, unknown>;
  /**
   * The routine's params for this run (Routine.params, defaults filled), snapshotted at start: every script step of the task
   * gets DULL_PARAM_<KEY>=<value> in its env, on this PC and on a paired machine. Values travel only as env, never inside
   * a command. Absent = none.
   */
  params?: Record<string, string>;
  /**
   * What the task's scripts reported: the last `DULL_SUMMARY=<one line>` (clipped to 300), `DULL_URL=<http(s) url>`
   * and `DULL_COMMIT=<sha>` line of any script run of the task (the latest run that printed one wins, per field). A
   * build's "Build ready" push shows the summary and opens the url ("Install").
   */
  result?: TaskResult;
  /**
   * Scheduling (generic; builds use it now): the task waits "queued" until this time (ISO; future, ≤ 14 days when set).
   * Cleared when it is due or the task starts; null / absent = no time. PATCH /api/tasks/:id { startAt: null } = start now.
   */
  startAt?: string | null;
  /**
   * Scheduling: the task waits "queued" until that task (its id) is done or ready for review; if it fails, is stopped or
   * deleted, this task is cancelled (status stopped, lastText "Cancelled: …", push "Build cancelled" / "Task cancelled";
   * owner, 2026-11-18). Cleared when due or when the task starts.
   */
  startAfter?: string | null;
  /**
   * Set on tasks started by startBuild (their routine has `build`): no agent session opens by itself (a failing script
   * fails the task: error = "<step title>: <outcome>\n<the most useful output line>"; every step done = done, lastText =
   * result.summary); pushes are titled "Build ready" / "Build failed". The owner's message to a build ("Ask an agent")
   * opens a coordinator as usual. Until one opens (shared/params.ts isScriptOnly) nothing shows it as an agent: no
   * coordinator AgentInfo or conversation, agents' message_agent to it is refused. by agent = started with the MCP tool
   * start_build (agentId = the caller).
   */
  build?: { by: "owner" | "agent"; agentId?: string };
  /**
   * A scheduled job's run (owner, 2026-12-11, d-0158; PRODUCT §44): the Schedule.id that created and started it. Its
   * coordinator gets file_task (follow-up tasks from findings) and save_schedule_notes (the job's memory for its next run).
   */
  scheduleId?: string;
  /**
   * A follow-up a scheduled job's coordinator filed with file_task: the job's task id and its schedule. Started by itself
   * (autoQueuedAt: it waits in its project's line until no work of that project runs on its computer) when the schedule's
   * followUps is "queue"; a draft for the owner when it is "draft".
   */
  filedBy?: { taskId: string; scheduleId: string };
  /**
   * A build's branch params built at a fixed commit (owner, 2026-11-18; StartBuildBody.pin / commits): branch param key ->
   * the full sha of origin/<branch> when the build was created (pin) or of the commit the owner picked on it (commits), read
   * in this PC's folder of the project after the once-a-minute fetch.
   * Every script step also gets DULL_PARAM_<KEY>_COMMIT=<sha> in its env (on this PC and on a paired machine); a script
   * builds that commit instead of the branch's latest. Absent / a key missing = that branch's latest when the build runs.
   */
  pinnedCommits?: Record<string, string>;
  createdAt: string;
  updatedAt: string;
  startedAt: string | null;
  /** When the task finished: set only while status is done, review, failed or stopped (null otherwise). */
  finishedAt: string | null;
}

/**
 * Task.worktreeAt: made like Claude Code's --worktree: `<main checkout>/.claude/worktrees/<name>`, branch `worktree-<name>`,
 * from origin's default branch (Claude setting worktree.baseRef "fresh", the default) or HEAD ("head"), sparse when the
 * Claude settings list worktree.sparsePaths, worktree.symlinkDirectories linked from the main checkout. A coordinator's
 * new worktree may name its own base and branch.
 */
export interface TaskWorktree {
  /** The worktree's root folder. */
  path: string;
  /** Where the task works: the task's folder inside the worktree (path + that folder's place in its repo). */
  folder: string;
  branch: string;
  /** What it branched from, e.g. "origin/master" or "HEAD". */
  base: string;
  /** Sparse-checkout paths (cone mode); absent = the full tree. */
  sparsePaths?: string[];
  /**
   * "auto": made at the task's first start, the server removes it when the task finishes. "ask": made by the coordinator
   * on a follow-up, or kept once for safety: the coordinator asks the owner first. Absent = made before this rule = "ask".
   */
  cleanup?: "auto" | "ask";
}

/** Task.result: lines a task's scripts printed. */
export interface TaskResult {
  summary?: string;
  url?: string;
  /** The commit a build built (DULL_COMMIT=, 7-40 hex characters, lower-cased); the page shows "<branch> @ <first 7>". */
  commit?: string;
}

// ---------- builds (owner, 2026-11-18; docs/PRODUCT.md §18) ----------
/** POST /api/builds/:routineId/start. Missing params take their defaults; unknown keys are a 400. */
export interface StartBuildBody {
  params?: Record<string, string>;
  /** ISO; in the future and ≤ 14 days ahead. Absent / null = as soon as it can. */
  startAt?: string | null;
  /** A task id: starts when that task is done or ready for review (it must exist and be started, not finished). */
  startAfter?: string | null;
  /**
   * Keys of branch params to build at their commit on origin now, resolved when the build is created (Task.pinnedCommits;
   * owner, 2026-11-18); the others pull the branch's latest when the build runs. Absent / [] = all latest. 400: a key that
   * isn't a branch param of the routine, no project folder on this PC to read it from, the branch not on origin.
   */
  pin?: string[];
  /**
   * Branch params built at a commit the owner picked (owner, 2026-11-18; the Commit sheet lists BuildCommits): branch param
   * key -> a sha, 7-64 hex characters. Checked when the build is created in this PC's folder of the project (after the
   * once-a-minute fetch): it must be a commit there and on origin/<branch> (that commit or one before it); its full sha goes
   * into Task.pinnedCommits. A key in both `pin` and `commits` = the picked commit. 400: a key that isn't a branch param, a
   * value that isn't hex, no project folder on this PC, the branch not on origin, not a commit there, not on the branch.
   */
  commits?: Record<string, string>;
}

/** One branch on the remote (origin) of the build project's folder on this PC. */
export interface BuildBranch {
  /** "master", "rc/1.2" (without "origin/"). */
  name: string;
  /** Short sha. */
  sha: string;
  /** The commit's subject line. */
  subject: string;
  /** Committer date (ISO). */
  at: string;
}

/**
 * GET /api/builds/:routineId/branches: origin's branches of the build project's folder on this PC, newest commit first (at
 * most 200). The server runs `git fetch --prune origin` at most once a minute (20 s timeout); a failed fetch keeps the
 * refs it has and says why. No folder on this PC = an empty list and fetchedAt null (the page takes free text).
 */
export interface BuildBranches {
  branches: BuildBranch[];
  /** Local branches with commits that origin doesn't have: name -> count (only counts > 0). The Mac builds origin's. */
  unpushed: Record<string, number>;
  /** The last successful fetch (ISO); null = never (or no folder). */
  fetchedAt: string | null;
  /** The last fetch's error, one line. */
  fetchError?: string;
}

/** One commit on a branch on origin (the Commit sheet under a branch param). */
export interface BuildCommit {
  /** Full sha, lower case. */
  sha: string;
  /** The commit's subject line. */
  subject: string;
  /** Committer date (ISO). */
  at: string;
  /** The author's name. */
  author: string;
}

/**
 * GET /api/builds/:routineId/commits?branch=<name>: the newest 50 commits reachable from origin/<branch> in this PC's folder
 * of the build's project (`git log`, newest first, merges included; the first one is the branch's head), after the same
 * once-a-minute fetch as BuildBranches. No folder on this PC = an empty list and fetchedAt null; a branch origin doesn't
 * have = an empty list.
 */
export interface BuildCommits {
  commits: BuildCommit[];
  /** The last successful fetch (ISO); null = never (or no folder). */
  fetchedAt: string | null;
  /** The last fetch's error (or git's), one line. */
  fetchError?: string;
}

// ---------- pull requests (owner, 2026-11-22; PRODUCT §21) ----------
/**
 * Review state, most blocking first: changes = someone's latest opinion is "changes requested"; commented = a reviewer
 * (not the author) left a comment review and hasn't approved; pending = not reviewed yet (review required, or requested
 * and nobody approved); approved = GitHub's decision is approved (or, without branch protection, someone approved).
 */
export type PrReview = "changes" | "commented" | "pending" | "approved";

export interface PrReviewer {
  /** GitHub login, or the team slug when `team`. */
  login: string;
  team?: true;
  state: PrReview;
}

/** One open (or draft) PR on GitHub that one or more tasks worked on. */
export interface PullRequestInfo {
  /** "owner/name". */
  repo: string;
  number: number;
  title: string;
  url: string;
  draft: boolean;
  /** The author's login. */
  author: string;
  /** Head branch and base branch. */
  branch: string;
  base: string;
  /** GitHub's updatedAt (ISO). */
  updatedAt: string;
  /** The overall, most blocking state over all reviewers (PrReview). */
  review: PrReview;
  /** Per reviewer (the author excluded), the most blocking first. */
  reviewers: PrReviewer[];
  /** Linked tasks (still in the app), the most recently updated first. */
  taskIds: string[];
}

/**
 * GET /api/prs: the open and draft PRs linked to any task (ongoing or done), the most recently updated first. A task is
 * linked to a PR when it pushed to the PR's head branch (git push output in its log), its worktree branch is the head
 * branch, `gh pr create` in it printed the PR's link, or the PR's link is in its description, the owner's messages, the
 * coordinator's own text or its milestone reports. Tool output (searches, `gh pr view`, sub-agents' text) doesn't link.
 * The server asks GitHub through `gh api graphql` (one batched query) at most once a minute (`?fresh=1`, the refresh
 * button: when the last query is 5 s old); closed and merged PRs drop out.
 */
export interface PullRequests {
  prs: PullRequestInfo[];
  /** The last successful GitHub query (ISO); null = never. */
  fetchedAt: string | null;
  /** The last query's error, one line (the list is then the last good one). */
  error?: string;
}

// ---------- events (task activity log) ----------
/**
 * agentId on user / text / system rows = the Messages thread the row belongs to (an AgentInfo id). Absent = the task's
 * coordinator ("task:<taskId>"); a text row with a parentToolUseId but no agentId belongs to no thread.
 */
/**
 * A file the owner attached (d-0096, owner: "attach photos or files in new task definitions, and in chats"; one person's
 * tool, so no privacy rules): a photo, screenshot or any file. Uploaded first (POST /api/uploads), stored on the server's
 * computer at <data>/uploads/<id>/<name>, served at GET /api/uploads/<id>/<name> (shared/attachments.ts attachmentUrl).
 * Rides on Task.attachments and on the owner's "user" rows; the agent gets the files' paths in its message (a task on a
 * paired machine: the read_attachment tool, the files stay here).
 */
export interface Attachment {
  /** The upload's id: its folder under uploads/ (newId). */
  id: string;
  /** The file name as stored: no folders, no characters a file system refuses (shared/attachments.ts safeFileName). */
  name: string;
  /** MIME type as the browser sent it ("application/octet-stream" when it had none). */
  type: string;
  /** Bytes. */
  size: number;
}

export type TaskEvent =
  /** attachments: the files the owner sent with the message (d-0096); text may be "" when it carries only files. */
  | { kind: "user"; text: string; agentId?: string; attachments?: Attachment[] }
  /** The owner took back a queued message before the agent read it (Edit or Delete): views hide the "user" row `seq`. */
  | { kind: "user_withdrawn"; seq: number; agentId?: string }
  /**
   * reply (d-0135): the coordinator's `reply` tool: a message for the owner, always shown as a message (never folded into
   * the activity). to = the owner's "user" rows it answers (seqs); partial = only an acknowledgement or part of the answer
   * (those rows stay in Task.unanswered).
   */
  | { kind: "text"; text: string; parentToolUseId: string | null; agentId?: string; reply?: { to: number[]; partial?: boolean } }
  | { kind: "tool"; toolUseId: string; name: string; summary: string; input: unknown; parentToolUseId: string | null }
  | {
      kind: "tool_result";
      toolUseId: string;
      isError: boolean;
      preview: string;
      /** PR links in the full result that the clipped preview lost (d-0068); ≤ 20. */
      prs?: string[];
    }
  | { kind: "request"; request: PendingRequest }
  /**
   * The owner's decision on a request. Questions only: agentId = the asker's Messages thread, answer = what the owner
   * sent (answered), context = the question's lead-in (it can reach the request after its `request` row was logged).
   * Older rows have none of these, only `note` (the answers comma-joined, or the reply).
   */
  | {
      kind: "request_resolved";
      requestId: string;
      decision: "allow" | "allow_always" | "deny" | "answered" | "cancelled";
      note?: string;
      agentId?: string;
      context?: string;
      answer?: QuestionAnswer;
    }
  | { kind: "step"; stepId: string; status: StepStatus; note?: string }
  | { kind: "script"; run: ScriptRun }
  | { kind: "report"; report: MilestoneReport }
  | { kind: "suggestion"; suggestion: RoutineChangeSuggestion }
  | { kind: "status"; status: TaskStatus; detail?: string }
  | { kind: "result"; ok: boolean; text: string; costUsd: number; durationMs: number; turns: number }
  /** pushed: branches push_branches pushed or found up to date on origin (repo = owner/repo on GitHub, else null); they link to their PRs. */
  | { kind: "system"; text: string; agentId?: string; pushed?: { repo: string | null; branch: string }[] }
  /**
   * A message between two agents (message_agent): logged in both threads, "out" in the sender's, "in" in the target's.
   * peer = the other agent's id ("dull", "task:<id>"), peerName = its label ("Dull agent", "<task> · <project>").
   */
  | { kind: "agent_message"; dir: "in" | "out"; peer: string; peerName: string; text: string; expectReply?: boolean; agentId?: string }
  /**
   * A row an extension logs (docs/EXTENSIONS.md): ext = its id, type = its own row type. text is what a feed shows when
   * no renderer of that extension is there (a plain row). key: the latest row with the same ext + key wins (a feed shows
   * one row, at the first one's place). costUsd: what the row's work cost so far; the extension adds it to Task.costUsd
   * itself, and a task's cost recomputed from its log (server/src/cost.ts) counts the latest row's per ext + key and
   * every row's without a key. data: its own payload.
   */
  | { kind: "ext"; ext: string; type: string; key?: string; text: string; costUsd?: number; data?: unknown }
  | { kind: "error"; message: string };

/** POST /api/tasks/:id/queued/:seq/withdraw. */
export interface WithdrawResult {
  /** The "user" rows taken back, oldest first (each got a "user_withdrawn" row). A later one the agent took in meanwhile stops the list. */
  withdrawn: number[];
  /** Their texts as the owner wrote them, joined with a blank line: Edit puts this back in the composer. */
  text: string;
}

export interface TaskEventEnvelope {
  seq: number;
  taskId: string;
  at: string;
  event: TaskEvent;
}

// ---------- agents ----------
/**
 * One agent the app knows about. Ids (also the Messages agentId):
 *   "dull"                   the app-wide Dull agent
 *   "task:<taskId>"          a task's coordinator
 *   "sub:<taskId>:<id>"      a sub-agent of that coordinator (id = the SDK task id / Agent tool_use id)
 */
export interface AgentInfo {
  id: string;
  /** null for the Dull agent. */
  taskId: string | null;
  role: "dull" | "coordinator" | "subagent";
  /** Display name, e.g. "Coordinator", "coder", "Explore". */
  name: string;
  /** SDK subagent_type for sub-agents, e.g. "coder", "Explore". */
  subagentType?: string;
  model: string;
  effort?: EffortLevel;
  /** asleep = no live process; a message wakes it (session resume). */
  status: "working" | "needs-you" | "idle" | "asleep" | "done" | "failed";
  /** When it entered `status` (ISO), e.g. "Asleep since 14:22". Absent for agents last saved before S6 until their status changes. */
  statusSince?: string;
  /** One line: what it is doing (sub-agents: the SDK's progress summary). */
  activity?: string;
  startedAt: string;
  tokens?: number;
  /** The agent that spawned it (sub-agents: "task:<taskId>"). */
  parentId?: string;
  /** Coordinators and the Dull agent: how full the session's context window is (from the latest response's usage). */
  context?: AgentContext;
  /**
   * The Dull agent only: its open approval cards (kind "approval" with `approval`: new commands its save_routine, add_tool,
   * update_tool or set_project_check would make the server run). Non-blocking: the agent goes on; the owner answers with
   * POST /api/messages/dull/respond.
   */
  pending?: PendingRequest[];
}

/** Context window use of an agent's session. Approximate: the last response's input + cache tokens. */
export interface AgentContext {
  /** Tokens in the context at the latest response (input + cache read + cache creation). */
  used: number;
  /** The model's context window (from the SDK's modelUsage.contextWindow). */
  max: number;
  at: string;
}

// ---------- messages ----------
/** One thread per agent in Messages. Sub-agent threads are relayed via their coordinator (SDK limit). */
export interface Conversation {
  agentId: string;
  title: string;
  /** Preview of the last message, one line. */
  lastMessage?: string;
  unread: number;
  updatedAt: string;
}

/**
 * An agent's diary: Goal & plan, Now, Done, Remaining, Decisions, Important facts, Open questions (markdown "## " sections
 * of "- " bullets). A fresh session (after a context reset) continues from it alone.
 */
export interface Brief {
  agentId: string;
  /** Markdown, capped by the server. */
  text: string;
  updatedAt: string;
}

/**
 * One row of a thread. Reuses TaskEvent: "user", "text" (the agent), "system" (e.g. "Woke up · read brief + current state").
 * Task agents' threads are views over the task's event log (seq = the TaskEventEnvelope seq, unique per task); the
 * Dull agent's thread has its own log (seq unique per thread).
 */
export interface ThreadEntry {
  seq: number;
  agentId: string;
  at: string;
  event: TaskEvent;
  /** Sub-agent threads: the owner's message reached the sub-agent through its coordinator (SendMessage relay). */
  via?: "coordinator";
}

/**
 * GET /api/messages/search?q=: one thread row whose text holds every word of the query (case-insensitive): the owner's
 * and agents' messages, agent-to-agent rows, questions and system rows, in every thread. Newest first.
 */
export interface MessageHit {
  agentId: string;
  seq: number;
  at: string;
  /** One line around the first match (≤ 160 chars, "…" where cut). */
  snippet: string;
}

export interface MessageSearch {
  hits: MessageHit[];
  /** Every matching row, also past the hits cap. */
  total: number;
}

// ---------- system (PC stats) ----------
/** One sample every 2s. Percentages are 0..100, sizes in bytes, rates in bytes per second. */
export interface SystemSample {
  at: string;
  cpu: number;
  cores: number[];
  memUsed: number;
  memTotal: number;
  /** GPU utilisation; absent when no GPU is readable (nvidia-smi). */
  gpu?: number;
  vramUsed?: number;
  vramTotal?: number;
  diskRead: number;
  diskWrite: number;
  netDown: number;
  netUp: number;
  /** PC uptime in seconds at this sample (so the live `system` SSE carries it; history points keep their last sample's). */
  uptimeS?: number;
}

export interface SystemSnapshot {
  /** PC uptime in seconds. */
  uptimeS: number;
  /** Dull server uptime in seconds (server status). */
  serverUptimeS: number;
  /** Live agent processes (awake coordinators + the Dull agent). */
  agents: number;
  /** Tasks waiting in the queue. */
  queue: number;
  /**
   * Top processes by CPU plus every attributed one, CPU-sorted; refreshed every 10s while an SSE client is connected.
   * cpu = % of the whole machine (0..100), mem = resident bytes. taskId = best-effort attribution to a task; absent = "other".
   */
  processes: { pid: number; name: string; cpu: number; mem: number; taskId?: string }[];
}

export type SystemRange = "10m" | "1h" | "24h";

/**
 * A paired machine's stats (runner 0.3.0+, docs/MACHINES.md §10): one every 5 s, only while that machine is at work
 * (shared/folders.ts machineWorking) and an app is open; nothing otherwise. Cheap sources only, no GPU: CPU from
 * os.cpus() deltas, memory from vm_stat (macOS; os.freemem elsewhere), disk from iostat -Id (read + write together),
 * network from netstat -ib (Wi-Fi / Ethernet en* interfaces). `at` = when the server received it. Absent = not readable there.
 */
export interface MachineSample {
  at: string;
  /** 0..100 */
  cpu: number;
  /** Logical cores. */
  threads: number;
  memUsed: number;
  memTotal: number;
  /** Disk read + write, bytes/s. */
  disk?: number;
  netDown?: number;
  netUp?: number;
  uptimeS: number;
}

/** GET /api/system?range=… (10m@2s, 1h@10s, 24h@2min). */
export interface SystemHistory {
  range: SystemRange;
  samples: SystemSample[];
  snapshot: SystemSnapshot;
  /** Paired machines' samples of the last 10 minutes (any range), by machine id; empty arrays left out. Absent on older servers. */
  machines?: Record<string, MachineSample[]>;
}

// ---------- capabilities (CLIs / services agents can use) ----------
export interface Capability {
  id: string;
  name: string;
  kind: "cli" | "note";
  /** How agents run it: a name on PATH or an absolute path (kind = cli). */
  command: string;
  /** One or two sentences: what it can do. Shown to the routine suggester and agents. */
  description: string;
  /** Markdown for agents: key commands, how auth works, examples, cautions. */
  usage: string;
  /** Empty = available in every project. */
  projectIds: string[];
  /**
   * Projects and specializations it serves, e.g. ["ios", "app-store", "mygame"] (owner, 2026-11-14), like
   * Routine.tags. Old data loads as []. Agents change the tags (set_tool_tags) and may add a tool (add_tool, owner
   * 2026-11-17: enabled, usesCreds and autoApprove off). The Dull agent may delete a tool or edit its description, usage
   * and command when the owner asks or approves in its chat (owner, 2026-11-22; coordinators ask with request_tool_change).
   * Name, projects, enabled, usesCreds and autoApprove stay the owner's.
   */
  tags: string[];
  /** It may be given credential file paths as arguments (e.g. --key @file:D:/creds/x.p8). The guard allows only that. */
  usesCreds: boolean;
  /** Agents may run it without asking (adds an allow rule for this command). */
  autoApprove: boolean;
  enabled: boolean;
  detected: { found: boolean; path: string | null; version: string | null; checkedAt: string } | null;
  createdAt: string;
  updatedAt: string;
}

/** The fields of a tool the Dull agent may edit (update_tool) and a coordinator may propose (request_tool_change). */
export interface ToolEdit { description?: string; usage?: string; command?: string }

/**
 * A coordinator's request_tool_change, pending until the Dull agent applies it (the owner approved) or declines it
 * (owner, 2026-11-22). One per task and tool. data/toolRequests.json.
 */
export interface ToolChangeRequest {
  id: string;
  taskId: string;
  toolId: string;
  toolName: string;
  action: "delete" | "edit";
  justification: string;
  /** edit only: the new values. */
  proposed?: ToolEdit;
  at: string;
}

/** Credentials guard: enforced on every tool call of the agents Dull runs (and of all Claude Code sessions once the global hook is installed). */
export interface GuardConfig {
  enabled: boolean;
  /** Folders or files; globs allowed. e.g. "D:/creds", "**\/creds/**" */
  protectedPaths: string[];
  /** File-name globs protected anywhere, e.g. "*.p8", ".env", "*service-account*.json" */
  protectedFiles: string[];
  /** Exceptions to the two lists above, e.g. "**\/.env.example" */
  allowPaths: string[];
  /** Secret-looking env var names that agents may still receive (all others matching the secret pattern are removed). */
  passEnv: string[];
}

/** POST /api/guard/check — dry-run the guard against a tool call (for the UI's "test" box). */
export interface GuardCheck {
  toolName: string;
  input: Record<string, unknown>;
}
export interface GuardVerdict {
  allowed: boolean;
  reason: string | null;
}

/**
 * A tool call of an agent Dull runs that the in-process credentials guard blocked (Tools → Recent blocks). Holds no
 * secret or env values: target is the call's one-line summary (a path or a command), clipped. Blocks by the global
 * Claude Code hook (other sessions on this PC) aren't recorded.
 */
export interface GuardBlock {
  at: string;
  /** null = the Dull agent. */
  taskId: string | null;
  /** AgentInfo id of the agent whose call was blocked ("dull", "task:<id>", "sub:<taskId>:<id>"). */
  agentId: string;
  tool: string;
  /** The guard's reason (names paths or variable names, never values). */
  reason: string;
  /** One-line summary of the call: a path or a command, clipped to 200 chars. */
  target: string;
}

// ---------- usage / settings ----------
/** A Claude plan rate-limit window (the SDK's `SDKRateLimitInfo.rateLimitType`). */
export type RateLimitWindow =
  | "five_hour"
  | "seven_day"
  | "seven_day_opus"
  | "seven_day_sonnet"
  | "seven_day_overage_included"
  | "overage";

/** One window, from the latest rate_limit_event of its type. */
export interface UsageWindow {
  status: "allowed" | "allowed_warning" | "rejected";
  /** 0..1 */
  utilization: number | null;
  /** Unix seconds (as the SDK sends it). */
  resetsAt: number | null;
  updatedAt: string;
}

export interface Usage {
  /** From the latest rate_limit_event (any window). */
  status: "allowed" | "allowed_warning" | "rejected" | "unknown";
  rateLimitType: string | null;
  /** 0..1 */
  utilization: number | null;
  resetsAt: number | null;
  plan: string | null;
  updatedAt: string | null;
  /** Each window the server has heard about (5-hour, weekly, weekly per model …), so they don't overwrite each other. */
  windows: Partial<Record<RateLimitWindow, UsageWindow>>;
  /**
   * The plan's meters as /usage shows them (the SDK's usage call on a zero-token probe; at boot, when an SSE client
   * connects and the last try is a minute old, every 2 min while a client is connected, after rate_limit_events at
   * most once a minute). Only windows the plan reports. null = never fetched (the strip falls back to `windows`);
   * [] = none reported.
   */
  meters: UsageMeter[] | null;
  /** Last successful fetch of `meters` (ISO). */
  metersAt: string | null;
  /** The last fetch's error (old meters stay); null after a successful one. */
  metersError: string | null;
  /**
   * ISO: a session on this login stopped at its plan limit, so Dull treats it as out until then (the reset the CLI
   * gave, else a few minutes). Cleared by a later allowed rate_limit_event on it, by the limit check (d-0132: meters
   * fetched after `limitedAt` show room on the refused window) or the owner's Resume now. null / absent / past = not out.
   */
  limitedUntil?: string | null;
  /** ISO (d-0132): when limitedUntil was set. The limit check trusts only meters fetched after it. */
  limitedAt?: string | null;
  /** d-0132: the window the hit was refused on (the CLI's rate_limit_info); null = unknown (every limit meter counts). */
  limitedWindow?: RateLimitWindow | null;
}

/**
 * Machine.limit (d-0132): a session on that paired machine stopped at its own login's plan limit. Its tasks wait in the
 * queue (Task.limitWait with machineId) and Dull asks its runner for the plan meters (runner USAGE_MIN_RUNNER+) every
 * minute or so; room on the refused window, an allowed request there, the reset or the owner's Resume now clears it.
 */
export interface MachineLimit {
  /** ISO: the reset the CLI gave, else a few minutes ahead. */
  until: string;
  /** ISO: when the hit happened. */
  at: string;
  window: RateLimitWindow | null;
}

/**
 * One plan meter from the usage call. "model" = a per-model weekly window (the server's `model_scoped`, e.g. "Fable");
 * "extra_usage" = the month's extra usage spend against its limit (resets the 1st of the month, UTC).
 */
export interface UsageMeter {
  window: "five_hour" | "seven_day" | "seven_day_opus" | "seven_day_sonnet" | "model" | "extra_usage";
  /** The model bucket's display name, for window "model". */
  model?: string;
  /** 0..1 (may pass 1); null when unknown. */
  utilization: number | null;
  /** ISO. */
  resetsAt: string | null;
  /** For window "extra_usage", when both amounts are known: in major units (44.38 = €44.38); currency an ISO code. */
  credits?: { used: number; limit: number; currency: string | null };
}

export type NotifyEvent = "needsYou" | "failed" | "done" | "milestone";
/**
 * What a task push tells the owner (server/src/attention.ts). review = "Ready for review" and paused = "Paused: waiting
 * for you" (its turn ended with steps open; not a pause for the server restart), both sent at the "done" event's level;
 * the others use their own event. Milestones aren't a push kind (sent as they come, off by default).
 */
export type PushKind = "needsYou" | "review" | "paused" | "done" | "failed";
/**
 * off = not sent; quiet/normal/high = Pushover priority -1/0/1. Web push: quiet asks for a silent notification (iPhone
 * ignores that and rings normally), high is sent with Urgency high.
 */
export type NotifyLevel = "off" | "quiet" | "normal" | "high";

/**
 * Two channels, each on its own (d-0150): Pushover (token + user key write-only, PUT /api/notifications/pushover, never
 * here) and web push to the devices that turned it on (their endpoints and keys stay in the server's secrets folder).
 * The event levels, quiet hours and link base apply to both.
 */
export interface NotificationSettings {
  provider: "pushover";
  /** Server-derived: whether the Pushover keys are stored. Ignored on PATCH. */
  configured: boolean;
  /** The owner's Pushover switch: off keeps the keys but sends nothing through Pushover. Default true. */
  pushover: boolean;
  /** Server-derived from <secrets dir>/webpush.json: the devices that get web push. Ignored on PATCH. */
  devices: PushDevice[];
  events: Record<NotifyEvent, NotifyLevel>;
  /** "HH:MM" local time; inside it everything is sent as quiet. */
  quietHours?: { from: string; to: string };
  /** Base URL for deep links in notifications, e.g. "http://<server-ip>:4280". */
  publicUrl: string;
}

/** A browser or Home Screen app that gets web push (d-0150). Its endpoint and keys never leave the server. */
export interface PushDevice {
  /**
   * The first 22 characters of base64url(SHA-256(endpoint)): the browser computes the same from its own subscription,
   * so it knows which entry is itself (web/src/lib/push.ts deviceIdOf).
   */
  id: string;
  /** From the browser that turned it on: "iPhone", "Mac · Safari", "Windows · Chrome". */
  name: string;
  /** ISO. */
  addedAt: string;
  /** The last send's failure, cleared by the next success. A device the push service says is gone is removed instead. */
  lastError?: string;
}

/** What a web push carries (server/src/webPush.ts -> web/public/sw.js, which shows it). */
export interface WebPushPayload {
  title: string;
  body: string;
  /** Opened on tap: an in-app path ("/tasks/t_x", "/messages/dull") or an absolute URL (a build's Install link). */
  url: string;
  /** Same tag = replaces the earlier notification (one per task). */
  tag?: string;
  /** The quiet level / quiet hours. */
  silent?: boolean;
}

export interface Settings {
  /** Model + effort per role (defaults per the owner's policy; see ModelRole). */
  models: Record<ModelRole, ModelChoice>;
  /** A new task's permission mode; "auto" on a fresh install (owner, 2026-11-21). */
  defaultPermissionMode: PermissionChoice;
  /** Close an idle agent process after this many minutes (session stays resumable). */
  idleCloseMinutes: number;
  /**
   * "Tasks working at once": at most this many tasks are *working* (turn in progress or background sub-agents, not blocked
   * on the owner, not waiting for another agent's reply); 0 = no limit. Default 3. It only gates starting new tasks (and
   * auto-resumes of queued ones): such a task is "queued" until a slot frees, oldest first. Soft: work already going
   * continues, and messages (the owner's and agent-to-agent) never queue for it. Per machine (owner, 2026-11-14): this
   * PC and each paired machine get this many each (a task's machine = its project's).
   */
  maxParallel: number;
  /** When a coordinator's or the Dull agent's session is handed over to a fresh one through its brief. */
  contextReset: ContextResetSettings;
  /**
   * "Ask AI automatically" (owner, 2026-11-13): "Pick a routine" also asks settings.models.suggest for a pick. Off (the
   * default): the pick page shows the instant best match, and the AI runs only when the owner taps "Ask AI".
   */
  autoAskAi: boolean;
  /**
   * Jira site, e.g. "https://acme.atlassian.net" ("" = off; owner, 2026-11-23). Ticket keys in a PR's title ("PROJ-123")
   * show as links to <jiraUrl>/browse/<key> in the PR details.
   */
  jiraUrl: string;
  notifications: NotificationSettings;
  /** Daily routine review by the Dull agent (owner, 2026-11-14; docs/NESTED.md §3). */
  curation: CurationSettings;
  /** Auto-pull of Dull's own repo (owner, 2026-11-21; PRODUCT §11). */
  autoPull: AutoPullSettings;
}

/** How often the server checks a repo's upstream for new commits. Settings.autoPull defaults to "hourly", a project's to "never". */
export type PullEvery = "hourly" | "2h" | "12h" | "daily" | "never";

/**
 * Auto-pull (owner, 2026-11-21): every `every` the server fetches its own repo. New upstream commits that fast-forward are
 * pulled with no agent once no task is working (the restart's safe moment); new starts wait meanwhile; then dependencies
 * are installed / the web app built as the changed files need, and the server restarts through the preflight when server
 * code changed. A branch that can't fast-forward (local commits not on origin, or local changes in the way) goes to the
 * Dull agent once per upstream commit: it starts a task to merge. Only under the supervisor (`bun start`).
 */
export interface AutoPullSettings {
  every: PullEvery;
  /** Server-written: when the last fetch ran (ISO). Ignored on PATCH. */
  lastCheckAt?: string;
  /** Server-written: what the last check or pull did, for Settings. Ignored on PATCH. */
  last?: AutoPullStatus;
  /** Server-written: the upstream commit last handed to the Dull agent (once per commit). Ignored on PATCH. */
  handedOver?: string;
  /**
   * Server-written: pulled commits whose follow-ups (install, build, restart) haven't all gone through. from = the commit
   * before the first of them (`git diff from HEAD` says what is owed); failedAt = HEAD when the last try failed (retried at
   * each fetch; the Dull agent hears once per HEAD). Without failedAt it waits for the safe moment. Ignored on PATCH.
   */
  owed?: { from: string; failedAt?: string };
}

/**
 * A project's auto-pull (owner, 2026-11-22): every `every` the server fetches the repo of the project's folder on this PC
 * (once per repo root when projects share one: the shortest interval wins, the status is the same on each) and, when its
 * checked-out branch tracks the remote's default branch, fast-forwards it with no agent and no model call once no task is
 * working in that repo's main checkout (tasks in their own worktree don't count). No install, build or restart. A branch
 * that can't fast-forward (local commits, or local changes in the way) goes to the Dull agent once per upstream commit: it
 * creates and starts a merge task on the project. A detached HEAD, no upstream, another branch checked out or a git
 * failure: status only (failed), retried at the next check. Wall clock, so a sleep or a restart never resets the timer.
 */
export type ProjectPullSettings = Omit<AutoPullSettings, "owed">;

/**
 * current = nothing to pull; waiting = new commits, pulling once no task is working; pulled = pulled (and restarting or
 * built as needed); handed-over = can't fast-forward, the Dull agent was asked for a merge task; failed = a fetch, pull,
 * install, build or preflight failed (text says which; the server keeps running the code it has).
 */
export interface AutoPullStatus {
  at: string;
  kind: "current" | "waiting" | "pulled" | "handed-over" | "failed";
  /** One line for Settings, e.g. "Pulled 3 commits (a1b2c3d → e4f5a6b); restarting". */
  text: string;
}

/**
 * Once a day at `at` the server wakes the Dull agent for a routine review: the routines used or changed since the
 * last pass and their tasks' outcomes; it improves, combines and scripts routines with save_routine.
 */
export interface CurationSettings {
  /** Default true. */
  enabled: boolean;
  /** "HH:MM" local time. Default "04:00". */
  at: string;
  /** Server-written: when the last review started (ISO). Ignored on PATCH. */
  lastAt?: string;
}

/**
 * When a scheduled job runs, in the server's local time (PRODUCT §44). day = every day at `at`; week = on `days`
 * (0 = Sunday … 6 = Saturday, at least one) at `at`; month = on `monthDay` (1-28) at `at`. Pure maths: shared/schedules.ts.
 */
export interface ScheduleCadence {
  every: "day" | "week" | "month";
  /** "HH:MM", 24-hour. */
  at: string;
  /** every "week" only: the weekdays, sorted, unique. */
  days?: number[];
  /** every "month" only: 1-28. */
  monthDay?: number;
}

/** Where a job runs: "auto" (the server picks at fire time, server/src/schedules.ts pickMachine), "local" = this PC, or a paired Machine.id. */
export type ScheduleMachine = "auto" | string;

/**
 * A scheduled job (owner, 2026-12-11, d-0158; PRODUCT §44): at each occurrence of `cadence` the server creates a task in
 * `projectId` from `name` + `description` (+ a job context section: last run, open follow-ups, `notes`), with `routineId`
 * (its latest version; null = Auto, the coordinator picks), on the computer `machine` resolves to, and starts it as an
 * auto start (Task.autoQueuedAt): when work of that project runs on that computer, it waits in line. It never runs twice
 * at once: while the last run (lastTaskId) is unfinished (queued, running, waiting or paused; not a draft) an occurrence
 * is skipped (lastSkip). Its coordinator files
 * findings as follow-up tasks (file_task) and keeps `notes` current (save_schedule_notes).
 */
export interface Schedule {
  /** "sch_" + 8 characters. */
  id: string;
  /** The job's name and its tasks' title, e.g. "Production health"; the task gets "<Project>: " in front like any task. */
  name: string;
  projectId: string;
  /** What the job checks, where, and what counts as a finding (markdown): the run task's description. */
  description: string;
  /** The routine every run starts with (a Routine.id, latest version at fire time); null = Auto. */
  routineId: string | null;
  cadence: ScheduleCadence;
  /** Default "auto". */
  machine: ScheduleMachine;
  /** What file_task does with a finding: "queue" (default) = a task that starts by itself in the project's line; "draft" = a draft for the owner. */
  followUps: "queue" | "draft";
  enabled: boolean;
  /**
   * The job's memory between runs (markdown, ≤ 6000 characters): known issues and the tasks filed for them, baselines,
   * what was checked last. Written by the run's coordinator (save_schedule_notes) or the owner; handed to the next run.
   */
  notes: string;
  createdAt: string;
  updatedAt: string;
  /** Server-written: when it was created, enabled or its cadence changed; occurrences before it never fire. */
  armedAt: string;
  /** Server-written: the last occurrence handled (a run created or skipped); persisted before the task is made. */
  lastFiredAt?: string;
  /** Server-written: the task of the last run (a fire or Run now). */
  lastTaskId?: string;
  /** Server-written: why the last occurrence made no task, e.g. "Skipped: the last run (d-0160) is still running"; cleared by the next run. */
  lastSkip?: string;
  /** Server-written: the unfinished run (Task.id) the "is waiting" push went out for (over a day of overlap skips): once per stuck run. */
  stuckPushedFor?: string;
  /** Server-written: the next occurrence (ISO), null when disabled. */
  nextAt?: string | null;
}

/** POST /api/schedules (and save_schedule without an id). Omitted: routineId null, machine "auto", followUps "queue", enabled true, notes "". */
export type ScheduleCreate = Pick<Schedule, "name" | "projectId" | "description" | "cadence"> &
  Partial<Pick<Schedule, "routineId" | "machine" | "followUps" | "enabled" | "notes">>;
/** PATCH /api/schedules/:id: any of these; the rest stays. */
export type SchedulePatch = Partial<Pick<Schedule, "name" | "projectId" | "description" | "routineId" | "cadence" | "machine" | "followUps" | "enabled" | "notes">>;

/** Tokens and cost of one model during a review run (the delta of the SDK's cumulative result.modelUsage). */
export interface ReviewModelUsage {
  /** Model id as the SDK reports it, e.g. "claude-opus-5-5". */
  model: string;
  /** The Dull agent's effort for its main model; absent for other models (auxiliary calls). */
  effort?: EffortLevel;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  costUsd: number;
}

/**
 * One routine review (daily or "Review now"), for Settings → Routine review → Stats (owner, 2026-11-14): how long it
 * took and what it cost, to decide whether reviews should run daily or less often. Kept in data/reviewRuns.json (newest
 * 365). A daily pass with nothing to review is recorded as skipped (no agent turn).
 */
export interface ReviewRun {
  id: string;
  /** When the review was delivered (or skipped), ISO. */
  at: string;
  /** true = the owner's "Review now"; false = the daily timer. */
  asked: boolean;
  /** skipped = nothing used or changed since the last pass; running until the agent's turn ends. */
  status: "skipped" | "running" | "done" | "failed";
  /** Routines in the review note (used or changed since the last pass). */
  routines: number;
  /** When the agent's review turn ended, ISO. */
  finishedAt?: string;
  /** The turn's own duration (SDK result.duration_ms), not the wait before it started. */
  durationMs?: number;
  /** Model round-trips in the turn (result.num_turns). */
  turns?: number;
  /** The Dull agent's session model + effort. */
  model?: string;
  effort?: EffortLevel;
  /** Per model; the total cost is their sum. */
  usage?: ReviewModelUsage[];
  costUsd?: number;
  /** Routine versions the Dull agent saved during the run. */
  changes?: number;
  /** Failed runs: why (clipped). */
  error?: string;
}

/** Context reset with a confirmed handoff (owner, 2026-11-13; docs/PRODUCT.md). */
export interface ContextResetSettings {
  /** At a turn end with context ≥ this, the agent updates its brief, confirms, and continues in a fresh session. 0 = off. Default 400000. */
  tokens: number;
  /** A session handed over at an idle close starts fresh on a wake after this many hours (sooner wakes resume). 0 = off. Default 8. */
  idleHours: number;
  /** Idle closes hand over only sessions with at least this much context; smaller ones just resume. Default 100000. */
  idleMinTokens: number;
  /**
   * Sub-agents' soft limit (owner, 2026-11-20): past this context a sub-agent is asked once to bring its notes file up to
   * date and hand back at its next break, and once more halfway to compactTokens. 0 = off. Default 200000. On a paired
   * machine too from runner 0.10.0 (LIMITS_MIN_RUNNER).
   */
  subAgentTokens: number;
  /**
   * Hard limit (owner, 2026-11-20): sessions (coordinators, their sub-agents, the Dull agent) auto-compact at about this
   * context (CLAUDE_AUTOCOMPACT_PCT_OVERRIDE), kept at least 50k above `tokens` so the diary handoff comes first. 0 = off
   * (the CLI's own threshold). Default 450000. On a paired machine too from runner 0.10.0 (LIMITS_MIN_RUNNER).
   */
  compactTokens: number;
}

export interface ModelOption {
  value: string;
  label: string;
  description: string;
  /** Effort levels the model supports; absent = no effort support. */
  efforts?: EffortLevel[];
}

/** Settings → About. */
export interface About {
  /** The app version (server/package.json). */
  version: string;
  /** Absolute path of the server's data folder (DULL_DATA or <repo>/data). */
  dataDir: string;
  /** Absolute path of the server's secrets folder (an absolute DULL_SECRETS_DIR, else ~/creds/dull; server util.secretsDir). */
  secretsDir: string;
  /** Started by the supervisor (`bun start`), so POST /api/server/restart can bring it back. */
  supervised: boolean;
  /** Addresses other devices and runners reach this server at: `http://<ipv4>:<port>` per non-internal interface (LAN, VPN),
   *  plus `http://<hostname>.local:<port>` on macOS. Read when the state loads; empty when it listens on one address only
   *  (DULL_HOST=127.0.0.1). For copy-ready `dull-runner init --url …` and the runner installer. */
  urls: string[];
  /** The port this server listens on (PORT, default 4280). */
  port: number;
  /** The server computer's OS. */
  platform: ServerPlatform;
}
export type ServerPlatform = "windows" | "macos" | "linux";

// ---------- machines: this PC + paired runners (docs/MACHINES.md, owner 2026-11-14) ----------
/** online / offline (heartbeat timeout, asleep, runner stopped); revoked = its token is gone until it is paired again. */
export type MachineStatus = "online" | "offline" | "revoked";
/** Runner version vs this server: ok; available = newer runner exists, still works; needed = protocol differs, no dispatch. */
export type RunnerUpdate = "ok" | "available" | "needed";

/** A CLI capability as detected on one machine (this PC: from Capability.detected; a runner: reported at connect). */
export interface MachineTool {
  capabilityId: string;
  found: boolean;
  /** Where it was found on that machine (absolute path), else null. */
  path: string | null;
  version: string | null;
}

export interface Machine {
  /** "local" = this PC (implicit, always online, never stored or revoked); else a paired runner. */
  id: string;
  /** Owner-editable, e.g. "Mac". This PC: "This PC". */
  name: string;
  /** Short OS line, e.g. "macOS 15.1 (arm64)" / "Windows 11". */
  os: string;
  hostname: string;
  status: MachineStatus;
  /** Last frame from the runner (this PC: now). Null = never connected. */
  lastSeenAt: string | null;
  /** When it was paired (this PC: null). */
  pairedAt: string | null;
  /** The runner's version (runner/package.json) as last reported; this PC: the server's version. */
  runnerVersion: string | null;
  /** The runner version this server ships (GET /runner/bundle.json). */
  latestRunnerVersion: string;
  update: RunnerUpdate;
  /** Folders the runner allows tasks in (its config; this PC: []). A project's folder there (Project.machinePaths) must be inside one. */
  roots: string[];
  /** CLI capabilities on that machine (list_tools shows them per machine). */
  tools: MachineTool[];
  /**
   * That machine's credentials folder (absolute, e.g. "/Users/me/creds"), as its runner reports it (runner 0.2.0+): a task
   * there names it in its prompt instead of this PC's. Absent / null = not reported (an older runner; this PC).
   */
  credsDir?: string | null;
  /**
   * Its battery (docs/MACHINES.md §10b): live only, never stored. Present only while the machine is online and its runner
   * (0.4.0+) reported a battery; absent / null otherwise (offline, an older runner, no battery: a Mac mini, this PC).
   */
  battery?: MachineBattery | null;
  /** d-0132: its own Claude login is at its plan limit (paired machines only; this PC's login keeps Usage.limitedUntil). */
  limit?: MachineLimit | null;
}

/** A paired machine's battery as its runner reads it (`pmset -g batt`, once a minute while an app is open). */
export interface MachineBattery {
  /** 0..100, whole. */
  percent: number;
  /** ac = on power but not charging (e.g. optimized charging holding at 80%). */
  state: "discharging" | "charging" | "charged" | "ac";
  /** Minutes to empty (discharging) or to full (charging); null = no estimate (still calculating, charged, ac). */
  minutesLeft: number | null;
  /** ISO, stamped by the server on receipt. */
  at: string;
}

/** POST /api/machines/pairing: shown once, typed by the owner on the machine; valid until expiresAt (10 min), single use. */
export interface PairingCode {
  /** "XXXXX-XXXXX" (Crockford base32). The server keeps only its hash, in memory. */
  code: string;
  expiresAt: string;
  /** Set when it re-pairs an existing (revoked or offline) machine: its projects' folders there stay. */
  machineId: string | null;
}

// ---------- the server's Claude login ----------
export type LoginState = "ok" | "logged_out" | "checking" | "error";

/** AppState.login: the server's own Claude login, from `claude auth status --json` (at boot, every 10 minutes, POST /api/login/check). */
export interface LoginStatus {
  login: LoginState;
  email: string | null;
  orgName: string | null;
  /** The login's subscription type, e.g. "team", "max". */
  plan: string | null;
  /** ISO; null = unknown or no end. */
  loginExpiresAt: string | null;
  /** Why login is "error", as a fixed text (never the CLI's output). */
  error: string | null;
  /** ISO; null = not checked yet. */
  checkedAt: string | null;
}

/** GET /api/state */
export interface AppState {
  projects: Project[];
  /** This PC first ("local"), then paired machines by name. */
  machines: Machine[];
  routines: Routine[];
  tasks: Task[];
  /** Scheduled jobs (PRODUCT §44), by project then name. Older servers omit it: read as []. */
  schedules: Schedule[];
  /** Coordinators, sub-agents and the Dull agent (empty until the server tracks them). */
  agents: AgentInfo[];
  /** Messages list (empty until the server has conversations). */
  conversations: Conversation[];
  usage: Usage;
  /** The server's own Claude login. Older servers omit it. */
  login?: LoginStatus;
  settings: Settings;
  models: ModelOption[];
  capabilities: Capability[];
  guard: GuardConfig;
  /** Whether the guard is also installed as a hook for all Claude Code sessions on this PC. */
  globalGuardInstalled: boolean;
  /** Recent guard blocks of the agents Dull runs, newest first (the server keeps the last 100). */
  guardBlocks: GuardBlock[];
  /** The integrations Dull found (docs/INTEGRATIONS.md), by name. */
  integrations: IntegrationInfo[];
  /** Each loaded extension's own state (docs/EXTENSIONS.md), by extension id. Absent or {} = none. */
  ext?: Record<string, unknown>;
  about: About;
}

// ---------- server -> client stream (GET /api/stream, Server-Sent Events) ----------
/** SSE event name -> data payload. The server's `broadcast` and the web's cache patches are both typed by it. */
export interface SseEventMap {
  /** Full snapshot whenever a task changes. */
  task: Task;
  task_deleted: { id: string };
  /** Persisted activity log entry. */
  event: TaskEventEnvelope;
  /** Live text tokens, not persisted. */
  delta: { taskId: string; text: string };
  routine: Routine;
  routine_deleted: { id: string };
  project: Project;
  project_deleted: { id: string };
  /**
   * A machine connected, went offline, was renamed, revoked or paired, or its battery changed (not on every heartbeat:
   * lastSeenAt is refreshed at most once a minute).
   */
  machine: Machine;
  machine_deleted: { id: string };
  /** The server's own login's usage. */
  usage: Usage;
  settings: Settings;
  capability: Capability;
  capability_deleted: { id: string };
  /** Created, edited, fired (lastFiredAt / lastTaskId / lastSkip / nextAt) or its notes changed. */
  schedule: Schedule;
  schedule_deleted: { id: string };
  guard: GuardConfig;
  /** An agent's tool call was blocked; prepend to AppState.guardBlocks, keep 100. */
  guard_block: GuardBlock;
  /** The model list, once loaded after boot. */
  models: ModelOption[];
  /** Also logged as a TaskEvent "report". */
  report: { taskId: string; report: MilestoneReport };
  agent: AgentInfo;
  agent_deleted: { id: string };
  conversation: Conversation;
  /** A new row in a Messages thread. */
  message: ThreadEntry;
  brief: Brief;
  /** Throttled to one per 2s, only while a client is connected. */
  system: SystemSample;
  /** A paired machine's stats (every 5 s while it works and a client is connected): append to SystemHistory.machines[machineId]. */
  machine_system: { machineId: string; sample: MachineSample };
  /** An integration was found, changed state or went away: the whole list (replaces AppState.integrations). */
  integration: IntegrationInfo[];
  /** An extension's state changed: replaces AppState.ext[id]. */
  ext: { id: string; data: unknown };
  /** AppState.login changed. */
  login: LoginStatus;
  /** Every 20s. */
  ping: Record<string, never>;
}
export type SseEventName = keyof SseEventMap;

// ---------- REST API (JSON; auth = one password → an HttpOnly session cookie, see server/src/auth.ts) ----------
// Public (no cookie needed):
// GET    /api/auth                                                -> AuthStatus
// POST   /api/auth/setup            { password }                  -> 204 (sets cookie) | 403 not from this PC | 409 already set
// POST   /api/login                 { password }                  -> 204 (sets cookie) | 401 wrong | 409 no password yet | 429 too many tries
// POST   /api/logout                                              -> 204 (clears this device's cookie)
// POST   /api/login/check                                         -> LoginStatus  (the server's own Claude login read again; SSE "login" when it changed)
// Runners (docs/MACHINES.md; their own auth, never the cookie):
// GET    /runner/bundle.json                                      -> { version, protocol, files } (runner code, nothing secret)
// GET    /runner/version.json                                     -> RunnerVersionInfo { version, protocol } (that bundle's; shared/runner.ts)
// GET    /runner/install.sh, /runner/install.ps1, /runner/bootstrap.mjs  ?url ?profile -> the one-line installer's scripts (docs/RUNNER.md)
// POST   /api/runner/pair           { code, name, os, arch, hostname, version, protocol } -> 201 { machineId, token } | 401 bad/expired code | 429
// GET    /api/runner/ws             WebSocket upgrade, Authorization: Bearer <token> (401 unknown/revoked); frames in shared/runner.ts
// Signed in:
// POST   /api/auth/password         { current, password }         -> 204 (new password + session: other devices signed out; sets cookie) | 403 wrong current | 429
// GET    /api/me                                                  -> 204 | 401
// GET    /api/state                                               -> AppState
// POST   /api/projects              Partial<Project>              -> Project   (path "" / absent = no folder on this PC; at least one folder)
// PATCH  /api/projects/:id          Partial<Project>              -> Project   (name, description, exclusive, kind, path, machinePaths, defaultRoutineId, autoPull: { every }, machineCheck (string, "" / null clears), claudeProject (a claude.ai project link or uuid, "" / null clears); autoPull not on the Dull project)
// DELETE /api/projects/:id                                        -> 204
// POST   /api/projects/inspect      { path }                      -> ProjectInspection  (stored on the project with that path, if any; this PC's folders only)
//        Folders: path = this PC's (must exist; "" = none); machinePaths { <machineId>: "/abs/posix/path" } on POST, merged per
//        machine on PATCH ("" / null removes that machine's folder); 400 for an unknown machine, a relative path, a path outside
//        that machine's roots (none reported yet = 400 too), a folder already used by another project on that computer, no
//        folder left, or removing / changing a folder while a task of the project runs or waits on that computer. Drafts on a
//        computer that loses the folder move to the project's default computer. The Dull project: this PC only.
// POST   /api/machines/pairing      { machineId? }                -> PairingCode (shown once; replaces an open code; machineId = re-pair that machine)
// PATCH  /api/machines/:id          { name }                      -> Machine
// POST   /api/machines/:id/revoke                                 -> Machine  (token forgotten, connection closed, status revoked; its tasks wait)
// DELETE /api/machines/:id                                        -> 204 (revokes first) | 400 a project has a folder on it or an unfinished task runs there | 400 "local"
// POST   /api/routines              Partial<Routine> & { name }   -> Routine
// PATCH  /api/routines/:id          Partial<Routine> & { note? }  -> Routine   (step/guideline/whenToUse changes create a new version; name/category don't); favorite: owner only, no version
// DELETE /api/routines/:id                                        -> 204      (archives)
// POST   /api/routines/:id/restore  { version }                   -> Routine   (Restore: vN+1 with that version's content; 400 unknown version)
// POST   /api/routines/review                                     -> 202       (wakes the Dull agent for a routine review now)
// GET    /api/routines/review/runs                                -> ReviewRun[] (newest first, up to 365; Settings → Routine review → Stats)
//        Routine.tags / Capability.tags: POST + PATCH take `tags` (any strings; stored through normalizeTags, not versioned)
//        Routine.params / Routine.build: POST + PATCH take them (not versioned; params [] and build null clear). 400: a bad
//        param (key, kind, options, default), more than 6, an unknown project, no folder on that computer, build.before
//        without a command or without a project folder on this PC, or (with build) a leaf step that isn't a script (nested
//        routines resolved).
// Builds (docs/PRODUCT.md §18; a routine with `build`; its tasks run scripts only, with no agent):
// POST   /api/builds/:routineId/start  StartBuildBody               -> 201 Task  (title "<routine> · <choice labels> · <branch>[ · <toggle label when on>]";
//        defaults filled; 400: not a build routine or archived, a bad or unknown param, a leaf step that isn't a script,
//        no project folder on its computer, startAt not ISO / not in the future / > 14 days, startAfter unknown, a draft or finished;
//        pin / commits: a key that isn't a branch param, no project folder on this PC, the branch not on origin; commits: not
//        7-64 hex, "<sha7> isn't a commit in <project>'s folder", "<sha7> isn't on <branch> on GitHub"). pin = branch params
//        built at origin's commit now (`git fetch` ≤ 1/min, then rev-parse origin/<branch>); commits = a picked commit (after
//        that fetch: rev-parse <sha>^{commit}, then merge-base --is-ancestor <sha> origin/<branch>; a key in both = commits)
//        → Task.pinnedCommits + env DULL_PARAM_<KEY>_COMMIT; the rest pull the latest when the build runs. Description
//        lines "Branch: master @ abc1234 (this commit)" / "Branch: master (latest when it starts)"; the title is the same.
// GET    /api/prs[?fresh=1]                                         -> PullRequests  (open + draft PRs linked to tasks; GitHub asked
//        at most once a minute, with fresh=1 when the last query is 5 s old; the request waits for that query; a failed query
//        keeps the last list and sets error)
// GET    /api/builds/:routineId/branches                            -> BuildBranches  (this PC's folder of the build's project)
// GET    /api/builds/:routineId/commits?branch=<name>               -> BuildCommits  (the newest 50 on origin/<name>, same folder
//        and fetch; 400: branch missing or not a name git takes; a branch origin doesn't have = [])
//        The page: Start now = PATCH /api/tasks/:id { startAt: null, startAfter: null }; Cancel a waiting build = POST
//        /api/tasks/:id/stop (it ends "stopped") or DELETE /api/tasks/:id; Ask an agent = POST /api/tasks/:id/message { text }
//        (opens a coordinator with the build's script results); Build again = the launcher filled with task.params and, as its
//        commit picks, task.pinnedCommits (Start sends them as `commits`: the same commits again);
//        "usually 34 min" = shared/params.ts usualBuildMs(tasks, routine, values).
// Attachments (d-0096; Attachment, shared/attachments.ts):
// POST   /api/uploads               raw file bytes; headers Content-Type: application/octet-stream (always, so the JSON
//        parser never touches it), X-File-Name: encodeURIComponent(name), X-File-Type: the file's MIME type -> Attachment
//        (413 past UPLOAD_MAX_BYTES; 400 empty body or no name)
// GET    /api/uploads/:id/:name                                   -> the file (raster images, PDF, text, audio, video inline;
//        anything else as a download; CSP sandbox except PDF; 404 unknown)
//        `attachments: Attachment[]` (from POST /api/uploads) rides on POST /api/tasks, PATCH /api/tasks/:id (replaces the
//        list), POST /api/tasks/:id/message and POST /api/messages/:agentId; text may then be empty. The server checks each
//        against its uploads folder (400 "Unknown attachment.") and keeps its own name, type and size.
// POST   /api/tasks                 { title, description, projectId?, folder?, machineId?, worktree? } -> Task  (folder: absolute path, else 400; worktree: this PC only)
// PATCH  /api/tasks/:id             Partial<Pick<Task,"title"|"description"|"projectId"|"folder"|"machineId"|"worktree"|"routine"|"permissionMode"|"model"|"effort">> -> Task  (folder, worktree: locked once started, like projectId; folder absolute or null;
//        routine: null = "Auto" (Task.autoRoutine: the coordinator picks); on Dull's own project the server drops integration steps, shared/dullProject.ts)
//        Both take `ext: { [extension id]: … }` (Task.ext): each part goes to its extension, which sets its fields; 400 for
//        an id that isn't loaded, or with what the extension says.
//        Task.machineId: a computer the project has a folder on (null / "local" = this PC; 400 otherwise, and for any machine
//        without a project); absent on POST = the project's default; a draft whose project changes keeps its computer when
//        the new project has a folder there, else gets the new project's default; locked once started.
//        Task.startAt / startAfter (scheduling): also on PATCH while the task is a draft or waits queued without having
//        started (else 400); null clears (a queued task then starts as soon as it may); the same checks as StartBuildBody
//        (startAfter: not itself, no cycle). POST …/start of a task with them waits "queued" ("Starts at 22:00." /
//        "Starts when \"X\" is done or ready for review."). Stop of a waiting task clears them.
// DELETE /api/tasks/:id                                           -> 204
// POST   /api/tasks/:id/draft                                     -> Task  (Move to draft: a stopped task as a new draft with its setup and
//        number; its run goes like a delete; 400: not stopped, or a build)
// GET    /api/tasks/:id/events                                    -> TaskEventEnvelope[]
// POST   /api/tasks/:id/suggest                                   -> RoutineSuggestion (also stored on the task; "Ask AI", or "Pick a routine" with autoAskAi)
// POST   /api/tasks/:id/start                                     -> Task  (a custom routine is saved to the library first)
// POST   /api/tasks/:id/summary     { mode: "ask" | "log" }       -> Task  (ask = queued message to the coordinator; log = one-shot over the log, adds a report)
// POST   /api/tasks/:id/steps/refresh                             -> Task  (owner, 2026-11-25: a queued message asking the coordinator to
//        rewrite the step list with revise_steps; sets Task.stepsRefresh; 400: not started, done, a build no agent touched;
//        409: already asked (Task.stepsRefresh set))
// POST   /api/tasks/:id/message     { text, attachments? }        -> Task  (follow-up / steer; resumes the session if needed)
// POST   /api/tasks/:id/queued/:seq/withdraw { andLater?: boolean } -> WithdrawResult  (take back a queued owner message,
//        Task.queuedInputs; andLater = also every later queued one (Edit), oldest first; 409: already taken in by the agent
//        (nothing withdrawn), not withdrawable (a paired machine), no live session; 404: no such queued row)
// POST   /api/tasks/:id/queued/:seq/now                          -> Task  (d-0135, Send now: interrupts the coordinator's
//        running turn so the queued owner message `seq` runs next (it stays queued in the CLI; the turn's open cards are
//        denied); 409: already taken in by the agent, no running turn; 404: no such queued row)
// POST   /api/tasks/:id/stop        { hard?: boolean }            -> Task  (a scheduled migration is cancelled)
// POST   /api/tasks/:id/pause                                     -> Task  (d-0133, the owner's Pause: like a soft stop, but the
//        task ends "paused" with pausedFor "owner"; 400 unless running or waiting with an agent (not a scripts-only build))
// POST   /api/tasks/:id/migrate     { to, when?: MigrationWhen, whileOffline?: "keep" | "pause" } -> Task  (docs/MACHINES.md §11;
//        when default "now", whileOffline default "keep"; 400: not started, not running / waiting / queued / paused, no
//        project or the Dull project, `to` = its computer, unknown / revoked / update-needed machine, no project folder
//        on `to`, or a migration already scheduled)
// DELETE /api/tasks/:id/migrate                                   -> Task  (cancel; 400 none scheduled, 409 while moving)
// POST   /api/tasks/:id/resume-now                                -> Task  (d-0132, the owner's Resume now for a task held by a
//        plan limit (queued with Task.limitWait): clears the out mark it waits for (the login's Usage.limitedUntil, an
//        extension's (resumeNow), or its machine's Machine.limit) and runs the queue. A limit that still holds refuses one request
//        (no tokens) and holds it again. 400: not held by a plan limit)
// POST   /api/tasks/:id/respond     RespondBody                   -> Task
// POST   /api/tasks/:id/complete                                  -> Task  (status done; counts once in routine stats; a done task as is)
// POST   /api/tasks/:id/optimize                                  -> RoutineOptimization (also stored on the task)
// POST   /api/tasks/:id/apply-optimization { asNewRoutine?: boolean; name?: string } -> Routine
// DELETE /api/tasks/:id/optimization                              -> Task  (Discard: clears Task.optimization)
// POST   /api/tasks/:id/save-routine { name? }                    -> Routine  (save the task's ad-hoc/modified routine as new or as new version)
// PATCH  /api/tasks/:id/suggestions/:sid { status: "accepted" | "dismissed" | "open" } -> Task
//        (accepted = the change is applied to the task's saved routine as version N+1 (400 when its step is gone); not from accepted back)
// PATCH  /api/settings              SettingsPatch                 -> Settings
// POST   /api/server/restart        { reason? }                   -> 202 (preflight passed; the server exits and the supervisor starts it again,
//        running tasks resume by themselves, tasks with a pending restart request are woken to verify) | 409 not supervised /
//        restart under way / preflight failed (error = why)
// GET    /api/messages/search?q=<words>                           -> MessageSearch  (every thread's text; newest 60 hits)
// GET    /api/messages/:agentId                                   -> ThreadEntry[]
// POST   /api/messages/:agentId     { text, attachments? }        -> ThreadEntry  (wakes the agent if it is asleep)
// POST   /api/messages/:agentId/read                              -> Conversation (unread = 0)
// POST   /api/messages/dull/respond DullRespondBody               -> AgentInfo  (answers one of AgentInfo("dull").pending;
//        allow applies the save / add_tool again if its commands are unchanged; the Dull agent is told the outcome)
// GET    /api/briefs/:agentId                                     -> Brief  (text "" and updatedAt "" = no brief yet)
// GET    /api/system?range=10m|1h|24h                             -> SystemHistory
// GET    /api/integrations                                        -> IntegrationInfo[]  (docs/INTEGRATIONS.md)
// POST   /api/integrations/rescan                                 -> IntegrationInfo[]  (reads every integration.json again)
// POST   /api/integrations/:id/connect                            -> IntegrationInfo  (Retry: connects unless ready, waiting ≤ 30 s
//        for the answer; a connect already under way is awaited, not repeated; off: as is) | 404
// PATCH  /api/integrations/:id      { enabled: boolean }          -> IntegrationInfo  (the owner's switch, kept in data/integrations.json) | 404
// GET    /api/integrations/:id/icon                               -> image/png | image/webp (≤ 256 KB, from its folder) | 404
// *      /api/x/<id>/…                                            -> an extension's own routes (docs/EXTENSIONS.md); 404 when it isn't loaded
// PUT    /api/notifications/pushover { token, user }              -> Settings  (write-only; stored by the server outside data/)
// POST   /api/notifications/test                                  -> 204  (Pushover only) | 400 not set up | 502 Pushover refused
// GET    /api/notifications/webpush/key                           -> { publicKey }  (the VAPID public key, made on first use)
// POST   /api/notifications/webpush/devices { subscription: { endpoint, keys: { p256dh, auth } }, name }
//        -> Settings  (adds the device or refreshes the one with that endpoint; 400 for a non-push-service endpoint)
// DELETE /api/notifications/webpush/devices/:id                   -> Settings  (404 unknown)
// POST   /api/notifications/webpush/test { id? }                  -> 204  (that device, else every device) | 400 none | 502 refused
// POST   /api/capabilities          Partial<Capability> & { name } -> Capability
// PATCH  /api/capabilities/:id      Partial<Capability>           -> Capability
// DELETE /api/capabilities/:id                                    -> 204
// POST   /api/capabilities/:id/detect                             -> Capability  (re-checks path + version)
// POST   /api/schedules             ScheduleCreate                -> 201 Schedule  (400: bad cadence, unknown project / routine / machine, no folder there)
// PATCH  /api/schedules/:id         SchedulePatch                 -> Schedule  (a cadence change or enabling re-arms it: armedAt = now)
// DELETE /api/schedules/:id                                       -> 204  (its run tasks stay)
// POST   /api/schedules/:id/run                                   -> 201 Task  (Run now: a run outside the cadence; 409 while its last run is unfinished)
// PATCH  /api/guard                 Partial<GuardConfig>          -> GuardConfig
// POST   /api/guard/check           GuardCheck                    -> GuardVerdict

/**
 * PATCH /api/settings. Each given role replaces that role's ModelChoice; notifications and contextReset merge
 * (configured is ignored; contextReset values are clamped); quietHours: null turns quiet hours off.
 */
export type SettingsPatch = Partial<Omit<Settings, "models" | "notifications" | "contextReset" | "curation" | "autoPull">> & {
  models?: Partial<Record<ModelRole, ModelChoice>>;
  curation?: Partial<Omit<CurationSettings, "lastAt">>;
  autoPull?: Pick<AutoPullSettings, "every">;
  contextReset?: Partial<ContextResetSettings>;
  notifications?: Partial<Omit<NotificationSettings, "configured" | "provider" | "quietHours" | "devices">> & {
    quietHours?: { from: string; to: string } | null;
  };
};

/**
 * AskUserQuestion answers (keys = question text): `answers` = the picked label(s) (multi-select comma-joined) or the
 * owner's own text; a skipped question has no key. `annotations[q].notes` = a note on that pick, `.preview` = the picked
 * option's preview. `response` = a reply in the owner's own words instead of the form: the CLI then shows the agent only
 * that text (no answers), so the app folds any picks into it.
 */
export type QuestionAnnotations = Record<string, { notes?: string; preview?: string }>;
/** An answered question request as the server passed it on (blank answers dropped); kept on its request_resolved row. */
export interface QuestionAnswer {
  answers: Record<string, string>;
  annotations?: QuestionAnnotations;
  response?: string;
}
export type RespondBody =
  | { requestId: string; decision: "allow" | "allow_always" | "deny"; message?: string }
  | {
      requestId: string;
      decision: "answer";
      answers: Record<string, string>;
      annotations?: QuestionAnnotations;
      response?: string;
    };
/** POST /api/messages/dull/respond: the owner's answer to one of the Dull agent's approval cards (AgentInfo.pending). */
export interface DullRespondBody {
  requestId: string;
  decision: "allow" | "deny";
  message?: string;
}

export interface ApiError {
  error: string;
}

/**
 * GET /api/auth (public): is a password set, and may this request create it (only from this PC, only while none is
 * set). The password's hash and the session secret never leave the server.
 */
export interface AuthStatus {
  configured: boolean;
  canSetup: boolean;
}
