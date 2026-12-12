# Dull

Run Claude Code agents on your own projects, from your phone.

Dull lives on a computer you leave on. Describe a task on your phone and Dull suggests a **routine** for it: a reusable
list of steps. Adjust it, start it, and an agent gets to work in the right project.

It's self-hosted: your computer, your Claude Code login, your network. It fits best if you have a computer that stays
on (or a few) and several projects, and you'd rather check in from your phone than sit at a terminal.

## What it adds to plain Claude Code
- **Your phone is the remote.** Start tasks, approve actions, answer questions, steer or stop agents. Put the web app
  on your Home Screen and get a push when an agent needs you or finishes.
- **Work goes on without you.** Tasks run on the always-on computer, not in a terminal you keep open. Extra tasks wait
  in a queue, and running ones carry on after a server restart.
- **All your projects in one place.** Add each project once: its agents start in the right folder, with its own
  CLAUDE.md, skills and MCP servers. One live view shows every project, task and agent, plus your Claude plan usage.
- **Routines guide the agents.** Steps can be agents, sub-agents or scripts, in parallel or nested. Agents follow them
  and report progress with an ETA, and each run can suggest how to make the routine better.
- **Agents stay out of your secrets.** A credentials guard checks every tool call and blocks the ones that name secret
  folders, key files, `.env` files or secret variables. Your command-line tools keep using their own logins.
- **You stay in charge.** Choose how freely each agent works (ask before edits, plan first, or auto), set approval
  rules per tool, and OK any new command before Dull runs it unattended.
- **More than one computer.** Pair another Mac, Linux or Windows computer as a **runner** and run a project's tasks
  there. Move a task from one computer to another, or run separate Dull servers (home and work, say) side by side.
- **Other AI tools plug in.** Agents can hand parts of a task to cloud coding agents, other CLI agents, agents on other
  machines or internal tools, through small adapters. Name the tool and an agent builds, checks and registers one.
- **Private by default.** One password, no cloud service of its own. Use it on your network, or over a VPN when away.

## Install
The steps are the same on macOS, Linux and Windows. You need:
- [Bun](https://bun.sh) 1.3 or later: `curl -fsSL https://bun.sh/install | bash` (macOS, Linux) or
  `powershell -c "irm bun.sh/install.ps1 | iex"` (Windows).
- [git](https://git-scm.com). On Windows, Git for Windows: Claude Code and Dull's script steps run in its Git Bash.
- [Claude Code](https://docs.claude.com/en/docs/claude-code), signed in on this computer: run `claude`, type `/login`,
  sign in, then `/exit`. Dull's agents use that login. To use an API key instead, set `ANTHROPIC_API_KEY`.
- Optional: the GitHub CLI `gh`, for pull requests.

Then, in a new terminal:
```
git clone https://github.com/dogramacigokhan/dull-ai.git dull && cd dull
bun run install:all
bun run build
bun start
```
- `bun run install:all` is a one-time step. `bun run build` builds the web app (not `bun build`, Bun's bundler).
- `bun start` runs the server and prints its `http://<address>:4280/` links. It stays in the foreground: keep the
  terminal open (Ctrl+C stops it). To start Dull with the computer instead, see [Keep it running](#keep-it-running).
- Windows PowerShell 5 doesn't know `&&`: there, put `cd dull` on its own line.

### First run
1. **On the Dull computer**, open `http://localhost:4280` and create the password (let the browser save it). It can
   only be created there, from `localhost`. No screen? [Your password](docs/guide/password.md) has the SSH-tunnel way.
2. **On your phone** (same Wi-Fi), open an address `bun start` printed (also in Settings › Access), sign in, and add
   it to the Home Screen. If the firewall asks about Bun, allow it (Windows: on **Private** networks).
3. Add your projects (Projects › **Add project**) and command-line tools (Tools), then create your first task. A fresh
   install holds only the Dull project itself and the starter routines.

## Guides
Short setup guides, also behind the **?** buttons in the app. The app fills in `{{serverUrl}}` and `{{port}}`; here,
read them as your server's address and port, e.g. `http://192.168.1.20:4280` and `4280`.

| Guide | What's in it |
|---|---|
| [Open Dull on your phone](docs/guide/reach-from-phone.md) | addresses, Home Screen, firewall |
| [Keep the same address](docs/guide/fixed-address.md) | DHCP reservation, `name.local`, static IP |
| [Use Dull away from home](docs/guide/away-from-home.md) | Tailscale (never port-forward) |
| [Pair another computer](docs/guide/pair-computer.md) | one-line runner install, pairing, keep it awake |
| [Several Dull servers](docs/guide/several-servers.md) | home + work, one phone, one runner for two servers |
| [Keep Dull running](docs/guide/always-on.md) | start at login, restarts, updates, sleep |
| [Integrations](docs/guide/integrations.md) | hand work to other AI tools: add one, switch it on, fix it |
| [Notifications](docs/guide/notifications.md) | Pushover, web push, what rings when |
| [Your password](docs/guide/password.md) | first run, change it, forgot it |
| [Data and secrets folders](docs/guide/secrets-folder.md) | what Dull stores where, keeping the secrets private |
| [Keep Dull safe](docs/guide/security.md) | who can reach Dull, what a paired computer can do |

## Keep it running
Run one script, once, from your own terminal in the Dull folder (stop a `bun start` first). Dull then starts when you
log in and comes back by itself after a crash. [Guide](docs/guide/always-on.md), [Mac walkthrough](docs/MAC-SERVER.md).
- Windows: `powershell -ExecutionPolicy Bypass -File scripts/install-autostart.ps1 [-Name "Dull Server"]`. A scheduled
  task at logon. `-Stop` stops it until the next logon, `-Remove` uninstalls.
- macOS: `scripts/install-autostart-mac.sh [--label com.dull.server]`. A LaunchAgent. `--remove` uninstalls.
- Linux: `scripts/install-autostart-linux.sh [--name dull-server]`. A systemd user service. `--remove` uninstalls.

### Updates
Dull updates itself. Started with `bun start` or an autostart script, it checks the repository you cloned every hour.
New commits? It waits until no task is working, then pulls, installs, rebuilds and restarts.
- **You run what the branch you cloned holds** (`main` on a fresh clone). Clone one you trust, or your own fork.
- To turn it off: Settings › About › Pull updates › **Never**, or `DULL_AUTO_PULL=off` set before `bun start`
  (autostart installs: use **Never**).
- Then update by hand: `git pull`, `bun run install:all`, `bun run build`, and Settings › About › Server › Restart.

## Pair another computer
Dull itself stays on the server. The other computer needs Bun, git and a signed-in Claude Code too. Pair only computers
you trust. In short ([all the steps](docs/guide/pair-computer.md), [reference](docs/RUNNER.md)):
1. In Settings › Machines › **Pair a new machine**, copy the one-line install command. Run it on the other computer.
2. There, run `dull-runner pair` and type the code the app shows.
3. Run `dull-runner service install`, so the runner starts with that computer.
4. Set the project's folder on that computer in Projects › Edit.

## Network and access
- **Never port-forward Dull or expose it to the internet**: whoever signs in can run agents on your computer. Away
  from your network, use a VPN such as Tailscale. The whole trust model is in [SECURITY.md](SECURITY.md).
- Plain HTTP by default. Behind an HTTPS proxy on the same computer (e.g. `tailscale serve`), the session cookie is
  marked `Secure` automatically and web push works (an iPhone needs https and the Home Screen app for it).
- Port **4280**, on every network interface. `PORT` changes it; `DULL_HOST=127.0.0.1` keeps Dull to this computer.
- What goes out: your agents' work (Claude via Anthropic, git and `gh` to your remotes, your MCP servers and
  integrations) and optional Pushover and web push notifications.

## Data and secrets
- **Data** (projects, routines, tasks and their logs): `data/` in the Dull folder, or `DULL_DATA`. Never committed.
- **Secrets** (password hash, session secret, Pushover keys, web push keys and devices, runner tokens): `~/creds/dull`,
  or `DULL_SECRETS_DIR` if set (absolute, `~` allowed). Outside the repo and `data/`. Settings › About shows the folder.
- Keep a custom secrets folder under a `creds/` folder. Dull's agents are kept out of it wherever it is, but the guard
  hook below covers your other Claude Code sessions only for `creds/` folders.

## Credentials guard
Dull's agents run with it (`scripts/creds-guard.mjs`, on by default). It is **a guard against mistakes, not a
sandbox**. To cover your other Claude Code sessions on that computer too, add it yourself as a `PreToolUse` hook in
`~/.claude/settings.json`, command `bun "<Dull folder>/scripts/creds-guard.mjs"`. The JSON, for any OS, is in
[docs/MAC-SERVER.md](docs/MAC-SERVER.md#credentials-guard). Tools then shows the global hook as Installed.

## Good to know
- Settings › About shows the Claude login Dull's agents use: this computer's Claude Code login and its plan.
- Exclusive projects (Unity by default) run one agent turn at a time; other tasks wait in the queue.
- Dull drives Claude Code through Anthropic's Claude Agent SDK (`@anthropic-ai/claude-agent-sdk`). That is Anthropic's
  software under Anthropic's own terms, not covered by this repo's MIT licence. You need your own Claude account or
  plan (or API key).

## Development
- `server/`: Bun + Express + the Claude Agent SDK. `web/`: React + Vite + Tailwind v4 + shadcn/ui, mobile-first.
- `shared/types.ts`: the contract between the two. `shared/runner.ts`: the runner protocol. `runner/`: the runner.
- `integrations/`: adapters that ship with Dull (`example/` is a working demo). Yours go in `data/integrations/`, with
  the rest of [your data](#data-and-secrets). The adapter protocol: [docs/INTEGRATIONS.md](docs/INTEGRATIONS.md).
- Dev servers: `bun run dev:server` and `bun run dev:web` (Vite on :5173, proxies `/api`).
- Unit tests are Vitest: `bun run test` in `server/` or `web/` (not `bun test`, Bun's own runner).
- `bun run test:e2e` runs the real server, runner and Claude Code CLI with real tools against a fake model: no tokens,
  about 20 seconds. It covers approvals, questions, follow-ups, stop/resume, queues, plan mode, routines and script
  steps, sub-agents, the credentials guard, restarts, messages, context resets, paired machines and integrations.
- Working on Dull with Claude Code: [CLAUDE.md](CLAUDE.md).

## License
[MIT](LICENSE)
