// The Dull agent's account tools (the extension's dullTools hook, with two accounts or more): list_accounts and
// switch_task_account, gated on the owner's message like the Dull agent's other owner-only tools (dullAgent.ts ownerOk).
import { tool } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import type { Task, Usage } from "../../../../shared/types.ts";
import type { ClaudeAccount } from "../../../../shared/extensions/accounts/types.ts";
import { MAIN_ACCOUNT } from "../../../../shared/extensions/accounts/accounts.ts";
import { taskMachine } from "../../../../shared/folders.ts";
import { LOCAL_MACHINE } from "../../../../shared/runner.ts";
import { OWNER_ONLY, ownerOk } from "../../dullAgent.ts";
import { db, taskIdOf } from "../../store.ts";
import { clip, LOCAL_NAME_LOWER, oneLine } from "../../util.ts";
import { requestTaskAccount } from "./accountSession.ts";
import { adb } from "./store.ts";
import { acct } from "./taskExt.ts";

const reply = (text: string) => ({ content: [{ type: "text" as const, text }] });
const failed = (text: string) => ({ content: [{ type: "text" as const, text }], isError: true });
const message = (e: any) => clip(oneLine(String(e?.message ?? e)), 500);

/** "42%": a window's use, from the plan meters, else the latest rate limit event. */
const usedPct = (u: Usage, w: "five_hour" | "seven_day") => {
  const v = u.meters?.find((m) => m.window === w)?.utilization ?? u.windows[w]?.utilization;
  return v == null ? "?" : `${Math.round(v * 100)}%`;
};
const accountNameOf = (id: string | null | undefined) => adb.accounts.find((a) => a.id === (id || MAIN_ACCOUNT))?.name ?? id ?? MAIN_ACCOUNT;

/** One account per line in list_accounts, with the tasks working on it now. */
function accountLine(a: ClaudeAccount): string {
  const tasks = db.tasks.filter((t) =>
    taskMachine(t) === LOCAL_MACHINE && (t.status === "running" || t.status === "waiting") && (acct(t).accountId || MAIN_ACCOUNT) === a.id);
  return `${a.name} (${a.id}) · login ${a.status.login} · 5 h ${usedPct(a.usage, "five_hour")} · week ${usedPct(a.usage, "seven_day")} · ` +
    `Auto ${a.useInAuto ? "on" : "off"}${tasks.length ? ` · working: ${tasks.map((t) => `"${t.title}" (${t.id})`).join(", ")}` : ""}`;
}

/** list_accounts + switch_task_account (gated on the owner's message, ownerOk): the extension's dullTools (index.ts). */
export const dullAccountTools = () => [
  tool("list_accounts", `The Claude accounts of ${LOCAL_NAME_LOWER}, one line each: name, id, login, plan use (5-hour and weekly), ` +
    "whether Auto may use it, and the tasks working on it now.", {},
    async () => reply(adb.accounts.map(accountLine).join("\n"))),
  tool("switch_task_account",
    `Move a task on ${LOCAL_NAME_LOWER} to another Claude account when the owner asks in this chat; refused without the owner's ` +
    'message. to: an account id from list_accounts (pins the task to it), or "auto" (unpins it). when: "next" (default) = at ' +
    'its next good moment, "now" = its turn is interrupted. Its session resumes there with its full context.',
    {
      task: z.string().describe("The task's id or ref (d-0042)"),
      to: z.string().describe('An account id, or "auto"'),
      when: z.enum(["next", "now"]).optional(),
    },
    async ({ task, to, when }) => {
      if (!ownerOk()) return failed(OWNER_ONLY);
      let t: Task;
      try { t = requestTaskAccount(taskIdOf(task), { to, when }, "dull"); } catch (e) { return failed(message(e)); }
      const { accountId, lock, switch: sw } = acct(t);
      const pin = lock ? "pinned" : "Auto may move it";
      return reply(sw
        ? `"${t.title}" moves to ${accountNameOf(sw.to)} ${sw.when === "now" ? "now" : "at its next good moment"} (${pin}).`
        : `"${t.title}" is on ${accountNameOf(accountId)} (${pin}).`);
    }),
];
