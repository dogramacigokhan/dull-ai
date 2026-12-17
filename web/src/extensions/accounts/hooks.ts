// What this extension registers besides its components: the pure hooks of the seam (web/src/ext/registry.ts) and the
// New task form's part. No React here, so it is unit-tested as it is (hooks.test.ts).
import { ACCOUNTS_EXT } from "@shared/extensions/accounts/accounts";
import type { ClaudeAccount } from "@shared/extensions/accounts/types";
import type { AppState, Task } from "@shared/types";
import type { TaskParts } from "@/ext";
import { accountNeeds, accountsOf, acct, pinnedAccount, showsAccounts } from "./accounts";

/** Its part of the New task form: the Account option's pick (null = Auto). Absent while the owner hasn't touched it. */
export interface DraftPick {
  accountId: string | null;
}

const pickOf = (value: unknown): DraftPick | undefined =>
  value && typeof value === "object" && "accountId" in value
    ? { accountId: typeof value.accountId === "string" ? value.accountId : null }
    : undefined;

/** The account the form shows: the owner's pick, else the one the draft is pinned to; null = Auto. */
export function formAccount(
  ext: Readonly<Record<string, unknown>>,
  draft: Pick<Task, "ext"> | undefined,
  accounts: readonly Pick<ClaudeAccount, "id">[],
): string | null {
  const pick = pickOf(ext[ACCOUNTS_EXT]);
  return pick ? pick.accountId : draft ? pinnedAccount(acct(draft), accounts) : null;
}

/**
 * The dashboard counts every account item of Needs you (the cards of "dashboard.needs"); the nav's badge counts none
 * of them (it never did), so there is no `nav`.
 */
export const needsCount = {
  dashboard: (state: AppState, now = new Date()): number =>
    accountNeeds(accountsOf(state), state.tasks, now).length,
};

/** The chip shows with 2+ accounts on a task of this PC; the notice line while such a task has a switch pending. */
export function taskParts(task: Task, state: AppState): TaskParts {
  const shown = showsAccounts(accountsOf(state), task);
  return { badge: shown, notice: shown && !!acct(task).switch };
}

/**
 * The Account pick as the request's `ext.accounts` `{ accountId }` (a named account pins the task; null = Auto): only
 * once the owner picked, and only for a task on this PC (another computer uses its own login).
 */
export function draftExt(value: unknown, form: { local: boolean }): DraftPick | undefined {
  const pick = pickOf(value);
  return form.local && pick ? pick : undefined;
}
