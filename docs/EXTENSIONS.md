# Extensions: a feature in its own folders

An **extension** is a feature that lives in its own folders inside the three packages and reaches the rest of Dull only
through a small interface: hooks on the server, opaque fields in the contract, slots in the web app. Take the folders
away and Dull builds, runs and passes its tests the same. This checkout ships one, `accounts`: the Claude accounts (more
than one Claude login on the server computer; how to use it: `docs/guide/claude-accounts.md`, its code map and design
notes: `server/src/extensions/accounts/docs/`). It is a working example of the parts below.

It is not an integration. An [integration](INTEGRATIONS.md) hands work to another AI tool through an adapter (a manifest
and a command in any language) that Dull finds at run time. An extension is TypeScript that is compiled into the server
and the web app.

## Where an extension lives

| Part | Folder | Picked up by |
|---|---|---|
| Server | `server/src/extensions/<id>/index.ts`, default export: a `ServerExtension` | the server, at boot |
| Shared types | `shared/extensions/<id>/` | whoever imports them (both packages already compile `shared/`) |
| Web | `web/src/extensions/<id>/index.ts` or `index.tsx`, calls `registerWebExtension` | the web build |
| Screenshots | `web/src/extensions/<id>/shots.mjs`: `scenes(helpers)` = more scenes, `fake(state, fake)` = its part of `SHOTS_FAKE` | `web/scripts/shots.mjs` |
| Server unit tests | `server/test/extensions/<id>/**/*.test.ts` | `bun run test` in `server/` |
| Web unit tests | `web/src/extensions/<id>/**/*.test.ts` | `bun run test` in `web/` |
| e2e cases | `server/test/e2e/extensions/<id>/cases.ts` | `bun run test:e2e` |

No config changes: every folder is under one the type-check, the tests, the linter and Tailwind already cover.

**The id is the folder's name**, the same in every package: lowercase letters, digits and dashes, starting with a
letter. It is the key in `Task.ext` and `AppState.ext`, the `ext` of its log rows and its route prefix `/api/x/<id>`.

An extension imports the core (`server/src/*.ts`, `web/src/lib`, `web/src/components`, `shared/`); the core never
imports an extension and never names one.

## The server side

```ts
// server/src/extensions/hello/index.ts
import { Router } from "express";
import { publishExt, setTaskExt, type ServerExtension } from "../../extensions.ts";

let greetings = 0;
const routes = Router();
routes.post("/greet", (_req, res) => {
  greetings++;
  publishExt("hello"); // SSE "ext": every open page gets the new state
  res.json({ greetings });
});

export default {
  id: "hello",
  routes,
  state: () => ({ greetings }),
  taskFields(t, body) {
    if (body === undefined) return; // the request has no ext.hello
    if (body === null) return setTaskExt(t, "hello", undefined);
    const name = (body as { name?: unknown }).name;
    if (typeof name !== "string" || !name.trim()) return "hello: name must be text."; // a 400 with this text
    setTaskExt(t, "hello", { name: name.trim() });
  },
} satisfies ServerExtension;
```

`ServerExtension` (`server/src/extensions.ts`) is the whole interface; every hook is optional. Where the core calls
each:

| Hook | When | Notes |
|---|---|---|
| `init()` | At boot, once the store is loaded: before paired machines, integrations and `recover` (tasks resuming) | Migrations and its own set-up. May be async. A throw = the extension is not loaded. Work it defers (a timer, an I/O callback) may still run before `recover` when several extensions load, so nothing deferred from here touches tasks. It must also pass on an empty data folder: the restart preflight boots with one. Hooks it adds to the core's own registries (`addCoordinatorTools`, `onLimitsChanged`, …) go here, last, never in a module's top level: a failed import or `init` then leaves none behind. |
| `routes` | A request to `/api/x/<id>/…` | An Express `Router`, behind the session cookie and the same-origin check like every `/api` route. |
| `state()` | `GET /api/state`, and each `publishExt(id)` | Becomes `AppState.ext[id]`. Call `publishExt(id)` after it changed. A throw = left out of the state, logged. |
| `connected()` | A client opened the SSE stream (`GET /api/stream`) | Fresh figures of its own may follow, as SSE `ext` (`publishExt`). A throw is logged. |
| `taskFields(t, body, create)` | `POST /api/tasks`, `PATCH /api/tasks/:id`, once the request's project, computer and worktree are on the task; the core's later checks may still refuse the request | `body` = the request's `ext[id]`, `undefined` when it has none (the hook still runs, so it can react to another field changing). Set fields with `setTaskExt`. A returned string = 400 with it. A returned function = its side effects (a log row, cancelling its own pending work): run right after the core saved the task, so a refused request leaves none. |
| `draftFrom(from, draft)` | A stopped task goes back to a draft | Copy what the draft keeps. |
| `started()` | At the end of boot, once tasks resumed | Its timers and loops. A throw is logged. |
| `toMachine(x)` | In the update that moves a task to a paired machine | Drop what only this computer's sessions use. |

**The queue** (a task on this computer and its plan limit):

| Hook | When | Notes |
|---|---|---|
| `gate(t)` | The queue asks whether a task may start | A `PlanGate` holds it (why, until when, how often it is checked), `"pass"` lets it through, nothing leaves it to the core (the server's own login). The first extension that answers decides. |
| `limitPush(t)` | A task began to wait at a plan limit | Its Needs-you push `{ title, line }`, `false` for none, nothing for the core's. The first answer counts. |
| `resumeNow(t)` | The owner's Resume now on a task held by a plan limit | `true` = it handled it; when none did, the core clears its own login's mark. |

**Sessions** (the task's coordinator session; `s` is a `SessionRef`, below):

| Hook | When | Notes |
|---|---|---|
| `sessionPlan(t, c)` | A session of the task opens, before anything of it exists (`c`: `mode`, `local` = on this computer, `carry` = what it gave `relaunch`) | A `SessionPlan`: an `env` transform, SDK `options`, the tool hook's `guardHook` options, a `note` for the first message, a `row`, `data` kept on the session, a `loginKey`, `saved(x)` in the update that marks it running. |
| `promptLines(t, data)` | The coordinator's system prompt | Lines after the Artifacts rule. |
| `toolGate(s, call, phase)` | Every tool call of the session: `"before"` ahead of the core's checks, `"allowed"` once they let it through | A string denies the call with it. May be async (then set `guardHook.timeout`). |
| `rateLimit(s, info)` | A rate-limit event of a session on this computer | `true` = recorded by the extension; the core skips its own login's usage. |
| `limitHit(s, hit)` | A turn on this computer stopped at its plan limit | `{ name, takeOver }` once it marked its login out (the row names it); `takeOver()` runs after the turn is booked: `true` = it took the session over, else the task waits for the reset. The first answer counts. |
| `quietTurn(s, ok)` | Every result that isn't a limit hit, before its row; every extension's, always | `true` = the turn was its own housekeeping: no result row, status row or push, the task's status stays. |
| `turnEnd(s, { ok })` | A turn's end was applied (or, quiet, kept the status) | |
| `settled(s)` | The session's background work settled after its turn's end | |
| `holdsMessages(s)` | A message for the session comes in | `true` = it waits for the next session. |
| `blocksHandoff(s)` | A context handoff would be asked | `true` = not now. |
| `busy(t)` | A turn end that waits for a handoff | `true` = it has housekeeping pending: the coordinator isn't told to carry on. |
| `recheck(t)` | What held the task's session back ended (a migration, a session closed for a move) | Its own pending work may go now. |
| `stopped(t)` | The owner stops or pauses the task, or deletes it (a live one through its stop) | Its own pending work for the task ends, e.g. a timer that would act on the session. |
| `stoppedAgents(s)` | A note that resumes the task after its process closed (a plan-limit wait, `relaunch`) | Sub-agents that were mid-work when it interrupted the turn (they may no longer read as working): the note lists them first. |

**Helper calls and the Dull agent:** `helperEnv()` = the env one-shot helper calls run with and where their rate limits
count (the first extension's, else the server's own login); `dullTools()` = tools for the Dull agent and their part of its
prompt's tool list.

**The session API** (`server/src/agent.ts`): `sessionRef(taskId, id)` / `sessionRefs(id)` give an extension its view
of a live session (`SessionRef`: `data` = its `SessionPlan.data`, whose identity is the session's, so a reference
taken earlier can tell the session was replaced; `state`, `inTurn`, `running`, `blocked`, `stopped` read the session
when read). What it may do with one: `interruptTurn`, `pushNote`, `releaseHeld`, `subAgentsAtWork` and
`relaunch(taskId, { ext, carry, resume, denial, note, apply, row, before })`: close the session and open the next, whose
`sessionPlan` gets `carry`.

**In unit tests.** `registerExtension(ext)` adds one without the loader (not gated by `DULL_EXTENSIONS`): a test that
needs an extension registers its default export in its setup, and runs its `init` itself when it needs it.

Helpers in the same file: `taskExt<T>(t, id)` reads an extension's fields on a task, `setTaskExt(t, id, value)` sets
them (`undefined` drops them), `publishExt(id)` sends the state, `extension(id)` finds a loaded one.

**Loading.** At boot the server imports each `<folder>/<id>/index.ts`, in the order of the ids. `DULL_EXTENSIONS` picks
the folder: unset = `server/src/extensions`, a path = that folder instead, `off` = no extension. One that fails (the
import or `init` throws, no default export, an `id` that isn't the folder's name, `routes` that aren't a Router) is
left out whole: no routes, no state, no hooks. The server still boots, so tasks are not stranded, and says so twice:
the log line `Extension <id> not loaded: <why>` and a line in the Dull agent's thread, at every boot until it loads.
A restart never brings that state in by itself: its preflight boots the new code with the same extensions and fails
when one on disk doesn't load (`restart.ts` `bootVerdict`), so the running server stays up. Only `init`, `state`,
`connected` and `started` are guarded: a throw in another hook surfaces where the core called it.

## The contract: opaque fields

`shared/types.ts` has four generic places for an extension's data. The core stores and sends them as they are and never
looks inside; the extension owns their types (`shared/extensions/<id>/`).

- **`Task.ext[id]`**: its fields on a task. Written by `taskFields` from the `ext: { [id]: … }` of `POST /api/tasks` and
  `PATCH /api/tasks/:id` (400 for an id that isn't loaded or takes no task fields), or by its own code with `setTaskExt`.
- **`AppState.ext[id]`**: its own state, from `state()`. SSE `ext: { id, data }` replaces it.
- **Log rows**: `addEvent(taskId, { kind: "ext", ext: id, type, text, key?, costUsd?, data? })` (`server/src/store.ts`).
  - `text` is required: where no renderer for the row is there (a checkout without the web part, the task panel's
    timeline) the row shows as this text.
  - `key`: rows with the same `key` are one thing over time (a job that starts, then ends). The feeds show one row, at
    the first one's place, with the latest one's content, so the latest row carries everything it needs.
  - `costUsd`: what the row's work cost so far. The extension adds it to `Task.costUsd` itself; a task's cost
    recomputed from its log (`server/src/cost.ts`) counts the latest row per `key` and every row without one.
  - The rows show in the Run page's feed and in the coordinator's thread in Messages.
- **Routes**: `/api/x/<id>/…`, 404 when the extension isn't loaded.

## The web side

```tsx
// web/src/extensions/hello/index.tsx
import { registerWebExtension, useExtState, type ExtRowProps } from "@/ext";

function GreetingRow({ row, where }: ExtRowProps) {
  const state = useExtState<{ greetings: number }>("hello"); // AppState.ext.hello, kept fresh by SSE
  return (
    <p className={where === "thread" ? "self-center" : undefined}>
      {row.text} · {state?.greetings ?? 0} so far
    </p>
  );
}

registerWebExtension({
  id: "hello",
  rows: { greeting: GreetingRow }, // its log rows of type "greeting"
  // added to the navigation's "needs you" badge (`nav`): here, the drafts it has a name for
  needsCount: { nav: (state) => state.tasks.filter((t) => t.status === "draft" && t.ext?.hello).length },
});
```

`web/src/ext` is the web's seam. `load.ts` imports every `web/src/extensions/*/index.ts(x)` at build time, before the
app renders; with no extension it matches nothing and the build is the same as without it. An extension's index is part
of the app's first chunk, so it loads its own big screens with `lazy()`, but not a part a link scrolls to (it must be
there at the first render).

`registerWebExtension({ id, slots, rows, needsCount, taskParts, draftExt })`:

- **`rows`**: a component per row `type`. It gets `{ row, at, taskId, where }` (`where`: `"run"` = the Run page's feed,
  `"thread"` = a Messages thread). A type without one shows as the row's `text`.
- **`needsCount`**: per place, `(state) => number` added to a "needs you" count; a place it leaves out gets nothing.
  `nav` = the badge of the sidebar and the tab bar. `dashboard` = the dashboard's Needs you count, i.e. the cards its
  `dashboard.needs` part shows: counted only when it fills that slot, so the count never promises a missing card.
- **`taskParts(task, state)`**: `{ badge?, notice? }`, for the places that lay a task out around its parts: `badge` =
  its `task.badge` part shows on the task's row, tile and graph node; `notice` = its `task.notice` part shows a line
  (the graph keeps room for it).
- **`draftExt(value, { local })`**: New task: what the request that creates or saves the draft sends as `ext[id]`
  (its `taskFields` body), from its part of the form's `ext` (what its `newTask.option` set; `local`: the task runs on
  this computer); `undefined` sends nothing. Without it the part is sent as it is.
- **`slots`**: a component per slot. A slot is a place in the core an extension can fill:
  `<Slot name="…" {...props} />` renders what every extension registered for it, and `fallback={…}` is the core's own
  default where the slot replaces one. The slots and the props each one hands over are the keys of `SlotProps` in
  `web/src/ext/registry.ts`, so a component is type-checked against its slot (the list below). A new slot is added
  there in the same change that places its `<Slot>`.
- **A part that throws while it renders** stays inside its own error boundary (`web/src/ext/PartBoundary.tsx`), logged
  once in the console: a slot's component then shows nothing (not the fallback, which is the core's way without the
  extension), a row shows as its `text`, and the rest of the page stands.
- **`useExtState<T>(id)`** reads `AppState.ext[id]`; `undefined` while loading and on a server without the extension.

The slots (a slot that replaces a default shows the default only while no extension fills it):

| Slot | Where | Replaces |
|---|---|---|
| `settings.section` | Settings: a group of its own, after Integrations | |
| `settings.usageLine` | Settings → Models: the High usage row | the login's week |
| `about.login` | Settings → About: the Claude login row | the login's plan |
| `dashboard.usage` | Dashboard: the plan usage card | the login's meters |
| `dashboard.needs` | Dashboard → Needs you: its cards, before the tasks' (as many as `needsCount.dashboard` says) | the login's plan-limit card |
| `sidebar.usage` | The sidebar's foot: the weekly use, drawn with `rows(weeks, caption?)` | the login's week |
| `task.badge` | A chip on a task's row, tile and graph node (lists: where `taskParts` says `badge`) | |
| `task.controls` | A task's own controls: the Run page's header, the task panel's head | |
| `task.notice` | A line about a task: above the Run page's dock, the task panel; `compact` on a tile or graph node | |
| `newTask.option` | New task: an option under the project (its value: `setExt(id, value)`, sent through `draftExt`) | |
| `newTask.menu` | New task → Start: more items in a draft's coordinator menu | |
| `newTask.resetChip` | New task → At a time: the chip of the plan's 5-hour reset, drawn with `chip(usage, name?)` | the login's "Usage resets 17:00" |

## Tests

- **Unit tests** go in the folders of the table above; the existing Vitest configs find them.
- **e2e.** Every group's server runs with `DULL_EXTENSIONS=off`, so the core's cases never depend on an extension. The
  `extensions` group runs with the fixture `server/test/e2e/fixtures/fake-extension/` (the smallest working extension:
  loading, routes, state, task fields and drafts, each doing something a case can see) and, next to it, `broken-extension/` (its `init` throws: left out,
  and the owner is told). An extension's own groups go in
  `server/test/e2e/extensions/<id>/cases.ts`, which `server/test/e2e.ts` imports when it is there:

  ```ts
  import path from "node:path";
  import { addGroup } from "../../cases.ts";
  import { api } from "../../harness.ts";

  const EXTENSIONS = path.resolve(import.meta.dirname, "../../../../src/extensions");
  addGroup("hello", () => ({ DULL_EXTENSIONS: EXTENSIONS }), (c) => {
    c("hello: greets", async () => {
      const { greetings } = await api<{ greetings: number }>("POST", "/api/x/hello/greet");
      return `greetings: ${greetings}`;
    });
  });
  ```
- **Landing.** `scripts/land-pr.mts` runs the server, web and e2e checks for any change inside an `extensions/` folder.
