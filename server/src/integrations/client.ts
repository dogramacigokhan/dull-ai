// The adapter client (docs/INTEGRATIONS.md "The protocol"): runs `<command> <op> [<job id>]` in the manifest's folder with
// execFile (an argument array, no shell), the credentials guard first like any agent command, one JSON object on stdin
// and one read from stdout. Exit 0 = done, 2 = refused (the reason shown to the agent as is), 4 = not connected (runner.ts
// connects again and retries once), anything else = an error. Each op has a time limit; stderr's last line is kept.
import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { checkToolCall } from "../../../scripts/creds-guard.mjs";
import { toolOf, type Integration } from "./registry.ts";
import { scriptBaseEnv } from "../scripts.ts";
import { agentGuard, DATA_DIR, db } from "../store.ts";
import { clip } from "../util.ts";

import { exitCode, LIMIT_MS, opResult, type Op, type OpResult } from "./protocol.ts";
export { exitCode, jsonObject, LIMIT_MS, opResult, type Op, type OpResult } from "./protocol.ts";

/** The folder an adapter may keep its own state in: <data>/integrations-state/<id>/. */
export const stateDir = (id: string) => path.join(DATA_DIR, "integrations-state", id);

/** An adapter's env: the agents' scrubbed env (no secrets of Dull's own) and the DULL_* the protocol names. */
export function adapterEnv(i: Integration): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...scriptBaseEnv(), DULL_INTEGRATION_ID: i.id, DULL_INTEGRATION_STATE: stateDir(i.id), DULL_SERVER_PID: String(process.pid),
  };
  const tool = toolOf(i.manifest);
  if (tool) env.DULL_TOOL_JSON = JSON.stringify({
    id: tool.id, name: tool.name, command: tool.command, usage: tool.usage, path: tool.detected?.path ?? null,
  });
  return env;
}

const quote = (a: string) => (/^[\w@%+=:,./-]+$/.test(a) ? a : `'${a.replace(/'/g, `'\\''`)}'`);

/** The shell line the credentials guard checks for a run (it is never run through a shell). */
export const commandLine = (i: Integration, op: Op, jobId?: string) => [...i.manifest.command, op, ...(jobId ? [jobId] : [])].map(quote).join(" ");

/**
 * One op of an adapter: the guard first, then execFile in its folder with `input` as JSON on stdin (none: stdin closed
 * empty). Never throws.
 */
export function runOp(i: Integration, op: Op, opts: { jobId?: string; input?: unknown; timeoutMs?: number } = {}): Promise<OpResult> {
  const verdict = checkToolCall("Bash", { command: commandLine(i, op, opts.jobId) }, i.dir, agentGuard(), db.capabilities);
  if (!verdict.allowed)
    return Promise.resolve({ ok: false, kind: "error", reason: verdict.reason ?? "The credentials guard refused it.", code: 126, stderr: "" });
  const [file, ...args] = i.manifest.command;
  const timeout = opts.timeoutMs ?? (op === "events" ? 360_000 : LIMIT_MS[op]);
  return new Promise((resolve) => {
    try {
      fs.mkdirSync(stateDir(i.id), { recursive: true });
      const child = execFile(file, [...args, op, ...(opts.jobId ? [opts.jobId] : [])], {
        cwd: i.dir, timeout, encoding: "utf8", maxBuffer: 8 << 20, env: adapterEnv(i), windowsHide: true,
      }, (err, stdout, stderr) => {
        const out = String(stdout ?? ""), errText = String(stderr ?? "") || (exitCode(err) === 127 ? String(err?.message ?? "") : "");
        if ((err as any)?.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER")
          return resolve({ ok: false, kind: "error", reason: `${op}: the adapter's output is over 8 MB`, code: 1, stderr: "" });
        resolve(opResult(op, exitCode(err), out, errText));
      });
      child.stdin?.on("error", () => { /* it didn't read its input: the exit code says the rest */ });
      child.stdin?.end(opts.input === undefined ? "" : JSON.stringify(opts.input));
    } catch (e: any) {
      resolve({ ok: false, kind: "error", reason: `Couldn't run the ${i.name} adapter: ${clip(String(e?.message ?? e), 200)}`, code: 127, stderr: "" });
    }
  });
}
