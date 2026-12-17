import { MAIN_RESERVE } from "@shared/extensions/accounts/accounts";
import { taskMachine } from "@shared/folders";
import { LOCAL_MACHINE } from "@shared/runner";
import type { ClaudeAccount } from "@shared/extensions/accounts/types";
import type { Task, Usage } from "@shared/types";
import { ChevronRight, RefreshCw, TriangleAlert } from "lucide-react";
import { useState } from "react";
import { Card } from "@/components/Card";
import { List } from "@/components/List";
import { ResponsivePanel } from "@/components/ResponsivePanel";
import { Button } from "@/components/ui/button";
import { PlanHead, PlanMeters, PlanUsage, type MeterTick } from "@/features/dashboard";
import { useAppState } from "@/lib/state";
import {
  accountsOf,
  acct,
  isMainAccount,
  keepsReserve,
  limitText,
  LOGIN,
  RESERVE_TEXT,
  serverOnWindows,
} from "./accounts";
import { useAccounts, useCheckAccount } from "./api";
import { LoginCommands } from "./LoginCommands";

/** The windows Auto's room counts (server accountRoom): only these show Main's reserve tick. */
const RESERVE_TICK: MeterTick = {
  at: 1 - MAIN_RESERVE,
  note: `Auto keeps ${RESERVE_TEXT}`,
  windows: new Set(["five_hour", "seven_day", "seven_day_opus", "seven_day_sonnet"]),
};

/**
 * The dashboard's plan strip with 2+ Claude accounts (one account: the core's card): one row per account (name instead
 * of "Claude plan", "2 tasks" when tasks work on it), the heads in one column on desktop; on phones an extra account
 * shows only its 5-hour and weekly meters (and any amber or red one). A login problem replaces a row's meters with its
 * fix (Log in: the commands in a panel; Check again); an account at its plan limit gets a red "At its limit · resets
 * 17:00" line over its meters. While Auto keeps Main's reserve (keepsReserve), Main's plan windows show it as a neutral
 * tick at 85% (MAIN_RESERVE).
 */
export function AccountUsage({ usage, now }: { usage: Usage; now: Date }) {
  const accounts = useAccounts();
  if (accounts.length < 2) return <PlanUsage usage={usage} now={now} />;
  const reserve = keepsReserve(accounts, now);
  return (
    <Card flush aria-label="Claude plan usage">
      <List className="lg:grid lg:grid-cols-[max-content_minmax(0,1fr)] lg:gap-x-6">
        {accounts.map((a) => (
          <AccountRow key={a.id} account={a} reserve={reserve && isMainAccount(a)} now={now} />
        ))}
      </List>
    </Card>
  );
}

/** Tasks working on that account now: on this PC, running or waiting. */
const tasksOn = (tasks: readonly Task[], accountId: string) =>
  tasks.filter(
    (t) =>
      acct(t).accountId === accountId &&
      (t.status === "running" || t.status === "waiting") &&
      taskMachine(t) === LOCAL_MACHINE,
  ).length;

function AccountRow({ account, reserve, now }: { account: ClaudeAccount; reserve: boolean; now: Date }) {
  const { usage, status } = account;
  const main = isMainAccount(account);
  const tasks = useAppState((s) => tasksOn(s.tasks, account.id)).data ?? 0;
  const check = useCheckAccount();
  const login = LOGIN[status.login];
  const problem = login.tone === "amber" || login.tone === "red" ? login : null;
  return (
    <div
      role="group"
      aria-label={account.name}
      className="relative flex min-w-0 flex-col gap-2.5 px-4 py-3 lg:col-span-full lg:grid lg:grid-cols-subgrid lg:items-center lg:gap-x-6"
    >
      <PlanHead
        name={account.name}
        plan={usage.plan ?? status.plan}
        tasks={tasks}
        metersAt={usage.metersAt}
        now={now}
      />
      {problem ? (
        <div
          data-tone={problem.tone}
          title={status.error ?? undefined}
          className="flex min-w-0 items-center gap-1.5 text-[13px] font-[550] text-tone-ink [--icon:14px]"
        >
          <TriangleAlert aria-hidden className="shrink-0" />
          <span className="truncate">{problem.label}</span>
          {status.login === "logged_out" ? (
            <LogInButton account={account} />
          ) : (
            <button
              type="button"
              disabled={check.isPending}
              onClick={() => check.mutate(account.id)}
              className={TEXT_BUTTON}
            >
              Check again
            </button>
          )}
        </div>
      ) : (
        <PlanMeters
          usage={usage}
          now={now}
          inList
          trimOnPhone={!main}
          tick={reserve ? RESERVE_TICK : null}
          limit={limitText(account, now)}
        />
      )}
    </div>
  );
}

const TEXT_BUTTON =
  "relative inline-flex shrink-0 items-center gap-0.5 text-ink-2 after:absolute after:-inset-x-2 after:-inset-y-3 after:content-[''] hover:text-ink disabled:opacity-50";

/** "Log in" on a logged-out row: the login commands in a panel. Gone (and the panel with it) once the row is logged in. */
function LogInButton({ account }: { account: ClaudeAccount }) {
  const [open, setOpen] = useState(false);
  const check = useCheckAccount();
  const windows = useAppState((s) => serverOnWindows(accountsOf(s), s.about.dataDir)).data ?? false;
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className={TEXT_BUTTON}>
        Log in
        <ChevronRight aria-hidden />
      </button>
      <ResponsivePanel
        open={open}
        onOpenChange={setOpen}
        title={`Log in to ${account.name}`}
        sub="In a terminal on the computer Dull runs on"
        footer={
          <Button
            variant="primary"
            className="max-sm:flex-1"
            disabled={check.isPending}
            onClick={() => check.mutate(account.id)}
          >
            <RefreshCw aria-hidden />
            Check again
          </Button>
        }
      >
        <div className="flex flex-col gap-3">
          <p className="text-[15px] text-ink-2">
            Run the first command, then type /login, then /exit when it says you are logged in.
          </p>
          <LoginCommands account={account} windows={windows} />
        </div>
      </ResponsivePanel>
    </>
  );
}
