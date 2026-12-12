# Integrations

## In short
An integration lets Dull's agents hand parts of a task to another AI tool: an agent fleet, a cloud coding agent, another CLI agent, a tool at work. Each one is a small adapter folder. The easy way to add one: Settings → Integrations → **Add an integration**, name the tool, and start the task with the **add-integration** routine; its agent writes the adapter, checks it and turns it on. Settings → Integrations shows each integration, switches it on or off and retries its connection.

## What an integration is
- A folder with an `integration.json` (its name, a one-line description, the command Dull runs) and an adapter: a small program, in any language, that tells Dull how to start a job on the tool, follow it, message it and read its result.
- Dull does the rest: the agents get tools to send work there, a task waits on its jobs without holding a slot and wakes when one changes, and the results go to the task's notes. The task panel shows the jobs; the dashboard counts them.
- Tasks on Dull's own project never use integrations.
- Writing an adapter by hand: `docs/INTEGRATIONS.md` in the Dull folder has the whole protocol.

## Add one with a task
1. Settings → Integrations → **Add an integration**. Dull opens a draft on Dull's own project, titled "Add an integration for".
2. Finish the title with the tool's name, and fill in the three lines: which tool, how you use it today, what Dull's agents should hand it.
3. Tap **Pick a routine**: **add-integration** is already picked. Start the task.
4. Its agent studies the tool, shows you its plan, writes the adapter and checks it. It asks before it sends a real job to the tool.
5. When it is done, the integration shows in Settings → Integrations.

The draft has no routine until you start it, so it waits for you: a draft on Dull's own project that has a routine starts by itself 5 minutes after its last change.

## Where adapters live
- **Yours:** `integrations/<id>/` in the data folder (Settings → About → Data folder; see [Data and secrets folders](secrets-folder.md)). Updates never touch it and it is never committed. Each Dull server has its own.
- **Shipped:** `integrations/<id>/` in the Dull folder, the adapters that come with Dull. `example` is a working demo; it stays off until you switch it on.
- The same id in both places: yours wins.

## Settings → Integrations
- Each integration shows its icon, name, where it lives (Shipped or Yours), what it is for, and its state: Ready, Connecting…, Refused, Error, or Off with the reason (switched off, needs a tool from Tools, not available on this computer).
- **The switch** turns it on or off on this server, and it stays as you set it.
- **Retry** connects again now. Dull also retries by itself every 5 minutes.
- **Rescan** reads both adapter folders again. Dull also reads them at start and once a minute.
- An integration that needs a CLI from Tools is on only while that tool is enabled, and a task gets it only when the tool is among the task's tools.

## Keep it safe
- An adapter is code you install, like a tool. Dull checks the adapter's command and runs it without Dull's secrets, but it can't see what the adapter itself does. Read an adapter before you put it in a folder Dull reads.
- Keep secrets in the tool's own sign-in, never in `integration.json` or the adapter's folder.

## If it doesn't work
- **It isn't listed:** tap Rescan. Check that its folder has an `integration.json` and sits in one of the two places above.
- **Invalid integration.json:** the line under it says what is wrong. Fix the file, then tap Rescan.
- **Off, unavailable:** the adapter didn't find the tool on this computer. Install the tool or sign in to it, then tap Rescan.
- **Refused or Error:** the line under it is the adapter's own words. Fix that, then tap Retry.
- **Check an adapter by hand:** in the Dull folder, run `bun scripts/check-integration.mts <folder>`, e.g. `bun scripts/check-integration.mts data/integrations/my-tool`. It checks the manifest, runs the adapter's first calls and says in plain words what is wrong. With `--send` it also sends one job and reads it back (a real job on the tool).
