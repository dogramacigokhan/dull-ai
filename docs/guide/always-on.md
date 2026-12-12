# Keep Dull running

## In short
Run the autostart script once on the Dull computer: the server then starts when you log in and comes back by itself if it crashes or restarts after an update. Stop the computer from sleeping, or Dull sleeps with it.

## 1. Start Dull with the computer
Open a terminal in the Dull folder and run the script for your system, as your own user. Run it from your own terminal, not from a Dull task (it replaces the running server), and stop a server you started with `bun start` first (Ctrl+C). It starts the server right away.
- **Windows** (PowerShell): `powershell -ExecutionPolicy Bypass -File scripts/install-autostart.ps1`. It adds a scheduled task "Dull Server" that starts at logon. The log goes to `server.log` in the data folder (`data/server.log`). Stop it until the next logon with `-Stop` (start it again: `Start-ScheduledTask -TaskName "Dull Server"`); remove it with `-Remove`.
- **macOS**: `scripts/install-autostart-mac.sh`. It adds a login item for your user (a LaunchAgent, `com.dull.server`). Logs: `~/Library/Logs/dull/`. Stop it until the next login with `launchctl bootout gui/$(id -u)/com.dull.server` (start it again: run the script again); remove it with `--remove`.
- **Linux**: `scripts/install-autostart-linux.sh`. It adds a systemd user service, `dull-server`. Logs: `journalctl --user -u dull-server -f`. Stop it with `systemctl --user stop dull-server` (start it again: `systemctl --user start dull-server`); remove it with `--remove`. To keep it running while you are logged out, and start it at boot: `sudo loginctl enable-linger $USER`.

Settings such as `PORT`, `DULL_HOST`, `DULL_DATA` and `DULL_SECRETS_DIR` set in that terminal are kept; running the script again restarts the server with them and keeps the installed ones you don't set again. Two servers on one computer need different names (`-Name`, `--label`, `--name`): see [Several Dull servers](several-servers.md). With a name of your own, use it in the commands above too, e.g. for `Dull Work` / `com.dull.server.work` / `dull-server-work`: `powershell -ExecutionPolicy Bypass -File scripts/install-autostart.ps1 -Name "Dull Work" -Stop` and `Start-ScheduledTask -TaskName "Dull Work"`, `launchctl bootout gui/$(id -u)/com.dull.server.work`, `systemctl --user stop dull-server-work`, and the name plus `-Remove` or `--remove` to remove it.

## 2. Stay logged in
The autostart runs while you are logged in (Linux with linger: always). After a restart of the computer, log in once; locking the screen afterwards is fine.

## 3. Don't let it sleep
A sleeping computer answers nothing: the app doesn't load and tasks stop until it wakes.
- **Windows**: Settings → System → Power & battery → Screen and sleep → **When plugged in, put my device to sleep after: Never** (the screen may still turn off).
- **macOS**: System Settings → Battery (or Energy) → Options → turn on **Prevent automatic sleeping when the display is off** (on power adapter).
- **Linux** (GNOME): Settings → Power → **Automatic Suspend: Off**.

## Restarts and updates
- Settings → About → **Server → Restart** restarts the server (to load new code); running tasks pause and continue by themselves.
- **Pull updates** (Settings → About, hourly unless you change it) checks the repository you cloned Dull from. When it has new commits, Dull waits until no task is working, pulls them, installs and builds what changed and restarts by itself. If your copy has commits of its own, the Dull agent starts a task to merge instead.
- To update by hand, pick **Never** there (or set `DULL_AUTO_PULL=off` before `bun start`), then `git pull`, `bun run install:all`, `bun run build` and **Restart**.
- The server only restarts or updates itself when it was started by the supervisor: the autostart scripts and `bun start` do that.

## If it doesn't work
- **Nothing after a restart of the computer**: log in once; then check the log (Windows `data/server.log`, macOS `~/Library/Logs/dull/err.log`, Linux `journalctl --user -u dull-server`; with a name of your own, the logs it printed).
- **"bun not found"**: install Bun first (bun.sh), open a new terminal and run the script again.
- **"Run 'bun run install:all' first"**: run `bun run install:all` and `bun run build` in the Dull folder, then the script again.
- **Restart is greyed out**: the server wasn't started through the supervisor; start it with `bun start` or the autostart script.
- **"The scheduled task … isn't Dull's"** (Windows): another program already uses that task name; run the script again with `-Name "<another name>"`.
