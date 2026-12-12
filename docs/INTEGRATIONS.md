# Integrations: hand work to other AI tools

Dull's agents can hand pieces of a task to **another AI system**: a fleet of agents on other computers, a cloud coding
agent, another CLI agent, an internal tool at work. Each one plugs in through a small **adapter**: a folder with an
`integration.json` manifest and a command (any language) that speaks the JSON protocol below. Dull does the rest:
tools for the coordinator, waiting without holding a slot, waking the task when a job changes, saving results to the
task's notes, the task panel, the dashboard and Settings › Integrations.

**The easy way:** Settings › Integrations › **Add an integration** opens a task draft titled "Add an integration
for"; finish the title with the tool's name, say how you use it today, and start it with the **add-integration**
routine (already picked). Its agent reads this page, studies the tool, writes the adapter, runs the conformance check
(`bun scripts/check-integration.mts <folder>`) and tells you when it shows up in Settings › Integrations.

## Where adapters live
- `<data folder>/integrations/<id>/` — your own (the data folder is `data/` in the repo unless `DULL_DATA` says
  otherwise; it's never committed, and updates never touch it). Each Dull server has its own.
- `integrations/<id>/` in the repo — adapters that ship with Dull (`integrations/example/` is a working demo).

Dull reads every `*/integration.json` in both places at start, on **Rescan** (Settings › Integrations) and once a
minute. An id found twice: the data folder wins. A manifest with `"disabled": true` (the example) stays off until the
owner switches it on in Settings › Integrations; that switch, each integration's last `detect` answer and when its
waiting tasks were last told it is down are kept in `<data folder>/integrations.json`.

An integration is **on** while its manifest is valid, it is enabled, the platform matches, its `requiresTool` (if any)
is an enabled Tools entry and its last `detect` said available. A task gets it when it is on and, with `requiresTool`,
that tool is in the task's tools. **Never on Dull's own project**: tasks there get no integration tools, prompt section
or report gate.

## The manifest: `integration.json`
```json
{
  "protocol": 1,
  "id": "example",
  "name": "Example fleet",
  "description": "One line: what it is and what it's good for (Settings and the agents' prompt show it).",
  "command": ["bun", "adapter.ts"],
  "icon": "icon.png",
  "requiresTool": "example-cli",
  "platforms": ["darwin", "linux", "win32"],
  "jobId": "j-[0-9]+",
  "guide": "guide.md",
  "send": {
    "repo": true,
    "returns": ["result", "commits", "branch", "draft-pr"],
    "fields": { "needs": { "type": "array", "items": { "type": "string" }, "description": "Hardware the job needs." } },
    "required": []
  },
  "ops": ["say", "drop", "reopen", "files"],
  "blockedCommands": ["\\bexample-cli\\s+(submit|join)\\b"],
  "report": { "required": false, "guide": "report.md" },
  "improvements": { "projectId": "example-tool", "guide": "drafts.md" },
  "routineTag": "example",
  "poll": { "jobSeconds": 60, "eventsSeconds": 240 },
  "disabled": false
}
```
Only `protocol`, `id`, `name`, `description` and `command` are required.

| Field | Meaning |
|---|---|
| `id` | `^[a-z][a-z0-9-]{1,30}$`, not `task`, `sub` or `dull` (Dull's own wait keys). The coordinator's tools are named after it: `<id>_send`, `<id>_status`, `<id>_wait`, `<id>_say`, `<id>_drop`, `<id>_reopen`, `<id>_report` (dashes become underscores). A task waiting on a job shows `<id>:<job id>` in `Task.awaiting`. |
| `command` | Run in the manifest's folder with the operation appended (`bun adapter.ts send`). The credentials guard checks it like any agent command. |
| `icon` | Optional PNG or WebP in the folder, shown in the app (≤ 256 KB). Without it: a generic icon. |
| `requiresTool` | Optional id or name of a Tools entry. The integration is on only while that tool is enabled, and a task gets it only when the tool is in that task's tools (so a tool scoped to some projects, or missing on a paired computer, scopes the integration the same way). The tool's command, usage and detected path reach the adapter in `DULL_TOOL_JSON`. |
| `platforms` | Optional Node `process.platform` values of the Dull server it runs on. |
| `jobId` | Regex (no anchors) for one job id, used to find job ids in text. Default `[A-Za-z0-9][A-Za-z0-9._-]{0,63}`. |
| `guide` | Optional markdown file for the coordinators: when to send work there, what a good brief holds, limits. Inserted in their instructions. Keep it under ~40 lines. |
| `send.repo` | `true`: a send carries `repo` (`owner/name`), `base` and `workBranch`, and Dull refuses it while the base branch isn't on GitHub or has unpushed commits. |
| `send.returns` | What a job may hand back; the coordinator picks one. Omit for "result" only. |
| `send.fields` | Extra send fields as JSON-schema properties (the coordinator's `<id>_send` tool gets them; not `title`, `body`, `repo`, `base`, `workBranch`, `returns` or `task`); `send.required` lists the mandatory ones. Dull keeps them on the job (`FleetJob.fields`). |
| `ops` | Optional operations the adapter supports beyond the required ones. |
| `blockedCommands` | Regexes: while the integration is on here, an agent's own shell command matching one is refused (Dull's tools do it instead). |
| `report` | `required: true`: every task the integration is on for (used or not) can't finish without a usage report (`<id>_report`; "minor task" is enough when it didn't fit): reporting the task done is refused, a turn that ends without it is sent back once, then the task is flagged. `guide` adds wording to the report tool. |
| `improvements` | Optional: the Dull agent folds usage reports into draft tasks: "`<name>` improvements" on Dull's own project and, with `projectId` (a project's id or name), "`<name>` system improvements" on that project for the tool itself. The `<id>_report` tool exists when `report.required` or `improvements` is set; only with `improvements` does a report reach the Dull agent. |
| `routineTag` | Optional: routines with this tag (and steps naming the integration) are hidden on Dull's own project. |
| `poll` | How often Dull reads an open job (`jobSeconds`, default 60) and how long one `events` call may wait (`eventsSeconds`, default 240). |
| `disabled` | `true`: off until the owner enables it in Settings › Integrations (the owner's switch wins either way). |

## The protocol (version 1)
Dull runs `<command> <op> [<job id>]`, writes one JSON object to stdin when the op takes input, and reads one JSON
object from stdout. Exit codes: `0` done; `2` refused (the reason is `{"error": "…"}` on stdout or the last stderr
line, shown to the agent as is); `4` not connected (Dull connects again and retries once); anything else is an error.
Every op has a time limit (below); stderr is kept for the log, never shown in full.

Environment: `DULL_INTEGRATION_ID`, `DULL_INTEGRATION_STATE` (a folder the adapter may keep its own state in, e.g. a
session id: `<data>/integrations-state/<id>/`), `DULL_SERVER_PID` (tie long-lived sessions to it), `DULL_TOOL_JSON`
(with `requiresTool`), plus Dull's scrubbed base environment (no secrets of Dull's own). Take anything the adapter
executes from the tool's `command` (a new or changed command waits on the owner's approval card) or from its own config,
never from the tool's `description` or `usage`: agents can edit those text fields without a card.

| Op | Input | Output | Limit |
|---|---|---|---|
| `detect` | – | `{"available": bool, "line": "v2.3 at /usr/local/bin/x"}` | 60 s |
| `connect` | – | `{"ready": bool, "line": "joined as pc-dull"}` (`ready: false` + why = refused) | 60 s |
| `events` | `{"timeoutSeconds": 240}` | `{"events": [{"jobId"?: "j-4", "messageId"?: "m-2", "text": "…"}]}` | timeout + 120 s |
| `job <id>` | – | a **job view** (below) | 20 s |
| `send` | `{"title", "body", "repo"?, "base"?, "workBranch"?, "returns", "fields": {…}, "task": {"id", "ref", "title"}}` | `{"id": "j-4", "title"?: "…", "url"?: "…", "note"?: "…", "notes"?: ["…"], "fields"?: {…}}` | 150 s |
| `say <id>` | `{"text"}` | `{"line"?: "…"}` | 60 s |
| `drop <id>` | `{"why"}` | `{"line"?: "…"}` | 60 s |
| `reopen <id>` | `{"text"}` | `{"line"?: "…"}`; exit 2 = not reopened | 60 s |
| `files <id>` | – | `{"files": [{"path", "text"}], "unread": [{"path", "why"}]}` | 60 s |

`detect`, `connect`, `events`, `job` and `send` are required; `say`, `drop`, `reopen` and `files` only when listed in
`ops`. `detect` false hides the integration everywhere (e.g. its CLI isn't installed on this computer).

- **`events`** is a long poll: wait up to `timeoutSeconds` for something to happen and return what did (an empty list
  is fine; an empty answer in under 10 s makes Dull pause 30 s before the next call). An event goes to the task that
  sent its `jobId`; without one (or when no task sent it), to the task that sent the first job id its `text` names
  (found with the `jobId` pattern). `messageId` makes a message wake only once, also when the job's view already
  listed it. Events that reach no task are kept as "unrouted" lines that `<id>_status` shows.
- **Job view**: `{"id", "title", "state": "open"|"doing"|"waiting"|"review"|"done"|"dropped"|"other", "owner"?,
  "repo"?, "branch"?, "url"?, "steps"?: [{"label", "status", "line"?}], "waiting"?: "why", "verdict"?, "result"?,
  "links"?: ["https://…"], "prs"?: ["https://github.com/o/r/pull/7"], "messages"?: [{"id", "from", "at", "body"}]}`.
  Map the tool's own states onto these (anything else as `other`). `done` and `dropped` are final. Dull derives the
  job's one-line summary itself (the verdict, else the waiting reason, else the result once final, else the last step
  line) and merges `prs` and the URLs in `result` into its links. `messages` are the ones meant for the task's
  coordinator (not the ones it sent). When a job ends, Dull saves its result, messages and (with `files`) the linked
  text files to the task's notes folder (`fleet/<job id>.md`), checks a done job's branch on GitHub (with `send.repo`)
  and wakes the task once. A step line alone, or a new holder, is saved without waking anyone.
- **`send`** formats the job for the tool (headers, footers, validation of `fields`); return exit 2 with a clear
  reason for anything the tool would refuse, so the agent can fix its call. `note` / `notes` reach the agent with the
  new job id (e.g. where it was queued); `fields` replaces what Dull keeps of the send fields (normalized).
- **`reopen`** exit 2 means it was not reopened (e.g. only another runner may, or it was reopened meanwhile): Dull
  re-reads the job, tells the agent plainly and leaves the job as it is.
- **Connection**: a `connect` that isn't ready is tried again every 5 minutes (and on Retry); tasks waiting on its jobs
  hear that it is down, at most once every 6 hours. Waits survive a Dull restart.

**Security.** An adapter is code you install, like a Tools entry: Dull runs its command with the agents' scrubbed
environment after the credentials guard has checked that command line, but it can't see the calls the adapter makes
itself, so the guard's check of the adapter command is the only gate. Review an adapter before you put it in a folder
Dull reads; keep secrets in the tool's own config, never in the manifest or the adapter's state folder.

## Checking an adapter
`bun scripts/check-integration.mts <folder> [--send [--repo owner/name --base <branch> --work-branch <branch>]]`
validates the manifest and the files it names, runs `detect`, `connect`, one short `events` and (with `--send`, against
a real or test backend) a `send` + `job` round trip, dropping the job again when the adapter has `drop`. It prints each
step and what is wrong in plain words (exit 0 = no problems); the adapter's state goes to a temp folder. Dull's own
end-to-end tests run the full flow against `server/test/e2e/fixtures/fake-integration/` (they set
`DULL_INTEGRATIONS=data`, which reads only the data folder's adapters, and `DULL_INTEGRATION_POLL_MS`; `off` turns
integrations off).
