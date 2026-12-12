// The coordinator's push_branches tool (d-0071): push local branches to their branches on origin, fast-forward only and
// never forced, each pair reported as pushed, up to date, skipped or failed. A rerun re-checks origin and pushes only what
// is missing, so a call cut by a server restart is safe to repeat. On the server's computer only; sub-agents can't call
// it, and its handler asks for the approval a git push would (agent.ts ownerApproval), so auto mode can't skip the card.
import { spawn } from "node:child_process";
import { tool } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import { taskMachine } from "../../shared/folders.ts";
import { LOCAL_MACHINE } from "../../shared/runner.ts";
import { addCoordinatorTools, coordinatorMode, ownerApproval, workFolder } from "./agent.ts";
import { githubRepo } from "./prs.ts";
import { killTree } from "./restart.ts";
import { addEvent, db } from "./store.ts";
import { newId, validBranch } from "./util.ts";

const reply = (text: string) => ({ content: [{ type: "text" as const, text }] });
const failed = (text: string) => ({ ...reply(text), isError: true });

export const MAX_PAIRS = 30;
const LOCAL_MS = 30_000;
const LS_REMOTE_MS = 60_000;
const FETCH_MS = 120_000;
const PUSH_MS = 300_000;
const KEEP_OUTPUT = 65_536;
const SHOWN_OUTPUT = 2000;

export type Pair = { local: string; remote: string };
export type PairStatus = "pushed" | "up-to-date" | "skipped" | "failed";
export type PairResult = Pair & { status: PairStatus; detail: string };
/** origin: its URL (null = no origin); unreachable: ls-remote failed, so nothing was checked or pushed. */
export type PushOutcome = { results: PairResult[]; gitOutput: string; origin: string | null; unreachable: boolean };

// ---------- pure ----------
const short = (sha: string) => sha.slice(0, 7);
const commits = (n: number) => `${n} commit${n === 1 ? "" : "s"}`;
const isMain = (b: string) => ["main", "master"].includes(b.toLowerCase());

/** What is wrong with the pairs (names already trimmed); null = nothing. */
export function pairsError(pairs: Pair[]): string | null {
  if (!pairs.length || pairs.length > MAX_PAIRS) return `Give 1 to ${MAX_PAIRS} pairs (got ${pairs.length}).`;
  for (const name of pairs.flatMap((p) => [p.local, p.remote]))
    if (!validBranch(name)) return `"${name}" isn't a plain branch name: letters, digits, ".", "_", "-" and "/".`;
  for (const { remote } of pairs) {
    if (isMain(remote)) return "Pushes to main or master go through PRs.";
    if (/^(origin|refs)\//.test(remote)) return `Give the branch's name on origin, without origin/ or refs/ ("${remote}").`;
  }
  const seen = new Set<string>();
  for (const { remote } of pairs) {
    if (seen.has(remote)) return `origin/${remote} appears twice: give each remote branch once.`;
    seen.add(remote);
  }
  return null;
}

/**
 * What git knows about one pair. local / origin: the shas (null = no such branch); fetched: origin's sha is in the local
 * repo; counts: commits origin has that local lacks (behind) and local has that origin lacks (ahead), null = not compared.
 */
export type Facts = { local: string | null; origin: string | null; fetched: boolean; counts: { behind: number; ahead: number } | null };
export type Verdict = { action: "push" | "up-to-date" | "skipped"; detail: string };

/** Push (new branch or fast-forward), already up to date, or skip with why. Never a forced push. */
export function pushVerdict(p: Pair, f: Facts): Verdict {
  if (!f.local) return { action: "skipped", detail: `no local branch ${p.local}` };
  if (!f.origin) return { action: "push", detail: `new branch at ${short(f.local)}` };
  if (f.origin === f.local) return { action: "up-to-date", detail: `at ${short(f.local)}` };
  if (!f.fetched) return { action: "skipped", detail: `couldn't fetch origin/${p.remote}` };
  if (!f.counts) return { action: "skipped", detail: `couldn't compare ${p.local} with origin/${p.remote}` };
  const { behind, ahead } = f.counts;
  if (behind === 0) return { action: "push", detail: `fast-forward ${short(f.origin)}..${short(f.local)} (${commits(ahead)})` };
  if (ahead === 0)
    return { action: "skipped", detail: `origin/${p.remote} is ${commits(behind)} ahead of ${p.local} and already has all of it` };
  return {
    action: "skipped",
    detail: `not a fast-forward: origin/${p.remote} has ${commits(behind)} ${p.local} lacks; rebase or merge, then rerun. Nothing was forced.`,
  };
}

/** `git ls-remote` output → full ref name → sha. */
export function parseLsRemote(out: string): Map<string, string> {
  const refs = new Map<string, string>();
  for (const line of out.split("\n")) {
    const m = /^([0-9a-f]{40,64})\t(\S+)$/.exec(line.trim());
    if (m) refs.set(m[2], m[1]);
  }
  return refs;
}

/** git push's line for one branch (the one with `-> <branch>`), trimmed; null = none. */
export function refLine(output: string, branch: string): string | null {
  for (const line of output.split("\n")) {
    const m = /->\s+(\S+)/.exec(line);
    if (m && (m[1] === branch || m[1] === `refs/heads/${branch}`)) return line.trim();
  }
  return null;
}

const BOILERPLATE = /^(Please make sure you have the correct access rights|and the repository exists\.)$/;

/** Why git failed, in one line: its last two lines, without the "Please make sure you have the correct access rights" block. */
export function gitReason(output: string): string {
  return output.split("\n").map((l) => l.trim()).filter((l) => l && !BOILERPLATE.test(l)).slice(-2).join(" ");
}

/** The origin as reports name it: owner/repo on GitHub, else the URL without any user or token in it. */
export const originLabel = (url: string) => githubRepo(url) ?? url.replace(/\/\/[^@/\s]+@/, "//");

const STATUS_TEXT: Record<PairStatus, string> = { pushed: "pushed, ", "up-to-date": "already up to date ", skipped: "skipped: ", failed: "failed: " };

/** The tool's result text. */
export function resultText(o: PushOutcome): string {
  const n = (s: PairStatus) => o.results.filter((r) => r.status === s).length;
  const out = o.gitOutput.trim();
  return [
    `Pushed ${n("pushed")}, already up to date ${n("up-to-date")}, skipped ${n("skipped")}, failed ${n("failed")} ` +
      `(origin ${o.origin ? originLabel(o.origin) : "missing"}).`,
    ...o.results.map((r) => `- ${r.local} → ${r.remote}: ${STATUS_TEXT[r.status]}${r.detail}`),
    "Interrupted (e.g. by a restart)? Rerun with the same pairs: it re-checks origin and pushes only what is missing.",
    ...(out ? ["git push:", out.length > SHOWN_OUTPUT ? `…${out.slice(-SHOWN_OUTPUT)}` : out] : []),
  ].join("\n");
}

/** The task log's row for a call that pushed or found up to date at least one pair (its branches link to their PRs); null = none. */
export function pushedEvent(o: PushOutcome): { text: string; pushed: { repo: string | null; branch: string }[] } | null {
  const pushed = o.results.filter((r) => r.status === "pushed");
  const current = o.results.filter((r) => r.status === "up-to-date");
  if (!pushed.length && !current.length) return null;
  const label = o.origin ? originLabel(o.origin) : "origin";
  const list = (rs: PairResult[]) => rs.map((r) => `${r.local} → ${r.remote}`).join(", ");
  const text = pushed.length
    ? `Pushed to ${label} (fast-forward): ${list(pushed)}${current.length ? `; already up to date: ${list(current)}` : ""}`
    : `Already up to date on ${label}: ${list(current)}`;
  const repo = o.origin ? githubRepo(o.origin) : null;
  return { text, pushed: [...pushed, ...current].map((r) => ({ repo, branch: r.remote })) };
}

// ---------- git ----------
type Run = { code: number | null; stdout: string; stderr: string };

/** git in `cwd` with an argument array (no shell), no stdin and no prompts; after `timeoutMs` the tree is killed. code null = it didn't start or timed out. */
function git(cwd: string, args: string[], timeoutMs: number): Promise<Run> {
  return new Promise((resolve) => {
    const env: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_SSH_COMMAND: process.env.GIT_SSH_COMMAND ?? "ssh -o BatchMode=yes" };
    for (const k of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"]) delete env[k];
    const p = spawn("git", args, { cwd, env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    let stdout = "", stderr = "", done = false;
    const finish = (code: number | null, note = "") => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ code, stdout, stderr: note ? `${stderr}\n${note}` : stderr });
    };
    p.stdout.on("data", (d) => (stdout = (stdout + d).slice(-KEEP_OUTPUT)));
    p.stderr.on("data", (d) => (stderr = (stderr + d).slice(-KEEP_OUTPUT)));
    const timer = setTimeout(() => {
      killTree(p.pid);
      p.stdout.destroy();
      p.stderr.destroy();
      finish(null, `git ${args[0]} timed out after ${timeoutMs / 1000} s`);
    }, timeoutMs);
    p.on("error", (e) => finish(null, e.message));
    p.on("close", (code) => finish(code));
  });
}

const failure = (r: Run) => gitReason(r.stderr) || `git exited with ${r.code}`;

/** The folder's origin URL, or why it can't push (not a git work tree, no origin). */
export async function originUrl(cwd: string): Promise<{ url: string } | { error: string }> {
  const tree = await git(cwd, ["rev-parse", "--is-inside-work-tree"], LOCAL_MS);
  if (tree.code !== 0 || tree.stdout.trim() !== "true") return { error: `${cwd} isn't a git work tree.` };
  const url = await git(cwd, ["remote", "get-url", "origin"], LOCAL_MS);
  return url.code === 0 && url.stdout.trim() ? { url: url.stdout.trim() } : { error: `${cwd} has no origin remote.` };
}

async function commitOf(cwd: string, rev: string): Promise<string | null> {
  const r = await git(cwd, ["rev-parse", "--verify", "--quiet", `${rev}^{commit}`], LOCAL_MS);
  return r.code === 0 ? r.stdout.trim() || null : null;
}

const hasCommit = async (cwd: string, sha: string) => (await git(cwd, ["cat-file", "-e", `${sha}^{commit}`], LOCAL_MS)).code === 0;

async function originHeads(cwd: string, branches: string[]): Promise<{ refs: Map<string, string> } | { error: string }> {
  const r = await git(cwd, ["ls-remote", "--heads", "origin", ...branches.map((b) => `refs/heads/${b}`)], LS_REMOTE_MS);
  return r.code === 0 ? { refs: parseLsRemote(r.stdout) } : { error: failure(r) };
}

/**
 * Pushes each pair's local branch to its branch on origin, fast-forward only: checks origin fresh, fetches what it lacks,
 * pushes every pair that can go in one `git push origin <sha>:refs/heads/<remote>…` (never forced), then re-checks origin.
 * Pairs must have passed pairsError. knownOrigin: the URL the caller already read with originUrl.
 */
export async function pushBranches(cwd: string, pairs: Pair[], knownOrigin?: string): Promise<PushOutcome> {
  const o = knownOrigin ? { url: knownOrigin } : await originUrl(cwd);
  if ("error" in o)
    return { results: pairs.map((p) => ({ ...p, status: "failed", detail: o.error })), gitOutput: "", origin: null, unreachable: false };
  const origin = o.url;
  const locals = new Map<string, string | null>();
  for (const name of new Set(pairs.map((p) => p.local))) locals.set(name, await commitOf(cwd, `refs/heads/${name}`));
  const facts: Facts[] = pairs.map((p) => ({ local: locals.get(p.local) ?? null, origin: null, fetched: false, counts: null }));
  const checked = pairs.filter((_, i) => facts[i].local);
  if (checked.length) {
    const heads = await originHeads(cwd, checked.map((p) => p.remote));
    if ("error" in heads) {
      const why = `couldn't reach origin: ${heads.error}`;
      const results = pairs.map((p, i): PairResult =>
        facts[i].local ? { ...p, status: "failed", detail: why } : { ...p, status: "skipped", detail: `no local branch ${p.local}` });
      return { results, gitOutput: "", origin, unreachable: true };
    }
    pairs.forEach((p, i) => { facts[i].origin = facts[i].local ? heads.refs.get(`refs/heads/${p.remote}`) ?? null : null; });
  }

  const differ = facts.filter((f) => f.local && f.origin && f.origin !== f.local);
  for (const f of differ) f.fetched = await hasCommit(cwd, f.origin!);
  const missing = pairs.filter((_, i) => differ.includes(facts[i]) && !facts[i].fetched);
  let fetchError = "";
  if (missing.length) {
    const r = await git(cwd, ["fetch", "--no-tags", "--quiet", "origin", ...missing.map((p) => `refs/heads/${p.remote}`)], FETCH_MS);
    if (r.code !== 0) fetchError = failure(r);
    for (const f of differ) if (!f.fetched) f.fetched = await hasCommit(cwd, f.origin!);
  }
  for (const f of differ.filter((x) => x.fetched)) {
    const r = await git(cwd, ["rev-list", "--left-right", "--count", `${f.origin}...${f.local}`], LOCAL_MS);
    const m = r.code === 0 ? /^(\d+)\s+(\d+)$/.exec(r.stdout.trim()) : null;
    if (m) f.counts = { behind: Number(m[1]), ahead: Number(m[2]) };
  }

  const verdicts = pairs.map((p, i) => pushVerdict(p, facts[i]));
  const results: PairResult[] = pairs.map((p, i) => {
    const v = verdicts[i];
    const detail = fetchError && v.detail.startsWith("couldn't fetch") ? `${v.detail}: ${fetchError}` : v.detail;
    return { ...p, status: v.action === "push" ? "failed" : v.action, detail };
  });
  const toPush = pairs.flatMap((p, i) => (verdicts[i].action === "push" ? [{ i, remote: p.remote, sha: facts[i].local! }] : []));
  if (!toPush.length) return { results, gitOutput: "", origin, unreachable: false };

  const push = await git(cwd, ["push", "origin", ...toPush.map((x) => `${x.sha}:refs/heads/${x.remote}`)], PUSH_MS);
  const gitOutput = [push.stdout, push.stderr].map((s) => s.trim()).filter(Boolean).join("\n");
  const after = await originHeads(cwd, toPush.map((x) => x.remote));
  for (const x of toPush) {
    const line = refLine(gitOutput, x.remote) ?? gitReason(gitOutput);
    const now = "refs" in after ? after.refs.get(`refs/heads/${x.remote}`) ?? null : undefined;
    const ok = now === undefined ? push.code === 0 : now === x.sha;
    results[x.i] = ok
      ? { ...results[x.i], status: "pushed", detail: verdicts[x.i].detail }
      : {
          ...results[x.i],
          status: "failed",
          detail: push.code === 0 && now !== undefined
            ? `origin/${x.remote} is at ${now ? short(now) : "nothing"} after the push, not ${short(x.sha)}: rerun to re-check`
            : line || `git push exited with ${push.code}`,
        };
  }
  return { results, gitOutput, origin, unreachable: false };
}

// ---------- the tool ----------
export function pushTools(taskId: string) {
  return [
    tool("push_branches",
      "Push local branches to their branches on origin (e.g. a fixed PR stack), fast-forward only and never forced. Reports " +
      "each pair as pushed, already up to date, skipped (why) or failed (why). Rerun it with the same pairs after an " +
      "interruption (e.g. a server restart): it re-checks origin and pushes only what is missing. Never to main or master. " +
      "Call it only when you have the go to push; it asks for the same approval a git push would. Only on the Dull server's computer.",
      {
        pairs: z.array(z.object({
          local: z.string().describe("A local branch name"),
          remote: z.string().describe("Its branch on origin (the PR's head branch), without origin/"),
        })).describe(`1 to ${MAX_PAIRS} pairs, each remote branch once`),
      },
      async (a, extra) => {
        const t = db.tasks.find((x) => x.id === taskId);
        if (!t) return failed("This task is gone. Nothing was pushed.");
        if (taskMachine(t) !== LOCAL_MACHINE)
          return failed("push_branches runs only on the Dull server's computer, and this task works on a paired machine: push with git there. Nothing was pushed.");
        const pairs = (a.pairs ?? []).map((p) => ({ local: p.local.trim(), remote: p.remote.trim() }));
        const bad = pairsError(pairs);
        if (bad) return failed(`${bad} Nothing was pushed.`);
        let cwd: string;
        try { cwd = workFolder(t); } catch (e: any) { return failed(`${e?.message ?? e} Nothing was pushed.`); }
        const folder = await originUrl(cwd);
        if ("error" in folder) return failed(`${folder.error} Nothing was pushed.`);
        if (coordinatorMode(taskId) !== "bypassPermissions") {
          const signal = (extra as { signal?: AbortSignal } | undefined)?.signal ?? new AbortController().signal;
          const asked = await ownerApproval(taskId)("mcp__dull__push_branches", { pairs },
            { signal, toolUseID: newId("toolu"), requestId: newId("rq"), title: "Claude wants to push branches" });
          if (asked?.behavior !== "allow") return failed(`Not approved: nothing was pushed. ${asked?.message ?? ""}`.trim());
        }
        const out = await pushBranches(cwd, pairs, folder.url);
        const row = pushedEvent(out);
        if (row) addEvent(taskId, { kind: "system", ...row });
        return out.unreachable ? failed(`${resultText(out)}\nNothing was pushed.`) : reply(resultText(out));
      },
      { alwaysLoad: true }), // never deferred: a coordinator that can't see it pushes branch by branch by hand
  ];
}

// Safe at import: agent.ts never imports this module.
addCoordinatorTools((taskId) => pushTools(taskId));
