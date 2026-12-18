# Dull

<p align="center">
  <img src="docs/media/dull-trailer.webp" alt="Dull in 70 seconds: Claude Code runs inside Dull. Install it once, add your computers and Claude accounts, and one task moves across them from draft to report, switching accounts when one runs low. Routines replace ad-hoc prompts and cut token costs, briefs keep long tasks on track across sessions and machines, a guard keeps agents away from your keys, and you run it all from your phone." width="960">
</p>

**Hand work to Claude Code from your phone. Come back to it done.**

Claude Code is great when you sit with it. Dull is for when you don't. It runs Claude Code on your own always-on
computers and turns each request into a task that gets planned, delegated, tracked and finished while you're away.

## What changes compared to plain Claude Code
- **A task, not a chat.** Say what you want. A lead agent plans it, hands coding to Opus, reading to Sonnet and chores
  to Haiku (your call, per role), reviews their work and reports back.
- **It doesn't lose the thread.** Every task keeps a diary, so a fresh session picks up after a context reset, a
  restart or a night away. Long jobs don't fade into compaction.
- **Made for your phone.** You see steps and an ETA instead of a transcript. Questions arrive as tap-to-answer cards
  with the context inline, and you get a push only when it needs you or finishes. Attach screenshots or photos to any
  task.
- **All your projects at once.** Tasks run in parallel across projects and queue when they'd collide. A task can work
  in its own git worktree, and the PRs your tasks open show up in one list.
- **Your machines, your toolchain.** Agents use your real SDKs, emulators, signing tools and CLIs, not a cloud sandbox.
  Pair a Mac for iOS builds and move a running task between computers. Dev servers and emulators stay up between turns.
- **Routines that improve.** Agents follow reusable step lists that get suggestions after each run. Schedule them (say,
  a daily error check), or run script-only builds that spend no tokens.
- **Guardrails you set once.** Set approval rules per tool, and any new command waits for your OK. A credentials guard
  keeps every agent out of keys, `.env` files and secret folders.
- **Tasks talk to each other.** One task's lead can ask another's ("what's the API shape?") instead of guessing.

Self-hosted: your computers, your Claude Code login, no cloud service of its own.

## Install
You need [Bun](https://bun.sh) 1.3+, [git](https://git-scm.com) (Git for Windows on Windows) and
[Claude Code](https://docs.claude.com/en/docs/claude-code) signed in on this computer (`claude`, then `/login`; or set
`ANTHROPIC_API_KEY`). Optional: the GitHub CLI `gh`, for pull requests.

```
git clone https://github.com/dogramacigokhan/dull-ai.git dull && cd dull
bun run install:all
bun run build
bun start
```

1. On this computer, open `http://localhost:4280` and create your password.
2. On your phone (same Wi-Fi), open an address `bun start` printed, sign in and add it to your Home Screen. If the
   firewall asks about Bun, allow it.
3. Add your projects and start your first task.

`bun start` stays in the foreground. To start Dull with the computer, see [Keep Dull running](docs/guide/always-on.md).
On Windows PowerShell 5, put `cd dull` on its own line.

## Guides
Also behind the **?** buttons in the app.
- [Open Dull on your phone](docs/guide/reach-from-phone.md) · [Keep the same address](docs/guide/fixed-address.md) ·
  [Use it away from home](docs/guide/away-from-home.md)
- [Keep Dull running](docs/guide/always-on.md) (start with the computer, updates) ·
  [Notifications](docs/guide/notifications.md) · [Your password](docs/guide/password.md)
- [Pair another computer](docs/guide/pair-computer.md) · [Several Dull servers](docs/guide/several-servers.md) ·
  [Integrations](docs/guide/integrations.md) · [Claude accounts](docs/guide/claude-accounts.md)
- [Data and secrets folders](docs/guide/secrets-folder.md) · [Keep Dull safe](docs/guide/security.md)

## Safety
- **Never port-forward Dull or expose it to the internet**: whoever signs in can run agents on your computer. Away from
  home, use a VPN such as Tailscale. The full trust model is in [SECURITY.md](SECURITY.md).
- **Dull updates itself** from the repository you cloned, hourly. Clone one you trust, or turn it off in
  Settings › About › Pull updates.
- **The credentials guard catches mistakes; it isn't a sandbox.** To cover your other Claude Code sessions too, add it
  as a global hook: [Credentials guard](docs/MAC-SERVER.md#credentials-guard).
- Dull drives Claude Code through Anthropic's Claude Agent SDK, which is under Anthropic's own terms, not this repo's
  MIT licence. You need your own Claude plan or API key.
- **More than one Claude login** on the server computer (say, work and personal): Settings › Claude accounts shows
  whether Claude Code is signed in and adds the others ([Claude accounts](docs/guide/claude-accounts.md)). Use only
  Claude accounts that are your own, never share one, and follow Anthropic's
  [Consumer Terms](https://www.anthropic.com/legal/consumer-terms) and
  [Claude Code's usage policy](https://code.claude.com/docs/en/legal-and-compliance), including their usage limits.
  Dull isn't affiliated with Anthropic; how you use your accounts is your responsibility. A new account starts outside
  Auto (which moves tasks between accounts by the room they have left); read [LEGAL.md](LEGAL.md) before you turn it on.

## Development
`bun run dev:server` and `bun run dev:web` (Vite on :5173). Tests: `bun run test` in `server/` or `web/`, and
`bun run test:e2e` (real server and Claude Code against a fake model, no tokens, about 20 s). Contributing:
[CLAUDE.md](CLAUDE.md). Adapters: [docs/INTEGRATIONS.md](docs/INTEGRATIONS.md). Extensions:
[docs/EXTENSIONS.md](docs/EXTENSIONS.md).

## License
[MIT](LICENSE)
