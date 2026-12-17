import type { ClaudeAccount } from "@shared/extensions/accounts/types";
import type { Task } from "@shared/types";
import { Check, Shuffle, UserRound } from "lucide-react";
import type { ReactNode } from "react";
import { toast } from "sonner";
import { IconChip } from "@/components/IconChip";
import type { IconType } from "@/components/labels";
import { ResponsivePanel } from "@/components/ResponsivePanel";
import { StatusDot } from "@/components/StatusDot";
import { acct, LOGIN, roomLine, switchTargetName } from "./accounts";
import { cn } from "@/lib/utils";
import { useSwitchAccount } from "./api";

const AUTO = "auto";

/** Mount it with a fresh key per opening. */
export function AccountPicker({
  task,
  accounts,
  open,
  onOpenChange,
}: {
  task: Task;
  accounts: readonly ClaudeAccount[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const pick = useSwitchAccount(task.id);
  const fields = acct(task);
  const current = fields.accountId ?? AUTO;
  const target = fields.switch?.to;
  const chosen = fields.lock ? (target ?? current) : AUTO;
  const selected = pick.isPending ? pick.variables.to : chosen;
  const markOf = (id: string) =>
    id === target
      ? "Moving here"
      : id === current
        ? fields.lock && !target
          ? "Current · Pinned"
          : "Current"
        : null;
  const choose = (to: string) => {
    if (pick.isPending) return;
    pick.mutate(
      { to },
      {
        onSuccess: (next) => {
          onOpenChange(false);
          const moving = acct(next).switch;
          if (moving && moving.to !== target)
            toast(`Moving to ${switchTargetName(accounts, acct(next))} at the next good moment`);
        },
      },
    );
  };

  return (
    <ResponsivePanel
      open={open}
      onOpenChange={onOpenChange}
      title="Claude account"
      sub="A change applies at the next good moment."
    >
      <div className="flex flex-col gap-0.5">
        <PickRow
          icon={Shuffle}
          name="Auto"
          detail="Dull may move it to the account with the most room."
          mark={markOf(AUTO)}
          current={current === AUTO}
          chosen={chosen === AUTO}
          selected={selected === AUTO}
          onPick={() => choose(AUTO)}
        />
        {accounts.map((a) => {
          const login = LOGIN[a.status.login];
          const room = roomLine(a.usage);
          const problem = a.status.login !== "ok";
          return (
            <PickRow
              key={a.id}
              icon={UserRound}
              name={a.name}
              detail={
                (problem || room) && (
                  <>
                    {problem && (
                      <>
                        <StatusDot tone={login.tone} live={login.live} className="size-[7px]" />
                        <span className="flex-none">{login.label}</span>
                        {room && <span aria-hidden>·</span>}
                      </>
                    )}
                    {room && <span className="num truncate">{room}</span>}
                  </>
                )
              }
              mark={markOf(a.id)}
              current={current === a.id}
              chosen={chosen === a.id}
              selected={selected === a.id}
              disabled={problem}
              onPick={() => choose(a.id)}
            />
          );
        })}
      </div>
    </ResponsivePanel>
  );
}

function PickRow({
  icon,
  name,
  detail,
  mark,
  current,
  chosen,
  selected,
  disabled,
  onPick,
}: {
  icon: IconType;
  name: string;
  detail: ReactNode;
  mark: string | null;
  current: boolean;
  chosen: boolean;
  selected: boolean;
  disabled?: boolean;
  onPick: () => void;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      aria-current={current ? "true" : undefined}
      onClick={onPick}
      className={cn(
        "grid min-h-[52px] w-full grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3 rounded-lg px-3 py-2 text-left transition-colors duration-(--dur-1) hover:bg-fill",
        selected &&
          "bg-[color-mix(in_oklab,var(--accent)_12%,var(--pop))] hover:bg-[color-mix(in_oklab,var(--accent)_12%,var(--pop))]",
        "disabled:cursor-not-allowed disabled:opacity-55 disabled:hover:bg-transparent",
      )}
    >
      <IconChip icon={icon} size="sm" />
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="truncate text-[15px] leading-tight font-[550] text-ink">{name}</span>
        {detail && (
          <span className="flex min-w-0 items-center gap-1.5 text-[13px] leading-tight text-ink-3">
            {detail}
          </span>
        )}
      </span>
      {mark ? (
        <span
          className={cn(
            "flex items-center gap-1 text-xs font-semibold whitespace-nowrap [--icon:16px]",
            chosen ? "text-accent-ink" : "text-ink-3",
          )}
        >
          {mark}
          {chosen && <Check aria-hidden />}
        </span>
      ) : (
        <span />
      )}
    </button>
  );
}
