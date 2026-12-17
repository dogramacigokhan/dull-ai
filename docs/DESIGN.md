# Dull — design bible

The design reference is **the React app itself**: tokens in `web/src/index.css`, components in `web/src/components/`
and `web/src/features/`. A static HTML/CSS mock (v2 + iterations, accepted as the basis for the React build on
2026-11-13) set the look; it was retired on 2026-11-20 (`mock/` deleted; it is in git history). This file maps the
screens and components, and records the owner's design rules and feedback so they are not repeated.

## 1. The design reference
- **The React app is right.** A new screen or component copies the tokens, layouts and component shapes already in
  `web/src` (rules: the `react-dev` skill). The look is checked visually by the owner; screenshots of every route:
  `web/scripts/shots.mjs` (how to run it: its header).
- Names in this file such as `.needs-card` or `.step-lines` are the class names of the retired mock (`mock.css`);
  components and code comments still refer to them, so they stay here as the map from those names to components.
- Mentions below of a mock page (`builds.html`, `nested.html`) or "not in the mock" are history: they say where a
  design was first agreed.
- Data shapes come from `shared/types.ts` (the contract), never from sample data.
- An extension keeps its design notes beside its code: the Claude accounts' routes, screens and UI rule are in
  `server/src/extensions/accounts/docs/DESIGN.md`.

## 2. Screens → routes
| Screen (retired mock page) | React route | Notes |
|---|---|---|
| `dashboard.html` | `/` | Plan usage strip at the top (compact, not the mock's side card). Graph ≥1200px (computers column: This PC + paired machines); below, a Tiles / Graph switch (tiles default, kept per device; the graph scrolls sideways under 75% zoom; 2026-11-15). Needs-you rows (full width, one per line; from 1024px the kind and task in a narrow left column, the ask in the rest; 2026-11-22), compact System rows per computer (full width; 2026-11-15). |
| `dashboard-node.html` (tabs: summary, agents, milestones, activity) | `/?task=<id>`, `/tasks?task=<id>` | Side panel on desktop, sheet on phone; deep-linkable. Tabs Overview (steps tracker + summary) / Agents / Activity; `NeedsTray` on top (2026-11-26); footer Open chat · migrate icon · ⋯ task controls (`TaskControlItems`). |
| `system.html` | `/system` | |
| `tasks.html` | `/tasks` | |
| `task-new.html` | `/new` | Creates a draft task, then goes to the routine step with a view transition (2026-11-22): the form card folds into the pick page's task summary like an accordion and back (`view-transition-name` `new-task-card`, plus `new-task-stepper`, `new-task-bar`, `new-task-routines`; `app-tabbar` stays on top; CSS in `index.css`, none with reduced motion, plain navigation where unsupported). Worktree switch sits before its label. |
| `task-routine.html` (`#suggesting`) | `/tasks/:id/routine` | Same 760px column as `/new` (2026-11-22: no "full-window" jump). Favorites row, group tabs (one line, scrolls sideways), AI pick, compact tiles in one column (steps only on the selected one, opening animated; 2026-11-18 / 11-22), start bar. |
| `task-routine-edit.html` | same route, popup open | Step editor popup ("this task only"). |
| `task-custom.html` | same route, popup open | "Custom routine" = the library's `RoutineFormPanel` (all fields, "Save and use"), saved at once and picked (2026-11-22). The custom popup only edits the AI's new routine (or an old custom copy). |
| `run.html` (`#needs-question`, `#needs-plan`) | `/messages/task:<id>` | The task chat (`features/run/TaskChat`, 2026-11-26): the run screen in Messages, list beside it on desktop. `/tasks/:id` redirects there (`TaskRedirect`, query kept). |
| `messages.html` (`#compose`) | `/messages` | Two panes on desktop; list on phone. New-message sheet. Desktop list pane compact (2026-11-30, d-0097): 320px, one-line header (title, awake / unread, New message icon), 36px search, `Chip dense` project filters, 56px rows (36px icon; sub-agents 44px). |
| `messages-thread.html` (`#brief`) | `/messages/:agentId` | Thread (Dull agent, sub-agents; a coordinator id renders the task chat); brief sheet. |
| `routines.html` | `/routines` | Favorites row above the group filters, compact cards (2026-11-18). |
| `routine-detail.html` (`#edit-steps`) | `/routines/:id` | |
| `projects.html` (`#add-project`) | `/projects` | |
| `tools.html` | `/tools` | Capabilities + credentials guard. |
| `settings.html` | `/settings` | Groups; `#g-<id>` scrolls to one (e.g. `#g-machines`). |
| `more.html` | `/more` | Phone only (PRs section on top when a task has an open PR, then Routines, Projects, Tools, Builds, Schedules, System, Settings). |
| `nested.html` (2026-11-14) | — | Gallery of the nested-routine + script-step surfaces (dashboard node/tree, task row, run tracker, script sheet, tiles, library, detail, step editor); approved by the owner. |
| `builds.html` (2026-11-18; approved by the owner) | `/builds` | Library › Builds (sidebar after Tools; More on phones). Per project: a launcher per build routine, generated from its params, beside its builds list (newest first; branch "@ <commit>" once the build printed it). PRODUCT §18. |
| (no mock; 2026-12-11, d-0158) | `/schedules` | Library › Schedules (sidebar after Builds; More on phones, "N on"). Scheduled jobs by project (projects by name): a card per job, the editor in a panel; `?job=<id>` (a task's "Scheduled" tag) scrolls to that card and outlines it. PRODUCT §44. |

Shell: desktop sidebar (New task, Dashboard, Tasks, Messages | PRs (only when a task has an open PR; 2026-11-22) |
Library: Routines, Projects, Tools, Builds, Schedules | This PC: System, Settings; mini meters at the bottom).
**Collapsible** (owner, 2026-11-30, d-0097): the toggle beside the live dot
(`PanelLeftClose` / `PanelLeftOpen`) folds it to a 72px icon rail (`--sidebar-w-collapsed`; kept per device,
`shell.sidebar-collapsed`): brand mark with the live dot on its corner, the toggle, New task as an icon button, 40px nav
icons with number bubbles (amber needs-you, accent unread), hairlines for the group labels, PRs as one icon + count
opening a popover with the PR list, and mini usage rows (label + %, thin meter; full name and pace hint in the title) +
the theme button (`app/SidebarFoot.tsx`). Phone: **floating glass tab bar on every page**:
Dashboard · Tasks · (+ New task) · Messages · More. Sheets open above the tab bar.

## 3. Tokens (`web/src/index.css` §1; lifted 1:1 from the retired `mock.css` §1)
- Type: Inter + JetBrains Mono (self-host via @fontsource). Sizes `--text-2xs…--text-title` (body 15px on
  phone, 14px ≥1024; titles 30/32px). Numbers, times, paths, commands: mono, tabular.
- Space `--space-1…9` (8pt rhythm), radii `--radius-xs…2xl/full`, layout `--gutter`, `--sidebar-w`,
  `--rail-w`, `--tabbar-h`, `--dock`, `--target: 44px`, motion `--ease`, `--dur-1..3`.
- Colour (light in `:root`, dark in `@media (prefers-color-scheme: dark)` AND `[data-theme="dark"]`):
  surfaces `--bg --bg-2 --surface --raised --pop --fill --fill-2 --bubble --glass --scrim --hairline`;
  ink `--ink --ink-2 --ink-3 --ink-4`; `--primary/--on-primary` (**primary buttons are neutral**: black in
  light, white in dark); `--accent` (+ `-ink -soft -glow`, presets Iris default / Azure / Orchid via
  `[data-accent]`); verdicts `--green --amber --red` (+ `-ink`), `--on-amber`; charts `--chart-1/2`,
  `--chart-grid`; shadows `--shadow-sm/md/lg`; atmosphere `--atmos-1/2`, `--grid-dot`.
- Map into Tailwind v4 with one `@theme inline` block and onto shadcn's semantic names.

## 4. Rules the owner set (do not regress)
1. **Modern, not boxes**: tone + spacing + soft elevation instead of 1px borders; **one level of
   containment**; large radii on surfaces, pill controls; nothing overlaps or touches by accident.
   (v1 was rejected: "nowhere close to a modern service… basic squares where everything overlaps".)
2. **Compact yet crystal clear, never cryptic**: no fluff or essays; labels over sentences; numbers over
   words; details behind a tap; explanations behind an (i) tip. (v1 run page: "a mess… essays".)
3. **One accent**, only for live work, the current step and selection. Verdict colours only for status.
4. **Attention = a solid exclamation mark** (`.attn`, lucide `circle-alert`, amber), never a soft dot.
   Counts on tab/sidebar badges stay numbers.
5. **Times**: an ETA reads **"Done: 14:40"** (+ "in 18m" where there is room); finished "Finished: 14:04";
   failed "Failed: Mon 16:20". No timer icon.
6. **Steps as colour-coded lines** (`.step-lines`) wherever ongoing work appears (graph nodes, tree, task
   rows, node panel): done = green check, current = accent, waiting on owner = amber `!`, pending = muted,
   failed = red, diverted/added = git-branch marker. Review/finished tasks show a one-line summary instead;
   failed tasks keep the lines.
7. **Bottom tabs always visible on phone**, including run, thread and new-task pages. One exception (owner,
   2026-11-15): while the on-screen keyboard is open (`<html data-keyboard>`, the `keyboard:` variant) the tab bar hides
   and the chat docks drop its room to a small gap.
8. **Routine tiles are compact** (owner, 2026-11-18: "very hard to see them all and choose one"): no when-to-use, a header
   row + one meta line (+ the one-line why); **the selected tile shows its steps inside** (tap one to edit it for this
   task); no match %; AI pick = sparkle badge + one-line why.
9. Phone 390px first: no horizontal scroll, 44px targets, safe areas; `prefers-reduced-motion` stops
   flowing edges and pulses; AA contrast in both themes.
10. **iPhone home-screen app** (2026-11-13, PRODUCT §9): status bar style `default` (opaque, `theme-color` = the
   theme's `--bg`, kept in step with a forced theme by `useAppearance`), never `black-translucent` (white text on
   the light theme). Safe areas only through `--safe-t/-b/-l/-r` (the shell pads left/right, the tab bar, docks and
   sheets add the bottom); in standalone mode the shell doesn't rubber-band. Every pushed screen has an in-app back
   link (no browser back button there); the tab bar is the way back to tab roots and the More pages.

## 5. Components (retired mock class → React component)
Primitives: `.btn` (+`-primary -accent -ghost -danger -sm -lg -block`) → `Button`; `.icon-btn` →
`IconButton` (aria-label required); `.pill` → `StatusPill` (uses one status table); `.attn` →
`AttentionMark`; `.chip`/`.chip-row` → `Chip`; `.seg` → `Segmented`; `.tabs`/`.sheet-tabs` → `Tabs`;
`.switch` → `Switch`; `.input .textarea .select .search .field` → form controls; `.menu*` →
`DropdownMenu`; `.toast` → sonner; `.avatar*` → `AgentAvatar`; `.icon-chip*` → `IconChip`; `.ring` →
`ProgressRing`; `.meter` → `Meter`; `.eta` → `Eta`; `.skel` → `Skeleton`; `.empty` → `EmptyState`;
`.info-tip` → `InfoTip`; `.kv .facts .stat*` → `Facts`/`Stat`.
Overlays: `.sheet` (+`-tall`, `.scrim`) → `ResponsivePanel` (vaul drawer on phone above the tab bar, held in the
visual viewport so it stays above the keyboard, vaul's `repositionInputs` off; centred modal or right side panel on
desktop). Long content scrolls in the sheet's middle; a `Textarea` stops growing at 45% of the visible screen.
Domain:
| Mock class | Component | Used in |
|---|---|---|
| `.needs-card` (`.needs-*`) | `NeedsYouCard` (approval (`ApprovalBody`: title, then a command approval's `approval` in `CommandApproval` (`components/`, plain text, commands first), else the command line; 2026-12-02) / question (`components/question/`) / plan / review / paused variants); `NeedsBody tray` in the shared docked `NeedsTray` (`components/`; its parts `useTrayState`, `TrayShell`, `TrayAnnounce` also make the Dull agent's `DullTray`, `features/messages/`) | dashboard; run, thread (docked tray) |
| `.graph .gnode-* .edge` | `LiveGraph` (@xyflow/react custom nodes: hub, machine, project, task, agent, fleet (`FleetNode`, 240×68: an integration job, 2026-11-23)) | dashboard ≥1200; <1200 when Graph is picked |
| (no mock; 2026-11-23, generic 2026-12-02) | `IntegrationIcon` (`components/`: the integration's icon from `GET /api/integrations/:id/icon` when `hasIcon`, else a lucide `Plug` on a tinted tile; sized like `AgentAvatar` sm 22 / md 28 with its gap ring, lg 30 = a settings row; `live` = the working agent's breathing ring) | graph fleet nodes, tree task rows, `IntegrationBlock`, Settings › Integrations |
| `.tree*` | `LiveTree` | dashboard <1200 (Tiles, the default) |
| (no mock; 2026-11-22) | `PrList` (`features/prs/`: one line per PR, draft/open mark, title without leading `[tags]`, then a narrow column: `ReviewMark` (14px) with `i/n` (10px) under it in a stack; groups by task (`prGroups` on `prStacks` in `model.ts`, 2026-11-26), each a `role=group` tray (`bg-fill`, hairline ring, 2px padding; sidebar: `my-1` apart, list: inset in its own row between the hairlines) headed by `TaskRef` (11px), the title truncated and `TaskChatButton` (sidebar 28px line, 24px button; list 44px targets); stacks first, bottom first, a 1.5px rail through the state marks; fine pointer = the row is the PR link + a HoverCard with `PrDetails` (no open delay, one open at a time, the gap is the card's transparent padding), touch = a button opening `ResponsivePanel`), `PrDetails` (title link led by a muted `#number`, meta, `JiraTickets` banners (keys from the title, `jiraKeys` in `model.ts`; accent-tinted full-width rows, `Ticket` chip, "Open in Jira"; without Settings.jiraUrl "Set Jira site" → `/settings#g-jira`), review per reviewer, linked tasks → the task chat), `PrRefresh` (small icon button beside the "PRs" heading, `?fresh=1`) | sidebar PRs group, More page (PRODUCT §21) |
| `.stat-tile .spark .usage` | `SystemRows` (one row per computer; was SystemTiles), `Sparkline`, `PlanUsage` | dashboard |
| (no mock; macOS menu bar) | `Battery` (`components/`: a 1.7em × 0.85em SVG battery, bolt when charging, plug on power, amber ≤ 20% / red ≤ 10% on battery; `text="percent"` adds the %, `text="line"` writes `lib/machines batteryLine`; not tappable since 2026-11-19 (the time estimate was unreliable), so inside links a tap follows the link) | dashboard machines chip, graph machine node, System rows (idle line + working header), Settings › Machines |
| `.tracker*` | `StepsTracker` | run, node panel |
| `.step-lines` | `StepLines` | graph nodes, tree, task rows, node panel |
| `.now` `.feed*` | `NowRow`, `RunFeed` (+ row types msg/tool/milestone/subagent/guard/suggest/user), `LiveRow` | run |
| `.composer*` | `Composer` (in the chat screen's dock; no quick replies since 2026-11-30, d-0097; Enter sends on desktop, adds a line on touch, `draftKey` keeps the draft per chat; paperclip, paste and drop attach files, d-0096) | run, thread, new message |
| (no mock) | `AttachmentTray` (pending files: thumbnail or icon chip, remove, spinner, failed + Retry), `AttachmentList` (sent files: photo grid ≤ 272px, file chips that open or download) in `components/attachments/` | composer, new task, bubbles, task description |
| `.topbar` `.thread` (layout) | `ChatScreen` (`components/chat/`: header, one scroller, dock, desktop aside overlay) | run, thread |
| `.inbox* .conv*` | `ConversationList` | messages |
| `.thread* .msg*` `.brief-sec` | `Thread`, `BriefSheet` | messages |
| `.pick-tabs .rtile* .ai-*` | `GroupTabs`, `RoutineTile` (compact), `FavoritesRow`, `FavoriteButton` | pick a routine |
| `.step-editor .step-row .step-insert .insert-btn .step-detail .step-flags` | `StepEditor`: Text mode (default, `StepText`) · List mode (dnd-kit) | task popup, routine detail, new routine |
| `.model-chip .actionbar` | `StartBar` | pick a routine |
| `.task-row .task-*` | `TaskRow` | tasks |
| `.chart* .heat .dtable*` | `AreaChartCard` (Recharts), `CoreHeatStrip`, `ProcessTable` | system |
| `.routine-card* .timeline* .diff* .suggest-card` | `RoutineCard` (compact), `FavoritesRow`, `FavoriteButton`, `Versions` (in `RoutineAbout`), `Diff`, `SuggestionCard` | routines |
| `.project-card .cap* .guard-* .path-*` | `ProjectCard`, `CapabilityRow`, `GuardPanel` | projects, tools |
| `.setting* .settings-*` | `Group`, `SettingRow` (both in `SettingRow.tsx`) | settings |

**Where they live (W1, 2026-11-13)** — `web/src/components/`: `Button` = `ui/button.tsx` (shadcn file restyled:
variants default/primary/accent/ghost/danger, sizes sm/lg; `.icon-btn` = `<Button size="icon" | "icon-sm">`, no separate
IconButton), `StatusPill`, `StatusDot` (`.dot`), `AttentionMark`, `status.ts` (the one status table + step states +
`usageTone`), `Segmented`, `IconChip`, `Meter`, `Eta`, `EmptyState`, `Card` (`.card`, `flush`), `List`/`Row`
(`.list .row`), `PageHeader`/`Page` (`.page .page-header`), `ui/skeleton.tsx` (`.skel`), `StepLines`,
`StepsTracker` (+ `steps.ts`: `taskStepLines`/`routineStepLines`), `ResponsivePanel`, `Composer`,
`charts/Sparkline`, `charts/AreaChartCard`. Shell (`.sidebar .tabbar .brand`): `web/src/app/`. Not built yet:
`Chip`, `Tabs` styling, `Switch` styling, `InfoTip`, `AgentAvatar`, `ProgressRing`, `Facts`/`Stat` and the domain
components (their batches add them; shared ones go to `components/`).

**W5 (2026-11-13)** — `components/`: `Field` + `NativeSelect` (`Field.tsx`; `.field`, `.select`, `.select-pill` =
`pill`), `ui/input` / `ui/textarea` / `ui/switch` restyled to `.input` / `.textarea` / `.switch`, `ui/dropdown-menu` =
`.menu-pop` / `.menu-item` (z-70), `Tag` (`.tag`), `Chip` + `ChipRow` (`.chip`, `.chip-row`), `InfoTip` (`.info` +
`.info-tip`, a popover), `Section` (`.section`, `.section-head`, `.count`), `PageHeader stack` (`.page-header-stack`),
`step-editor/` (`StepEditor`, `StepRow`: `.step-editor .step-row .step-insert .insert-btn .insert-field .step-detail
.step-flags .step-add-end`, undo toast inline). Features: `routines/` (`RoutineCard`, `Diff`, `SuggestionCard` +
`SuggestCard` shell, `OptimizerSection`, RoutineStepList (`.tracker-plain` with flags; now `RoutineStepTree`, edited in `RoutineSteps.tsx`), `Versions` (`.timeline`),
`RoutineFormPanel`), `projects/` (`ProjectCard`, `ProjectFacts` = `.facts`, add/edit panels; edit's "Pull updates" select and the card's quiet pull line come from `lib/pull.ts`, shared with Settings › About, 2026-11-22), `tools/` (`GuardHero`,
`CapabilityRow` = `.cap`, `ProtectedCard` = `.protect .path-*`, `CapabilityPanel`), `settings/` (`Group` +
`SettingRow` = `.group .setting .setting-stack`). Still not built: `Tabs` styling, `.num-stepper`.

**W2 (2026-11-13)** — `components/AgentAvatar.tsx` (`.avatar*`, icon by role / sub-agent type). Dashboard
(`features/dashboard/`): `NeedsYouCard` (moved to `components/` in W3), `LiveGraph` + `GraphNodes` (hub, project, task,
agent nodes; `graph.css` = `.edge*`), `LiveTree`, `TaskPanel` (node panel; since 2026-11-16 in `features/task-panel/`
with `TaskChatButton` and `useTaskParam`; since 2026-11-23 one lazy `TaskPanelHost` in AppShell serves `?task=` on every
page but /new), SystemTiles (`.stat-tile`; now `SystemRows`),
`PlanUsage` (`.usage`), `ProgressRing` (`.ring`) and `TaskTime` (both moved to `components/` in W3; ETA or
"Finished:" line). System (`features/system/`): `CoreHeatStrip` (`.heat`), `ProcessTable` (`.dtable`); charts are
`components/charts/AreaChartCard`. The KPI strip's `.stat` is a local `Kpi` in `SystemPage`.

**W4 (2026-11-13)** — `components/Markdown.tsx` (agent text: `code.inline`, code blocks, links). Messages
(`features/messages/`): `MessagesPage` (`.inbox`, `.main-flush` via negative margins), `ConversationList`
(`.inbox-list .inbox-group .inbox-group-head .inbox-sub`, collapsible Sub-agents), `ConvRow` (`.conv .conv-sm
.conv-pinned .conv-icon .conv-unread`: `ConvIcon`, `ConvText`, `ConvLink`; a cut-off name shows whole on mouse hover, one line in place, spilling over the row in a fixed overlay; owner, 2026-11-25), `Thread` (`.thread .topbar
.thread-head .thread-foot`), `ThreadRows` (`.feed-day .msg-user .msg .msg-sys`), `BriefSheet` (`.brief-sec`),
`NewMessageSheet` (`#compose`; `.conv[role=radio]` = Radix RadioGroup items). Search (2026-11-25; not in the mock): a round search `Input` on top of `ConversationList`, name matches in the usual groups, then "In messages" `HitLink` rows (`ConvRow.tsx`: small bare icon, name, time, a two-line snippet with `Highlight` marks in `bg-accent-soft`); `Thread` takes `?seq=` and outlines that row. Not built: the mock's `.msg-links`
cards (agent text is markdown). The "Asleep since" row came in W6 (`AsleepRow` in `ThreadRows.tsx`, `.msg-sys` with
the moon icon, from `AgentInfo.statusSince`).

**W3 (2026-11-13)** — shared now: `components/NeedsYouCard.tsx` (`.needs-card`; the dashboard's card, then also
the run page's pinned card), `components/ProgressRing.tsx` (`.ring`), `components/TaskTime.tsx`, `components/labels.ts`
(`PROJECT_ICON`, `REQUEST_KIND`); `lib/tasks.ts` (`needsItems`, `stepProgress`, `summaryLine`, `planLines` …),
`lib/taskActions.ts` (respond / complete / ask summary / stop). Tasks (`features/tasks/`): `TaskRow` (`.task-row
.task-*`), `TasksPage` (`.task-toolbar`, groups). New task (`features/new-task/`): `Flow.tsx` (`Stepper` = `.stepper`,
`BackLink` = `.back-link`, `ActionBar` = `.actionbar`), `RoutineTile` (`.rtile*`, `CustomTile` = `.rtile-custom`,
`SkeletonTile` = `.rtile.is-skeleton`), `StartBar` (`.model-chip` + menu), `RoutinePanels` (`EditRoutinePanel`,
`CustomRoutinePanel`), the category tabs inline in `PickRoutinePage` (`.pick-tabs .ai-note`). Run (`features/run/`):
RunPage (`.topbar`, `.run-steps-head .segbar`, `NowRow` = `.now`; now `TaskChat` with `TaskHeader` and `StepsStrip`), `RunFeed` (`.feed*` row types), `RunRail`
(`.rail .agent-row .bullets`).

**W6 (2026-11-13)** — moved/added: plan-usage rows `lib/usage.ts` (was `features/dashboard/usage.ts`; the sidebar,
Settings and `PlanUsage` read it), `lib/capabilities.ts` (`commandName` "asc" / `shortVersion` "6.6.1" for capability
chips, rows and the guard tip; full path + version in the Tools row's details), a "default" `Tag` on the project's
default routine tile in pick a routine, `AsleepRow` (above). components/PlaceholderPage is gone. The mock's per-step
"~6m" estimate is not built (no contract field).

**C1 (2026-11-13; not in the mock)** — `components/ContextChip.tsx`: a `Tag`-sized "31%" chip (neutral; amber near the
reset threshold or at 80% of the window, red at 95%) whose tap opens an `InfoTip`-style popover ("Context · 312k / 1M
tokens · approx · updated 14:02" + "Fresh session at 400k"); safe inside links (stops the click). Placed on the
dashboard Agents tab, graph task nodes (foot, beside the status pill), tree task rows (beside the avatars), the Run
rail, Messages list rows (beside the time) and the thread head. Values: `lib/context.ts`. `features/messages`
`PeerRow` (exported, also in the run feed): an agent-to-agent message, left-aligned fill card with an accent left edge,
"↙ From / ↗ To <agent>" linking to its thread, "· asks for a reply". Reset / handoff system rows use a refresh icon with
a bold lead ("Context reset · …"). Settings: a "Context" group (three pill selects) after Concurrency.

**Nested + scripted routines (2026-11-14; mock `nested.html`, PRODUCT §14)** — `components/StepKind.tsx` (script badge,
"5 steps · 2 scripted · 1 nested" line, nested-steps list), `components/ScriptSheet.tsx` (command, shell · folder · timeout,
last run, output tail; from feed rows and tracker rows), `StepLines` (top-level lines; nested = `Layers` + done/total,
script = terminal glyph), `StepsTracker` (tree: nested group rows collapsible, open while holding the current step;
script rows "exit 0 · 12s"; fallback line), `step-editor/StepDetail.tsx` (kind segmented Agent | Script | Routine; the
Routine kind only with the `nesting` prop = routine detail), `features/routines/RoutineStepTree.tsx` (detail tree,
commands, Open, Used in), `AgentChanges.tsx` (library "Recent changes" strip), Versions marks agent/optimizer versions
(sparkle) with Restore; `features/settings/RoutineReviewSection.tsx`. Icons: nested `Layers`, script `SquareTerminal`,
fallback `CornerDownRight`.

**Tags + review stats (2026-11-14; not in the mock)** — `components/TagInput.tsx` (field-toned box: chips with ×, inline
input adds on Enter / comma / blur through `normalizeTags`, Backspace removes the last, stops at `MAX_TAGS`);
`TagChips` in `components/Tag.tsx` (first 3 tags + "+N", rest in its tooltip) on `RoutineCard` (after the category),
library `RoutineTile`s (under when to use; the old `tags` prop is now `badges`) and `CapabilityRow`. Routine detail
"When to use" card: Tags row saved at once (no version); new routine + capability forms have a Tags field. Settings →
Routine review → Stats opens `features/settings/ReviewStatsPanel.tsx` (wide `ResponsivePanel`: KPI tiles on the fill
tone, By model rows, Runs list 30 at a time; numbers from `reviewStats.ts`; no chart).

**Machines (2026-11-14; not in the mock; `docs/MACHINES.md`)** — `components/MachineBadge.tsx` (a `Tag`: Laptop + machine
name, amber while the machine can't take tasks; Monitor + This PC) for tasks that run off this PC on task rows, the
dashboard tree's task rows, the node panel and the Run header (the graph's task node prefixes its foot with Laptop + name
instead), and on project cards one per computer the project has a folder on, beside that folder (2026-11-15). `features/settings/MachinesSection.tsx` (Settings › Machines, `#g-machines`: This PC row, then per
paired machine status dot + "Offline · last seen 5m ago", OS · runner version + Update available/needed tag, roots in
mono, ⋯ menu Rename (inline field) / Pair again / Revoke… / Remove… (two taps; the menu stays open for the second; Remove
disabled with its reason)) + `PairPanel.tsx` (title + `HelpButton` pair-computer; a new pairing in 2 steps: 1 install
= `Segmented` macOS / Linux / Windows (preselected from the browser's OS), Server address `Input` + `Chip`s of the
server's other addresses (red hint when unusable, amber for localhost), a `Switch` "already runs a runner for another
Dull server" + name → profile, then the install `CommandLine`; 2 pair = `CommandLine` + the code large in mono with a
countdown, New code once expired, a waiting line. A re-pair shows only the pair step. "Paired ✓ <name>", then the
service `CommandLine` for a new pairing; commands from `lib/setup.ts`, 2026-12-02). `features/dashboard/MachinesChip.tsx` (header meta line: "● Mac · Online", amber "· Update
needed", links to Settings › Machines). `features/new-task/MachineHint.tsx` (`MachineSuffix` "· Mac" on chips of projects with no
PC folder, `MachineSwitch` "Runs on [This PC | Mac]" (Segmented) when the project has folders on several computers, else
"Runs on Mac", `MachineHint` amber "Mac is offline: the task will wait for it"). Project forms: "Folder on This PC" (+
Inspect) and a `MachineFolderField` "Folder on <machine>" per paired machine with a one-tap fill button + `folderHint`
(roots; red/amber when the path won't work there). Tools: `MachineTag` per machine on CLI rows. A queued
task waiting for its machine reads "Waiting for Mac" (row note, tree sub line, status pill).

**Dashboard per computer (2026-11-15; not in the mock; PRODUCT §4)** — `features/dashboard/ComputerNodes.tsx`: `HubNode`
(moved from `GraphNodes`; counts this PC's agents + the Dull agent and queue; handles "right" → projects, "bottom" →
machines) and `MachineNode` (same 200 × 186 box: Laptop chip + name + status dot, CPU/RAM rings from a fresh
`MachineSample` (≤ 20 s) while it works, else one line in a 60px slot, agents · queued, uptime; links to Settings ›
Machines), stacked under the hub with a vertical PC → machine edge. `GraphNodes` keeps project (active only, no idle
look any more), task and agent nodes and exports `NODE`/`LINK`. `LiveTree` project rows: `MachineBadge`s of the
computers working on it once one is paired. `SystemRows.tsx` replaces SystemTiles (deleted): per computer one
`bg-surface shadow-md rounded-lg` row (the `.stat-tile` tone, no inner boxes); from 1280px a 200px header (icon chip,
name + "up 3d 4h", "N agents · c coord · s sub") beside the cells, each cell "label | sub" over "value | 20px
sparkline"; below 1280px the header line over the cells (3 per row on phones, one row of `--cols` from 700px), each cell
stacked label / value / sub / sparkline. Cells line up across rows: `--cols` = the PC's cell count, GPU last.

**Question form (2026-11-15, PRODUCT §16)** — replaces the mock's `#needs-question` chips. `components/question/`:
`QuestionRequest` (the host owns the draft per request id in localStorage (`useQuestionDraft`); open question, reply
toggle; dashboard card and run tray alike: `QuestionRows` + Answer → `ResponsivePanel` with Send in its footer; the run
page's inline form is gone since the chat screens, 2026-11-15), `QuestionForm` (context clamped to 3 lines + More;
accordion rows: numbered ring → green check, header `Tag`, first line → current answer on the right; one open at a
time; a single question has no accordion), `QuestionBody` (full markdown question, option rows `bg-fill` with radio /
checkbox mark, label + accent "Recommended" tag + description in full, picked = `accent-soft` + accent ring; "Other…"
textarea; text / number kinds; picked preview as monospace text; "Add a note"), `QuestionFooter` ("Reply in your own
words", Send "· n of N"). Pure logic in `model.ts` (tested). Task rows: several questions read as their headers.
Related tasks' questions (2026-11-26, `PendingRequest.related`, `RelatedQuestions.tsx`): the card and tray get one
13px ink-3 line above the rows (`RelatedLine`: "d-0073 asked this too · answered: X" / "· still open", "+N more"; only
the status truncates); the form lists them under the context (`RelatedQuestions`: per task a quote-style block with a
2px `ink-4` left rule: ref + title, "Shares #123 · branch", "asked:" / "answered:" or "still open", "your reply:").
Both read `useLiveRelated`: an open entry whose card is gone (task deleted, stopped or finished) drops out; answered ones stay.

**Question history (2026-11-22)**: `QuestionRecordRow` (`components/question/`) is one line per question at its ask in
`RunFeed` (script-row look) and `ThreadRows` (`pill`, `.msg-sys` look), hidden while in `task.pending`, replacing the quiet
"You answered" row; a tap opens the read-only `QuestionRecordSheet` (read-only `Option` rows). Pure logic: `history.ts`.

**Paused (2026-11-15; not in the mock; TaskStatus "paused")** — `status.ts` row "Paused" (neutral, lucide `pause`) +
`taskLabel` ("Waiting for restart" while `pausedFor` is "restart", "Paused by you" while "owner"); `TaskStatusPill` (`StatusPill.tsx`) is every task
pill (graph node, node panel, run header, recent runs). `TaskTime` reads "Paused: 13:58" (last change, never the old
ETA). Dashboard: Live section (idle tone, neutral ring with real step progress), header "n paused" when > 0; Tasks: a
"Paused" group after Queued (pause mark), note "Waiting for restart · <summary>" / "Paused by you · <summary>" /
"Waiting for your instructions · <summary>"; Mark done is a ⋯ menu item, never a CTA. **Plain pause (2026-11-16, owner: "a Paused state with
no CTAs")** = paused, no `pausedFor`, nothing pending (`lib/tasks isPlainPause`; a restart pause stays out of Needs you):
NeedsItem kind "paused", after bare waits, before reviews. Needs-you card / run tray: neutral tone (`data-tone=neutral`
on the needs surface, `IconChip` pause), head "Paused · waiting for instructions" (card: no time, wraps to 2 lines in
the 4-column grid), the summary line, ONE button "Open chat" (default variant, `MessageCircle`) → the task
chat. The task chat has no tray card for it: its feed ends with `PausedRow` (`messages/ThreadRows.tsx`): a divider
line (hairlines both sides, 12px ink-3, bold "Paused") "Paused · waiting for instructions to continue" and under it a
small default button `Send "Continue"` (lucide `Send`; title 'Sends the message "Continue" to the coordinator') that
sends exactly "Continue" through the thread's send path, disabled while sending; also under an empty thread. The
owner's Pause (`pausedFor` "owner", d-0133) ends the task chat the same way, its line reading "Paused by you"
(`PausedRow` `text`); it isn't a plain pause, so no Needs-you card.

**Task controls (2026-12-06, d-0133; owner: "controls like pause, stop, restart, mark as done… perform immediately as an
executive action")** — one item list for the task panel footer's ⋯ (shown whenever the task has any control) and the run
header's ⋯ (after Copy link and the migrate items). Rules: `lib/taskControls.ts` `taskControls(task)` (pure, tested):
running / waiting Pause, Stop; queued Remove from queue; paused Resume (not for a restart pause), Mark done, Stop,
Delete; review Mark done, Delete; failed Retry, Mark done, Delete; stopped Resume, Mark done, Move to draft (not builds),
Delete; done Delete; Pause / Resume / Retry never on a build no agent touched. `lib/useTaskControls.ts` (the host calls
it, so mutations outlive the menu; `onOpenChange` resets Delete's first tap) + `components/TaskControlItems.tsx` (the
`DropdownMenuItem`s): Pause (`Pause`, "Stops now. Resume carries on.", POST /pause), Resume / Retry (`Play` /
`RotateCcw`, "Sends “Continue” to the coordinator."), Mark done (`ListChecks`), Move to draft (`PencilLine`, opens the
draft's routine pick), then after a separator in red: Stop (`Square`, "Ends the run and its session.": a hard stop; no
separate Force stop), Remove from queue (`Square`, soft stop), Delete (`Trash2`, "Tap again to delete" in place; the run
page then goes to /tasks). Sub-lines text-xs ink-3, always shown; every item off while one is on its way. No model calls.

**Delete a draft (2026-12-06, d-0133)** — `new-task/DeleteDraftButton.tsx` on Describe (once the draft is saved) and
Pick a routine: a `danger` sm button "Delete task" (`Trash2`), `self-start` (never full width), bottom left under the
content, above the `ActionBar` (far from Start). It opens a `ResponsivePanel` "Delete this task?" / "It's deleted for
good, with its attachments." with Cancel · Delete (danger); a confirmed delete holds the describe form's auto-save first
(`useDraftSave` `hold` / `release`), then leaves for the page's Close target (Describe) or /tasks (Pick), replacing the
history entry.

**Chat screens (2026-11-15; owner: "flaky… layout broken on scrolling / text editor focus… the bottom bar scrolls with
the content… barely usable")** — the task chat and the message threads share `components/chat/ChatScreen.tsx`: `header`
(flex-none, plain tokens + hairline, no blur), an optional `strip` (run: the steps strip), ONE scroller (`overscroll-behavior: contain`, conversation centred at 760px, oldest → newest, short ones sit at the bottom), a `dock` (run: `NeedsTray` +
`Composer`; thread: `NeedsTray` (sub-agent: its own requests) or `DullTray` (the Dull agent: its command cards) +
`Composer`; the composer keeps its glass pill) and, desktop only, an `aside` overlay (2026-11-30, d-0097; task chat:
`RunRail` titled "Agents and summary"): shown while `asideOpen`, a `bg-bg` panel with `shadow-lg` floating 8px inside
the conversation's right side between header and dock (both stay usable), own scroll, X and Esc call `onAsideClose`
and refocus the toggle (`aria-controls={asideId}`); "Jump to latest" moves left of it. Compact desktop chrome: header
`lg:py-2`, dock `lg:pb-3`.
Phone: a fixed screen sized to the visual viewport; the dock leaves the tab bar's room (`--dock`),
8px while the keyboard is open (tab bar hidden). Desktop: the main column at full height (route `handle.flush`), nothing
scrolls the window. A round "Jump to latest" button (arrow-down, accent count of new rows) floats above the dock when
scrolled away. Task chat desktop (2026-11-30, d-0097; owner: "I get like 50% of the whole height … to see the chat"):
TWO header rows: ref + title (15px) with the project · machine · worktree · routine line beside it (12.5px, truncates
first), Brief / ⋯ / `AgentsToggle` (28px; `Bot`, accent count of working agents, amber `!` when one needs you, pressed
while open; `run.agents-open` per device, closed by default); then the chips and `StepsPeek` (the steps bar, 28px,
fills up to 380px, wraps under the chips when < 200px is left) opening a Popover (~480px, max 70vh) with Collapse
finished / Refresh steps / the tracker. Phones keep the layout below. The bar's number is the step at work
(`stepPosition`: done + 1 while a step is active, waiting or failed), rings and rows keep done counts. Task chat
(`TaskChat`, `TaskHeader`, `StepsStrip`; 2026-11-26): header (back below lg: the previous page, else /messages;
title, project · routine, `BriefButton` (icon-only on phones), ⋯ menu: Copy link, Migrate, the task controls; status pill +
time + permission chip + context chip on one line
that scrolls sideways on phones, hidden while typing), steps strip (segmented bar, "3/5 · current
step", chevron → `StepsTracker` in a card, max 40% of the screen, open state per device, the Refresh steps button
right-aligned as its first row), conversation (feed, opened
by the task description as the owner's bubble: `components/TaskBubble.tsx`, also first in the
coordinator's thread under its day row; the task panel shows it on top as `components/TaskDescription.tsx` at 4 lines;
`LiveRow` = the streaming text as plain tail lines; `NowRow` last with three accent dots). Message bubbles (2026-11-28,
d-0088; `components/chat/bubble.ts`): the owner's messages and the task description in `TaskBubble` (bg-bubble, right),
the coordinator's in `AGENT_BUBBLE` (surface + shadow-sm, corner shape mirrored, avatar outside on the left, shrinks to
short text; the live row streams in the same bubble), both clamped to six lines (`MESSAGE_CLAMP`) with a measured "See
more" (`ClampedMarkdown`); agents' messages in Messages threads use `AGENT_BUBBLE` too, unclamped. Activity fold
(2026-11-28, d-0081, thinner in d-0088; `foldActivity` in `features/run/model.ts`, `ActivityRow`): the task, the owner's
and the coordinator's messages, questions, suggestions and day rows stay top-level; every other run of rows between
them, a single row too, folds into one closed thin line (32px, 12.5px ink-3, plain Layers icon in the 28px column,
"**Activity** · 4m · 12 tool calls · 2 sub-agents · 1 milestone · 1 script · 3 agent messages · 1 failed", nonzero
parts only, "N updates" when none, last row's time in ink-4), its rows unchanged below a hairline rail (14px indent,
rendered only while open); a search jump into a group opens it. Notes (d-0089; `buildFeed` marks `note`, `NOTE_MAX`):
the coordinator's interim one-line texts fold with the rows around them and show inside as a quiet `NoteRow` (plain
MessageSquareText mark, 14px ink-2, the whole note wrapped with its markdown, time on the right; never the bubble),
"3 notes" on the line; replies, a segment's last text and long texts stay bubbles. Replies (d-0135): a text from the coordinator's
`reply` tool is always a bubble (never a note) and its `mcp__dull__reply` call never shows; over its text, quiet one-line
quotes (Reply icon, 12.5px ink-3, first 80 characters) of the owner messages it answers, only when that isn't just the
nearest one above it. An owner message the agent gave up on (`Task.unanswered` gaveUp) gets an amber "Not answered"
`Tag` (MessageCircleWarning) + `InfoTip` under its bubble; nothing while it is merely open.
`components/NeedsTray.tsx`
(run page and threads): the needs-card surface as a docked card,
head line "(!) Question · coder · 6m ago ⌄ ‹ 1/2 ›" (collapsed: "· 1/3
answered" / the request title), body = `NeedsBody tray` (approval: title and command, Approve / Always / Deny; a command approval
shows `CommandApproval` instead of the command, see below; question:
rows + Answer → sheet; plan: ≤3 lines, Review plan (the full plan sheet: Approve / + auto / Keep planning → feedback in
its footer) + Approve; review: summary, numbers, Mark done; plain pause: summary, Open chat), oldest first, max 45% of the screen with its own scroll,
collapses by itself while the keyboard is open, new items announced politely.
The Dull agent's thread docks `DullTray` (`features/messages/DullTray.tsx`, 2026-12-02): the same shell over its open
command cards (`AgentInfo.pending`, oldest first, "1/2" pager), body `ApprovalBody` with Approve / Deny (no Always)
posting `POST /api/messages/dull/respond`; the cards don't block the agent. Its Messages row reads "Approval · <command>"
in amber and its state is Needs you while a card is open, unless it is working.
`components/CommandApproval.tsx` (Round 6 hardening, 2026-12-02): a command approval card (`PendingRequest.approval`,
task cards, trays and `DullTray` alike) is plain text, never markdown or links; the title (plain, no task links) says
what is asked. Commands first, each verbatim in a mono `bg-fill` block, never clamped or cut sideways: lines wrap
anywhere with a 2ch hanging indent (a wrap never reads as a new line), the card or tray scrolls; under each: "<shell> ·
where" (12.5px ink-2), "Was: …" when only where or how changed, "Replaces" with the old command in ink-3 mono; then
"Approving covers these command lines, not what the files they run hold." (xs ink-3), "<Routine | New tool | Tool |
Project> <name> · <change>", "Why (the agent's words)" and "Reviewer's opinion (advisory)" (xs ink-3 labels): verdict
line ("Looks fine" neutral ink, "Concerns" amber, red at high risk; never green), concerns always shown, the texts cut
at 6.5em with "Show all" (`Clamped`, `ClampedMarkdown.tsx`), then "An AI read the agent's reason too and can be wrong:
judge the commands above."; a failed review: "Review failed: check it yourself" (amber) and why. The server's
`⟨U+XXXX⟩` markers for hidden characters show as red mono marks (`Marked`). Any other approval: the command line.
`components/RefreshStepsButton.tsx` (2026-11-25): Button sm, `ListRestart` "Refresh steps", no confirmation; while
`Task.stepsRefresh` is set (or the POST is in flight) disabled "Updating steps…" with a motion-safe spinning
`RefreshCw`, title "Asked the coordinator. It updates the steps at its next break."; only when `canRefreshSteps`
(`lib/tasks`: started, not done or a draft, not a build no agent touched). Placed in the run steps card and at the right
of the task panel Overview's "Steps" label (`OverviewSection` `action`). Graph and tree feet show no "reported …" time.
**Earlier work (2026-11-25, d-0062)**: archived steps (`StepState.archivedAt`) come first in `taskStepLines`, marked
`archived` and numbered among themselves; current steps number from 1. `StepsTracker`: one closed group row on top
(`History` on a done-tinted mark, "Earlier work", mono "N steps", chevron) that opens to show them like a nested
routine's steps; `foldFinished` folds the leading finished stages in too (`earlierSplit`). `StepLines`: one muted first
line, `History` "Earlier work" "N steps" (never expands). Counters (`stepCount`, `stepProgress`, `stageTotal`, the
strip's bar and done/total) count only current steps; with none current the strip hides "0/0" and reads "Earlier work ·
N steps". The run steps card's first row: ghost `ChevronsDownUp` "Collapse finished" / `ChevronsUpDown` "Show finished"
on the left (per device, `run.fold-finished`; shown when something can fold or it is on), Refresh steps on the right.
The task panel shows the Earlier row without the toggle.

**Migration (2026-11-15; not in the mock; MACHINES §11.5)** — `features/migrate/`: `MigrateSheet` (`ResponsivePanel`
"Migrate task", sub = the task title; fields = `Field` label + one hint line for the picked option: **To** radio rows in
NewMessageSheet's look (`IconChip` Monitor / Laptop, name, `StatusDot` + "Idle" / "2 tasks working" / "Offline · seen 5m
ago", disabled "Revoked" / "Update needed"), **When** `Segmented` Now / Next opportunity / Next step (only with steps) /
Next milestone, 2 × 2 below 640px, only while the task runs or waits; **Until Mac is online** only while the picked
computer is offline (live), "Pause the task" / "Keep running" (queued / paused: "Wait on Mac" / "Stay here"); footer
ghost Cancel + primary "Migrate to Mac", full width on phones), `MigrateMenuItems` ("Migrate to Mac…" / "Migrate to…" /
"Cancel migration", `ArrowRightLeft`), `MigrationStrip` (Run dock, above the tray: `bg-fill` pill, tinted
`ArrowRightLeft`, the line in up to 2 lines, ghost Cancel; hidden while typing; also on top of the task panel). Since
2026-11-16 migrating starts from the task panel's footer: an `ArrowRightLeft` icon (move → the sheet; blocked → dimmed,
its menu = `MigrateMenuItems`). Tasks rows: no ⋯ menu; the trailing column (40px phones, 32px lg) on every row holds a
started task's chat icon (`TaskChatButton`, a button that stops the row's link); the migration line
(`lib/migration.ts migrationLine`) takes the note slot, phones too, after a pending request. A row with pending requests
(2026-11-26) is a wrapper (it carries `ROW_SEPARATOR`): the row link, then `NeedsTray` (requests only) under the title
column (`pl-[60px]`, lg `pl-[72px]`, lg max 804px).

**Builds (2026-11-18; mock `builds.html`; PRODUCT §18)** — `features/builds/`: `BuildsPage` (`/builds`: one section per
project with build routines, Mac status line, "No agent, 0 tokens"), `BuildLauncher` (mock `.launcher`: a control per
`Routine.params` entry, choice = `Segmented` + the picked option's hint, branch = `BranchField`, toggle = a switch row;
`StartField`; the summary sentence + primary button; picks remembered per routine per device), `BranchField` (button with
the branch and its head commit → the branch sheet: search, Main / Releases / Others, newest first; free text when this PC
can't list them; amber line for unpushed commits), `CommitField` (under each branch, the same button shape with
`GitCommitHorizontal`: "Latest when it starts" / "<sha7> · <subject>", sub line "Pulls <branch>'s newest commit right
before building" / "<author> · <ago>" → the Commit sheet: a radio list, Latest first, then the newest 50 commits with a
"latest now" tag on the head; the commits query (`commitsQuery`, per routine + branch, 60 s) runs only while the sheet is
open: skeleton rows, error + Try again, "No commits on GitHub for <branch> yet.", amber fetch error; disabled with a hint
when the branches are free text; picks per routine per device `builds.commit.<id>` = key → `{ branch, sha }`, counted
only while that branch is selected, cleared after Start; the summary reads "from master @ 3f2a1b9"), `components/StartField` (shared with New task: Now / After a task /
At a time: chips + date and time; `noun` "build" | "task" picks the words; the picks are a `StartPick` resolved by
`lib/schedule.ts resolveStart` into `startAt` / `startAfter`),
`BuildList` (mock `.builds-list .build`: pill, choices + mono "<branch> @ <7-char commit>" (`Task.result.commit`, else
the pinned `Task.pinnedCommits`), sub
line, StepLines while building, the red failure box (`Task.error` first line + its output line), actions Open / Stop /
Start now / Cancel / Install / Build again / Ask an agent), `model.ts` (pure: launcher values, `buildWhat`, start words,
branch groups, commit picks, list rows; tested), `api.ts` (branches and commits queries, start, ask an agent). Shared: `components/ScheduleStrip`
(a queued task waiting for a time or a task: "Starts at 22:00 · in 7h" / 'Starts after "X"' + Start now + Cancel; Run
page above the dock, task panel above its tabs), `lib/schedule.ts` (pure: `scheduleNote` for rows, pill and strip; the
Start field's chips, `atLabel`, `atProblem`, `afterCandidates`, `progressLine`, `resolveStart`, `startPickOf`,
`usageResetChip`), New task (2026-11-18, PRODUCT §18 "When"): the `StartField` under the Project field (extra chip "Usage
resets 17:00" from the 5-hour window; Save draft / Pick a routine disabled while the pick can't be sent, the field says
why; a new draft is created, then PATCHed with its schedule in one mutation; since d-0100 the form also saves itself
(`new-task/useDraftSave.ts`, "Saving…" / "Saved" / "Not saved" between the buttons, header X "Close")), the pick page's `StartBar` button "Schedule
· tonight 22:00" (`CalendarClock`; phones "Tonight 22:00") / "Start after task" (`new-task/model.ts scheduledStart`),
and Start toasts it,
`features/routines/BuildBinding` (routine detail, read-only: "Build: <project> on <computer> · before: …" + the params
with options and defaults; agents change them with save_routine).

**Schedules (2026-12-11, d-0158; not in the mock; PRODUCT §44)** — `features/schedules/`: `SchedulesPage` (`/schedules`:
header "N on · M off" + New schedule (`CalendarPlus`; nav icon `CalendarSync`, as `CalendarClock` already means a one-off
scheduled start), one section per project like Builds (`IconChip` + name), cards in one column, two from 900px; empty state
with New schedule; a collapsed "How jobs run" like Builds' "How it runs"), `ScheduleCard` (name (a tap opens the editor),
`cadenceLabel` · "Next: Tomorrow 05:00" (server `nextAt`) or "Off", the on/off `Switch` (shows the new state while its PATCH
runs), ⋯ menu Run now (toast "Started d-0160"; a 409 toasts the server's reason) / Edit / Delete… (tap again to delete);
the description's first line muted; a fill-tone facts strip Routine (name / Auto / Missing) · Computer (Auto / This PC /
machine) · Findings (Queues tasks / Drafts), a tap opens the editor; "Last run" `TaskRef` + `TaskStatusPill` + stamp, or
"No runs yet"; "N open follow-ups" (filed tasks not done / failed / stopped); `lastSkip` as an amber-marked muted line),
`ScheduleEditor` (`ResponsivePanel` tall: Name, Project, What to check (`MarkdownTextarea`), Routine (Auto first, the
ones tagged with the project in their own group, no archived / build routines, none of an integration's on Dull's
project), When (`Segmented` Daily / Weekly / Monthly + a time input; Weekly = seven Mon…Sun toggles in one row, at least
one stays on; Monthly = "On day [1-28] of every month"; `cadenceError` in red, else "Next: …" from `nextOccurrence`),
Computer (Auto + the computers with the project's folder; hint per choice), Findings (`Segmented` Queue tasks / Drafts
for me + hint), On switch, Job notes folded (counter "n / 6,000"); footer Delete… / Cancel / Save | Create; Save sends only
the changed fields, so an untouched cadence doesn't re-arm the job), `TaskOrigin` (exported: "Scheduled · <job>" with the
nav icon → `/schedules?job=<id>`; task rows say just "Scheduled" (their title names the job); "Filed by d-0160" with
`FilePlus2` → that run's panel; buttons that stop the click, so they sit in row links; on task rows after the title, the
task panel's sub line and the chat header's project line), `model.ts` (pure: sections, open follow-ups, labels, the
editor draft ↔ ScheduleCreate / SchedulePatch, routine and computer choices; tested).

**Compact routines (2026-11-18; not in the mock; owner, mostly on the phone: "Make all routine tiles much more compact. I
don't need their descriptions … Allow me to fav or unfav from the tiles or from routine details. Revamp routine group
names")** — groups Quick · Features · Design · Research · Release · Content (`RoutineCategory`; icons Wrench, Milestone,
LayoutTemplate, Telescope, Rocket, Megaphone in `routines/icons.ts`). `features/routines/`: `CategoryPicker` (wrapping
`Chip`s with the group icons: routine detail "When to use" card, new routine, the custom routine popup; six groups don't
fit a `Segmented` on a phone), `FavoriteButton` (lucide `Star`: outline ink-3 / filled `fill-amber` + `text-amber-ink`,
aria-pressed, "Add to / Remove from favorites", 40px on phones and 32px from 1024px, shows the new state while the PATCH
is pending, stops the click so it never selects / opens what it sits on; `z-[1]` above a stretched link),
`FavoritesRow` (one line of `Chip`-look star chips, `favoritesOf`: non-archived favorites by name; scrolls sideways edge
to edge on phones, never wraps; hidden without favorites; pick a routine: among the fitting routines, a tap picks the
routine like its tile and opens its group, pressed = the selected one; library: links to `/routines/:id`, on desktop the
line above search + filters). Pick a routine: `new-task/GroupTabs` (the segmented look in a sideways scroller, Frequent
first, the AI pick's group sparkles, the open tab kept in view sideways), compact `RoutineTile` (grid: check circle and
the star spanning two rows; row 1 name · vN · AI pick / Best match / default / tailored / new / custom; row 2 step counts
· runs + up to 2 tags (the rest hide); the why line for the AI pick / best match only; ~60px, ~80px with the why; the
selected tile opens its steps + "Edit for this task" + an icon-only X "Remove routine (Auto)" in place; tailored / AI-new / custom
tiles have no star), a slim `AutoTile` first in every tab (check circle, `WandSparkles`, "Auto" + the muted line "The
coordinator picks one at start"; 2026-11-23, Auto 2026-12-07: was "No routine"), one-row dashed `CustomTile`, compact `SkeletonTile`; a Dull draft with a routine gets a quiet hint under the
task card (`CirclePlay`, "Starts by itself in 4 min · any change resets it"; PRODUCT §23); one column on every width (owner, 2026-11-22: "Show all routines as a full row"); the selected tile's steps open and close with a grid-rows 0fr/1fr animation (`--dur-3`, inert while closed), rows 28px from 1024px (32px below), "Edited for this task" + "Edit for this task" on one footer row. Library `RoutineCard`: group
`IconChip` (sm) and the star spanning two rows, name (stretched link) + vN, meta line "5 steps · 12 runs · 92% success ·
last Mon" + needs you / running / suggestions pills + up to 2 tags; 1 / 2 / 3 columns as before; search still matches
when to use. Routine detail: the star after the title's vN.

**Step editor: Text mode (2026-11-18; not in the mock; owner: "make routine steps free form text. It's not usable on my
phone currently")** — `StepEditor` opens with a small `Segmented` Text | List (remembered per device, `steps.editor`).
Text (`StepText`; format and parser in `step-editor/text.ts`): one auto-growing `Textarea` (16px on phones, up to 60% of
the visible screen), placeholder showing the format, a hint line "1. Title [ask] — details on the next lines" + a
tap-to-open "Format" popover (tags; the nestable routine ids in the routine detail), problems in small amber lines under
it ("Step 3: add the command in a ``` block"). Format: `N.` / `N)` at column 0 starts a step (numbers ignored, written
1..n with a blank line between); the lines under it are its detail; no numbers at all = blank-line blocks (first line =
title). Trailing `[tags]`, comma-separated: `ask`, `coder` / `researcher` / `mechanic` / `Explore` or `agent: <name>`,
`script`, `pwsh`, `cwd: <folder>`, `5 min` / `90 s`, `routine: <id> v<k>` (only where nesting is allowed; elsewhere a
step that already nested one keeps it); an unknown tag leaves the bracket in the title. A script's command is the first
``` block in its body, the rest its by-hand fallback. Ids survive reorders and renames (title, then saved title, then
position), so opening and closing the editor changes nothing. List = the structured editor as before (`quickAdd` only
there).

**Parallel steps (2026-11-18; not in the mock; docs/PARALLEL.md §5)** — siblings are numbered by stage (`1, 2a, 2b, 3`,
nested `2b.1`) and a group's members share the **parallel rail**: `components/ParallelRail` (a 2px rounded `ink-4` line
in the number column's left gutter; the first member's part runs from its middle down, the last's down to its middle;
absolutely placed in a `relative` row, the caller sets `left`). `components/steps.ts`: `StepLine.label` ("2a"), `num`
("2b.1"), `group` {at, size}; `stageChunks`, `currentLines` / `currentText` (several current members of one group).
`StepLines`: letter labels, the number column sized to the list's longest label (`--num-w`), the rail between the state
icon and the number; several rows can be "now". `StepsTracker`: a group = a quiet header row (lucide `Split` on a surface
chip in the mark column, "In parallel", mono "1/3 done"; the timeline runs through it) + its members on the rail at the
left gutter (nested members keep their collapsible rows; nested lists group the same way). `CurrentStepText`
(`components/CurrentStep.tsx`): "2a + 2b" in ink-3, the first title, "+1 more" — TaskPanel sub line ("2/3 …", stages),
Run steps strip; the migrate hint reads "After “X” and 1 more.". Routine tiles (selected tile's steps, nested lists),
the detail step tree: stage labels + the rail; meta lines `6 steps · 2 parallel · 1 scripted` (`StepCountsLine`, library
card, detail header). Step editor, List mode: stage badge, the rail across the group's rows and "+" gaps (left 32px, from
the badge's middle; under an expanded row), row menu checkbox "Run with the step above" (`Split`; disabled on step 1;
`DropdownMenuCheckboxItem` styled as the mock's menu item, accent check), the expanded step's switch "Runs in parallel with
the step above" + hint "Starts together with step 2a; step 3 waits for the whole group." (labels from `stepPlaces`).
Text mode: `2a.` / `2b.` (a lettered number joins the step before when it has the same number), shown in the Format
popover. Diffs (suggestions, optimizer) number lines by stage and say "· now parallel" / "· no longer parallel".

**Project name icons (2026-11-21; PRODUCT §4 Projects)**: `components/BrandLogos.tsx` (Unity and React logos from
simple-icons, sized like lucide via `svg.brand-logo`); `PROJECT_ICON` (`labels.ts`) uses them for those kinds, so
`IconChip` and `Chip` take `IconType` (a lucide icon or a brand logo). `ProjectName`: a project's name + its kind's small
logo, inline (a truncating parent still ends in an ellipsis). `TaskTitle`: a started task's "App: " prefix rendered
with `ProjectName`, any other title plain. Every visible project name and task title uses them, except a name right
after the project's own icon (chip or inline icon) and a chip that already carries `PROJECT_ICON`. Beside a task title,
`projectBeside` (`labels.ts`) drops the project when the title already starts with its name (task rows' project column,
the live tree's and graph's group headers keep it).

**Plan usage and the limit hold (2026-11-23, d-0132; not in the mock)**: each computer's agents use that computer's
Claude login. **Dashboard**: while this PC's login is at its plan limit, `PlanUsage` gets a red "At its limit · resets
17:00" line over its meters; while a task waits for it, a red Needs-you card (NeedsYouCard's layout, kind "Plan limit",
no action) says "Claude is at its plan limit" and how many tasks are held until the limit clears. **The held line**
(d-0132, `heldNote`: "Held by the usage limit · checking every minute · resets 17:00", a paired machine's own login
"Held by Mac's usage limit · …"; no checking part when Dull can't check that login; `queuedWaitLine`) takes the note
slot on task rows, the tree, graph nodes, the task panel and the run header, and wraps on phones. `HeldStrip` (the held
line + Resume now, like ScheduleStrip) sits above the dock on the Run page and above the task panel's tabs; their status
pills then read the short "Held by the usage limit". `ResumeNowButton` (one tap, doesn't open the tile's link): tree
rows under the sub line, graph task nodes beside the held line; hidden while the task's machine can't take it
(`canResumeNow`). Task rows have no button (a tap opens the panel with the strip). **Elsewhere**: `app/SidebarFoot.tsx`
`SidebarFoot` (desktop: CPU, RAM and the weekly use with the pace caret and tone, then the plan label); Settings About
"Claude login" ("Max plan · this computer"); `ModelsSection` "High usage" ("This week 40% · resets Fri 20:00", tone =
the week's pace); New task's reset chip `usageResetChip` = "Usage resets 17:00".

**Task refs (2026-11-23, PRODUCT §25)** — `components/TaskRef.tsx`: `TaskRef` = the task's "d-0042" in small muted mono
text, first inside the clamped or truncated title (the title is cut, never the ref) on tree rows, graph task tiles,
Needs-you headings, Tasks rows, the thread header, the Run header and the panel title (`static` there, not a link); a
button with preventDefault + stopPropagation, so it works inside row and tile links, and `lib/nav.ts taskPanelTarget`
opens the panel on the current page (/new → /tasks?task=). `TaskMention` (a dotted underline, the text as written) for a
mention that names a known task, else plain text; `LinkedText` splits plain text (step and request titles, the
running task's tool-call note; agent prose is `Markdown` since PRODUCT §27); `remarkTaskMentions`
(`components/remarkTaskMentions.ts`) does it for Markdown, skipping links and code blocks (inline code only when it is
just the ref). Not linked: the Run page's step toggle (inside a button), Messages list rows, question rows, system rows.

**Integrations (2026-12-02 d-0103; PRODUCT §26, §41, docs/INTEGRATIONS.md; not in the
mock):** `components/IntegrationBlock.tsx` (only when `lib/tasks.ts hasIntegrationWork`; `lib/integrations.ts
integrationWork` groups a task's jobs, reports and missing reports per integration, a heading per group when 2+): one
row per job (`IntegrationIcon`, live while doing; "j-4 · title" in mono id, a link with `ExternalLink` when the job has
an https page; `fleetStateLine` in `components/labels.ts` with the send fields in one line (`fieldsLine`); the latest
line, 3 lines, when the state line doesn't hold it; done / dropped dimmed), then the usage report in four
`ClampedMarkdown` parts (Sent / kept local, What worked, Friction, Next time) and "<name> report · 2h ago", or an amber
`TriangleAlert` "Ended without a <name> report". Placed in the `TaskPanel` Overview (a section after Summary titled
`integrationWorkTitle`: the one integration's name, else "Integrations") and as a `RunRail` card; the dashboard counts
open jobs (`jobsCount`: "3 on <name>" / "5 jobs"). Settings › Integrations (`features/settings/IntegrationsSection.tsx`,
`#g-integrations` after Machines, always shown, `HelpButton` → the integrations guide): one row per integration, also
off and invalid ones (`IntegrationIcon` lg, name + `Tag` Shipped / Yours, description, `StatusDot` + `integrationStatus`
(Invalid integration.json in red / Off with the server's why / Connecting… / Ready / Refused / Error) and "checked 3m
ago" while on, the server's line, "Available: <detect line>", "Uses the <tool> tool from Tools" with a link, Retry
(`RefreshCw`, spins while connecting) while `canRetry`, the Enable `Switch` at the end except on invalid ones), an
empty line when there are none, Rescan (the data folder's adapter path; a toast counts what it found) and "Add an
integration" (`Plus` chip row like Pair a new machine): opens a draft on Dull's own project in /new (an untouched earlier
one, else a new one, "Add an integration for" + a three-line template) without a routine, so it can't start by itself
before the owner names the tool; `?routine=add-integration` rides /new → the pick, where `quickMatch` starts on it
("Picked for this task"). Step flag: `StepDetail` `FleetToggle` "Send to an integration" (lucide `Send` + `Switch`,
agent steps only, while `useAnyIntegrationOn` or the step has it; a kind switch clears it), `[fleet]` in Text mode, a
`Send` mark in step rows and tiles, a "fleet" `Tag` in `RoutineStepTree`; `StepsTracker` puts a `fleet` step's evidence
under its title (`steps.ts fleetEvidence`: "Fleet: j-4, j-5" · "Kept local (category): reason", 2 lines). Dull's own
project hides integration routines and steps (`useIntegrationMarks`).

**Markdown (2026-11-24, PRODUCT §27):** `components/Markdown.tsx` = GFM + remark-breaks + `remarkTaskMentions` + `markdownImages.ts` (only this site's uploads, `/api/uploads/…`, render as images; any other image becomes a link, or its text when relative, 2026-12-02), memo;
`inline` = a `<span>` with phrasing elements only (blocks unwrap, `br` dropped) for one-liners inside `p`, `truncate`
and `line-clamp`; `noLinks` = links as plain text (inside row `<Link>`s: Tasks row note, graph tile and tree summary
lines); `preview` = the field preview (source-offset spans, links as look-alike spans, mentions plain, nothing
focusable). `components/MarkdownTextarea.tsx` = a drop-in for `Textarea` (+ controlled `value`): not focused with text →
an `aria-hidden` preview box styled like the field over the still-mounted, invisible textarea; a click maps the point
(`caretPositionFromPoint` / Safari `caretRangeFromPoint`) or a drag selection to source offsets
(`components/markdownSource.ts`: `rehypeSourceOffsets` wraps text in `data-sp` spans, `sourceOffset`,
`selectionOffsets`, `pointOffset`), focuses the textarea in the same gesture (iOS keyboard) and puts the caret there.
Escaped text (`\*`, `&amp;`) maps to the start of its run.

**Queued messages (2026-11-24, d-0057; not in the mock):** `components/QueuedMark.tsx` under the owner's bubble (run
feed `UserRow`, a coordinator's Messages thread is the task chat; never a sub-agent's) while it waits in the coordinator's
input queue (`Task.queuedInputs`): a neutral `Tag` "Queued" (`Clock`), a ghost `sm` "Send now" button (`Zap`, 40px high
on phones; d-0135: interrupts the turn so the agent reads it now) and, when withdrawable, two ghost icon buttons (40px on
phones, 32px from 1024px, disabled while one runs): `Pencil` Edit (takes it and every later queued message back; their
text goes into the composer before the draft, a blank line between, focused and sized) and `Trash2` Delete.
`lib/draftFill.ts` `fillDraft(draftKey, text)`: the mounted `Composer` with that key takes it, else the stored draft.

**Attachments (2026-11-30, d-0096; not in the mock):** photos and files on a message or a task. `lib/useAttachments.ts`
(`useAttachments`: each file uploads at once through `lib/uploads.ts`, uploading / ready / failed, the ready ones kept with
the chat draft under `dull.draft-files.<draftKey>`; `useFileDrop`), pure rules in `lib/attachments.ts` (a paste attaches
files only when the clipboard has no plain text). The `Composer`'s paperclip opens the device picker (no `accept`: phones
offer Photos, Camera and Files); the tray sits in the glass pill above the field; send waits while a file uploads; Edit on a queued message brings its files back. New task / Edit task: "Attach files" under
"What should happen", paste into the description or drop on the card. A files-only message shows just the files.
`lib/queued.ts`: `queuedState`, `withdrawnSeqs` (a `user_withdrawn` row hides its "user" row in the run feed, the thread
and the task panel's Activity).

**Setup guides (2026-12-02, d-0103; not in the mock):** the guides in `docs/guide/*.md` (one line per paragraph; only
`{{serverUrl}}` / `{{port}}` placeholders), read by `lib/guides.ts` (`?raw` imports via the `@guide` alias, the index from
`docs/guide/README.md`, placeholders filled from About or the page's origin; tested). `components/guide/`: `GuidePanel`
(`ResponsivePanel` side + tall: "Setup guides" = rows with an icon chip, title and blurb; a guide = "All guides" back,
its In short on the fill tone, then the steps; links to other guides open in place, others in a new tab), `HelpButton`
(the quiet 24px `CircleHelp` "?" after a group or row title, hit area 44px, tap only, no hover tip), `GuideLink` (an
inline underlined text button in a sub line or hint), `GuideOpener` (render prop: any row opens a guide);
`useGuideVars` reads About from the cache only, so `/login` works. Placements: Access ? (reach-from-phone), Machines ?
and the PairPanel title (pair-computer), Notifications · Pushover ?, Notifications · Push to this device ?, Integrations ? (integrations), About Server ? (always-on), Secrets folder ?
(secrets-folder) and Data folder ? (several-servers), Access › Password ? (security), LoginPage (? next to Create a password, "No screen there?", "Forgot it?"). "Setup guides" rows open
the index: the last row of Settings › About and a `Row` in More (`List`'s `Row` takes `onClick`: a whole-row button with
the chevron, like `to`). `features/settings/AccessSection.tsx` (out of SettingsPage): `AccessRow` (icon, title, wrapping
lines, a control at the end): LAN = the server's LAN and other addresses (`lib/setup.ts rankUrls`; this page's origin on
an older server) in mono with a copy button each + "Keep the same address"; Away from home = the Tailscale addresses +
"Set it up" / "How it works"; Password + Change + "Forgot it?"; Sign out. `lib/copy.ts copyOrSelect` (also
`CommandLine`): copies, or on plain http (no clipboard API, e.g. a phone on the LAN) selects the text and says so.

## 6. Product rules the UI must honour
- Sub-agent threads must say **"via coordinator"** (SDK limit; see PRODUCT §4 Messages).
- Model chips must reflect the policy table (PRODUCT §5); a "builder · Haiku" chip is a mechanical step.
- Real data shapes come from `shared/types.ts`; a screen never shows something the server doesn't produce.

## 7. Open defaults (taken unless the owner objects)
Accent Iris with neutral primary buttons · routine groups as seeded (2026-11-18; Quick: small-feature, bug-fix,
ui-polish; Features: feature, unity-change; Design: ui-mock, ui-variants; Research: spike; Release: store-release;
Content: none yet; old data: mock → Design, small-fix → Quick, big-feature → Features) · graph only
≥1200px · review/finished tasks show a one-line summary instead of step lines · Routines library lives under
More on phone.
