// Context tracking (usage -> AgentInfo.context) and the context-reset handoff rules (Settings.contextReset).
import { describe, expect, it } from "vitest";
import type { ContextResetSettings, Task } from "../../shared/types.ts";
import {
  compactAt, compactEnv, compactPct, contextMax, contextUsed, continuesAfterHandoff, freshOnWake, handoffDue, handoffWaitedFor, kTokens,
  namedNotesSection, subAgentAskDue, subAgentAskLevel, type HandoffCheck, type NotesEntry,
} from "../src/context.ts";
import { contextResetPatch, DEFAULT_CONTEXT_RESET, loadSettings } from "../src/store.ts";

const S: ContextResetSettings = { tokens: 400_000, idleHours: 8, idleMinTokens: 100_000, subAgentTokens: 200_000, compactTokens: 450_000 };
const check = (c: Partial<HandoffCheck>): HandoffCheck => ({
  used: 412_000, settings: S, at: "turn-end", turnActive: false, background: false, ownerPending: false, inFlight: false, ...c,
});

describe("contextUsed / contextMax (no extra model calls)", () => {
  it("used = input + cache read + cache creation of the latest response", () => {
    expect(contextUsed({ input_tokens: 12, cache_read_input_tokens: 300_000, cache_creation_input_tokens: 4_000 })).toBe(304_012);
    expect(contextUsed({ input_tokens: 5, cache_read_input_tokens: null })).toBe(5);
    expect(contextUsed(undefined)).toBe(0);
  });
  it("max = the session model's contextWindow from modelUsage (sub-agents' models are in it too)", () => {
    const mu = { "claude-haiku-4-5": { contextWindow: 200_000 }, "claude-opus-5-5": { contextWindow: 1_000_000 } };
    expect(contextMax(mu, "claude-opus-5-5")).toBe(1_000_000);
    expect(contextMax({ "claude-opus-5-5[1m]": { contextWindow: 1_000_000 } }, "claude-opus-5-5")).toBe(1_000_000);
    expect(contextMax(mu, "claude-sonnet-5")).toBeUndefined();
    expect(contextMax(undefined, "x")).toBeUndefined();
  });
  it("kTokens", () => {
    expect(kTokens(412_345)).toBe("412k");
    expect(kTokens(1_000_000)).toBe("1M");
    expect(kTokens(950)).toBe("950");
  });
});

describe("handoffDue (when to ask for the diary + confirm)", () => {
  it("threshold: at a turn end with context ≥ tokens", () => {
    expect(handoffDue(check({}))).toBe(true);
    expect(handoffDue(check({ used: 399_999 }))).toBe(false);
    expect(handoffDue(check({ used: undefined }))).toBe(false);
    expect(handoffDue(check({ settings: { ...S, tokens: 0 } }))).toBe(false); // off
  });
  it("never mid-turn, with background sub-agents, a request on the owner, or one already out", () => {
    expect(handoffDue(check({ turnActive: true }))).toBe(false);
    expect(handoffDue(check({ background: true }))).toBe(false);
    expect(handoffDue(check({ ownerPending: true }))).toBe(false);
    expect(handoffDue(check({ inFlight: true }))).toBe(false);
  });
  it("a postponed handoff is asked again at the next turn end (nothing remembers the no)", () => {
    expect(handoffDue(check({ inFlight: false }))).toBe(true);
  });
  it("no second reset of a fresh session that began above the threshold", () => {
    expect(handoffDue(check({ startedAbove: true }))).toBe(false);
  });
  it("idle: big sessions only, once; off with idleHours 0", () => {
    expect(handoffDue(check({ at: "idle", used: 150_000 }))).toBe(true);
    expect(handoffDue(check({ at: "idle", used: 99_000 }))).toBe(false); // small: just resumes
    expect(handoffDue(check({ at: "idle", used: 150_000, handedOver: true }))).toBe(false);
    expect(handoffDue(check({ at: "idle", used: 150_000, settings: { ...S, idleHours: 0 } }))).toBe(false);
    expect(handoffDue(check({ at: "idle", used: 150_000, background: true }))).toBe(false);
  });
});

describe("handoffDue at a milestone (rides on report_progress inside the turn)", () => {
  const milestone = (c: Partial<HandoffCheck>) => check({ at: "milestone", turnActive: true, ...c });
  it("allowed mid-turn, above the threshold", () => {
    expect(handoffDue(milestone({}))).toBe(true);
    expect(handoffDue(milestone({ used: 399_999 }))).toBe(false);
    expect(handoffDue(milestone({ settings: { ...S, tokens: 0 } }))).toBe(false);
  });
  it("still refused with background sub-agents, a request on the owner, one already out, or a fresh session that began above", () => {
    expect(handoffDue(milestone({ background: true }))).toBe(false);
    expect(handoffDue(milestone({ ownerPending: true }))).toBe(false);
    expect(handoffDue(milestone({ inFlight: true }))).toBe(false);
    expect(handoffDue(milestone({ startedAbove: true }))).toBe(false);
  });
});

describe("continuesAfterHandoff (the fresh session starts at once after a confirmed threshold handoff)", () => {
  const t = (c: Partial<Task>) => ({ status: "running", pending: [], steps: [], reports: [], ...c }) as Task;
  it.each([
    ["running", {}, true],
    ["paused (steps open)", { status: "paused" }, true],
    ["paused for the restart (the restart wakes it)", { status: "paused", pausedFor: "restart" }, false],
    ["review", { status: "review" }, false],
    ["done", { status: "done" }, false],
    ["stopped", { status: "stopped" }, false],
    ["failed", { status: "failed" }, false],
    ["waiting", { status: "waiting" }, false],
    ["running for an awaited reply", { awaiting: ["task:x"] }, false],
    ["running with a request on the owner", { pending: [{ id: "r" }] }, false],
    ["paused with a step reported waiting (blocked on the owner, or the owner paused it)",
      { status: "paused", steps: [{ stepId: "s1", status: "waiting" }, { stepId: "s2", status: "pending" }] }, false],
    ["paused, no steps, the task reported waiting", { status: "paused", reports: [{ stepId: "task", status: "waiting" }] }, false],
    ["paused with an active step", { status: "paused", steps: [{ stepId: "s1", status: "active" }] }, true],
  ] as [string, Partial<Task>, boolean][])("%s", (_name, c, want) => {
    expect(continuesAfterHandoff(t(c))).toBe(want);
  });
});

describe("handoffWaitedFor (a turn end that waited for a handoff no longer due)", () => {
  const paused = { status: "paused", pending: [], steps: [{ stepId: "s1", status: "active" }], reports: [] } as unknown as Task;
  const c = (x: Partial<Parameters<typeof handoffWaitedFor>[0]>) => handoffWaitedFor({ noticed: true, used: 99_000, settings: S, task: paused, ...x });
  it("told a handoff was coming, a plain pause, the context now below the threshold (compacted): carry on", () => {
    expect(c({})).toBe(true);
    expect(c({ settings: { ...S, tokens: 0 } , used: 500_000 })).toBe(true); // the reset was turned off meanwhile
  });
  it("not without the notice, while the handoff is still due (the ask comes instead), or when the pause is the owner's", () => {
    expect(c({ noticed: false })).toBe(false);
    expect(c({ used: 412_000 })).toBe(false);
    expect(c({ task: { ...paused, steps: [{ stepId: "s1", status: "waiting" }] } as Task })).toBe(false);
    expect(c({ task: { ...paused, pausedFor: "restart" } })).toBe(false);
    expect(c({ task: { ...paused, status: "review" } })).toBe(false);
    expect(c({ task: { ...paused, pending: [{ id: "r" }] } as unknown as Task })).toBe(false);
  });
});

describe("freshOnWake (a wake after an idle handoff)", () => {
  const at = "2026-11-13T10:00:00.000Z";
  it("fresh once idleHours have passed, else resume", () => {
    expect(freshOnWake(at, "2026-11-13T18:00:00.000Z", 8)).toBe(true);
    expect(freshOnWake(at, "2026-11-13T17:59:00.000Z", 8)).toBe(false);
    expect(freshOnWake(undefined, "2026-11-14T10:00:00.000Z", 8)).toBe(false);
    expect(freshOnWake(at, "2026-11-14T10:00:00.000Z", 0)).toBe(false);
  });
});

describe("Settings.contextReset", () => {
  it("defaults on load, merge + clamp on patch", () => {
    expect(loadSettings({}).contextReset).toEqual(DEFAULT_CONTEXT_RESET);
    expect(loadSettings({ contextReset: { tokens: 300_000 } }).contextReset).toEqual({ ...DEFAULT_CONTEXT_RESET, tokens: 300_000 });
    expect(contextResetPatch(S, { tokens: 10 })).toEqual({ ...S, tokens: 1000 }); // 0 = off, else ≥ 1000
    expect(contextResetPatch(S, { tokens: 0, idleHours: 999, idleMinTokens: -5 })).toEqual({ ...S, tokens: 0, idleHours: 168, idleMinTokens: 0 });
    expect(contextResetPatch(S, { tokens: "x" })).toEqual(S);
  });
  it("sub-agent limits: defaults fill older data; 0 = off, else clamped", () => {
    expect(DEFAULT_CONTEXT_RESET).toMatchObject({ subAgentTokens: 200_000, compactTokens: 450_000 });
    expect(loadSettings({ contextReset: { tokens: 400_000, idleHours: 8, idleMinTokens: 100_000 } }).contextReset).toEqual(DEFAULT_CONTEXT_RESET);
    expect(contextResetPatch(S, { subAgentTokens: 0, compactTokens: 0 })).toEqual({ ...S, subAgentTokens: 0, compactTokens: 0 });
    expect(contextResetPatch(S, { subAgentTokens: 5, compactTokens: 10_000 })).toEqual({ ...S, subAgentTokens: 1000, compactTokens: 50_000 });
    expect(contextResetPatch(S, { compactTokens: 5_000_000 })).toEqual({ ...S, compactTokens: 1_000_000 });
  });
});

describe("hard limit (compactTokens → CLAUDE_AUTOCOMPACT_PCT_OVERRIDE, 1M windows)", () => {
  it("percent of the 1M window", () => {
    expect(compactPct(S)).toBe(45);
    expect(compactEnv(S)).toEqual({ CLAUDE_AUTOCOMPACT_PCT_OVERRIDE: "45" });
    expect(compactPct({ ...S, compactTokens: 1_000_000 })).toBe(100);
  });
  it("stays at least 50k above the coordinator's handoff threshold (unless that is off)", () => {
    expect(compactAt({ ...S, tokens: 420_000 })).toBe(470_000);
    expect(compactPct({ ...S, tokens: 420_000 })).toBe(47);
    expect(compactAt({ ...S, tokens: 0, compactTokens: 100_000 })).toBe(100_000);
  });
  it("off: no override", () => {
    expect(compactAt({ ...S, compactTokens: 0 })).toBe(0);
    expect(compactPct({ ...S, compactTokens: 0 })).toBeUndefined();
    expect(compactEnv({ ...S, compactTokens: 0 })).toEqual({});
  });
});

describe("sub-agent soft ask (subAgentTokens; second ask halfway to the hard limit)", () => {
  it("first ask past the soft limit, once", () => {
    expect(subAgentAskDue(199_000, S, 0)).toBe(false);
    expect(subAgentAskDue(200_000, S, 0)).toBe(true);
    expect(subAgentAskLevel(212_000, S)).toBe(1);
    expect(subAgentAskDue(300_000, S, 1)).toBe(false);
  });
  it("second ask halfway between soft and hard (325k), once", () => {
    expect(subAgentAskDue(324_000, S, 1)).toBe(false);
    expect(subAgentAskDue(325_000, S, 1)).toBe(true);
    expect(subAgentAskLevel(400_000, S)).toBe(2);
    expect(subAgentAskDue(440_000, S, 2)).toBe(false);
  });
  it("a jump past both sends one ask (level 2)", () => {
    expect(subAgentAskDue(330_000, S, 0)).toBe(true);
    expect(subAgentAskLevel(330_000, S)).toBe(2);
  });
  it("off, or no second ask without a hard limit above the soft one", () => {
    expect(subAgentAskDue(900_000, { ...S, subAgentTokens: 0 }, 0)).toBe(false);
    expect(subAgentAskLevel(900_000, { ...S, compactTokens: 0 })).toBe(1);
    expect(subAgentAskLevel(900_000, { ...S, tokens: 0, compactTokens: 150_000 })).toBe(1);
  });
});

describe("namedNotesSection (notes of the tasks a task names, in its first message)", () => {
  const tasks = [
    { id: "t_SELF0001", num: 41, title: "This one" },
    { id: "t_AAAAAAAA", num: 35, title: "Search improvements" },
    { id: "t_BBBBBBBB", num: 37, title: "Auto routine" },
    { id: "t_CCCCCCCC", num: 40, title: "No notes" },
  ];
  const folders: Record<string, NotesEntry[]> = {
    t_SELF0001: [{ name: "mine.md", dir: false }],
    t_AAAAAAAA: [{ name: "review.md", dir: false }, { name: "design.md", dir: false }, { name: "mocks", dir: true }],
    t_BBBBBBBB: Array.from({ length: 22 }, (_, i) => ({ name: `n${String(i).padStart(2, "0")}.md`, dir: false })),
  };
  const list = (id: string) => folders[id] ?? [];
  const folder = (id: string) => `/data/notes/${id}`;

  it("lists each named task's notes once (refs and ids), sorted, folders marked, capped", () => {
    const text = "Merged from d-0035 and t_BBBBBBBB (see d-0035 again), d-0040 has none, d-0041 is this task, d-9999 unknown.";
    const s = namedNotesSection(text, "t_SELF0001", tasks, list, folder)!;
    expect(s).toContain(`- d-0035 "Search improvements" (t_AAAAAAAA): /data/notes/t_AAAAAAAA/\n  design.md, mocks/, review.md`);
    expect(s).toContain("n19.md (+2 more)");
    expect(s).not.toContain("n20.md");
    expect(s.match(/t_AAAAAAAA\)/g)).toHaveLength(1);
    expect(s).not.toContain("t_SELF0001");
    expect(s).not.toContain("t_CCCCCCCC");
  });

  it("null when no named task has notes", () => {
    expect(namedNotesSection("Follow-up of d-0040.", "t_SELF0001", tasks, list, folder)).toBeNull();
    expect(namedNotesSection("No refs here.", "t_SELF0001", tasks, list, folder)).toBeNull();
  });
});
