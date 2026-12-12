# Data: REST + SSE into one TanStack Query cache

## Shape
- `lib/api.ts`: one typed method per endpoint on `api` (`api.state()`, `api.createRoutine(body)`,
  `api.respond(taskId, body)`…), all through one private `request()` — same-origin, `credentials: 'include'`,
  JSON, throws `ApiError`. Bodies and results are typed from `@shared/types`.
- `lib/queryKeys.ts`: one object of key factories (`qk.state()`, `qk.taskEvents(id)`, `qk.system(range)`…).
  Never inline key arrays elsewhere.
- `GET /api/state` → `qk.state()` (`stateQuery` in `lib/state.ts`) holds the snapshot (projects, machines,
  routines with their version history, tasks, agents, settings, usage, capabilities, guard, integrations…).
  Read it with `useAppState(select)`: `useAppState((s) => s.tasks.find((t) => t.id === id))`,
  `useAppState((s) => s.routines)`. A selection several screens need gets a named hook in `lib/state.ts`
  (`useTaskTitle(id)`, `useMachines()`, `useIntegrations()`).
- Large or per-view data gets its own key: task event logs (`qk.taskEvents(id)`), system metric
  history (`qk.system(range)`), message threads (`qk.thread(agentId)`).

## SSE (`lib/sse.ts`)
- One `EventSource('/api/stream')` for the app, opened by `useLiveUpdates` in `AppShell`, closed on unmount.
- Each SSE event name (see `shared/types.ts`) maps to ONE pure patch function in
  `lib/ssePatches.ts`: `(prev: AppState, payload) => AppState`. Those patches are unit-tested
  (upsert, delete, ordering, unknown id) — they are the most important client logic.
- `delta`/`event` append to `qk.taskEvents(id)` only if that query exists (don't create caches for
  logs nobody opened). Keep logs bounded on the client.
- On `error`/reconnect: `invalidateQueries()` for everything but the SSE-only caches (`isSseOnly`) —
  simplest correct recovery.
- High-frequency streams (system metrics every 1–2 s, text deltas) patch with immutable appends and a
  bounded window; never trigger a refetch per tick.

## Mutations
- One hook per action in the feature's `api.ts` (`useStartTask(taskId)`, `useCreateRoutine()`,
  `useUpdateRoutine(routineId)`…); task actions several features share are in `lib/taskActions.ts`
  (`useRespond(taskId)`, `useAskSummary(taskId)`, `useStopTask`…).
- `retry: 0` and the error toast with the server message are global (`app/queryClient.ts`;
  `meta: { silent: true }` when the caller shows the error inline); disable the trigger while `isPending`
  and keep the draft on error; success state normally arrives via SSE. Optimistic updates only where latency is felt on
  a phone (approve/deny, toggles) — and then roll back on error.

## Things not to do
- No second store (zustand/redux/context-of-everything) mirroring server state.
- No polling when an SSE event exists for that data.
- No `useEffect(() => fetch(...))` — use `useQuery`.
