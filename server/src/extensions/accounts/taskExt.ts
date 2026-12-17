// A task's own fields of this extension (Task.ext.accounts): read and write them only through these two.
import type { Task } from "../../../../shared/types.ts";
import type { AccountsTask } from "../../../../shared/extensions/accounts/types.ts";
import { ACCOUNTS_EXT } from "../../../../shared/extensions/accounts/accounts.ts";
import { setTaskExt, taskExt } from "../../extensions.ts";

/** The task's fields ({} with none). */
export const acct = (t: Pick<Task, "ext">): AccountsTask => taskExt<AccountsTask>(t as Task, ACCOUNTS_EXT) ?? {};

/** A change for setAcct: lock may be false (= drop it, like undefined). */
export type AccountsPatch = Omit<Partial<AccountsTask>, "lock"> & { lock?: boolean };

/** Merges fields into the task's; an undefined or false value drops that field, and none left drops ext.accounts. */
export function setAcct(t: Task, patch: AccountsPatch): void {
  const next: Record<string, unknown> = { ...acct(t), ...patch };
  for (const k of Object.keys(next)) if (next[k] === undefined || next[k] === false) delete next[k];
  setTaskExt(t, ACCOUNTS_EXT, Object.keys(next).length ? next : undefined);
}
