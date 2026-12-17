# The Claude accounts extension (`accounts`): design notes

For contributors: the web side of the Claude accounts feature (more than one Claude login on the server computer), the
extension `accounts` (docs/EXTENSIONS.md). How to use it: `docs/guide/claude-accounts.md`. The web part is
`web/src/extensions/accounts/` (bare file names below are there): `index.tsx` registers it, `parts.tsx` fills the core's
slots, and the task's fields are `Task.ext.accounts` `{ accountId, lock, switch }` (`acct`). The product rules are PRODUCT
§24; the server map is `CODEMAP.md` beside this file. The core's own design notes (`docs/DESIGN.md`) leave the account
parts to this file.

## 1. Setup and limits in the public docs

- `README.md` "Safety": Settings › Claude accounts shows whether Claude Code is signed in and adds the server computer's
  other logins, with the notice on using only your own accounts (the same words in the guide and in the Settings group)
  and a link to `LEGAL.md` ("Several Claude accounts": Auto starts off for every new account, d-0197).
- `docs/MAC-SERVER.md` "Needs": the login Claude Code has on the server computer is Dull's **Main** Claude account; more
  logins are added in Settings › Claude accounts, each in its own config folder and logged in once from Terminal; an API
  key or token in the server's environment stays Main's only. "Credentials guard": an extra account's folder links the
  global `~/.claude/settings.json`, so the guard hook covers its sessions too, and Dull adds that folder's login files to
  the guard's protected paths (they stay when the account is removed).
- `docs/MACHINES.md` §1: Claude accounts are not on a paired machine (it keeps its own single login; its tasks show no
  account controls and every account request for them is refused); its own plan limit holds the task as on this PC with
  one account, never switching (`limitWait.machineId`; an account's wait on this PC: `limitWait.loginKey` = the account's
  id). §8: the paired-machine case of the e2e `limits` group checks "held without a switch".

## 2. Routes and shell (adds to docs/DESIGN.md §2)

- `/settings`: the group Claude accounts `#g-accounts` (2026-11-23): Main and the extra accounts, "Add an account" opens
  `AddAccountPanel` (a panel, no route).
- Desktop sidebar: the mini meters at the bottom show, with 2+ Claude accounts, one weekly meter per account.

## 3. Screens and components (adds to docs/DESIGN.md §5)

**Claude accounts (2026-11-23; not in the mock; PRODUCT §24)**: helpers in `accounts.ts` (`accountsOf` = `AppState.ext.accounts`'s
list, `acct`, `showsAccounts` = 2+ accounts and, given a task, a task on this PC; `taskAccountName`, `roomLine` "5 h 42% ·
week 61%", `LOGIN` labels and tones, `whoLine`, `loginCommands` (null for a folder that isn't the shared `plainFolder`:
`ODD_FOLDER_TEXT` shows instead), `signInEnd`, `keepsReserve`, `autoAccount` /
`newTaskAccount` = the account Auto would pick, on `shared/extensions/accounts/accounts.ts`; `accountNeeds`; `limitText` is
the core's `lib/planLimit.ts`), the seam's pure hooks in `hooks.ts` (`needsCount`, `taskParts`, `draftExt`,
`formAccount`). The held line's helpers are the core's (`lib/planLimit.ts` `heldNote` / `queuedWaitLine` /
`canResumeNow`): the account's name comes from `limitWait.name`, which the server's gate sets.
**Settings** (slot `settings.section`): `AccountsSection.tsx` (group "Claude accounts" `#g-accounts` + `InfoTip`; per
account a row: `IconChip UserRound`, name (+ a "Main" `Tag` once Main is renamed), `StatusDot` + login label (red "At its
limit · resets 17:00"), `whoLine`, Main's "Pages and connectors · keeps 15% free" (only while the reserve is on) or an
extra's "Main does pages and connectors for tasks here", with 2+ accounts the Auto line ("In Auto", "Not in Auto", an
extra's "Not in Auto · only tasks pinned to it"), "Sign-in ends 21 Dec" (amber within 3 days), the folder in mono, amber
"N shared files need repair" + Repair, a ⋯ menu Rename (inline `RenameForm`) / Check again / Use in Auto / Log in… /
Remove… (two taps); turning Use in Auto on asks first in a `ResponsivePanel` ("Use Work in Auto?": what Auto does and
Anthropic's terms, ghost Cancel, primary "Turn on"; off asks nothing, d-0197); then an "Add an account" row) and
`AddAccountPanel.tsx` (a `ResponsivePanel` of numbered `Step`s: name + folder (a folder that isn't `plainFolder` shows
`FOLDER_CHARS_TEXT` and can't be created; a line says a new account starts outside Auto), Create, the login commands
(`LoginCommands.tsx`, copy buttons, macOS / Linux | Windows (PowerShell) switch), "Waiting for login…", "Logged in as …";
`loginFor` opens it at the login step).
**Dashboard**: `AccountUsage.tsx` (slot `dashboard.usage`; one account = the core's `PlanUsage`) with 2+ accounts = one row
per account (name, plan tag, "2 tasks"; on phones an extra shows only its 5-hour and weekly meters plus any amber or red
one), a login problem's row holds its fix instead of meters, red "At its limit · resets 17:00" over the meters, Main's
reserve as a neutral tick at 85% (`PlanMeters tick`) on the windows Auto counts while `keepsReserve`.
`AccountNeedCard.tsx` (slot `dashboard.needs`, `parts.tsx` `NeedCards`; NeedsYouCard's layout): every account at its
limit (red, no action; also with one account, in place of the core's `PlanLimitCard`), and with 2+ accounts a login to fix
(amber, a failed check red; `LoginCommands` + Check again) and a sign-in ending soon (amber).
**Task account**: `TaskAccountControls.tsx` (slots `task.badge` and `task.controls`; nothing unless `showsAccounts`) =
`TaskAccountChip.tsx` (neutral pill, icon + name, max 88px, a 44px hit area; `Shuffle` on Auto, `UserRound` when pinned
(`ext.accounts.lock`), label "… (Auto)" / "… (pinned)"; amber "Second · Logged out" when its login can't be used; no lock
button since 2026-11-25: the picker pins); `AccountPicker.tsx` (`ResponsivePanel` "Claude account", sub "A change applies
at the next good moment.": an Auto row, then one row per account with `roomLine` and its `StatusDot`; marks Current /
Current · Pinned / Moving here); `AccountSwitchLine.tsx` (slot `task.notice`, while `ext.accounts.switch` is pending: `bg-fill`
pill, `UserRound`, "Moving to Second at the next good moment" / "… once the agent is ready" / "… now", Now + Cancel,
hidden while typing; `compact` = the text only). The chip shows on `LiveTree` task rows, the graph's task node and
`TaskRow` (`task.badge`), the controls in the `TaskPanel` header and the Run header (`task.controls`), the line in the task
panel, above the Run page's dock, and compact on tree rows and graph nodes (`task.notice`). The held line (d-0132, the
core's `heldNote`: "Held by the usage limit · checking every minute · resets 17:00", pinned with 2+ accounts "Held by
Second's usage limit · …", a paired machine's own login "Held by Mac's usage limit · …"; no checking part when Dull can't
check that login; `queuedWaitLine`) takes the note slot on task rows, the tree, graph nodes, the task panel and the run
header, and wraps on phones. The core's `components/HeldStrip.tsx` (the held line + Resume now, like ScheduleStrip) sits
above the dock on the Run page and above the task panel's tabs; their status pills then read the short "Held by Second's
usage limit". Its `ResumeNowButton` (one tap, doesn't open the tile's link): tree rows under the sub line, graph task nodes
beside the held line; hidden while the task's machine can't take it. Task rows have no button (a tap opens the panel with
the strip).
**New task**: `AccountSwitch.tsx` (slot `newTask.option`, `parts.tsx` `AccountOption`: "Account" `Segmented` Auto | Main |
Second under "Runs on"; a `NativeSelect` pill beyond three or while a login has a problem, that account listed with its
login label but not pickable); `AccountMenu.tsx` (slot `newTask.menu`): the `StartBar` menu's "Account" radio block. The
pick goes out as `ext.accounts { accountId }` (`hooks.ts` `draftExt`; the menu PATCHes a saved draft: `api.ts` `usePinDraft`).
**Main jobs**: `MainJobRow.tsx` (`rows: { main_job: JobRow }`: the Run feed and a Messages thread; a neutral kind chip, "Main
job: …" in up to 3 lines (red when it failed), a working dot + Stop while it runs, else its time; a connector job's
result file name under it, hover = the path, a tap copies it). Its words are `shared/extensions/accounts/mainJobs.ts`
`mainJobText`, also the server's row text (`mainJobLine`), which the task panel's Activity tab shows (plain: no tone).
**M4**: the core's `app/SidebarFoot.tsx` with `parts.tsx` `SidebarWeeks` (slot `sidebar.usage`; desktop, 2+ accounts: a
"Weekly use" caption, then a row per account: name (truncates, full name in the title), weekly meter with the pace caret
and tone, red with "At its limit · resets 17:00", a login problem in its amber / red; the plan text hidden); Settings
About `parts.tsx` `AboutLogin` (slot `about.login`, in place of the core's `ClaudeLoginRow`: one sub line per account:
"<name> · email · Plan · Sign-in ends 21 Dec"); Settings → Models "High usage" `parts.tsx` `UsageLine` (slot
`settings.usageLine`: "This week Main 40% · Second 20%", tone = the week of `autoAccount`'s pick, none = red); New task's
reset chip `parts.tsx` `ResetChip` (slot `newTask.resetChip`: the core's `usageResetChip` named "Second resets 17:00" for
`newTaskAccount`); the Run header puts its sideways scroller and the `task.controls` slot in one wrapping row, so on a
phone the chip drops to a second line whole.

## 4. Product rule the UI must honour (adds to docs/DESIGN.md §6)

- **Claude accounts** (PRODUCT §24): every account bit (chip, picker, switch line, Account row and menu block,
  per-account rows and lines) shows only with 2+ accounts and only for tasks on this PC; with one account the app
  looks as before, except Settings › Claude accounts (Main + Add an account). The account chip is neutral; problems
  (a login to fix, a sign-in ending, an account at its limit) are amber or red only.
