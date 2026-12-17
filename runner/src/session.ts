// One task's agent on this machine: the SDK's query() with the server's whitelisted options and this machine's own env,
// guard hook (always on), canUseTool (asked over the connection) and in-process MCP servers (stubs relaying JSON-RPC).
// Dull's context limits (options.limits, d-0129): the auto-compaction env key, and the sub-agent hooks relayed to the server.
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import {
  HOOK_EVENTS, query, type CanUseTool, type HookCallback, type HookJSONOutput, type McpServerConfig, type Options, type PermissionMode, type PermissionResult,
  type Query, type SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";
import { checkToolCall, scrubEnv } from "../../scripts/creds-guard.mjs";
import { HOOK_RELAY_MS, PROJECTS_WRITE_ASK, projectsWrites, relayedEnv, type ControlOp, type RemoteOptions, type RunnerCap, type RunnerFrame, type RunnerGuard } from "../../shared/runner.ts";
import { pickOptions, refusedOptions, relayedHooks, withoutPlan, withPlan } from "./pure.ts";
import { logError, VERSION } from "./home.ts";

/** What a session needs from its connection. guard and caps are read at every check: a `config` frame changes them. */
export interface Link {
  send(f: RunnerFrame): void;
  readonly guard: RunnerGuard;
  readonly caps: RunnerCap[];
}

/** Push-based streaming input (the server's `input` frames). */
function inputQueue() {
  const items: SDKUserMessage[] = [];
  let wake: (() => void) | null = null;
  let closed = false;
  return {
    push(m: SDKUserMessage) { if (!closed) { items.push(m); wake?.(); } },
    close() { closed = true; wake?.(); },
    async *[Symbol.asyncIterator]() {
      while (true) {
        if (items.length) { yield items.shift()!; continue; }
        if (closed) return;
        await new Promise<void>((r) => (wake = r));
        wake = null;
      }
    },
  };
}

/** The transport the SDK hands an in-process MCP server (its own class has this shape). */
interface McpTransport {
  onmessage?: (m: unknown) => void;
  start?(): Promise<void>;
  send(m: unknown): Promise<void>;
}

export class Session {
  readonly task: string;
  private readonly link: Link;
  private readonly onEnd: () => void;
  private readonly input = inputQueue();
  private q: Query | null = null;
  /** canUseTool asks waiting for the server (rpc id -> finish). */
  private readonly asks = new Map<string, (r: PermissionResult) => void>();
  /** Relayed hook calls waiting for the server (hook id -> finish). */
  private readonly hookCalls = new Map<string, (out: HookJSONOutput) => void>();
  private readonly transports = new Map<string, McpTransport>();

  constructor(task: string, link: Link, onEnd: () => void) {
    this.task = task;
    this.link = link;
    this.onEnd = onEnd;
  }

  start(o: RemoteOptions) {
    const mcpServers: Record<string, McpServerConfig> = {};
    for (const [name, settings] of Object.entries(o.sdkMcpServers ?? {}))
      mcpServers[name] = { ...settings, type: "sdk", name, instance: this.mcpStub(name) } as unknown as McpServerConfig; // a stub: the SDK only calls connect()
    const hooks: NonNullable<Options["hooks"]> = { PreToolUse: [{ hooks: [this.guardHook] }] };
    for (const event of relayedHooks(o.limits?.hooks, HOOK_EVENTS)) hooks[event] = [{ hooks: [this.relayHook] }];
    const options: Options = {
      ...(pickOptions(o) as Options),
      mcpServers,
      canUseTool: this.canUseTool,
      hooks,
      // CLAUDE_CODE_ARTIFACT: the CLI withholds the Artifact tool from SDK sessions unless it is set ("sdk_default_off");
      // relayedEnv: the server's auto-compaction threshold (CLAUDE_AUTOCOMPACT_PCT_OVERRIDE), for the agent and its sub-agents,
      // the silent-turn reminder's text (CLAUDE_CODE_SILENT_TURN_REMINDER_TEXT) and the project's linked claude.ai Project
      // (CLAUDE_PROJECT_UUID, d-0172: the Projects tool)
      env: {
        ...scrubEnv(process.env, this.link.guard), ...relayedEnv(o.limits?.env), CLAUDE_AGENT_SDK_CLIENT_APP: `dull-runner/${VERSION}`, CLAUDE_CODE_ARTIFACT: "1",
      },
      stderr: (d) => { if (/error/i.test(d)) logError(`[${this.task}] ${d.trim()}`); },
    };
    this.q = query({ prompt: this.input, options });
    void this.consume(this.q);
  }

  private async consume(q: Query) {
    let error: string | undefined;
    try {
      for await (const m of q) this.link.send({ t: "msg", task: this.task, m });
    } catch (e: any) {
      error = String(e?.message ?? e);
    }
    for (const finish of [...this.asks.values()]) finish({ behavior: "deny", message: "Session ended." });
    this.endHooks();
    this.link.send({ t: "ended", task: this.task, ...(error ? { error } : {}) });
    this.onEnd();
  }

  push(m: unknown) { this.input.push(m as SDKUserMessage); }
  endInput() { this.input.close(); }

  async control(op: ControlOp, mode?: string) {
    if (!this.q) throw new Error("No session.");
    if (op === "interrupt") await this.q.interrupt();
    else if (op === "setPermissionMode") {
      const refused = refusedOptions({ permissionMode: mode });
      if (refused) throw new Error(refused);
      await this.q.setPermissionMode(mode as PermissionMode);
    }
    else this.close();
  }

  /** The connection is gone (or the server closed it): end the query; its session stays on disk for a resume. */
  close() {
    this.input.close();
    this.endHooks();
    this.q?.close();
  }

  /** Relayed hook calls still waiting answer {}: the server won't answer them any more. */
  private endHooks() {
    for (const finish of [...this.hookCalls.values()]) finish({});
  }

  /** An `rpc_result`: true when the ask was this session's. */
  answer(id: string, result: unknown): boolean {
    const finish = this.asks.get(id);
    if (!finish) return false;
    finish(result as PermissionResult);
    return true;
  }

  /** A `hook_result`: true when the hook call was this session's. */
  hookResult(id: string, output: unknown): boolean {
    const finish = this.hookCalls.get(id);
    if (!finish) return false;
    finish(output && typeof output === "object" && !Array.isArray(output) ? (output as HookJSONOutput) : {});
    return true;
  }

  mcpIn(server: string, m: unknown) {
    void this.transports.get(server)?.send(m).catch(() => {});
  }

  /** The SDK only calls instance.connect(transport): CLI -> server frames go out, the server's replies come in via mcpIn. */
  private mcpStub(name: string) {
    return {
      connect: async (transport: McpTransport) => {
        this.transports.set(name, transport);
        transport.onmessage = (m: unknown) => this.link.send({ t: "mcp", task: this.task, server: name, m });
        await transport.start?.();
      },
    };
  }

  /** Asked on the server (approvals, questions, plans on the owner's phone); the SDK's abort travels as rpc_abort. */
  private canUseTool: CanUseTool = (tool, input, opts) => new Promise<PermissionResult>((resolve) => {
    const id = randomUUID();
    const { signal, ...rest } = opts;
    const plan = withPlan(tool, input, (file) => this.readPlan(file));
    const finish = (r: PermissionResult) => {
      if (!this.asks.delete(id)) return;
      resolve(withoutPlan(r, plan.added));
    };
    this.asks.set(id, finish);
    signal.addEventListener("abort", () => {
      if (!this.asks.has(id)) return;
      this.link.send({ t: "rpc_abort", id, task: this.task });
      finish({ behavior: "deny", message: "Cancelled." });
    }, { once: true });
    this.link.send({ t: "rpc", id, task: this.task, kind: "canUseTool", tool, input: plan.input, opts: JSON.parse(JSON.stringify(rest)) });
  });

  /** A plan file the CLI wrote; never a protected path (the guard decides, as for a Read). */
  private readPlan(file: string): string | null {
    if (!checkToolCall("Read", { file_path: file }, process.cwd(), this.link.guard, this.link.caps).allowed) return null;
    try { return fs.readFileSync(file, "utf8"); } catch { return null; }
  }

  /**
   * A hook event of options.limits.hooks: a call from inside a sub-agent is answered by the server's own hooks (`hook` →
   * `hook_result`; {} after HOOK_RELAY_MS, on abort or when the session ends); the coordinator's own calls get {} here.
   */
  private relayHook: HookCallback = (input, toolUseId, { signal }) => {
    if (!input.agent_id || signal.aborted) return Promise.resolve({});
    return new Promise<HookJSONOutput>((resolve) => {
      const id = randomUUID();
      const finish = (out: HookJSONOutput) => {
        if (!this.hookCalls.delete(id)) return;
        clearTimeout(timer);
        resolve(out);
      };
      const timer = setTimeout(() => finish({}), HOOK_RELAY_MS);
      this.hookCalls.set(id, finish);
      signal.addEventListener("abort", () => finish({}), { once: true });
      const { tool_response: _response, ...sent } = input as typeof input & { tool_response?: unknown };
      this.link.send({ t: "hook", id, task: this.task, input: JSON.parse(JSON.stringify(sent)), ...(toolUseId ? { toolUseId } : {}) });
    });
  };

  /**
   * This machine's credentials guard: always on (the server can't turn it off); blocks are reported to the server. A save
   * or delete in the linked claude.ai Project asks (every mode but bypass): the Projects tool allows itself, and the ask
   * goes to the server's canUseTool, the owner's card (d-0172).
   */
  private guardHook: HookCallback = async (input) => {
    if (input.hook_event_name !== "PreToolUse") return {};
    const v = checkToolCall(input.tool_name, input.tool_input, input.cwd, this.link.guard, this.link.caps);
    if (v.allowed && projectsWrites(input.tool_name, input.tool_input) && input.permission_mode !== "bypassPermissions")
      return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "ask", permissionDecisionReason: PROJECTS_WRITE_ASK } };
    if (v.allowed) return {};
    this.link.send({
      t: "guard_block", task: this.task, ...(input.agent_id ? { agentId: input.agent_id } : {}), tool: input.tool_name, input: input.tool_input, reason: v.reason,
    });
    return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: v.reason ?? "Blocked." } };
  };
}
