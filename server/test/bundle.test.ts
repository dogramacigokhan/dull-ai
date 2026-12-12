// The runner bundle's file list (bundle.ts runnerFiles): only what git tracks in a checkout, the folder walk in a copy
// without git. Real git in a temp folder, no real repo touched.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { afterAll, describe, expect, it } from "vitest";
import { runnerFiles } from "../src/bundle.ts";
import { NO_GIT_CONFIG } from "./gitEnv.ts";

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "dull-bundle-")));
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

const gitConfig = {
  GIT_CONFIG_GLOBAL: NO_GIT_CONFIG, GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "Dull test", GIT_AUTHOR_EMAIL: "test@example.invalid",
  GIT_COMMITTER_NAME: "Dull test", GIT_COMMITTER_EMAIL: "test@example.invalid",
};
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-C", cwd, ...args], { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, ...gitConfig } });
const write = (dir: string, rel: string) => {
  fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  fs.writeFileSync(path.join(dir, rel), rel);
};
const TRACKED = ["runner/package.json", "runner/src/main.ts", "runner/src/sub/x.ts", "runner/.gitignore", "server/src/index.ts"];

describe("runnerFiles", () => {
  it("in a git checkout: runner/'s tracked files still on disk; untracked strays and deleted files are never listed", () => {
    const repo = path.join(root, "repo");
    for (const rel of TRACKED) write(repo, rel);
    git(repo, "init", "-q", "-b", "main");
    git(repo, "add", "-A");
    git(repo, "commit", "-qm", "init");
    for (const rel of ["runner/runner.log", "runner/src/dump.json", "runner/data/state.json"]) write(repo, rel);
    write(repo, "runner/src/staged.ts");
    git(repo, "add", "runner/src/staged.ts");
    fs.rmSync(path.join(repo, "runner/src/sub/x.ts"));
    expect(runnerFiles(repo).sort()).toEqual(["runner/.gitignore", "runner/package.json", "runner/src/main.ts", "runner/src/staged.ts"]);
  });

  it("in a git checkout: a tracked file under a folder swapped for a link is never listed (it would be read from outside runner/)", () => {
    const repo = path.join(root, "linked");
    for (const rel of TRACKED) write(repo, rel);
    git(repo, "init", "-q", "-b", "main");
    git(repo, "add", "-A");
    git(repo, "commit", "-qm", "init");
    const outside = path.join(root, "outside-sub");
    write(outside, "x.ts");
    fs.rmSync(path.join(repo, "runner/src/sub"), { recursive: true });
    // a junction on Windows (no admin rights needed), a directory symlink elsewhere
    fs.symlinkSync(outside, path.join(repo, "runner/src/sub"), "junction");
    try {
      expect(runnerFiles(repo).sort()).toEqual(["runner/.gitignore", "runner/package.json", "runner/src/main.ts"]);
    } finally {
      fs.unlinkSync(path.join(repo, "runner/src/sub")); // the link only, never what it points at
    }
  });

  it("without git (a downloaded copy): every file under runner/ but dot entries, node_modules and creds folders", () => {
    const copy = path.join(root, "copy");
    for (const rel of [...TRACKED, "runner/node_modules/ws/index.js", "runner/creds/token", "runner/.cache/x", "runner/notes.md"]) write(copy, rel);
    expect(runnerFiles(copy).sort()).toEqual(["runner/notes.md", "runner/package.json", "runner/src/main.ts", "runner/src/sub/x.ts"]);
  });
});
