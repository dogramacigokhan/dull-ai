// Plan limits of one login (planLimit.ts): out and its reset, limit detection, the limit check's rules (d-0132), a paired
// machine's own login, texts.
import { describe, expect, it } from "vitest";
import type { SDKRateLimitInfo } from "@anthropic-ai/claude-agent-sdk";
import type { Usage, UsageMeter } from "../../shared/types.ts";
import {
  checkEveryMs, isLimitHit, limitCleared, limitResumeNote, limitRow, limitUntil, limitWindow, machineLimitClears, machineOutPushText,
  machineWait, outPushLine, outUntil, planOutPushText, RESUME_NOW_ROW, roomAgainRow, settleBackoff, turnLimit, waitDetail,
  type LimitMessage, type TurnLimit, type TurnResult,
} from "../src/planLimit.ts";

// local times: whenText shows the server's clock
const at = (h: number, m = 0, day = 23) => new Date(2026, 10, day, h, m).toISOString();
const NOW = Date.parse(at(12));
const sec = (iso: string) => Date.parse(iso) / 1000;

const usage = (u: Partial<Usage> = {}): Usage => ({
  status: "unknown", rateLimitType: null, utilization: null, resetsAt: null, plan: null, updatedAt: null,
  windows: {}, meters: null, metersAt: null, metersError: null, ...u,
});
const meter = (window: UsageMeter["window"], utilization: number | null): UsageMeter => ({ window, utilization, resetsAt: null });
/** Used share of the 5-hour meter (the weekly one at 0); out = limitedUntil. */
const used = (five: number, out: string | null = null) => usage({ meters: [meter("five_hour", five), meter("seven_day", 0)], limitedUntil: out });

describe("outUntil and limitUntil", () => {
  it("out only while limitedUntil is ahead", () => {
    expect(outUntil(used(0, at(17)), NOW)).toBe(at(17));
    expect(outUntil(used(0, at(12)), NOW)).toBeNull();
    expect(outUntil(used(0, null), NOW)).toBeNull();
    expect(outUntil(usage(), NOW)).toBeNull();
  });

  it.each<[string, number | string | null | undefined, string]>([
    ["a future reset in unix seconds", sec(at(17)), at(17)],
    ["a future ISO reset", at(17), at(17)],
    ["a past reset: now + 5 min", sec(at(11)), at(12, 5)],
    ["a reset at now: now + 5 min", at(12), at(12, 5)],
    ["unknown: now + 5 min", null, at(12, 5)],
    ["undefined: now + 5 min", undefined, at(12, 5)],
    ["not a time: now + 5 min", "soon", at(12, 5)],
  ])("limitUntil: %s", (_, resetsAt, out) => {
    expect(limitUntil(resetsAt, NOW)).toBe(out);
  });

  it("limitUntil takes another fallback", () => {
    expect(limitUntil(null, NOW, 60_000)).toBe(at(12, 1));
  });
});

describe("limit detection", () => {
  const RESET = sec(at(18));
  const EARLY = sec(at(17));
  const plan = (resetsAt = RESET, rateLimitType: SDKRateLimitInfo["rateLimitType"] = "five_hour"): LimitMessage =>
    ({ kind: "rate-limit", info: { status: "rejected", resetsAt, rateLimitType } });
  const throttle: LimitMessage = { kind: "rate-limit", info: { status: "rejected" } };
  const allowed: LimitMessage = { kind: "rate-limit", info: { status: "allowed", utilization: 0.5, rateLimitType: "five_hour" } };
  const params = (resetsAt: number, rateLimitType = "five_hour") => ({ rate_limit_info: { status: "rejected", resetsAt, rateLimitType } });
  const usageLimit = (parentToolUseId: string | null = null, resetsAt = RESET): LimitMessage =>
    ({ kind: "assistant", parentToolUseId, apiError: "usage_limit_reached", apiErrorParams: params(resetsAt) });
  const fold = (...ms: LimitMessage[]) => ms.reduce<TurnLimit | null>(turnLimit, null);
  const failed = (text: string, r: Partial<TurnResult> = {}): TurnResult => ({ ok: false, text, ...r });
  const HIT_TEXT = "You've hit your 5-hour limit · resets 6pm (Europe/London)";

  it("folds what the turn saw", () => {
    expect(fold()).toBeNull();
    expect(fold(throttle, allowed)).toBeNull();
    expect(fold(plan())).toEqual({ usage: null, rejected: { resetsAt: RESET, window: "five_hour" } });
    expect(fold(plan(), allowed)).toEqual({ usage: null, rejected: null });
    expect(fold(plan(EARLY), plan(RESET, "seven_day"))).toEqual({ usage: null, rejected: { resetsAt: RESET, window: "seven_day" } });
    expect(fold(usageLimit())).toEqual({ usage: { resetsAt: RESET, window: "five_hour" }, rejected: null });
    expect(fold(usageLimit("toolu_1"), { kind: "assistant", parentToolUseId: null, apiError: "rate_limit" })).toBeNull();
    expect(fold({ kind: "assistant", parentToolUseId: null, apiError: "usage_limit_reached", apiErrorParams: "x" }))
      .toEqual({ usage: { resetsAt: null }, rejected: null });
  });

  it.each<[string, TurnLimit | null, TurnResult, ReturnType<typeof isLimitHit>]>([
    ["the result's usage_limit_reached with its reset",
      null, failed(HIT_TEXT, { apiError: "usage_limit_reached", apiErrorStatus: 429, apiErrorParams: params(RESET, "seven_day") }),
      { resetsAt: RESET, window: "seven_day" }],
    ["the result's reset wins over the turn's",
      fold(plan(EARLY), usageLimit(null, EARLY)), failed(HIT_TEXT, { apiError: "usage_limit_reached", apiErrorParams: params(RESET) }),
      { resetsAt: RESET, window: "five_hour" }],
    ["the coordinator's assistant usage_limit_reached gives the reset", fold(usageLimit()), failed(HIT_TEXT), { resetsAt: RESET, window: "five_hour" }],
    ["the assistant's reset before the event's", fold(plan(EARLY), usageLimit()), failed("Error"), { resetsAt: RESET, window: "five_hour" }],
    ["the text alone: no reset", null, failed(HIT_TEXT), { resetsAt: null }],
    ["the text, with the event's reset", fold(plan()), failed(HIT_TEXT, { apiErrorStatus: 429 }), { resetsAt: RESET, window: "five_hour" }],
    ["each prefix of the SDK", null, failed("You're out of usage credits · resets 6pm (UTC)"), { resetsAt: null }],
    ["leading spaces", null, failed("  You've hit your weekly limit · resets Nov 24 at 9pm (UTC)"), { resetsAt: null }],
    ["a 429 that passes the plan's message on (the e2e fake)",
      null, failed("API Error: Request rejected (429) · You've hit your 5-hour limit · resets 6pm (UTC)", { apiErrorStatus: 429 }), { resetsAt: null }],
    ["a plan-limit event and a 429",
      fold(plan()), failed("API Error: Request rejected (429) · Number of request tokens has exceeded your rate limit", { apiErrorStatus: 429 }),
      { resetsAt: RESET, window: "five_hour" }],
    ["a plan-limit event without a 429", fold(plan()), failed("API Error: 500 Internal server error", { apiErrorStatus: 500 }), null],
    ["a throttle event and a 429", fold(throttle), failed("API Error: Request rejected (429) · slow down", { apiErrorStatus: 429 }), null],
    ["a plan-limit event cleared by an allowed one", fold(plan(), allowed), failed("API Error: Request rejected (429) · slow down", { apiErrorStatus: 429 }), null],
    ["a sub-agent's usage_limit_reached", fold(usageLimit("toolu_1")), failed("Error: the sub-agent failed"), null],
    ["a successful turn", fold(usageLimit()), { ok: true, text: HIT_TEXT, apiError: "usage_limit_reached" }, null],
    ["the org policy", fold(plan()), failed("This service is disabled for your org", { apiErrorStatus: 429 }), null],
    ["the org policy through a 429", fold(plan()), failed("API Error: Request rejected (429) · This service is disabled for your org", { apiErrorStatus: 429 }), null],
    ["a server throttle",
      fold(plan()), failed("API Error: Server is temporarily limiting requests (not your usage limit) · this may be a temporary capacity issue.", { apiErrorStatus: 429 }),
      null],
    ["a plain rate_limit error (model capacity)", null, failed("Opus is experiencing high load, please use /model to switch to Sonnet"), null],
    ["overloaded", null, failed("Repeated 529 Overloaded errors", { apiErrorStatus: 529 }), null],
    ["the context window", null, failed("Prompt is too long"), null],
    ["the text in the middle", null, failed("Error: You've hit your 5-hour limit"), null],
  ])("%s", (_, turn, result, out) => {
    expect(isLimitHit(turn, result)).toEqual(out);
  });
});

describe("the limit check (d-0132)", () => {
  /** Out until 17:00 since 11:50 on the weekly window; meters read at 11:55. */
  const held = (meters: UsageMeter[], u: Partial<Usage> = {}) => usage({
    limitedUntil: at(17), limitedAt: at(11, 50), limitedWindow: "seven_day", meters, metersAt: at(11, 55), ...u,
  });
  const week = (utilization: number | null, resetsAt: string | null = at(17)) => ({ ...meter("seven_day", utilization), resetsAt });

  it("the refused window's meter decides: room under 100% or past its reset", () => {
    expect(limitCleared(held([meter("five_hour", 1), week(0.02)]), NOW)).toBe(true);
    expect(limitCleared(held([meter("five_hour", 0), week(1)]), NOW)).toBe(false);
    expect(limitCleared(held([week(1, at(11, 59))]), NOW)).toBe(true);
    expect(limitCleared(held([week(null)]), NOW)).toBe(false);
  });

  it("only meters read after the hit, without an error, while the login is out", () => {
    expect(limitCleared(held([week(0.02)], { metersAt: at(11, 40) }), NOW)).toBe(false);
    expect(limitCleared(held([week(0.02)], { metersAt: at(11, 50) }), NOW)).toBe(false);
    expect(limitCleared(held([week(0.02)], { limitedAt: null }), NOW)).toBe(false);
    expect(limitCleared(held([week(0.02)], { metersError: "Couldn't fetch plan usage: timeout" }), NOW)).toBe(false);
    expect(limitCleared(held([week(0.02)], { limitedUntil: at(11) }), NOW)).toBe(false);
    expect(limitCleared(held([]), NOW)).toBe(false);
  });

  it("a window without a meter of its own (unknown, overage): every meter but extra usage shows room", () => {
    for (const limitedWindow of [null, "overage"] as const) {
      expect(limitCleared(held([meter("five_hour", 0.2), week(0.5), meter("extra_usage", 1)], { limitedWindow }), NOW)).toBe(true);
      expect(limitCleared(held([meter("five_hour", 1), week(0.5)], { limitedWindow }), NOW)).toBe(false);
      expect(limitCleared(held([meter("extra_usage", 0)], { limitedWindow }), NOW)).toBe(false);
    }
    // the refused window's meter isn't among them: the same rule
    expect(limitCleared(held([meter("five_hour", 0.2)], { limitedWindow: "seven_day_opus" }), NOW)).toBe(true);
  });

  it("limitWindow keeps the known windows only", () => {
    expect(limitWindow("seven_day")).toBe("seven_day");
    expect(limitWindow("five_hour")).toBe("five_hour");
    expect(limitWindow("weekly")).toBeNull();
    expect(limitWindow(undefined)).toBeNull();
  });

  it("checkEveryMs doubles per miss up to 15 minutes (a base above that stays)", () => {
    expect([0, 1, 2, 3, 4, 9].map((m) => checkEveryMs(m))).toEqual([60_000, 120_000, 240_000, 480_000, 900_000, 900_000]);
    expect([0, 3].map((m) => checkEveryMs(m, 2000))).toEqual([2000, 16_000]);
    expect(checkEveryMs(2, 20 * 60_000)).toBe(20 * 60_000);
  });

  it("settleBackoff: a new hit within 10 minutes of the clear is a miss; a request through, a later hit or 10 quiet minutes reset", () => {
    const b = { misses: 1, clearedAtMs: NOW };
    const window = (status: "allowed" | "rejected", updatedAt: string) => ({ five_hour: { status, utilization: null, resetsAt: null, updatedAt } });
    expect(settleBackoff({ misses: 2, clearedAtMs: null }, { limitedAt: at(12, 5), windows: {} }, NOW)).toEqual({ misses: 2, clearedAtMs: null });
    expect(settleBackoff(b, { limitedAt: at(12, 2), windows: {} }, NOW)).toEqual({ misses: 2, clearedAtMs: null });
    expect(settleBackoff(b, { limitedAt: at(12, 12), windows: {} }, NOW)).toEqual({ misses: 0, clearedAtMs: null });
    expect(settleBackoff(b, { limitedAt: at(11, 50), windows: window("allowed", at(12, 1)) }, NOW)).toEqual({ misses: 0, clearedAtMs: null });
    expect(settleBackoff(b, { limitedAt: at(11, 50), windows: window("allowed", at(11, 59)) }, NOW + 60_000)).toBe(b);
    expect(settleBackoff(b, { limitedAt: at(11, 50), windows: window("rejected", at(12, 1)) }, NOW + 60_000)).toBe(b);
    expect(settleBackoff(b, { limitedAt: at(11, 50), windows: {} }, NOW + 10 * 60_000)).toEqual({ misses: 0, clearedAtMs: null });
  });
});

describe("a paired machine's own login at its limit (d-0132)", () => {
  const limit = (until: string, window: "seven_day" | null = "seven_day") => ({ until, at: at(11, 50), window });
  const mac = (l: ReturnType<typeof limit> | null) => ({ id: "m_mac", name: "Mac", limit: l });

  it("machineWait: held while the mark's reset is ahead, named after the machine, with the check's interval", () => {
    const w = machineWait(mac(limit(at(17))), NOW, 60_000);
    expect(w).toEqual({ name: "Mac", machineId: "m_mac", resetsAt: at(17), checkEveryMs: 60_000 });
    expect(waitDetail(w!.name, w!.resetsAt, NOW, w!.checkEveryMs)).toBe("Held by Mac's usage limit · checking every minute · resets 17:00");
    expect(machineWait(mac(limit(at(17))), NOW, null)?.checkEveryMs).toBeNull();
    expect(machineWait(mac(limit(at(11, 59))), NOW, 60_000)).toBeNull();
    expect(machineWait(mac(null), NOW, 60_000)).toBeNull();
  });

  it("machineLimitClears: a request through on the refused window (or any, with the window unknown); never a refusal", () => {
    const info = (status: SDKRateLimitInfo["status"], rateLimitType?: SDKRateLimitInfo["rateLimitType"]) => ({ status, rateLimitType });
    expect(machineLimitClears(limit(at(17)), info("allowed", "seven_day"))).toBe(true);
    expect(machineLimitClears(limit(at(17)), info("allowed_warning", "seven_day"))).toBe(true);
    expect(machineLimitClears(limit(at(17)), info("allowed", "five_hour"))).toBe(false);
    expect(machineLimitClears(limit(at(17)), info("allowed"))).toBe(false);
    expect(machineLimitClears(limit(at(17)), info("rejected", "seven_day"))).toBe(false);
    expect(machineLimitClears(limit(at(17), null), info("allowed", "five_hour"))).toBe(true);
    expect(machineLimitClears(limit(at(17), null), info("rejected"))).toBe(false);
  });

  it("the push names the machine", () => {
    expect(machineOutPushText({ machine: "Mac", resetsAt: at(17), waiting: 2, nowMs: NOW }))
      .toEqual({ title: "Claude plan limit reached on Mac", line: "2 tasks wait and continue at 17:00." });
  });
});

describe("texts", () => {
  it("the wait detail names whose limit it is (null: the usage limit) and the check's interval, drops a reset that is unknown or past", () => {
    expect(waitDetail("Mac", at(17), NOW)).toBe("Held by Mac's usage limit · resets 17:00");
    expect(waitDetail(null, sec(at(17, 30)), NOW)).toBe("Held by the usage limit · resets 17:30");
    expect(waitDetail(null, at(9, 0, 24), NOW)).toBe("Held by the usage limit · resets tomorrow at 09:00");
    expect(waitDetail("Mac", null, NOW)).toBe("Held by Mac's usage limit");
    expect(waitDetail(null, at(11), NOW)).toBe("Held by the usage limit");
    expect(waitDetail(null, at(17), NOW, 60_000)).toBe("Held by the usage limit · checking every minute · resets 17:00");
    expect(waitDetail("Mac", at(17), NOW, 240_000)).toBe("Held by Mac's usage limit · checking every 4 min · resets 17:00");
    expect(waitDetail(null, null, NOW, 2000)).toBe("Held by the usage limit · checking every 2 s");
    expect(waitDetail(null, at(17), NOW, null)).toBe("Held by the usage limit · resets 17:00");
    expect(roomAgainRow("Claude")).toBe("Claude has room again (plan meters): resuming");
  });

  it("the limit row and the Resume now row", () => {
    expect(limitRow("Claude", sec(at(17)), NOW)).toBe("Claude reached its usage limit · resets 17:00");
    expect(limitRow("Claude", null, NOW)).toBe("Claude reached its usage limit");
    expect(RESUME_NOW_ROW).toBe("Resume now: trying again");
  });

  it("the resume note after a wait, with and without stopped work", () => {
    const first = "[Dull] Your last turn stopped at Claude's usage limit. You can work again now: continue where you left off.";
    expect(limitResumeNote({ login: "Claude", agents: [], background: [], scripts: [], integrations: [] })).toBe(first);
    expect(limitResumeNote({
      login: "Claude", agents: [{ name: "coder", agentId: "a1" }], background: [{ type: "Monitor", description: "CI" }], scripts: ["Build"], integrations: [],
    })).toBe([
      first,
      "Sub-agents stopped mid-work:",
      "- coder · agent id a1",
      "Continue each with SendMessage (to: its agent id). If that fails, start it again with the same brief from your notes.",
      "Background tasks that stopped:",
      "- Monitor: CI",
      "Start again the ones you still need.",
      "Scripts that stopped: Build. Run them again if needed.",
    ].join("\n"));
  });

  it("the push when the login is at its limit", () => {
    expect(planOutPushText({ resetsAt: at(9, 0, 24), waiting: 1, nowMs: NOW }))
      .toEqual({ title: "Claude plan limit reached", line: "1 task waits and continues tomorrow at 09:00." });
    expect(planOutPushText({ resetsAt: at(11), waiting: 1, nowMs: NOW }).line).toBe("1 task waits and continues when the limit resets.");
    expect(outPushLine({ resetsAt: at(17), waiting: 3, nowMs: NOW })).toBe("3 tasks wait and continue at 17:00.");
    expect(outPushLine({ resetsAt: null, waiting: 2, nowMs: NOW }, "when a limit resets")).toBe("2 tasks wait and continue when a limit resets.");
  });
});
