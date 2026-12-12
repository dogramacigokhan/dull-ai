// Leftover worktrees (d-0109): the listing's parser, the sorting per task and per machine, the texts, then the real
// scripts through runProbe on this PC against temp repos (a bare origin, no real repo touched).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { afterAll, describe, expect, it } from "vitest";
import { LOCAL_MACHINE } from "../../shared/runner.ts";
import { runProbe } from "../src/probe.ts";
import { gitBash } from "../src/scripts.ts";
import {
  agentIdOf, cleanedRow, cleanTargets, leftoverNudge, linkedTreesHere, listScript, parseList, parseRemoved, removeScript, sortBranches, sweepItems, taskLeftovers,
  type AgentRef, type SortInput, type TaskRef, type Tree,
} from "../src/worktreeSweep.ts";

const MAIN = "D:/Projects/App";
const HOUR = 60 * 60_000;
const NOW = Date.parse("2026-12-03T12:00:00Z");

const tree = (rel: string, o: Partial<Tree> = {}): Tree => ({
  path: rel ? `${MAIN}/${rel}` : MAIN, head: "abc", branch: rel ? `worktree-${path.basename(rel)}` : "main",
  locked: false, prunable: false, unique: 0, created: NOW - 2 * 24 * HOUR, dirty: 0, ...o,
});
const task = (id: string, num: number, startedAt: string | null, finishedAt: string | null = null, active = false): TaskRef =>
  ({ id, num, startedAt, finishedAt, active });
const input = (trees: Tree[], o: Partial<SortInput> = {}): SortInput => ({
  trees: [tree(""), ...trees], protectedPaths: [MAIN], agents: new Map<string, AgentRef>(), tasks: [], now: NOW, ...o,
});

describe("parseList", () => {
  it("reads the main tree first, detached, locked, prunable, created and dirty", () => {
    const out = [
      "common\tD:/Projects/App/.git",
      "tree\tabc\tmain\t0\t0\t\t\t\tD:/Projects/App",
      "tree\tdef\tworktree-agent-a1\t0\t0\t0\t1764763200\t2\tD:/Projects/App/.claude/worktrees/agent-a1",
      "tree\t123\t\t1\t0\t3\t1764763200\t0\tD:/Projects/App/.claude/worktrees/x y",
      "tree\t456\tgone\t0\t1\t\t\t\tD:/Projects/App/.claude/worktrees/gone",
      "trees-end",
      "branch\t0\t0\tworktree-agent-old",
      "end",
    ].join("\r\n");
    const l = parseList(out);
    expect(l).toMatchObject({ repo: true, common: "D:/Projects/App/.git", cut: false, branches: [{ name: "worktree-agent-old", unique: 0, checkedOut: false }] });
    if (!l?.repo) throw new Error("no listing");
    expect(l.trees.map((t) => t.path)).toEqual([MAIN, `${MAIN}/.claude/worktrees/agent-a1`, `${MAIN}/.claude/worktrees/x y`, `${MAIN}/.claude/worktrees/gone`]);
    expect(l.trees[0]).toMatchObject({ branch: "main", unique: null, created: null, dirty: null });
    expect(l.trees[1]).toMatchObject({ branch: "worktree-agent-a1", unique: 0, created: 1764763200_000, dirty: 2 });
    expect(l.trees[2]).toMatchObject({ branch: null, locked: true, unique: 3 });
    expect(l.trees[3]).toMatchObject({ prunable: true, created: null });
  });
  it("not a repo; cut off before the trees ended; branches cut off", () => {
    expect(parseList("norepo\nend\n")).toEqual({ repo: false });
    expect(parseList("common\tx\ntree\ta\tmain\t0\t0\t\t\t\t/r\n")).toBeNull();
    expect(parseList("common\tx\ntree\ta\tmain\t0\t0\t\t\t\t/r\ntrees-end\nbranch\t0\t0\tb\n")).toMatchObject({ cut: true });
  });
});

describe("agentIdOf", () => {
  it("only Claude Code's isolated sub-agent trees", () => {
    expect(agentIdOf("D:/Projects/App/.claude/worktrees/agent-a36c64264b8e0635c")).toBe("a36c64264b8e0635c");
    expect(agentIdOf("D:\\Projects\\App\\.claude\\worktrees\\agent-a1\\")).toBe("a1");
    expect(agentIdOf("/Users/me/app/.claude/worktrees/d-0042-fix")).toBeNull();
    expect(agentIdOf("/Users/me/agent-a1")).toBeNull();
  });
});

describe("taskLeftovers", () => {
  const agents = new Map<string, AgentRef>([
    ["a1", { taskId: "t1", running: false }],
    ["a2", { taskId: "t1", running: true }],
    ["a3", { taskId: "t2", running: false }],
  ]);
  const t1 = task("t1", 1, new Date(NOW - 3 * HOUR).toISOString());

  it("its finished sub-agents' trees; never a running one's, another task's, an unknown id or a protected tree", () => {
    const trees = [
      tree(".claude/worktrees/agent-a1"), tree(".claude/worktrees/agent-a2"), tree(".claude/worktrees/agent-a3"),
      tree(".claude/worktrees/agent-zz"), tree(".claude/worktrees/d-0001-own", { created: NOW - HOUR }),
    ];
    const got = taskLeftovers(input(trees, { agents, tasks: [t1], protectedPaths: [MAIN, `${MAIN}\\.claude\\worktrees\\d-0001-own`] }), "t1");
    expect(got).toEqual([{ tree: trees[0], kind: "agent" }]);
  });
  it("a tree made while it ran, unless another task of its group ran then too", () => {
    const made = tree("../app-feature", { created: NOW - HOUR });
    const old = tree(".claude/worktrees/older", { created: NOW - 5 * HOUR });
    expect(taskLeftovers(input([made, old], { tasks: [t1] }), "t1")).toEqual([{ tree: made, kind: "made" }]);
    const other = task("t9", 9, new Date(NOW - 2 * HOUR).toISOString(), new Date(NOW - 30 * 60_000).toISOString());
    expect(taskLeftovers(input([made], { tasks: [t1, other] }), "t1")).toEqual([]);
    const before = task("t8", 8, new Date(NOW - 9 * HOUR).toISOString(), new Date(NOW - 8 * HOUR).toISOString());
    expect(taskLeftovers(input([made], { tasks: [t1, before] }), "t1")).toEqual([{ tree: made, kind: "made" }]);
  });
  it("clean_worktrees' targets: its finished sub-agents' trees and named trees it made; another task's tree is refused", () => {
    const t2 = task("t2", 2, new Date(NOW - 10 * HOUR).toISOString(), new Date(NOW - 9 * HOUR).toISOString());
    const trees = [
      tree(".claude/worktrees/agent-a1"), tree(".claude/worktrees/agent-a2"), tree(".claude/worktrees/agent-a3"),
      tree(".claude/worktrees/mine", { created: NOW - HOUR }), tree(".claude/worktrees/theirs", { created: NOW - 9.5 * HOUR }),
    ];
    const got = cleanTargets(input(trees, { agents, tasks: [t1, t2] }), "t1",
      ["./.claude/worktrees/mine", ".claude/worktrees/agent-a3", `${MAIN}/.claude/worktrees/theirs`, ".claude/worktrees/agent-a2", " ", "../nope", MAIN]);
    expect(got.targets.map((t) => path.basename(t.path))).toEqual(["agent-a1", "mine"]);
    expect(got.refused).toEqual([
      ".claude/worktrees/agent-a3: another task's sub-agent tree",
      `${MAIN}/.claude/worktrees/theirs: not this task's (only its finished sub-agents' trees and trees made while no other task of this project ran): ` +
        "leave it and name it in your report; never remove it with raw git",
      ".claude/worktrees/agent-a2: its sub-agent still runs",
      "../nope: not a worktree of this repo (git worktree list)",
      `${MAIN}: the main checkout`,
    ]);
  });
});

describe("sweepItems", () => {
  const agents = new Map<string, AgentRef>([["a1", { taskId: "t1", running: false }], ["a2", { taskId: "t2", running: true }], ["a3", { taskId: "t3", running: false }]]);
  const tasks = [task("t1", 1, "2026-12-01T00:00:00Z", "2026-12-01T01:00:00Z"), task("t2", 2, "2026-12-03T10:00:00Z", null, true), task("t3", 3, "2026-12-03T10:00:00Z", null, true)];
  const sort = (trees: Tree[]) => sweepItems(input(trees, { agents, tasks })).map((x) => [path.basename(x.tree.path), x.action, x.why.join(", ")]);

  it("removes only clean, merged trees in .claude/worktrees whose task is not running; lists the rest with why", () => {
    expect(sort([
      tree(".claude/worktrees/agent-a1", { created: NOW - HOUR }),
      tree(".claude/worktrees/agent-a2"),
      tree(".claude/worktrees/agent-a3"),
      tree("../outside"),
      tree(".claude/worktrees/new", { created: NOW - HOUR }),
      tree(".claude/worktrees/old"),
      tree(".claude/worktrees/dirty", { dirty: 3, unique: 1 }),
      tree(".claude/worktrees/locked", { locked: true }),
      tree(".claude/worktrees/gone", { prunable: true }),
      tree(".claude/worktrees/nested/deeper"),
    ])).toEqual([
      ["agent-a1", "remove", ""],
      ["agent-a2", "keep", "its sub-agent still runs (d-0002)"],
      ["agent-a3", "keep", "belongs to running task d-0003"],
      ["outside", "keep", "outside .claude/worktrees"],
      ["new", "keep", "made in the last 24 h, no known owner"],
      ["old", "remove", ""],
      ["dirty", "keep", "3 uncommitted files, 1 commit on no other branch or remote"],
      ["locked", "keep", "locked"],
      ["gone", "prune", "its folder is gone"],
      ["deeper", "keep", "outside .claude/worktrees"],
    ]);
  });
  it("keeps a tree with no known owner made while a task that isn't finished ran", () => {
    const long = task("t4", 4, "2026-11-30T00:00:00Z");
    expect(sweepItems(input([tree(".claude/worktrees/d-0004-x")], { tasks: [long] })).map((x) => x.why.join(", ")))
      .toEqual(["made while d-0004 ran, which isn't finished"]);
  });
  it("branches: a running sub-agent's or one whose agent tree is still there is not stale; base branches aren't listed", () => {
    const b = (name: string) => ({ name, unique: 0, checkedOut: false });
    const got = sortBranches(
      [b("worktree-agent-a1"), b("worktree-agent-a2"), b("worktree-agent-a5"), b("worktree-agent-old"), b("main"), b("master"), b("feature/x"), { ...b("busy"), checkedOut: true }],
      [tree(""), tree(".claude/worktrees/agent-a5", { branch: "perf/x" })],
      new Map<string, AgentRef>([["a1", { taskId: "t1", running: false }], ["a2", { taskId: "t2", running: true }]]),
    );
    expect(got).toEqual({ stale: ["worktree-agent-a1", "worktree-agent-old"], merged: ["feature/x"] });
  });
  it("leaves the main tree and protected trees out", () => {
    expect(sweepItems(input([tree(".claude/worktrees/task-tree")], { protectedPaths: [MAIN, `${MAIN}/.claude/worktrees/task-tree/apps/web`] }))).toEqual([]);
  });
});

describe("texts", () => {
  it("the nudge: path, branch, merged or not, then the rule; nothing when there is none", () => {
    expect(leftoverNudge([], MAIN)).toBe("");
    const text = leftoverNudge([
      { tree: tree(".claude/worktrees/agent-a1"), kind: "agent" },
      { tree: tree("", { path: "D:/Projects/side", branch: "feature/x", unique: 2 }), kind: "made" },
    ], MAIN);
    expect(text).toContain("- .claude/worktrees/agent-a1 (worktree-agent-a1, finished sub-agent): merged");
    expect(text).toContain("- D:/Projects/side (feature/x, made while this task ran: clean it only if you made it): 2 commits not merged");
    expect(text).toContain("mcp__dull__clean_worktrees");
  });
  it("the feed row", () => {
    expect(cleanedRow([], MAIN)).toBe("");
    expect(cleanedRow([
      { path: `${MAIN}/.claude/worktrees/agent-a1`, state: "removed", why: "", branch: { name: "worktree-agent-a1", state: "deleted", why: "" } },
      { path: `${MAIN}/.claude/worktrees/agent-a2`, state: "kept", why: "3 uncommitted files" },
    ], MAIN)).toBe("Worktrees: removed .claude/worktrees/agent-a1, branch worktree-agent-a1 deleted; kept .claude/worktrees/agent-a2: 3 uncommitted files");
  });
  it("parseRemoved", () => {
    expect(parseRemoved("result\tkept\tunique\t2\tD:/r/.claude/worktrees/x\n")).toEqual({ path: "D:/r/.claude/worktrees/x", state: "kept", why: "2 commits on no other branch or remote" });
    expect(parseRemoved("result\tremoved\t\t\t/r/w\nbranch\tkept\tunique\t1\tworktree-w\n"))
      .toEqual({ path: "/r/w", state: "removed", why: "", branch: { name: "worktree-w", state: "kept", why: "1 commit not merged" } });
    expect(parseRemoved("bash: git: command not found")).toBeNull();
  });
});

// ---------- real git through runProbe ----------
describe.skipIf(!gitBash())("the scripts on this PC", () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "dull-sweep-")));
  fs.writeFileSync(path.join(root, "gitconfig"), "");
  Object.assign(process.env, {
    GIT_CONFIG_GLOBAL: path.join(root, "gitconfig"), GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "Dull test", GIT_AUTHOR_EMAIL: "test@example.invalid", GIT_COMMITTER_NAME: "Dull test", GIT_COMMITTER_EMAIL: "test@example.invalid",
  });
  afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

  const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, ...args], { stdio: ["ignore", "pipe", "pipe"] }).toString().trim();
  const commit = (cwd: string, file: string) => {
    fs.writeFileSync(path.join(cwd, file), file);
    git(cwd, "add", "-A");
    git(cwd, "commit", "-qm", file);
  };
  const origin = path.join(root, "origin.git");
  const main = path.join(root, "app");
  git(root, "init", "-q", "--bare", "-b", "main", origin);
  git(root, "clone", "-q", origin, main);
  commit(main, "README.md");
  git(main, "push", "-q", "origin", "HEAD:main");
  const wt = (name: string) => {
    const p = path.join(main, ".claude", "worktrees", name);
    git(main, "worktree", "add", "-q", "-b", `worktree-${name}`, p);
    return p;
  };
  const list = async () => {
    const r = await runProbe(LOCAL_MACHINE, main, listScript({ dirty: true, branches: true }), 60);
    const l = parseList(r.output);
    if (!l?.repo) throw new Error(`no listing: ${r.output}`);
    return l;
  };
  const remove = async (t: Tree) => parseRemoved((await runProbe(LOCAL_MACHINE, main, removeScript(t), 60)).output);
  const find = (trees: Tree[], name: string) => trees.find((t) => t.path.endsWith(`/${name}`))!;

  it("removes a merged tree with a node_modules link out of it: its target keeps its files; the branch goes", async () => {
    const merged = wt("agent-a0123456789abcdef");
    commit(merged, "feature.txt");
    git(main, "merge", "-q", "--ff-only", "worktree-agent-a0123456789abcdef");
    const shared = path.join(root, "shared-node_modules");
    fs.mkdirSync(shared);
    fs.writeFileSync(path.join(shared, "keep.txt"), "keep");
    fs.symlinkSync(shared, path.join(merged, "node_modules"), process.platform === "win32" ? "junction" : "dir");
    const dirty = wt("dirty");
    fs.writeFileSync(path.join(dirty, "notes.txt"), "work");
    const ahead = wt("ahead");
    commit(ahead, "unmerged.txt");
    const gone = wt("gone");
    fs.rmSync(gone, { recursive: true, force: true });
    // its folder now holds another checkout (a reused path): never removed
    const swapped = wt("swapped");
    fs.rmSync(swapped, { recursive: true, force: true });
    git(root, "clone", "-q", origin, swapped);

    const l = await list();
    expect(l.trees[0].path.toLowerCase()).toBe(main.split(path.sep).join("/").toLowerCase());
    const m = find(l.trees, "agent-a0123456789abcdef");
    expect(m).toMatchObject({ branch: "worktree-agent-a0123456789abcdef", unique: 0, dirty: 0, prunable: false });
    expect(Math.abs(m.created! - Date.now())).toBeLessThan(10 * 60_000);
    expect(find(l.trees, "dirty")).toMatchObject({ dirty: 1, unique: 0 });
    expect(find(l.trees, "ahead")).toMatchObject({ dirty: 0, unique: 1 });
    expect(find(l.trees, "gone")).toMatchObject({ prunable: true });

    expect(await remove(m)).toMatchObject({ state: "removed", branch: { name: "worktree-agent-a0123456789abcdef", state: "deleted" } });
    expect(fs.existsSync(merged)).toBe(false);
    expect(fs.readFileSync(path.join(shared, "keep.txt"), "utf8")).toBe("keep");
    expect(git(main, "branch", "--list", "worktree-agent-a0123456789abcdef")).toBe("");
    // only its own git entry went (no repo-wide prune): the gone one is still listed
    expect(find((await list()).trees, "gone")).toMatchObject({ prunable: true });

    expect(await remove(find(l.trees, "swapped"))).toMatchObject({ state: "kept", why: "its .git isn't a worktree link" });
    expect(fs.existsSync(path.join(swapped, "README.md"))).toBe(true);
    expect(await remove(find(l.trees, "dirty"))).toMatchObject({ state: "kept", why: "1 uncommitted file" });
    expect(await remove(find(l.trees, "ahead"))).toMatchObject({ state: "kept", why: "1 commit on no other branch or remote" });
    expect(fs.existsSync(ahead) && fs.existsSync(dirty)).toBe(true);
    expect(git(main, "branch", "--list", "worktree-ahead")).not.toBe("");
    expect(await remove(find(l.trees, "gone"))).toMatchObject({ state: "pruned", branch: { name: "worktree-gone", state: "deleted" } });
    expect(await remove(l.trees[0])).toMatchObject({ state: "kept", why: "the main checkout" });

    const after = await list();
    expect(after.trees.map((t) => path.basename(t.path)).sort()).toEqual(["ahead", "app", "dirty", "swapped"]);
    // the no-spawn pre-check: a repo with linked trees, a folder inside one, a repo without, no repo
    fs.mkdirSync(path.join(ahead, "sub"));
    const plain = path.join(root, "plain");
    git(root, "init", "-q", plain);
    expect([linkedTreesHere(main), linkedTreesHere(path.join(ahead, "sub")), linkedTreesHere(plain), linkedTreesHere(root)]).toEqual([true, true, false, false]);
  }, 60_000);

  it("not a repo", async () => {
    const r = await runProbe(LOCAL_MACHINE, root, listScript(), 30);
    expect(parseList(r.output)).toEqual({ repo: false });
  });

  it("reads git's list by NUL-separated fields: a path holding a line break fakes no record and is left out", async () => {
    // a stand-in git: Windows can't make such paths
    const fake = [
      "git() {",
      '  case "$*" in',
      "    *'worktree list --porcelain -z'*) printf 'worktree /r\\0HEAD a1\\0branch refs/heads/main\\0\\0" +
        "worktree /r/x\\nworktree /evil\\0HEAD b2\\0branch refs/heads/x\\0\\0worktree /r/y\\rtree\\0HEAD c3\\0detached\\0\\0" +
        "worktree /r/ok\\0HEAD d4\\0branch refs/heads/ok\\0locked\\0\\0' ;;",
      "    *'--git-common-dir'*) echo /r/.git ;;",
      "    *) return 1 ;;",
      "  esac",
      "}",
    ].join("\n");
    const l = parseList((await runProbe(LOCAL_MACHINE, root, `${fake}\n${listScript()}`, 30)).output);
    if (!l?.repo) throw new Error("no listing");
    expect(l.trees.map((t) => [t.path, t.head, t.branch, t.locked])).toEqual([["/r", "a1", "main", false], ["/r/ok", "d4", "ok", true]]);
  });
});
