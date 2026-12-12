# Another computer as a runner (macOS, Linux, Windows)

Pair another computer with a Dull server so tasks of chosen projects run there. The server stays the brain (tasks,
routines, the web app); the other computer runs a small **runner** with no tasks, UI or decisions of its own. Design and
protocol: `docs/MACHINES.md`. To run a Dull server itself on a Mac instead, see `docs/MAC-SERVER.md`.

The short, step-by-step version for people is the setup guide [Pair another computer](guide/pair-computer.md) (the **?**
in Settings › Machines), with [Several Dull servers](guide/several-servers.md) for profiles and
[Keep the same address](guide/fixed-address.md) for a runner with several server addresses. This doc is the reference.

This doc also works as a setup prompt for Claude Code on that computer: it can do every step except the pairing, which
is yours (see Safety rules).

Placeholders: `<server>` = the server's address as this computer reaches it, e.g. `http://192.168.1.20:4280`. The app
lists its addresses in Settings › Access (on a Mac server also `http://<name>.local:4280`, which survives an IP change).

## What the runner is
- It connects **out** to the server (nothing listens on the runner computer) and runs the agents of the projects you
  assign to it, as your own user, with your CLIs (git, gh, Xcode, Android SDK, store CLIs…) and your Claude login.
- Its code comes from the server (`<server>/runner/bundle.json`: the runner, its protocol types and the credentials guard;
  nothing secret), and it updates itself from there.
- It keeps its config and pairing in `~/.dull-runner/` (`config.json`, `creds/token`), its code in `~/dull-runner/`, and
  the `dull-runner` command in `~/.local/bin/` (Windows: `%USERPROFILE%\.dull-runner`, `%USERPROFILE%\dull-runner`,
  `%USERPROFILE%\.local\bin\dull-runner.cmd`).
- Asleep, lid closed or network gone: the app shows it offline, its tasks wait and resume when it is back.

## Needs
- [Bun](https://bun.sh) 1.3+: `curl -fsSL https://bun.sh/install | bash` (macOS, Linux) or
  `powershell -c "irm bun.sh/install.ps1 | iex"` (Windows), then a new terminal.
- git (macOS: `xcode-select --install`; Linux: your package manager; Windows: `winget install --id Git.Git -e`, which also
  brings the Git Bash that script steps use).
- A Claude Code login for your user on that computer (an existing `claude` login is used; else `dull-runner login`).
- Your own user account, never root or sudo.

## Install (one line)
In a terminal on the runner computer, as yourself:

| OS | Command |
|---|---|
| macOS, Linux | `curl -fsSL <server>/runner/install.sh \| sh` |
| Windows (PowerShell) | `irm <server>/runner/install.ps1 \| iex` |

It checks Bun and git (and says how to install what's missing), downloads the runner from the server into
`~/dull-runner`, runs `bun install`, writes the `dull-runner` command, and creates the config with this computer's name
and `<server>` (`dull-runner init`; an existing config is kept). It prints what to run next. Running it again updates or
repairs the install.

Options (add to the URL and quote it: `curl -fsSL "<server>/runner/install.sh?profile=work" | sh`, or
`irm "<server>/runner/install.ps1?profile=work" | iex`):
- `?url=<address>`: the address the runner should use when it differs from the one you downloaded from (e.g. the
  server's `name.local` or VPN name).
- `?profile=<name>`: a second runner on this computer for another server (see Several servers).

If `~/.local/bin` isn't on your PATH yet, the installer says how to add it; until then use the full path it prints.

## Pair (your part)
1. In Dull: Settings › Machines › **Pair a new machine**. The code shows once (10 characters, 10 minutes, single use).
2. On the runner computer: `dull-runner pair`, type the code at the hidden prompt, wait for "Paired as <name>".

## Run as a service
`dull-runner service install` starts the runner now and at every login, and restarts it when it stops.
`dull-runner service status` and `dull-runner status` show how it is doing; the app shows **<name> · Online**.

| OS | Service | Logs |
|---|---|---|
| macOS | LaunchAgent `com.dull.runner` | `~/Library/Logs/dull-runner/{out,err}.log` |
| Linux | systemd user service `dull-runner` | `journalctl --user -u dull-runner -f` |
| Windows | scheduled task "Dull Runner" (at logon, hidden window) | `%USERPROFILE%\.dull-runner\logs\runner.log` |

- macOS: if the log shows `EHOSTUNREACH`, allow Bun in System Settings › Privacy & Security › Local Network.
- Linux: it runs while you are logged in. To keep it running after you log out and start it at boot:
  `loginctl enable-linger $USER` (may need sudo).
- Keep the computer awake while tasks run (macOS: System Settings › Battery › Options, prevent automatic sleeping on
  power adapter; Windows: Settings › System › Power; Linux: your desktop's power settings), or its tasks wait until it wakes.
- Stop it for a while (any OS): `dull-runner service uninstall`; the pairing and config stay, and
  `dull-runner service install` starts it again.
- Run `service install|uninstall` in a terminal, not from an agent on that computer (it restarts the runner the agent
  runs in; the command refuses).

## Use it
- Assign projects: Projects › Edit › **Folder on <name>** = the project's folder there (inside the runner's roots,
  default `~/Projects`; change `roots` in `~/.dull-runner/config.json`, then `dull-runner service install` again to
  restart it). A project with folders on several computers gets
  a "Runs on" choice on New task.
- Smoke test: a small task there that runs `git push --dry-run`, `gh auth status` and your other CLIs' auth checks.

## Several servers on one computer (profiles)
One runner serves one server. For a second server (e.g. home and work), install a profile with that server's installer:
`curl -fsSL "<work-server>/runner/install.sh?profile=work" | sh`. A profile has its own everything:

| | Default | Profile `work` |
|---|---|---|
| Config, pairing | `~/.dull-runner` | `~/.dull-runner-work` |
| Code | `~/dull-runner` | `~/dull-runner-work` |
| Command | `dull-runner` | `dull-runner-work` |
| Service | `com.dull.runner` / `dull-runner` / "Dull Runner" | `com.dull.runner.work` / `dull-runner-work` / "Dull Runner (work)" |

Then `dull-runner-work pair` and `dull-runner-work service install`. Every command also takes `--profile <name>` (or the
env var `DULL_RUNNER_PROFILE`). Each profile updates only its own code from its own server.

## Update
- Automatic: the service updates itself when its server has a newer runner (the app says "Update available"), at its
  hourly check or when an agent asks (`update_runner`). It waits until no task session or script runs there, writes the
  new code, runs `bun install` when needed and restarts; the computer shows offline for a moment.
  `"autoUpdate": false` in config.json turns it off. A runner started by hand (not the service) never updates itself.
- By hand: `dull-runner update`, or run the installer again.

## Remove
`dull-runner service uninstall`, then delete `~/dull-runner`, `~/.dull-runner` and `~/.local/bin/dull-runner` (Windows:
the same folders under `%USERPROFILE%` and `dull-runner.cmd`; macOS also `~/Library/Logs/dull-runner`), remove the hook
entry from `~/.claude/settings.json` if you added it, and in the app Revoke + Remove the machine. A profile:
`dull-runner-work service uninstall`, then its own folders and command from the table above (macOS also
`~/Library/Logs/dull-runner-work`).

## Safety rules (for you and for Claude Code doing the setup)
- **Outbound only**: never open ports, enable SSH / Remote Login or screen sharing, or port-forward. Away from the
  server's network, reach it through a VPN (e.g. Tailscale).
- **The pairing code is yours alone**: an agent never asks for, sees or types it, and never runs `dull-runner pair`.
- **No credentials**: never read or print `~/.dull-runner/creds/`, your credentials folder (`~/creds`), `~/.ssh`,
  keychains, `.env*`, key files or secret env values (names are fine).
- **No sudo**: not needed, and the runner refuses to run as root.

## Optional: the credentials guard for your own Claude Code sessions
So your interactive sessions on that computer follow the same rules as Dull's agents: merge into
`~/.claude/settings.json` (keep everything else; skip if an entry already names `creds-guard.mjs`) a `PreToolUse` hook
with matcher `Read|Edit|Write|MultiEdit|NotebookEdit|Grep|Bash|PowerShell|mcp__.*`, command
`<bun> "<home>/dull-runner/scripts/creds-guard.mjs"` (the absolute path of bun and of your home folder), timeout 10
(the JSON is in [MAC-SERVER.md](MAC-SERVER.md#credentials-guard); inside it the quotes are `\"`). On Windows, write
the paths with forward slashes (`C:/Users/me/...`) or doubled backslashes: single backslashes make `settings.json`
invalid JSON. It reads the guard and tool paths the runner writes to `~/dull-runner/data/`.

## Config (`~/.dull-runner/config.json`)
`name` (shown in the app), `urls` (tried in order: LAN first, then a VPN address), `roots` (folders projects may be in),
`credsDir` (default `~/creds`: protected, named in prompts), `passEnv` (secret-looking env names your CLIs need; `dull-runner
status` lists the ones it strips), `env` (non-secret overrides), `autoUpdate`. On macOS and Linux the runner also takes
your login shell's environment (PATH and tool settings) at every start; on Windows it uses your user environment.
`dull-runner init --force --name <name> --url <server>` writes a new one.
