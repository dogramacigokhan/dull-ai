// A task's agent on a paired machine (docs/MACHINES.md §1): the runner runs the SDK's query() there, this is its stand-in
// here, with the surface agent.ts uses (async iterator of SDKMessage, interrupt, setPermissionMode, close). The options are
// whitelisted (remoteOptions); canUseTool asks come back as RPCs answered by the server's own canUseTool(taskId); the
// in-process MCP server (report_progress, message_agent, …) is relayed as JSON-RPC to the task's real McpServer here; on a
// runner LIMITS_MIN_RUNNER+ the sub-agent hooks' calls come back as `hook` frames, answered by the options' own hooks here.
import type { CanUseTool, HookInput, HookJSONOutput, Options, PermissionMode, PermissionResult, SDKMessage, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import {
  LIMITS_MIN_RUNNER, relayedEnv, REMOTE_OPTION_KEYS, type ControlOp, type RemoteOptions, type RunnerFrame, type ServerFrame,
} from "../../shared/runner.ts";
import { attachTask, machineName, runnerAtLeast } from "./machines.ts";
import { newId } from "./util.ts";

/** What agent.ts uses of a query: the SDK's Query on this PC, a RemoteQuery on a paired machine. */
export interface AgentQuery extends AsyncIterable<SDKMessage> {
  interrupt(): Promise<unknown>;
  setPermissionMode(mode: PermissionMode): Promise<void>;
  close(): void;
}

/** The part of an MCP server instance (McpServer) the relay needs. */
interface McpInstance { connect(transport: unknown): Promise<void> }

export type GuardBlockFrame = Extract<RunnerFrame, { t: "guard_block" }>;

/** What agent.ts hears from a remote query besides its messages. */
export interface RemoteHooks {
  /** The machine's own guard blocked a call (a task row + Recent blocks). */
  onGuardBlock(b: GuardBlockFrame): void;
  /**
   * The machine's connection went away. busy = a turn, an ask or background sub-agents were in flight there. Called before
   * the query ends (quietly: no error): agent.ts detaches a working task first (requeued, resumed when the machine is back).
   */
  onLost(reason: string, busy: boolean): void;
}

/**
 * The options a remote machine gets (pure): REMOTE_OPTION_KEYS only, plus the in-process MCP servers by name with their
 * settings (timeout …) and without the instance, which stays here. Never env, hooks, stderr, canUseTool or executables.
 * limits (a runner LIMITS_MIN_RUNNER+): the context limits as `limits`: the env's RELAYED_ENV_KEYS, and the names of the
 * hook events to relay (every event with callbacks but PreToolUse: the runner's own guard has it).
 */
export function remoteOptions(o: Options, limits = false): { options: RemoteOptions; servers: Record<string, McpInstance> } {
  const options: RemoteOptions = { cwd: String(o.cwd ?? ""), sdkMcpServers: {} };
  for (const k of REMOTE_OPTION_KEYS) if (o[k] !== undefined) (options as Record<string, unknown>)[k] = o[k];
  if (limits) {
    const env = relayedEnv(o.env);
    const hooks = Object.entries(o.hooks ?? {}).filter(([event, ms]) => event !== "PreToolUse" && ms?.some((m) => m.hooks.length)).map(([event]) => event);
    if (Object.keys(env).length || hooks.length) options.limits = { ...(Object.keys(env).length ? { env } : {}), ...(hooks.length ? { hooks } : {}) };
  }
  const servers: Record<string, McpInstance> = {};
  for (const [name, cfg] of Object.entries(o.mcpServers ?? {})) {
    if (cfg.type !== "sdk" || !("instance" in cfg)) continue; // stdio/http servers would need this PC: not relayed
    const { instance, type: _type, name: _name, ...settings } = cfg;
    options.sdkMcpServers[name] = JSON.parse(JSON.stringify(settings));
    servers[name] = instance as unknown as McpInstance;
  }
  return { options, servers };
}

/**
 * A relayed hook call (`hook` frame): every callback of the event's matchers, in order, as the SDK would call them. Matchers
 * with a pattern are skipped (none of the relayed hooks has one; the CLI's matching isn't copied here). Outputs combine
 * into one: the first non-empty one, with every additionalContext joined. A callback that throws adds nothing.
 */
export async function runHooks(hooks: Options["hooks"], input: HookInput, toolUseId: string | undefined, signal: AbortSignal): Promise<HookJSONOutput> {
  const outs: HookJSONOutput[] = [];
  for (const m of hooks?.[input.hook_event_name] ?? []) {
    if (m.matcher) continue;
    for (const cb of m.hooks) {
      try {
        const out = await cb(input, toolUseId, { signal });
        if (out && Object.keys(out).length) outs.push(out);
      } catch (e: any) {
        console.error(`hook ${input.hook_event_name}: ${e?.message ?? e}`);
      }
    }
  }
  if (outs.length < 2) return outs[0] ?? {};
  const context = outs.map((o) => ("hookSpecificOutput" in o ? (o.hookSpecificOutput as { additionalContext?: string } | undefined)?.additionalContext : undefined)).filter(Boolean);
  const first = outs[0]!;
  if (!context.length || !("hookSpecificOutput" in first) || !first.hookSpecificOutput) return first;
  return { ...first, hookSpecificOutput: { ...first.hookSpecificOutput, additionalContext: context.join("\n\n") } } as HookJSONOutput;
}

/** An MCP transport whose other end is the CLI on the machine (the SDK's own transport class has the same shape). */
function relayTransport(out: (m: unknown) => void) {
  const t = {
    onmessage: undefined as ((m: unknown) => void) | undefined,
    onclose: undefined as (() => void) | undefined,
    onerror: undefined as ((e: Error) => void) | undefined,
    closed: false,
    async start() {},
    async send(m: unknown) { if (t.closed) throw new Error("Transport is closed"); out(m); },
    async close() { if (t.closed) return; t.closed = true; t.onclose?.(); },
  };
  return t;
}

const CONTROL_TIMEOUT_MS = 15_000;

export class RemoteQuery implements AgentQuery {
  /**
   * This query's id in frames (`task`): the task id plus a per-session suffix, so a task's next session (a wake, a context
   * reset) never takes the frames of its previous one, which may still be ending on the machine.
   */
  private readonly qid: string;
  private readonly canUseTool: CanUseTool | undefined;
  /** The options' own hooks, which answer the relayed hook calls (`hook` frames). */
  private readonly optionHooks: Options["hooks"];
  private readonly hooks: RemoteHooks;
  private readonly link: ReturnType<typeof attachTask>;
  private readonly inbox: SDKMessage[] = [];
  private wake: (() => void) | null = null;
  private done = false;
  private error: string | null = null;
  private readonly rpcs = new Map<string, AbortController>();
  /** Relayed hook calls in flight (their abort fires when the query ends). */
  private readonly hookCalls = new Map<string, AbortController>();
  private readonly controls = new Map<string, { resolve: () => void; reject: (e: Error) => void }>();
  private readonly transports = new Map<string, ReturnType<typeof relayTransport>>();
  /** Turns asked for (input frames) whose result hasn't come yet, and background sub-agents still running there. */
  private turns = 0;
  private background = false;

  constructor(machineId: string, taskId: string, params: { prompt: AsyncIterable<SDKUserMessage>; options: Options }, hooks: RemoteHooks) {
    this.qid = `${taskId}~${newId("q")}`;
    this.canUseTool = params.options.canUseTool;
    this.optionHooks = params.options.hooks;
    this.hooks = hooks;
    const { options, servers } = remoteOptions(params.options, runnerAtLeast(machineId, LIMITS_MIN_RUNNER));
    this.link = attachTask(machineId, this.qid, { onFrame: (f) => this.onFrame(f), lost: (reason) => this.lost(reason) });
    if (!this.link) this.finish(`${machineName(machineId)} is not connected.`);
    else void this.run(options, servers, params.prompt);
  }

  /** Connect the relays, open the query on the machine, then stream the input to it. */
  private async run(options: RemoteOptions, servers: Record<string, McpInstance>, prompt: AsyncIterable<SDKUserMessage>) {
    try {
      for (const [name, instance] of Object.entries(servers)) {
        const tr = relayTransport((m) => this.send({ t: "mcp", task: this.qid, server: name, m }));
        this.transports.set(name, tr);
        await instance.connect(tr);
      }
      if (this.done || !this.send({ t: "open", task: this.qid, options })) return;
      for await (const m of prompt) {
        if (this.done) return;
        if (this.send({ t: "input", task: this.qid, m })) this.turns++;
      }
      if (!this.done) this.send({ t: "input_end", task: this.qid });
    } catch (e: any) {
      this.finish(`Couldn't start the session on ${this.link?.name}: ${e?.message ?? e}`);
    }
  }

  private send(f: ServerFrame) {
    return !!this.link?.send(f);
  }

  private onFrame(f: RunnerFrame) {
    switch (f.t) {
      case "msg": {
        const m = f.m as SDKMessage;
        if (m.type === "result") this.turns = Math.max(0, this.turns - 1);
        else if (m.type === "system" && m.subtype === "background_tasks_changed") this.background = m.tasks.some((x) => x.task_type === "local_agent" && !x.ambient);
        this.inbox.push(m);
        this.wake?.();
        return;
      }
      case "ended": this.finish(f.error ?? null); return;
      case "rpc": void this.answer(f); return;
      case "rpc_abort": this.rpcs.get(f.id)?.abort(); return;
      case "hook": void this.hook(f); return;
      case "mcp": this.transports.get(f.server)?.onmessage?.(f.m); return;
      case "guard_block": this.hooks.onGuardBlock(f); return;
      case "control_done": {
        const c = this.controls.get(f.id);
        if (!c) return;
        this.controls.delete(f.id);
        if (f.error) c.reject(new Error(f.error));
        else c.resolve();
      }
    }
  }

  /** A canUseTool ask from the machine, answered by the server's own canUseTool (the abort travels too). */
  private async answer(f: Extract<RunnerFrame, { t: "rpc" }>) {
    const ac = new AbortController();
    this.rpcs.set(f.id, ac);
    let result: PermissionResult;
    try {
      result = this.canUseTool
        ? (await this.canUseTool(String(f.tool), f.input ?? {}, { ...f.opts, signal: ac.signal } as Parameters<CanUseTool>[2])) ?? { behavior: "deny", message: "No decision." }
        : { behavior: "deny", message: "No permission handler." };
    } catch (e: any) {
      result = { behavior: "deny", message: String(e?.message ?? e) };
    }
    this.rpcs.delete(f.id);
    this.send({ t: "rpc_result", id: f.id, result });
  }

  /** A relayed hook call from the machine, answered by the options' own hooks (runHooks); {} when they fail. */
  private async hook(f: Extract<RunnerFrame, { t: "hook" }>) {
    const ac = new AbortController();
    this.hookCalls.set(f.id, ac);
    let output: HookJSONOutput = {};
    try {
      const input = f.input as HookInput;
      if (input && typeof input.hook_event_name === "string") output = await runHooks(this.optionHooks, input, f.toolUseId, ac.signal);
    } catch (e: any) {
      console.error(`[${this.qid}] hook: ${e?.message ?? e}`);
    }
    this.hookCalls.delete(f.id);
    this.send({ t: "hook_result", id: f.id, output });
  }

  /**
   * The machine's connection went away (docs/MACHINES.md §4): agent.ts hears it first (a working task is detached and
   * requeued, to resume on that machine when it is back), then the query ends quietly. An idle session just ends, like an
   * idle close: it is on that machine's disk, and the next message resumes it there.
   */
  private lost(reason: string) {
    if (this.done) return;
    try { this.hooks.onLost(reason, this.turns > 0 || this.rpcs.size > 0 || this.background); }
    catch (e: any) { console.error(`[${this.qid}] onLost: ${e?.message ?? e}`); }
    this.finish(null);
  }

  /** The query is over: on the machine (ended), here (close), or the connection went away (lost). */
  private finish(error: string | null) {
    if (this.done) return;
    this.done = true;
    this.error = error;
    for (const ac of this.rpcs.values()) ac.abort();
    this.rpcs.clear();
    for (const ac of this.hookCalls.values()) ac.abort();
    this.hookCalls.clear();
    for (const c of this.controls.values()) c.reject(new Error(error ?? "The session ended."));
    this.controls.clear();
    for (const tr of this.transports.values()) void tr.close();
    this.link?.detach();
    this.wake?.();
  }

  private control(op: ControlOp, mode?: string): Promise<void> {
    if (this.done) return Promise.reject(new Error("The session has ended."));
    const id = newId("ctl");
    return new Promise<void>((resolve, reject) => {
      this.controls.set(id, { resolve, reject });
      if (!this.send({ t: "control", id, task: this.qid, op, ...(mode ? { mode } : {}) })) {
        this.controls.delete(id);
        reject(new Error(`Lost the connection to ${this.link?.name}`));
        return;
      }
      setTimeout(() => { if (this.controls.delete(id)) reject(new Error(`${op} timed out on ${this.link?.name}`)); }, CONTROL_TIMEOUT_MS).unref();
    });
  }

  interrupt() { return this.control("interrupt"); }
  setPermissionMode(mode: PermissionMode) { return this.control("setPermissionMode", mode); }
  /** Like the SDK's close(): no further messages; the machine closes its query too. */
  close() {
    if (this.done) return;
    this.send({ t: "control", id: newId("ctl"), task: this.qid, op: "close" });
    this.finish(null);
  }

  async *[Symbol.asyncIterator](): AsyncGenerator<SDKMessage, void> {
    while (true) {
      if (this.inbox.length) { yield this.inbox.shift()!; continue; }
      if (this.done) {
        if (this.error) throw new Error(this.error); // like the SDK, which throws at stream end after an interrupted turn
        return;
      }
      await new Promise<void>((r) => (this.wake = r));
      this.wake = null;
    }
  }
}
