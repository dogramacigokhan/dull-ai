// The small parts this extension puts into the core's slots (index.tsx registers them). Each shows the core's own
// default with one account, so one login looks as it does without the extension.
import { ACCOUNTS_EXT } from "@shared/extensions/accounts/accounts";
import type { ClaudeAccount, MainJob } from "@shared/extensions/accounts/types";
import type { Usage } from "@shared/types";
import { Fragment } from "react";
import type { Tone } from "@/components/status";
import type { ExtRowProps, SlotProps, UsageFootRow } from "@/ext";
import { ClaudeLoginRow, HighUsageRow, PlanHighUsage, SettingRow } from "@/features/settings";
import { percent } from "@/lib/format";
import { useAppState } from "@/lib/state";
import { paceHint, usageRows } from "@/lib/usage";
import { useNow } from "@/lib/useNow";
import { AccountNeedCard } from "./AccountNeedCard";
import { AccountsSection } from "./AccountsSection";
import {
  accountNeeds,
  accountsOf,
  autoAccount,
  limitText,
  LOGIN,
  newTaskAccount,
  serverOnWindows,
  showsAccounts,
  signInEnd,
  whoLine,
} from "./accounts";
import { AccountSwitch } from "./AccountSwitch";
import { useAccounts } from "./api";
import { formAccount, type DraftPick } from "./hooks";
import { MainJobRow } from "./MainJobRow";

/** The weekly window (S5 Usage.windows); no figure once its reset time has passed. */
const weekOf = (usage: Usage, now: Date) => usageRows(usage, now).find(({ key }) => key === "seven_day");

/**
 * Settings: the Claude accounts group. Loaded with the app, not lazily: it is there when the page first renders, so
 * `/settings#g-accounts` scrolls to it and the groups after it don't move.
 */
export function SettingsGroup({ dataDir }: SlotProps["settings.section"]) {
  const accounts = useAccounts();
  return <AccountsSection accounts={accounts} dataDir={dataDir} />;
}

/** Settings → Models → High usage with 2+ accounts: each account's week, in the tone of the account Auto would pick. */
export function UsageLine({ usage }: SlotProps["settings.usageLine"]) {
  const accounts = useAccounts();
  const now = useNow(60_000);
  if (accounts.length < 2) return <PlanHighUsage usage={usage} />;
  // none (a new task would wait) = red
  const picked = autoAccount(accounts, now);
  const tone = picked ? (weekOf(picked.usage, now)?.tone ?? "neutral") : "red";
  const weeks = accounts.flatMap((a) => {
    const fraction = weekOf(a.usage, now)?.fraction;
    return fraction == null ? [] : [{ id: a.id, name: a.name, fraction }];
  });
  return (
    <HighUsageRow
      tone={tone}
      sub={
        weeks.length > 0 && (
          <span className="whitespace-normal">
            This week{" "}
            {weeks.map((w, i) => (
              <Fragment key={w.id}>
                {i > 0 && " · "}
                {w.name} <span className="num">{percent(w.fraction)}</span>
              </Fragment>
            ))}
          </span>
        )
      }
    />
  );
}

/**
 * Settings → About → Claude login with 2+ accounts: one line per account: name, email, plan, sign-in end (amber within
 * 3 days).
 */
export function AboutLogin({ usage }: SlotProps["about.login"]) {
  const accounts = useAccounts();
  const now = useNow(60_000);
  if (accounts.length < 2) return <ClaudeLoginRow usage={usage} />;
  return (
    <SettingRow
      title="Claude login"
      sub={accounts.map((a) => {
        const who = whoLine(a.status) || LOGIN[a.status.login].label;
        const end = signInEnd(a.status.loginExpiresAt, now);
        return (
          <span
            key={a.id}
            className="block whitespace-normal"
            title={[a.name, who, end?.text].filter(Boolean).join(" · ")}
          >
            <span className="font-[550] text-ink-2">{a.name}</span> · {who}
            {end && (
              <>
                {" · "}
                <span
                  data-tone={end.warn ? "amber" : undefined}
                  className={end.warn ? "text-tone-ink" : undefined}
                >
                  {end.text}
                </span>
              </>
            )}
          </span>
        );
      })}
    />
  );
}

/**
 * An account's weekly meter (pace caret and tone); red with "At its limit · resets 17:00" while it is out, amber or red
 * with its login label while its login is a problem.
 */
function accountWeek(a: ClaudeAccount, now: Date): UsageFootRow {
  const week = weekOf(a.usage, now);
  const login = LOGIN[a.status.login];
  const limit = limitText(a, now);
  const problem: { tone: Tone; hint: string } | null = limit
    ? { tone: "red", hint: limit }
    : login.tone === "amber" || login.tone === "red"
      ? { tone: login.tone, hint: login.label }
      : null;
  return {
    key: a.id,
    label: a.name,
    name: `${a.name} · week`,
    value: week?.fraction ?? null,
    tone: problem?.tone ?? (week && week.tone !== "neutral" ? week.tone : undefined),
    marker: week?.pace?.elapsed,
    hint: problem?.hint ?? (week && paceHint(week)),
  };
}

/** The sidebar's foot with 2+ accounts: a "Weekly use" caption, then one row per account. */
export function SidebarWeeks({ now, plan, rows }: SlotProps["sidebar.usage"]) {
  const accounts = useAccounts();
  return accounts.length >= 2
    ? rows(
        accounts.map((a) => accountWeek(a, now)),
        "Weekly use",
      )
    : rows([plan]);
}

/** Dashboard → Needs you: the accounts' items (accountNeeds), one card each. */
export function NeedCards({ now }: SlotProps["dashboard.needs"]) {
  const state = useAppState((s) => ({
    accounts: accountsOf(s),
    tasks: s.tasks,
    dataDir: s.about.dataDir,
  })).data;
  if (!state) return null;
  const windows = serverOnWindows(state.accounts, state.dataDir);
  return accountNeeds(state.accounts, state.tasks, now).map((need) => (
    <AccountNeedCard
      key={need.key}
      need={need}
      single={state.accounts.length < 2}
      windows={windows}
      now={now}
    />
  ));
}

/** New task: the Account option under the project, with 2+ accounts and a task on this PC. */
export function AccountOption({ draft, local, ext, setExt }: SlotProps["newTask.option"]) {
  const accounts = useAccounts();
  if (!local || !showsAccounts(accounts)) return null;
  return (
    <AccountSwitch
      accounts={accounts}
      value={formAccount(ext, draft, accounts)}
      onChange={(accountId) => setExt(ACCOUNTS_EXT, { accountId } satisfies DraftPick)}
    />
  );
}

/** New task → At a time: the reset chip of the account the task would run on ("Work resets 17:00"). */
export function ResetChip({ draft, ext, local, usage, now, chip }: SlotProps["newTask.resetChip"]) {
  const accounts = useAccounts();
  const runsOn =
    local && showsAccounts(accounts)
      ? newTaskAccount(accounts, formAccount(ext, draft, accounts), now)
      : null;
  return runsOn ? chip(runsOn.usage, runsOn.name) : chip(usage);
}

/** The run feed's and a thread's row of a Main job (its ext rows of type "main_job": data = the job's latest state). */
export function JobRow({ row, at, taskId, where }: ExtRowProps) {
  return (
    <MainJobRow
      job={row.data as MainJob}
      at={at}
      taskId={taskId}
      className={where === "thread" ? "w-full max-w-[560px] self-center rounded-[18px] bg-fill" : undefined}
    />
  );
}
