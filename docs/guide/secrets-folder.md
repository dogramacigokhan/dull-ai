# Data and secrets folders

## In short
Dull keeps two folders. The **data folder** holds your projects, routines and tasks. The **secrets folder** holds the password, the notification keys and the paired computers' keys; it lives outside Dull's own folder, Dull's agents are kept out of it, and it must never be committed or shared. Settings → About shows both.

## The data folder
- Where: the `data` folder inside the Dull folder, unless `DULL_DATA` names another one.
- What: projects, routines, tasks and their logs, settings. Nothing secret.
- Back it up if you like; Dull never commits it (it is ignored by git).

## The secrets folder
- Where: `creds/dull` in your home folder (`~/creds/dull`), unless `DULL_SECRETS_DIR` names another one (an absolute path; `~` works).
- What:
  - `auth.json`: the password's hash (not the password itself) and the sign-in secret. Deleting it resets the password (see [Your password](password.md)).
  - The Pushover keys, and `webpush.json`: the web push keys and the addresses of the devices that get pushes (see [Notifications](notifications.md)). Deleting `webpush.json` means turning push on again on each device.
  - The keys paired computers sign in with. Deleting them means pairing those computers again.
- Only the server reads these files; the app shows none of them, ever.

## Keep it safe
- **Never commit it, copy it into a project or share it.** Anyone with these files can sign in to your Dull.
- Keep it under a folder named `creds` (like the default). Dull's agents are kept out of the secrets folder wherever it is; a folder named `creds` is also kept out of your other Claude Code sessions on the computer once you add the credentials guard (`scripts/creds-guard.mjs`, a check Claude Code runs before each tool use) as a global hook (the "Credentials guard" section of `docs/MAC-SERVER.md` says how; it works the same on Windows and Linux), and Tools shows whether it's installed. It catches mistakes; it is not a sandbox.
- Two Dull servers on one computer need two secrets folders, e.g. `~/creds/dull` and `~/creds/dull-work` (see [Several Dull servers](several-servers.md)).

## Moving it
1. Stop Dull (Ctrl+C; the autostart has its own stop command, see [Keep Dull running](always-on.md)).
2. Move the folder, e.g. to `~/creds/dull-home`.
3. Start Dull with `DULL_SECRETS_DIR` set to the new place (also in the autostart: run its script again from a terminal where it is set; see [Keep Dull running](always-on.md)).

## If it doesn't work
- **The server warns that the secrets folder isn't under `creds/`**: move it under a `creds` folder as above.
- **After moving it, Dull asks for a new password**: it doesn't see the new place; check `DULL_SECRETS_DIR` in the terminal or autostart that starts it.
