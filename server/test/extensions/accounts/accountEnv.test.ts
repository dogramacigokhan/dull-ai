// Every query() runs on its Claude account (accounts.ts agentEnv): a task on main keeps the server's own config folder,
// an extra's wake-up ping and plan meters use its folder and land in its own usage. The SDK's query() is faked: it
// records the options, plays scripted messages to a one-shot and answers the probe's init and usage calls.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { Task } from "../../../../shared/types.ts";
import type { ClaudeAccount } from "../../../../shared/extensions/accounts/types.ts";
import { db, draftTask, loadUsage } from "../../../src/store.ts";
import { adb, newAccountStatus } from "../../../src/extensions/accounts/store.ts";
import { message } from "../../../src/agent.ts";
import accountsExtension from "../../../src/extensions/accounts/index.ts";
import { registerExtension } from "../../../src/extensions.ts";
import { accountPing, extraMeters } from "../../../src/extensions/accounts/accountLogins.ts";
import { loginMeters } from "../../../src/usage.ts";

const fake = vi.hoisted(() => {
  class FakeQuery {
    constructor(readonly prompt: unknown, readonly options: { env?: Record<string, string | undefined>; resume?: string }, private out: unknown[]) {
      if (typeof prompt !== "string") void (async () => { for await (const _ of prompt as AsyncIterable<unknown>); })();
    }
    async *[Symbol.asyncIterator]() {
      yield* this.out;
      if (typeof this.prompt !== "string") await new Promise(() => {}); // a session stays open
    }
    initializationResult() { return Promise.resolve({ models: [], commands: [], agents: [] }); }
    usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET() { return fake.usage(); }
    interrupt() { return Promise.resolve(); }
    setPermissionMode() { return Promise.resolve(); }
    close() {}
  }
  return { FakeQuery, calls: [] as FakeQuery[], script: [] as unknown[], usage: (): Promise<unknown> => Promise.resolve({ rate_limits_available: false }) };
});

vi.mock("@anthropic-ai/claude-agent-sdk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@anthropic-ai/claude-agent-sdk")>()),
  query: ({ prompt, options }: { prompt: unknown; options: { env?: Record<string, string | undefined> } }) => {
    const q = new fake.FakeQuery(prompt, options, fake.script.splice(0));
    fake.calls.push(q);
    return q;
  },
}));

const folder = fs.mkdtempSync(path.join(os.tmpdir(), "dull-account-env-")).replace(/\\/g, "/");
db.settings.maxParallel = 0;
registerExtension(accountsExtension); // the Claude accounts reach the core only through their extension (production loads it from the extensions folder)
const RESETS = "2026-11-23T15:00:00.000Z";
const meters = (utilization: number) => ({ rate_limits_available: true, rate_limits: { five_hour: { utilization, resets_at: RESETS } } });

function extra(name: string): ClaudeAccount {
  const a: ClaudeAccount = {
    id: `acc_${name.toLowerCase()}`, name, configDir: `/tmp/dull-test-accounts/${name}`, useInAuto: true, createdAt: "2026-11-23T09:00:00.000Z",
    status: { ...newAccountStatus(), login: "ok", plan: "team" }, usage: loadUsage({}), copied: [], mcpSync: null,
  };
  adb.accounts.push(a);
  return a;
}

describe("query() env per account", () => {
  it("a task runs on main: its session keeps the server's own config folder", async () => {
    const t: Task = { ...draftTask("T", "Do it", null), folder, status: "review", startedAt: "2026-11-23T09:00:00.000Z", sessionId: "sess", turns: 1 };
    db.tasks.push(t);
    message(t.id, "Go on");
    const q = await vi.waitFor(() => fake.calls.find((c) => c.options.resume === "sess")!);
    expect(process.env.CLAUDE_CONFIG_DIR).toBeTruthy();
    expect(q.options.env).toMatchObject({ CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR, CLAUDE_AGENT_SDK_CLIENT_APP: "routines/0.1", CLAUDE_CODE_ARTIFACT: "1" });
  });

  it("an extra's wake-up ping and meters use its folder and change only its own usage", async () => {
    const a = extra("Work");
    const mainBefore = structuredClone(db.usage);
    fake.script = [
      { type: "rate_limit_event", rate_limit_info: { status: "allowed", rateLimitType: "five_hour", utilization: 0.1, resetsAt: 1000 } },
      { type: "result", subtype: "success", is_error: false, result: "Hi" },
    ];
    await accountPing(a.id);
    expect(fake.calls.at(-1)!.options.env).toMatchObject({ CLAUDE_CONFIG_DIR: a.configDir, DISABLE_PROMPT_CACHING: "1" });
    expect(a.usage.windows.five_hour).toMatchObject({ status: "allowed", utilization: 0.1 });

    fake.usage = () => Promise.resolve(meters(42));
    await extraMeters(a.id)!.refresh();
    expect(fake.calls.at(-1)!.options.env?.CLAUDE_CONFIG_DIR).toBe(a.configDir);
    expect(a.usage.meters).toEqual([{ window: "five_hour", utilization: 0.42, resetsAt: RESETS }]);
    expect(extraMeters(a.id)!.lastAttempt()).toBeGreaterThan(0); // its own reader
    expect(loginMeters.lastAttempt()).toBe(0);
    expect(extraMeters("main")).toBeNull(); // Main is the server's login: no second reader
    expect(db.usage).toEqual(mainBefore);
  });

  it("meters of an account removed during the fetch are dropped, not written to main", async () => {
    const a = extra("Gone");
    const mainBefore = structuredClone(db.usage);
    let answer!: (v: unknown) => void;
    fake.usage = () => new Promise((r) => (answer = r));
    const run = extraMeters(a.id)!.refresh();
    await vi.waitFor(() => expect(answer).toBeTypeOf("function"));
    adb.accounts.splice(adb.accounts.indexOf(a), 1);
    answer(meters(90));
    await run;
    expect(db.usage).toEqual(mainBefore);
  });
});
