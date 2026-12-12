// Tooling and state that travel (d-0070): the repo probe's parser (and one real run in a temp repo), the git line and the
// unpushed refusal, the portability texts, the project-root mapping and the foreign-path check.
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import type { HandoverGit, PortabilityHit } from "../../shared/types.ts";
import { checkToolCall, DEFAULT_GUARD } from "../../scripts/creds-guard.mjs";
import {
  foreignPaths, gitLine, guardSkipGlobs, hitKey, hitLine, mapRoot, parseRepoProbe, portabilityNudge, repoProbeScript, unpushedRefusal,
} from "../src/portable.ts";
import { gitBash } from "../src/scripts.ts";

const AT = "2026-11-25T10:00:00.000Z";
const G: HandoverGit = { branch: "main", head: "a1b2c3d4", upstream: "origin/main", upstreamHead: "b1c2d3e4", ahead: 0, dirty: 0, hasRemote: true, at: AT };

describe("repoProbeScript", () => {
  it("git state only without a start time (or a malformed one); the scan after the git lines; @end last", () => {
    const plain = repoProbeScript(null);
    expect(plain).toContain("@branch");
    expect(plain).not.toContain("base=");
    expect(plain.trimEnd().endsWith("echo @end")).toBe(true);
    expect(repoProbeScript("yesterday'; rm -rf /")).not.toContain("base=");
    const scan = repoProbeScript(AT);
    expect(scan).toContain(`--before='${AT}'`);
    expect(scan.indexOf("@dirty")).toBeLessThan(scan.indexOf("base="));
  });
  it("passes the credentials guard a paired machine's runner applies (names no credential path), also with the guard's own rules", () => {
    expect(checkToolCall("Bash", { command: repoProbeScript(AT) }, os.tmpdir(), DEFAULT_GUARD)).toEqual({ allowed: true, reason: null });
    const folder = "/Users/me/Projects/X";
    const guard = {
      ...DEFAULT_GUARD, protectedPaths: [...DEFAULT_GUARD.protectedPaths, "**/private/**", "**/home/**", "**/tmp/**", `${folder}/vault`],
      protectedFiles: [...DEFAULT_GUARD.protectedFiles, "secrets.yaml", "*.secret"],
    };
    const script = repoProbeScript(AT, guardSkipGlobs(guard, folder, "/Users/me"));
    expect(script).toContain("secrets\\.yaml");
    expect(checkToolCall("Bash", { command: script }, folder, guard)).toEqual({ allowed: true, reason: null });
  });
  it("every git call runs with fsmonitor off; untracked names reach grep only as regular files", () => {
    const scan = repoProbeScript(AT);
    expect(scan).toContain('g() { git -c core.quotepath=off -c core.fsmonitor=false "$@"');
    expect(scan).toContain("xargs -0 git -c core.quotepath=off -c core.fsmonitor=false diff");
    expect(scan.match(/\bgit -c/g)).toHaveLength(2);
    expect(scan).toContain('[ -f "$f" ] && [ ! -L "$f" ]');
  });
});

describe("guardSkipGlobs", () => {
  it("protected file names anywhere, ** path globs as they are, absolute paths inside the folder as relative ones", () => {
    const guard = {
      protectedFiles: ["*.P8", "secrets.yaml"],
      protectedPaths: ["**/creds/**", "**/Private/**", "~/creds", "D:\\Projects\\X\\Vault\\", "D:/Projects/X2/a", "D:/*/keys", "/etc/x"],
    };
    expect(guardSkipGlobs(guard, "D:/Projects/X", "C:/Users/me"))
      .toEqual(["**/*.p8", "**/secrets.yaml", "**/creds/**", "**/private/**", "vault", "vault/**"]);
    // the folder inside a protected path: nothing is read; ~ needs a home; Git Bash form
    expect(guardSkipGlobs({ protectedFiles: [], protectedPaths: ["~/work"] }, "/Users/me/work/X", "/Users/me")).toEqual(["**"]);
    expect(guardSkipGlobs({ protectedFiles: [], protectedPaths: ["~/work"] }, "/Users/me/work/X", null)).toEqual([]);
    expect(guardSkipGlobs({ protectedFiles: ["a\nb"], protectedPaths: ["/d/Projects/X/keys"] }, "D:/Projects/X", null)).toEqual(["keys", "keys/**"]);
  });
});

describe("parseRepoProbe", () => {
  const sample = [
    "@branch feat/x",
    "@head a1b2c3d4",
    "@remotes 1",
    "@upstream origin/feat/x b1c2d3e4",
    "@local 3",
    "@dirty 4",
    "@file tools/run.ps1",
    "@line docs/a.md\t12\tsee D:/Projects/X/docs/a.md, then",
    "@line docs/a.md\t14\tagain D:/Projects/X/docs/a.md.",
    "@line notes.md\t3\tprobe at C:\\Users\\me\\AppData\\Local\\Temp\\claude\\abc\\probe.mjs.",
    "@line src/x.ts\t7\tspawn(\"powershell.exe\", [\"-File\", \"x\"])",
    "@line src/y.ts\t9\tconst u = \"http://host/home/a/b\"; const f = \"file:///D:/x\"; get(\"/users/1/posts\")",
    "@line src/z.ts\t2\tif (opts.cmd && x) run(opts.cmd)",
    "@line README.md\t5\tmac: /Users/me/Projects/X/run.sh",
    "@line s.sh\t1\tls /private/tmp/x and D:/y",
    "@line run.sh\t4\tcmd /c build.cmd",
    "@end",
  ].join("\n");

  it("reads the git state and classifies each line exactly (temp over absolute, path over tool; URLs and code dropped)", () => {
    const r = parseRepoProbe(sample, AT);
    expect(r.git).toEqual({ branch: "feat/x", head: "a1b2c3d4", upstream: "origin/feat/x", upstreamHead: "b1c2d3e4", ahead: 3, dirty: 4, hasRemote: true, at: AT });
    expect(r.hits).toEqual<PortabilityHit[]>([
      { kind: "windows-tool", file: "tools/run.ps1", text: "tools/run.ps1" },
      { kind: "absolute-path", file: "docs/a.md", line: 12, text: "D:/Projects/X/docs/a.md" }, // line 14: same finding
      { kind: "temp-path", file: "notes.md", line: 3, text: "C:\\Users\\me\\AppData\\Local\\Temp\\claude\\abc\\probe.mjs" },
      { kind: "windows-tool", file: "src/x.ts", line: 7, text: "powershell.exe" },
      { kind: "absolute-path", file: "README.md", line: 5, text: "/Users/me/Projects/X/run.sh" },
      { kind: "temp-path", file: "s.sh", line: 1, text: "/private/tmp/x" },
      { kind: "windows-tool", file: "run.sh", line: 4, text: "cmd /c" },
    ]);
  });

  it("no repo / no commit -> git null; no upstream -> commits not on any remote", () => {
    expect(parseRepoProbe("@norepo\n@end\n", AT)).toEqual({ git: null, hits: [] });
    expect(parseRepoProbe("@branch main\n@remotes 0\n@local 0\n@dirty 2\n@end\n", AT).git).toBeNull();
    expect(parseRepoProbe("@branch HEAD\r\n@head 0badf00d\r\n@remotes  2\r\n@local 5\r\n@dirty 0\r\n@end\r\n", AT).git)
      .toEqual({ branch: "HEAD", head: "0badf00d", upstream: null, upstreamHead: null, ahead: 5, dirty: 0, hasRemote: true, at: AT });
  });

  it("output cut off (no @end): the partial last finding is dropped; caps at 50 findings", () => {
    const cut = parseRepoProbe("@branch main\n@head a1b2c3d4\n@line a.md\t1\tD:/x/y\n@line b.md\t2\tD:/Pro", AT);
    expect(cut.hits.map((h) => h.file)).toEqual(["a.md"]);
    const many = Array.from({ length: 70 }, (_, i) => `@line f${i}.md\t1\tD:/x/${i}`).join("\n");
    expect(parseRepoProbe(`${many}\n@end\n`, AT).hits).toHaveLength(50);
  });
});

describe("gitLine / unpushedRefusal", () => {
  it("the line for rows and notes", () => {
    const same = { ...G, upstreamHead: G.head };
    expect(gitLine(same)).toBe("main a1b2c3d4 = origin/main");
    expect(gitLine(G)).toBe("main a1b2c3d4 · all on a remote branch · upstream origin/main (b1c2d3e4)");
    expect(gitLine({ ...G, ahead: 3, dirty: 4 })).toBe("main a1b2c3d4 · 3 commits not on any remote · upstream origin/main (b1c2d3e4) · 4 uncommitted");
    expect(gitLine({ ...same, ahead: 1 })).toBe("main a1b2c3d4 · 1 commit not on any remote · upstream origin/main (a1b2c3d4)");
    expect(gitLine({ ...G, branch: "wip/x", upstream: null, upstreamHead: null, ahead: 5 })).toBe("wip/x a1b2c3d4 · no upstream · 5 commits not on any remote");
    expect(gitLine({ ...G, branch: "wip/x", upstream: null, upstreamHead: null })).toBe("wip/x a1b2c3d4 · no upstream, all on a remote branch");
    expect(gitLine({ ...G, upstream: null, upstreamHead: null, ahead: 7, hasRemote: false, dirty: 1 })).toBe("main a1b2c3d4 · no remote · 1 uncommitted");
  });
  it("refuses while commits are on no remote branch; none without a remote or when all are pushed somewhere", () => {
    expect(unpushedRefusal(G)).toBeNull();
    expect(unpushedRefusal({ ...G, ahead: 2, hasRemote: false })).toBeNull();
    expect(unpushedRefusal({ ...G, ahead: 2 })).toBe(
      "main has 2 commits not on any remote (HEAD a1b2c3d4, origin/main b1c2d3e4): push them (`git push`), then call " +
      "confirm_migration again. If you can't push, pass unpushed with why.");
    // feat made from origin/main keeps that upstream: `git push` would fail (push.default simple), so -u to its own
    expect(unpushedRefusal({ ...G, branch: "feat", ahead: 1 })).toBe(
      "feat has 1 commit not on any remote (HEAD a1b2c3d4, origin/main b1c2d3e4): push them (`git push -u origin feat`), then " +
      "call confirm_migration again. If you can't push, pass unpushed with why.");
    expect(unpushedRefusal({ ...G, branch: "feat/x", upstream: "origin/feat/x", ahead: 1 })).toContain("push them (`git push`)");
    expect(unpushedRefusal({ ...G, branch: "wip/x", upstream: null, upstreamHead: null, ahead: 1 })).toBe(
      "wip/x has 1 commit not on any remote (HEAD a1b2c3d4): push them (`git push -u origin wip/x`), then call " +
      "confirm_migration again. If you can't push, pass unpushed with why.");
    expect(unpushedRefusal({ ...G, branch: "HEAD", upstream: null, upstreamHead: null, ahead: 1 })).toMatch(/^HEAD \(detached\) has 1 commit .*git switch -c <branch>/);
  });
});

describe("hitLine / portabilityNudge", () => {
  const file: PortabilityHit = { kind: "windows-tool", file: "tools/x.ps1", text: "tools/x.ps1" };
  const abs: PortabilityHit = { kind: "absolute-path", file: "docs/a.md", line: 12, text: "D:/Projects/X/docs/a.md" };
  it("one line per finding; the key dedupes", () => {
    expect(hitLine(file)).toBe("tools/x.ps1 · Windows-only tool");
    expect(hitLine(abs)).toBe("docs/a.md:12 · D:/Projects/X/docs/a.md · absolute path");
    expect(hitLine({ kind: "temp-path", file: "notes.md", line: 3, text: "/tmp/claude/x" })).toBe("notes.md:3 · /tmp/claude/x · temp folder");
    expect(hitKey({ ...abs, line: 40 })).toBe(hitKey(abs));
  });
  it("nothing for none; at most 10 listed, then and N more", () => {
    expect(portabilityNudge([])).toBe("");
    const one = portabilityNudge([file]);
    expect(one).toMatch(/^\[Dull\] Portability check \(what the repo gained since this task started, your commits and others'; the task may move to another computer\):\n- tools\/x\.ps1 · Windows-only tool\nKept tooling must run on every computer/);
    expect(one).toContain("Fix the ones your work added, or say in your next report why one must stay.");
    expect(one).toContain("Throwaway probes belong in your session scratchpad, not the repo.");
    const twelve = portabilityNudge(Array.from({ length: 12 }, (_, i) => ({ ...abs, line: i + 1 })));
    expect(twelve.split("\n").filter((l) => l.startsWith("- docs/a.md:"))).toHaveLength(10);
    expect(twelve).toContain("\n- and 2 more\n");
  });
});

describe("mapRoot", () => {
  const WIN = "D:/Projects/X";
  const MAC = "/Users/me/Projects/X";
  it("Windows -> Mac: both slash styles, any drive case, the Git Bash form; the tail gets /", () => {
    expect(mapRoot("edit D:/Projects/X/docs/a.md now", WIN, MAC)).toBe("edit /Users/me/Projects/X/docs/a.md now");
    expect(mapRoot("d:\\projects\\x\\docs\\a.md", WIN, MAC)).toBe("/Users/me/Projects/X/docs/a.md");
    expect(mapRoot('{"p": "D:\\\\Projects\\\\X\\\\a.md"}', WIN, MAC)).toBe('{"p": "/Users/me/Projects/X/a.md"}');
    expect(mapRoot("cd /d/Projects/X && ls", WIN, MAC)).toBe("cd /Users/me/Projects/X && ls");
    expect(mapRoot("in D:/Projects/X. Then (D:/Projects/X/b.md), `D:/Projects/X`", WIN, MAC))
      .toBe("in /Users/me/Projects/X. Then (/Users/me/Projects/X/b.md), `/Users/me/Projects/X`");
  });
  it("only the folder itself: a longer name, a URL or a path inside another stays", () => {
    const keep = "D:/Projects/X2/a D:/Projects/X.git D:/Projects/X-old xD:/Projects/X file:///D:/Projects/X/a /e/d/Projects/X";
    expect(mapRoot(keep, WIN, MAC)).toBe(keep);
  });
  it("the Git Bash form: a lowercase drive letter, then the folders in their real case (else it may be a URL route)", () => {
    expect(mapRoot("route GET /d/projects/x/items", WIN, MAC)).toBe("route GET /d/projects/x/items");
    expect(mapRoot("ls /d/Projects/X/items", WIN, MAC)).toBe("ls /Users/me/Projects/X/items");
    expect(mapRoot("ls /D/Projects/X/items", WIN, MAC)).toBe("ls /D/Projects/X/items");
    expect(mapRoot("D:/PROJECTS/x/a and /d/Projects/X", WIN, MAC)).toBe("/Users/me/Projects/X/a and /Users/me/Projects/X");
  });
  it("Mac -> Windows: exact case; a Windows target keeps the tail as written", () => {
    expect(mapRoot("see /Users/me/Projects/X/src/a.ts:12", MAC, WIN)).toBe("see D:/Projects/X/src/a.ts:12");
    expect(mapRoot("/users/me/projects/x/a /Users/me/Projects/Xy", MAC, WIN)).toBe("/users/me/projects/x/a /Users/me/Projects/Xy");
    expect(mapRoot("D:\\Projects\\X\\a.md", WIN, "E:/Work/X")).toBe("E:/Work/X\\a.md");
  });
  it("same folder or none: unchanged", () => {
    expect(mapRoot("D:/Projects/X/a", WIN, "D:/Projects/X/")).toBe("D:/Projects/X/a");
    expect(mapRoot("D:/Projects/X/a", "", MAC)).toBe("D:/Projects/X/a");
  });
});

describe("foreignPaths", () => {
  it("to a Mac: drive paths; to Windows: Mac and Linux home and temp folders; deduped, trimmed, capped", () => {
    const text = "edit D:/P/X/a.md and C:\\Users\\me\\x.txt, again D:/P/X/a.md; /Users/me/ok, https://x.com/a";
    expect(foreignPaths(text, { toWindows: false })).toEqual(["D:/P/X/a.md", "C:\\Users\\me\\x.txt"]);
    expect(foreignPaths("/Users/me/P/X/a.md, /tmp/x and D:/P/X (/home/u/y).", { toWindows: true })).toEqual(["/Users/me/P/X/a.md", "/tmp/x", "/home/u/y"]);
    expect(foreignPaths(Array.from({ length: 12 }, (_, i) => `D:/f${i}`).join(" "), { toWindows: false })).toHaveLength(8);
    expect(foreignPaths(`D:/${"a".repeat(200)}`, { toWindows: false })[0]).toHaveLength(100);
  });
});

// One real run in a temp repo (Git Bash on Windows, bash elsewhere): the scan finds what was gained after the start time
// and never reads tests, credential files or ignored files.
const bash = gitBash();
const hasGit = spawnSync("git", ["--version"]).status === 0;
describe.skipIf(!bash || !hasGit)("repoProbeScript in a temp repo", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "dull-portable-"));
  afterAll(() => fs.rmSync(root, { recursive: true, force: true }));
  const repo = path.join(root, "repo");
  fs.writeFileSync(path.join(root, "gitconfig"), "");
  const env = {
    ...process.env, GIT_CONFIG_GLOBAL: path.join(root, "gitconfig"), GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com",
  };
  const git = (cwd: string, args: string[], date?: string) =>
    execFileSync("git", args, { cwd, env: { ...env, ...(date ? { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } : {}) }, stdio: ["ignore", "pipe", "pipe"] }).toString().trim();
  const write = (file: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    fs.writeFileSync(path.join(repo, file), text);
  };

  it("finds new Windows scripts and added drive / temp paths and shell calls; skips tests, credentials and ignored files", () => {
    fs.mkdirSync(repo);
    git(repo, ["init", "-q", "-b", "main"]);
    git(root, ["init", "-q", "--bare", "remote.git"]);
    write("docs/a.md", "line1\nline2\n");
    write("README.md", "# X\n");
    write("creds/y.json", "{}\n");
    write(".gitignore", "dist/\n");
    git(repo, ["add", "-A"]);
    git(repo, ["commit", "-q", "-m", "start"], "2026-01-01T00:00:00Z");
    git(repo, ["remote", "add", "origin", "../remote.git"]);
    git(repo, ["push", "-q", "-u", "origin", "main"]);
    // gained after the start: committed, uncommitted and untracked
    write("docs/a.md", "line1\nsee D:/Projects/X/a.md\nline2\n++ D:/Projects/X/b.md\n");
    write("tools/run.ps1", "Write-Host hi\n");
    write("creds/y.json", '{"p": "D:/secret/c"}\n');
    git(repo, ["add", "-A"]);
    git(repo, ["commit", "-q", "-m", "work"], "2026-06-02T00:00:00Z");
    write("README.md", "# X\nrun: powershell -File tools/run.ps1\n");
    write("notes.md", "probe: C:/Users/me/AppData/Local/Temp/claude/abc/p.mjs\nfine line\n");
    write("tools/setup.BAT", "@echo off\n");
    write("test/a.test.ts", "const p = 'D:/Projects/X/t';\n");
    write("src/b.spec.ts", "const p = 'D:/Projects/X/s';\n");
    write(".env", "SECRET_DIR=D:/secret/a\n");
    write("creds/x.json", '{"dir": "D:/secret/b"}\n');
    write("dist/out.js", "const p = 'D:/Projects/X/dist';\n");
    write("conf/vault.yaml", "dir: D:/secret/d\n"); // protected by the guard's own rule (the skip argument)
    // an untracked symlink to a file outside the repo: never read (where symlinks can be made)
    fs.writeFileSync(path.join(root, "outside.txt"), "D:/secret/e\n");
    try { fs.symlinkSync(path.join(root, "outside.txt"), path.join(repo, "link.md"), "file"); } catch { /* no symlink rights */ }
    // the repo's own fsmonitor hook never runs from the probe
    const marker = path.join(root, "fsmonitor-ran").split(path.sep).join("/");
    git(repo, ["config", "core.fsmonitor", `echo ran >> '${marker}'; exit 1;`]);

    const script = path.join(root, "probe.sh");
    fs.writeFileSync(script, repoProbeScript("2026-06-01T00:00:00.000Z", ["**/vault.yaml"]));
    const r = spawnSync(bash!, [script.split(path.sep).join("/")], { cwd: repo, env, encoding: "utf8", timeout: 20_000 });
    expect(r.status).toBe(0);
    expect(r.stdout).not.toContain("secret");
    expect(fs.existsSync(marker)).toBe(false);
    const { git: g, hits } = parseRepoProbe(r.stdout, AT);
    expect(g).toMatchObject({ branch: "main", upstream: "origin/main", ahead: 1, hasRemote: true, at: AT });
    expect(g!.head).toMatch(/^[0-9a-f]{8}$/);
    expect(g!.dirty).toBeGreaterThanOrEqual(6);
    expect(hits).toEqual<PortabilityHit[]>([
      { kind: "windows-tool", file: "tools/run.ps1", text: "tools/run.ps1" },
      { kind: "windows-tool", file: "tools/setup.BAT", text: "tools/setup.BAT" },
      { kind: "windows-tool", file: "README.md", line: 2, text: "powershell" },
      { kind: "absolute-path", file: "docs/a.md", line: 2, text: "D:/Projects/X/a.md" },
      { kind: "absolute-path", file: "docs/a.md", line: 4, text: "D:/Projects/X/b.md" },
      { kind: "temp-path", file: "notes.md", line: 1, text: "C:/Users/me/AppData/Local/Temp/claude/abc/p.mjs" },
    ]);

    // a branch made from origin/main keeps that upstream; pushed to origin/feat without -u: nothing is unpushed
    git(repo, ["config", "--unset", "core.fsmonitor"]);
    git(repo, ["add", "-A"]);
    git(repo, ["commit", "-q", "-m", "more"]);
    git(repo, ["push", "-q", "origin", "main"]);
    git(repo, ["switch", "-q", "-c", "feat", "--track", "origin/main"]);
    write("feat.md", "f\n");
    git(repo, ["add", "-A"]);
    git(repo, ["commit", "-q", "-m", "feat"]);
    const plain = path.join(root, "plain.sh");
    fs.writeFileSync(plain, repoProbeScript(null));
    const run = () => parseRepoProbe(spawnSync(bash!, [plain.split(path.sep).join("/")], { cwd: repo, env, encoding: "utf8", timeout: 20_000 }).stdout, AT).git!;
    expect(run()).toMatchObject({ branch: "feat", upstream: "origin/main", ahead: 1 });
    expect(unpushedRefusal(run())).toContain("`git push -u origin feat`");
    git(repo, ["push", "-q", "origin", "feat"]);
    const pushed = run();
    expect(pushed).toMatchObject({ branch: "feat", upstream: "origin/main", ahead: 0 });
    expect(unpushedRefusal(pushed)).toBeNull();
    expect(gitLine(pushed)).toMatch(/^feat [0-9a-f]{8} · all on a remote branch · upstream origin\/main \([0-9a-f]{8}\)$/);
  }, 30_000);
});
