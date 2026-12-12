# Pair another computer

## In short
A paired computer runs the tasks of the projects you give it, while Dull itself (tasks, routines, this app) stays on the server. In Settings → Machines → **Pair a new machine**, copy the install command, run it on the other computer, then run `dull-runner pair` there and type the code the app shows.

## What a runner is
The **runner** is a small program on the other computer. It connects out to the Dull server, starts Claude Code there for the tasks of the projects you assigned to that computer, and reports back. Nothing new listens on that computer, and it has no app of its own: you keep using Dull as before.

## What the other computer needs
- **Bun** 1.3 or later (runs the runner):
  - macOS and Linux: `curl -fsSL https://bun.sh/install | bash`
  - Windows (PowerShell): `powershell -c "irm bun.sh/install.ps1 | iex"`
- **git**: macOS `xcode-select --install`; Windows `winget install --id Git.Git -e` (Git for Windows: it brings Git Bash, which script steps use); Linux: your package manager, e.g. `sudo apt install git`.

The installer checks Bun and git and says how to install what is missing.
- **Claude Code, signed in**: if `claude` already works there and is signed in, the runner uses that login. Otherwise run `dull-runner login` after installing (type `/login`, sign in, then `/exit`).
- The tools your projects use (git hosting CLIs, SDKs, build tools), like on any computer you work on.
- A way to reach the server: the same network, or Tailscale (see [Use Dull away from home](away-from-home.md)).

## 1. Install the runner
1. In Dull: Settings → Machines → **Pair a new machine**. Pick the other computer's system and a **server address that computer can reach** (the `192.168…` one on the same network, the `100.…` one through Tailscale; never `localhost`). The app builds the install command for you.
2. On the other computer, open a terminal as your own user: **Terminal** on macOS, a terminal on Linux (not as root or with sudo), **PowerShell** on Windows (a normal one, not "as Administrator"). Paste the command and run it. It looks like this:
   - macOS and Linux: `curl -fsSL "{{serverUrl}}/runner/install.sh?url={{serverUrl}}" | sh`
   - Windows: `irm "{{serverUrl}}/runner/install.ps1?url={{serverUrl}}" | iex`
3. It puts the runner in a `dull-runner` folder in your home folder and the `dull-runner` command in `.local/bin` there, and ends with what to run next. If it says `.local/bin` isn't on your PATH yet (usual on Windows), run the line it prints. Then open a **new** terminal window, so the `dull-runner` command is found.

## 2. Pair it
1. Run `dull-runner pair`.
2. Type the code the app shows (it works once, for 10 minutes; "New code" makes another). The app says **Paired** with the computer's name.

## 3. Start it with the computer
Run `dull-runner service install`. The runner starts now and whenever you log in, and restarts by itself if it stops (macOS: a LaunchAgent, Linux: a systemd user service, Windows: a scheduled task "Dull Runner"). Check it with `dull-runner status`; Settings → Machines shows the computer **Online**. To stop it for a while, run `dull-runner service uninstall` (its pairing and settings stay); `dull-runner service install` starts it again.

## 4. Give it a project
Projects → Edit → **Folder on <computer>**: the project's folder on that computer. It must be inside the folders the runner may use, listed under the computer in Settings → Machines: `Projects` in your home folder unless you change it. To change them, edit `roots` in `config.json` in the runner's **Home** folder (`dull-runner status` shows it), then run `dull-runner service install` again to restart it. A project with folders on several computers lets you pick where each new task runs.

## Keep it awake
A sleeping computer shows Offline in Dull; its tasks wait and continue when it wakes up. For a computer that should always be ready:
- **macOS**: System Settings → Battery (or Energy) → Options → turn on **Prevent automatic sleeping when the display is off** (on power adapter). A laptop with the lid closed sleeps anyway, unless a display is attached.
- **Windows**: Settings → System → Power & battery → Screen and sleep → **When plugged in, put my device to sleep after: Never**.
- **Linux** (GNOME): Settings → Power → **Automatic Suspend: Off**. To keep the runner going while you are logged out: `sudo loginctl enable-linger $USER`.

Stay logged in on that computer; locking the screen is fine.

## Updates
When the server has a newer runner, Settings → Machines shows **Update available** (still works) or **Update needed** (its tasks wait). A runner started by its service updates itself once nothing runs on that computer. Otherwise, run `dull-runner update` there (or the install command again).

## Remove a computer
1. In Settings → Machines → ⋯ next to the computer: **Revoke** (it can't connect any more), then **Remove** once no project has a folder on it.
2. On that computer: `dull-runner service uninstall`, then delete what the installer made in your home folder: the folders `.dull-runner` (its settings and key) and `dull-runner` (its code), and the command `.local/bin/dull-runner` (Windows: `dull-runner.cmd`). A second runner (see [Several Dull servers](several-servers.md)) has its name at the end of each: `dull-runner-work service uninstall`, `.dull-runner-work` and so on.

## If it doesn't work
- **`dull-runner: command not found`**: open a new terminal window. Still missing: run the install command again and read its last lines.
- **It can't reach the server**: on that computer, open the server address in a browser. If that fails, see [Open Dull on your phone](reach-from-phone.md) (the same firewall rules apply). On a Mac, also allow **bun** in System Settings → Privacy & Security → **Local Network**.
- **The code is refused**: it expired or was used; tap **New code** and type the new one.
- **Offline after working before**: it sleeps, or the server's address changed (see [Keep the same address](fixed-address.md)).
- **"Token refused"**: the computer was revoked, or paired with another Dull server since. Use ⋯ → **Pair again**.
- **Tasks fail at once with a login error**: run `dull-runner login` on that computer.
- **This computer already runs a runner for another Dull server**: see [Several Dull servers](several-servers.md).
