import { CalendarClock, FolderX, RefreshCw, UserRound, type LucideIcon } from "lucide-react";
import { IconChip } from "@/components/IconChip";
import { NEEDS_SURFACE } from "@/components/NeedsYouCard";
import type { Tone } from "@/components/status";
import { Button } from "@/components/ui/button";
import { PlanLimitCard } from "@/features/dashboard";
import type { AccountNeed } from "./accounts";
import { useCheckAccount } from "./api";
import { cn } from "@/lib/utils";
import { LoginCommands } from "./LoginCommands";

type Look = { tone: Tone; icon: LucideIcon; kind: string; title: string; detail: string };

/**
 * A Needs-you card about the Claude accounts (lib/accounts accountNeeds), in NeedsYouCard's layout: every account at its
 * limit (red; no action, the tasks continue by themselves), a login to fix (amber, a failed check red: the login
 * commands or Check again), a sign-in that ends soon (amber: the login commands and Check again). `single`: one account,
 * named "Claude".
 */
export function AccountNeedCard({
  need,
  single,
  windows,
  now,
}: {
  need: AccountNeed;
  single: boolean;
  /** The Dull server runs on Windows (PowerShell commands). */
  windows: boolean;
  now: Date;
}) {
  if (need.kind === "accounts_out")
    return (
      <PlanLimitCard
        title={single ? "Claude is at its plan limit" : "Every Claude account is at its limit"}
        waiting={need.waiting}
        until={need.until}
        now={now}
      />
    );
  const look = lookOf(need, single, now);
  return (
    <article
      data-tone={look.tone}
      aria-label={`Needs you: ${look.kind.toLowerCase()}`}
      className={cn(
        "relative flex min-w-0 flex-col gap-3 rounded-lg p-4 lg:flex-row lg:gap-6",
        NEEDS_SURFACE,
      )}
    >
      <div className="flex min-w-0 flex-col gap-3 lg:w-64 lg:flex-none">
        <header className="flex min-h-[30px] min-w-0 items-center gap-2.5">
          <IconChip icon={look.icon} size="sm" tone={look.tone} />
          <span className="truncate text-sm font-[650] text-tone-ink">{look.kind}</span>
        </header>
        <h3 className="text-base leading-[1.3] font-[650] tracking-[-0.01em] [overflow-wrap:anywhere]">
          {look.title}
        </h3>
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-3">
        <p className="text-sm text-ink-2 [overflow-wrap:anywhere]">{look.detail}</p>
        <Fix need={need} windows={windows} />
      </div>
    </article>
  );
}

type LoginNeed = Exclude<AccountNeed, { kind: "accounts_out" }>;

function lookOf(need: LoginNeed, single: boolean, now: Date): Look {
  const { account } = need;
  const who = single ? "Claude" : account.name;
  if (need.kind === "account_signin") {
    const ended = Date.parse(account.status.loginExpiresAt ?? "") <= now.getTime();
    return {
      tone: "amber",
      icon: CalendarClock,
      kind: "Sign-in",
      title: `${who}'s ${need.ends.charAt(0).toLowerCase()}${need.ends.slice(1)}`,
      detail: `Log in again${ended ? "" : " before then"}, in a terminal on the computer Dull runs on:`,
    };
  }
  switch (need.problem) {
    case "logged_out":
      return {
        tone: "amber",
        icon: UserRound,
        kind: "Claude login",
        title: `${who} is logged out`,
        detail: "Log in again, in a terminal on the computer Dull runs on:",
      };
    case "folder_missing":
      return {
        tone: "amber",
        icon: FolderX,
        kind: "Claude login",
        title: `${who}'s folder is missing`,
        detail: account.configDir
          ? `Dull can't find ${account.configDir}. Check again to set it up again.`
          : "Dull can't find this computer's Claude folder. Log in again, in a terminal on the computer Dull runs on:",
      };
    case "error":
      return {
        tone: "red",
        icon: UserRound,
        kind: "Claude login",
        title: `${who}'s login check failed`,
        detail: account.status.error ?? "Dull couldn't read the login.",
      };
  }
}

/**
 * The login commands (logged out, sign-in ending, main's folder gone) and Check again (the login read again; an extra's
 * folder set up again).
 */
function Fix({ need, windows }: { need: LoginNeed; windows: boolean }) {
  const check = useCheckAccount();
  const commands =
    need.kind === "account_signin" ||
    need.problem === "logged_out" ||
    (need.problem === "folder_missing" && !need.account.configDir);
  return (
    <>
      {commands && <LoginCommands account={need.account} windows={windows} />}
      <div className="flex flex-wrap gap-2 [&>*]:flex-1 lg:[&>*]:min-w-[120px] lg:[&>*]:flex-none">
        <Button size="sm" disabled={check.isPending} onClick={() => check.mutate(need.account.id)}>
          <RefreshCw aria-hidden />
          Check again
        </Button>
      </div>
    </>
  );
}
