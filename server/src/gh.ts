// git and gh calls for integrations: <id>_send's base check (integrations/tools.ts) and a done job's branch on origin
// (integrations/runner.ts readJob). execFile with an argument array and a timeout, no shell; gh runs after the credentials guard.
import { execFile } from "node:child_process";
import { checkToolCall } from "../../scripts/creds-guard.mjs";
import { envVar } from "./legacy.ts";
import { scriptBaseEnv } from "./scripts.ts";
import { agentGuard, db } from "./store.ts";
import { clip } from "./util.ts";

export interface Ran { code: number; stdout: string; stderr: string }

/** One command through execFile (no shell, the scripts' base env, 20 s by default): its exit code and output; 127 = it couldn't run. */
export function run(file: string, args: string[], cwd?: string, timeoutMs = 20_000): Promise<Ran> {
  return new Promise((resolve) => {
    execFile(file, args, { cwd, timeout: timeoutMs, encoding: "utf8", maxBuffer: 1 << 20, env: scriptBaseEnv() }, (err, stdout, stderr) => {
      const code = !err ? 0 : typeof (err as any).code === "number" ? (err as any).code : 127;
      resolve({ code, stdout: String(stdout ?? ""), stderr: String(stderr ?? "") || (code === 127 ? String(err?.message ?? "") : "") });
    });
  });
}

export type RemoteBranch = { kind: "found"; sha: string } | { kind: "missing" } | { kind: "error"; line: string };

/** `gh api repos/<repo>/branches/<branch> --jq .commit.sha` as a verdict: its sha, missing (404), or another failure. */
export function ghBranch(code: number, stdout: string, stderr: string): RemoteBranch {
  const sha = stdout.trim();
  if (code === 0 && /^[0-9a-f]{40}$/.test(sha)) return { kind: "found", sha };
  if (/HTTP 404|Not Found/i.test(stderr)) return { kind: "missing" };
  const line = stderr.split("\n").map((l) => l.trim()).filter(Boolean).at(-1) ?? (code === 0 ? "no sha in gh's answer" : `gh exited ${code}`);
  return { kind: "error", line: clip(line, 200) };
}

/** A branch of the GitHub repo "owner/name", through gh (env DULL_GH, default "gh"), the credentials guard first. */
export async function remoteBranch(repo: string, branch: string): Promise<RemoteBranch> {
  const gh = envVar("GH")?.trim() || "gh";
  const args = ["api", `repos/${repo}/branches/${branch.split("/").map(encodeURIComponent).join("/")}`, "--jq", ".commit.sha"];
  if (!checkToolCall("Bash", { command: [gh, ...args].join(" ") }, process.cwd(), agentGuard(), db.capabilities).allowed)
    return { kind: "error", line: "the credentials guard refused the gh call" };
  const r = await run(gh, args);
  return ghBranch(r.code, r.stdout, r.stderr);
}
