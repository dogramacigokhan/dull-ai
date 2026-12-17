import type { ClaudeAccount } from "@shared/extensions/accounts/types";
import { ChevronRight, TriangleAlert } from "lucide-react";
import { useId } from "react";
import { Link } from "react-router";
import { NativeSelect } from "@/components/Field";
import { Segmented } from "@/components/Segmented";
import { AUTO_ACCOUNT, loginProblem } from "./accounts";

/**
 * The task's Claude account (Task.accountId; only with 2+ accounts and for a task on this PC): Auto, or a named account
 * that pins the task. An "Auto | Main | Work" switch; a native select beyond three options or while a login can't be
 * used (Segmented has no disabled option), where that account is listed with its login label but can't be picked.
 */
export function AccountSwitch({
  accounts,
  value,
  onChange,
}: {
  accounts: readonly ClaudeAccount[];
  /** null = Auto. */
  value: string | null;
  onChange: (accountId: string | null) => void;
}) {
  const hintId = useId();
  const picked = value ? accounts.find((a) => a.id === value) : undefined;
  const problem = picked ? loginProblem(picked) : null;
  const asSelect = accounts.length >= 3 || accounts.some((a) => loginProblem(a));
  const pick = (v: string) => onChange(v === AUTO_ACCOUNT ? null : v);
  return (
    <>
      <div className="mt-1.5 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5">
        <span className="flex-none text-sm text-ink-3">Account</span>
        {asSelect ? (
          <NativeSelect
            pill
            aria-label="Account"
            aria-describedby={hintId}
            className="max-w-68"
            value={value ?? AUTO_ACCOUNT}
            onChange={(e) => pick(e.target.value)}
          >
            <option value={AUTO_ACCOUNT}>Auto</option>
            {accounts.map((a) => {
              const p = loginProblem(a);
              return (
                <option key={a.id} value={a.id} disabled={!!p}>
                  {p ? `${a.name} · ${p.label}` : a.name}
                </option>
              );
            })}
          </NativeSelect>
        ) : (
          <Segmented
            label="Account"
            value={value ?? AUTO_ACCOUNT}
            onChange={pick}
            options={[
              { value: AUTO_ACCOUNT, label: "Auto" },
              ...accounts.map((a) => ({ value: a.id, label: a.name })),
            ]}
          />
        )}
      </div>
      {picked && problem ? (
        <p
          id={hintId}
          data-tone={problem.tone}
          className="flex min-w-0 flex-wrap items-center gap-x-1.5 text-xs text-tone-ink [--icon:14px]"
        >
          <TriangleAlert aria-hidden className="shrink-0" />
          Pinned to {picked.name}: {problem.label}.
          <Link
            to="/settings#g-accounts"
            className="relative inline-flex items-center gap-0.5 text-ink-2 after:absolute after:-inset-x-2 after:-inset-y-3 after:content-[''] hover:text-ink"
          >
            Fix in Settings
            <ChevronRight aria-hidden />
          </Link>
        </p>
      ) : (
        <p id={hintId} className="text-xs text-ink-3">
          {picked
            ? `Pinned to ${picked.name}. Auto will not move it.`
            : "Dull picks the account with the most room."}
        </p>
      )}
    </>
  );
}
