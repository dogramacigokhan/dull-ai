# Legal notice and responsible use

Plain words on how Dull is meant to be used. It doesn't change the [MIT licence](LICENSE), and it isn't legal advice:
if your situation depends on it, read the terms linked below or ask a lawyer.

## Dull is independent
- Dull is an independent open-source project. It isn't made, endorsed or supported by Anthropic.
- "Claude", "Claude Code" and "Anthropic" are trademarks of Anthropic, PBC. Dull uses them only to say what it works
  with.
- Dull comes **as is**, with no warranty, as the [MIT licence](LICENSE) says. Its authors aren't liable for what you or
  your agents do with it.

## Your use of Claude is between you and Anthropic
Dull is software you run on your own computers. It has no service, no accounts and no telemetry of its own. It drives the
official Claude Code (through Anthropic's Claude Agent SDK), signed in with **your** Claude login or API key.
- Your use of Claude through Dull falls under your own agreements with Anthropic:
  - the [Consumer Terms](https://www.anthropic.com/legal/consumer-terms) (Free, Pro, Max), or the
    [Commercial Terms](https://www.anthropic.com/legal/commercial-terms) (Team, Enterprise, API);
  - the [Usage Policy](https://www.anthropic.com/legal/aup);
  - [Claude Code's legal and compliance page](https://code.claude.com/docs/en/legal-and-compliance).

  Following them is your responsibility.
- **Sign in for yourself only.** Dull never asks for your Claude password and doesn't read Claude Code's login tokens.
  You sign in with Claude Code's own `/login`, or set your API key in the server's environment. Don't run Dull so that
  other people use Claude on your login. Anthropic doesn't allow offering a Claude plan's login to other users or
  sending their requests through it.
- **Plan limits assume ordinary, individual use** (Claude Code's terms). Agents that work while you're away draw on
  them like any Claude Code session. Anthropic decides what's ordinary.
- The Claude Agent SDK is under Anthropic's own terms, not this repository's licence. Other dependencies keep their own
  licences.

## Several Claude accounts
Settings › Claude accounts lets the server computer use more than one Claude login, say your personal plan and your
employer's Team seat. Each task then works on the account that fits it. The feature exists to keep accounts you
already hold apart, not to stretch a plan.
- **Use only accounts that are yours.** Use an employer's account only as far as the employer's policies allow.
- **Never share an account.** Don't lend or sell access, and don't run other people's work on your logins.
- **Keep work and personal data apart.** Choose each project's account with that in mind. Pages and connector work
  (Main jobs) always run on the Main account, whichever account the task is on.
- **Accounts separate logins and data, not agents.** An agent with shell access on the server computer could still use
  another account's login. Removing an account doesn't sign it out: its folder, its login and the credentials guard's
  entries for it stay.
- **Usage limits apply to each account.** Anthropic's terms forbid bypassing its systems or protective measures.
  Moving work to another account because one reached its limit may be treated as getting around those limits.
- **That's why Auto starts off for every new account.** Auto moves tasks between accounts by the room each one has
  left. An account takes part only once you turn **Use in Auto** on for it, and Dull asks before it does. Until then
  only the tasks you pin to it run on it, and a task's agent can't move its task there. Turn it on only if your
  agreements with Anthropic, and your employer's, allow it.
- **Anthropic may enforce its terms without notice**, including by suspending accounts. Dull can't protect you from
  that.

## What leaves your computer
Dull keeps its data in its data folder on your computer. What leaves:
- Claude Code's requests to Anthropic.
- Whatever you set up yourself:
  - paired computers;
  - push notifications (your browser's push service, or Pushover);
  - git remotes and GitHub;
  - hourly updates from the repository you cloned.
- What your agents send through the tools you allow them.

Agents act with your user's permissions. Approval rules and the credentials guard catch mistakes, but they aren't a
sandbox. See [SECURITY.md](SECURITY.md).

## Questions and reports
Security issues: [SECURITY.md](SECURITY.md). Anything else: open an issue on the repository.
