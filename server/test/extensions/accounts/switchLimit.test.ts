// A "now" account switch interrupts a busy turn (accountSession.ts interruptForSwitch) and that turn's result is a plan-limit
// hit while the switch's account is out too: the switch drops and the task waits at the limit (agent.ts waitAtLimit). Its
// resume note still lists the sub-agents the interrupt stopped (the extension's stoppedAgents, merged by agent.ts
// stoppedWork), though they no longer read as working by then. Temp folders only; the SDK's query() is faked.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, expect, it, vi } from "vitest";
import type { Task } from "../../../../shared/types.ts";
import type { ClaudeAccount } from "../../../../shared/extensions/accounts/types.ts";
import { db, draftTask, getTask, loadUsage, readEvents } from "../../../src/store.ts";
import { message } from "../../../src/agent.ts";
import { subAgentId } from "../../../src/agents.ts";
import { requestTaskAccount } from "../../../src/extensions/accounts/accountSession.ts";
import accountsExtension from "../../../src/extensions/accounts/index.ts";
import { adb, markAccountOut, newAccountStatus } from "../../../src/extensions/accounts/store.ts";
import { acct } from "../../../src/extensions/accounts/taskExt.ts";
import { registerExtension } from "../../../src/extensions.ts";

const fake = vi.hoisted(() => {
  class FakeQuery {
    private out: unknown[] = [];
    private wake: (() => void) | null = null;
    constructor(prompt: AsyncIterable<unknown>) {
      void (async () => { for await (const _ of prompt); })();
    }
    emit(m: unknown) { this.out.push(m); this.wake?.(); }
    async *[Symbol.asyncIterator]() {
      while (true) {
        if (this.out.length) { yield this.out.shift(); continue; }
        await new Promise<void>((r) => (this.wake = r));
      }
    }
    interrupt() { return Promise.resolve(); }
    setPermissionMode() { return Promise.resolve(); }
    close() {}
  }
  return { FakeQuery, sessions: [] as FakeQuery[] };
});

vi.mock("@anthropic-ai/claude-agent-sdk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@anthropic-ai/claude-agent-sdk")>()),
  query: ({ prompt }: { prompt: AsyncIterable<unknown> }) => {
    const q = new fake.FakeQuery(prompt);
    fake.sessions.push(q);
    return q;
  },
}));

const root = fs.mkdtempSync(path.join(os.tmpdir(), "dull-switch-limit-"));
const mainDir = path.join(root, "main");
fs.mkdirSync(mainDir);
fs.writeFileSync(path.join(mainDir, "settings.json"), "{}");
const configDirBefore = process.env.CLAUDE_CONFIG_DIR;
process.env.CLAUDE_CONFIG_DIR = mainDir;
afterAll(() => {
  process.env.CLAUDE_CONFIG_DIR = configDirBefore;
  fs.rmSync(root, { recursive: true, force: true });
});
db.settings.maxParallel = 0;
registerExtension(accountsExtension);

const AT = "2026-12-11T09:00:00.000Z";

it("a now switch's interrupt whose result is a limit hit: the wait note lists the sub-agents the interrupt stopped", async () => {
  const workDir = path.join(root, "work");
  fs.mkdirSync(workDir);
  const work: ClaudeAccount = {
    id: "acc_work", name: "Work", configDir: workDir, useInAuto: true, createdAt: AT,
    status: { ...newAccountStatus(), login: "ok" }, usage: loadUsage({}), copied: [], mcpSync: null,
  };
  adb.accounts.push(work);
  const t: Task = { ...draftTask("T", "Do it", null), folder: root, status: "review", startedAt: AT, sessionId: "s_limit", turns: 1 };
  db.tasks.push(t);
  message(t.id, "Go on"); // wakes the session on Main: a busy turn
  const q = await vi.waitFor(() => fake.sessions[0] ?? Promise.reject(new Error("no session yet")));
  const sub = { id: subAgentId(t.id, "agent-7f3"), taskId: t.id, role: "subagent" as const, name: "coder", subagentType: "coder", model: "m", status: "working" as const, startedAt: AT };
  db.agents.push(sub);

  requestTaskAccount(t.id, { to: work.id, when: "now" }, "owner");
  await vi.waitFor(() => expect(readEvents(t.id).some((e) => e.event.kind === "system" && e.event.text.startsWith("The app interrupted the turn"))).toBe(true));
  db.agents.find((a) => a.id === sub.id)!.status = "done"; // the interrupt ended it before the result came
  markAccountOut(work.id, new Date(Date.now() + 3_600_000).toISOString(), "five_hour"); // the switch can't land now
  q.emit({
    type: "result", subtype: "success", is_error: true, result: "Claude AI usage limit reached", api_error: "usage_limit_reached",
    api_error_params: { rate_limit_info: { resetsAt: Math.floor(Date.now() / 1000) + 3600, rateLimitType: "five_hour" } },
    total_cost_usd: 0, duration_ms: 1, num_turns: 1, modelUsage: {},
  });

  await vi.waitFor(() => expect(getTask(t.id).status).toBe("queued"));
  const after = getTask(t.id);
  expect(acct(after).switch).toBeUndefined(); // dropped: Work is out as well
  expect(after.queuedMessages[0]).toContain("Sub-agents stopped mid-work:");
  expect(after.queuedMessages[0]).toContain("- coder (coder) · agent id agent-7f3");
});
