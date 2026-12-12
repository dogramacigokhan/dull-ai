# Keep Dull safe

## In short
Dull is built for a network you trust, such as your home Wi-Fi. Anywhere else, reach it only through a private network app like Tailscale. Never make it reachable from the internet: whoever gets in can run commands on your computers.

## Why it matters
Dull starts Claude Code agents that read and change your projects and run commands, on the server and on every paired computer, as your own user. Someone who can sign in to Dull can do the same.

## The rules
1. **Trusted network only.** Your home Wi-Fi with a password, where you know the devices. On a café, hotel, office or school network, don't use the server's normal address.
2. **Away from home: a private network.** Use Tailscale or another VPN that connects only your own devices (see [Use Dull away from home](away-from-home.md)).
3. **Never open a port** on your router for Dull ("port forwarding"), and don't put it behind a public tunnel or a public website address.
4. **A strong password**, saved by your browser or password manager, used only for Dull.
5. **Keep the secrets folder private** (see [Data and secrets folders](secrets-folder.md)).
6. **Add only integrations you trust.** Their adapters are programs that run as your user, with your permissions.
7. **A computer only you use.** Dull keeps its scripts and notes in temp folders only your account can open; on a computer shared with other user accounts, only one of them can run a paired Dull runner there.
8. **Updates come from the repository you cloned.** Every hour by default, Dull pulls new commits from it and runs them (Settings → About → Pull updates). Clone one you trust, or pick **Never** and update by hand.

## Plain HTTP
At home, Dull talks plain HTTP: your password and the app's pages travel unencrypted on your own network. That is fine on a network you trust, and why rule 1 matters. Tailscale encrypts everything between your devices; for a real `https://` address, use Tailscale Serve (see the away-from-home guide).

## What a paired computer can do
- Its runner connects out to the server with its own key, received once with the pairing code.
- It runs the tasks of the projects you give it, as your user on that computer, with your tools and Claude login there, and uses Dull's own tools for those tasks the way their agents would. Pair only computers you trust.
- Its key works only for the runner's connection: it can't sign in to the app or read the server's secrets.
- Revoke it in Settings → Machines whenever you no longer trust it or the computer is lost: its key stops working at once.
- Its install command and its automatic updates run whatever the server's address sends, unsigned and over plain HTTP. Someone posing as the server could make it run their code, so pair and update only on your trusted network or through Tailscale.

## What Dull already does for you
- The password is stored only as a hash; five wrong attempts make a device wait.
- A device stays signed in for up to 400 days. "Sign out of this device" signs out only that browser; changing the password signs out every other device.
- The first password can only be created on the Dull computer itself.
- The credentials guard blocks agents' commands and file reads that name credential files, and the app never shows stored keys. It catches mistakes; it is not a sandbox, so agents still run with your permissions.
- Any new or changed command an agent wants Dull to run on its own (a routine's script steps, a build's commands, a new command-line tool, a tool's changed command, a project's machine check) is first checked by a separate reviewer agent, then waits for your approval card. The card shows the exact commands first, in full, then where they run, the agent's reason and the reviewer's opinion, which is only advice: it can be wrong, so read the commands. A task's card waits in that task's Needs you, the Dull agent's in Messages → Dull agent, and both notify you. Approve applies the whole change the agent asked for; Deny saves nothing. You approve the command lines, not what the files they run contain. Routine changes without new commands stay automatic.
- Pages can't be embedded by other sites, and other sites can't send changes to Dull.

## If something seems wrong
- Change the password (Settings → Access): every other device is signed out.
- Revoke any paired computer you don't recognise (Settings → Machines).
- Still worried: stop Dull, delete `auth.json` in the secrets folder, and create a new password on the Dull computer.
