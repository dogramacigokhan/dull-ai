// The protocol's pure parts (docs/INTEGRATIONS.md "The protocol"): the ops, their time limits and how one run's exit code
// and output read as a result. Shared by the adapter client (client.ts) and scripts/check-integration.mts; no store, no I/O.
import { clip } from "../util.ts";

export type Op = "detect" | "connect" | "events" | "job" | "send" | "say" | "drop" | "reopen" | "files";

/** Each op's time limit in ms (`events`: its timeout + 120 s, set by the caller). */
export const LIMIT_MS: Record<Exclude<Op, "events">, number> = {
  detect: 60_000, connect: 60_000, job: 20_000, send: 150_000, say: 60_000, drop: 60_000, reopen: 60_000, files: 60_000,
};

export type OpResult =
  | { ok: true; out: Record<string, unknown>; stderr: string }
  | { ok: false; kind: "refused" | "not-connected" | "error"; reason: string; code: number; stderr: string };

const lines = (s: string) => s.split("\n").map((l) => l.trim()).filter(Boolean);

/** The JSON object a text holds: all of it, else from its first "{" to its last "}"; undefined = none. Pure. */
export function jsonObject(text: string): Record<string, unknown> | undefined {
  const s = text.trim();
  const tryParse = (t: string) => { try { const v = JSON.parse(t); return v && typeof v === "object" && !Array.isArray(v) ? v : undefined; } catch { return undefined; } };
  const all = tryParse(s);
  if (all) return all;
  const from = s.indexOf("{"), to = s.lastIndexOf("}");
  return from >= 0 && to > from ? tryParse(s.slice(from, to + 1)) : undefined;
}

/** A finished run's exit code: its own, else 124 = killed (the time limit), 127 = it couldn't run. Pure. */
export function exitCode(err: { code?: unknown; killed?: boolean; signal?: unknown } | null | undefined): number {
  if (!err) return 0;
  if (typeof err.code === "number") return err.code;
  return err.killed || err.signal ? 124 : 127;
}

/** One run's end as an OpResult (op names the failure). Pure. */
export function opResult(op: string, code: number, stdout: string, stderr: string): OpResult {
  const out = jsonObject(stdout);
  const last = lines(stderr).at(-1);
  if (code === 0) {
    if (out) return { ok: true, out, stderr };
    return { ok: false, kind: "error", reason: `${op}: the adapter's output isn't a JSON object (${clip(lines(stdout)[0] ?? "nothing", 160)})`, code, stderr };
  }
  if (code === 2) {
    const why = typeof out?.error === "string" && out.error.trim() ? out.error.trim() : last ?? lines(stdout).at(-1) ?? "refused";
    return { ok: false, kind: "refused", reason: clip(why, 1500), code, stderr };
  }
  if (code === 4) return { ok: false, kind: "not-connected", reason: clip(last ?? "not connected", 300), code, stderr };
  const why = code === 124 ? `${op} timed out` : last ?? (typeof out?.error === "string" ? out.error : undefined) ?? `${op}: the adapter exited ${code}`;
  return { ok: false, kind: "error", reason: clip(why, 300), code, stderr };
}
