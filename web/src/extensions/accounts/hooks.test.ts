import { ACCOUNTS_EXT } from "@shared/extensions/accounts/accounts";
import type { ClaudeAccount, AccountsTask, TaskAccountSwitch } from "@shared/extensions/accounts/types";
import type { AppState, Task } from "@shared/types";
import { describe, expect, it } from "vitest";
import { draftExt, formAccount, needsCount, taskParts } from "./hooks";

const now = new Date(2026, 10, 23, 12);
const later = new Date(2026, 10, 23, 17).toISOString();
const account = (id: string, more: { login?: string; limitedUntil?: string | null } = {}) =>
  ({
    id,
    name: id,
    status: { login: more.login ?? "ok", loginExpiresAt: null },
    usage: { limitedUntil: more.limitedUntil ?? null },
  }) as ClaudeAccount;
const state = (accounts: ClaudeAccount[], tasks: Partial<Task>[] = []) =>
  ({ ext: { [ACCOUNTS_EXT]: { accounts } }, tasks, projects: [] }) as unknown as AppState;
const task = (more: Partial<Task> = {}, fields?: AccountsTask) =>
  ({ id: "t1", projectId: null, ...more, ...(fields ? { ext: { [ACCOUNTS_EXT]: fields } } : {}) }) as Task;

describe("needsCount", () => {
  const held = { status: "queued", limitWait: { name: null, resetsAt: later, since: later } } as Task;

  it("counts the accounts' items on the dashboard only", () => {
    const s = state([account("main"), account("acc_1", { login: "logged_out" })]);
    expect(needsCount.dashboard(s, now)).toBe(1);
    expect(needsCount).not.toHaveProperty("nav");
  });

  it("counts the plan limit with one account while a task waits", () => {
    const out = [account("main", { limitedUntil: later })];
    expect(needsCount.dashboard(state(out, [held]), now)).toBe(1);
    expect(needsCount.dashboard(state(out), now)).toBe(0);
    expect(needsCount.dashboard(state([account("main")], [held]), now)).toBe(0);
  });
});

describe("taskParts", () => {
  const two = [account("main"), account("acc_1")];
  const moving = { switch: { to: "acc_1" } as TaskAccountSwitch };

  it("shows the chip with two accounts, the line while a switch is pending", () => {
    expect(taskParts(task(), state(two))).toEqual({ badge: true, notice: false });
    expect(taskParts(task({}, moving), state(two))).toEqual({ badge: true, notice: true });
  });

  it("shows nothing with one account or for a task on another computer", () => {
    const none = { badge: false, notice: false };
    expect(taskParts(task({}, moving), state([account("main")]))).toEqual(none);
    expect(taskParts(task({ projectId: "p1", machineId: "m_mac" }, moving), state(two))).toEqual(none);
  });
});

describe("draftExt", () => {
  it("sends the pick only once the owner picked, for a task on this PC", () => {
    expect(draftExt(undefined, { local: true })).toBeUndefined();
    expect(draftExt({ accountId: "acc_1" }, { local: true })).toEqual({ accountId: "acc_1" });
    expect(draftExt({ accountId: null }, { local: true })).toEqual({ accountId: null });
    expect(draftExt({ accountId: "acc_1" }, { local: false })).toBeUndefined();
  });
});

describe("formAccount", () => {
  const accounts = [{ id: "main" }, { id: "acc_1" }];
  const pinned = task({}, { accountId: "acc_1", lock: true });

  it("shows the owner's pick, else the draft's pin, else Auto", () => {
    expect(formAccount({}, undefined, accounts)).toBeNull();
    expect(formAccount({}, pinned, accounts)).toBe("acc_1");
    expect(formAccount({ [ACCOUNTS_EXT]: { accountId: null } }, pinned, accounts)).toBeNull();
    expect(formAccount({ [ACCOUNTS_EXT]: { accountId: "main" } }, pinned, accounts)).toBe("main");
    expect(formAccount({}, task({}, { accountId: "acc_1" }), accounts)).toBeNull();
    expect(formAccount({}, pinned, [{ id: "main" }])).toBeNull();
  });
});
