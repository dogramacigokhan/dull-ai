# Security

Dull runs Claude Code agents on your computers. Anyone who can sign in to it can make those agents read, change and run
anything the server's user account can. Treat access to Dull like access to a terminal on that computer.

## The trust model, in plain words
- **Your own network only.** Dull is built for a home or office network you trust, plus a VPN (e.g. Tailscale) for
  everything else. It speaks plain HTTP by default. **Never port-forward it or put it on the open internet.**
- **One password, one owner.** Sign-in is a single password (stored as a scrypt hash, never returned or logged). A
  signed-in device holds an HttpOnly cookie for up to 400 days. Signing out clears it in that browser only; changing
  the password (or deleting `auth.json`) is what signs every device out. Five wrong passwords from one device in five
  minutes make it wait.
- **The password is created on the server computer only.** First-run setup answers only to `localhost` on that computer.
- **Paired computers (runners)** connect with a long random token (stored hashed on the server). A paired computer runs
  whatever agent sessions the server sends it, inside the project folders you assign, and drives the Dull tools of the
  tasks it hosts (as those tasks' agents would): pair only computers you trust. Revoke a computer in
  Settings › Machines; pairing codes are single use and expire after 10 minutes.
- **One user per computer.** Dull is made for computers only you use. On macOS and Linux it keeps script steps (and, on
  a paired computer, task notes in `/tmp/dull-notes`) in temp folders only your account can open, and refuses to run
  if another user owns one; on a shared multi-user machine only one user can run a Dull runner.
- **Runner installs and updates are not signed.** The one-line installer and the runner's automatic updates run the code
  the server address serves, over plain HTTP unless you use HTTPS. Anyone who can pose as the server on your network
  can run code on your paired computers: pair and update them only on a trusted network or a VPN.
- **The server updates itself from the repository you cloned.** Under `bun start` or an autostart script it checks
  that repository every hour by default and, once no task is working, fast-forwards to its new commits, installs,
  rebuilds and restarts: it runs whatever that repository's branch holds, unsigned. Clone one you trust (or your own
  fork), or turn it off: Settings › About › Pull updates › Never, or `DULL_AUTO_PULL=off` set before `bun start`
  (autostart installs: use Never).
- **Secrets stay outside the repo and `data/`**, in the secrets folder (`DULL_SECRETS_DIR`, default `~/creds/dull`).
  Dull's own agents are kept out of it. The credentials guard (`scripts/creds-guard.mjs`) blocks agent tool calls that
  name `creds/` folders, key files, `.env` files or secret variables; added as a global hook (see the README) it covers
  your other Claude Code sessions too. It is a guard against mistakes, not a sandbox: agents still run as you.
- **New commands wait for you.** Any new or changed command an agent wants Dull to run unattended (a routine's script
  steps, a build's commands, a new command-line tool, a tool's changed command, a project's machine check) is first
  reviewed by a separate reviewer agent, then waits for your approval card. The card shows the exact commands first, in
  full and as plain text (hidden characters appear as markers such as ⟨U+202E⟩), then where they run, the agent's
  reason in its own words and the reviewer's opinion, which is advice only: it read the agent's reason too and can be
  wrong (if the review fails, the card says so). A task's card waits in that task's Needs you, the Dull agent's in Messages › Dull agent;
  both send a notification. Approve applies the whole change the agent asked for (the routine save or the new tool);
  Deny saves nothing. You approve the command lines, not what the files they run contain. Routine changes without
  new commands stay automatic.
- **The Dull project asks for almost nothing.** A task on the Dull project (Dull working on itself) runs its agents'
  tool calls without approval cards, except force pushes, deleting remote branches, git that loses work, edits outside
  Dull's folders (e.g. `~/.claude`), changing a GitHub repository's visibility, and MCP calls one of your own ask rules
  covers. Those cards guard against mistakes, not against a determined agent: a script that runs the same command
  goes through.
- **A project's own Claude Code settings run as you.** Agent sessions load a project folder's `.claude` settings and
  hooks with no trust prompt, so a hook or allow rule in a repository you add takes effect in its next session. Add
  only projects you trust, and look at someone else's branch (e.g. a fork's pull request) in a separate clone that
  isn't a project folder.
- **Integration adapters run as you**, with your permissions, like any program you install. Add only adapters you
  trust.
- **Browser protections**: writes from other sites are refused (Origin check), the app can't be framed, uploads are
  served sandboxed, and no secret ever reaches the web app.

## What plain HTTP means
On your network, someone who can watch the traffic (e.g. on shared Wi-Fi) could see the session cookie and a runner's
token, and someone who can change it could hand a runner their own code. That's why Dull belongs on a network you
trust. For anything else use a VPN, which encrypts the traffic (Tailscale, WireGuard), or put Dull behind HTTPS on the
same computer (e.g. `tailscale serve`), where the session cookie becomes `Secure` automatically. The in-app guide
**Settings › About › Setup guides › Keep Dull safe** says the same with steps.

## Reporting a vulnerability
Please use GitHub's private vulnerability reporting on this repository (Security › Report a vulnerability) rather than
a public issue. Include what you found, how to reproduce it and the version (Settings › About).
