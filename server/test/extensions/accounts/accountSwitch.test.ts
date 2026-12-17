// Switching a task's Claude account (M2): the request check, room per account, the decision per event, the texts.
import { describe, expect, it } from "vitest";
import type { Usage, UsageMeter, UsageWindow } from "../../../../shared/types.ts";
import type { TaskAccountSwitch } from "../../../../shared/extensions/accounts/types.ts";
import { accountRoom, bestAccount, effectiveRoom, mainBack, mainHeld, reserveOn } from "../../../../shared/extensions/accounts/accounts.ts";
import {
  cancelNote, decideSwitch, droppedNote, planSwitch, quietTurn, requestedRow, switchNote, switchRunning, type SwitchContext,
  type SwitchEvent, type SwitchRequest, type SwitchView,
} from "../../../src/extensions/accounts/accountSwitch.ts";

const AT = "2026-11-23T10:00:00.000Z";
const EARLIER = "2026-11-23T09:00:00.000Z";

const usage = (u: Partial<Usage> = {}): Usage => ({
  status: "unknown", rateLimitType: null, utilization: null, resetsAt: null, plan: null, updatedAt: null,
  windows: {}, meters: null, metersAt: null, metersError: null, ...u,
});
const win = (utilization: number | null, status: UsageWindow["status"] = "allowed"): UsageWindow =>
  ({ status, utilization, resetsAt: null, updatedAt: AT });
const meter = (window: UsageMeter["window"], utilization: number | null): UsageMeter => ({ window, utilization, resetsAt: null });
/** Used share of the 5-hour and weekly meters. */
const used = (five: number, week: number) => usage({ meters: [meter("five_hour", five), meter("seven_day", week)] });

const pendingTo = (to: string, s: Partial<TaskAccountSwitch> = {}): TaskAccountSwitch =>
  ({ to, when: "next", by: "owner", reason: "Picked by the owner", requestedAt: EARLIER, phase: "pending", ...s });

describe("planSwitch", () => {
  const accounts: SwitchContext["accounts"] = [
    { id: "main", name: "Main", useInAuto: true, usage: used(0.8, 0.5) },
    { id: "acc_work", name: "Work", useInAuto: true, usage: used(0.1, 0.2) },
    { id: "acc_work2", name: "Work2", useInAuto: true, usage: used(0.3, 0.3) },
    { id: "acc_off", name: "Off", useInAuto: true, usage: used(0, 0) },
  ];
  const ctx = (task: Partial<SwitchContext["task"]> = {}, more: Partial<SwitchContext> = {}): SwitchContext => ({
    task: { accountId: "main", ...task },
    remote: null,
    accounts,
    unusable: (id) => (id === "acc_off" ? "not logged in" : null),
    at: AT,
    ...more,
  });
  const owner = (to: unknown, more: Partial<SwitchRequest> = {}): SwitchRequest => ({ to, by: "owner", ...more });
  const coord = (to: unknown, more: Partial<SwitchRequest> = {}): SwitchRequest => ({ to, by: "coordinator", ...more });

  it("refuses every request for a task on a paired machine", () => {
    for (const by of ["owner", "coordinator", "auto", "dull"] as const) {
      expect(planSwitch({ to: "acc_work", by }, ctx({}, { remote: "Mac" }))).toBe("This task runs on Mac: it uses that computer's own Claude login.");
    }
  });

  it("checks when and to", () => {
    expect(planSwitch(owner("acc_work", { when: "later" }), ctx())).toBe('when must be "next" or "now".');
    expect(planSwitch(owner("  "), ctx())).toBe("Pick an account (to).");
    expect(planSwitch(owner(42), ctx())).toBe("Pick an account (to).");
    expect(planSwitch(owner("acc_nope"), ctx())).toBe("Unknown account.");
    expect(planSwitch(owner("best"), ctx())).toBe("Unknown account.");
    expect(planSwitch(coord("auto"), ctx())).toBe("Unknown account.");
    expect(planSwitch(owner("acc_off"), ctx())).toBe("Off can't be used now (not logged in).");
  });

  it("starts a pending next switch with a default reason; the owner and the Dull agent pin, the coordinator and Auto don't", () => {
    expect(planSwitch(owner(" acc_work "), ctx())).toEqual({
      lock: true, switch: { to: "acc_work", when: "next", by: "owner", reason: "Picked by the owner", requestedAt: AT, phase: "pending" },
    });
    expect(planSwitch({ to: "acc_work", by: "dull", when: "now" }, ctx())).toMatchObject({
      lock: true, switch: { when: "now", reason: "Asked by the owner through the Dull agent" },
    });
    expect(planSwitch({ to: "acc_work", by: "auto" }, ctx())).toEqual({
      switch: { to: "acc_work", when: "next", by: "auto", reason: "More room on that account", requestedAt: AT, phase: "pending" },
    });
    expect(planSwitch(coord("acc_work", { reason: "  5-hour window\n at 92%  " }), ctx())).toEqual({
      switch: { to: "acc_work", when: "next", by: "coordinator", reason: "5-hour window at 92%", requestedAt: AT, phase: "pending" },
    });
    const long = planSwitch(coord("acc_work", { reason: "x".repeat(300) }), ctx());
    expect(typeof long !== "string" && long.switch?.reason.length).toBe(200);
  });

  it("before the first open any account is a switch", () => {
    expect(planSwitch(owner("main"), ctx({ accountId: undefined }))).toMatchObject({ lock: true, switch: { to: "main" } });
  });

  it("a locked task refuses the coordinator but not the owner", () => {
    const locked = ctx({ accountId: "acc_work2", lock: true });
    expect(planSwitch(coord("acc_work"), locked)).toBe("The owner pinned this task to Work2: it stays there.");
    expect(planSwitch(coord("best", { when: "nope" }), locked)).toBe("The owner pinned this task to Work2: it stays there.");
    expect(planSwitch(owner("acc_work"), locked)).toMatchObject({ lock: true, switch: { to: "acc_work" } });
  });

  it("auto unpins and cancels a pending switch", () => {
    expect(planSwitch(owner("auto"), ctx({ lock: true }))).toEqual({ lock: false, cancel: false });
    expect(planSwitch({ to: "auto", by: "dull" }, ctx({ switch: pendingTo("acc_work") }))).toEqual({ lock: false, cancel: true });
  });

  it("best: the coordinator moves to the account with the most room", () => {
    expect(planSwitch(coord("best", { when: "now" }), ctx())).toMatchObject({ switch: { to: "acc_work", when: "now", by: "coordinator" } });
    expect(planSwitch(coord("best"), ctx({ accountId: "acc_work" }))).toBe("You already run on the account with the most room (Work).");
    const full = accounts.map((a) => ({ ...a, usage: used(1, 0.5) }));
    expect(planSwitch(coord("best"), ctx({}, { accounts: full }))).toBe("No account has room now.");
  });

  it("the coordinator moves only to an account in Auto; best skips the others; the owner and the Dull agent move to any", () => {
    const outside = { accounts: accounts.map((a) => (a.id === "acc_work" ? { ...a, useInAuto: false } : a)) };
    expect(planSwitch(coord("acc_work"), ctx({}, outside))).toBe("Work is not in Auto: only the owner can move this task there.");
    expect(planSwitch(coord("best"), ctx({}, outside))).toMatchObject({ switch: { to: "acc_work2", by: "coordinator" } });
    expect(planSwitch(owner("acc_work"), ctx({}, outside))).toMatchObject({ lock: true, switch: { to: "acc_work" } });
    expect(planSwitch({ to: "acc_work", by: "dull" }, ctx({}, outside))).toMatchObject({ lock: true, switch: { to: "acc_work" } });
  });

  it("the current account: the owner pins it and cancels a pending switch; the coordinator is told", () => {
    expect(planSwitch(owner("main"), ctx({ switch: pendingTo("acc_work") }))).toEqual({ lock: true, cancel: true });
    expect(planSwitch({ to: "main", by: "auto" }, ctx())).toEqual({ cancel: false });
    expect(planSwitch(coord("main"), ctx())).toBe("You already run on Main.");
  });

  it("the pending switch's account: now upgrades a next one (phase and requestedAt kept, no pin), else nothing new", () => {
    const asked = ctx({ switch: pendingTo("acc_work", { by: "coordinator", phase: "asked" }) });
    expect(planSwitch(owner("acc_work", { when: "now" }), asked)).toEqual({
      switch: { to: "acc_work", when: "now", by: "owner", reason: "Picked by the owner", requestedAt: EARLIER, phase: "asked" },
    });
    expect(planSwitch(owner("acc_work"), asked)).toEqual({ lock: true });
    expect(planSwitch(coord("acc_work", { when: "now" }), ctx({ switch: pendingTo("acc_work", { when: "now" }) }))).toEqual({});
  });

  it("another account replaces the pending switch", () => {
    expect(planSwitch(owner("acc_work2", { when: "now" }), ctx({ switch: pendingTo("acc_work", { phase: "asked" }) }))).toEqual({
      lock: true,
      switch: { to: "acc_work2", when: "now", by: "owner", reason: "Picked by the owner", requestedAt: AT, phase: "pending" },
      replaces: "acc_work",
    });
  });
});

describe("planSwitch with Main's reserve", () => {
  const accounts = (main: number): SwitchContext["accounts"] => [
    { id: "main", name: "Main", useInAuto: true, usage: used(main, 0) },
    { id: "acc_work", name: "Work", useInAuto: true, usage: used(0.9, 0) },
    { id: "acc_work2", name: "Work2", useInAuto: true, usage: used(0.95, 0) },
  ];
  const ctx = (main: number, accountId = "acc_work2"): SwitchContext => ({ task: { accountId }, remote: null, accounts: accounts(main), unusable: () => null, at: AT });
  const KEEPS = "Main keeps its last 15% for pages and connectors: pick another account. Your Artifact calls run on Main from any account; for a claude.ai connector step, call mcp__dull__main_job.";

  it("the coordinator can't move to a held Main; best skips it; the owner and the Dull agent can", () => {
    expect(planSwitch({ to: "main", by: "coordinator" }, ctx(0.82))).toBe(KEEPS);
    expect(planSwitch({ to: "best", by: "coordinator" }, ctx(0.82))).toMatchObject({ switch: { to: "acc_work" } });
    expect(planSwitch({ to: "best", by: "coordinator" }, ctx(0.82, "acc_work"))).toBe("You already run on the account with the most room (Work).");
    expect(planSwitch({ to: "main", by: "owner" }, ctx(0.82))).toMatchObject({ lock: true, switch: { to: "main" } });
    expect(planSwitch({ to: "main", by: "dull" }, ctx(0.82))).toMatchObject({ lock: true, switch: { to: "main" } });
  });

  it("Main above its reserve: the coordinator may move there, and best ranks it after the reserve", () => {
    expect(planSwitch({ to: "main", by: "coordinator" }, ctx(0.79))).toMatchObject({ switch: { to: "main", by: "coordinator" } });
    expect(planSwitch({ to: "best", by: "coordinator" }, ctx(0.7))).toMatchObject({ switch: { to: "main" } });
    const work2At80 = accounts(0.7).map((a) => (a.id === "acc_work2" ? { ...a, usage: used(0.8, 0) } : a));
    expect(planSwitch({ to: "best", by: "coordinator" }, { ...ctx(0.7, "acc_work"), accounts: work2At80 })).toMatchObject({ switch: { to: "acc_work2" } });
  });
});

describe("Main's reserve", () => {
  const NOW = Date.parse(AT);
  const acc = (id: string, u: Usage, useInAuto = true) => ({ id, name: id, useInAuto, usage: u });
  const metersAt = (five: [number, string | null], week: [number, string | null] = [0, null]) => usage({ meters: [
    { window: "five_hour", utilization: five[0], resetsAt: five[1] }, { window: "seven_day", utilization: week[0], resetsAt: week[1] },
  ] });
  const LATER = "2026-11-23T12:00:00.000Z";
  const TOMORROW = "2026-11-24T09:00:00.000Z";

  it("effectiveRoom: Main's room less 15% when the reserve is on, floor 0; others as accountRoom", () => {
    expect(effectiveRoom(acc("main", used(0.5, 0)), true)).toBeCloseTo(0.35);
    expect(effectiveRoom(acc("main", used(0.5, 0)), false)).toBeCloseTo(0.5);
    expect(effectiveRoom(acc("main", used(0.9, 0)), true)).toBe(0);
    expect(effectiveRoom(acc("b", used(0.5, 0)), true)).toBeCloseTo(0.5);
    expect(effectiveRoom(acc("main", usage({ limitedUntil: LATER })), true, undefined, NOW)).toBe(0);
    expect(effectiveRoom(acc("main", usage()), true)).toBe(0.5);
    expect(effectiveRoom(acc("main", usage({ meters: [{ ...meter("five_hour", 0.9), resetsAt: EARLIER }] })), true, undefined, NOW)).toBe(0.5);
  });

  it("reserveOn: another account for Auto that is usable, or out at its limit", () => {
    const main = acc("main", used(0.9, 0));
    const usable = () => null;
    const blocked = (why: string) => (id: string) => (id === "b" ? why : null);
    expect(reserveOn([main], usable, NOW)).toBe(false);
    expect(reserveOn([main, acc("b", used(0, 0))], usable, NOW)).toBe(true);
    expect(reserveOn([main, acc("b", used(0, 0))], blocked("not logged in"), NOW)).toBe(false);
    expect(reserveOn([main, acc("b", used(0, 0))], blocked("its folder is missing"), NOW)).toBe(false);
    expect(reserveOn([main, acc("b", used(0, 0), false)], usable, NOW)).toBe(false);
    expect(reserveOn([main, acc("b", usage({ limitedUntil: LATER }))], blocked("at its usage limit"), NOW)).toBe(true);
    expect(reserveOn([main, acc("b", usage({ limitedUntil: EARLIER }))], blocked("not logged in"), NOW)).toBe(false);
    expect(reserveOn([main, acc("b", used(0, 0), false), acc("c", used(0, 0))], usable, NOW)).toBe(true);
  });

  it("mainHeld: the reserve is on and Main's effective room <= 0.05", () => {
    const b = acc("b", used(0, 0));
    const usable = () => null;
    expect(mainHeld([acc("main", used(0.8, 0)), b], usable, undefined, NOW)).toBe(true);
    expect(mainHeld([acc("main", used(0.79, 0)), b], usable, undefined, NOW)).toBe(false);
    expect(mainHeld([acc("main", used(0.95, 0))], usable, undefined, NOW)).toBe(false);
    expect(mainHeld([acc("main", used(0.95, 0)), b], (id) => (id === "b" ? "not logged in" : null), undefined, NOW)).toBe(false);
    expect(mainHeld([acc("main", used(0.95, 0)), acc("b", used(0, 0), false)], usable, undefined, NOW)).toBe(false);
    expect(mainHeld([acc("main", usage({ limitedUntil: LATER })), b], usable, undefined, NOW)).toBe(true);
    expect(mainHeld([acc("main", usage({ meters: [meter("five_hour", 0), meter("seven_day_opus", 0.9)] })), b], usable, "claude-opus-5-5", NOW)).toBe(true);
    expect(mainHeld([b, acc("c", used(1, 1))], usable, undefined, NOW)).toBe(false);
  });

  it("mainBack: the last reset of the windows that hold Main; unknown = null", () => {
    expect(mainBack(metersAt([0.9, LATER]), undefined, NOW)).toBe(LATER);
    expect(mainBack(metersAt([0.9, LATER], [0.85, TOMORROW]), undefined, NOW)).toBe(TOMORROW);
    expect(mainBack(metersAt([0.9, LATER], [0.5, TOMORROW]), undefined, NOW)).toBe(LATER);
    expect(mainBack(metersAt([0.9, null]), undefined, NOW)).toBeNull();
    expect(mainBack(usage({ windows: { five_hour: { ...win(0.88), resetsAt: Date.parse(LATER) / 1000 } } }), undefined, NOW)).toBe(LATER);
    expect(mainBack(usage({ meters: [meter("five_hour", 0.2)], limitedUntil: LATER }), undefined, NOW)).toBeNull();
  });

  it("bestAccount with the reserve: ranks by effective room and skips a held Main", () => {
    const usable = () => null;
    const held = [acc("main", used(0.82, 0)), acc("b", used(0.9, 0))];
    expect(bestAccount(held, usable, null)).toBe("main");
    expect(bestAccount(held, usable, null, undefined, undefined, true)).toBe("b");
    expect(bestAccount(held.slice(0, 1), usable, "main", undefined, undefined, true)).toBeNull();
    const roomy = [acc("main", used(0.5, 0)), acc("b", used(0.6, 0))];
    expect(bestAccount(roomy, usable, null)).toBe("main");
    expect(bestAccount(roomy, usable, null, undefined, undefined, true)).toBe("b");
  });
});

describe("accountRoom", () => {
  it("the least room over the 5-hour and weekly windows, meters first", () => {
    expect(accountRoom(used(0.42, 0.61))).toBeCloseTo(0.39);
    expect(accountRoom(usage({ meters: [meter("five_hour", 0.1)], windows: { five_hour: win(0.9), seven_day: win(0.3) } }))).toBeCloseTo(0.7);
    expect(accountRoom(usage({ meters: [meter("five_hour", null)], windows: { five_hour: win(0.6) } }))).toBeCloseTo(0.4);
  });

  it("windows when no meters; a rejected window has no room; clamped to 0..1", () => {
    expect(accountRoom(usage({ windows: { five_hour: win(0.2), seven_day: win(0.3) } }))).toBeCloseTo(0.7);
    expect(accountRoom(usage({ windows: { five_hour: win(0.2), seven_day: win(null, "rejected") } }))).toBe(0);
    expect(accountRoom(used(1.3, 0.2))).toBe(0);
    expect(accountRoom(used(-0.1, -0.2))).toBe(1);
  });

  it("nothing known = 0.5", () => {
    expect(accountRoom(usage())).toBe(0.5);
    expect(accountRoom(usage({ meters: [], windows: { overage: win(0.9) } }))).toBe(0.5);
  });

  it("the model family's weekly window counts only for that family", () => {
    const u = usage({ meters: [meter("five_hour", 0.1), meter("seven_day", 0.2), meter("seven_day_opus", 0.9)], windows: { seven_day_sonnet: win(0.7) } });
    expect(accountRoom(u)).toBeCloseTo(0.8);
    expect(accountRoom(u, "claude-opus-5-5")).toBeCloseTo(0.1);
    expect(accountRoom(u, "sonnet")).toBeCloseTo(0.3);
    expect(accountRoom(u, "haiku")).toBeCloseTo(0.8);
  });

  describe("with the time", () => {
    const NOW = Date.parse(AT);
    const PAST = "2026-11-23T09:59:59.000Z";
    const LATER = "2026-11-23T12:00:00.000Z";
    const sec = (iso: string) => Date.parse(iso) / 1000;
    const pastMeter = { ...meter("five_hour", 0.95), resetsAt: PAST };
    const laterMeter = { ...meter("five_hour", 0.95), resetsAt: LATER };

    it.each<[string, Usage, number]>([
      ["a meter whose reset passed is unknown", usage({ meters: [pastMeter, meter("seven_day", 0.4)] }), 0.6],
      ["a meter reset at now is over", usage({ meters: [{ ...pastMeter, resetsAt: AT }] }), 0.5],
      ["a meter still in its period counts", usage({ meters: [laterMeter, meter("seven_day", 0.4)] }), 0.05],
      ["a past meter falls back to its window", usage({ meters: [pastMeter], windows: { five_hour: { ...win(0.3), resetsAt: sec(LATER) } } }), 0.7],
      ["a rejected window whose reset passed is unknown", usage({ windows: { five_hour: { ...win(null, "rejected"), resetsAt: sec(PAST) } } }), 0.5],
      ["a rejected window still in its period = 0", usage({ windows: { five_hour: { ...win(null, "rejected"), resetsAt: sec(LATER) } } }), 0],
      ["a bad meter time counts as current", usage({ meters: [{ ...pastMeter, resetsAt: "soon" }] }), 0.05],
      ["out until later = 0", usage({ meters: [meter("five_hour", 0)], limitedUntil: LATER }), 0],
      ["out until a time that passed is not out", usage({ meters: [meter("five_hour", 0.2)], limitedUntil: PAST }), 0.8],
      ["limitedUntil null is not out", usage({ limitedUntil: null }), 0.5],
    ])("%s", (_, u, room) => {
      expect(accountRoom(u, undefined, NOW)).toBeCloseTo(room);
    });

    it("without the time, resets and limitedUntil are not read (as in M2)", () => {
      expect(accountRoom(usage({ meters: [pastMeter] }))).toBeCloseTo(0.05);
      expect(accountRoom(usage({ limitedUntil: LATER }))).toBe(0.5);
    });

    it("bestAccount skips an account that is out and reads past resets as unknown", () => {
      const acc = (id: string, u: Usage) => ({ id, name: id, useInAuto: true, usage: u });
      const list = [acc("main", usage({ meters: [meter("five_hour", 0)], limitedUntil: LATER })), acc("b", usage({ meters: [pastMeter] }))];
      expect(bestAccount(list, () => null, null)).toBe("main");
      expect(bestAccount(list, () => null, null, undefined, NOW)).toBe("b");
    });

    it("the coordinator's best skips an account that is out", () => {
      const accounts: SwitchContext["accounts"] = [
        { id: "main", name: "Main", useInAuto: true, usage: used(0.8, 0.5) },
        { id: "acc_work", name: "Work", useInAuto: true, usage: { ...used(0, 0), limitedUntil: LATER } },
        { id: "acc_work2", name: "Work2", useInAuto: true, usage: used(0.3, 0.3) },
      ];
      const ctx: SwitchContext = { task: { accountId: "main" }, remote: null, accounts, unusable: () => null, at: AT };
      expect(planSwitch({ to: "best", by: "coordinator" }, ctx)).toMatchObject({ switch: { to: "acc_work2" } });
    });
  });
});

describe("bestAccount", () => {
  const acc = (id: string, u: Usage, useInAuto = true) => ({ id, name: id, useInAuto, usage: u });
  const usable = () => null;

  it("most room among useInAuto, usable accounts with room left", () => {
    const list = [acc("main", used(0.5, 0.5)), acc("a", used(0.1, 0.1), false), acc("b", used(0.2, 0.2)), acc("c", used(0, 0))];
    expect(bestAccount(list, (id) => (id === "c" ? "its folder is missing" : null), null)).toBe("b");
    expect(bestAccount([acc("main", used(1, 0)), acc("b", usage({ windows: { five_hour: win(0.1, "rejected") } }))], usable, null)).toBeNull();
    expect(bestAccount([], usable, null)).toBeNull();
  });

  it("ties: the current account, then main, then list order", () => {
    const list = [acc("a", used(0.2, 0.2)), acc("b", used(0.2, 0.2)), acc("main", used(0.2, 0.2))];
    expect(bestAccount(list, usable, "b")).toBe("b");
    expect(bestAccount(list, usable, null)).toBe("main");
    expect(bestAccount(list.slice(0, 2), usable, null)).toBe("a");
  });

  it("the model's family window decides", () => {
    const list = [acc("main", usage({ meters: [meter("five_hour", 0.1), meter("seven_day_opus", 0.95)] })), acc("b", used(0.4, 0.4))];
    expect(bestAccount(list, usable, null)).toBe("main");
    expect(bestAccount(list, usable, null, "opus")).toBe("b");
  });
});

describe("decideSwitch", () => {
  const view = (v: Partial<SwitchView> = {}): SwitchView => ({
    session: "busy", running: false, blocked: false, delivered: false, confirmed: false, interrupting: false, stopped: false, ...v,
  });
  const next = { when: "next" } as const;
  const now = { when: "now" } as const;
  const request: SwitchEvent = { kind: "request" };
  const turnEnd: SwitchEvent = { kind: "turn-end", ok: true };
  const settled: SwitchEvent = { kind: "settled" };
  const sw = (resume: boolean) => ({ do: "switch", resume });
  const none = { do: "none" };

  it("no session: set at once, whatever else; blocked: wait", () => {
    for (const e of [request, turnEnd, settled]) {
      expect(decideSwitch(next, e, view({ session: "none", blocked: true, running: true }))).toEqual({ do: "set" });
      expect(decideSwitch(now, e, view({ blocked: true }))).toEqual(none);
    }
  });

  it.each([
    ["confirmed", next, { confirmed: true }, none],
    ["now", now, {}, { do: "interrupt" }],
    ["now, interrupting", now, { interrupting: true }, none],
    ["now, the coordinator's own", now, { delivered: true, confirmed: true }, none],
    ["now, running, stopped", now, { running: true, stopped: true }, sw(false)],
    ["next: never asks, waits for the turn end", next, {}, none],
    ["next, delivered", next, { delivered: true }, none],
    ["next, running, stopped", next, { running: true, stopped: true }, none],
    ["next, stopped", next, { stopped: true }, sw(false)],
  ])("request, busy, %s", (_, s, v, out) => {
    expect(decideSwitch(s, request, view(v))).toEqual(out);
  });

  it.each([
    ["quiet: the next message resumes it", next, {}, sw(false)],
    ["quiet, delivered", next, { delivered: true }, sw(true)],
    ["quiet, delivered, stopped", next, { delivered: true, stopped: true }, sw(false)],
    ["now, running", now, { running: true }, sw(true)],
    ["now, running, stopped", now, { running: true, stopped: true }, sw(false)],
    ["next, running: never asks, waits for the settle", next, { running: true }, none],
    ["next, running, delivered", next, { running: true, delivered: true }, none],
    ["next, running, stopped", next, { running: true, stopped: true }, none],
  ])("request, idle, %s", (_, s, v, out) => {
    expect(decideSwitch(s, request, view({ session: "idle", ...v }))).toEqual(out);
  });

  it.each([
    ["confirmed", next, { confirmed: true, running: true }, sw(true)],
    ["interrupting", now, { interrupting: true }, sw(true)],
    ["now", now, { running: true }, sw(true)],
    ["confirmed, stopped", next, { confirmed: true, stopped: true }, sw(false)],
    ["now, running, stopped", now, { running: true, stopped: true }, sw(false)],
    ["next, running, stopped", next, { running: true, stopped: true }, none],
    ["nothing running: quietly, the next message resumes it", next, {}, sw(false)],
    ["nothing running, the coordinator's own", next, { delivered: true }, sw(true)],
    ["running, the coordinator's own", next, { running: true, delivered: true }, none],
    ["running: never asks, waits for the settle", next, { running: true }, none],
  ])("turn-end, %s", (_, s, v, out) => {
    expect(decideSwitch(s, turnEnd, view({ session: "idle", ...v }))).toEqual(out);
  });

  it.each([
    ["nothing running", {}, sw(false)],
    ["nothing running, delivered", { delivered: true }, sw(true)],
    ["nothing running, delivered, stopped", { delivered: true, stopped: true }, sw(false)],
    ["still running", { running: true, delivered: true }, none],
  ])("settled, %s", (_, v, out) => {
    expect(decideSwitch(next, settled, view({ session: "idle", ...v }))).toEqual(out);
  });
});

describe("switchRunning", () => {
  const none = { background: false, subAgents: false, scripts: false };
  it("background tasks hold a switch only while the task runs; sub-agents and scripts always", () => {
    expect(switchRunning("running", { ...none, background: true })).toBe(true);
    for (const status of ["waiting", "done", "review", "paused", "stopped"] as const) {
      expect(switchRunning(status, { ...none, background: true })).toBe(false);
      expect(switchRunning(status, { ...none, background: true, subAgents: true })).toBe(true);
      expect(switchRunning(status, { ...none, scripts: true })).toBe(true);
    }
    expect(switchRunning("running", none)).toBe(false);
  });
});

describe("quietTurn", () => {
  it("the confirming turn and an interrupted turn's result are quiet, unless the owner stopped the task", () => {
    const v = (x: Partial<SwitchView>): SwitchView => ({
      session: "idle", running: false, blocked: false, delivered: true, confirmed: false, interrupting: false, stopped: false, ...x,
    });
    expect(quietTurn(v({ confirmed: true }), true)).toBe(true);
    expect(quietTurn(v({ interrupting: true }), false)).toBe(true);
    expect(quietTurn(v({ interrupting: true }), true)).toBe(false);
    expect(quietTurn(v({}), false)).toBe(false);
    expect(quietTurn(v({ confirmed: true, stopped: true }), true)).toBe(false);
  });
});

describe("texts", () => {
  it("the switch note with every part", () => {
    expect(switchNote({
      from: "Main", to: "Work", by: "auto", reason: "More room on that account",
      agents: [{ name: "coder", type: "general-purpose", description: "S1 batch", agentId: "a1" }, { name: "scout", agentId: "a2" }],
      background: [{ type: "Monitor", description: "wait for\nCI" }],
      scripts: ["Build", "Lint"],
      integrations: [{ name: "Acme", openJobs: ["j-12", "j-13"] }],
    })).toBe([
      "[Dull] Your Claude account changed from Main to Work (More room on that account, Dull). Your Claude process restarted; this session keeps its full context.",
      "Sub-agents stopped mid-work:",
      "- coder (general-purpose): S1 batch · agent id a1",
      "- scout · agent id a2",
      "Continue each with SendMessage (to: its agent id). If that fails, start it again with the same brief from your notes.",
      "Background tasks that stopped:",
      "- Monitor: wait for CI",
      "Start again the ones you still need.",
      "Scripts that stopped: Build, Lint. Run them again if needed.",
      "Acme: your jobs (j-12, j-13) stay with Dull, and their news still reaches you. Nothing to rejoin or re-arm.",
      "Then continue the task where you left off.",
    ].join("\n"));
  });

  it("the switch note per integration with open jobs; one without open jobs adds no line", () => {
    expect(switchNote({
      from: "Main", to: "Work", by: "owner", reason: "r", agents: [], background: [], scripts: [],
      integrations: [{ name: "Acme", openJobs: [] }, { name: "Globex", openJobs: ["j-12", "j-13"] }],
    }).split("\n").slice(1)).toEqual([
      "Globex: your jobs (j-12, j-13) stay with Dull, and their news still reaches you. Nothing to rejoin or re-arm.",
      "Then continue the task where you left off.",
    ]);
  });

  it("the switch note with nothing stopped", () => {
    expect(switchNote({ from: "Work", to: "Main", by: "owner", reason: "Picked by the owner", agents: [], background: [], scripts: [], integrations: [] }))
      .toBe("[Dull] Your Claude account changed from Work to Main (Picked by the owner, the owner). Your Claude process restarted; " +
        "this session keeps its full context.\nThen continue the task where you left off.");
  });

  it("the cancel and drop notes name the account", () => {
    expect(cancelNote("Work")).toBe("[Dull] The account switch to Work was cancelled. Carry on.");
    expect(droppedNote("Work", "not logged in")).toBe("[Dull] The account switch to Work was dropped (not logged in). Carry on.");
  });

  it("the requested row names who asked when the reason doesn't", () => {
    expect(requestedRow("Work", "next", "owner", "Picked by the owner")).toBe("Account switch to Work requested · next good moment · Picked by the owner");
    expect(requestedRow("Work", "now", "coordinator", "5-hour window at 92%", "Main"))
      .toBe("Account switch to Work requested by the coordinator · now · 5-hour window at 92% · replaces the switch to Main");
  });
});
