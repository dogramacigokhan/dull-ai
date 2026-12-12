# UI system

## Tokens and theme
- All colour is CSS custom properties in `web/src/index.css`, copied from the signed-off
  static mock (since retired), mapped into Tailwind v4 with one `@theme inline` block and onto shadcn's semantic
  names. Every token exists in `:root` and in BOTH dark blocks (`prefers-color-scheme` and
  `[data-theme="dark"]`). Adding a token = adding it three times.
- One accent for interactive/current things; `--green/--amber/--red` are verdicts (status), never decoration.
- Status → label/colour/icon lives in ONE table (`components/status.ts`, `as const satisfies`), used by
  pills, graph nodes, list rows and the tab badge alike.
- Numbers, paths, commands, logs: JetBrains Mono, `tabular-nums` for changing figures (ETA, CPU %).

## Responsive patterns
- `AppShell`: sidebar ≥1024px, bottom tab bar below (center "+" = new task). Safe-area insets.
- `ResponsivePanel`: shadcn `Sheet` (right) on desktop, vaul `Drawer` (bottom) on phones — one
  component, one content tree. Used for the dashboard node panel, new-task flow, routine suggestion
  cards, capability forms.
- Lists: rows ≥44px tall, whole row clickable, secondary actions in a `DropdownMenu`.

## Charts (Recharts)
- Wrappers in `components/charts/`: `Sparkline` (no axes), `AreaChartCard` (gradient area, thin
  stroke, quiet `--grid` lines, big current value). `isAnimationActive={false}` for live data.
- Fixed y-domains for percentages (0–100) so live charts don't jump.

## Dashboard graph (@xyflow/react)
- Custom node types: `hub`, `project`, `task`, `agent` — plain components styled like the mock, shared
  with the phone tree (`features/dashboard/tree/`), which renders the same nodes stacked.
- Layout is computed (simple columns/radial by depth) in `features/dashboard/model.ts` — a pure,
  tested function from tasks/projects to positions. No layout engine unless this stops being enough.
- `fitView` on first data only; don't reset the viewport on every SSE tick (stable node ids,
  memoized `nodes`/`edges`).
- Animated edges are CSS; honour `prefers-reduced-motion`.

## Editable step list (dnd-kit)
- `@dnd-kit/sortable` with pointer + keyboard + touch sensors (touch with a small delay so scrolling
  still works). State via the pure reducer in `features/new-task/model.ts`, shared by the routine
  editor.

## Accessibility
- Real buttons/links; labels on icon-only buttons; visible focus; AA contrast in both themes;
  `prefers-reduced-motion` respected (no pulses/flowing edges).
