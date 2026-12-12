# Nested and scripted routines — design (owner decisions 2026-11-14, §6)

Owner's brief (2026-11-14): turn most work into routines, nest them, and make them fully or partly
**script-driven**, so that agents think less over time. Agents improve, combine and add routines after each run. The
owner doesn't handle nesting while creating a task. Routines show nesting compactly, with taps for more detail, on the
dashboard, routine tiles and task tiles.

Principle: a **small core** (one step type with three kinds + one script runner + agent write access to routines),
with everything else as follow-ups.

## 1. Data model (all new fields optional, so no migration is needed)
```ts
interface RoutineStep {
  id; title; detail; flags?;            // unchanged; detail = instructions (for a script step: what it does + how to do it by hand)
  use?: { routineId: string; version?: number };  // a NESTED routine. No version = always the latest
  script?: StepScript;                  // a SCRIPTED step
  steps?: RoutineStep[];                // only in task snapshots: the nested routine's steps, resolved at start
}
interface StepScript {
  run: string;                          // the command, multi-line allowed; long logic lives in a file in the project repo
  shell?: "bash" | "pwsh";              // default bash (Git Bash, like the agents' Bash tool)
  cwd?: string;                         // relative to the project folder
  timeoutSec?: number;                  // default 600, max 3600
}
```
- **Kind is derived**: a step with `use` is a routine step, a step with `script` is a script step, anything else is an
  agent step (every existing step). `normalizeSteps` keeps exactly one of these. There is no `kind` field to drift out
  of sync.
- **Saved routines hold references.** A parent follows its child's **latest** version, so improving `release-build`
  once improves every routine that nests it. Pinning a version is optional. The parent's version doesn't change when a
  child changes.
- **Rules on save**: no cycles (a routine can't contain itself, directly or indirectly), depth ≤ 3, and the child must
  exist and not be archived (400 otherwise).
- **Task snapshot = resolved tree.** When a task starts, `use` references are expanded into `steps` with dotted ids
  (`s3` → `s3.s1`, `s3.s2`…), and `use.version` records the version that was used. A running task never changes
  under its agent.
- **Progress stays flat**: `Task.steps` gets one `StepState` per node (`s3`, `s3.s1`…). A parent's state is a
  **roll-up** of its children's: done when all are done or skipped, failed if any failed, active or waiting if any is.
  `finishedStatus` and `prematureTaskDone` work unchanged. Reporting a parent done or skipped closes its open children
  the same way (a merged nested routine).
- `StepState.via?: "script" | "agent"`: who did a script step. `"agent"` means the script fell back to the agent.

## 2. Scripted steps: the server runs them, never the model
One runner (`server/src/scripts.ts`), two ways in:
1. **Autopilot (no agent).** When a task starts with script steps, the server runs them before opening a session. If
   **every** step is a script and all of them pass, the task finishes Done with **zero agent tokens**. At the
   first agent step or the first failure, the coordinator starts with "s1–s3 ran as scripts (results below); continue
   at s4" (or "s3's script failed: <output tail>; do this step yourself").
2. **`run_script { stepId }`** (coordinator MCP tool) for script steps in the middle of a routine. The server runs that
   step and the script steps right after it, until it reaches an agent step, a failure or `[ask before continuing]`.
   It returns exit code + the last 40 lines + duration for each step and marks the steps done or failed. The agent
   spends a few tokens, not a whole step's thinking.

**Fallback.** A non-zero exit, a timeout or a guard block marks the step `failed` with `via: "script"`. The agent then
does the step itself (instructions in `detail`) and reports it with `via: "agent"`. It may also suggest a fixed script
(§3). The task never dead-ends on a broken script. Exception: a **build** task (`Task.build`) has no
fallback: the failure fails the task ("<step>: <outcome>" + the most useful output line), with no agent.

**Params and result lines** (2026-11-18, builds):
- A task started with params (`Task.params`, from `Routine.params`) gives every script step `DULL_PARAM_<KEY>=<value>`
  (keys `^[A-Z][A-Z_]*$`: the runner forwards only `DULL_[A-Z_]+`). Values only ever travel as env, never inside the
  command; a branch value is a plain ref name (`shared/params.ts isSafeBranch`).
- Any script run may print `DULL_SUMMARY=<one line>` and `DULL_URL=<http(s) url>` lines: the server scans the run's
  whole kept output (64k chars here, the runner's last 16k on the Mac) and keeps the last of each on `Task.result`, per
  field, the latest run winning. A build's done push shows the summary and opens the url.
- A build routine's `build.before` runs on this PC before a build's first step (`scripts.ts runBefore`), logged as a
  `script` event with stepId `"before"`, with the same guard and env (default timeout 120 s).

**Safety:**
- Every command passes the credentials guard (`checkToolCall("Bash", …)`) and runs with the agents' scrubbed env, plus
  `DULL_TASK_ID`, `DULL_STEP_ID`, `DULL_PROJECT_DIR` and the task's `DULL_PARAM_*`.
- Output is capped. Stop or a server restart kills the script's process tree (as `exitNow` already does for agents).
- Scripts written by agents run unattended at once (owner, Q1: fully automatic). The guard and the fallback are the
  safety net, and Restore is the undo.

**Inspectable:**
- The command shows in a mono block on the routine detail page and in the step's tap sheet.
- Every run is a one-row feed entry (`Script s2 · exit 0 · 12s`); a tap shows the command and the output tail.
- Script steps carry a terminal badge everywhere.

## 3. Agents improve and combine routines (the self-improvement loop)
- **Read access.** Coordinators get `list_routines` and `get_routine`, so they can see the library and nest what
  exists.
- **Write access** for coordinators and the Dull agent:
  - `save_routine { id?, name?, whenToUse?, category?, steps, guidelines?, note }` creates a routine or saves vN+1 of
    one, with a full step list (agent, script and routine steps).
  - The server normalizes the list, checks the nesting rules and diffs it against the current version.
  - This one tool covers improve, add, extract a sub-routine, combine and turn a step into a script.
- **Retro at the end of every run** (a prompt rule; cheap, since the context is already loaded):
  - "Which steps did you do with deterministic commands? Save them as script steps (the exact commands that worked)."
  - "Which steps repeat a routine in the library? Nest it."
  - "Anything that was wrong or missing?"
  - This happens before the final report. Only on tasks that ran a routine.
- **Policy** (owner, Q1: **fully automatic**): every agent change applies at once as a new version
  (`RoutineVersion.by = "agent"` + task + note), scripts included, and runs unattended from the next task on. The library
  shows "Recent changes" by agents with one-tap **Restore vN** (= vN+1 with the old content).
- **Combining across the library** is the Dull agent's job. It sees every routine and task, so it merges
  duplicates and extracts shared sub-routines. It does this on demand ("combine my release routines") and in a
  **daily curation** pass (owner, Q4):
  - Once a day (Settings, default 04:00, on), the server wakes it with "Daily routine review", the routines used or
    changed since the last pass, and their tasks' outcomes (fallbacks, failed steps, agent changes).
  - It saves what it improves.
  - `lastCurationAt` is persisted, so a restart neither skips nor doubles a pass.
- The existing pieces stay as they are: `suggest_routine_change` (the owner accepts), the "Improve routine" optimizer
  (it keeps `use`/`script` by step id, as it already does for flags) and versioning with history.

## 4. UI: compact, details behind a tap
Icons: nested routine = lucide `layers`, script = `square-terminal`, fallback = `corner-down-right` marker.
- **Step lines** (graph nodes, tree rows, task rows):
  - one line per **top-level** step;
  - a nested step's line takes the roll-up colour, with a small stacked marker;
  - nothing expands in place (too small); tap → panel.
- **Steps tracker** (run page, dashboard node panel):
  - a nested step is a collapsible group row: chevron, `layers`, title, `release-build v3 · 2/5`;
  - it is open while it holds the current step;
  - its children are indented on a thin guide line, and nesting goes as deep as it is;
  - script steps show the terminal badge + `exit 0 · 12s`, and a tap opens the output.
- **Routine tiles** (pick a routine) and **routine cards** (library):
  - the steps are inside the tile, as now;
  - a nested step is one row (`layers` + routine name + `5 steps`) with a chevron that expands its steps in place;
  - the meta line reads `8 steps · 3 scripted · 1 nested`.
- **Routine detail**: the step tree. A nested step links to its routine ("Open"). A script step shows its command,
  shell, cwd and timeout. "Used in" chips list the parents. Versions made by agents are marked (sparkle) and
  have Restore. The library lists "Recent changes" by agents.
- **Step editor** (routine detail): a kind switch `Agent | Script | Routine` per step. Script = a mono command field +
  shell + timeout. Routine = a searchable routine picker (latest / pin version). In the **task-only** editor a nested
  step is opaque: move or delete only (the owner doesn't nest while creating a task).

## 5. Backward compatibility
- Saved routines and tasks load unchanged: every new field is optional, and absent means today's agent step.
- In-flight tasks keep their flat snapshots. Their prompts change only where new step kinds appear, and resumed
  sessions keep their original system prompt anyway.
- Every normalizer must keep the new fields:
  - server: `normalizeSteps`, `stepKey`, `normalizeTaskRoutine`, the optimizer schema / re-attach by id, `applySuggestion`, the suggester's `NewRoutineDraft`;
  - web: step-editor `cleanSteps`, routines `stepDiff` / `stepsKey`, new-task `snapshotOf`.
  - The unit tests pin this ("round-trips use/script").
- Risk: a browser page still open on the old build could save a routine and drop scripts. Mitigation: on `PATCH`, the
  server keeps a step's `use`/`script` when the incoming step (same id) lacks the field and the client didn't send
  `steps` with a `kinds: true` marker. Simpler alternative: accept the risk, since the app is single-user and a
  restore exists. Recommended: accept it.
- Seeds stay as they are. One example nested routine is added only if the owner wants it.

## 6. Owner decisions (2026-11-14)
1. **Agent changes to routines: fully automatic** — apply at once, scripts included, run unattended; guard + fallback +
   Restore are the safety net.
2. **Nested version: follow the child's latest**; a running task keeps what it started with; pinning optional.
3. **Autopilot: yes** — the server runs leading and fully scripted steps with no agent.
4. **Library curation by the Dull agent: daily** (plus on demand).

## 7. Follow-ups (not in the core)
- Script inputs and outputs: `{{param}}` placeholders, and passing one script's output to the next step.
- Exit code 78 = "not needed" (skip) for conditional steps.
- Per-step script stats: runs, success %, time saved. An automation % per routine and project.
- Scheduled routines (cron) running fully scripted routines with no task form.

## 8. Build plan — **built 2026-11-14** (M1–M3) (milestones; each ends with its checks green, a commit, `request_restart` for server changes, `npm run build` for web)
Shared pure helpers in **`shared/routineTree.ts`** (runtime module, imported by the server via `../../shared/routineTree.ts`
and the web via `@shared/routineTree`): `stepKind`, `resolveTree` (refs → dotted-id tree, depth/cycle guard),
`flatSteps`, `rollUp`, `stepCounts` (scripted/nested), `findCycle`. Server Vitest covers them.

**M1 — Nested routines, end to end** (contract first, then server ∥ web)
- Contract: `RoutineStep.use / script / steps`, `StepScript`, `StepState.via`, `RoutineVersion.by / taskId`.
- Server: normalizers keep the fields (§5 list); save rejects cycles / depth > 3 / unknown or archived child; the task's
  snapshot is resolved at start (dotted ids, `use.version` recorded), `Task.steps` gets every node; `applyProgress` closes
  a parent's open children and rolls parents up; prompt lists nested steps indented with their ids (+ child guidelines);
  optimizer and suggester keep `use`/`script` by id.
- Web: `StepLines` (top level, roll-up + marker), `StepsTracker` tree (run page + node panel), `RoutineTile` /
  `RoutineCard` collapsible nested rows + counts, routine detail tree + "Used in", `StepEditor` kind switch (Agent |
  Script | Routine; script fields are plain data until M2), task-only editor keeps nested rows opaque.
- Verify: server + web type-check, lint, Vitest (round-trips, cycles, resolve ids, roll-up, cascade, editor reducer);
  throwaway server: save a nested routine, start a Haiku task on it, steps tracker shows the tree. Owner review (s4).

**M2 — Scripted steps + autopilot**
- `server/src/scripts.ts`: run one step (bash = Git Bash / pwsh; guard check; scrubbed env + `DULL_*`; cwd in the
  project; timeout; output tail capped; tree kill on stop / restart) → `TaskEvent { kind: "script" }` + step state (`via`).
- `run_script { stepId }` coordinator tool (chains following script steps until an agent step, a failure or an
  ask-before); autopilot at start (leading script steps; an all-script routine finishes Done with no session); fallback
  text into the coordinator's first message / tool result.
- Web: script badge + `exit 0 · 12s` on tracker rows, run-feed script row, output sheet; editor Script fields live.
- Verify: Vitest (runner: ok / exit 1 / timeout / guard block; chain + autopilot planning pure); e2e (Haiku): an
  all-script routine finishes with no agent; a failing script falls back to the agent.

**M3 — Self-improvement loop**
- Coordinator tools `list_routines`, `get_routine`, `save_routine`; Dull agent gets `get_routine` + `save_routine`;
  versions carry `by: "agent"` + task; retro rule in the prompt (tasks with a routine).
- `POST /api/routines/:id/restore { version }`; library "Recent changes" strip + Restore; agent versions marked.
- Daily curation: `Settings.curation { enabled, at: "04:00" }`, scheduler wakes the Dull agent with the day's
  routine outcomes; `lastCurationAt` persisted; Settings row.
- Verify: Vitest (save_routine validation, restore, curation due-time); e2e (Haiku): a coordinator saves a script step.
