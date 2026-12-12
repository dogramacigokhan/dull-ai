// A structured one-shot model call (assist.ts: suggest, optimize, summarize; commandReview.ts: the command reviewer).
import { query } from "@anthropic-ai/claude-agent-sdk";
import type { ModelRole } from "../../shared/types.ts";
import { db, DATA_DIR } from "./store.ts";
import { HttpError } from "./util.ts";
import { helperEnv } from "./extensions.ts";

/**
 * No tools, no settings, no session file. Model + effort come from settings.models[role]; its environment and where its
 * rate limits count come from helperEnv (extensions.ts: an extension's, else the server's login). timeoutMs / signal end it early (an error).
 */
export async function oneShot<T>(
  prompt: string, schema: Record<string, unknown>, role: ModelRole = "assist", opts: { timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<T> {
  const { model, effort } = db.settings.models[role];
  const helper = helperEnv();
  const abort = new AbortController();
  const stop = () => abort.abort();
  const timer = opts.timeoutMs ? setTimeout(stop, opts.timeoutMs) : undefined;
  opts.signal?.addEventListener("abort", stop, { once: true });
  let out: T | undefined;
  let err = "";
  try {
    for await (const m of query({
      prompt,
      options: {
        model, ...(effort ? { effort } : {}),
        tools: [], settingSources: [], persistSession: false, cwd: DATA_DIR, env: helper.env,
        outputFormat: { type: "json_schema", schema }, abortController: abort,
      },
    })) {
      if (m.type === "rate_limit_event") helper.rateLimit(m.rate_limit_info);
      if (m.type === "result") {
        if (m.subtype === "success" && m.structured_output) out = m.structured_output as T;
        else err = m.subtype === "success" ? "No structured output" : m.errors.join("; ") || m.subtype;
      }
    }
  } catch (e) {
    if (!abort.signal.aborted) throw e;
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener("abort", stop);
  }
  if (!out && abort.signal.aborted) throw new HttpError(504, opts.signal?.aborted ? "Claude call cancelled" : `Claude call timed out after ${Math.round((opts.timeoutMs ?? 0) / 1000)} s`);
  if (!out) throw new HttpError(502, `Claude call failed: ${err}`);
  return out;
}
