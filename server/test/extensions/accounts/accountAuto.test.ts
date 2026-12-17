// Auto mode across accounts (M3, accountAuto.ts): the pick at open and the wait, the near-limit switch, the accounts a wait
// is for, the all-out push, texts, pages and connectors only on Main. One login's limit rules: planLimit.test.ts.
import { describe, expect, it } from "vitest";
import type { SDKRateLimitInfo } from "@anthropic-ai/claude-agent-sdk";
import type { Usage, UsageMeter } from "../../../../shared/types.ts";
import {
  accountChangeNote, accountToolDenial, allOutPush, allOutPushText, limitReason, mainJobLine, nearLimitSwitch, pickAccount, waitsOn,
  type AutoAccount, type NearLimitContext, type PickContext,
} from "../../../src/extensions/accounts/accountAuto.ts";
import { limitRow } from "../../../src/planLimit.ts";
import { switchNote } from "../../../src/extensions/accounts/accountSwitch.ts";

// local times: whenText shows the server's clock
const at = (h: number, m = 0, day = 23) => new Date(2026, 10, day, h, m).toISOString();
const NOW = Date.parse(at(12));

const usage = (u: Partial<Usage> = {}): Usage => ({
  status: "unknown", rateLimitType: null, utilization: null, resetsAt: null, plan: null, updatedAt: null,
  windows: {}, meters: null, metersAt: null, metersError: null, ...u,
});
const meter = (window: UsageMeter["window"], utilization: number | null): UsageMeter => ({ window, utilization, resetsAt: null });
/** Used share of the 5-hour meter (the weekly one at 0); out = limitedUntil. */
const used = (five: number, out: string | null = null) => usage({ meters: [meter("five_hour", five), meter("seven_day", 0)], limitedUntil: out });
const NAMES: Record<string, string> = { main: "Main", work: "Work", work2: "Work2" };
const acc = (id: string, u: Usage, useInAuto = true): AutoAccount => ({ id, name: NAMES[id] ?? id, useInAuto, usage: u });

describe("pickAccount", () => {
  const off = new Set(["work2"]);
  const ctx = (accounts: AutoAccount[], more: Partial<PickContext> = {}): PickContext => ({
    accounts, current: "main", locked: false, nowMs: NOW, unusable: (id) => (off.has(id) ? "not logged in" : id === "gone" ? "removed" : null), ...more,
  });
  const run = (id: string, fallback?: string) => (fallback ? { run: id, fallback } : { run: id });
  const wait = (accountId: string | null, resetsAt: string | null) => ({ wait: { accountId, resetsAt } });

  it.each<[string, AutoAccount[], Partial<PickContext>, ReturnType<typeof pickAccount>]>([
    ["keeps the current account at room 0.25", [acc("main", used(0)), acc("work", used(0.75))], { current: "work" }, run("work")],
    ["moves below room 0.25 to the most room", [acc("main", used(0.5)), acc("work", used(0.8)), acc("x", used(0.2))], { current: "work" }, run("x")],
    ["ties: main before list order (Main's room after its reserve)", [acc("x", used(0.5)), acc("main", used(0.35)), acc("work", used(0.9))], { current: "work" }, run("main")],
    ["ties: the current account first", [acc("x", used(0.8)), acc("main", used(0.8)), acc("work", used(0.8))], { current: "work" }, run("work")],
    ["nobody above 0.05: the best usable one still runs", [acc("main", used(0.99)), acc("work", used(0.97))], {}, run("work")],
    ["nobody has any room: current, never a wait", [acc("main", used(1)), acc("work", used(1))], { current: "work" }, run("work")],
    ["nobody has any room, current not for Auto: the other candidate (Main is held)", [acc("x", used(1)), acc("main", used(1)), acc("work", used(0, null), false)], { current: "work" }, run("x")],
    ["an out account is skipped", [acc("main", used(0, at(17))), acc("work", used(0.9))], {}, run("work")],
    ["a logged out account is skipped", [acc("main", used(0.6)), acc("work2", used(0))], { current: "work2" }, run("main")],
    ["an account not for Auto is skipped", [acc("main", used(0.6)), acc("work", used(0), false)], {}, run("main")],
    ["first open: the most room, tie main", [acc("main", used(0.3)), acc("work", used(0.3)), acc("x", used(0.1))], { current: null }, run("x")],
    ["first open, all equal (Main after its reserve): main", [acc("work", used(0.3)), acc("main", used(0.15))], { current: null }, run("main")],
    ["a removed current account: the most room", [acc("main", used(0.3)), acc("work", used(0.1))], { current: "gone" }, run("work")],
    ["a limit that passed is not out", [acc("main", used(0.9)), acc("work", used(0, at(11)))], {}, run("work")],
    ["no account for Auto: main, never the current one",
      [acc("main", used(0), false), acc("work", used(0.99), false)], { current: "work" }, run("main")],
    ["no account for Auto, current out: main if not out",
      [acc("main", used(0.5), false), acc("work", used(0, at(17)), false)], { current: "work" }, run("main")],
    ["no account for Auto, current logged out: main",
      [acc("main", used(0.5), false), acc("work2", used(0), false)], { current: "work2" }, run("main")],
    ["all for Auto out, main not for Auto and not out: main",
      [acc("main", used(0.5), false), acc("work", used(0, at(17)))], { current: "work" }, run("main")],
    ["everything out: wait for any, the earliest back of the ones it could use",
      [acc("main", used(0, at(17))), acc("work", used(0, at(15))), acc("work2", used(0, at(13))), acc("x", used(0, at(14)), false)], {},
      wait(null, at(15))],
    ["everything out: the current account doesn't count when not for Auto",
      [acc("main", used(0, at(17))), acc("x", used(0, at(14)), false)], { current: "x" }, wait(null, at(17))],
    ["one account", [acc("main", used(0.97))], {}, run("main")],
    ["one account, never opened", [acc("main", used(0.2))], { current: null }, run("main")],
    ["one account, not for Auto", [acc("main", used(0), false)], {}, run("main")],
    ["one account out: wait", [acc("main", used(0, at(17)))], {}, wait(null, at(17))],
    ["below room 0.25: stays unless another has 0.10 more", [acc("main", used(0.9)), acc("work", used(0.8)), acc("x", used(0.71))], { current: "work" }, run("work")],
    ["below room 0.25: moves at 0.10 more", [acc("main", used(0.9)), acc("work", used(0.85)), acc("x", used(0.75))], { current: "work" }, run("x")],
    ["below room 0.25, current out: the most room even with little more", [acc("main", used(0.9)), acc("work", used(0.8, at(17))), acc("x", used(0.79))],
      { current: "work" }, run("x")],
    ["below room 0.25, current not for Auto: the most room even with little more", [acc("main", used(0.9)), acc("work", used(0.8), false), acc("x", used(0.79))],
      { current: "work" }, run("x")],
  ])("unpinned: %s", (_, accounts, more, out) => {
    expect(pickAccount(ctx(accounts, more))).toEqual(out);
  });

  it.each<[string, AutoAccount[], Partial<PickContext>, ReturnType<typeof pickAccount>]>([
    ["its account, even with little room", [acc("main", used(0)), acc("work", used(0.99))], { current: "work" }, run("work")],
    ["its account, even when not for Auto", [acc("main", used(0)), acc("work", used(0), false)], { current: "work" }, run("work")],
    ["its account out: wait for it", [acc("main", used(0)), acc("work", used(0, at(17)))], { current: "work" }, wait("work", at(17))],
    ["its account logged out: main, with the why", [acc("main", used(0.5)), acc("work2", used(0))], { current: "work2" }, run("main", "not logged in")],
    ["its account logged out and out: main", [acc("main", used(0.5)), acc("work2", used(0, at(17)))], { current: "work2" }, run("main", "not logged in")],
    ["its account removed: main", [acc("main", used(0.5))], { current: "gone" }, run("main", "removed")],
    ["its account logged out, main out too: wait for main",
      [acc("main", used(0, at(16))), acc("work", used(0)), acc("work2", used(0))], { current: "work2" }, wait("main", at(16))],
    ["pinned to main, main out: wait for main", [acc("main", used(0, at(16))), acc("work", used(0))], {}, wait("main", at(16))],
    ["one account out: wait for main", [acc("main", used(0, at(16)))], {}, wait("main", at(16))],
    ["no account yet: as unpinned", [acc("main", used(0.5)), acc("work", used(0))], { current: null }, run("work")],
  ])("pinned: %s", (_, accounts, more, out) => {
    expect(pickAccount(ctx(accounts, { locked: true, ...more }))).toEqual(out);
  });

  it("the model's family window counts", () => {
    const opusFull = usage({ meters: [meter("five_hour", 0), meter("seven_day", 0), meter("seven_day_opus", 0.9)] });
    const accounts = [acc("main", opusFull), acc("work", used(0.5))];
    expect(pickAccount(ctx(accounts))).toEqual(run("main"));
    expect(pickAccount(ctx(accounts, { model: "claude-opus-5-5" }))).toEqual(run("work"));
  });
});

describe("pickAccount with Main's reserve (another account can take Auto work)", () => {
  const ctx = (accounts: AutoAccount[], more: Partial<PickContext> = {}): PickContext =>
    ({ accounts, current: "main", locked: false, nowMs: NOW, unusable: () => null, ...more });
  const run = (id: string) => ({ run: id });
  const wait = (resetsAt: string | null) => ({ wait: { accountId: null, resetsAt } });
  /** Used shares with resets: [5-hour, its reset] and optionally [weekly, its reset]. */
  const meters = (five: [number, string | null], week: [number, string | null] = [0, null]) => usage({ meters: [
    { window: "five_hour", utilization: five[0], resetsAt: five[1] }, { window: "seven_day", utilization: week[0], resetsAt: week[1] },
  ] });

  it.each<[string, AutoAccount[], Partial<PickContext>, ReturnType<typeof pickAccount>]>([
    ["one account: no reserve, Main at 90% runs", [acc("main", used(0.9))], {}, run("main")],
    ["one account, never opened: Main at 90% runs", [acc("main", used(0.9))], { current: null }, run("main")],
    ["Main at 86% and Work with room: Work", [acc("main", used(0.86)), acc("work", used(0.5))], {}, run("work")],
    ["Main at 86% is skipped even when Work has less room", [acc("main", used(0.86)), acc("work", used(0.97))], {}, run("work")],
    ["Main at 79% is not held: at first open it beats an account with less room", [acc("main", used(0.79)), acc("work", used(0.97))], { current: null }, run("main")],
    ["Main at 70% (0.15 after the reserve) moves to a roomier Work", [acc("main", used(0.7)), acc("work", used(0.2))], {}, run("work")],
    ["Main at 70% stays when Work has less room", [acc("main", used(0.7)), acc("work", used(0.9))], {}, run("main")],
    ["Main held, Work out: wait for Main's reset when it comes first",
      [acc("main", meters([0.86, at(14)])), acc("work", used(0, at(15)))], {}, wait(at(14))],
    ["Main held, Work out: wait for Work when it comes first", [acc("main", meters([0.86, at(14)])), acc("work", used(0, at(13)))], {}, wait(at(13))],
    ["Main held by two windows: back when the later one resets",
      [acc("main", meters([0.9, at(14)], [0.85, at(9, 0, 24)])), acc("work", used(0, at(10, 0, 24)))], {}, wait(at(9, 0, 24))],
    ["only the windows that hold Main count for its back", [acc("main", meters([0.9, at(14)], [0.5, at(9, 0, 24)])), acc("work", used(0, at(15)))], {}, wait(at(14))],
    ["Main held with an unknown reset: wait without a time", [acc("main", used(0.86)), acc("work", used(0, at(15)))], {}, wait(null)],
    ["Work not for Auto: no reserve, Main at 86% runs", [acc("main", meters([0.86, at(14)])), acc("work", used(0), false)], {}, run("main")],
    ["Work logged out: no reserve, Main at 86% runs", [acc("main", meters([0.86, at(14)])), acc("work", used(0.5))],
      { unusable: (id) => (id === "work" ? "not logged in" : null) }, run("main")],
    ["Work logged out, never opened: Main at 86% runs", [acc("main", used(0.86)), acc("work", used(0))],
      { current: null, unusable: (id) => (id === "work" ? "not logged in" : null) }, run("main")],
    ["Work out at its limit: the reserve stays, wait for Main", [acc("main", meters([0.86, at(14)])), acc("work", used(0, at(15)))],
      { unusable: (id) => (id === "work" ? "at its usage limit" : null) }, wait(at(14))],
    ["Main held, the current account not for Auto: wait (it runs only pinned tasks)",
      [acc("main", used(0.86)), acc("work", used(0.5), false), acc("work2", used(0, at(15)))], { current: "work" }, wait(null)],
    ["Main's meter reset passed: not held", [acc("main", meters([0.86, at(11)])), acc("work", used(0.5))], {}, run("main")],
    ["nothing known on either account: Main, as before", [acc("main", usage()), acc("work", usage())], { current: null }, run("main")],
    ["Main at 65% (0.20 after the reserve) stays when Work has 0.08 more", [acc("main", used(0.65)), acc("work", used(0.72))], {}, run("main")],
    ["Main at 65% (0.20 after the reserve) moves when Work has 0.10 more", [acc("main", used(0.65)), acc("work", used(0.7))], {}, run("work")],
    ["Work out at its limit and logged out since: the wait ends at its limit (the reserve turns off)",
      [acc("main", meters([0.86, at(18)])), acc("work", used(0, at(15)))], { unusable: (id) => (id === "work" ? "not logged in" : null) }, wait(at(15))],
    ["Main out, Work out and logged out: the wait ends at Main's limit",
      [acc("main", used(0, at(17))), acc("work", used(0, at(15)))], { unusable: (id) => (id === "work" ? "not logged in" : null) }, wait(at(17))],
    ["pinned to Main at 95%: runs Main", [acc("main", used(0.95)), acc("work", used(0))], { locked: true }, run("main")],
  ])("%s", (_, accounts, more, out) => {
    expect(pickAccount(ctx(accounts, more))).toEqual(out);
  });

  it("the wait's reset comes when the reserve turns off: Main runs then", () => {
    const accounts = [acc("main", meters([0.86, at(18)])), acc("work", used(0, at(15)))];
    const unusable = (id: string) => (id === "work" ? "not logged in" : null);
    expect(pickAccount(ctx(accounts, { unusable, nowMs: Date.parse(at(15, 0)) + 1000 }))).toEqual(run("main"));
  });
});

describe("nearLimitSwitch", () => {
  const accounts = [acc("main", used(0.6)), acc("work", used(0.4)), acc("x", used(0.5))];
  const ctx = (info: NearLimitContext["info"], more: Partial<NearLimitContext> = {}): NearLimitContext => ({
    info, sessionAccount: "main", locked: false, pending: false, lastAutoAtMs: null, accounts, nowMs: NOW, unusable: () => null, ...more,
  });
  const five = (utilization?: number, status: SDKRateLimitInfo["status"] = "allowed"): NearLimitContext["info"] =>
    ({ status, utilization, rateLimitType: "five_hour" });

  it.each<[string, NearLimitContext, ReturnType<typeof nearLimitSwitch>]>([
    ["at 90%", ctx(five(0.9)), { to: "work", reason: "Main's 5-hour window at 90%" }],
    ["below 90%", ctx(five(0.89)), null],
    ["a warning without utilization", ctx({ status: "allowed_warning" }), { to: "work", reason: "Main is near its limit" }],
    ["a warning below 90%", ctx(five(0.8, "allowed_warning")), { to: "work", reason: "Main's 5-hour window at 80%" }],
    ["the weekly window", ctx({ status: "allowed", utilization: 0.953, rateLimitType: "seven_day" }), { to: "work", reason: "Main's weekly window at 95%" }],
    ["a window without a name", ctx({ status: "allowed", utilization: 0.95, rateLimitType: "seven_day_overage_included" }),
      { to: "work", reason: "Main is near its limit" }],
    ["no utilization, no warning", ctx({ status: "allowed", rateLimitType: "five_hour" }), null],
    ["pinned", ctx(five(0.95), { locked: true }), null],
    ["a switch is pending", ctx(five(0.95), { pending: true }), null],
    ["Auto asked 9 minutes ago", ctx(five(0.95), { lastAutoAtMs: NOW - 9 * 60_000 }), null],
    ["Auto asked 10 minutes ago", ctx(five(0.95), { lastAutoAtMs: NOW - 10 * 60_000 }), { to: "work", reason: "Main's 5-hour window at 95%" }],
    ["nobody else at room 0.30", ctx(five(0.95), { accounts: [acc("main", used(0.95)), acc("work", used(0.71))] }), null],
    ["room 0.30 is enough", ctx(five(0.95), { accounts: [acc("main", used(0.95)), acc("work", used(0.7))] }),
      { to: "work", reason: "Main's 5-hour window at 95%" }],
    ["the other one is out", ctx(five(0.95), { accounts: [acc("main", used(0.95)), acc("work", used(0, at(17)))] }), null],
    ["the other one is logged out", ctx(five(0.95), { unusable: (id) => (id === "work" ? "not logged in" : null) }),
      { to: "x", reason: "Main's 5-hour window at 95%" }],
    ["the other one is not for Auto", ctx(five(0.95), { accounts: [acc("main", used(0.95)), acc("work", used(0), false)] }), null],
    ["never its own account; ties: main", ctx(five(0.91), { sessionAccount: "work", accounts: [acc("x", used(0.5)), acc("work", used(0.91)), acc("main", used(0.35))] }),
      { to: "main", reason: "Work's 5-hour window at 91%" }],
  ])("%s", (_, c, out) => {
    expect(nearLimitSwitch(c)).toEqual(out);
  });

  it.each<[string, NearLimitContext, ReturnType<typeof nearLimitSwitch>]>([
    ["Main at 78% with Work at 20%: Work (Main's reserve)", ctx(five(0.78), { accounts: [acc("main", used(0.78)), acc("work", used(0.2))] }),
      { to: "work", reason: "Main's 5-hour window at 78% (keeps 15% free)" }],
    ["Main at 74%: not near", ctx(five(0.74), { accounts: [acc("main", used(0.74)), acc("work", used(0.2))] }), null],
    ["the reason names the window that holds Main",
      ctx(five(0.3), { accounts: [acc("main", usage({ meters: [meter("five_hour", 0.3), meter("seven_day", 0.8)] })), acc("work", used(0.2))] }),
      { to: "work", reason: "Main's weekly window at 80% (keeps 15% free)" }],
    ["another account low on its meters: no reserve in the reason",
      ctx(five(0.5), { sessionAccount: "work", accounts: [acc("main", used(0.2)), acc("work", used(0.92))] }), { to: "main", reason: "Work's 5-hour window at 92%" }],
    ["a held Main is never a target", ctx(five(0.95), { sessionAccount: "work", accounts: [acc("main", used(0.82)), acc("work", used(0.95))] }), null],
    ["Main at 60% (0.25 after the reserve) is not a target",
      ctx(five(0.95), { sessionAccount: "work", accounts: [acc("main", used(0.6)), acc("work", used(0.95))] }), null],
    ["Main at 50% (0.35 after the reserve) is a target",
      ctx(five(0.95), { sessionAccount: "work", accounts: [acc("main", used(0.5)), acc("work", used(0.95))] }), { to: "main", reason: "Work's 5-hour window at 95%" }],
  ])("reserve: %s", (_, c, out) => {
    expect(nearLimitSwitch(c)).toEqual(out);
  });
});

describe("waitsOn", () => {
  it("a named wait its account; an any-account wait those Auto may use; a paired machine's wait none here", () => {
    const work = { id: "work", useInAuto: true };
    const off = { id: "work2", useInAuto: false };
    const main = { id: "main", useInAuto: false };
    expect([work, off, main].map((a) => waitsOn({ loginKey: "work" }, a))).toEqual([true, false, false]);
    expect([work, off, main].map((a) => waitsOn({}, a))).toEqual([true, false, true]);
    expect(waitsOn({ loginKey: "work2" }, off)).toBe(true);
    expect([work, off, main].map((a) => waitsOn({ machineId: "m_mac" }, a))).toEqual([false, false, false]);
  });
});

describe("every extra outside Auto (new accounts start so): unpinned tasks run only on Main", () => {
  const extras = [acc("work", used(0), false), acc("x", used(0), false)];
  const ctx = (main: Usage, more: Partial<PickContext> = {}): PickContext =>
    ({ accounts: [acc("main", main), ...extras], current: null, locked: false, nowMs: NOW, unusable: () => null, ...more });

  it.each([null, "main", "work"])("current %s: Main at any room, never an extra", (current) => {
    for (const five of [0, 0.5, 0.86, 0.99, 1]) expect(pickAccount(ctx(used(five), { current }))).toEqual({ run: "main" });
  });

  it("Main out: wait for Main's reset, the extras' room and resets don't count", () => {
    const accounts = [acc("main", used(0, at(17))), acc("work", used(0, at(14)), false), acc("x", used(0), false)];
    expect(pickAccount({ ...ctx(used(0)), accounts, current: "work" })).toEqual({ wait: { accountId: null, resetsAt: at(17) } });
  });

  it("near a limit on Main: no move to an extra", () => {
    const info = { status: "allowed_warning", utilization: 0.95, rateLimitType: "five_hour" } as const;
    expect(nearLimitSwitch({
      info, sessionAccount: "main", locked: false, pending: false, lastAutoAtMs: null, accounts: [acc("main", used(0.95)), ...extras], nowMs: NOW,
      unusable: () => null,
    })).toBeNull();
  });

  it("an any-account wait is not for an extra; a task pinned to one runs there", () => {
    expect(waitsOn({}, extras[0])).toBe(false);
    expect(pickAccount(ctx(used(0), { current: "work", locked: true }))).toEqual({ run: "work" });
  });
});

describe("allOutPush", () => {
  const usable = () => null;
  it.each<[string, Parameters<typeof allOutPush>[0], boolean]>([
    ["every account out, nobody told", { accounts: [acc("main", used(0, at(17))), acc("work", used(0, at(15)))], unusable: usable, nowMs: NOW, waits: [] }, true],
    ["one account out", { accounts: [acc("main", used(0, at(17)))], unusable: usable, nowMs: NOW, waits: [{}] }, true],
    ["one account still has room", { accounts: [acc("main", used(0, at(17))), acc("work", used(0.99))], unusable: usable, nowMs: NOW, waits: [] }, false],
    ["a limit that passed", { accounts: [acc("main", used(0, at(11)))], unusable: usable, nowMs: NOW, waits: [] }, false],
    ["the rest is logged out",
      { accounts: [acc("main", used(0, at(17))), acc("work2", used(0))], unusable: (id) => (id === "work2" ? "not logged in" : null), nowMs: NOW, waits: [] }, true],
    ["another wait told already", { accounts: [acc("main", used(0, at(17)))], unusable: usable, nowMs: NOW, waits: [{ told: false }, { told: true }] }, false],
    ["only an account outside Auto has room",
      { accounts: [acc("main", used(0, at(17))), acc("work", used(0, at(15))), acc("x", used(0), false)], unusable: usable, nowMs: NOW, waits: [] }, true],
    ["an account in Auto has room besides one outside",
      { accounts: [acc("main", used(0, at(17))), acc("work", used(0.5)), acc("x", used(0), false)], unusable: usable, nowMs: NOW, waits: [] }, false],
    ["Main has room, off in Auto: still the fallback",
      { accounts: [acc("main", used(0.5), false), acc("work", used(0, at(15)))], unusable: usable, nowMs: NOW, waits: [] }, false],
  ])("%s", (_, c, out) => {
    expect(allOutPush(c)).toBe(out);
  });

  it.each<[string, Parameters<typeof allOutPush>[0], boolean]>([
    ["the rest out and Main held by its reserve (85% used)",
      { accounts: [acc("main", used(0.85)), acc("work", used(0, at(15)))], unusable: usable, nowMs: NOW, waits: [] }, true],
    ["Main held, but another wait told already",
      { accounts: [acc("main", used(0.85)), acc("work", used(0, at(15)))], unusable: usable, nowMs: NOW, waits: [{ told: true }] }, false],
    ["Main above its reserve (70% used)", { accounts: [acc("main", used(0.7)), acc("work", used(0, at(15)))], unusable: usable, nowMs: NOW, waits: [] }, false],
    ["Main at 85% while Work has room", { accounts: [acc("main", used(0.85)), acc("work", used(0.5))], unusable: usable, nowMs: NOW, waits: [] }, false],
    ["no reserve: Work is off in Auto, so Main at 85% still runs tasks",
      { accounts: [acc("main", used(0.85)), acc("work", used(0, at(15)), false)], unusable: usable, nowMs: NOW, waits: [] }, false],
    ["no reserve with one account: Main at 99% still runs tasks", { accounts: [acc("main", used(0.99))], unusable: usable, nowMs: NOW, waits: [] }, false],
    ["the model's weekly window holds Main",
      { accounts: [acc("main", usage({ meters: [meter("five_hour", 0.1), meter("seven_day", 0.1), meter("seven_day_opus", 0.9)] })), acc("work", used(0, at(15)))],
        unusable: usable, model: "claude-opus-5-5", nowMs: NOW, waits: [] }, true],
    ["the same Main for a Sonnet task",
      { accounts: [acc("main", usage({ meters: [meter("five_hour", 0.1), meter("seven_day", 0.1), meter("seven_day_opus", 0.9)] })), acc("work", used(0, at(15)))],
        unusable: usable, model: "claude-sonnet-5", nowMs: NOW, waits: [] }, false],
  ])("Main's reserve: %s", (_, c, out) => {
    expect(allOutPush(c)).toBe(out);
  });
});

describe("texts", () => {
  it("the switch reason is the limit row's text", () => {
    expect(limitReason("Work")).toBe("Work reached its usage limit");
    expect(limitRow("Work", null, NOW)).toBe(limitReason("Work"));
  });

  it("the switch note after a limit hit says where the last turn stopped", () => {
    expect(switchNote({
      from: "Main", to: "Work", by: "auto", reason: limitReason("Main"), agents: [], background: [], scripts: ["Build"], integrations: [], limit: "Main",
    })).toBe([
      "[Dull] Your Claude account changed from Main to Work (Main reached its usage limit, Dull). Your Claude process restarted; this session keeps its full context.",
      "Your last turn stopped at Main's usage limit.",
      "Scripts that stopped: Build. Run them again if needed.",
      "Then continue the task where you left off.",
    ].join("\n"));
  });

  it("the all-out push", () => {
    expect(allOutPushText({ oneAccount: false, resetsAt: at(17), waiting: 3, nowMs: NOW }))
      .toEqual({ title: "Claude accounts at their limit", line: "3 tasks wait and continue at 17:00." });
    expect(allOutPushText({ oneAccount: true, resetsAt: at(9, 0, 24), waiting: 1, nowMs: NOW }))
      .toEqual({ title: "Claude plan limit reached", line: "1 task waits and continues tomorrow at 09:00." });
    expect(allOutPushText({ oneAccount: false, resetsAt: null, waiting: 2, nowMs: NOW }).line).toBe("2 tasks wait and continue when a limit resets.");
    expect(allOutPushText({ oneAccount: true, resetsAt: at(11), waiting: 1, nowMs: NOW }).line).toBe("1 task waits and continues when the limit resets.");
  });
});

describe("accountToolDenial: claude.ai connectors only on Main, pages routed for the coordinator, main_job only for the coordinator", () => {
  const PAGES = "Pages and claude.ai connectors run only on Main: ask for this step with mcp__dull__main_job.";
  const SUB = "Only your coordinator can ask Main for a job: tell it what you need.";
  const SUB_PAGES = "Pages and claude.ai connectors run only on Main: tell your coordinator what you need; it can ask Main with main_job.";
  const MAIN_ONLY = ["Artifact", "ArtifactComments", "ArtifactData", "ArtifactCheck", "mcp__claude_ai_Atlassian__getJiraIssue", "mcp__claude_ai_Slack__slack_read_channel"];
  const OTHERS = ["Bash", "Read", "Agent", "mcp__dull__report_progress", "mcp__dull__switch_account", "mcp__unity-mcp__run"];

  it.each([...MAIN_ONLY, ...OTHERS])("a session on Main may use %s", (tool) => {
    expect(accountToolDenial("main", tool, false, "Main")).toBeNull();
    expect(accountToolDenial("main", tool, true, "Main")).toBeNull();
  });

  it.each(["Artifact", "ArtifactComments"])("on Work the coordinator's %s passes (guardHook runs it on Main); a sub-agent's is refused", (tool) => {
    expect(accountToolDenial("acc_work", tool, false, "Main")).toBeNull();
    expect(accountToolDenial("acc_work", tool, true, "Main")).toBe(SUB_PAGES);
  });

  it.each(["ArtifactData", "ArtifactCheck", "mcp__claude_ai_Atlassian__getJiraIssue", "mcp__claude_ai_Slack__slack_read_channel"])(
    "a session on Work may not use %s, sub-agents neither (told to ask the coordinator)", (tool) => {
      expect(accountToolDenial("acc_work", tool, false, "Main")).toBe(PAGES);
      expect(accountToolDenial("acc_work", tool, true, "Main")).toBe(SUB_PAGES);
    });

  it.each(OTHERS)("a session on Work may use %s", (tool) => {
    expect(accountToolDenial("acc_work", tool, false, "Main")).toBeNull();
  });

  it.each([...MAIN_ONLY, ...OTHERS])("a paired machine's session may use %s (its own login)", (tool) => {
    expect(accountToolDenial(null, tool, false, "Main")).toBeNull();
  });

  it("main_job: the coordinator may call it, a sub-agent never", () => {
    expect(accountToolDenial("acc_work", "mcp__dull__main_job", false, "Main")).toBeNull();
    expect(accountToolDenial("acc_work", "mcp__dull__main_job", true, "Main")).toBe(SUB);
    expect(accountToolDenial("main", "mcp__dull__main_job", true, "Main")).toBe(SUB);
    expect(accountToolDenial("acc_work", "mcp__claude_ai_Slack__slack_read_channel", false, "Home")).toBe(PAGES.replace("on Main", "on Home"));
  });
});

describe("accountChangeNote: a resumed session told when it moves between Main and another account", () => {
  const note = (from: string, to: string) => accountChangeNote({ from, to, toName: NAMES[to] ?? to, main: "Main" });

  it("to another account: the main_job line", () => {
    expect(note("main", "work")).toBe(`[Dull] This session now runs on Work: ${mainJobLine("Main")}`);
    expect(mainJobLine("Main")).toContain("call Artifact and ArtifactComments as usual; Dull runs each call on Main");
    expect(mainJobLine("Main")).toContain("call mcp__dull__main_job: Main runs them");
  });

  it("back to Main: pages and connectors work again", () => {
    expect(note("work", "main")).toBe("[Dull] This session now runs on Main: Artifact and claude.ai connectors work directly again (main_job is gone).");
  });

  it("no line when it stays on Main or moves between other accounts", () => {
    expect(note("main", "main")).toBeNull();
    expect(note("work", "work2")).toBeNull();
    expect(note("work", "work")).toBeNull();
  });
});
