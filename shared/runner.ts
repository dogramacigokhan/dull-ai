// Remote machines: the runner protocol (docs/MACHINES.md §2). Plain types, constants and tiny pure helpers, no imports: the
// server and the runner (both on bun) both import this file with its .ts extension.
// One WebSocket per machine, runner-initiated (outbound only). JSON frames { t: …, … }. SDK payloads (messages, options,
// permission results, MCP JSON-RPC) travel as plain JSON and are typed `unknown` here; each side casts to its SDK types.
// `task` in frames = the server's id of one query (session): "<taskId>~<suffix>", new for every session of a task, so a
// task's next session never takes frames of its previous one that is still ending on the machine.

/** Bumped when a frame changes incompatibly: a runner on another protocol gets no tasks ("Update needed"). */
export const RUNNER_PROTOCOL = 1;
/** Machine.id of this PC (implicit, always online, never stored). */
export const LOCAL_MACHINE = "local";
export const RUNNER_PAIR_PATH = "/api/runner/pair";
/** WebSocket upgrade (Authorization: Bearer <token>). A plain GET answers 401 (bad token) or 426 (token ok). */
export const RUNNER_WS_PATH = "/api/runner/ws";
/** The server pings this often; the runner answers pong. */
export const HEARTBEAT_MS = 15_000;
/** No frame for this long, on either side = a dead connection. */
export const DEAD_MS = 45_000;
/** Env overrides of the two (both sides read them; the e2e uses short values). */
export const PING_ENV = "DULL_RUNNER_PING_MS";
export const DEAD_ENV = "DULL_RUNNER_DEAD_MS";
/** Their pre-Dull names, read when the new ones aren't set (delete once nothing sets them). */
const LEGACY_PING_ENV = "ROUTINES_RUNNER_PING_MS";
const LEGACY_DEAD_ENV = "ROUTINES_RUNNER_DEAD_MS";
/** Heartbeat timings from the env (positive integers in ms), else 15 s / 45 s; dead is at least 2 pings. */
export function heartbeatTimings(env: Record<string, string | undefined>): { pingMs: number; deadMs: number } {
  const num = (v: string | undefined, fallback: number) => {
    const n = Number(v);
    return v && Number.isInteger(n) && n > 0 ? n : fallback;
  };
  const pingMs = num(env[PING_ENV] ?? env[LEGACY_PING_ENV], HEARTBEAT_MS);
  return { pingMs, deadMs: Math.max(num(env[DEAD_ENV] ?? env[LEGACY_DEAD_ENV], DEAD_MS), 2 * pingMs) };
}
/** WebSocket close code: the token was revoked (or replaced by a new pairing). The runner idles until its token changes. */
export const CLOSE_REVOKED = 4401;
/** WebSocket close code: a newer connection of the same machine took over. */
export const CLOSE_REPLACED = 4000;

/** GET (public, nothing secret): the runner's code for install and `dull-runner update`. */
export const RUNNER_BUNDLE_PATH = "/runner/bundle.json";
export interface RunnerBundle {
  /** runner/package.json version. */
  version: string;
  protocol: number;
  /** Install-root-relative path ("runner/src/main.ts") -> UTF-8 text. Only paths isBundlePath accepts. */
  files: Record<string, string>;
}
/**
 * The files a bundle may hold (both sides check it: the server when it builds one, the runner before it writes one):
 * runner/** (no node_modules, no dot files or folders, no credentials folder), shared/runner.ts, scripts/creds-guard.mjs,
 * shared/package.json (accepted since runner 0.2.1; the server sends it only once no machine runs ≤ 0.2.0, which refuses
 * it: until then the runner writes it itself). Forward slashes, relative, no "..", no drive letters.
 */
export function isBundlePath(rel: string): boolean {
  if (typeof rel !== "string" || !rel || rel.includes("\\") || rel.startsWith("/") || /^[A-Za-z]:/.test(rel)) return false;
  const parts = rel.split("/");
  const banned = (p: string) => !p || p === "." || p === ".." || p.startsWith(".") || p === "node_modules" || /^creds$/i.test(p);
  if (parts.some(banned)) return false;
  return rel === "shared/runner.ts" || rel === "shared/package.json" || rel === "scripts/creds-guard.mjs" || (parts[0] === "runner" && parts.length > 1);
}

/** POST /api/runner/pair (public). The code is typed by the owner on the machine; nothing else ever sees it. */
export interface PairRequest {
  code: string;
  name: string;
  /** Short OS line, e.g. "macOS 15.1 (arm64)". */
  os: string;
  arch: string;
  hostname: string;
  version: string;
  protocol: number;
}
/** 201: the token is shown only here; the server keeps its sha256. */
export interface PairResponse {
  machineId: string;
  token: string;
}

/**
 * The query() options a task's agent gets on a remote machine: a whitelist of the server's options (agent.ts open()).
 * Never the server's env, hooks, stderr, canUseTool or paths to executables: the runner uses its own env and its own guard
 * hook. Dull's context limits come separately (RemoteOptions.limits): a few env keys, and hooks relayed to the server.
 */
export const REMOTE_OPTION_KEYS = [
  "cwd", "settingSources", "systemPrompt", "model", "effort", "agents", "agentProgressSummaries", "permissionMode",
  "includePartialMessages", "allowedTools", "resume", "title",
] as const;
export type RemoteOptionKey = (typeof REMOTE_OPTION_KEYS)[number];
export type RemoteOptions = { [K in RemoteOptionKey]?: unknown } & {
  cwd: string;
  /**
   * In-process MCP servers by name with their non-instance settings (e.g. timeout). The runner hands the SDK a stub per
   * name whose JSON-RPC is relayed to the server's real McpServer (`mcp` frames).
   */
  sdkMcpServers: Record<string, Record<string, unknown>>;
  /** Dull's context limits (runner LIMITS_MIN_RUNNER+; older runners ignore it, the server then sends none). */
  limits?: RemoteLimits;
};

// ---------- context limits on a paired machine (d-0129) ----------
/**
 * A session there gets the context limits a session on the server's computer gets: the auto-compaction env
 * (CLAUDE_AUTOCOMPACT_PCT_OVERRIDE) and the sub-agent hooks (notes rule, soft asks, the note after a compaction), whose
 * code stays on the server: the runner registers a relay per hook event that sends `hook` and waits for `hook_result`.
 */
export const LIMITS_MIN_RUNNER = "0.10.0";
/**
 * The only env keys `limits.env` may set (both sides filter: relayedEnv): the auto-compaction threshold, the silent-turn
 * reminder's text (d-0161; an older runner drops it, so its agents get the CLI's own) and the project's linked claude.ai
 * Project (CLAUDE_PROJECT_UUID, d-0172; runner 0.11.3+, an older one drops it: no Projects tool there).
 */
export const RELAYED_ENV_KEYS = ["CLAUDE_AUTOCOMPACT_PCT_OVERRIDE", "CLAUDE_CODE_SILENT_TURN_REMINDER_TEXT", "CLAUDE_PROJECT_UUID"] as const;
export interface RemoteLimits {
  /** Added to the agent's env on the machine: RELAYED_ENV_KEYS only, string values. */
  env?: Record<string, string>;
  /**
   * Hook events (SDK HookEvent names, never PreToolUse: the runner's own guard has it) whose calls from inside a sub-agent
   * (input.agent_id set) go to the server as `hook`; the coordinator's own calls get {} on the machine, no round trip.
   */
  hooks?: string[];
}
/** Only RELAYED_ENV_KEYS with string values (anything else is dropped). */
export function relayedEnv(env: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!env || typeof env !== "object") return out;
  for (const k of RELAYED_ENV_KEYS) {
    const v = (env as Record<string, unknown>)[k];
    if (typeof v === "string") out[k] = v;
  }
  return out;
}
/** How long the runner waits for a `hook_result`; past it (or when the session ends) the hook answers {}. */
export const HOOK_RELAY_MS = 10_000;

// ---------- the linked claude.ai Project (d-0172) ----------
// Here, not in a server module, because the runner's own guard hook uses it too and its bundle ships only this shared file.
/** Claude Code's built-in tool for the session's claude.ai Project (env CLAUDE_PROJECT_UUID, Project.claudeProject). */
export const PROJECTS_TOOL = "Projects";
const PROJECTS_READS = new Set(["project_info", "project_read", "project_search", "project_memory_list", "project_memory_read"]);
/** A Projects call that only reads (info, docs, search, memory): canUseTool lets it through without a card. */
export const projectsReads = (tool: string, input: unknown): boolean =>
  tool === PROJECTS_TOOL && PROJECTS_READS.has(String((input as { method?: unknown } | null)?.method));
/**
 * Any other Projects call (project_write, project_delete, a method added later) changes the owner's Project. The tool
 * allows itself by default (CLI 2.1.323), so the guard hooks (this PC's and the runner's) ask in every mode but bypass and
 * the owner gets the usual approval card.
 */
export const projectsWrites = (tool: string, input: unknown): boolean => tool === PROJECTS_TOOL && !projectsReads(tool, input);
export const PROJECTS_WRITE_ASK = "A save or delete in the owner's claude.ai Project: it needs the owner's approval.";

/** Guard config as sent in `welcome` (= shared/types.ts GuardConfig). The runner forces enabled: true. */
export interface RunnerGuard {
  enabled: boolean;
  protectedPaths: string[];
  protectedFiles: string[];
  allowPaths: string[];
  passEnv: string[];
}
/** The capability fields the guard needs (credential-capable CLIs may get a credential path). */
export interface RunnerCap {
  id: string;
  name: string;
  kind: "cli" | "note";
  command: string;
  usesCreds: boolean;
  enabled: boolean;
}

// ---------- runner -> server ----------
export type RunnerFrame =
  /**
   * credsDir (runner 0.2.0+, optional): this machine's credentials folder (its config's credsDir, absolute), named in its
   * tasks' prompts; credsDirExists = whether it exists (existence only: the runner never lists or reads it).
   */
  | { t: "hello"; version: string; protocol: number; os: string; arch: string; hostname: string; roots: string[]; node: string; credsDir?: string; credsDirExists?: boolean }
  | { t: "pong" }
  /** One SDKMessage of a task's query, as it comes (stream_event partials included). */
  | { t: "msg"; task: string; m: unknown }
  /** The task's query ended (input ended, closed, or it threw: error). Also the answer to a refused `open`. */
  | { t: "ended"; task: string; error?: string }
  /** canUseTool on the machine: answered by the server's canUseTool(taskId) with `rpc_result`. opts = the SDK's options without signal. */
  | { t: "rpc"; id: string; task: string; kind: "canUseTool"; tool: string; input: Record<string, unknown>; opts: Record<string, unknown> }
  /** The SDK aborted that canUseTool call (its signal fired). */
  | { t: "rpc_abort"; id: string; task: string }
  /** JSON-RPC from the CLI to the in-process MCP server `server` (relayed to the server's McpServer). */
  | { t: "mcp"; task: string; server: string; m: unknown }
  /** The runner's own guard hook denied a call. agentId = the SDK's agent_id inside a sub-agent. */
  | { t: "guard_block"; task: string; agentId?: string; tool: string; input: unknown; reason: string | null }
  /**
   * A relayed hook call from inside a sub-agent (RemoteLimits.hooks, runner LIMITS_MIN_RUNNER+): input = the SDK's HookInput
   * without a PostToolUse's tool_response (the `msg` frames carry it already), toolUseId = the SDK's. Answered by `hook_result`.
   */
  | { t: "hook"; id: string; task: string; input: unknown; toolUseId?: string }
  /** Answer to `control`. */
  | { t: "control_done"; id: string; task: string; error?: string }
  | { t: "log"; level: "info" | "warn" | "error"; text: string }
  /** The CLI capabilities of `welcome` / `config` as found on this machine (sent after each of those frames). */
  | { t: "tools"; results: RunnerToolResult[] }
  /** A `script` ended (or never started: error / blocked). output = the end of its output (≤ 16k chars; the server cuts the tail). */
  | { t: "script_done"; runId: string; outcome: ScriptOutcome; exitCode: number | null; output: string }
  /** One stats sample, every STATS_MS while `watch_stats` is on (runner 0.3.0+). */
  | { t: "stats"; s: RunnerStats }
  /**
   * The battery while `watch_battery` is on (runner 0.4.0+): the first reading, then only when it changed. b = null: this
   * machine has no battery (a desktop Mac; off macOS), sent once per "on" and nothing more is read.
   */
  | { t: "battery"; b: RunnerBattery | null }
  /** Slice i (0..n-1) of the JSON of a frame longer than RUNNER_PART_CHARS (splitFrame); the server joins them (createJoiner). */
  | { t: "part"; id: string; i: number; n: number; data: string }
  /**
   * Answer to `notes_get` (runner NOTES_MIN_RUNNER+): the task's notes folder (remoteNotesDir) as NotesFiles; {} when it has
   * none; error = it couldn't be read (files then {}).
   */
  | { t: "notes"; id: string; files: NotesFiles; error?: string }
  /** Answer to `update` (runner UPDATE_MIN_RUNNER+). With state "updating" the runner closes the connection right after it. */
  | { t: "update_status"; id: string; state: RunnerUpdateState; from: string; to: string | null; detail: string }
  /**
   * Answer to `usage_get` (runner USAGE_MIN_RUNNER+): the usage call's `rate_limits` as the SDK returns them
   * (SDKControlGetUsageResponse["rate_limits"]; the server turns them into meters with usage.ts toMeters), `available` =
   * its rate_limits_available; or the error.
   */
  | { t: "usage"; id: string; available?: boolean; limits?: unknown; error?: string };

/**
 * Runner frames whose JSON is longer than this (UTF-16 units) go as `part` frames: Bun's WebSocket server closes the socket
 * on a message above 16 MiB and has no setting for it. A part stays under that even at JSON's worst escaping (6 chars a
 * unit: 12 MB) or UTF-8's (3 bytes a unit: 6 MB).
 */
export const RUNNER_PART_CHARS = 2 * 1024 * 1024;

/**
 * A frame's JSON -> the messages to send: itself, or its `part` frames in order. A slice may end inside a surrogate pair:
 * JSON escapes the lone halves, and joining the slices restores the pair.
 */
export function splitFrame(json: string, id: string): string[] {
  if (json.length <= RUNNER_PART_CHARS) return [json];
  const n = Math.ceil(json.length / RUNNER_PART_CHARS);
  const parts: string[] = [];
  for (let i = 0; i < n; i++) {
    const data = json.slice(i * RUNNER_PART_CHARS, (i + 1) * RUNNER_PART_CHARS);
    parts.push(JSON.stringify({ t: "part", id, i, n, data } satisfies RunnerFrame));
  }
  return parts;
}

/** done = a whole frame's JSON; pending = nothing to do yet; error = that frame was dropped (the text never holds its content). */
export type JoinResult = { done: string } | { pending: true } | { error: string };
/**
 * Joins `part` frames back into one frame's JSON (one joiner per connection). The parts of one id come in order (a
 * WebSocket keeps it); a part out of that order, or a frame above maxChars, drops the frame being joined (error), and
 * the later parts of the refused id are skipped.
 */
export function createJoiner(maxChars: number) {
  let cur: { id: string; n: number; parts: string[]; size: number } | null = null;
  let skip: string | null = null;
  return {
    add({ id, i, n, data }: { id: string; i: number; n: number; data: string }): JoinResult {
      if (typeof id !== "string" || typeof data !== "string" || !Number.isInteger(n) || !Number.isInteger(i) || i < 0 || i >= n) {
        cur = null;
        return { error: "malformed part" };
      }
      if (id === skip) {
        if (i === n - 1) skip = null;
        return { pending: true };
      }
      const drop = (error: string): JoinResult => {
        cur = null;
        skip = i === n - 1 ? null : id;
        return { error };
      };
      if (cur ? cur.id !== id || cur.n !== n || cur.parts.length !== i : i !== 0) return drop(`part ${i + 1} of ${n} out of order`);
      if ((cur?.size ?? 0) + data.length > maxChars) return drop(`frame over ${maxChars} characters`);
      cur ??= { id, n, parts: [], size: 0 };
      cur.parts.push(data);
      cur.size += data.length;
      if (i < n - 1) return { pending: true };
      const done = cur.parts.join("");
      cur = null;
      return { done };
    },
  };
}

/** How often a watched runner samples itself. */
export const STATS_MS = 5_000;
/**
 * = shared/types.ts MachineSample without `at` (the server stamps it). Cheap sources only, nothing that wakes the machine
 * or keeps it awake: os.cpus() deltas, vm_stat, iostat -Id, netstat -ib (macOS); absent = not readable there.
 */
export interface RunnerStats {
  cpu: number;
  threads: number;
  memUsed: number;
  memTotal: number;
  disk?: number;
  netDown?: number;
  netUp?: number;
  uptimeS: number;
}

/** How often a watched runner reads its battery (`pmset -g batt`; a frame only when it changed). */
export const BATTERY_MS = 60_000;
/** = shared/types.ts MachineBattery without `at` (the server stamps it). */
export interface RunnerBattery {
  /** 0..100, whole. */
  percent: number;
  /** ac = on power, not charging. */
  state: "discharging" | "charging" | "charged" | "ac";
  /** To empty (discharging) or to full (charging); null = no estimate. */
  minutesLeft: number | null;
}

/** One CLI capability on the machine: found by its command's basename (command -v / where), `--version`'s first line. */
export interface RunnerToolResult {
  id: string;
  found: boolean;
  path: string | null;
  version: string | null;
}
/** = shared/types.ts ScriptRun["outcome"]. blocked = the runner's guard refused the command (output = the reason). */
export type ScriptOutcome = "ok" | "failed" | "timeout" | "blocked" | "error" | "stopped";

// ---------- server -> runner ----------
export type ControlOp = "interrupt" | "setPermissionMode" | "close";
export type ServerFrame =
  | { t: "welcome"; machineId: string; name: string; guard: RunnerGuard; caps: RunnerCap[]; update: "ok" | "available" | "needed" }
  | { t: "ping" }
  /** Start a task's query() in options.cwd (refused with `ended { error }` when cwd isn't inside the runner's roots). */
  | { t: "open"; task: string; options: RemoteOptions }
  /** One SDKUserMessage of the streaming input. */
  | { t: "input"; task: string; m: unknown }
  /** End of the streaming input (the session closes after its turn). */
  | { t: "input_end"; task: string }
  /** q.interrupt() / q.setPermissionMode(mode) / q.close(); answered by `control_done`. */
  | { t: "control"; id: string; task: string; op: ControlOp; mode?: string }
  | { t: "rpc_result"; id: string; result: unknown }
  /** The answer to `hook`: the server's hooks' HookJSONOutput ({} = nothing to add). */
  | { t: "hook_result"; id: string; output: unknown }
  /** JSON-RPC from the server's McpServer back to the CLI. */
  | { t: "mcp"; task: string; server: string; m: unknown }
  /** The token was revoked: the socket closes with CLOSE_REVOKED next. */
  | { t: "revoked" }
  /** The guard or the capabilities changed on the server: live sessions use them from now on, tools are detected again. */
  | { t: "config"; guard: RunnerGuard; caps: RunnerCap[] }
  /**
   * Run a script step of `task` (a task id) on this machine: bash (/bin/bash) or pwsh (only if installed), in cwd (inside the
   * roots), the guard first, a scrubbed env plus `env` (DULL_TASK_ID / STEP_ID / PROJECT_DIR / PARAM_*), its own process
   * group, killed as a group at timeoutSec. Answered by `script_done`.
   */
  | { t: "script"; runId: string; task: string; shell: "bash" | "pwsh"; run: string; cwd: string; env: Record<string, string>; timeoutSec: number }
  /** Stop that script (its whole process group): `script_done` with outcome stopped follows. */
  | { t: "script_kill"; runId: string }
  /**
   * Sample this machine every STATS_MS (on) or stop (off). On only while the machine is at work and an app is open; a new
   * connection starts off. Runners before 0.3.0 ignore it (unknown frame).
   */
  | { t: "watch_stats"; on: boolean }
  /**
   * Read the battery now and every BATTERY_MS, reporting changes (on), or stop (off). On while the machine is online and an
   * app is open, working or idle; a new connection starts off. Runners before 0.4.0 ignore it (unknown frame).
   */
  | { t: "watch_battery"; on: boolean }
  /** Send the task's notes folder (remoteNotesDir(task)): answered by `notes` with the same id. Runner NOTES_MIN_RUNNER+. */
  | { t: "notes_get"; id: string; task: string }
  /**
   * Write these files into the task's notes folder (remoteNotesDir(task)), creating folders, before a session of that task
   * opens there (a migration lands; sent right before `open`, and the runner writes them before it handles the next frame).
   * Paths pass isNotesPath; other files there stay. No answer. Runner NOTES_MIN_RUNNER+.
   */
  | { t: "notes_put"; task: string; files: NotesFiles }
  /**
   * Update yourself from the server's bundle (an agent's `update_runner`). now false: once no session or script runs
   * (right away when idle); now true: right away, closing running sessions (their tasks wait and resume, as when the machine
   * goes offline). Answered by `update_status`. Runner UPDATE_MIN_RUNNER+ (older ones ignore it).
   */
  | { t: "update"; id: string; now: boolean }
  /**
   * d-0132: read this machine's Claude plan meters now (the SDK's zero-token usage call, as the server's planUsage does):
   * answered by `usage` with the same id. Sent while the machine's login is at its plan limit and a task waits for it.
   * Runner USAGE_MIN_RUNNER+ (older ones ignore it: the server then waits for the reset or the owner's Resume now).
   */
  | { t: "usage_get"; id: string };

/** d-0132: the first runner version that answers `usage_get`. */
export const USAGE_MIN_RUNNER = "0.11.0";

// ---------- runner self-update (d-0084) ----------
/**
 * A runner running as its service (macOS LaunchAgent, Linux systemd user unit, Windows scheduled task) updates itself from
 * the server's bundle: after a welcome whose `update` isn't "ok",
 * every UPDATE_CHECK_MS (GET RUNNER_VERSION_PATH), and on `update`. It waits until no session or script runs (unless
 * `update` says now), closes the connection, writes the bundle, runs bun install when needed and restarts its service.
 */
export const UPDATE_MIN_RUNNER = "0.8.0";
/** GET (public): { version, protocol } of the bundle the server serves (the one it booted with). */
export const RUNNER_VERSION_PATH = "/runner/version.json";
export interface RunnerVersionInfo {
  version: string;
  protocol: number;
}
/** How often a connected runner checks RUNNER_VERSION_PATH; env override (ms, the e2e uses short values). */
export const UPDATE_CHECK_MS = 60 * 60_000;
export const UPDATE_CHECK_ENV = "DULL_RUNNER_UPDATE_CHECK_MS";
/**
 * updating = it closes the connection now and comes back on `to`; waiting = sessions or scripts run (detail says which),
 * it updates once they end; current = already on the server's version; off = it can't update itself here (not running as
 * its service, or config autoUpdate false: detail says why and the manual command); failed = it tried and couldn't.
 */
export type RunnerUpdateState = "updating" | "waiting" | "current" | "off" | "failed";

// ---------- a task's notes folder on a paired machine (d-0070) ----------
/**
 * Where a task's working notes go on a paired machine (the server's own path doesn't exist there): a temp folder. A
 * migration carries the folder between computers through the server (`notes_get` / `notes_put`, docs/MACHINES.md §11.6).
 */
export const remoteNotesDir = (taskId: string) => `/tmp/dull-notes/${taskId}`;
/** The first runner version that answers `notes_get` and writes `notes_put` (older runners ignore both). */
export const NOTES_MIN_RUNNER = "0.7.0";
/** Notes-relative path (forward slashes) -> UTF-8 text. Text files only (no NUL byte), each ≤ NOTES_FILE_MAX chars. */
export type NotesFiles = Record<string, string>;
export const NOTES_FILE_MAX = 1_000_000;
/** All files of one carry together; past it the largest files are left out (the runner logs which). */
export const NOTES_TOTAL_MAX = 8_000_000;
/**
 * Credential file names (guard globs) a notes carry or the repo probe never reads, whatever the guard config says: a floor
 * under its protectedFiles (runner/src/pure.ts isCredentialFile, server/src/portable.ts SKIP_GLOBS).
 */
export const CREDENTIAL_FILES = [
  ".env", ".env.*", "*.p8", "*.p12", "*.pfx", "*.pem", "*.key", "*.jks", "*.keystore", "keystore.properties",
  "*service-account*.json", "*credentials*.json", "id_rsa*", "id_ed25519*", ".netrc", ".npmrc", ".pypirc",
];
/** A path a notes frame may carry: relative, forward slashes, no "..", no dot entries, no drive letter, no credentials folder. */
export function isNotesPath(rel: string): boolean {
  if (typeof rel !== "string" || !rel || rel.includes("\\") || rel.startsWith("/") || /^[A-Za-z]:/.test(rel)) return false;
  return !rel.split("/").some((p) => !p || p === "." || p === ".." || p.startsWith(".") || /^creds$/i.test(p));
}
