// The e2e suite: the real server, the real Claude Code CLI and real tools, against a fake model (test/e2e/fakeModel.ts)
// that answers every agent, so it costs no tokens and reaches no real model. The groups in test/e2e/cases.ts run in
// parallel, one child process each, with their own server, temp folders and fake model.
// Run: bun run test:e2e (repo root or server/). E2E_ONLY=<text>: only the cases whose name holds it. E2E_VERBOSE=1: every
// server log line. E2E_JOBS=<n>: at most n groups at once (default: all).
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import readline from "node:readline";
import { killAll, REPO, spawnTracked } from "./e2e/harness.ts";

interface CaseResult { group: string; name: string; ok: boolean; info: string; ms: number; requests: number }
interface GroupResult { group: string; ms: number; requests: number; kept: { data: string; project: string } | null }

/**
 * The real repo's git worktrees and worktree-* branches. The built-in Dull project's folder is the repo, so a Dull task given
 * its own worktree (queue.ts dullCheckoutHolder) makes one there: the run must leave them as it found them.
 */
function repoTrees(): string[] {
  const git = (...args: string[]) => spawnSync("git", ["-C", REPO, ...args], { encoding: "utf8" }).stdout ?? "";
  return [
    ...git("worktree", "list", "--porcelain").split(/\r?\n/).filter((l) => l.startsWith("worktree ")).map((l) => l.slice(9)),
    ...git("branch", "--list", "worktree-*", "--format=%(refname:short)").split(/\r?\n/).filter(Boolean).map((b) => `branch ${b}`),
  ];
}

/** The cases: e2e/cases.ts, then each extension's own groups (e2e/extensions/<id>/cases.ts registers them with addGroup). */
async function loadCases() {
  const core = await import("./e2e/cases.ts");
  const dir = path.join(import.meta.dirname, "e2e", "extensions");
  for (const d of fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }) : []) {
    const file = path.join(dir, d.name, "cases.ts");
    if (d.isDirectory() && fs.existsSync(file)) await import(pathToFileURL(file).href);
  }
  return core;
}

async function runAll() {
  const { cases } = await loadCases();
  const only = process.env.E2E_ONLY;
  const groups = [...new Set(cases.filter((k) => !only || k.name.includes(only)).map((k) => k.group))];
  const t0 = Date.now();
  const trees = new Set(repoTrees());
  const results: CaseResult[] = [];
  const done: GroupResult[] = [];
  const logs = new Map<string, string[]>();
  const verbose = process.env.E2E_VERBOSE === "1";
  // The groups, each with its whole tree, on every way out; SIGTERM lets a POSIX group take its servers along.
  process.on("exit", () => killAll("SIGTERM"));
  for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, () => process.exit(1));
  const stopAll = (why: string) => {
    console.log(`\nSTOPPED: ${why}`);
    killAll("SIGTERM");
    setTimeout(() => process.exit(1), 2000).unref();
  };
  // E2E_JOBS=<n>: at most n groups at once (a busy computer times out under all of them); unset = every group at once
  const jobs = Math.min(groups.length, Math.max(1, Math.floor(Number(process.env.E2E_JOBS)) || groups.length));
  console.log(`e2e (fake model): ${groups.length} groups, ${jobs} at a time: ${groups.join(", ")}`);
  const runGroup = (g: string) => new Promise<void>((resolve) => {
    const p = spawnTracked(process.execPath, [path.join(import.meta.dirname, "e2e.ts")], { env: { ...process.env, E2E_GROUP: g } });
    logs.set(g, []);
    const keep = (line: string) => { const l = logs.get(g)!; l.push(line); if (l.length > 40) l.shift(); if (verbose) console.log(`  [${g}] ${line}`); };
    readline.createInterface({ input: p.stdout! }).on("line", (line) => {
      if (line.startsWith("E2E-CASE ")) {
        const r = JSON.parse(line.slice(9)) as CaseResult;
        results.push(r);
        console.log(`${r.ok ? "PASS" : "FAIL"} [${g}] ${r.name} (${(r.ms / 1000).toFixed(1)}s, ${r.requests} requests)\n    ${r.info}`);
      } else if (line.startsWith("E2E-GROUP ")) done.push(JSON.parse(line.slice(10)));
      else if (line.startsWith("E2E-VIOLATION ")) stopAll(`[${g}] ${line.slice(14)}`);
      else keep(line);
    });
    readline.createInterface({ input: p.stderr! }).on("line", keep);
    p.on("exit", (code) => {
      if (code !== 0 && !done.some((d) => d.group === g)) console.log(`[${g}] exited with ${code}:\n${logs.get(g)!.slice(-15).map((l) => `    ${l}`).join("\n")}`);
      resolve();
    });
  });
  let next = 0;
  await Promise.all(Array.from({ length: jobs }, async () => {
    while (next < groups.length) await runGroup(groups[next++]);
  }));
  const pass = results.filter((r) => r.ok).length;
  const expected = cases.filter((k) => groups.includes(k.group) && (!only || k.name.includes(only) || (k.group === "core" && cases.filter((x) => x.group === "core").indexOf(k) < 2))).length;
  for (const g of groups) {
    if (!results.some((r) => r.group === g && !r.ok)) continue;
    const kept = done.find((d) => d.group === g)?.kept;
    if (kept) console.log(`\n[${g}] kept: data ${kept.data}, project ${kept.project}`);
    if (!verbose) console.log(`[${g}] last log lines:\n${logs.get(g)!.slice(-15).map((l) => `    ${l}`).join("\n")}`);
  }
  const slowest = [...done].sort((a, b) => b.ms - a.ms)[0];
  const requests = done.reduce((a, d) => a + d.requests, 0);
  // Reported, not removed: a tree may hold a node_modules junction (git worktree remove would empty the real one through it).
  const left = repoTrees().filter((x) => !trees.has(x));
  if (left.length) console.log(`\nREAL REPO: ${left.join(", ")} appeared in ${REPO} during the run (an e2e task's worktree, or another session's). Unlink any junction in a tree before git worktree remove.`);
  console.log(`\n${pass}/${expected} passed in ${((Date.now() - t0) / 1000).toFixed(1)}s · ${requests} fake-model requests · slowest group ${slowest?.group} ${((slowest?.ms ?? 0) / 1000).toFixed(1)}s`);
  process.exit(pass === expected && results.length === expected && !left.length ? 0 : 1);
}

if (process.env.E2E_GROUP) await (await loadCases()).runGroup(process.env.E2E_GROUP);
else await runAll();
