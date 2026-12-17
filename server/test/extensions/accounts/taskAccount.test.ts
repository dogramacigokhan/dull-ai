// A task's session opens on its Claude account (agent.ts open() + accountAuto.ts pickAccount): the account's env, ext.accounts accountId
// written, its rate limits in its own usage, a fallback to main with a row (a pinned task keeps its account), Auto's pick;
// off Main no claude.ai connectors and the coordinator's page calls routed to Main (options, prompt, guard hook), the guard
// reading $VARs from the session's env, and the resume line when it moves to or from Main; a task waiting for an account runs
// once that account is removed.
// Temp folders only; the SDK's query() is faked.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import type { HookCallback, Options } from "@anthropic-ai/claude-agent-sdk";
import type { Task } from "../../../../shared/types.ts";
import type { ClaudeAccount } from "../../../../shared/extensions/accounts/types.ts";
import { ACCOUNTS_EXT, MAIN_ACCOUNT } from "../../../../shared/extensions/accounts/accounts.ts";
import { db, draftTask, getTask, loadUsage, readEvents } from "../../../src/store.ts";
import { adb, newAccountStatus } from "../../../src/extensions/accounts/store.ts";
import { acct } from "../../../src/extensions/accounts/taskExt.ts";
import { message } from "../../../src/agent.ts";
import { requestTaskAccount, setPageRouter } from "../../../src/extensions/accounts/accountSession.ts";
import accountsExtension from "../../../src/extensions/accounts/index.ts";
import { registerExtension } from "../../../src/extensions.ts";
import { deleteAccount } from "../../../src/extensions/accounts/accounts.ts";
import { guardEntries } from "../../../src/extensions/accounts/accountSetup.ts";

const fake = vi.hoisted(() => {
  class FakeQuery {
    readonly inputs: unknown[] = [];
    constructor(readonly prompt: unknown, readonly options: Options, private out: unknown[]) {
      void (async () => { for await (const m of prompt as AsyncIterable<unknown>) this.inputs.push(m); })();
    }
    async *[Symbol.asyncIterator]() {
      yield* this.out;
      await new Promise(() => {}); // a session stays open
    }
    interrupt() { return Promise.resolve(); }
    setPermissionMode() { return Promise.resolve(); }
    close() {}
  }
  return { FakeQuery, calls: [] as FakeQuery[], script: [] as unknown[] };
});

vi.mock("@anthropic-ai/claude-agent-sdk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@anthropic-ai/claude-agent-sdk")>()),
  query: ({ prompt, options }: { prompt: unknown; options: Options }) => {
    const q = new fake.FakeQuery(prompt, options, fake.script.splice(0));
    fake.calls.push(q);
    return q;
  },
}));

const root = fs.mkdtempSync(path.join(os.tmpdir(), "dull-task-account-"));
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
registerExtension(accountsExtension); // the Claude accounts reach the core only through their extension (production loads it from the extensions folder)
/** A task's ext.accounts fields (the account it uses; lock = pinned there). */
const on = (accountId: string, lock?: true) => ({ ext: { [ACCOUNTS_EXT]: { accountId, ...(lock ? { lock } : {}) } } });

function extra(name: string, login: ClaudeAccount["status"]["login"]): ClaudeAccount {
  const configDir = path.join(root, name);
  fs.mkdirSync(configDir);
  const a: ClaudeAccount = {
    id: `acc_${name.toLowerCase()}`, name, configDir, useInAuto: true, createdAt: "2026-11-23T09:00:00.000Z",
    status: { ...newAccountStatus(), login }, usage: loadUsage({}), copied: [], mcpSync: null,
  };
  adb.accounts.push(a);
  return a;
}

/** Wakes a task that has a session (status review) and returns the query() its session opened with. */
async function wake(fields: Partial<Task>) {
  const t: Task = { ...draftTask("T", "Do it", null), folder: root, status: "review", startedAt: "2026-11-23T09:00:00.000Z", sessionId: `s_${fake.calls.length}`, turns: 1, ...fields };
  db.tasks.push(t);
  message(t.id, "Go on");
  return { t, q: await vi.waitFor(() => fake.calls.find((c) => c.options.resume === t.sessionId)!) };
}

const systemRows = (taskId: string) => readEvents(taskId).flatMap((e) => (e.event.kind === "system" ? [e.event.text] : []));
const firstMessage = async (q: InstanceType<typeof fake.FakeQuery>) => JSON.stringify(await vi.waitFor(() => q.inputs[0] ?? Promise.reject()));
const prompt = (q: InstanceType<typeof fake.FakeQuery>) => (q.options.systemPrompt as { append?: string }).append ?? "";
/** The session's guard hook on a call by the coordinator (or a sub-agent): its deny reason, or null. */
async function denied(q: InstanceType<typeof fake.FakeQuery>, tool: string, agentId?: string, toolInput: unknown = {}) {
  const hook = q.options.hooks!.PreToolUse![0].hooks[0] as HookCallback;
  const input = { hook_event_name: "PreToolUse", tool_name: tool, tool_input: toolInput, tool_use_id: "tu", cwd: root, session_id: "s", transcript_path: "", ...(agentId ? { agent_id: agentId, agent_type: "coder" } : {}) };
  const out = await hook(input as Parameters<HookCallback>[0], "tu", { signal: new AbortController().signal });
  const h = (out as { hookSpecificOutput?: { permissionDecision?: string; permissionDecisionReason?: string } }).hookSpecificOutput;
  return h?.permissionDecision === "deny" ? h.permissionDecisionReason ?? "" : null;
}
const PAGES_DENIAL = "Pages and claude.ai connectors run only on Main: ask for this step with mcp__dull__main_job.";

describe("a task's session and its account", () => {
  // first: no other test's account check is still under way (its save would pump the queue too)
  it("a task waiting for its pinned account runs on Main as soon as that account is removed", async () => {
    const a = extra("Spare", "ok");
    a.usage.limitedUntil = new Date(Date.now() + 3_600_000).toISOString();
    const t: Task = { ...draftTask("T", "Do it", null), folder: root, status: "review", startedAt: "2026-11-23T09:00:00.000Z", sessionId: "s_wait", turns: 1, ...on(a.id, true) };
    db.tasks.push(t);
    message(t.id, "Go on");
    expect(getTask(t.id)).toMatchObject({ status: "queued", limitWait: { loginKey: a.id } });
    deleteAccount(a.id);
    const q = await vi.waitFor(() => fake.calls.find((c) => c.options.resume === "s_wait") ?? Promise.reject(), { timeout: 3000 });
    expect(q.options.env?.CLAUDE_CONFIG_DIR).toBe(mainDir);
  });

  it("no account yet: opens on main and writes accountId main", async () => {
    const { t, q } = await wake({});
    expect(q.options.env?.CLAUDE_CONFIG_DIR).toBe(mainDir);
    expect(acct(getTask(t.id)).accountId).toBe(MAIN_ACCOUNT);
    expect(q.options.env?.CLAUDE_CODE_ARTIFACT).toBe("1");
    expect(q.options.settings).toBeUndefined();
    expect(q.options.disallowedTools).toBeUndefined();
    expect(prompt(q)).toContain("- Artifacts: to give the owner a page");
    expect(q.options.hooks!.PreToolUse![0].timeout).toBeUndefined();
    expect(await denied(q, "Artifact")).toBeNull();
    expect(await denied(q, "mcp__claude_ai_Atlassian__getJiraIssue", "sub1")).toBeNull();
    expect(await firstMessage(q)).not.toContain("This session now runs on");
  });

  it("a usable extra: its env, its rate limits, its shared links checked (not repaired under a live session), and it can't be removed meanwhile", async () => {
    const a = extra("Work", "ok");
    const mainBefore = structuredClone(db.usage);
    fake.script = [{ type: "rate_limit_event", rate_limit_info: { status: "allowed", rateLimitType: "five_hour", utilization: 0.3, resetsAt: 1000 } }];
    const { t, q } = await wake(on(a.id, true));
    expect(q.options.env).toMatchObject({ CLAUDE_CONFIG_DIR: a.configDir });
    expect(q.options.env?.CLAUDE_CODE_ARTIFACT).toBe("1");
    expect(q.options.settings).toEqual({ disableClaudeAiConnectors: true });
    expect(q.options.disallowedTools).toEqual(["ArtifactData", "ArtifactCheck"]);
    expect(q.options.hooks!.PreToolUse![0]).toMatchObject({ timeout: 3600, onFailure: "block" });
    expect(prompt(q)).toContain("- Artifacts: to give the owner a page");
    expect(prompt(q)).toContain("call Artifact and ArtifactComments as usual; Dull runs each call on Main");
    expect(prompt(q)).toContain("call mcp__dull__main_job");
    expect(await denied(q, "Artifact")).toBe("Pages run only on Main and Dull can't reach it now: try again later.");
    const routed: unknown[][] = [];
    setPageRouter(async (...args: unknown[]) => { routed.push(args.slice(0, 4)); return "ROUTED"; });
    expect(await denied(q, "ArtifactComments", undefined, { action: "read" })).toBe("ROUTED");
    expect(routed).toEqual([[t.id, "ArtifactComments", { action: "read" }, root]]);
    expect(await denied(q, "Artifact", "sub1")).toBe("Pages and claude.ai connectors run only on Main: tell your coordinator what you need; it can ask Main with main_job.");
    expect(await denied(q, "ArtifactData")).toBe(PAGES_DENIAL);
    expect(await denied(q, "mcp__claude_ai_Atlassian__getJiraIssue")).toBe(PAGES_DENIAL);
    expect(routed).toHaveLength(1);
    expect(await denied(q, "mcp__claude_ai_Atlassian__getJiraIssue", "sub1")).toBe("Pages and claude.ai connectors run only on Main: tell your coordinator what you need; it can ask Main with main_job.");
    expect(await denied(q, "mcp__dull__main_job")).toBeNull();
    expect(await denied(q, "mcp__dull__main_job", "sub1")).toBe("Only your coordinator can ask Main for a job: tell it what you need.");
    expect(await firstMessage(q)).not.toContain("This session now runs on"); // it ran on Work before too
    expect(acct(getTask(t.id))).toEqual({ accountId: a.id, lock: true });
    expect(systemRows(t.id).some((r) => r.includes("can't be used now"))).toBe(false);
    await vi.waitFor(() => expect(a.usage.windows.five_hour?.utilization).toBe(0.3));
    expect(db.usage).toEqual(mainBefore);
    await vi.waitFor(() => expect(a.status.issues).toContainEqual({ entry: "settings.json", problem: "missing" }));
    expect(fs.existsSync(path.join(a.configDir!, "settings.json"))).toBe(false);
    expect(() => deleteAccount(a.id)).toThrow("A task is running on this account.");
  });

  it("a logged-out extra: the session runs on main with a row; a pinned task keeps its account, Auto moves an unpinned one", async () => {
    const a = extra("Work2", "logged_out");
    const { t, q } = await wake(on(a.id, true));
    expect(q.options.env?.CLAUDE_CONFIG_DIR).toBe(mainDir);
    expect(acct(getTask(t.id))).toEqual({ accountId: a.id, lock: true });
    expect(systemRows(t.id)).toContain("Work2 can't be used now (not logged in): this session runs on Main. The task stays pinned to Work2.");
    expect(await firstMessage(q)).toContain("[Dull] This session now runs on Main: Artifact and claude.ai connectors work directly again (main_job is gone).");
    const sessions = fake.calls.length;
    expect(acct(requestTaskAccount(t.id, { to: MAIN_ACCOUNT }, "owner"))).toEqual({ accountId: MAIN_ACCOUNT, lock: true });
    expect(acct(getTask(t.id)).switch).toBeUndefined();
    expect(systemRows(t.id)).toContain("Pinned to Main");
    expect(fake.calls.length).toBe(sessions);

    const loose = await wake(on(a.id));
    expect(loose.q.options.env?.CLAUDE_CONFIG_DIR).toBe(mainDir);
    expect(acct(getTask(loose.t.id)).accountId).toBe(MAIN_ACCOUNT);
    expect(systemRows(loose.t.id)).toContain("Auto picked Main · Work2 can't be used now (not logged in)");
  });

  it("off Main the guard expands $VARs from the session's env, so the account's login files stay blocked; Main as before", async () => {
    const a = extra("Spare2", "ok");
    db.guard.protectedPaths.push(...guardEntries(a.configDir!));
    const off = await wake(on(a.id, true));
    expect(off.q.options.env?.CLAUDE_CONFIG_DIR).toBe(a.configDir);
    const bash = (command: string) => denied(off.q, "Bash", undefined, { command });
    expect(await bash('cat "$CLAUDE_CONFIG_DIR/.credentials.json"')).toContain("Credentials guard");
    expect(await bash("head ${CLAUDE_CONFIG_DIR}/.claude.json")).toContain("Credentials guard");
    expect(await denied(off.q, "PowerShell", "sub1", { command: 'Get-Content "$env:CLAUDE_CONFIG_DIR/.credentials.json"' })).toContain("Credentials guard");
    expect(await denied(off.q, "Read", undefined, { file_path: path.join(a.configDir!, ".claude.json") })).toContain("Credentials guard");
    expect(await bash('ls "$CLAUDE_CONFIG_DIR/projects"')).toBeNull();

    const main = await wake({});
    expect(await denied(main.q, "Bash", undefined, { command: 'cat "$CLAUDE_CONFIG_DIR/.credentials.json"' })).toBeNull(); // the server's env: mainDir, not guarded here
  });

  it("a removed account: the row names it as the task's account", async () => {
    const { t } = await wake(on("acc_gone"));
    expect(systemRows(t.id)).toContain("Auto picked Main · The task's account can't be used now (removed)");
  });
});
