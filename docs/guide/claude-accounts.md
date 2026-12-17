# Claude accounts

## In short
Dull can run tasks on more than one Claude login on the server computer, for example a work one and a personal one. The login Claude Code already has there is **Main**; each other login is an extra account with its own config folder, sharing Main's settings, skills and sessions. Add one in Settings → Claude accounts → **Add an account**. Each task then runs on one account: one you pin, or **Auto**, which picks the account with the most room and moves a task on before a plan limit stops it. Auto uses only the accounts you turn it on for, and a new account starts outside it.

Use only Claude accounts that are your own, never share one, and follow Anthropic's [Consumer Terms](https://www.anthropic.com/legal/consumer-terms) and [Claude Code's usage policy](https://code.claude.com/docs/en/legal-and-compliance), including their usage limits. Dull isn't affiliated with Anthropic; how you use your accounts is your responsibility.

Before you turn on Auto for an account, read "Several Claude accounts" in [LEGAL.md](../../LEGAL.md).

## What an account is
- **Main** is the server computer's own Claude login: the one Claude Code has there (`claude`, then `/login`), or the API key or token in the server's environment. Dull finds it by itself. You can rename it and take it out of Auto, but not remove it.
- **An extra account** is another Claude login in its own config folder (Claude Code's `CLAUDE_CONFIG_DIR`), such as `~/.claude-work`. Dull starts a task's Claude Code with that folder. An API key or token in the server's environment stays Main's: extra accounts never get it.
- An extra folder shares Main's settings, `CLAUDE.md`, agents, skills, commands, hooks, plugins, output styles, memory, keybindings, status line script and session history: they are links to Main's folder, so a task keeps its whole conversation when it moves between accounts. Dull also copies Main's MCP servers into it. The login itself stays the folder's own.
- Accounts separate logins and data, not agents: an agent with shell access on the server computer could still use another account's login.
- With one account Dull looks as before. The account chip, the picker and the per-account meters show once you have two.

## Add an account
1. Settings → Claude accounts → **Add an account**.
2. **Name and folder.** Type a name, e.g. `Work`. The folder fills in from it (`~/.claude-work`); change it if you like. It must be a full path (`~` works) outside Main's folder, and new, empty or already a Claude config folder. Use only letters, digits, spaces and `. _ - ~ / \ :` in it: Dull puts the folder into a terminal command and never puts other characters there. Tap **Create**: Dull makes the folder and links the shared parts in. Anything already in their place is renamed to `<name>.dull-backup-<date>`, never deleted.
3. **Log in.** Dull shows the commands for the computer it runs on (switch between **macOS / Linux** and **Windows (PowerShell)**), each with a copy button. In a terminal **on the computer Dull runs on**, start Claude Code on the new folder:
   - macOS and Linux: `CLAUDE_CONFIG_DIR="/Users/me/.claude-work" claude`
   - Windows (PowerShell): `$env:CLAUDE_CONFIG_DIR="C:\Users\me\.claude-work"; claude`

   Then type `/login`, sign in with that account, and type `/exit` once it says you are logged in.
4. **Waiting for login…** Dull checks the folder every 5 seconds, then shows **Logged in as** the account's email. Tap **Done**.

A new account starts outside Auto: only tasks you pin to it run on it, until you turn on **Use in Auto** (next section). A folder that is already logged in skips the login step. Logging in is a one-time step in a terminal on that computer; it can't be done from the phone. Closing the panel early keeps the account: ⋯ → **Log in…** on its row opens the login step again.

## Settings → Claude accounts
- Each row shows the login (Logged in, Logged out, Folder missing, Check failed), the email and plan, whether it is in Auto ("In Auto", or "Not in Auto · only tasks pinned to it"), when the sign-in ends (amber within 3 days), the folder, and shared files that need repair.
- ⋯ menu: **Rename**, **Check again** (reads the login again and repairs the shared links), **Use in Auto**, **Log in…** (a logged-out account), **Remove…** (tap twice; refused while a task runs on it; the folder itself stays as it is, and so do its entries in the credentials guard).
- **Use in Auto** asks before it turns on: Auto then moves tasks to that account whenever it has more room, also when another account reaches its usage limit. Anthropic's terms forbid getting around their protective measures, and moving work because an account reached its limit may count as that. Turn it on only if your agreements with Anthropic, and your employer's, allow it ([LEGAL.md](../../LEGAL.md)). Turning it off doesn't ask.
- Dull checks every login when it starts and every 10 minutes.

## Pick a task's account
- **New task:** the **Account** option under Runs on: **Auto**, **Main** or another account. A saved draft's Start menu has the same choice.
- **A task that already ran:** tap its account chip (on its row, the dashboard tree, the task page's header). The picker lists **Auto** and each account with its room, e.g. "5 h 42% · week 61%".
- **Pinned:** picking an account pins the task to it (a person icon on the chip). Auto never moves a pinned task and its agent can't switch away; you can, any time. Pinning is the only way a task runs on an account outside Auto. Picking **Auto** (a shuffle icon) unpins it.
- **When it moves:** at the next good moment. An idle task moves at once; a busy one when its turn ends and its sub-agents and background commands are done. It carries on there with its whole conversation. **Now** on the "Moving to …" line moves it at once: running sub-agents and background commands stop, and the task is told what was stopped. **Cancel** keeps the current account.
- Sub-agents run inside their task's Claude Code, so they always use the task's account.
- The first turn after a move costs a little more: each account has its own prompt cache, so the conversation is read again once. That is why Auto keeps a task on its account while it has room.

## Auto and Main's reserve
- **Room** is what is left of an account's 5-hour and weekly limits (and the weekly limit of the task's model), the smallest of them, from its plan meters.
- A new task goes to the account with the most room; a tie goes to Main. A task keeps its account while it has at least 25% room; below that it moves only to an account with clearly more.
- While a task runs and its account passes 90% of a limit, Auto moves it at the next good moment to an account with at least 30% room (at most once every 10 minutes per task).
- Auto uses only the accounts with **Use in Auto** on (⋯ menu; off for a new account), with Main as the fallback when none of them can take a task. An account outside Auto runs only the tasks pinned to it.
- A task's agent can move its own unpinned task only to an account in Auto, and gets that tool only while two or more accounts are in Auto. You (and the Dull agent, on your word) can move a task to any account.
- **Main's reserve:** pages and connectors run only on Main (next section), so while another account can take Auto's work, Auto keeps 15% of Main's plan free: Main looks full to Auto at 85% of a limit. Main's row then reads "Pages and connectors · keeps 15% free", and the dashboard marks the reserve on Main's meters. Tasks pinned to Main, Main jobs and the Dull agent (which always runs on Main) may use the last 15%.

## Pages and connectors stay on Main
Pages (Claude's Artifacts) and claude.ai connectors run only on Main, so every page is yours to see and the connectors are the ones on Main's login. A task on another account doesn't get those tools itself:
- When its agent publishes or reads a page, Dull runs that call on Main and hands back the result.
- For connectors, the task's lead agent asks for a **Main job**: Dull runs a separate session on Main, in the task's folder, with only the connectors (or only the page tools) and read access to just the files the agent names. No shell, no edits, no other tools.
- Each job shows as a row in the task ("Main job: published a page") with a Stop button; its cost counts on the task and on Main. Publishing or sending something through a job asks for your approval just as it would on Main.
- While Main is at its limit no job runs; the agent hears when Main resets.

## At a plan limit
- A turn that stops at its account's limit doesn't fail the task. The account counts as out until its reset, and an Auto task moves at once to the account with the most room and carries on.
- A task pinned to an account that is out, or an Auto task with no account left, is **held** in the queue: "Held by the usage limit · checking every minute · resets 17:00" ("Held by Work's usage limit · …" when pinned). Auto tasks also wait when every other account is out and Main is down to its reserve.
- While a task is held, Dull reads that account's plan meters every minute and the task continues by itself as soon as there is room again, also when a limit resets early. **Resume now** on the task tries again at once.
- When every account in Auto, and Main, is at its limit, Needs you shows it in red and you get one push (room on an account outside Auto doesn't count). Nothing to do: the tasks continue by themselves.

## Paired computers
A paired computer keeps its single Claude login, the one its runner uses there. Its tasks show no account controls, and Dull refuses any account change for them. A turn there that stops at that login's limit holds the task ("Held by Mac's usage limit · …") until it has room again; it never moves to another account.

## The credentials guard
- Dull's own agents run the credentials guard on every account. An extra account's folder links Main's `settings.json`, so if you added the guard as a global hook (see [Data and secrets folders](secrets-folder.md)), it covers sessions on that folder too.
- Dull adds each extra folder's login files (`.credentials.json` and `.claude.json`) to the guard's protected paths (Tools → Credentials guard), so no agent reads them. Removing the account keeps them there: its folder, with that login, stays too.
- The app never shows an account's login files or MCP settings.

## If it doesn't work
- **Logged out, or "Sign-in ended":** ⋯ → **Log in…** and run the commands again. Needs you shows the same commands.
- **Folder missing:** the folder was moved or deleted. ⋯ → **Check again** sets it up again; then log in.
- **"N shared files need repair":** tap **Repair**. On Windows without the right to make links, Dull copies those files instead and copies them again when Main's change.
- **"That folder is not empty and is not a Claude config folder":** pick a new or empty folder.
- **"Use a folder path of letters, digits, spaces and . _ - ~ / \ : only.":** pick a folder without other characters. An older account whose folder has them shows no login commands: remove it and add it again with a simpler folder.
- **A pinned account can't be used** (logged out, folder missing): the task runs on Main for now and keeps its pin, so its next start tries the pinned account again.
- **Remove is refused:** a task is running on that account. Move it to another account, or wait until it ends.
