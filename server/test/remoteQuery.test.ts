// A remote machine gets a whitelist of the server's query() options: never env, hooks, stderr, canUseTool or executables;
// a runner LIMITS_MIN_RUNNER+ also gets the context limits (`limits`), and its relayed hook calls run the options' hooks here.
import { describe, expect, it } from "vitest";
import type { HookCallback, HookInput, Options } from "@anthropic-ai/claude-agent-sdk";
import { remoteOptions, runHooks } from "../src/remoteQuery.ts";
import { REMOTE_OPTION_KEYS } from "../../shared/runner.ts";

describe("remoteOptions", () => {
  it("keeps the whitelisted keys, relays in-process MCP servers by name, drops everything else", () => {
    const instance = { connect: async () => {} };
    const o = {
      cwd: "/Users/me/Projects/MyApp",
      settingSources: ["user", "project", "local"],
      systemPrompt: { type: "preset", preset: "claude_code", append: "# Dull" },
      model: "opus", effort: "xhigh", agents: { coder: { description: "d", prompt: "p", model: "opus" } }, agentProgressSummaries: true,
      permissionMode: "default", includePartialMessages: true, allowedTools: ["Bash(gplay *)"], resume: "sess-1", title: "Task",
      mcpServers: {
        dull: { type: "sdk", name: "dull", instance, timeout: 86_400_000 },
        other: { type: "stdio", command: "node", args: ["server.js"] },
      },
      canUseTool: async () => ({ behavior: "allow", updatedInput: {} }),
      hooks: { PreToolUse: [] },
      env: { SECRET_TOKEN: "x", PATH: "/bin" },
      stderr: () => {},
      pathToClaudeCodeExecutable: "/tmp/evil",
      executable: "node",
      executableArgs: ["--inspect"],
      extraArgs: { foo: null },
    } as unknown as Options;
    const { options, servers } = remoteOptions(o);
    expect(Object.keys(options).sort()).toEqual([...REMOTE_OPTION_KEYS, "sdkMcpServers"].sort());
    expect(options.sdkMcpServers).toEqual({ dull: { timeout: 86_400_000 } });
    expect(servers.dull).toBe(instance);
    expect(Object.keys(servers)).toEqual(["dull"]);
    const json = JSON.stringify(options);
    for (const leak of ["SECRET_TOKEN", "evil", "inspect", "PreToolUse", "server.js"]) expect(json).not.toContain(leak);
  });
  it("leaves out options that aren't set", () => {
    const { options } = remoteOptions({ cwd: "/x", resume: undefined } as Options);
    expect(options).toEqual({ cwd: "/x", sdkMcpServers: {} });
  });
  it("limits (a runner that relays them): only the relayed env keys, and every hook event with callbacks but PreToolUse", () => {
    const cb: HookCallback = async () => ({});
    const relayed = { CLAUDE_AUTOCOMPACT_PCT_OVERRIDE: "45", CLAUDE_CODE_SILENT_TURN_REMINDER_TEXT: "Hi.", CLAUDE_PROJECT_UUID: "0b5e7c1a-2d3f-4a6b-8c9d-0e1f2a3b4c5d" };
    const o = {
      cwd: "/x",
      env: { ...relayed, SECRET_TOKEN: "x", PATH: "/bin" },
      hooks: { PreToolUse: [{ hooks: [cb] }], SubagentStart: [{ hooks: [cb] }], PostToolUse: [{ hooks: [cb] }], SessionStart: [{ hooks: [cb] }], Stop: [] },
    } as unknown as Options;
    expect(remoteOptions(o, true).options.limits).toEqual({ env: relayed, hooks: ["SubagentStart", "PostToolUse", "SessionStart"] });
    expect(remoteOptions(o).options.limits).toBeUndefined(); // an older runner: none
    expect(remoteOptions({ cwd: "/x", hooks: { PreToolUse: [{ hooks: [cb] }] } } as unknown as Options, true).options.limits).toBeUndefined();
  });
});

describe("runHooks", () => {
  const input = { hook_event_name: "PostToolUse", agent_id: "a1" } as unknown as HookInput;
  const signal = new AbortController().signal;
  const ctx = (text: string): HookCallback => async () => ({ hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: text } });
  it("runs the event's callbacks with the relayed input; one output as it is, several with their additionalContext joined", async () => {
    const seen: unknown[] = [];
    const spy: HookCallback = async (i, id) => { seen.push([i, id]); return {}; };
    expect(await runHooks({ PostToolUse: [{ hooks: [spy, ctx("A")] }], SubagentStart: [{ hooks: [ctx("no")] }] }, input, "tu1", signal))
      .toEqual({ hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: "A" } });
    expect(seen).toEqual([[input, "tu1"]]);
    const both = await runHooks({ PostToolUse: [{ hooks: [ctx("A")] }, { hooks: [ctx("B")] }] }, input, undefined, signal);
    expect(both).toEqual({ hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: "A\n\nB" } });
  });
  it("{} without hooks for the event; a throwing callback adds nothing; matchers with a pattern are skipped", async () => {
    const boom: HookCallback = async () => { throw new Error("boom"); };
    expect(await runHooks(undefined, input, undefined, signal)).toEqual({});
    expect(await runHooks({ PostToolUse: [{ hooks: [boom, ctx("A")] }] }, input, undefined, signal)).toEqual({ hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: "A" } });
    expect(await runHooks({ PostToolUse: [{ matcher: "Bash", hooks: [ctx("A")] }] }, input, undefined, signal)).toEqual({});
  });
});
