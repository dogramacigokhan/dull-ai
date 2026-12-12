// push_branches (pushBranches.ts): the pair checks, verdicts and texts, and pushBranches against real temp repos (a bare
// origin, a clone that pushes, a second clone that moves origin behind its back). No network.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { NO_GIT_CONFIG } from "./gitEnv.ts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  MAX_PAIRS, type Facts, type Pair, type PairResult, type PushOutcome,
  gitReason, pairsError, parseLsRemote, pushBranches, pushedEvent, pushVerdict, refLine, resultText,
} from "../src/pushBranches.ts";

const p = (local: string, remote = local): Pair => ({ local, remote });
const s7 = (sha: string) => sha.slice(0, 7);

describe("pairsError", () => {
  it("accepts plain pairs, a local main, and one local pushed to two branches", () => {
    expect(pairsError([p("feature/a"), p("wt-1", "pr/b_2.x"), p("main", "pr/c"), p("main", "pr/d")])).toBeNull();
    expect(pairsError(Array.from({ length: MAX_PAIRS }, (_, i) => p(`b${i}`)))).toBeNull();
  });
  it("refuses 0 or too many pairs, bad names, main or master, origin/ or refs/, and a remote branch twice", () => {
    expect(pairsError([])).toBe(`Give 1 to ${MAX_PAIRS} pairs (got 0).`);
    expect(pairsError(Array.from({ length: MAX_PAIRS + 1 }, (_, i) => p(`b${i}`)))).toBe(`Give 1 to ${MAX_PAIRS} pairs (got ${MAX_PAIRS + 1}).`);
    for (const bad of ["", "a b", "-f", "a..b", "x/", "a:b", "+x", "x~1"]) {
      expect(pairsError([p("ok", bad)])).toMatch(/isn't a plain branch name/);
      expect(pairsError([p(bad, "ok")])).toMatch(/isn't a plain branch name/);
    }
    for (const main of ["main", "master", "Main", "MASTER"]) expect(pairsError([p("x", main)])).toBe("Pushes to main or master go through PRs.");
    expect(pairsError([p("x", "origin/x")])).toMatch(/without origin\/ or refs\//);
    expect(pairsError([p("x", "refs/heads/x")])).toMatch(/without origin\/ or refs\//);
    expect(pairsError([p("a", "pr/x"), p("b", "pr/x")])).toBe("origin/pr/x appears twice: give each remote branch once.");
  });
});

describe("pushVerdict", () => {
  const L = "a".repeat(40), O = "b".repeat(40);
  const facts = (over: Partial<Facts>): Facts => ({ local: L, origin: O, fetched: true, counts: null, ...over });
  it("what the git cases don't reach: origin not fetched, not compared; 1 commit is singular", () => {
    expect(pushVerdict(p("x", "pr/x"), facts({ fetched: false }))).toEqual({ action: "skipped", detail: "couldn't fetch origin/pr/x" });
    expect(pushVerdict(p("x", "pr/x"), facts({}))).toEqual({ action: "skipped", detail: "couldn't compare x with origin/pr/x" });
    expect(pushVerdict(p("x"), facts({ counts: { behind: 0, ahead: 1 } }))).toEqual({ action: "push", detail: "fast-forward bbbbbbb..aaaaaaa (1 commit)" });
  });
});

describe("git output", () => {
  it("ls-remote refs, a push's line for exactly one branch, and git's reason without the access-rights block", () => {
    const c = "c".repeat(40), d = "d".repeat(64);
    expect(parseLsRemote(`${c}\trefs/heads/pr/x\nwarning: junk\n${d}\trefs/heads/y\n`)).toEqual(new Map([["refs/heads/pr/x", c], ["refs/heads/y", d]]));
    const out = ["To github.com:o/r.git", " * [new branch]      abc -> pr/xy", " ! [remote rejected] def -> pr/x (hook declined)", "   1..2  ghi -> refs/heads/z"].join("\n");
    expect(refLine(out, "pr/x")).toBe("! [remote rejected] def -> pr/x (hook declined)");
    expect(refLine(out, "z")).toBe("1..2  ghi -> refs/heads/z");
    expect(refLine(out, "pr")).toBeNull();
    expect(gitReason("fatal: 'x' does not appear to be a git repository\nfatal: Could not read from remote repository.\n\n" +
      "Please make sure you have the correct access rights\nand the repository exists.\n"))
      .toBe("fatal: 'x' does not appear to be a git repository fatal: Could not read from remote repository.");
  });
});

describe("result text and log row", () => {
  const r = (local: string, remote: string, status: PairResult["status"], detail: string): PairResult => ({ local, remote, status, detail });
  const o: PushOutcome = {
    results: [
      r("feature/a", "feature/a", "pushed", "fast-forward 1a2b3c4..5d6e7f8 (2 commits)"),
      r("wt-b", "pr/b", "pushed", "new branch at 5d6e7f8"),
      r("feature/c", "feature/c", "up-to-date", "at 9a8b7c6"),
      r("feature/d", "feature/d", "skipped", "not a fast-forward: …"),
      r("feature/e", "feature/e", "failed", "! [remote rejected] … (hook declined)"),
    ],
    gitOutput: "To github.com:o/r.git\n   1a2b3c4..5d6e7f8  5d6e7f8 -> feature/a\n",
    origin: "git@github.com:o/r.git",
    unreachable: false,
  };
  it("a counts line, one line per pair, the rerun hint, then git's output", () => {
    expect(resultText(o).split("\n")).toEqual([
      "Pushed 2, already up to date 1, skipped 1, failed 1 (origin o/r).",
      "- feature/a → feature/a: pushed, fast-forward 1a2b3c4..5d6e7f8 (2 commits)",
      "- wt-b → pr/b: pushed, new branch at 5d6e7f8",
      "- feature/c → feature/c: already up to date at 9a8b7c6",
      "- feature/d → feature/d: skipped: not a fast-forward: …",
      "- feature/e → feature/e: failed: ! [remote rejected] … (hook declined)",
      "Interrupted (e.g. by a restart)? Rerun with the same pairs: it re-checks origin and pushes only what is missing.",
      "git push:",
      "To github.com:o/r.git",
      "   1a2b3c4..5d6e7f8  5d6e7f8 -> feature/a",
    ]);
  });
  it("no git block without output; a long output clipped to its end; a URL origin without its token; no origin", () => {
    const quiet = resultText({ ...o, gitOutput: "" });
    expect(quiet).not.toContain("git push:");
    expect(quiet.split("\n")).toHaveLength(7);
    const long = resultText({ ...o, gitOutput: `${"x".repeat(3000)}END` });
    expect(long.split("\n").at(-1)).toBe(`…${"x".repeat(1997)}END`);
    const url = resultText({ ...o, origin: "https://bot:s3cret@git.example.com/o/r.git" });
    expect(url).toContain("(origin https://git.example.com/o/r.git).");
    expect(url).not.toContain("s3cret");
    expect(resultText({ ...o, origin: null })).toContain("(origin missing).");
  });
  it("the log row: pushed and up-to-date branches with the GitHub repo; none when nothing is on origin", () => {
    expect(pushedEvent(o)).toEqual({
      text: "Pushed to o/r (fast-forward): feature/a → feature/a, wt-b → pr/b; already up to date: feature/c → feature/c",
      pushed: [{ repo: "o/r", branch: "feature/a" }, { repo: "o/r", branch: "pr/b" }, { repo: "o/r", branch: "feature/c" }],
    });
    expect(pushedEvent({ ...o, origin: "/srv/git/r.git", results: o.results.slice(2) }))
      .toEqual({ text: "Already up to date on /srv/git/r.git: feature/c → feature/c", pushed: [{ repo: null, branch: "feature/c" }] });
    expect(pushedEvent({ ...o, results: o.results.slice(3) })).toBeNull();
  });
});

describe("pushBranches (temp repos)", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dull-push-"));
  // pushBranches' git inherits process.env: keep this computer's git config (hooks, insteadOf, signing) out of it
  const saved = { GIT_CONFIG_GLOBAL: process.env.GIT_CONFIG_GLOBAL, GIT_CONFIG_NOSYSTEM: process.env.GIT_CONFIG_NOSYSTEM };
  beforeAll(() => {
    process.env.GIT_CONFIG_GLOBAL = NO_GIT_CONFIG;
    process.env.GIT_CONFIG_NOSYSTEM = "1";
  });
  afterAll(() => {
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const sh = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, env: process.env, stdio: ["ignore", "pipe", "pipe"] }).toString().trim();
  const identity = (repo: string) => { sh(repo, "config", "user.name", "t"); sh(repo, "config", "user.email", "t@example.com"); };
  let n = 0;
  /** A bare origin whose main has one commit (base), and a clone `a` that pushes to it. */
  const repos = () => {
    const root = path.join(dir, `r${++n}`), origin = path.join(root, "origin.git"), a = path.join(root, "a");
    fs.mkdirSync(root);
    sh(root, "-c", "init.defaultBranch=main", "init", "-q", "--bare", origin);
    sh(root, "-c", "init.defaultBranch=main", "init", "-q", a);
    identity(a);
    sh(a, "remote", "add", "origin", origin);
    sh(a, "commit", "-q", "--allow-empty", "-m", "base");
    sh(a, "push", "-q", "origin", "main");
    return { root, origin, a, base: sh(a, "rev-parse", "HEAD") };
  };
  /** A new commit on top of parent, without a checkout. */
  const commitOn = (repo: string, parent: string, msg: string) => sh(repo, "commit-tree", `${parent}^{tree}`, "-p", parent, "-m", msg);
  const branch = (repo: string, name: string, sha: string) => sh(repo, "branch", "-f", name, sha);
  const toOrigin = (repo: string, name: string, sha: string) => sh(repo, "push", "-q", "origin", `${sha}:refs/heads/${name}`);
  /** origin's branches → sha, by ls-remote on the bare repo. */
  const heads = (origin: string) => Object.fromEntries(sh(dir, "ls-remote", "--heads", origin).split("\n").filter(Boolean)
    .map((l) => { const [sha, ref] = l.split("\t"); return [ref.replace(/^refs\/heads\//, ""), sha]; }));
  const statuses = (o: PushOutcome) => o.results.map((r) => r.status);

  it("pushes a new branch and a fast-forward, finds one up to date, skips diverged, behind and missing ones, forces nothing", async () => {
    const { origin, a, base } = repos();
    const c1 = commitOn(a, base, "new");
    branch(a, "wt-new", c1);
    toOrigin(a, "ff", base);
    const f1 = commitOn(a, base, "ff 1"), f2 = commitOn(a, f1, "ff 2");
    branch(a, "ff", f2);
    toOrigin(a, "same", c1);
    branch(a, "same", c1);
    const theirs = commitOn(a, base, "theirs"), ours = commitOn(a, base, "ours");
    toOrigin(a, "div", theirs);
    branch(a, "div", ours);
    toOrigin(a, "behind", commitOn(a, base, "ahead"));
    branch(a, "behind", base);
    const before = heads(origin);

    const out = await pushBranches(a, [p("wt-new", "pr/new"), p("ff"), p("same"), p("div"), p("behind"), p("ghost", "pr/ghost")]);
    expect(out).toMatchObject({ origin, unreachable: false });
    expect(out.results.map((r) => [r.local, r.remote, r.status, r.detail])).toEqual([
      ["wt-new", "pr/new", "pushed", `new branch at ${s7(c1)}`],
      ["ff", "ff", "pushed", `fast-forward ${s7(base)}..${s7(f2)} (2 commits)`],
      ["same", "same", "up-to-date", `at ${s7(c1)}`],
      ["div", "div", "skipped", "not a fast-forward: origin/div has 1 commit div lacks; rebase or merge, then rerun. Nothing was forced."],
      ["behind", "behind", "skipped", "origin/behind is 1 commit ahead of behind and already has all of it"],
      ["ghost", "pr/ghost", "skipped", "no local branch ghost"],
    ]);
    expect(heads(origin)).toEqual({ ...before, "pr/new": c1, ff: f2 });
    expect(refLine(out.gitOutput, "pr/new")).not.toBeNull();
    expect(refLine(out.gitOutput, "div")).toBeNull();
  });

  it("a rerun after a push cut short finds what went up up to date and pushes the rest; a third call pushes nothing", async () => {
    const { origin, a, base } = repos();
    const names = ["s1", "s2", "s3", "s4"];
    const shas = names.map((b) => { const c = commitOn(a, base, b); branch(a, b, c); return c; });
    const pairs = names.map((b) => p(b, `pr/${b}`));
    toOrigin(a, "pr/s3", base); // an older PR branch: a fast-forward is due
    toOrigin(a, "pr/s1", shas[0]); // what the cut call's git push already got out
    expect(statuses(await pushBranches(a, [pairs[1]]))).toEqual(["pushed"]); // and an earlier call with a subset

    const second = await pushBranches(a, pairs);
    expect(statuses(second)).toEqual(["up-to-date", "up-to-date", "pushed", "pushed"]);
    expect(second.results[2].detail).toBe(`fast-forward ${s7(base)}..${s7(shas[2])} (1 commit)`);
    expect(names.map((b) => refLine(second.gitOutput, `pr/${b}`) !== null)).toEqual([false, false, true, true]);
    const pushed = { main: base, ...Object.fromEntries(names.map((b, i) => [`pr/${b}`, shas[i]])) };
    expect(heads(origin)).toEqual(pushed);

    const third = await pushBranches(a, pairs);
    expect(statuses(third)).toEqual(["up-to-date", "up-to-date", "up-to-date", "up-to-date"]);
    expect(third.gitOutput).toBe("");
    expect(heads(origin)).toEqual(pushed);
    expect(pushedEvent(third)).toEqual({
      text: `Already up to date on ${origin}: s1 → pr/s1, s2 → pr/s2, s3 → pr/s3, s4 → pr/s4`,
      pushed: names.map((b) => ({ repo: null, branch: `pr/${b}` })),
    });
  });

  it("a ref origin's hook rejects fails with git's line for it; the others in the same push go up", async () => {
    const { origin, a, base } = repos();
    const hook = path.join(origin, "hooks", "update");
    fs.mkdirSync(path.dirname(hook), { recursive: true });
    fs.writeFileSync(hook, '#!/bin/sh\nif [ "$1" = refs/heads/pr/blocked ]; then echo "pr/blocked is frozen" >&2; exit 1; fi\nexit 0\n');
    fs.chmodSync(hook, 0o755);
    const c = commitOn(a, base, "x");
    branch(a, "x", c);

    const out = await pushBranches(a, [p("x", "pr/ok"), p("x", "pr/blocked")]);
    expect(statuses(out)).toEqual(["pushed", "failed"]);
    expect(out.results[1].detail).toMatch(/^! \[remote rejected\] .*-> pr\/blocked \(hook declined\)$/);
    expect(out.gitOutput).toContain("pr/blocked is frozen");
    expect(heads(origin)).toEqual({ main: base, "pr/ok": c });
  });

  it("fetches origin commits pushed from another clone before judging them", async () => {
    const { root, origin, a, base } = repos();
    const b = path.join(root, "b");
    sh(root, "clone", "-q", origin, b);
    identity(b);
    const theirs = commitOn(b, base, "theirs"), later = commitOn(b, base, "later");
    toOrigin(b, "div", theirs);
    toOrigin(b, "behind", later);
    branch(a, "div", commitOn(a, base, "ours"));
    branch(a, "behind", base);
    expect(() => sh(a, "cat-file", "-e", `${theirs}^{commit}`)).toThrow();

    const out = await pushBranches(a, [p("div"), p("behind")]);
    expect(out.results.map((r) => [r.status, r.detail])).toEqual([
      ["skipped", "not a fast-forward: origin/div has 1 commit div lacks; rebase or merge, then rerun. Nothing was forced."],
      ["skipped", "origin/behind is 1 commit ahead of behind and already has all of it"],
    ]);
    expect(out.gitOutput).toBe("");
    expect(heads(origin)).toEqual({ main: base, div: theirs, behind: later });
  });

  it("an unreachable origin fails the pairs it would check and pushes nothing; no work tree or no origin fails up front", async () => {
    const { origin, a, base } = repos();
    branch(a, "x", commitOn(a, base, "x"));
    const missing = path.join(dir, "no-such-origin.git");
    sh(a, "remote", "set-url", "origin", missing);

    const out = await pushBranches(a, [p("x", "pr/x"), p("ghost")]);
    expect(out).toMatchObject({ origin: missing, unreachable: true, gitOutput: "" });
    expect(statuses(out)).toEqual(["failed", "skipped"]);
    expect(out.results[0].detail).toMatch(/^couldn't reach origin: .*no-such-origin\.git/);
    expect(heads(origin)).toEqual({ main: base });

    const plain = fs.mkdtempSync(path.join(dir, "plain-"));
    expect(await pushBranches(plain, [p("x")])).toEqual({
      results: [{ local: "x", remote: "x", status: "failed", detail: `${plain} isn't a git work tree.` }], gitOutput: "", origin: null, unreachable: false,
    });
    sh(plain, "-c", "init.defaultBranch=main", "init", "-q");
    expect((await pushBranches(plain, [p("x")])).results[0].detail).toBe(`${plain} has no origin remote.`);
  });
});
