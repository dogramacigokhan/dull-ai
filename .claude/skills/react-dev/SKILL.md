---
name: react-dev
description: React web development guide for the Dull app (Vite + React 19 + TypeScript strict, Tailwind v4 CSS-first, shadcn/ui, TanStack Query fed by SSE, React Router 7, Recharts, React Flow, dnd-kit). Use when writing, reviewing, debugging or refactoring any screen, component, hook, data flow, chart or graph in `web/`, or when adding or upgrading a web dependency.
---

# React web dev — Dull

Rules distilled from the maintainer's React working notes, a React Native dev skill and
the React/TanStack docs, fitted to a local, single-user tool. The repo's `CLAUDE.md` (working style,
credentials rule) always applies on top. Goal: a proper, boring, solid React app — not a framework.

## Before you change anything
1. Read the installed version, not memory: `web/node_modules/<pkg>/package.json` and its `.d.ts`.
2. The contract is `shared/types.ts`. A new field or endpoint starts there, then server, then web.
3. The design reference is the React app itself (tokens in `web/src/index.css`, shared components in
   `web/src/components`); `docs/DESIGN.md` maps routes to components and lists the design rules. Copy tokens, spacing and component shapes; don't
   restyle on taste.

## Gates (in this order)
| Command (in `web/`) | Notes |
|---|---|
| `bun run typecheck` | Must pass. |
| `bun run lint` | `--max-warnings 0`. |
| `bun run test` | Vitest (never `bun test`); only where the working style asks for tests. |
| `bun run build` | Before you call it done (never `bun build`). |
Visual changes stop at typecheck + lint. Never add browser/e2e tests for UI; visuals are checked by hand.

## Layout (feature folders, one-way imports)
```
web/src/
  main.tsx, app/        providers, router, AppShell (sidebar ≥1024px, bottom tabs on phones), error boundary
  lib/                  api.ts (fetch wrapper), sse.ts (one EventSource → query cache), queryKeys.ts,
                        format.ts (time/ETA/bytes/cost), usePref.ts (localStorage, try/catch), utils.ts (cn)
  ext/                  the extension seam (docs/EXTENSIONS.md): registry.ts (registerWebExtension), Slot, ExtRow,
                        useExtState, load.ts; import from `@/ext`. extensions/<id>/ = an extension's web part (accounts ships)
  components/ui/        shadcn primitives (generated; edit sparingly)
  components/           shared composites: StatusPill, StepsTracker, NeedsYouCard, EmptyState, Markdown,
                        ResponsivePanel (Sheet ≥1024px / vaul Drawer on phones); charts/ (Sparkline, AreaChartCard)
  features/<name>/      dashboard, system, tasks, new-task, run, messages, routines, projects, tools, settings,
                        prs, builds, more, migrate, task-panel
    index.ts            the feature's public API (routes/components other features may use)
    *Page.tsx           route components (lazy-loaded)
    model.ts            pure logic (reducers, selectors, derivations) — unit-tested when non-trivial
    api.ts              the feature's query/mutation hooks
```
- Features import from `lib/`, `components/` and other features' `index.ts` only — never deep paths.
- Pure logic lives in `model.ts` (no React), so it is testable without rendering.
- One component per file once it exceeds ~150 lines or is reused; small private pieces may share a file.

## Data (details: [references/data-and-live.md](references/data-and-live.md))
- **Server state = TanStack Query, period.** No other global store. `GET /api/state` hydrates the
  cache; the single SSE connection (`lib/sse.ts`) patches it with `setQueryData` per event, and
  refetches everything on reconnect. Components read with `useQuery` + `select`.
- Mutations: `useMutation` hooks in the feature's `api.ts`; disable repeat submits while pending; on
  error keep the user's draft and toast; let SSE deliver the resulting state (no double writes).
- Local UI state stays in components; persisted prefs via `usePref` (localStorage, try/catch).

## React rules (details: [references/react-and-state.md](references/react-and-state.md))
- Derive, don't sync: no `useEffect` that copies props/state into state. Reset with `key`.
- Side effects of a user action go in the event handler, not in an effect watching a flag.
- Discriminated unions for async/variant state; no contradictory boolean triples.
- No `memo`/`useMemo`/`useCallback` by default. Use them where identity matters (React Flow
  `nodes`/`edges`/`nodeTypes`, dnd-kit sensors, Recharts data arrays updated every tick) or after
  profiling.
- Every screen has four states: loading (skeleton), error (inline + retry), empty (next action), content.
- `toSorted`/`toReversed`/`toSpliced` — never mutate state or query data in place.

## UI (details: [references/ui-system.md](references/ui-system.md))
- Tokens only (`bg-card`, `text-muted-foreground`, `border-border`, status via `--green/--amber/--red`).
  No hex/rgb in components, no Tailwind palette classes (`bg-blue-500`).
- shadcn/ui first; compose, don't fork. Icons: lucide-react; icon-only buttons get `aria-label`.
- Mobile first: 390px wide without horizontal scroll, 44px targets, safe-area insets, bottom sheets
  (vaul) on phones, side panels on desktop — via `ResponsivePanel`, never two separate screens.
- Charts: Recharts wrappers in `components/`. Graph canvas: @xyflow/react with custom node types;
  phones get the vertical tree built from the same node components.

## TypeScript
- Strict + `noUncheckedIndexedAccess`. String-literal unions over `enum`; `as const satisfies` for
  lookup tables (status → label/colour/icon). Units in names (`etaMs`, `startedAt`).
- Types come from `@shared/types`; don't redeclare server shapes in web.
- zod only at untrusted boundaries (localStorage, pasted JSON) — server responses are typed by the contract.

## Done means
Typecheck, lint and build pass; tests pass where the working style asks for them; you say what you
could not run. Commit (path-limited if others share the tree) with a plain-English subject.
