# Run Dull on a Mac

Dull can run as its own server on a Mac, standalone: its own data, secrets, projects and Claude login, nothing shared
with any other Dull install. (To pair a Mac with a Dull server on another computer instead, see `docs/RUNNER.md`.)

## Needs
- [Bun](https://bun.sh) 1.3 or later (`curl -fsSL https://bun.sh/install | bash`) and git.
- Claude Code logged in on the Mac (`claude`, then `/login`): Dull's agents use that login, Dull's **Main** Claude
  account. Or set `ANTHROPIC_API_KEY` in the server's environment. More logins can be added later in Settings › Claude
  accounts, each in its own config folder and logged in once from Terminal (`docs/guide/claude-accounts.md`); an API key
  or token in the server's environment stays Main's only.

## Install and start
```sh
git clone <repo-url> ~/Projects/Dull && cd ~/Projects/Dull && bun run install:all && bun run build && bun start
```
The server listens on port **4280** (`PORT` overrides) and prints its links.

## First run: the password
Open `http://localhost:4280` **on that Mac** and create the password (let the browser save it). Creating it is only
possible from the Mac itself, at `localhost`, `127.0.0.1` or `[::1]`; other devices are told to do that first. Then sign
in on your other devices.

## Data and secrets
- Data: `<repo>/data` (`DULL_DATA` overrides).
- Secrets (password hash, session, Pushover keys, runner tokens): `DULL_SECRETS_DIR` if set (an absolute path; `~`
  expands; a relative one is ignored, with a warning at startup), else `~/creds/dull`. Created with owner-only
  permissions; Settings › About shows the folder in use. Never inside the repo, and never read from a file in `data/`.
- Keep a custom folder under a `creds/` folder, e.g. `DULL_SECRETS_DIR="$HOME/creds/dull-work"`: Dull's own agents
  are kept out of the secrets folder, and under `creds/` the global guard hook below (which doesn't know the server's
  environment) protects it from every other Claude Code session too. The server warns at startup when it isn't.

## Network
- Listens on all interfaces by default; `DULL_HOST=127.0.0.1` keeps it to the Mac only (the startup banner then lists
  only `localhost`; phones and runners can't reach it except through a proxy or VPN on the Mac).
- Plain HTTP. On a company or shared network, keep it localhost-only, or reach it through a VPN such as Tailscale or
  Twingate, or an HTTPS reverse proxy on the Mac (e.g. Tailscale Serve to `http://127.0.0.1:4280`). **Never
  port-forward** 4280.
- The session cookie gets `Secure` automatically over HTTPS: TLS on the socket, or `X-Forwarded-Proto: https` from a
  proxy on the Mac itself (a header from any other address is ignored).
- Every response carries `X-Frame-Options: DENY`, `Content-Security-Policy: frame-ancestors 'none'; img-src 'self' data: blob:`,
  `X-Content-Type-Options: nosniff` and `Referrer-Policy: same-origin`; `/api` refuses a write whose `Origin` names
  another host (403). A proxy on the Mac must pass the browser's host on, in `Host` or `X-Forwarded-Host`, and
  `X-Forwarded-Proto` for the `Secure` cookie (most proxies do; check sign-in once after setting one up).

## Always on
- `scripts/install-autostart-mac.sh` (run it from Terminal in the clone, not from a Dull task: it replaces the running
  server) installs `~/Library/LaunchAgents/com.dull.server.plist` and starts it: `bun server/supervisor.mjs` (what
  `bun start` runs) with the bun binary found at install time (the real one, not a version manager's shim), the repo as
  working folder, your login shell's `PATH`, RunAtLoad + KeepAlive. `PORT`, `DULL_HOST`, `DULL_DATA` and
  `DULL_SECRETS_DIR` set in that shell are kept too, e.g. `DULL_HOST=127.0.0.1 scripts/install-autostart-mac.sh`; on a
  re-run, the ones not set in the shell keep their value from the installed plist. It runs while you are logged in on
  the Mac.
- Stopping the LaunchAgent (bootout, `kickstart -k`) signals the supervisor, which passes it on to the server, so the
  server stops what it started before it exits.
- Logs: `~/Library/Logs/dull/out.log` and `err.log`.
- Re-run it after moving bun or changing your `PATH`; `scripts/install-autostart-mac.sh --remove` uninstalls it.
- Stop until the next login: `launchctl bootout gui/$(id -u)/com.dull.server` (start it again: run the script again).
- A second server on the same Mac (e.g. home and work): its own `--label`, port, data and secrets folder, e.g.
  `PORT=4281 DULL_DATA="$HOME/dull-work-data" DULL_SECRETS_DIR="$HOME/creds/dull-work"
  scripts/install-autostart-mac.sh --label com.dull.server.work`
  (logs in `~/Library/Logs/com.dull.server.work/`; remove with `--label com.dull.server.work --remove`). Each port keeps
  its own sign-in in the browser. A runner computer can serve both with a profile per server (`docs/RUNNER.md`).

## Credentials guard
No agent may read credentials (`CLAUDE.md` "Credentials"). Dull's own agents always run the guard; to guard every other
Claude Code session on the Mac too, add a global `PreToolUse` hook to `~/.claude/settings.json` (merge it; keep
everything else):
```json
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Read|Edit|Write|MultiEdit|NotebookEdit|Grep|Bash|PowerShell|mcp__.*",
        "hooks": [{ "type": "command", "command": "bun \"<repo>/scripts/creds-guard.mjs\"", "timeout": 10 }]
      }
    ]
  }
}
```
`<repo>` = the clone's absolute path (e.g. `$HOME/Projects/Dull`). On Windows, write it with forward slashes
(`C:/Users/me/dull`) or doubled backslashes: single backslashes make `settings.json` invalid JSON. Keep credential
files under `~/creds`; any `creds/` folder is protected.

An extra Claude account's folder (Settings › Claude accounts) links the global `~/.claude/settings.json`, so the hook
covers its sessions too, and Dull adds that folder's login files (`.credentials.json`, `.claude.json`) to the guard's
protected paths. They stay there when you remove the account: its folder, with that login, stays too.

## What a fresh install holds
Only the Dull project itself (so Dull can be developed from Dull) and the starter routines. Add your projects in
**Projects** and your CLIs in **Tools**. The Mac shows as **This Mac** in the app.

## Update
Dull updates itself by default: Settings › About › Pull updates (hourly) pulls new commits once no task is working,
installs, rebuilds and restarts. To update by hand instead, pick **Never** there, then:
```sh
git pull && bun run install:all && bun run build
```
Then restart: Settings › About › Server › Restart, or restart the LaunchAgent
(`launchctl kickstart -k gui/$(id -u)/com.dull.server`).
