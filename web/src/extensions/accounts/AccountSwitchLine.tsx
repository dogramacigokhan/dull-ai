import type { Task } from "@shared/types";
import { UserRound } from "lucide-react";
import type { ComponentProps } from "react";
import { acct, showsAccounts, switchTargetName } from "./accounts";
import { cn } from "@/lib/utils";
import { useAccounts, useCancelAccountSwitch, useSwitchAccount } from "./api";

export function AccountSwitchLine({
  task,
  compact,
  className,
}: {
  task: Task;
  compact?: boolean;
  className?: string;
}) {
  const accounts = useAccounts();
  const switchNow = useSwitchAccount(task.id);
  const cancel = useCancelAccountSwitch(task.id);
  const fields = acct(task);
  const next = fields.switch;
  if (!next || !showsAccounts(accounts, task)) return null;
  const name = switchTargetName(accounts, fields);
  if (compact)
    return <span className={cn("truncate text-[13px] text-ink-3", className)}>Moving to {name}</span>;

  const text =
    next.when === "now"
      ? `Moving to ${name} now`
      : next.phase === "asked"
        ? `Moving to ${name} once the agent is ready`
        : `Moving to ${name} at the next good moment`;
  const busy = switchNow.isPending || cancel.isPending;
  return (
    <div
      className={cn(
        "flex min-h-10 min-w-0 items-center gap-2.5 rounded-[20px] bg-fill py-1 pr-2 pl-3.5 text-[13px] leading-[1.3] text-ink-2 keyboard:hidden",
        className,
      )}
    >
      <UserRound aria-hidden className="flex-none text-ink-3 [--icon:15px]" />
      <span role="status" className="line-clamp-2 min-w-0 flex-1">
        {text}
      </span>
      <span className="flex flex-none items-center gap-0.5 text-ink-4">
        {next.when !== "now" && (
          <>
            <TextButton
              disabled={busy}
              aria-label="Move now (stops running sub-agents)"
              title="Stops running sub-agents"
              onClick={() => switchNow.mutate({ to: next.to, when: "now" })}
            >
              Now
            </TextButton>
            <span aria-hidden>·</span>
          </>
        )}
        <TextButton disabled={busy} onClick={() => cancel.mutate()}>
          Cancel
        </TextButton>
      </span>
    </div>
  );
}

function TextButton({ className, ...props }: ComponentProps<"button">) {
  return (
    <button
      type="button"
      className={cn(
        "hit-44 inline-flex min-h-8 items-center px-1.5 font-semibold text-ink-2 underline-offset-2 hover:text-ink hover:underline disabled:opacity-50",
        className,
      )}
      {...props}
    />
  );
}
