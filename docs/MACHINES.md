# Remote machines (the Mac runner): design

Owner's brief (2026-11-14): run Dull tasks on the Mac too. This PC stays the brain (tasks, routines, web app, Needs
you, restarts). The Mac runs a small **runner**: a worker with no tasks, UI or decisions of its own. Security
must-haves: outbound only (no ports on the Mac, no SSH or login to it), a one-time pairing code the owner types on the
Mac (no agent sees or stores it, the server keeps only what it needs to verify), revoke from the app, only the projects
assigned to that machine, inside their folders, the credentials guard on the Mac too. ("This PC" = the computer the
Dull server runs on; on a Mac server the app calls it "This Mac", see `docs/MAC-SERVER.md`.) (The first brief also asked for a
separate standard macOS user; the owner replaced that on 2026-11-14: the runner runs as the owner's own user, §5.)

## 1. Shape: the runner is a remote Agent SDK
- **One seam.** `agent.ts open()` builds the same `query()` options as today and calls `runQuery(machine, { prompt, options })`:
  this PC → the SDK's `query()`; a remote machine → a `RemoteQuery` with the same surface (async iterator of
  `SDKMessage`, `interrupt()`, `setPermissionMode()`, `close()`). Everything else (approvals, Needs you, reports, briefs,
  agent messages, queue, notifications, the Run page) stays as it is, so a Mac task looks exactly like a local one.
- **The runner runs `query()` on the Mac** (its own Claude login, its own `~/.claude`, the project's CLAUDE.md / skills /
  sub-agents from the Mac folder) and relays, per task:
  - **messages** Mac → PC: every `SDKMessage` as it comes (incl. partial `stream_event`s);
  - **input** PC → Mac: each user message of the streaming input; end of input;
  - **canUseTool** Mac → PC: an RPC answered by the server's existing `canUseTool(taskId)` (abort travels too). For
    `ExitPlanMode` with only `planFilePath` the runner adds the file's text as `plan` (and strips it from `updatedInput`);
  - **the in-process MCP server** (`report_progress`, `message_agent`, `update_brief`, `save_routine`, `run_script`, …):
    generic JSON-RPC relay. The runner hands the SDK `{ type: "sdk", name: "dull", timeout, instance: stub }`; the
    stub's `connect(transport)` forwards `transport.onmessage` frames to the server and feeds the server's frames to
    `transport.send` (verified in SDK 0.3.323: the SDK only calls `instance.connect(transport)`; `alwaysLoad` rides in the
    tools' `_meta`). The server connects the task's real `dullServer(taskId)` (an `McpServer`) to a transport whose
    `send` goes to the runner. No tool is re-declared on the Mac;
  - **control** PC → Mac: `interrupt`, `setPermissionMode`, `close`.
- **Not sent:** the server's `env`, `hooks`, `stderr`, `pathToClaudeCodeExecutable`. The runner uses its own env (the
  owner's login-shell env, scrubbed by the guard's `scrubEnv` + `CLAUDE_AGENT_SDK_CLIENT_APP`) and always installs its
  **own** guard hook (§5).
- **Context limits** (runner 0.10.0+, `LIMITS_MIN_RUNNER`; d-0129): `open`'s `options.limits` carries the auto-compaction
  key (`CLAUDE_AUTOCOMPACT_PCT_OVERRIDE`) and the silent-turn reminder's text (`CLAUDE_CODE_SILENT_TURN_REMINDER_TEXT`,
  d-0161; an older runner drops it): the only `RELAYED_ENV_KEYS`, both sides filter. Also the names of the hook events to
  relay (SubagentStart, PostToolUse, SessionStart; never PreToolUse). The runner adds the keys to the agent's
  env and registers a relay per event: a call from inside a sub-agent goes to the server as `hook`, and the server's own
  `subAgentHooks` answer it (`hook_result`: the notes rule, the soft asks and their rows, the note after a compaction,
  the migration ask). The coordinator's own calls get `{}` on the machine. No answer within `HOOK_RELAY_MS` (10 s), an
  abort or the session's end → `{}`. An older runner gets no `limits`: its sub-agents get the notes rule in their
  prompts, and no asks or compaction override.
- **Script steps** of a Mac task run on the Mac: `scripts.ts execute()` → RPC `script.run { runId, shell, run, cwd, env:
  DULL_TASK_ID/STEP_ID/PROJECT_DIR, timeoutSec }` → `{ outcome, exitCode, output }` (tail); `stopScripts` →
  `script.kill`. bash = `/bin/bash -c` (pwsh only if installed, else outcome error → the agent fallback), own process group,
  killed as a group; the runner runs the guard on the command first. Since 2026-11-18 (builds) `env` also
  carries the task's `DULL_PARAM_<KEY>` values: runner 0.3.0 already forwards any `^DULL_[A-Z_]+$` key, so no
  runner change or protocol bump. The server scans the returned output (the runner's last 16k chars) for
  `DULL_SUMMARY=` / `DULL_URL=` lines (NESTED.md §2). A build's `build.before` script always runs on this PC.
- **Tools per machine:** at hello the server sends the CLI capabilities `{ id, command }`; the runner checks
  `command -v <basename>` + `--version` and reports `{ id, found, path, version }`. `list_tools` shows each machine's
  result; a Mac task's prompt lists only tools found on the Mac (with the Mac path), and only those get auto-approve rules.
- **Not on a remote machine in v1:** no-project (folder) tasks, project Inspect, plan-usage meters (rate-limit events from
  the Mac are not merged into this PC's usage; the limit check below reads its meters only to clear its limit), process
  attribution on the System page, Claude accounts (`docs/guide/claude-accounts.md`: a paired machine keeps its own single
  login; its tasks show no account controls and every account request for them is refused).
- **Its own plan limit** (d-0132; the check needs runner 0.11.0+, `USAGE_MIN_RUNNER`): a turn there that stops at that
  login's plan limit holds the task instead of failing the turn, as on this PC with one account, and never switches
  accounts. `Machine.limit { until, at, window }`
  (the CLI's reset, else a few minutes ahead; persisted, `machine` SSE), the row "Mac reached its usage limit · resets
  …", the task queued with `limitWait.machineId` ("Held by Mac's usage limit · checking every minute · resets …"; an
  account's wait on this PC has `limitWait.loginKey` = the account's id instead), one
  Needs-you push per machine episode. The mark clears and its held tasks resume
  with the limit note when a request there goes through (an allowed rate_limit_event on the refused window, any window when
  it is unknown), the reset passes, the owner's Resume now runs it (refused while the limit holds: held again), or the limit
  check reads that machine's meters through its runner (`usage_get` → `usage`, §2: the SDK's zero-token usage call with the
  env its agents get; every minute while a task waits, doubled per early clear up to 15 min) and they show room. An older
  runner is asked once per limit episode to update itself (§6); until then its wait shows no checking part and ends at the
  reset or Resume now.

## 2. Protocol (`shared/runner.ts`, `RUNNER_PROTOCOL = 1`)
Runner → server only. JSON frames `{ t: …, … }` over one WebSocket.
- `POST /api/runner/pair` (public, limiter 5 per IP per 5 min) `{ code, name, os, arch, hostname, version, protocol }`
  → `201 { machineId, token }` · 401 bad/expired/used code · 429.
- `GET /api/runner/ws` (upgrade; `Authorization: Bearer <token>`; 401 before the upgrade, revoked = 401 too). The same path
  without an upgrade answers 401 (bad token) or 426 (token ok): a WebSocket can't read a failed handshake's status, so the
  runner asks it to tell "revoked" from "server down". Close codes: 4401 revoked / paired again (the runner idles until its
  token file changes), 4000 replaced by a newer connection of the same machine.
- `GET /runner/bundle.json` (public, nothing secret): `{ version, protocol, files: { "<relative path>": "<text>" } }` =
  `runner/**` (no node_modules), `shared/runner.ts`, `scripts/creds-guard.mjs`. Install, `dull-runner update` and the
  self-update (§6) use it. A snapshot taken at server boot (d-0084), not the live working tree.
- `GET /runner/version.json` (public, no-store; runner 0.8.0+ asks it every `UPDATE_CHECK_MS` = 1 h,
  `DULL_RUNNER_UPDATE_CHECK_MS` overrides): `{ version, protocol }` of that same snapshot (`RunnerVersionInfo`).
  `isBundlePath` also accepts `shared/package.json` since runner 0.2.1, but the server doesn't send it while a machine
  may still run 0.2.0 (its `update` refuses any other path): the runner writes that file itself (§5 `update`).
- Frames, runner → server: `hello { version, protocol, os, arch, hostname, roots, node, credsDir?, credsDirExists? }`
  (the last two: runner 0.2.0+, optional), `pong`, `msg { task, m }`,
  `ended { task, error? }` (also the answer to a refused `open`), `rpc { id, task, kind: "canUseTool", tool, input, opts }`
  (opts = the SDK's options minus `signal`), `rpc_abort { id, task }`, `mcp { task, server, m }`,
  `guard_block { task, agentId?, tool, input, reason }`, `control_done { id, task, error? }`, `log { level, text }`.
  `hook { id, task, input, toolUseId? }` (runner 0.10.0+, §1): a sub-agent's hook call; input = the SDK's HookInput without
  a PostToolUse's `tool_response` (the `msg` frames carry it already).
  `tools { results: [{ id, found, path, version }] }` (after each welcome / config), `script_done { runId, outcome, exitCode,
  output }` (outcome as ScriptRun's; output = the last 16k chars, the server cuts the tail), `stats { s: { cpu, threads,
  memUsed, memTotal, disk?, netDown?, netUp?, uptimeS } }` (runner 0.3.0+: every `STATS_MS` = 5 s while watched, §10),
  `battery { b: { percent, state, minutesLeft } | null }` (runner 0.4.0+: on change while watched; null = no battery, §10b),
  `part { id, i, n, data }` (runner 0.6.0+): a frame whose JSON is longer than `RUNNER_PART_CHARS` (2M chars) goes as its
  slices i = 0..n-1 in order, and the server joins them (at most 64 MiB) before it parses the frame. Why: Bun's WebSocket
  server closes the socket on an incoming message above 16 MiB and has no setting for it; a part stays under 12 MB.
  `notes { id, files, error? }` (runner 0.7.0+, §11.6): the answer to `notes_get`, the task's notes folder as
  `NotesFiles` (relative path → text; `{}` when it has none; error = it couldn't be read, files `{}`); `part` when long.
  `update_status { id, state, from, to, detail }` (runner 0.8.0+, §6): the answer to `update`; state `updating` (it
  closes the connection right after), `waiting` (detail: what still runs), `current`, `off` (it can't update itself
  there: detail says why and the manual command) or `failed`; from = its running version, to = the server's (or null).
  `usage { id, available?, limits?, error? }` (runner 0.11.0+, §1): the answer to `usage_get`, the usage call's
  `rate_limits` as the SDK returns them (the server makes meters of them, usage.ts `toMeters`); available = false: no plan
  limits for that login; error = the read failed (`machines.ts` `toUsageAnswer` checks it).
- Frames, server → runner: `welcome { machineId, name, guard, caps, update }`, `ping`, `open { task, options }` (options =
  `REMOTE_OPTION_KEYS` + `sdkMcpServers: { <name>: { timeout, … } }` + `limits?: { env?, hooks? }` for a runner 0.10.0+,
  §1), `input { task, m }`, `input_end { task }`,
  `control { id, task, op: interrupt | setPermissionMode | close, mode? }` (answered by `control_done`), `rpc_result { id, result }`,
  `hook_result { id, output }` (the hooks' HookJSONOutput; `{}` = nothing to add, also for a query the server no longer tracks),
  `mcp { task, server, m }`, `revoked`, `config { guard, caps }` (pushed when the guard or a capability changes; only
  when it differs from what that runner has), `script { runId, task, shell, run, cwd, env, timeoutSec }` (env = only
  `DULL_*`: TASK_ID, STEP_ID, PROJECT_DIR, and PARAM_<KEY> per Task.params since 2026-11-18), `script_kill { runId }`, `watch_stats { on }` (sample yourself or stop,
  §10; a new connection starts off), `watch_battery { on }` (§10b), `notes_get { id, task }` and `notes_put { task, files }`
  (runner 0.7.0+, §11.6; `task` = the task id here, not a query id: they act on `remoteNotesDir(task)`; `notes_put` has no
  answer and is on disk before the runner handles its next frame; neither is split, `notes_put` ≤ `NOTES_TOTAL_MAX` 8M
  chars), `update { id, now }` (runner 0.8.0+, §6; answered by `update_status`), `usage_get { id }` (runner 0.11.0+,
  §1: sent while that machine's login is at its plan limit and a task waits for it; answered by `usage` within 60 s, one
  read at a time). Unknown frames are ignored on both sides, so M2, the stats, the battery, `part`, the notes, the
  update, the hook and the usage frames kept protocol 1.
- Web (session cookie): `POST /api/machines/pairing { machineId? }` → `PairingCode` (shown once); `PATCH
  /api/machines/:id { name }`; `POST /api/machines/:id/revoke`; `DELETE /api/machines/:id` (400 unless unused: no project folder and no unfinished task on it);
  `AppState.machines` (this PC first), SSE `machine` / `machine_deleted`. Contract: `shared/types.ts` Machine.

## 3. Pairing and revoke
- **Code:** 10 characters of Crockford base32 shown as `XXXXX-XXXXX` (~50 bits), valid 10 minutes, single use; one open
  code at a time (a new one replaces it). The server keeps `sha256(code)` + expiry **in memory only** (a restart voids
  it). The web shows it once; nothing logs it; no MCP tool or API returns it again.
- **Typed by the owner** on the Mac, in Terminal (their own user): `dull-runner pair` (hidden prompt; never an
  argument, env var or file; never through Claude Code: the setup prompt hands this step to the owner).
- **Verify:** hash the typed code, compare with `timingSafeEqual`, check expiry, consume. Create the Machine; token = 32
  random bytes (base64url), returned once in the pairing response. The server stores only `sha256(token)` in
  `<secrets dir>/runner-tokens.json` (server process only; never in `data/`, AppState, logs or API answers).
- **Runner stores** the token at `~/.dull-runner/creds/token` (file 0600, folders 0700): only the owner's user can read
  it, and `**/creds/**` keeps every guarded agent (Mac and PC) out of it.
- **Revoke** (app → Settings › Machines): deletes the hash, closes the socket (code 4401), the tasks on that machine
  wait. The runner stops connecting on 401/4401 and idles, re-reading its token file every 10s (a new pairing resumes it).
  The machine stays listed as **Revoked**: **Pair again** makes a code bound to it (same id, the projects' folders on it
  stay); **Remove** only when unused: no project has a folder on it and no unfinished task runs there (§7).
- **Transport:** LAN is plain HTTP like the web app (a LAN sniffer could see the token, as it could the session cookie);
  away from home it goes through a VPN (e.g. Twingate or Tailscale; encrypted). Never port-forward 4280.

## 4. Heartbeat, offline, resume
- Server → `ping` every 15 s; the runner answers `pong`. No frame for 45 s on either side = dead connection. Both sides
  read `DULL_RUNNER_PING_MS` / `DULL_RUNNER_DEAD_MS` (the e2e uses 1 s / 4 s; dead ≥ 2 pings).
- **Server, connection gone:** machine offline (`lastSeenAt`). Each session on it hears it first (`RemoteQuery` →
  agent.ts `machineLost`, before the query ends): a **working** one (status running/waiting, or a turn, an ask,
  background sub-agents or a handoff in flight: pure `offline.ts offlineAction`) is detached the way a restart does it:
  `live` entry dropped first (its consume loop leaves the task alone), task → `queued` with a resume note first in
  `queuedMessages` ("The Mac (<name>) went offline (asleep or disconnected) while you were working, and this message
  resumes your session. Whatever was in flight was interrupted …") + messages held meanwhile, pending requests dropped
  (asked again), asks / `awaiting` forgotten, rows "<name> went offline. Waiting for it." + status "Waiting for <name>
  (offline).", coordinator and sub-agents asleep; a script run there ends `stopped`. An **idle** session just ends (on the
  machine's disk; the next message resumes it). Tasks in autopilot there wait too (their scripts run again when it is
  back). Messages to a started task whose machine isn't online queue behind the `machine` blocker.
- **Runner, connection gone:** closes every query and kills every script (sessions are on disk), reconnects with backoff
  1 s → 30 s, trying its URLs in order (LAN, then the VPN).
- **Hello:** machine online, version check, tool detection; `pumpQueue()` → its queued tasks `resume: sessionId` on the
  same Mac (the wake path: brief + state + the resume note, "Woke up" row). **Server restart** takes the same path
  (`recover()` queues them; the runner reconnects by itself). Both e2e-tested (§8).
- **Lid closed:** the Mac sleeps, the server times the socket out after 45 s; on wake the runner's timers see the dead
  socket and reconnect. No sleepwatcher.

## 5. The Mac
**Owner decision (2026-11-14): no separate macOS user.** The runner runs as the owner's own macOS user,
so a Mac task works exactly like one on this PC: the owner's git / gh auth, asc, gplay, Xcode, the Android SDK and
the other CLIs of their login shell, on the existing repos in `~/Projects`. This replaces the first brief's "separate
standard user" must-have. **Trade-off:** agents on the Mac have the owner's access there (their files, their CLIs'
logins), as agents on this PC do. **What still holds:** outbound only (the Mac listens on nothing); the pairing code typed
by the owner; the token 0600 under `~/.dull-runner/creds` (guarded: `**/creds/**`); tasks only in `roots`
(`~/Projects`); the runner's always-on guard (floor + the Mac's credentials folder + Keychain rule) and the same rules in
the global Claude Code hook; the permission modes (bypassPermissions refused); never root (the runner refuses uid 0).

- **User** the owner's (e.g. `<user>`), its Claude login (`dull-runner login`, or the owner's own
  `claude` login: same user, same Keychain). Bun 1.3+ (since runner 0.6.0, 2026-11-21; the plist uses the absolute
  path of the bun that ran `service install` / `update`).
- **Code** `~/dull-runner` from `/runner/bundle.json`, `bun install --frozen-lockfile --production` (the SDK at the
  server's exact version; bun picks the darwin-arm64 CLI). Runs as `bun runner/src/main.ts` (no build step).
- **Config** `~/.dull-runner/config.json` (not secret; the home folder is 0700):
  ```json
  { "name": "Mac", "urls": ["http://<server-ip>:4280"], "roots": ["/Users/<me>/Projects"],
    "credsDir": "~/creds", "passEnv": [], "env": {} }
  ```
  - `roots`: the runner refuses an `open`/`script` whose `cwd` (realpath) is outside them; the server only dispatches
    a task to its project's folder on that machine (Project.machinePaths, checked inside the roots when saved).
  - `credsDir` (default `~/creds`, the Mac's counterpart of the server's credentials folder): protected explicitly (added to the
    guard's protected paths) and reported in `hello` (absolute path + whether it exists; the runner never lists or
    reads it) → `Machine.credsDir`. A Mac task's prompt names it instead of this PC's folder, in the "Credentials" section
    and in the CLI notes (`server/src/credsFolders.ts`), so `asc … --private-key @file:~/creds/x.p8` / `gplay …
    ~/creds/….json` work there as a single unchained call of a `usesCreds` CLI (known by its id, its PC command and its
    Mac path), while `cat ~/creds/x.p8` stays blocked.
  - `passEnv`: secret-looking env names (`*TOKEN*`, `*SECRET*`, `*AUTH*`, …) the Mac's owner lets through `scrubEnv` to
    agents and scripts: a local decision (`runnerGuard(…, local)`); the server still can't add one. On macOS
    `SSH_AUTH_SOCK` always passes (a socket path; ssh-agent based git needs it). One that points at credentials (e.g.
    `GOOGLE_APPLICATION_CREDENTIALS=~/creds/play.json` for gplay) reaches the agents' env for the CLIs that read it
    themselves, but no command may name it (guard, below).
  - `env`: explicit non-secret overrides, applied last (secret-looking names and Claude's login vars are refused).
  - Token in `~/.dull-runner/creds/token`.
- **Login-shell environment** (`runner/src/shellEnv.ts`): launchd starts the runner with a bare env, so `run` first asks
  the owner's login shell (`os.userInfo().shell`, else /bin/zsh) for its env: `<shell> -l -i -c` printing a marker,
  `env -0`, a marker (stdin ignored, its own session so it never touches a terminal, 15 s; rc-file noise around the
  markers is ignored). It is merged into `process.env` before anything else runs (agents, script steps, tool detection
  see the owner's PATH: Homebrew, ~/.local/bin, pyenv, the Android SDK, gcloud, Java, …), minus session variables (PWD,
  OLDPWD, SHLVL, _, TERM*, COLORTERM, ITERM*, LC_TERMINAL*, PS1/PROMPT*, ZSH*/P9K*/POWERLEVEL*), keeping launchd's HOME,
  USER, LOGNAME, TMPDIR, SSH_AUTH_SOCK and DULL_*; then the config's `env`. On failure: one log line, launchd's env.
  Agents still get `scrubEnv` at the boundary. Not on Windows (the e2e's stand-in runner skips it).
- **LaunchAgent** `~/Library/LaunchAgents/com.dull.runner.plist` in the owner's account (RunAtLoad, KeepAlive,
  ThrottleInterval 10, logs `~/Library/Logs/dull-runner/{out,err}.log`; PATH = the login shell's, captured by `service
  install`, else `/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin`). It runs while the owner is logged in.
- **Guard:** the runner's own PreToolUse hook (always on; the server can't turn it off) runs `creds-guard.mjs
  checkToolCall` with the Mac's home (`~` = the owner's) and `runnerGuard`: the guard's defaults are a **floor**
  (protected paths/files = defaults ∪ server's; allowPaths / passEnv from the server only those the defaults have too:
  the server can drop an exception, never add one) + the Mac's own: `credsDir` and `~/Library/Keychains` protected,
  its `passEnv` (+ SSH_AUTH_SOCK) passed. Guard or capability changes reach online runners at once (`config`), also
  running sessions. It reports blocks (`guard_block` → task row + Recent blocks). Sessions with `permissionMode:
  "bypassPermissions"` (or `allowDangerouslySkipPermissions`) are refused (`ended` with the reason), and so is a switch to
  it. macOS keeps Claude's login in the Keychain, so the guard blocks `security` keychain reads (find-generic-password,
  find-internet-password, dump-keychain, export, any `-w`/`-g`, `security -i`) in any command position (chains, pipes,
  `$( )`, backticks, `sh -c`, `eval`, `sudo`/`env` prefixes) and `~/Library/Keychains` (owner's OK).
- **Env in commands (guard, 2026-11-15; this PC too, runner 0.2.1):** a Bash / PowerShell command is checked with its
  env references expanded from the env agents get theirs from (the runner's `process.env` = launchd's + the login
  shell's + config `env`; on this PC the server's or the hook's): bash `$X`, `${X}` (`${X:-word}` = word when X is
  unset), PowerShell `$env:X` / `${env:X}` (any case), cmd `%X%`; inside single quotes too (`bash -c '…'`), not in a
  quoted heredoc written to a file (`cat > f <<'EOF'`). Unset names stay as written; `$HOME` without HOME in the env
  is still the home folder. So `cat "$CREDS_ROOT/x.txt"` is blocked like the literal path, and `asc … --private-key
  "$CREDS_ROOT/AuthKey.p8"` stays allowed (one unchained call of a `usesCreds` CLI). Deny reasons name the token as
  written (`$CREDS_ROOT/x.txt`) or the variable, never a value.
  - **Path variables:** a variable whose value is an absolute or `~` path to protected credentials, or a folder
    holding a protected root (a drive root `X:/` holds `X:/creds`; the home folder and its parents don't count). Any of them may
    not be read through code or env accessors (`process.env.X` / `["X"]`, `os.environ["X"]` / `.get("X")`,
    `getenv("X")`, `ENV["X"]`, `[Environment]::GetEnvironmentVariable("X")`, `$env:X`, `printenv X`): the guard can't
    follow a value into a program. A **passEnv** one may not be named in a command at all, in any form, bare word
    included, not even as a credential CLI's argument (`gplay --key "$GOOGLE_APPLICATION_CREDENTIALS"` is blocked;
    `gplay …` reading it itself works).
  - `printenv NAME` of a secret-looking name (not in passEnv) is blocked too, like `process.env.NAME`.
  - Accessors count only as code that runs (owner's OK, 2026-11-24, d-0041): `process.env.X` only when the command runs
    node, bun, deno, tsx, npx, zx…; `os.environ` only with python, pypy or uv; `ENV[` with ruby, julia or crystal; `$env:`
    and `GetEnvironmentVariable` in PowerShell or with pwsh, dotnet or csi; `getenv(` always. A runtime counts as written
    or once the shell drops quotes and escapes (`n\ode`, `'no'de`). A JS, Python or Ruby assignment (`process.env.X = …`)
    is not a read (`==`, `=>`, `=~` are; a PowerShell `$env:X =` always is, it may be a hashtable key). So a grep
    pattern, a commit message or test code written by a heredoc may name a variable. A listing is a simple command (also
    inside `bash -c`, after `sudo`, `command`, `exec`, `nohup`, `time`, `nice`, `xargs`), not a word in a quoted pattern:
    `env` with only flags and `NAME=val` (`env -u X`, `env A=1`), `printenv` with only flags, `set`, `export` / `export
    -p`, `declare` / `typeset` with no args or only `-p` / `-x`, `compgen -e`. In Bash a token starting with `^` (a regex
    anchor) is not a path, unless the command runs `cmd` (where `^` escapes; carets are dropped then). Each refusal
    names what matched and what to do instead.
- **Global hook parity:** the owner's own Claude Code sessions on the Mac use the same guard through the global hook
  (`~/.claude/settings.json` PreToolUse: `bun ~/dull-runner/scripts/creds-guard.mjs`, which reads `../data/`). The
  runner writes its effective guard (after the floor) and the capabilities with the Mac's paths to `~/dull-runner/data/
  guard.json` / `capabilities.json` (non-secret, atomic, only when changed) at every `welcome` / `config` and after tool
  detection. `update` never writes `data/` (no bundle path is under it) and never deletes. A runner started from a
  Dull server checkout (the e2e) writes nothing there (that `data/` is the server's).
- **Commands** (as the owner; `dull-runner` = `bun ~/dull-runner/runner/src/main.ts`; home
  `DULL_RUNNER_HOME` ?? `~/.dull-runner`; every command refuses to run as root):
  - `init --name Mac --url http://<server-ip>:4280 [--url …] [--root <folder>] [--force]` writes config.json (`--root`
    defaults to `~/Projects`; `credsDir` ~/creds, empty `passEnv` / `env`; refuses to overwrite without --force);
  - `login` runs the SDK's own Claude Code CLI (`@anthropic-ai/claude-agent-sdk-darwin-arm64`) interactively: `/login`,
    then `/exit`;
  - `pair` (hidden prompt for the code from the app);
  - `service install | uninstall | status` (runner/src/service.ts; d-0103: every OS): macOS the LaunchAgent plist
    (ProgramArguments = bun, absolute main.ts, `run`; WorkingDirectory = the install root; HOME + the login shell's PATH),
    `launchctl bootstrap gui/<uid>` / `bootout` / `print`; Linux a systemd user unit `~/.config/systemd/user/dull-runner.service`
    (`Restart=always`, 10 s; the login shell's PATH; `DULL_RUNNER_SERVICE` set; `loginctl enable-linger` hint); Windows a
    scheduled task "Dull Runner" at logon running `<home>/service.ps1` hidden (a loop: the runner through cmd, log appended
    to `<home>/logs/runner.log`, its pid in `<home>/service.pid`, started again 10 s after it exits);
  - `setup --url <server>` (d-0103): the one-line installer's last step (`GET /runner/install.sh` / `install.ps1` →
    `/runner/bootstrap.mjs` writes the bundle and runs `bun install`, then `setup`): the `dull-runner` command in
    `~/.local/bin` (Windows `.cmd`), `init` when there is no config (kept otherwise), a restart of an installed service,
    the next commands. `docs/RUNNER.md`;
  - `--profile <name>` / `DULL_RUNNER_PROFILE` on every command (d-0103): one runner per server on one computer, with its
    own home `~/.dull-runner-<name>`, install folder `~/dull-runner-<name>`, command, service name; it must run from its own
    install folder (else no self-update, `update` or `service install`). No profile = the names above;
  - `status`: version, home, config (creds folder exists or not, passEnv, env names), the login-shell capture (worked or
    why not, PATH folder count), the **names** of login-shell variables `scrubEnv` strips from agents (never values) and
    Claude login variables set there, the hook data files, paired, last connection / error, service state;
  - `update [--force]` (`--into <dir>` for tests): the bundle from the first reachable URL → files written atomically
    into the install root (the folder holding `runner/`), `bun install --frozen-lockfile --production` when
    runner/package.json or runner/bun.lock changed;
    when the service is installed, the plist's PATH is refreshed from the login shell (changed: bootout + bootstrap, or
    only `kickstart` when `update` runs inside the service itself: `RUNNING_SERVICE`, read from the env the process
    started with, and children get `DULL_RUNNER_SERVICE`, d-0136), else `launchctl kickstart -k
    gui/<uid>/com.dull.runner` (no service: how to restart). The running `update` is the old code: a change to
    `update` itself works from the next update. A restart mid-task is an offline blip: the tasks resume. From 0.2.1
    `update` (and `run` at start) also writes `<install root>/shared/package.json` = `{"type":"module"}` when missing
    (Node's MODULE_TYPELESS warning for shared/runner.ts otherwise; never replaces one). **0.2.0 → 0.2.1:** the 0.2.0
    `update` doesn't write it (and would refuse it in a bundle), so the first 0.2.1 start writes it and may still warn
    once; later starts are clean. The lock file's version changed, so that update runs `npm ci` (same SDK).
    From 0.8.0 the service also updates itself (§6); `update` stays the manual way (and the one step a 0.7.0 runner needs).
    **0.5.0 → 0.6.0 (npm + Node → bun, 2026-11-21):** the 0.5.0 `update` still runs `npm ci` with the old
    package-lock.json left on disk (same SDK) and restarts the service on Node, where 0.6.0 runs too. Then point the
    `dull-runner` wrapper at bun and run `dull-runner service install`: the plist gets bun. Allow Local Network for bun
    if the log shows `EHOSTUNREACH`.
  - `run` (the service's command).
- **Script steps** (`script` frames, runner/src/script.ts): cwd realpath inside the roots, the guard on the command first
  (blocked → `script_done` outcome `blocked` with the reason; the server records the block), bash = `/bin/bash` running a
  temp file (a Windows stand-in runner: Git Bash), pwsh only if `pwsh` is on PATH (else outcome error → the agent
  fallback), env = scrubEnv minus Claude's login + the server's `DULL_*` vars only, own process group (`detached`),
  timeout / `script_kill` / lost connection kill the whole group; output capped (last 16k chars back).
- **Tools** (runner/src/tools.ts): at `welcome` and when a `config` changes the CLIs, each enabled CLI capability is looked
  up by its command's basename (no .exe), then its id (`command -v` / `where` on the login shell's PATH; an existing
  absolute command first: so this PC's `asc_6.6.1_windows_amd64.exe` is found on the Mac as `asc`), then
  `<path> --version` (3 s, first line) → `tools` → `Machine.tools`. The runner's guard knows each CLI by that path too
  (the `usesCreds` exception matches there).

## 6. Versions
`RUNNER_PROTOCOL` (shared) + `runner/package.json` version. Protocol differs → no dispatch, machine shows **Update
needed**, its tasks wait. Version differs, same protocol → works, **Update available**. `dull-runner update` fetches
the bundle, writes it, runs `bun install` when package files changed and restarts the LaunchAgent (`kickstart -k`). The
bundle is a snapshot of this PC's working tree taken when the server boots (`server/src/bundle.ts` `runnerBundle`, called
in `index.ts` `boot`; d-0084: a task's half-edited runner/ files are never shipped, and it matches
`LATEST_RUNNER_VERSION`): runner/** without node_modules / dot entries / credentials folders, shared/runner.ts,
scripts/creds-guard.mjs; every path passes `isBundlePath` and the guard. A restart takes a new one. Bump
`runner/package.json` when the runner changes so Macs see "Update available".

**Self-update (runner 0.8.0+, `UPDATE_MIN_RUNNER`; owner, 2026-11-28, d-0084).** Runner-driven. Triggers: a `welcome`
whose `update` isn't "ok", the hourly `GET /runner/version.json`, an `update` frame. Truth = the server's offered
version / protocol against the RUNNING code's `VERSION` / `RUNNER_PROTOCOL` (not the disk's, not welcome alone). Only
when it runs as its service (`DULL_RUNNER_SERVICE`, set by the systemd unit and the scheduled task, or on macOS
`XPC_SERVICE_NAME` = one of its LaunchAgent labels; install.ts `runningService`) and config.json `autoUpdate`
isn't false; otherwise `off` with the manual command (a repo-run runner, e.g. the e2e's, never writes the repo). Idle =
no session and no script; busy → `waiting`, checked again whenever a session or script ends; `now` closes them right
away (their tasks wait and resume, as offline). The update happens between connections: close the WebSocket first (no
`open` can race in), fetch the bundle, write it, `bun install` when package files changed, restart its own service
(every OS: the process exits and its service starts the new code; macOS first refreshes the plist and relies on KeepAlive,
never launchctl from inside its own job). Failure → logged, it reconnects as usual. **d-0136:** up to 0.11.0 the macOS
restart ran `bootout` + `bootstrap` from inside the service, because the login-shell capture (a fork() child: macOS sets
XPC_SERVICE_NAME=0 there) overwrote launchd's XPC_SERVICE_NAME; the bootout ended the runner before its bootstrap and
the LaunchAgent stayed unloaded until `dull-runner service install`. The merge now never takes XPC_* from the login shell. Anti-loop: an attempt for version X is recorded in
state.json; no new attempt for the same X within 30 minutes.
**Asking it:** the tool `update_runner { machine?, now? }` (`server/src/runnerUpdate.ts`), for the Dull agent and every
coordinator (sub-agents are refused): machine = a paired machine's name or id, none = every online paired machine; one
line per machine (`Mac: waiting, 0.8.0 → 0.8.1 · …`). `machines.ts` `requestUpdate` sends `update` and waits 20 s for
`update_status` (logged `[machine X] update: …`); unknown, revoked or offline machines and runners below 0.8.0 get a line
instead (0.7.0: "run `dull-runner update` in Terminal on Mac (once; later updates are automatic)"). Settings › Machines'
update tip says which of the two applies. A feature that needs a newer
runner checks the stored `Machine.runnerVersion` (`machines.ts runnerAtLeast`; this PC always passes) and says so instead
of sending frames an old runner would ignore: the notes carry needs 0.7.0 (`NOTES_MIN_RUNNER`, §11.6), the context
limits 0.10.0 (`LIMITS_MIN_RUNNER`, §1; older runners get the notes rule in their sub-agents' prompts instead), the
limit check of a machine's own plan limit 0.11.0 (`USAGE_MIN_RUNNER`, §1; an older runner held at its limit is asked
once per limit episode to update itself, its tasks wait for the reset or Resume now).

## 7. Server model
- `Machine { id, name, os, arch, hostname, status: "online"|"offline", lastSeenAt, pairedAt, runnerVersion, protocol,
  update: "ok"|"available"|"needed", roots, tools, credsDir? }` in `data/machines.json` (no secrets; `credsDir` = the
  folder's path from hello, null for an older runner; a missing folder is logged at hello). **This PC** = id `local`,
  implicit, always online, never stored.
- **Folders per computer, the computer per task** (owner, 2026-11-15; replaced `Project.machineId`): `Project.path` =
  this PC's folder ("" = none: a project only on a paired machine), `Project.machinePaths?: { <machineId>: <folder> }` =
  its folder on each paired machine (an absolute POSIX path there, or `X:/…` for a runner on Windows (the e2e), normalized
  and inside one of that machine's `roots`, pure `machines.ts machineFolder`; a machine that never reported roots
  refuses folders); at least one folder. `Task.machineId?` (absent / null = this PC) = the computer the task runs on, one
  the project has a folder on: default this PC when the project has a folder here, else its first machine
  (`shared/folders.ts`: `folderOn`, `folderMachines`, `defaultMachine`, `taskMachine`, shared by server and web); set
  while a draft (POST / PATCH `machineId`; a draft whose project changes keeps it when the new project has a folder
  there), fixed once started; tasks without a project run on this PC. The task's cwd = its project's folder on its
  computer (agent.ts `workFolder`, scripts.ts `taskFolder`); the queue (machine blocker, per-machine limit), the offline
  pause, prompts (tools, credentials folder) and the web badges all read the task's machine. **Exclusive** projects hold
  one active task per computer (queue.ts). PATCH merges `machinePaths` per machine ("" removes one); a folder that goes or
  changes is refused while a task of the project runs, waits or is queued on that computer; drafts on a computer that
  lost its folder move to the project's default. The Dull project stays this PC only. **Remove** a machine only when
  unused: no project folder on it and no unfinished (not done / failed) task there. Migration on load (`store.ts
  migrateProjectMachines`): a project with `machineId` X and path P → `machinePaths[X] = P`, path ""; its tasks without
  a machineId get X. Dull agent: `list_projects` lists each computer's folder, `set_project_folder { project, machine, folder }` sets or
  removes one ("" = remove; same rules as PATCH, `projects.ts updateProject`), `create_task { machine? }` (id or name).
- Queue: `Blocker` `machine` (offline, revoked, update needed) → "Waiting for Mac" (machine name). Tasks at once:
  `Settings.maxParallel` **per machine** (owner, 2026-11-14). Guard: Keychain rule approved (owner).

## 8. Build state
- **M1 (2026-11-14, done):** `shared/runner.ts` (protocol), `server/src/machines.ts` (registry, pairing, token hashes, WebSocket
  hub, routes), `server/src/remoteQuery.ts` (the seam's remote side: option whitelist, canUseTool RPC, MCP relay, control),
  agent.ts `runQuery` + shared `guardBlocked`, queue blocker `machine` + per-machine limit, projects `machineId`, `runner/`
  (pair / run / status). e2e `E2E_ONLY=machines` with a runner on this PC.
- **Deviations from the design above:** `task` in frames is a per-session query id (`<taskId>~q_…`), so a task's next
  session never takes frames of its previous one still ending on the machine; the token hashes file is `runner-tokens.json`; a remote project path may also be
  `X:/…` (a runner on Windows, used by the e2e); `Machine` stores no protocol (`update` is computed at hello); the guard
  config travels in `welcome` only (a guard change reaches a runner at its next connection); a connection lost while a
  session is idle ends it quietly (on the machine's disk, resumed by the next message), mid-work the task fails "Lost the
  connection to <machine>" (§4's detach + requeue is M2). A server restart should already resume Mac tasks (by design,
  not e2e-tested yet): `recover()` queues them, the reconnecting runner's hello pumps the queue, the session resumes there.
- **M2 (2026-11-14, done):** offline = pause (§4; `RemoteHooks.onLost` → agent.ts `machineLost`, `onMachineOffline` for
  autopilot tasks, pure `server/src/offline.ts`); server restart + wake e2e-tested; runner guard floor + bypass refusal +
  `config` pushes (`store.onGuardOrCapsChanged`); creds-guard Keychain rule + `~/Library/Keychains` in the defaults;
  `GET /runner/bundle.json` (`server/src/bundle.ts`) and runner `init` / `update` / `service` / `login` / `status`
  (`runner/src/ops.ts`, pure `install.ts`); script steps on the runner (`scripts.ts executeRemote` + `attachScript`,
  `runner/src/script.ts`); tools per machine (`runner/src/tools.ts`, `Machine.tools`, `agent.ts taskCaps` with the
  machine's paths, "## Tools on <machine>" in the prompt, list_tools "· this PC ✓ 6.6.1 · Mac ✗"). Heartbeat env overrides.
- **M2 deviations:** a script the runner's guard refuses comes back as outcome `blocked` (like this PC) and the server
  records the block from `script_done` (a script has no session to route a `guard_block` frame to); the guard floor also
  narrows the server's allowPaths / passEnv to the defaults' (an exception would remove protection); notes (kind note)
  aren't in a remote task's prompt (they describe this PC); a message pushed into a session in the instant its connection
  dies may be lost with it (the resume note says work was interrupted); `update` doesn't delete files a newer bundle
  dropped; the Windows stand-in runner kills a script's tree with `taskkill /T` (Git Bash's forked children may escape it;
  the Mac uses process groups).
- **The owner's user (2026-11-14, runner 0.2.0, protocol 1):** §5 as rewritten: login-shell env at `run`
  (`runner/src/shellEnv.ts`; pure `parseEnvDump` / `mergeLoginEnv` / `envOverrides` in pure.ts), config `credsDir` /
  `passEnv` / `env`, `runnerGuard(…, local)`, hello `credsDir` → `Machine.credsDir` → remote prompts
  (`server/src/credsFolders.ts`), global-hook files in `<install root>/data/`, plist PATH from the login shell (`service
  install`, `update`), `status` env lines, `init` default root, root refused. Only "this PC's" credentials folders are
  replaced in a remote prompt: the guard's absolute Windows folders (e.g. a `creds` folder at a drive root). The capture is not e2e-tested (POSIX
  only; the e2e's stand-in is Windows): `dull-runner status` on the Mac is the check.
- **Runner 0.2.1 (2026-11-15, protocol 1):** the guard's env expansion + path variables (§5 "Env in commands"; the
  same `creds-guard.mjs` on this PC); connection errors name their cause (`pure.ts netErrorText`: "fetch failed
  (EHOSTUNREACH)", on macOS + EHOSTUNREACH the Local Network hint: a launchd service without that permission can't
  reach the LAN); `shared/package.json` written by the runner (§5 `update`). Every path of the 0.2.1 bundle passes
  0.2.0's `isBundlePath`.
- **Folders per computer (2026-11-15, server + web; no runner or protocol change):** §7. The runner still gets its cwd
  from the dispatch and checks it under its roots.
- **Stats (2026-11-15, runner 0.3.0, protocol 1):** §10: `watch_stats` / `stats` frames, `runner/src/stats.ts` (parsers
  in pure.ts), `system.ts` ring + `machine_system` SSE + `GET /api/system` machines. The e2e's offline case checks: off
  without an app, on with one (a `machine_system` event, GET /api/system), off again once it closes. Not e2e-tested: the
  macOS sources (the stand-in runs on Windows: CPU + os memory only); the parsers are unit-tested against real outputs.
- **Battery (2026-11-18, runner 0.4.0, protocol 1):** §10b: `watch_battery` / `battery` frames, `runner/src/battery.ts`
  (`parsePmsetBatt` in pure.ts), `machines.ts` `toBattery` + `machineOut`; web `components/Battery`. Unit-tested (parser
  against real pmset outputs, toBattery, batteryLine); not e2e-tested (the Windows stand-in only ever sends `b: null`).
- **Notes carry (2026-11-25, runner 0.7.0, protocol 1; d-0070):** §11.6: `notes_get` / `notes` / `notes_put` frames,
  `runner/src/notes.ts` (`readNotes` / `writeNotes`, also imported by the server) + `selectNotes` in pure.ts; server
  `machines.ts` `requestNotes` / `sendNotes` / `runnerAtLeast`, `notesCarry.ts`. Unit-tested (`notesCarry.test.ts`: a real
  WebSocket with a fake runner: fetch + map into the hub, send before open, old runner, errors, timeout, restart resume,
  cancel).
- **A machine's own plan limit (2026-12-06, runner 0.11.0, protocol 1; d-0132):** §1: `Machine.limit`, `usage_get` /
  `usage` frames, `runner/src/usage.ts` `readUsage`; server agent.ts `limitHit` (remote branch), `planGate`,
  `requestWent` / `machineRateLimit`, `limitCheck.ts` (`tickMachines`, `readMachine`), `machines.ts` `requestUsage` /
  `setMachineLimit`. Unit-tested (`planLimit.test.ts`, `machines.test.ts`); e2e: the `limits` group's paired-machine
  case (held without a switch, Resume now refused again, the stand-in runner's meters clear it: `DULL_E2E_USAGE_URL`).

## 9. Must-haves → where they hold
| Must-have | Holds by |
|---|---|
| Outbound only, no SSH/login to the Mac | The runner dials out (WebSocket); the Mac listens on nothing; this PC has no Mac credentials at all |
| Code typed by the owner, never seen or stored by an agent | Shown once in the app; typed at a hidden prompt in Terminal; only its hash, in memory, 10 min |
| Server keeps only what it needs | `sha256(token)` in the secrets dir |
| Revoke | Settings › Machines → hash deleted + socket closed; runner idles |
| ~~Separate standard user~~ → the owner's own user (owner, 2026-11-14) | Never root (refused); token 0600 under `~/.dull-runner/creds` (0700, guarded); agents have the owner's access, bounded by roots, the guard and the permission modes (§5) |
| Only assigned projects, inside their folders | Server dispatch by `Task.machineId` to the project's folder there (`Project.machinePaths`, checked inside the machine's roots when saved); runner `roots` (`~/Projects`) check on every open/script |
| Credentials guard on the Mac | Runner-local hook (always on; floor + `credsDir` + Keychain rule) + the global hook with the same guard and capabilities (`~/dull-runner/data/`) |

## 10. Stats (runner 0.3.0, 2026-11-15)
Owner: the dashboard shows a System row for a paired machine next to This PC's, only while it is at work. No overhead
on the Mac, and nothing may keep it awake just to collect stats.
- **When:** the server sends `watch_stats { on: true }` only while (a) a task on that machine is running (`shared/folders.ts
  machineWorking`: status running, `taskMachine` = it) and (b) an app is open (at least one SSE client), and the machine
  isn't revoked or update-needed. Checked every heartbeat tick (≤ 5 s), sent only on change; a new connection starts off.
  Off = the runner's sampler stops: no timer, no child process, baselines forgotten. Runners before 0.3.0 ignore it.
- **Sampling** (`runner/src/stats.ts`, parsers in `pure.ts`): on = baselines at once, then one `stats` frame every
  `STATS_MS` (5 s); ticks never overlap. CPU = `os.cpus()` time deltas over every core (`threads` = their count). Memory =
  `/usr/bin/vm_stat` counted like Activity Monitor / Stats: (active + inactive + speculative + wired + occupied by
  compressor − purgeable − file-backed) × page size (`os.freemem()` on macOS counts only free pages); a tick whose
  vm_stat fails is skipped. Disk = `/usr/sbin/iostat -Id` (MB since boot over every disk, read + write) → bytes/s.
  Network = `/usr/sbin/netstat -ib -n`, the `<Link#N>` rows of `en<N>` interfaces only (Wi-Fi / Ethernet; utun = a VPN
  such as Tailscale would count twice; lo, awdl, llw, bridge, anpi … left out) → down / up bytes/s. Uptime =
  `os.uptime()`. Absolute paths, 2 s timeout, `LC_ALL=C`; a failed source leaves its field out (logged once). Rates =
  Δ / real seconds (a tick right after a wake averages over the sleep), only with a baseline; a counter going backwards
  (reboot, interface reset) skips that field once and re-baselines. Off macOS (the e2e's stand-in): os memory, no disk /
  network.
- **No wake, no keep-awake:** plain timers only; no power assertion, caffeinate or pmset. A Mac going to sleep drops its
  socket (§4); its next connection starts off, and the server turns stats on again if they are still wanted.
- **Server** (`system.ts`): `toMachineSample` validates the untrusted frame (finite numbers, cpu clamped 0..100, sizes and
  rates ≥ 0, memUsed ≤ memTotal, threads whole, optional fields only when valid, no other keys) and stamps `at` on
  receipt; a ring per machine of the last 10 minutes (≤ 120 samples), in memory only (a restart forgets it); SSE
  `machine_system { machineId, sample }` only while a client is connected; `GET /api/system` → `machines` (any range;
  machines without samples left out); removing a machine drops its ring.
- **No GPU:** `powermetrics` needs root and the runner never runs as root (§5). (IOKit's IOAccelerator "Device
  Utilization %" via `ioreg` may be readable without root; undocumented, not in this version.)

## 10b. Battery (runner 0.4.0, 2026-11-18)
Owner: show a Mac's battery whenever it is online, idle too, if that costs nothing; native-looking icons; a tap / click = the time
left / to full.
- **When:** `watch_battery { on: true }` while the machine is online, not revoked or update-needed, and an app is open
  (≥ 1 SSE client); not tied to work. Checked every heartbeat tick, sent on change; a new connection starts off.
- **Source** (`runner/src/battery.ts`, `parsePmsetBatt` in `pure.ts`): `/usr/bin/pmset -g batt` (a cheap IOKit read, no
  root), 2 s timeout, `LC_ALL=C`, once at on, then every `BATTERY_MS` (60 s); ticks never overlap. A `battery` frame only
  when percent / state / minutes changed since the last one of this "on" run (the first always goes). States: discharging;
  charging ("finishing charge" too); charged; ac ("AC attached; not charging"). minutesLeft = to empty / to full, null for
  "(no estimate)", charged, ac and a discharging 0:00. The web no longer shows minutesLeft (owner, 2026-11-19): pmset's
  estimate follows the current draw, so an idle Mac always read ~20h; still sent and validated, just not displayed. No InternalBattery line (a desktop Mac) or not macOS: `b: null`
  once, nothing more read in that run. A failed pmset is logged once and that tick skipped.
- **Cost:** one short child process a minute while an app is open; nothing while no app is open. No power assertion,
  caffeinate or pmset setting: the Mac sleeps as usual (its socket drops, the reading goes with it).
- **Server** (`machines.ts`): `toBattery` validates (percent finite → whole 0..100, state one of four, minutesLeft whole
  0..10080 else null) and stamps `at`; kept on the connection only, never in `data/machines.json`. `machineOut` adds
  `Machine.battery` (null unless online) to `AppState.machines`, every `machine` SSE and the REST answers; a `battery` frame
  is broadcast only when it changed. Offline = no battery.

## 11. Migrating a task to another computer (owner, 2026-11-15)
Owner: "for running tasks, add an option to migrate the task from the current machine to the other one … cancelable until
the migration is in progress. 'Now' should still be as non destructive as possible by giving the coordinator a bit of
time to respond, otherwise the app steps in … 'Next Opportunity' = the very next time the coordinator deems it suitable."
Contract: `Task.migration?: TaskMigration`, `MigrationWhen`, `POST|DELETE /api/tasks/:id/migrate` (shared/types.ts);
d-0070 (§11.6): `HandoverGit`, `PortabilityHit`, `TaskMigration.{unpushed, git, portability, check, notes, notesWhy}`,
`Project.machineCheck`, the runner's notes frames. Pure logic in `server/src/migration.ts` and `portable.ts`.

### 11.1 What moves, and how
- **Migratable:** a started task (`startedAt`) in running / waiting / queued / paused, with a project (not the Dull
  project: this PC only), to a computer other than its own (`taskMachine`) where the project has a folder (`folderOn`),
  not revoked or update-needed (offline is fine: §11.3). One migration at a time. Drafts keep their "This PC | Mac" switch.
- **The handover = a context reset onto another computer.** The coordinator is asked (hidden message, like the context
  handoff; `requestText`, five numbered steps) to: (1) finish only the edit it is in and start nothing new; background
  sub-agents still running (every `when` but agents, §11.2): ask each one (SendMessage) to save its notes file and commit
  its own paths (`git commit -- <paths>`), give them about a minute, then stop the ones still running (TaskStop; closing
  the session ends them); (2) make what the next session needs travel with the repo: scratchpad scripts that later steps
  still run go into the repo's tools folder (the project's runtime, repo-relative paths, lint-clean), gitignored state the
  work relies on (a mirror, a cache, downloads) gets a committed command that rebuilds it, throwaway probes stay behind;
  (3) commit its work (a WIP commit is fine) and push it to the project's remote so `to` can pull it (a branch of its own
  if it isn't on one), told that confirm_migration checks the push; (4) bring the diary up to date (update_brief, incl.
  branch + commit), paths repo-relative ("Dull maps <its folder on from> to the folder on <to>") and the rebuild commands
  for gitignored state named; (5) call `mcp__dull__confirm_migration { sync, unpushed? }` (sync = one line: how the next
  session gets the work, e.g. "pushed feat/x (abc1234) to origin", "nothing to sync", "no remote: work only on This PC";
  unpushed = why commits stay off the remote, only when it can't push) and end its turn with one line.
- **Sub-agents during the handover** (every `when` but agents; on this PC and on a runner 0.10.0+, which relays the
  sub-agents' PostToolUse to the server (§1); on an older runner step 1's ask does it): each running sub-agent's next
  tool result (PostToolUse) carries once "[Dull] This task is migrating to <to>: save your notes file and commit your
  own work now (git commit -- <your paths>), then end with a short report; the coordinator stops you shortly." + the row
  "Sub-agent <name> · asked to save its notes for the migration".
- **confirm_migration** refuses until the brief was updated after the request (`briefUpdatedSince`, like confirm_handoff)
  and when no handover was asked ("No migration was requested; carry on."). Then it checks (d-0070, `probe.ts runProbe`):
  - **The repo probe** (`portable.ts repoProbeScript(task.startedAt)`, read-only bash, 20 s) in the task's folder on
    `from` → `HandoverGit` (branch, head, upstream and its head as `from` knows it after the push (information), commits
    on no remote branch (`ahead`: `rev-list HEAD --not --remotes`, so a push to origin/feat counts while the upstream
    is origin/main), uncommitted entries, has a remote) + the portability findings (§11.6). Commits off every remote
    branch (a remote, ahead > 0) without `unpushed` → refused with `unpushedRefusal`, e.g. "main has 3 commits not on
    any remote (HEAD 1234abcd, origin/main 5678ef01): push them (`git push`), then call confirm_migration again. If you
    can't push, pass unpushed with why." (`git push` only when the upstream is the branch's own, else `git push -u
    origin <branch>`; detached: `git switch -c <branch>` first); the migration stays in handover. No remote, or not a
    git repo: no refusal.
  - **The machine check** (`Project.machineCheck`, §11.6) when the project has one: run on `to` in the project's folder
    there (60 s, the guard applies; output tail ≤ 3000 chars); `to` offline → not run ("<to> is offline"); a failure is
    stored, never a refusal.
  - The step-in deadline pauses while the checks run (up to ~80 s; a refusal gets back the time that was left) and a
    second confirm meanwhile is refused. Stored on the migration with phase moving: `sync`, `unpushed` (only while
    commits are still off the remote), `git`, `portability` (≤ 15), `check`; then MOVING is armed. Row "Handover confirmed · <sync> · <gitLine>" (`confirmedRow`; gitLine e.g.
    "main 1234abcd = origin/main" (HEAD is the upstream), "feat 1234abcd · all on a remote branch · upstream origin/main
    (5678ef01)", "main 1234abcd · 3 commits not on any remote · upstream origin/main (5678ef01)", "wip/x 1234abcd · no
    upstream · 5 commits not on any remote", "· no remote", + "· 4 uncommitted"). The tool's answer adds "Heads-up: N
    uncommitted files stay on <from>." when dirty and the portability findings ("they are listed for the next session").
- **Land** (server, no model call): the session closes (after the confirming turn's result: a quiet result like a
  handoff turn's: no result row, unread or notification; forced: `q.close()` at once), `stopScripts`, then
  `machineId = to`, `sessionId = null`, no `handoffAt`, `pending = []`, no `now` / `awaiting`, `setContext(null)`,
  `settleSubAgents`, status `queued` with the migrated note first in `queuedMessages` (+ messages pushed into the session
  that no turn consumed: every push has a uuid, each `result` echoes the consumed ones in `user_message_uuids`;
  housekeeping like the request or a handoff request isn't carried; the session then closes at once; + messages held
  meanwhile; a queued task's offline resume note for `from` is dropped), phase `waiting`, then `pumpQueue()`: the queue opens it on `to`
  when it may (its machine online, its exclusive project free there, a slot there) through deliver → a **fresh** session
  (`continuationNote` with a migration lead instead of RESET_LEAD). `open()` on `to` clears `Task.migration` and logs the
  row "Migrated from This PC to Mac" (+ " · <sync>" when confirmed). The system prompt is built for `to` (tools, creds folder).
- **At land, the paths (d-0070):** the confirm's `sync` / `unpushed` / `git` / `portability` / `check` stay on the waiting
  migration. When the project's folders on `from` and `to` differ, the coordinator's diary is rewritten with
  `portable.ts mapRoot(<folder on from>, <folder on to>)` (it doesn't count as the agent updating its brief); the notes
  carry starts before `pumpQueue()` (§11.6), and the migrated note is built from the task's state (`migratedNoteFor`,
  rebuilt in the queue when a carry settles later). `mapRoot`: a Windows folder matches in its drive form (either
  separator, doubled backslashes in JSON too, any case) and its Git Bash form (`/d/Projects/X`), a POSIX folder exactly;
  a boundary keeps `X2`, `X-old`, `X.git` out; the tail gets `/` separators on a POSIX target (a Windows target keeps it).
- **The migrated note** (after the continuation sections, i.e. the message part): "[Dull] You are continuing on
  <to> in a fresh session: the owner migrated this task from <from>. Your folder there: <path>." + how the work comes over:
  confirmed → "Your previous session handed over: “<sync>”."; forced → "Your previous session didn't confirm the handover
  (the app stepped in), so work it hadn't committed and pushed may be only on <from>."; direct (no session to hand over)
  → "Your previous session had ended; work it hadn't committed and pushed may be only on <from>." Then: "Bring the work
  over first (git fetch, the branch and commits your diary names, git status), then continue the task where it left off.
  If work is missing, say so to the owner in one line." Then a **Machine differences** block (d-0070, `MigrationDelta`),
  one "- …" line each, only those with content:
  - "This computer: <to's OS> (you were on <from's OS>)." · "Project folder: <to> (was <from>); paths in your diary were
    mapped." (folders differ) · "Repo at the handover: <gitLine>." (+ " Not pushed: <unpushed>.") · "CLI tools not found
    here: a, b." (enabled CLI capabilities for the project found on `from`, not on `to`).
  - The machine check: passed → "Machine check (`cmd`) here said:" + its output in a code block; failed → "didn't pass
    here: run it after you pull (this clone may predate it). It said:" + the output (one short line: "didn't run here
    (Mac is offline): run it after you pull …": the check runs on the target clone as it is, before the session pulls,
    so a check the handover just added may not be there yet); the
    project has one but no confirm ran it (forced / direct) → "Run the project's machine check first: `cmd` (what this
    computer lacks, and how to rebuild missing state)."; none → "This project has no machine check yet (Project › Machine
    check): if something the work needs is missing here (a browser or GPU, a CLI, gitignored state), say so to the owner
    in one line."
  - "Paths in your diary that don't exist here: …: rebuild them or use repo-relative ones." (`foreignPaths` on the mapped
    diary, ≤ 8: drive paths on a POSIX target; `/Users/…`, `/home/…`, `/private/…`, `/var/folders/…`, `/tmp/…` on
    Windows) · "Portability issues the handover left (fix them first): …" (≤ 8, "and N more") · the notes line (§11.6).
- **Code sync v1 = the project's git remote, by the agents** (the confirm checks the push). No server file transfer of
  the repo; only the notes folder goes through the server (§11.6). Follow-up: a server-relayed git bundle for projects
  without a shared remote.

### 11.2 When (MigrationWhen)
- **Delivery of the request, one channel at a time (never pushed into a busy turn,** since it would only be seen at
  the turn's end and could start a stray turn in a closing session): (a) appended to the result of the coordinator's
  next `mcp__dull__*` tool call (every dull tool is wrapped; report_progress evaluates its trigger first);
  (b) pushed at its turn's end (`result`); (c) pushed at once when its session is open but idle (no turn); (d) a wake
  (deliver → open "wake") when it has no session, its source is online and nothing blocks a message. "Own turn" = the
  turn the pushed / waking request started.
- **now:** asked at once. **agents** (After sub-agents; owner, 2026-11-25, d-0070): asked at once, no deadline; the
  request leads "Start no new sub-agents and let the running ones finish (until then carry on with your own work); once
  none is running, hand over:" and step 1 has no ask to stop them (nor does the sub-agents' hook, §11.1).
  **opportunity:** asked at once, no deadline; the request says "at your next clean moment … until then carry on"; the
  coordinator confirms when it is ready. agents and opportunity are **patient** (`migration.ts isPatient`): no step-in
  while the task works, and every rule special to opportunity applies to agents too. **step:** at its next
  report_progress with status done / skipped / failed for a step (not stepId "task"): the request rides on that call's
  result. **milestone:** at its next report_progress (any). Any `when`: a turn that ends with the task no longer working (paused, review, failed) is
  the moment (request as its own turn); a task that ends done drops its migration ("Migration cancelled: the task
  finished"). A task with no live session (asleep paused, queued) is migrated at once whatever `when` says (nothing is
  in flight): wake for the handover when possible (d), else land directly ("direct": a queued task, e.g. waiting for its
  offline source).
- **The app steps in** (now / step / milestone; the patient ones only once the task no longer works; `stepInAt`): GRACE
  (2 min) after a request that isn't the coordinator's own turn → interrupt that turn (`q.interrupt()`; the owner's open requests denied "The owner is migrating this task to
  <to>; ask again after the move if still needed." and cleared; the interrupted result is quiet, not failed), then push
  the request as its own turn (`interrupted: true`, row "The app interrupted the turn for the handover") → HANDOVER
  (3 min) without a confirmation → land **forced**. An own turn (idle push, wake) gets HANDOVER right away, then forced;
  it lands forced at once when it ends without a confirm and the task no longer works (opportunity and agents have no
  deadline: it would wait in handover forever). A pushed request queued behind another message's turn waits for its own turn.
  After confirm: MOVING (1 min) for the turn to end, then forced close (the land counts as confirmed). Env overrides for
  the e2e: `DULL_MIGRATE_GRACE_MS`, `DULL_MIGRATE_HANDOVER_MS`, `DULL_MIGRATE_MOVING_MS`. Timers in memory.
- A context-handoff turn in flight is a busy turn (the request waits for its end; a fresh session it opens gets it).
  `maybeHandoff` never starts while a migration is in handover / moving.

### 11.3 The target offline (`whileOffline`, only asked while it is offline; default keep)
- **keep:** the task works on where it is; the migration waits ("scheduled", not armed) until `to` is online
  (`onMachineOnline`), then `when` applies from that moment.
- **pause:** `when` applies now; after the handover the task waits queued on `to` (phase waiting, "Waiting for Mac
  (offline)") and opens there when it is back.
- `to` going offline later: scheduled + keep waits again; handover / moving go on and land in waiting.

### 11.4 Cancel, stop, restart, edge cases
- **Cancel** (`DELETE …/migrate`; every phase but moving, 409 then): scheduled → dropped; handover → dropped, timers
  cleared, and if the request reached the coordinator it gets "[Dull] The owner cancelled the migration to <to>:
  carry on here." (delivered like any message); waiting → `machineId = from`, the migrated note replaced by "[Dull]
  The owner cancelled the migration to <to>: you stay on <from>, in <folder>. Continue where your previous session left
  off (your diary says where the work is).", then `pumpQueue()` (fresh session on `from`). Row "Migration to <to>
  cancelled".
- **Stop** (owner) drops a migration that hasn't landed (row). `complete` can't happen while one runs (not running).
- **Source offline** mid-way (machineLost / onMachineOffline): scheduled and armed, handover or moving → land directly
  (no confirmation possible). **Server restart:** `recover()` lands handover / moving tasks directly (the session is gone;
  direct wording); scheduled and waiting stay (a waiting task whose notes were carrying fetches them again, §11.6).
- **Removing the target machine** drops migrations to it. **Deleting the task** clears its timers.
- **Rows** (task log, quiet system rows): "Migration to Mac scheduled · now" (· after the running sub-agents / · next step
  / · next milestone / · when the agent is ready; + " · after Mac is online" for keep, " · pauses until Mac is online" for
  pause, while it is offline), "Handover requested · migrating to Mac" (+ " · the app steps in at 14:32"), "Sub-agent
  <name> · asked to save its notes for the migration", "Handover confirmed · <sync>" (+ " · <gitLine>"), "The app
  interrupted the turn for the handover", "The app stepped in: no handover confirmed", "Handed over · waiting for Mac",
  "Migrated from This PC to Mac", "Migration to Mac cancelled".

### 11.5 Web
- **Entry points:** the task panel's footer (Dashboard and Tasks; owner, 2026-11-16: moved from a Tasks-row ⋯ menu,
  icon-only) has an `ArrowRightLeft` icon labelled "Migrate to Mac…" (one target) / "Migrate to…" (several) that opens
  the sheet; a blocked item is a dimmed icon whose menu holds the disabled item and its fix; a cancelable migration's
  Cancel is in the panel's strip. The Run page header menu has the items, "Cancel migration" included.
  Every started running / waiting / queued / paused task shows the item once another computer is paired (not revoked;
  owner, 2026-11-16: hidden items made the feature look absent). When it can't move, the item is disabled with why under
  it (pure `migrateItem` in web/src/lib/migration.ts): "No project: This PC only", "Dull runs on This PC only"
  (`Project.self`, set by the server on every project it sends), "Mac needs a runner update" / "Mac is revoked" (several:
  "Runner update or re-pairing needed"), "No folder on Mac" (several: "No folder on other computers") plus an enabled
  "Set folder on Mac…" / "Set folders…" that opens the project's edit panel (`/projects?edit=<id>`). No item while a
  migration is moving.
- **Migrate sheet** (`ResponsivePanel`, title "Migrate task", sub = task title; phone = bottom drawer, desktop = dialog):
  - **To:** radio rows (NewMessageSheet's RadioGroup look), one per target (the project's computers minus the current):
    Monitor (This PC) / Laptop (paired) icon, name, status with a StatusDot: "Idle" (online, nothing working there:
    `!machineWorking`), "2 tasks working", "Offline · seen 5m ago", disabled "Revoked" / "Update needed". Default: the first
    idle one, else the first online, else the first enabled.
  - **When:** Segmented Now* / After sub-agents / Next opportunity / Next step / Next milestone (`whenOptions`; Next
    step only for a task with steps) in rows: two per row on phones (an odd last one spans the row); from 640px five go
    3 + 2, four stay one row (d-0070). One hint line for the selected option (`whenHint`): "Running sub-agents save their
    notes, then stop; the agent hands over now (the app steps in after 2 min)." / "Running sub-agents finish first (no
    new ones start); then the agent hands over." / "The agent picks a clean moment." / "After “<current step title>”."
    (+ " and N more" for parallel steps; no current step: "When the current step ends.") / "At the agent's next progress
    report." Hidden when the task isn't running / waiting (it migrates at once).
  - **Until <X> is online:** only while the selected target is offline (live from the `machine` SSE: it disappears when
    X comes online, its value kept): Segmented "Pause the task" / "Keep running"* + one hint: "Hands over <now / at the
    next step / …>, then waits for X." / "Works on here; migrates <…> once X is online."
  - Footer: Cancel, primary "Migrate to <X>". Errors toast (global); success toast "Migration scheduled" / "Migrating to X".
- **State:** pure `migrationLine(task, machines, now)` → `{ text, short, tone, cancelable }`: scheduled "Migrate to Mac ·
  at the next step" / "· at the next milestone" / "· after the running sub-agents" / keep + offline "· waits for Mac to
  come online"; handover "Migrating to Mac · handing over · app steps in 14:32" (opportunity: "Migrate to Mac · at the
  agent's next clean moment"; agents: "Migrate to Mac · after the running sub-agents", Tasks row "… · after sub-agents";
  interrupted: "Migrating to Mac · interrupted for the handover"); moving "Migrating to Mac…"; waiting "Migrating to Mac
  · handed over · waiting for Mac" (online: "· queued on Mac"). Tasks row: in the note slot (phones too), with an
  `ArrowRightLeft` icon. Run page: a slim strip above the dock (icon, line, "Cancel" ghost button while cancelable); the
  task panel shows the same strip above its tabs.
- **Machine check** (Edit project, between Pull updates and Exclusive; not on the Dull project): optional monospace
  field, placeholder `bun tools/doctor.mjs`, hint "Runs in the project folder on the computer a task migrates to; its
  output goes to the agent. Leave empty for none."; sent as `machineCheck` only when changed ("" clears).

### 11.6 What travels (owner, 2026-11-25, d-0070)
Owner, after the first migration between computers (d-0066): tooling agents build must not be tied to one OS or one
computer. There, helper scripts sat in the session scratchpad, gitignored state (a preview mirror) existed only on the
first computer and briefs were full of its absolute paths; the session on the other computer rediscovered all of it.
Fix it properly: tools worth keeping go into the repo (cross-platform, repo-relative), gitignored state gets a committed
rebuild command, Dull maps the project root and lists the machine differences. Not wanted: parallel .ps1 / .sh copies,
faking one computer's paths on another (symlinks), copying scratchpads between computers. Decisions: tooling and state travel only through the repo; the notes folder
through the server; the portability check advises, the push check (§11.1) blocks with an escape (`unpushed`).
- **The rule** (every coordinator's "How to work", `context.ts TRAVEL_RULE`): "Tooling and state travel only through the
  repo (the task may move to another computer): throwaway probes stay in the session scratchpad; a script a later step,
  agent or task runs again goes into the repo's tools folder (the project's runtime, repo-relative paths, lint-clean,
  committed); gitignored state the work relies on gets a committed command that rebuilds it; briefs, notes and sub-agent
  briefs use repo-relative paths." The handover request repeats it (§11.1 steps 2 and 4).
- **Portability check** (`portable.ts`; run by `probe.ts runProbe` on the task's computer: Git Bash on this PC, a
  `script` frame on a paired one; not a step run, no TaskEvent): `repoProbeScript(since = task.startedAt)`, bash for Git
  Bash and macOS bash 3.2, read-only (no fetch, no index write), prints the git state + what the repo gained since the
  task started (committed or not, untracked included): new .ps1 / .psm1 / .bat / .cmd / .vbs files and added lines with
  a drive path or `/Users|home/<name>/…` (absolute-path), `AppData/Local/Temp`, `/tmp/claude…`, `/private/tmp/…`,
  `/var/folders/…` (temp-path; a plain `/tmp/x` isn't one) or powershell / pwsh / `cmd /c` / a .ps1 / .bat name
  (windows-tool). One finding per line (temp > absolute > tool), deduped by kind + file + text, ≤ 50 (scan ≤ 200 lines,
  ≤ 50 files). Left out: tests and fixtures, logs, lockfiles, binaries, and credentials (creds/, .env*, key and
  keystore files … (`CREDENTIAL_FILES`), plus the live guard's own rules: its protectedFiles anywhere, its `**/…`
  protectedPaths, an absolute one inside the folder (`guardSkipGlobs`); filtered by name before any file is read, so the
  script also passes a runner's guard). Untracked files reach grep only as regular files (never a symlink); every git
  call runs with `core.fsmonitor=false` (the repo's config runs no command from the probe). Advisory:
  - at each step-done report (report_progress status done, any step incl. "task"; a task with a project folder, only
    when the project has a folder on two computers or more, not during a handover; 8 s, failures silent) new findings
    (once each per task, in memory) come back on the tool result: "[Dull] Portability check (what the repo gained since
    this task started, your commits and others'; the task may move to another computer):" + one line each (≤ 10, "and N
    more"; e.g. "tools/x.ps1 · Windows-only tool", "docs/a.md:12 · D:/Projects/X/docs/a.md · absolute path") + "… Fix
    the ones your work added, or say in your next report why one must stay.";
  - at the confirm (§11.1): in the answer, on the migration (≤ 15) and in the migrated note (≤ 8).
- **Machine check** (`Project.machineCheck`): a committed, read-only command run with bash in the project's folder (e.g.
  `bun tools/doctor.mjs`) that prints what the project needs from a computer and what is missing there: runtimes and SDKs,
  browser / GPU, CLI tools, gitignored state (mirrors, caches) with the command that rebuilds it. Set in Edit project
  (§11.5), by `PATCH /api/projects/:id { machineCheck }` (trimmed, ≤ 300 chars; "" / null clears; POST doesn't take it) or
  the Dull agent's `set_project_check { project, command }` ("" clears; `list_projects` shows "machine check: …"). Runs at
  the confirm on `to` (§11.1); forced and direct lands tell the next session to run it first. It runs before `to` pulls
  the handover's commits: a check this task added fails there ("exit 1: …", and the note says run it first).
- **Notes carry** (`server/src/notesCarry.ts`; runner 0.7.0): a task's notes folder is `data/notes/<task id>` on this PC
  (the server's copy: the hub) and `/tmp/dull-notes/<task id>` on a paired machine (`remoteNotesDir`). At land
  `startCarry` sets `migration.notes` (`planCarry`):
  - `to` paired with a runner older than `NOTES_MIN_RUNNER` (its stored version, also while offline) → left ("Mac's
    runner 0.6.2 can't take notes: update it (dull-runner update)");
  - from this PC → carried at once (the hub is its folder);
  - from a paired machine: offline → left ("Mac is offline"), unless it was seen lately (`machineSeenLately`: its
    connection closed < 2 min ago, or the server booted < 2 min ago) → carrying, waiting for it as after a restart (below);
    runner < 0.7.0 → left ("… can't send notes: update it (dull-runner update)"); else carrying: `notes_get` (`CARRY_MS` 30 s) → the files merge into the hub (same names
    overwritten, others kept) → carried; an error → left with it ("Mac didn't send the notes within 30 s", "Lost the
    connection to Mac", the runner's error).
  - While carrying, the queue holds the task ("Bringing its notes over from <from>"); when the carry settles, the queued
    migrated note is rebuilt and the queue pumped. Landing on this PC: the hub's text files are mapped in place
    (`mapRoot`, only changed files written). Landing on a paired machine: right before the session's `open`, the hub
    copy mapped from folder to folder goes as `notes_put` (`sendNotesBeforeOpen`; on disk before the runner opens).
  - Limits (`shared/runner.ts`, checked on both ends, `selectNotes`): text files only (no NUL byte), ≤ `NOTES_FILE_MAX`
    1M chars each, ≤ `NOTES_TOTAL_MAX` 8M per carry (the largest left out first; logged by the runner); paths pass
    `isNotesPath` (relative, no `..`, no dot entries, no drive letter, no creds folder); no credential-looking names
    (`isCredentialFile`: `CREDENTIAL_FILES` + the guard's protectedFiles; never opened); ≤ 5000 entries. Symlinks: a
    symlinked notes root is refused; inside, a symlinked folder or file is never read or written through (lstat,
    O_NOFOLLOW).
  - Server restart: a migration still "carrying" is fetched again once `from` is online (`carrying()`, asked by the
    queue), else left after `RESUME_WAIT_MS` 60 s ("Mac is offline (it didn't come back within 60 s)"). A cancel or an
    open meanwhile drops the late answer.
  - The migrated note's line: "Your notes folder: <dir> (N files from <from>)." / "Your notes stayed on <from> (<dir>):
    <why>." / "Your notes folder is on its way from <from>."
