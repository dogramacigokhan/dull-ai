# The Claude accounts extension (`accounts`): code map

For contributors: where the code of the Claude accounts feature (the extension `accounts`) lives. The core reaches it only
through the extension seam (`docs/EXTENSIONS.md`, `server/src/extensions.ts`). Bare file names are under
`server/src/extensions/accounts/`. When a function moves or is renamed, fix its line here in the same commit. Web and setup
notes: `DESIGN.md` beside this file; how to use it: `docs/guide/claude-accounts.md`.

## Folders
- `server/src/extensions/accounts/`: the server side (below). `shared/extensions/accounts/`: its contract, `types.ts`
  (`ClaudeAccount`, `AccountsTask` = `Task.ext.accounts` `{ accountId, lock, switch }`, `AccountsState` = `AppState.ext.accounts`
  `{ accounts }`, `TaskAccountSwitch`, `MainJob`), `accounts.ts` (`ACCOUNTS_EXT`, `MAIN_ACCOUNT`, room per account and Auto's
  reserve, pure: the server decides with them, the web shows the same pick; `plainFolder` + `FOLDER_CHARS_TEXT`: the folder
  characters an extra may have, the server's add check and the web's login commands) and `mainJobs.ts` (`MAIN_JOB_ROW`,
  `mainJobText` / `mainJobLine`: a job's words, alike in the server's row text and the web's job row).
- `web/src/extensions/accounts/`: the web side (`index.tsx` registers it: `registerWebExtension`; `parts.tsx` its slot parts,
  `api.ts` the `/api/x/accounts` calls, `accounts.ts` + `hooks.ts` the pure helpers, `MainJobRow.tsx` the Main job rows,
  `shots.mjs` its screenshot scenes).
- Tests: `server/test/extensions/accounts/` (unit: each registers the default export with `registerExtension`, and calls
  `wire()` when it needs the core hooks; tests that import agent.ts import it before the extension's modules), `server/test/e2e/extensions/accounts/cases.ts` (groups `accounts`
  and `accounts-limits`, loaded with `DULL_EXTENSIONS` = `server/src/extensions` and `DULL_E2E_ACCOUNT_ENV=keep`).

## The extension (`index.ts`)
- `accountsExtension` (default export, id `accounts`): `init` (before `recover`: `migrateTask` moves a task's `ext.harbor`
  (the id before d-0197, `OLD_ACCOUNTS_EXT`; an `ext.accounts` already there wins) and an older task's top-level
  `accountId` / `accountLock` / `accountSwitch` into `ext.accounts` and its `accountWait` into `limitWait` with a `loginKey`;
  `mainJob.ts` `stopStaleJobs`; `store.ts` `restoreLogin`; then `wire()` and `setPageRouter(routePage)`), `started` (`initAccounts`, `initAccountLogins`, `initAccountLimitCheck`), `routes` (one
  Router under `/api/x/accounts`: `accountRoutes`, `mainJobRoutes`, `POST /tasks/:id/account` = `requestTaskAccount`,
  `DELETE /tasks/:id/account-switch` = `cancelTaskAccountSwitch`), `state` (`{ accounts: listAccounts() }`), `connected`
  (`accountUsageOnConnect`), `taskFields` (`taskAccountPatch`; a draft on a paired machine drops the account; a PATCH that
  changes the pin of a started task adds `accountSwitch.ts` `lockRow`, a new pin `lockCancelsSwitch`, both as its after-save
  step, once the core saved the task), `draftFrom` (a
  pinned task's draft keeps its account), `toMachine`, `busy` (a pending switch), the queue hooks (`gate`, `limitPush`,
  `resumeNow`) and the session hooks from `accountSession.ts`, `helperEnv` (the helper account's env, its rate limits to
  `store.ts` `recordRateLimit`), `dullTools` (`dullTools.ts` `dullAccountTools` with two accounts or more).
- `wire()`: the hooks in core registries outside `ServerExtension`, set only by `init` (no module here registers at import):
  `addCoordinatorTools` (`accountSession.ts` `coordinatorAccountTools`, `mainJob.ts` `mainJobTools`), `addSessionEndHook`
  (`mainJob.ts` `stopSessionJobs`), `onLogin` (`accounts.ts` `copyMainLogin`), `setLoginName` (`accounts.ts` `mainName`),
  `setReadUnwatched` (`accountLogins.ts` `readUnwatched`), `onLimitsChanged` (the extension's state as SSE `ext`).
- `store.ts`: `adb` (`data/accounts.json`: the list, Main first = the server's login, its usage = `db.usage` itself),
  `newAccountStatus`, `markAccountOut`, `recordRateLimit` (a rate_limit_event of one account), `restoreLogin` (`db.login`
  shows Main's saved status until the first check); a change calls the core's `limitsChanged` (its state follows: `wire`). `taskExt.ts`: `acct(t)` / `setAcct(t, patch)`, the only way to
  `Task.ext.accounts`.

## Modules
- `accountSession.ts`: the session's account and the switch, reached by the core only through this extension's hooks and using agent.ts's session API (per session `{ accountId, ask }` = `SessionRef.data`; identity = the session's). The account a session opens on (`pickFor`, `openAccount`: a switch's target only while usable, checked again at the open, else Main's fallback for a pinned task and Auto's pick for an unpinned one; `lastRanOn`/`ranOn`, `sessionPlan`, `promptLines`), `toolGate` (sub-agent and page-tool denials, a confirmed switch's denial, the page router: `setPageRouter`, the extension's `init` sets it to `mainJob.ts` `routePage`), `sessionAccount`, `accountToolsOn` (the coordinator's account tools only with 2+ accounts in Auto: `autoAccounts`; `switch_account` lists only those), rate limits (`rateLimit`, `nearLimit`: an unpinned task near its limit switches at its next turn end), `limitHit` (marks the account out; `takeOver` switches or drops), `gate` / `limitPush` (`allOutPush`) / `resumeNow`, the switch (`requestTaskAccount`, `cancelTaskAccountSwitch`, `lockCancelsSwitch`, `planFor`, `applyPlan`, `accountStep` (`decideSwitch` over `switchView`), `cancelSwitch`, `dropSwitch`, `applyNoSession`; a "next" switch never asks the coordinator: it lands at a turn end or settle with nothing running; `interruptForSwitch` = a "now" switch (its deadline: `switchTimers`, cleared by `stopped` at a Stop, Pause or delete), `switchSession` = `relaunch` on the new account), the turn hooks (`quietTurn`, `turnEnd`, `settled`, `holdsMessages`, `blocksHandoff`, `recheck`, `stoppedAgents`: the sub-agents the interrupt stopped, for the switch and limit notes) and the coordinator's `switch_account` / `confirm_account_switch` (`coordinatorAccountTools`, added by `index.ts` `wire`).
- `accountAuto.ts`: Auto mode across accounts, pure: `pickAccount` (unpinned: only accounts in Auto, Main the fallback; an account outside Auto runs only tasks pinned to it), `nearLimitSwitch`, `waitsOn(w, a)` (the accounts a wait is for: a named wait its account, an any-account wait those in Auto plus Main), `allOutPush` (the push when no account in Auto, nor Main, has room) + `allOutPushText`, pages and connectors only on Main (`accountToolDenial`, `routedToMain`, `mainJobLine`, `accountChangeNote`), texts. Imports `planLimit.ts`, never the other way.
- `accountLimitCheck.ts`: the limit check across the Claude accounts of this PC (account code on top of `limitCheck.ts`): a `loginCheck` per extra account (`checkOf`; Main's is `loginLimit`), `waitCheckEvery(wait)` (a wait's interval over the out accounts it is for), `resumeAccount`, `afterAccountMeters` (an extra's successful read, called by its reader in `accountLogins.ts`), `initAccountLimitCheck(extraMeters)` at boot (`setLoginCheck`: Main's name and waits; the extras' meter readers).
- `accountLogins.ts`: the extra accounts' meter readers (`extraMeters`: `assist.ts` `planUsage` with the account's env, each read to `accountLimitCheck.ts` `afterAccountMeters`; `accountUsageOnConnect`, `readUnwatched`) and wake-up loops (`accountPing`), `initAccountLogins`; never the Main account (it is the server's login).
- `accounts.ts`: Claude accounts of this computer (data in `store.ts` `adb`): list, env per account (`agentEnv(id, base = baseEnv())` = the base + the account's folder), login checks of the extras, REST routes (`accountRoutes`: under `/api/x/accounts`; `createAccount`: a new account starts outside Auto, a folder that isn't `plainFolder` is refused with `FOLDER_CHARS_TEXT`; `deleteAccount`: forgets it, its folder and guard entries stay), `taskAccountPatch` (the `ext.accounts` part of POST / PATCH tasks: `{ accountId?, lock? }`). Main's status is a copy of `db.login` (`copyMainLogin`, the `onLogin` hook; `refreshStatus("main")` = `checkLogin`); `mainName`.
- `accountSetup.ts`: prepares and checks an extra account's config folder; `readFolderLogin` (its login; a missing folder never runs the CLI); builds its env (`accountEnv`).
- `accountSwitch.ts`: rules and texts for moving a coordinator to another account (`planSwitch`: the coordinator moves only to an account in Auto, the owner and the Dull agent to any; `decideSwitch`).
- `mainJob.ts`: the `main_job` tool runs a separate Main-account session for pages and claude.ai connectors (`runJob`: user settings only, `settingSources: ["user"]`, so no project CLAUDE.md, hooks, `.mcp.json` or local settings run with Main's login; `mainJobTools`; `mainJobRoutes`: its stop route; `stopSessionJobs`: a session's jobs end with it; `stopStaleJobs`: at boot, jobs the old server ran). Its rows are ext rows (`mainJobRules.ts` `jobRow`: kind `ext`, type `main_job`, key = the job id, `data` = the `MainJob`, `text` = `mainJobLine`; `rowJob` also reads the old `main_job` rows and rows under the old id `harbor`, for `staleJobs`). `routePage`: an off-Main coordinator's own `Artifact` / `ArtifactComments` call as a page job (no job for `edits`; stopped after 50 minutes; never throws; run in the hook's folder when it is inside the work folder: `runJob`'s `route`), the job's own tool_result of that call (`lastPageResult`, verbatim; else the job's answer `withoutDid`) as `guardHook`'s deny reason; each publish's page is remembered per task (`routedPages` / `rememberPage`, file -> url in the notes folder's `routed-pages.json`), so a republish without url gets it, and a publish with a url reads the page first. `mainJobRules.ts`: its pure rules and texts (`routedPlan`, `pageUrlIn`, `routedInstruction`, `routedReason`, `routedUrlLine`, `lastPageResult`, `withoutDid`). `accountAuto.ts` `routedToMain` says which calls are routed.
- `dullTools.ts`: the Dull agent's `list_accounts` and `switch_task_account` (`dullAccountTools`; owner-only: `dullAgent.ts` `ownerOk`).

## What the core keeps for it (generic)
- The session API in agent.ts (`SessionRef`, `relaunch`, `interruptTurn`, `pushNote`, `releaseHeld`, `subAgentsAtWork`,
  `pumpForWaits`, `addCoordinatorTools`, `sessionHandle`, `addSessionEndHook`), `Task.limitWait.loginKey` (the account a
  wait is for), `subAgentMcp.ts` `mcpServersKey(machine, loginKey)`, `claudeLogin.ts` `setLoginName` and `limitCheck.ts`
  `setLoginCheck` (Main's name and the waits Main's check holds: `accountLimitCheck.ts` `initAccountLimitCheck`).
