import type { ClaudeAccount } from "@shared/extensions/accounts/types";
import type { Task } from "@shared/types";
import { Shuffle, UserRound } from "lucide-react";
import { useState } from "react";
import { AccountPicker } from "./AccountPicker";
import { acct, LOGIN, taskAccountName } from "./accounts";
import { stopLink } from "./api";

export function TaskAccountChip({ task, accounts }: { task: Task; accounts: readonly ClaudeAccount[] }) {
  const [picker, setPicker] = useState({ open: false, n: 0 });
  const { accountId, lock } = acct(task);
  const name = taskAccountName(accounts, accountId);
  const login = accounts.find((a) => a.id === accountId)?.status.login;
  const unusable = Boolean(accountId) && login !== "ok" && login !== "checking";
  const state = unusable && login ? `${name} · ${LOGIN[login].label}` : name;
  const label = `${state} (${lock ? "pinned" : "Auto"})`;
  const Icon = lock ? UserRound : Shuffle;
  return (
    <span className="contents" onClick={stopLink}>
      <button
        type="button"
        data-tone={unusable ? "amber" : undefined}
        aria-label={`Claude account: ${label}. Change`}
        title={`Claude account: ${label}`}
        onClick={() => setPicker((p) => ({ open: true, n: p.n + 1 }))}
        className="relative inline-flex h-5 max-w-[88px] flex-none items-center gap-1 rounded-full bg-[color-mix(in_oklab,var(--tone,var(--ink-3))_14%,transparent)] px-2 text-[11px] font-semibold tracking-[0.01em] whitespace-nowrap text-tone-ink transition-colors duration-(--dur-1) [--icon:12px] after:absolute after:-inset-x-2 after:-inset-y-3 after:content-[''] hover:bg-[color-mix(in_oklab,var(--tone,var(--ink-3))_22%,transparent)]"
      >
        <Icon aria-hidden className="flex-none" />
        <span className="truncate">{name}</span>
      </button>
      {picker.n > 0 && (
        <AccountPicker
          key={picker.n}
          task={task}
          accounts={accounts}
          open={picker.open}
          onOpenChange={(open) => setPicker((p) => ({ ...p, open }))}
        />
      )}
    </span>
  );
}
