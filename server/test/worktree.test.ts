// Task worktrees (worktree.ts): the pure helpers, then real git in a temp folder (bare origin + clones, no real repo touched).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { afterAll, describe, expect, it } from "vitest";
import {
  createWorktree, folderInWorktree, gitToplevel, readWorktreeSettings, removeWorktree, resolveWorktreeSettings, settingsFiles, sparseCovers,
  uniqueName, worktreeName, worktreeRow, worktreeSafety, type CreateWorktreeOptions,
} from "../src/worktree.ts";

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "dull-worktree-")));
const claudeDir = path.join(root, "claude-home");
fs.writeFileSync(path.join(root, "gitconfig"), "");
Object.assign(process.env, {
  GIT_CONFIG_GLOBAL: path.join(root, "gitconfig"), GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "Dull test", GIT_AUTHOR_EMAIL: "test@example.invalid", GIT_COMMITTER_NAME: "Dull test", GIT_COMMITTER_EMAIL: "test@example.invalid",
});
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, ...args], { stdio: ["ignore", "pipe", "pipe"] }).toString().trim();
const write = (file: string, text: string) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};
const commit = (cwd: string, file: string) => {
  write(path.join(cwd, file), file);
  git(cwd, "add", "-A");
  git(cwd, "commit", "-qm", file);
};
/** Files on disk, minus git's own and Dull's worktrees. */
const files = (dir: string) =>
  (fs.readdirSync(dir, { recursive: true }) as string[])
    .map((f) => f.split(path.sep).join("/"))
    .filter((f) => f !== ".git" && !f.startsWith(".git/") && !f.startsWith(".claude/worktrees") && f !== ".claude/settings.local.json")
    .filter((f) => fs.statSync(path.join(dir, f)).isFile())
    .sort();
const configOf = (dir: string) => git(dir, "config", "--list").split("\n").filter((l) => !l.startsWith("extensions.worktreeconfig="));

const TREE = [".claude/settings.json", ".github/workflows/ci.yml", ".gitignore", "README.md", "backend/app.py", "frontend/apps/other/index.ts", "frontend/apps/web/package.json"];

let repos = 0;
/** A monorepo-like origin (bare), "seed" (another developer pushing to it) and "main" (the owner's clone, the task's repo). */
function repo(worktreeSettings?: object) {
  const dir = path.join(root, `repo${++repos}`);
  const seed = path.join(dir, "seed");
  const origin = path.join(dir, "origin.git");
  const main = path.join(dir, "main");
  fs.mkdirSync(seed, { recursive: true });
  git(seed, "init", "-q", "-b", "main");
  for (const f of TREE) write(path.join(seed, f), f.endsWith(".json") ? "{}" : f);
  write(path.join(seed, ".gitignore"), ".claude/settings.local.json\n.claude/worktrees/\nnode_modules/\n");
  git(seed, "add", "-A");
  git(seed, "commit", "-qm", "init");
  git(dir, "clone", "-q", "--bare", seed, origin);
  git(dir, "clone", "-q", origin, main);
  if (worktreeSettings) write(path.join(main, ".claude", "settings.local.json"), JSON.stringify({ worktree: worktreeSettings }));
  return { dir, seed, origin, main, web: path.join(main, "frontend", "apps", "web") };
}
const create = (folder: string, title: string, opts: CreateWorktreeOptions = {}) => createWorktree(folder, title, { claudeDir, ...opts });

describe("worktree names", () => {
  it("slugs the title, keeping ticket keys' case", () => {
    expect(worktreeName("PROJ-1234 Short name")).toBe("PROJ-1234-short-name");
    expect(worktreeName("Fix: Zoë's café — résumé!")).toBe("fix-zoes-cafe-resume");
    expect(worktreeName("  ...Hello   World...  ")).toBe("hello-world");
    expect(worktreeName("a..b__c--d")).toBe("a.b_c-d");
    expect(worktreeName("abc-1 is not a key")).toBe("abc-1-is-not-a-key");
    expect(worktreeName("release.lock")).toBe("release-lock");
  });

  it("stays within 40 characters, cut at a word when it can", () => {
    expect(worktreeName("Make the worktree checkbox follow the sparse checkout settings")).toBe("make-the-worktree-checkbox-follow-the");
    expect(worktreeName("x".repeat(60))).toBe("x".repeat(40));
  });

  it("falls back when the title slugs to nothing", () => {
    expect(worktreeName("🚀 ✨")).toBe("task");
    expect(worktreeName("!!!", "t_Ab3dEf9G")).toBe("t_ab3def9g");
  });

  it("suffixes a taken name, ignoring case", () => {
    expect(uniqueName("foo", [])).toBe("foo");
    expect(uniqueName("foo", ["FOO", "foo-2"])).toBe("foo-3");
  });
});

describe("worktree settings", () => {
  it("takes each key from the first source that defines it", () => {
    const local = { worktree: { sparsePaths: ["frontend/apps/web"] } };
    const shared = { worktree: { sparsePaths: ["backend"], baseRef: "head", symlinkDirectories: ["node_modules"] }, model: "opus" };
    expect(resolveWorktreeSettings([undefined, local, shared])).toEqual({
      sparsePaths: ["frontend/apps/web"], symlinkDirectories: ["node_modules"], baseRef: "head",
    });
  });

  it("ignores junk and cleans paths", () => {
    const junk = [
      "x", { worktree: [] }, { worktree: { sparsePaths: "a", baseRef: "sometimes", symlinkDirectories: [1, null] } },
      { worktree: { sparsePaths: ["./frontend/apps/web/", "/.github", "../up", "", 3, ".claude", ".claude"], baseRef: "fresh" } },
    ];
    expect(resolveWorktreeSettings(junk)).toEqual({ sparsePaths: ["frontend/apps/web", ".github", ".claude"], baseRef: "fresh" });
  });

  it("an explicit empty list stops the lookup (no sparse)", () => {
    expect(resolveWorktreeSettings([{ worktree: { sparsePaths: [] } }, { worktree: { sparsePaths: ["a"] } }])).toEqual({});
  });

  it("looks in the folder, then its git toplevel, then the user's Claude folder", () => {
    const top = path.join(root, "top");
    const sub = path.join(top, "sub");
    const at = (dir: string, file: string) => path.join(dir, ".claude", file);
    expect(settingsFiles(sub, top, claudeDir)).toEqual([
      at(sub, "settings.local.json"), at(sub, "settings.json"), at(top, "settings.local.json"), at(top, "settings.json"), path.join(claudeDir, "settings.json"),
    ]);
    expect(settingsFiles(top, top, claudeDir)).toHaveLength(3);
  });

  it("reads the files, skipping bad JSON", () => {
    const top = path.join(root, "settings-read");
    const sub = path.join(top, "sub");
    const home = path.join(top, "home");
    write(path.join(sub, ".claude", "settings.local.json"), "{ not json");
    write(path.join(sub, ".claude", "settings.json"), JSON.stringify({ worktree: { baseRef: "head" } }));
    write(path.join(top, ".claude", "settings.local.json"), JSON.stringify({ worktree: { sparsePaths: ["sub"], baseRef: "fresh" } }));
    write(path.join(home, "settings.json"), JSON.stringify({ worktree: { symlinkDirectories: ["node_modules"], sparsePaths: ["x"] } }));
    expect(readWorktreeSettings(sub, top, home)).toEqual({ sparsePaths: ["sub"], symlinkDirectories: ["node_modules"], baseRef: "head" });
  });
});

describe("worktree paths and row", () => {
  const r = path.join(root, "r");
  const wt = path.join(r, ".claude", "worktrees", "x");

  it("puts the task folder at the same place inside the worktree", () => {
    expect(folderInWorktree(r, path.join(r, "frontend", "apps", "web"), wt)).toBe(path.join(wt, "frontend", "apps", "web"));
    expect(folderInWorktree(r, r, wt)).toBe(wt);
    expect(folderInWorktree(r, path.join(root, "elsewhere"), wt)).toBeNull();
  });

  it("knows which folders a cone-mode sparse checkout keeps", () => {
    expect(sparseCovers("", [".claude"])).toBe(true);
    expect(sparseCovers("frontend/apps/web", ["frontend/apps/web"])).toBe(true);
    expect(sparseCovers("frontend/apps/web", ["frontend"])).toBe(true);
    expect(sparseCovers("frontend/apps", ["frontend/apps/web"])).toBe(true);
    expect(sparseCovers("frontend/apps/web", [".claude", "frontend/apps/we", "frontend/apps/web-old"])).toBe(false);
  });

  it("writes the system row", () => {
    const made = { path: wt, folder: wt, branch: "worktree-x", base: "origin/master" };
    expect(worktreeRow({ ...made, sparsePaths: [".claude", ".github", "frontend/apps/web"] })).toBe(
      "Worktree: .claude/worktrees/x · branch worktree-x · from origin/master · sparse: .claude, .github, frontend/apps/web",
    );
    expect(worktreeRow({ ...made, base: "HEAD" }, "no origin remote")).toBe("Worktree: .claude/worktrees/x · branch worktree-x · from HEAD · no origin remote");
  });
});

describe("createWorktree (real git)", () => {
  it("branches from a freshly fetched origin default branch, without local commits or an upstream", async () => {
    const r = repo();
    commit(r.main, "local.txt");
    commit(r.seed, "remote.txt");
    git(r.seed, "push", "-q", r.origin, "main");
    const { worktree: wt, note, row } = await create(r.web, "PROJ-1234 Fix the crash!");
    const at = path.join(r.main, ".claude", "worktrees", "PROJ-1234-fix-the-crash");
    expect(wt).toEqual({ path: at, folder: path.join(at, "frontend", "apps", "web"), branch: "worktree-PROJ-1234-fix-the-crash", base: "origin/main" });
    expect(note).toBeUndefined();
    expect(row).toBe("Worktree: .claude/worktrees/PROJ-1234-fix-the-crash · branch worktree-PROJ-1234-fix-the-crash · from origin/main");
    expect(fs.existsSync(path.join(at, "remote.txt"))).toBe(true);
    expect(fs.existsSync(path.join(at, "local.txt"))).toBe(false);
    expect(files(wt.folder)).toEqual(["package.json"]);
    expect(git(at, "rev-parse", "--abbrev-ref", "HEAD")).toBe(wt.branch);
    expect(() => git(at, "rev-parse", "--abbrev-ref", "@{upstream}")).toThrow();
    expect(gitToplevel(r.web)).toBe(r.main);
  });

  it('baseRef "head" branches from local HEAD', async () => {
    const r = repo({ baseRef: "head" });
    commit(r.main, "local.txt");
    commit(r.seed, "remote.txt");
    git(r.seed, "push", "-q", r.origin, "main");
    const { worktree: wt } = await create(r.main, "Head");
    expect(wt.base).toBe("HEAD");
    expect(fs.existsSync(path.join(wt.path, "local.txt"))).toBe(true);
    expect(fs.existsSync(path.join(wt.path, "remote.txt"))).toBe(false);
  });

  it("uses the local origin branch when the fetch fails, and says so", async () => {
    const r = repo();
    git(r.main, "remote", "set-url", "origin", path.join(r.dir, "gone.git"));
    const { worktree: wt, note, row } = await create(r.main, "Offline");
    expect(wt.base).toBe("origin/main");
    expect(note).toMatch(/^could not fetch origin\/main \(git fetch failed: .+\), so from the local copy$/);
    expect(row.endsWith(note!)).toBe(true);
  });

  it("branches from HEAD when there is no origin", async () => {
    const r = repo();
    git(r.main, "remote", "remove", "origin");
    const { worktree: wt, note } = await create(r.main, "No origin");
    expect(wt.base).toBe("HEAD");
    expect(note).toBe("no origin remote");
  });

  it("makes a sparse worktree and leaves the main checkout's files and config alone", async () => {
    const r = repo({ sparsePaths: [".claude", ".github", "frontend/apps/web"] });
    const config = configOf(r.main);
    const { worktree: wt, row } = await create(r.web, "Sparse");
    expect(wt.sparsePaths).toEqual([".claude", ".github", "frontend/apps/web"]);
    expect(wt.folder).toBe(path.join(wt.path, "frontend", "apps", "web"));
    expect(files(wt.path)).toEqual([".claude/settings.json", ".github/workflows/ci.yml", ".gitignore", "README.md", "frontend/apps/web/package.json"]);
    expect(git(wt.path, "status", "--porcelain")).toBe("");
    expect(git(wt.path, "sparse-checkout", "list").split("\n")).toEqual([".claude", ".github", "frontend/apps/web"]);
    expect(row).toContain(" · sparse: .claude, .github, frontend/apps/web");
    expect(files(r.main)).toEqual(TREE);
    expect(configOf(r.main)).toEqual(config);
    expect(() => git(r.main, "sparse-checkout", "list")).toThrow(/not sparse/);
    expect(git(r.main, "status", "--porcelain")).toBe("");
  });

  it("keeps a sparse main checkout's own sparse set (worktreeConfig already on)", async () => {
    const r = repo({ sparsePaths: ["frontend/apps/web"] });
    git(r.main, "sparse-checkout", "set", "--cone", "--", ".claude", "backend");
    expect(git(r.main, "config", "--get", "extensions.worktreeConfig")).toBe("true");
    const before = { config: configOf(r.main), cone: git(r.main, "sparse-checkout", "list"), files: files(r.main) };
    expect(before.files).toEqual([".claude/settings.json", ".gitignore", "README.md", "backend/app.py"]);
    const { worktree: wt } = await create(r.main, "Both sparse");
    expect(files(wt.path)).toEqual([".gitignore", "README.md", "frontend/apps/web/package.json"]);
    expect({ config: configOf(r.main), cone: git(r.main, "sparse-checkout", "list"), files: files(r.main) }).toEqual(before);
  });

  it("refuses a sparse set that leaves out the task folder, before making anything", async () => {
    const r = repo({ sparsePaths: [".claude", ".github"] });
    await expect(create(r.web, "Nope")).rejects.toThrow(/leaves out the task folder frontend\/apps\/web/);
    expect(fs.existsSync(path.join(r.main, ".claude", "worktrees"))).toBe(false);
    expect(git(r.main, "branch", "--list", "worktree-*")).toBe("");
  });

  it("removes what it made when the task folder is not in the worktree", async () => {
    const r = repo();
    fs.mkdirSync(path.join(r.main, "scratch"));
    await expect(create(path.join(r.main, "scratch"), "Untracked")).rejects.toThrow(/task folder scratch is not in the new worktree/);
    expect(git(r.main, "worktree", "list", "--porcelain").match(/^worktree /gm)).toHaveLength(1);
    expect(git(r.main, "branch", "--list", "worktree-*")).toBe("");
    expect(fs.existsSync(path.join(r.main, ".claude", "worktrees", "untracked"))).toBe(false);
  });

  it("suffixes a name whose folder or branch is taken", async () => {
    const r = repo();
    git(r.main, "branch", "worktree-taken");
    const a = await create(r.main, "Same title");
    const b = await create(r.main, "Same title");
    const c = await create(r.main, "Taken");
    expect([a, b, c].map((x) => x.worktree.branch)).toEqual(["worktree-same-title", "worktree-same-title-2", "worktree-taken-2"]);
    expect(b.worktree.path).toBe(path.join(r.main, ".claude", "worktrees", "same-title-2"));
    expect(b.worktree.folder).toBe(b.worktree.path);
  });

  it("links symlinkDirectories from the main checkout when they exist there and not in the worktree", async () => {
    const r = repo({ symlinkDirectories: ["node_modules", ".github", "missing"] });
    write(path.join(r.main, "node_modules", "pkg", "index.js"), "x");
    const { worktree: wt, note } = await create(r.main, "Links");
    expect(note).toBeUndefined();
    expect(fs.lstatSync(path.join(wt.path, "node_modules")).isSymbolicLink()).toBe(true);
    expect(fs.realpathSync(path.join(wt.path, "node_modules"))).toBe(path.join(r.main, "node_modules"));
    expect(fs.existsSync(path.join(wt.path, "node_modules", "pkg", "index.js"))).toBe(true);
    expect(fs.lstatSync(path.join(wt.path, ".github")).isSymbolicLink()).toBe(false);
    expect(fs.existsSync(path.join(wt.path, "missing"))).toBe(false);
  });

  it("says when the folder is not in a git repository or does not exist", async () => {
    const plain = path.join(root, "plain");
    fs.mkdirSync(plain);
    expect(gitToplevel(plain)).toBeNull();
    await expect(create(plain, "x")).rejects.toThrow(`Not in a git repository: ${plain}`);
    await expect(create(path.join(root, "nowhere"), "x")).rejects.toThrow("Folder not found");
  });
});

describe("createWorktree base and branch (real git)", () => {
  it("branches from a given origin branch, fetched first, under a given name", async () => {
    const r = repo();
    git(r.seed, "checkout", "-qb", "feature/x");
    commit(r.seed, "feature.txt");
    git(r.seed, "push", "-q", r.origin, "feature/x");
    const { worktree: wt, row } = await create(r.main, "Continue", { base: "origin/feature/x", branch: "feature/x-2", cleanup: "ask" });
    expect(wt).toMatchObject({ branch: "feature/x-2", base: "origin/feature/x", cleanup: "ask", path: path.join(r.main, ".claude", "worktrees", "continue") });
    expect(git(wt.path, "rev-parse", "HEAD")).toBe(git(r.seed, "rev-parse", "HEAD"));
    expect(git(wt.path, "rev-parse", "--abbrev-ref", "HEAD")).toBe("feature/x-2");
    expect(row).toBe("Worktree: .claude/worktrees/continue · branch feature/x-2 · from origin/feature/x");
  });

  it("refuses a branch that exists or a base that is not a commit, making nothing", async () => {
    const r = repo();
    git(r.main, "branch", "taken");
    await expect(create(r.main, "Dup", { branch: "taken" })).rejects.toThrow("Branch taken already exists");
    await expect(create(r.main, "Bad", { branch: "no..dots" })).rejects.toThrow("Not a valid branch name: no..dots");
    await expect(create(r.main, "Bad", { base: "nope" })).rejects.toThrow("The base nope is not a commit in this repository");
    await expect(create(r.main, "Bad", { base: "--all" })).rejects.toThrow("Not a valid base: --all");
    expect(git(r.main, "worktree", "list", "--porcelain").match(/^worktree /gm)).toHaveLength(1);
  });
});

describe("removeWorktree (real git)", () => {
  // git prints C:/… on Windows
  const listed = (main: string, wtPath: string) =>
    git(main, "worktree", "list", "--porcelain").split("\n").some((l) => l.startsWith("worktree ") && path.resolve(l.slice(9)) === wtPath);
  const branches = (main: string) => git(main, "branch", "--format=%(refname:short)").split("\n").sort();

  it("removes a clean worktree with nothing new, and its branch", async () => {
    const r = repo();
    const { worktree: wt } = await create(r.main, "Clean", { cleanup: "auto" });
    expect(wt.cleanup).toBe("auto");
    expect(await worktreeSafety(wt)).toEqual({ safe: true, why: [] });
    expect(await removeWorktree(wt)).toEqual({ removed: true, row: "Worktree removed: .claude/worktrees/clean · branch worktree-clean deleted" });
    expect(fs.existsSync(wt.path)).toBe(false);
    expect(listed(r.main, wt.path)).toBe(false);
    expect(branches(r.main)).toEqual(["main"]);
  });

  it("keeps a worktree with an uncommitted file, touching nothing", async () => {
    const r = repo();
    const { worktree: wt } = await create(r.main, "Dirty");
    write(path.join(wt.path, "new.txt"), "x");
    fs.appendFileSync(path.join(wt.path, "README.md"), "more");
    expect(await worktreeSafety(wt)).toEqual({ safe: false, why: ["2 uncommitted files"] });
    expect(await removeWorktree(wt)).toEqual({ removed: false, why: ["2 uncommitted files"], row: "Worktree kept: .claude/worktrees/dirty · 2 uncommitted files" });
    expect(fs.existsSync(path.join(wt.path, "new.txt"))).toBe(true);
    expect(branches(r.main)).toEqual(["main", "worktree-dirty"]);
  });

  it("keeps a worktree with a commit on no remote", async () => {
    const r = repo();
    const { worktree: wt } = await create(r.main, "Ahead");
    commit(wt.path, "work.txt");
    const out = await removeWorktree(wt);
    expect(out).toEqual({ removed: false, why: ["1 commit on no remote (worktree-ahead)"], row: "Worktree kept: .claude/worktrees/ahead · 1 commit on no remote (worktree-ahead)" });
    expect(listed(r.main, wt.path)).toBe(true);
  });

  it("removes it once the commit is on origin under another name", async () => {
    const r = repo();
    const { worktree: wt } = await create(r.main, "Pushed");
    commit(wt.path, "work.txt");
    git(wt.path, "push", "-q", "origin", "HEAD:refs/heads/feature/other");
    expect((await removeWorktree(wt)).row).toBe("Worktree removed: .claude/worktrees/pushed · branch worktree-pushed deleted");
    expect(branches(r.main)).toEqual(["main"]);
  });

  it("deletes the branch the agent renamed and pushed", async () => {
    const r = repo();
    const { worktree: wt } = await create(r.main, "Renamed");
    git(wt.path, "branch", "-m", "feature/renamed");
    commit(wt.path, "work.txt");
    git(wt.path, "push", "-q", "origin", "feature/renamed");
    expect((await removeWorktree(wt)).row).toBe("Worktree removed: .claude/worktrees/renamed · branch feature/renamed deleted");
    expect(branches(r.main)).toEqual(["main"]);
  });

  it("keeps it, deleting nothing, when its commits are only on its own branch and a branch made from it", async () => {
    const r = repo();
    const { worktree: wt } = await create(r.main, "Copied");
    commit(wt.path, "work.txt");
    git(wt.path, "checkout", "-qb", "feature/copied");
    const why = ["1 commit on no remote (feature/copied, worktree-copied)"];
    expect(await worktreeSafety(wt)).toEqual({ safe: false, why });
    expect(await removeWorktree(wt)).toEqual({ removed: false, why, row: `Worktree kept: .claude/worktrees/copied · ${why[0]}` });
    expect(listed(r.main, wt.path)).toBe(true);
    expect(branches(r.main)).toEqual(["feature/copied", "main", "worktree-copied"]);
  });

  it("keeps a branch the agent checked out or made: only its own branch goes", async () => {
    const r = repo();
    git(r.main, "branch", "owner/work");
    const { worktree: wt } = await create(r.main, "Owner");
    git(wt.path, "checkout", "-q", "owner/work");
    expect((await removeWorktree(wt)).row).toBe("Worktree removed: .claude/worktrees/owner · branch worktree-owner deleted");
    expect(listed(r.main, wt.path)).toBe(false);
    expect(branches(r.main)).toEqual(["main", "owner/work"]);

    const { worktree: made } = await create(r.main, "Made");
    commit(made.path, "work.txt");
    git(made.path, "checkout", "-qb", "feature/made");
    git(made.path, "push", "-q", "origin", "feature/made");
    expect((await removeWorktree(made)).row).toBe("Worktree removed: .claude/worktrees/made · branch worktree-made deleted");
    expect(branches(r.main)).toEqual(["feature/made", "main", "owner/work"]);
  });

  it("keeps a renamed branch with a commit on no remote", async () => {
    const r = repo();
    const { worktree: wt } = await create(r.main, "Unpushed");
    git(wt.path, "branch", "-m", "feature/unpushed");
    commit(wt.path, "work.txt");
    expect((await removeWorktree(wt)).row).toBe("Worktree kept: .claude/worktrees/unpushed · 1 commit on no remote (feature/unpushed)");
    expect(branches(r.main)).toEqual(["feature/unpushed", "main"]);
  });

  it("ignores its own symlinkDirectories link and leaves the main checkout's folder alone", async () => {
    const r = repo({ symlinkDirectories: ["node_modules"] });
    write(path.join(r.main, "node_modules", "pkg", "index.js"), "x");
    const { worktree: wt } = await create(r.main, "Linked");
    // Git for Windows sees the junction as a folder, so .gitignore's node_modules/ matches it; elsewhere it is an untracked link.
    expect(git(wt.path, "status", "--porcelain")).toBe(process.platform === "win32" ? "" : "?? node_modules");
    expect((await removeWorktree(wt)).removed).toBe(true);
    expect(fs.existsSync(path.join(r.main, "node_modules", "pkg", "index.js"))).toBe(true);
  });

  it("unlinks links out of the worktree that no setting made (an agent's node_modules junction, any depth) before git removes it", async () => {
    const r = repo();
    write(path.join(r.main, "frontend", "apps", "web", "node_modules", "pkg", "index.js"), "x");
    write(path.join(r.main, "data", "keep.json"), "{}");
    const { worktree: wt } = await create(r.main, "Agent links");
    const nm = path.join(wt.path, "frontend", "apps", "web", "node_modules");
    fs.symlinkSync(path.join(r.main, "frontend", "apps", "web", "node_modules"), nm, "junction"); // ignored (node_modules/)
    fs.symlinkSync(path.join(r.main, "data"), path.join(wt.path, "backend", "data"), "junction"); // untracked
    expect(await worktreeSafety(wt)).toEqual({ safe: true, why: [] }); // a link isn't the task's work
    expect(await removeWorktree(wt)).toEqual({ removed: true, row: "Worktree removed: .claude/worktrees/agent-links · branch worktree-agent-links deleted" });
    expect(fs.existsSync(wt.path)).toBe(false);
    expect(fs.existsSync(path.join(r.main, "frontend", "apps", "web", "node_modules", "pkg", "index.js"))).toBe(true);
    expect(fs.existsSync(path.join(r.main, "data", "keep.json"))).toBe(true);
  });

  it("prunes a worktree whose folder was deleted by hand, then deletes its (renamed) branch", async () => {
    const r = repo();
    const { worktree: wt } = await create(r.main, "Gone");
    git(wt.path, "branch", "-m", "feature/gone");
    fs.rmSync(wt.path, { recursive: true, force: true });
    expect((await removeWorktree(wt)).row).toBe("Worktree removed: .claude/worktrees/gone · branch feature/gone deleted");
    expect(listed(r.main, wt.path)).toBe(false);
    expect(branches(r.main)).toEqual(["main"]);
  });
});
