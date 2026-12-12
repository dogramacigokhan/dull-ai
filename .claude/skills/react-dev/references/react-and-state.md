# React 19 + state

Adapted from a React Native dev skill for the web. React 19.x, no React Compiler.

## Memoization
- Default: none. Re-renders are cheap at this app's size; premature `useMemo`/`useCallback` hurts
  readability.
- Required where identity is the API: React Flow `nodeTypes`/`edgeTypes` (module-level constants),
  `nodes`/`edges` arrays (derive with `useMemo` from query data so the canvas doesn't reset), dnd-kit
  `useSensors`, Recharts `data` for live charts (append immutably, keep a bounded window).
- Rules of React: render is pure; never mutate props/state/query data; no module-level counters in render.

## React 19 APIs worth using
- `useEffectEvent` — read latest props inside an effect without re-subscribing (e.g. the SSE handler
  needing the current route). Never in a dependency array.
- `use(Context)`, `<Context value>`, `ref` as a prop (no `forwardRef` in new code).
- `useDeferredValue(query)` for list search/filter; `useTransition` for non-urgent heavy updates.

## State
- **Derive, don't sync.** Counts, filtered lists, ETA strings, "needs you" lists: compute in render or
  in a query `select`. Never `useEffect` to copy into state. Reset a subtree with `key={id}`.
- **Draft over server value**: `const [draft, setDraft] = useState<T | undefined>(); const value = draft ?? server;`
  (`undefined` = untouched). Used by the step editor and settings forms.
- Complex local editors keep their logic in a pure reducer in `model.ts` (the step editor's `stepsReducer`;
  its host owns the steps, so it dispatches as `onChange(stepsReducer(steps, action))`); that reducer is the
  thing worth unit-testing (add/remove/move/edit/mark-modified).
- Values the UI doesn't display (timers, in-flight flags, scroll offsets) live in refs.
- Effects: primitive deps, one job per effect, every subscription returns cleanup.
- Model variants as discriminated unions (`{ kind: 'approval' } | { kind: 'question' } | { kind: 'plan' }`),
  and switch exhaustively (`satisfies never` in the default branch).
- Never `.sort()`/`.reverse()`/`.splice()` on state or query data.

## Errors & async
- Never swallow errors the user cares about. `api.ts` throws a typed `ApiError { status, message }`;
  mutations toast it; queries render the inline error state with retry.
- A 401 anywhere routes to the login screen (one place: the query client's global `onError`).
- Don't fix races with `setTimeout`; wait for the explicit signal (SSE event, resolved promise).
- Retry only idempotent reads (TanStack default for queries is fine; mutations `retry: 0`).
- `fetch`: check `response.ok` before parsing; abort superseded requests via the `signal` TanStack passes.
