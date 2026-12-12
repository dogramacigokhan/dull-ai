// `usage_get` (d-0132, runner 0.11.0+): this machine's own Claude plan meters, read the way the server reads its own
// (server assist.ts planUsage): a Claude Code session that is never sent a message (no model call, no tokens) asked for the
// SDK's usage call. The server asks while this machine's login is at its plan limit and a task waits for it. One read at a
// time: an ask while one runs gets that read's answer. Never throws: a failure is the answer's error.
import { query, type SDKControlGetUsageResponse, type SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { HOME } from "./home.ts";

export type UsageReply = { available: boolean; limits: unknown } | { error: string };

const within = <T>(p: Promise<T>, ms: number, what: string) =>
  Promise.race([p, new Promise<never>((_, rej) => setTimeout(() => rej(new Error(`${what} timed out`)), ms).unref())]);

let inflight: Promise<UsageReply> | null = null;

/** The plan meters now. env: the session env this runner gives its agents (its own login). */
export function readUsage(env: Record<string, string | undefined>): Promise<UsageReply> {
  inflight ??= read(env).finally(() => { inflight = null; });
  return inflight;
}

async function read(env: Record<string, string | undefined>): Promise<UsageReply> {
  try {
    const r = process.env.DULL_E2E_USAGE_URL ? await e2eUsage(process.env.DULL_E2E_USAGE_URL) : await sdkUsage(env);
    return { available: r.rate_limits_available, limits: r.rate_limits ?? null };
  } catch (e) {
    return { error: String((e as Error)?.message ?? e) };
  }
}

async function sdkUsage(env: Record<string, string | undefined>): Promise<SDKControlGetUsageResponse> {
  let close!: () => void;
  const closed = new Promise<void>((resolve) => (close = resolve));
  async function* noMessages(): AsyncGenerator<SDKUserMessage> { await closed; }
  // the runner's home: a folder of its own (no project's settings, nothing written: persistSession false)
  const q = query({ prompt: noMessages(), options: { cwd: HOME, settingSources: [], persistSession: false, env } });
  try {
    await within(q.initializationResult(), 45_000, "Claude Code start");
    return await within(q.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors: true }), 30_000, "The usage call");
  } finally {
    close();
    q.close();
  }
}

/**
 * e2e only (DULL_E2E_USAGE_URL: the fake model's settable usage answer, as on the server). The CLI reads the meters from
 * claude.ai's own endpoint with the login's profile scope, which the suite's fake login has no stand-in for.
 */
async function e2eUsage(url: string): Promise<SDKControlGetUsageResponse> {
  const r = await fetch(url, { signal: AbortSignal.timeout(10_000) });
  if (!r.ok) throw new Error(`e2e usage answer ${r.status}`);
  return (await r.json()) as SDKControlGetUsageResponse;
}
