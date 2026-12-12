# Parallel steps — design (2026-11-18)

Owner's brief (2026-11-18): "Allow tasks and agents to have parallel steps. Come up with the UI and UX for it, and then
provide the necessary functionality to present them in dashboard tiles, tasks tiles, task edit view etc. for manual or
agentic usages. Make sure that the functionality is complete and mobile friendly."

Principle (like docs/NESTED.md): one small flag, every existing tree helper keeps working, the UI shows groups compactly.

## 1. Data model (one optional field, no migration)
```ts
interface StepFlags {
  askBeforeContinuing?: boolean;
  subAgent?: string;
  /** Runs at the same time as the step before it (joins that step's parallel group). Never on a list's first step. */
  parallel?: boolean;
}
interface StepState {
  // …
  /** Only for steps the coordinator added (like `title`): runs alongside the step before it in Task.steps. */
  parallel?: boolean;
}
```
- A **parallel group** is a maximal run of *siblings* (the routine's own steps, or one nested routine's steps): a head
  step without the flag, then every following step with `flags.parallel`. A group of one is an ordinary sequential step.
- Any kind may be in a group: agent, script, nested routine (a nested member's own steps stay sequential inside it).
- Why a flag and not a container step: flags already survive every normalizer, the optimizer, the suggester and
  versioning; the step list stays flat for drag-and-drop and Text mode; no group title to invent.
- Normalizers keep `parallel: true` only; `normalizeSteps` drops it on the first step of every sibling list (top level
  and the resolved children of a nested step). `stepKey` includes it (a change makes a new version).
- Steps the coordinator adds at run time (report_progress with a new stepId + title) may pass `parallel: true`: the step
  is inserted where added steps go today and joins the group of the step right before it. For display and numbering a
  state's flag = `state.parallel ?? snapshotStep.flags?.parallel`.

## 2. Numbering and labels
- Siblings are numbered by **stage**: each sequential step or group takes the next number, group members get letters:
  `1, 2a, 2b, 2c, 3`. Nested: `2b.1`. Letters a…z, then aa, ab….
- Totals (`step 2a/3`) count top-level stages. Counts on tiles: `6 steps · 2 parallel` (members of groups ≥ 2).
- The same labels everywhere: the coordinator's prompt, script/autopilot notes, run feed, tracker, tiles, editor.

Shared pure helpers (`shared/routineTree.ts`):
- `joinedFlags(steps)` → per sibling: joined to the one before (first always false).
- `stageGroups(joined)` → sibling index groups `[[0],[1,2],[3]]`.
- `stageLabels(joined)` → `["1","2a","2b","3"]`.
- `flatSteps` numbers with stage labels; `FlatStep.group?: string[]` = the ids of every member of its group (only for
  groups ≥ 2). `stepCounts(...).parallel`.

## 3. How a task runs them
**Coordinator (agent steps).** Prompt rule, only when the routine has a group:
> Steps with the same number and letters (2a, 2b…) run in parallel: start them together — hand each to its own
> sub-agent with the Agent tool and `run_in_background: true` (its [sub-agent: X] flag, else the fitting team member),
> or call run_script for a script step — report each one active when it starts and done / failed on its own, review each
> result, and start the next number only when every step of the group is finished. [ask before continuing] on a member =
> ask once the whole group is finished.

The retro rule gains: "independent steps that could run at the same time → mark them parallel (flags.parallel on the
later ones)". Tasks without a routine: report_progress takes `parallel: true` with an added step.

**Scripts (autopilot, run_script, builds).** The runner works in **batches**: a batch is the open leaf script steps of
one parallel group, run concurrently (`Promise.all`); a batch's failure stops the chain after the whole batch has
finished. Planning stays pure and is re-planned after each batch from the current step states:
- `run_script` on any script member of a group runs that group's open script members together (the called one always,
  even when done = a rerun).
- After a batch the chain goes on to the next stage only when its group has no open member left (an agent or nested
  member still open → stop; the agent finishes the group). Leaving a nested routine that is a member of a group whose
  other members are still open stops the chain too.
- All existing rules hold per stage: pass over done/skipped, stop before an agent step, after an ask-before step
  (any member of the batch), on leaving an asking nested routine. As built (2026-11-18): "stop before an agent step" is
  per stage, so a chain (and autopilot) doesn't enter a stage that holds an open agent step: the coordinator starts that
  stage's members together; an explicit run_script on one of its script members still runs the group's scripts.
- Per-run process tracking (a task may run several scripts at once): stop / restart / force-stop kill them all; the Now
  row reads `Running scripts 2a, 2b`. A paired machine's runner gets one `script` message per run (keyed by runId); it
  runs them at once (runner/src/run.ts keeps a map of runs by runId), so a remote batch is concurrent too.
- Build routines (all scripts) therefore get real parallel builds (e.g. iOS ∥ Android). A nested routine member's steps
  run in order (§6); a build then goes on from its next open step (the group's other members), so it never gets stuck.
- Code: `server/src/scripts.ts` `firstBatch` / `nextBatch` / `autopilotFrom` (pure), `runChain`.

Task status, the queue, ETA and turn-end rules don't change (several steps may simply be active at once).

## 4. Agentic editing
- `save_routine` (coordinators, Dull agent): `flags.parallel` in the step schema + one line in the description.
- `get_routine` returns flags as they are; `list_routines` marks group members (`2a`, `2b` in its step summary).
- Ask AI (suggester) and the optimizer: `parallel` boolean per step in their JSON schema + one prompt line ("true when
  the step can run at the same time as the step before it: independent work, e.g. iOS and Android builds").

## 5. UI (mobile first: vertical lists, everything on tap, no hover-only details)
Mark: lettered numbers (`2a`, `2b`) + a **parallel rail**: a 2px rounded line in the number column's left gutter joining
the group's rows (first row: from its middle down, last: down to its middle). Icon for "parallel": lucide `Split`.
- **StepLines** (dashboard graph nodes, phone tree rows, task rows, builds list): one line per top-level step as now;
  members show their letter label and the rail; several can be "now" at once. The number column fits the longest label
  of the list, so titles stay aligned.
- **StepsTracker** (run page, task panel): a group gets a quiet header row (`Split` · "In parallel" · `1/3 done`), its
  members below it on the rail; current members highlighted as usual; nested members keep their collapsible rows.
- **Routine tiles** (pick a routine), **routine cards** (library), **routine detail**: the same labels + rail; meta line
  `6 steps · 2 parallel · 1 scripted`.
- **Current step** texts (TaskPanel, run header, migrate sheet, briefs, list_agents): several current members of one
  group read `2a + 2b` (first title, `+1 more`).
- **Step editor** (routine edit, task-only "Edit for this task", custom routine), both modes:
  - Form: number badge `2a`, rail across the group's rows; the row menu gets a checkable "Run with the step above"
    (`Split`, disabled on the first step); the expanded step gets a switch "Runs in parallel with the step above" with the
    hint "Starts together with step 2a; step 3 waits for the whole group."
  - Reducer keeps groups intact (pure, tested): flags are recomputed from group membership after every edit —
    remove a head → the next member becomes the head; move = the moved step joins a group when it lands between two of
    its members, stays in its own group when it lands next to one of its members, else becomes sequential; insert from a
    "+" gap between two members joins that group; duplicate joins the original's group.
  - Text mode: `2a.` / `2b.` — a step whose number has a letter suffix joins the step before when that step has the same
    number (`2.` or `2a.`). Serializing writes the letters. A detail line that would read as such a header is escaped
    with one leading space, like today's numbered lines. The help text shows the syntax.

## 6. Out of scope (follow-ups)
Lanes across stages (2a → 3a dependencies), per-group concurrency limits, running a nested routine member's scripts
concurrently with its siblings' scripts (it runs when the agent calls run_script inside it).
