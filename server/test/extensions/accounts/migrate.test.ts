// The extension's init: a task saved before the extension (d-0159) gets its account fields in ext.accounts and its wait's
// names; one saved under the extension's old id (ext.harbor, before d-0197) gets its fields in ext.accounts.
import { describe, expect, it } from "vitest";
import "../../../src/agent.ts"; // first: agent.ts and limitCheck.ts import each other (through usage.ts), and agent.ts registers with it at import
import type { Task } from "../../../../shared/types.ts";
import { db, draftTask } from "../../../src/store.ts";
import accountsExtension, { migrateTask } from "../../../src/extensions/accounts/index.ts";

const AT = "2026-11-15T10:00:00.000Z";
const old = (fields: Record<string, unknown>) => ({ ...draftTask("T", "", null), ...fields }) as unknown as Task;

describe("migrateTask (the extension's init)", () => {
  it("an empty data folder: init passes and adds no task (the restart preflight boots with one)", () => {
    expect(db.tasks).toEqual([]);
    expect(() => accountsExtension.init!()).not.toThrow();
    expect(db.tasks).toEqual([]);
  });

  it("moves ext.harbor (the id before d-0197) into ext.accounts, a pending switch with it; a second run changes nothing", () => {
    const sw = { to: "acc_home", when: "now", by: "coordinator", reason: "near the limit", at: AT };
    const t = old({ ext: { harbor: { accountId: "acc_work", lock: true, switch: sw }, x: { a: 1 } } });
    expect(migrateTask(t)).toBe(true);
    expect(t.ext).toEqual({ x: { a: 1 }, accounts: { accountId: "acc_work", lock: true, switch: sw } });
    const once = structuredClone(t);
    expect(migrateTask(t)).toBe(false);
    expect(t).toEqual(once);
    const alone = old({ ext: { harbor: { accountId: "main" } } });
    migrateTask(alone);
    expect(alone.ext).toEqual({ accounts: { accountId: "main" } });
  });

  it("ext.accounts already there wins and ext.harbor goes; an odd ext.harbor goes, an odd ext doesn't throw", () => {
    const t = old({ ext: { harbor: { accountId: "acc_old" }, accounts: { accountId: "acc_new", lock: true } } });
    expect(migrateTask(t)).toBe(true);
    expect(t.ext).toEqual({ accounts: { accountId: "acc_new", lock: true } });
    const odd = old({ ext: { harbor: "acc_work" } });
    expect(migrateTask(odd)).toBe(true);
    expect(odd).not.toHaveProperty("ext");
    expect(migrateTask(old({ ext: "x" }))).toBe(false);
  });

  it("moves accountId / accountLock / accountSwitch into ext.accounts; another extension's fields and unknown ones stay", () => {
    const sw = { to: "acc_home", when: "next", by: "owner", reason: "x", at: AT };
    const t = old({ accountId: "acc_work", accountLock: true, accountSwitch: sw, ext: { x: { a: 1 } }, later: "kept" });
    expect(migrateTask(t)).toBe(true);
    expect(t.ext).toEqual({ x: { a: 1 }, accounts: { accountId: "acc_work", lock: true, switch: sw } });
    for (const k of ["accountId", "accountLock", "accountSwitch"]) expect(t).not.toHaveProperty(k);
    expect(t).toHaveProperty("later", "kept");
    const unpinned = old({ accountId: "acc_work", accountLock: false });
    migrateTask(unpinned);
    expect(unpinned.ext).toEqual({ accounts: { accountId: "acc_work" } });
  });

  it("loads a saved accountWait as limitWait (named by the queue later), its accountId as loginKey", () => {
    const t = old({ status: "queued", accountWait: { accountId: "acc_work", resetsAt: AT, since: AT, told: true, checkEveryMs: 60_000 } });
    expect(migrateTask(t)).toBe(true);
    expect(t.limitWait).toEqual({ loginKey: "acc_work", name: null, resetsAt: AT, since: AT, told: true, checkEveryMs: 60_000 });
    expect(t).not.toHaveProperty("accountWait");
    const m = old({ accountWait: { accountId: null, machineId: "m_mac", resetsAt: null, since: AT } });
    migrateTask(m);
    expect(m.limitWait).toEqual({ machineId: "m_mac", name: null, resetsAt: null, since: AT });
  });

  it("a limitWait already there wins; a task with nothing older is left alone", () => {
    const wait = { name: "Mac", machineId: "m_mac", resetsAt: null, since: AT };
    const t = old({ limitWait: wait, accountWait: { accountId: null, resetsAt: AT, since: AT } });
    migrateTask(t);
    expect(t.limitWait).toEqual(wait);
    expect(t).not.toHaveProperty("accountWait");
    const odd = old({ limitWait: "soon", accountWait: 3 }); // an odd saved shape doesn't throw (init would leave the extension out)
    expect(() => migrateTask(odd)).not.toThrow();
    expect(odd).not.toHaveProperty("accountWait");
    const u = draftTask("U", "", null);
    expect(migrateTask(u)).toBe(false);
    expect(u).not.toHaveProperty("limitWait");
    expect(u).not.toHaveProperty("ext");
  });
});
