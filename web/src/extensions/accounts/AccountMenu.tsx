import type { Task } from "@shared/types";
import {
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import { AUTO_ACCOUNT, acct, loginProblem, pinnedAccount, showsAccounts } from "./accounts";
import { useAccounts, usePinDraft } from "./api";

const ITEM = "min-h-10 rounded-[10px] px-3 pr-8 text-[14px] font-medium text-ink";

/** New task → Start → the coordinator menu of a draft: its Account group (Auto, or pinned to one account). */
export function AccountMenu({ task }: { task: Task }) {
  const accounts = useAccounts();
  const pin = usePinDraft(task.id);
  if (!showsAccounts(accounts, task)) return null;
  return (
    <>
      <DropdownMenuSeparator />
      <DropdownMenuLabel className="px-3 pt-2 pb-1 text-xs text-ink-3">Account</DropdownMenuLabel>
      <DropdownMenuRadioGroup
        value={pinnedAccount(acct(task), accounts) ?? AUTO_ACCOUNT}
        onValueChange={(v) => pin.mutate(v === AUTO_ACCOUNT ? null : v)}
      >
        <DropdownMenuRadioItem value={AUTO_ACCOUNT} className={ITEM} disabled={pin.isPending}>
          Auto
        </DropdownMenuRadioItem>
        {accounts.map((a) => {
          const problem = loginProblem(a);
          return (
            <DropdownMenuRadioItem
              key={a.id}
              value={a.id}
              className={ITEM}
              disabled={pin.isPending || !!problem}
            >
              <span className="min-w-0 truncate">{a.name}</span>
              {problem && (
                <span data-tone={problem.tone} className="ml-auto shrink-0 text-xs text-tone-ink">
                  {problem.label}
                </span>
              )}
            </DropdownMenuRadioItem>
          );
        })}
      </DropdownMenuRadioGroup>
    </>
  );
}
