# Several Dull servers

## In short
Each Dull server is separate: its own tasks, projects, password and paired computers, for example one for home and one for work. On one computer, give each server its own copy of Dull, its own secrets folder, its own port and its own autostart name. Never let two servers share a data folder or a secrets folder. One computer can also run a runner for each server.

## Two servers on different computers
Nothing special: install Dull on each computer as usual. Each has its own address; sign in to each separately.

## Two servers on the same computer
1. **A second copy of Dull** in its own folder, so the two keep their data apart (a copy's data lives in its `data` folder):
   `git clone <Dull's repository> Dull-work`, then in that folder `bun run install:all` and `bun run build`.
2. **Pick a free port** for it, e.g. `4281` (the first one keeps `4280`), and **its own secrets folder** (the password and keys), e.g. `~/creds/dull-work`. Keep it inside a folder named `creds`, which the credentials guard covers (see [Secrets folder](secrets-folder.md)).
3. **Start it** with those settings:
   - macOS and Linux: `PORT=4281 DULL_SECRETS_DIR="$HOME/creds/dull-work" bun start`
   - Windows (PowerShell): `$env:PORT=4281; $env:DULL_SECRETS_DIR="$HOME\creds\dull-work"; bun start`
4. **Create its password** on that computer at `http://localhost:4281` (see [Your password](password.md)).
5. **Autostart with its own name**, so it doesn't replace the first server's. Stop the server from step 3 (Ctrl+C), then run this in the second copy's folder; the autostart keeps `PORT` and `DULL_SECRETS_DIR`:
   - Windows (the same PowerShell window as step 3): `powershell -ExecutionPolicy Bypass -File scripts/install-autostart.ps1 -Name "Dull Work"`
   - macOS: `PORT=4281 DULL_SECRETS_DIR="$HOME/creds/dull-work" scripts/install-autostart-mac.sh --label com.dull.server.work`
   - Linux: `PORT=4281 DULL_SECRETS_DIR="$HOME/creds/dull-work" scripts/install-autostart-linux.sh --name dull-server-work`

   To remove it later, give the same name plus `-Remove` (Windows) or `--remove`. More on autostart: [Keep Dull running](always-on.md).

Optional: `DULL_DATA` points a server at another data folder, if you'd rather keep its data outside the copy. Never point two servers at the same `DULL_DATA` (or the same `DULL_SECRETS_DIR`): they would overwrite each other's files.

## Open both from one phone
Each server has its own address (a different port, or a different computer), so add each to the Home Screen as its own icon. You sign in to each one separately; signing in to one doesn't sign you out of the other.

## One computer as a runner for both
A computer can run a runner for each server, side by side:
1. Pair it with the first server as usual (see [Pair another computer](pair-computer.md)).
2. For the second server: in that server's Settings → Machines → **Pair a new machine**, turn on **This computer already runs a runner for another Dull server** and give it a short name, e.g. `work` (lowercase letters, digits and dashes, up to 20). The install command then gets `&profile=work`, and the commands on that computer become `dull-runner-work pair` and `dull-runner-work service install`.

Each runner has its own folders (`.dull-runner-work` and `dull-runner-work` in your home folder), command, pairing and service; updating one doesn't touch the other.

## If it doesn't work
- **"Port already in use"**: another program (or the other server) uses that port; pick another, e.g. `4282`.
- **Both servers accept the same password, or a paired computer shows up in both**: they share one secrets folder. Give the second its own `DULL_SECRETS_DIR` and create its password again.
- **The first server stopped when you installed the second's autostart**: the second used the default name and replaced it, settings included. In the first copy's folder, run its autostart script with `-Remove` (Windows) or `--remove` and no name: that removes the replaced one, with the second's settings. Then run it again without a name, with the first server's own settings if it had any (`PORT`, `DULL_SECRETS_DIR`, and `DULL_DATA` or `DULL_HOST` if you set them), and install the second's with a name, as in step 5.
