# Example fleet: a demo integration

A working adapter with no real tool behind it, to try Dull's integrations and to copy when you write a real one
(the protocol: [docs/INTEGRATIONS.md](../../docs/INTEGRATIONS.md)).

- A job sent with `example_send` is **open** for 10 seconds, **doing** until 30 seconds, then **done**; its result
  echoes the title. Nothing is really done.
- `example_say` gets an echo back (an `events` message); `example_drop` drops a job.
- Its state (the job files) lives in Dull's `<data>/integrations-state/example/`.

It ships switched off (`"disabled": true` in `integration.json`). Turn it on in **Settings › Integrations** with the
switch on the Example fleet row ("Use Example fleet"; Dull keeps the choice in `<data>/integrations.json`). Then start
a task that asks its agent to send a piece to the Example fleet, and watch the job go open, doing, done in the task
panel.

## Make your own
1. Copy this folder to `<data>/integrations/<your-id>/` (or `integrations/<your-id>/` to ship it with Dull).
2. Change `id`, `name`, `description` and `jobId` in `integration.json`; drop `"disabled"`; add `requiresTool` when
   the tool has a CLI that Dull's Tools list can detect.
3. Rewrite the ops in `adapter.mjs` to call the real tool (any language works: only `command` changes).
4. Check it: `bun scripts/check-integration.mts <folder>` (add `--send` for a send and job round trip).
5. **Rescan** in Settings › Integrations, or wait a minute.
