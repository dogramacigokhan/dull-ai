// Dull's own project: every tool call goes through without a card except force pushes, deleting remote branches, git that
// loses work, edits outside Dull's folders, repo visibility changes, the publish tool's writes to GitHub, saves and deletes
// in the linked claude.ai Project, running Claude Code itself (d-0197) and MCP tools the owner's ask rules match (owner,
// 2026-11-26; autoApprove.ts).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { approvalRoots, askRuleMatched, autoApproves } from "../src/autoApprove.ts";

const WIN = process.platform === "win32";
const HOME = path.resolve(path.sep, "Users", "x");
const ROOT = path.join(HOME, "Projects", "Dull");
const WT = path.join(ROOT, ".claude", "worktrees", "wt");
const NOTES = path.join(HOME, "dull-data", "notes", "t_1");
const REPO = "/Users/x/Projects/Dull";
const SCRATCH = "/private/tmp/claude-501/-Users-x-Projects-Dull/0b1c/scratchpad";
const project = { path: ROOT, machinePaths: {} };
const task = { id: "t_1", projectId: "p1", machineId: null, folder: null };
const wtTask = { ...task, worktreeAt: { path: WT, folder: WT, branch: "worktree-wt", base: "HEAD" } };
const ROOTS = approvalRoots(true, task, project, [undefined, "auto"], NOTES);
const call = (tool: string, input: Record<string, unknown>, opts: { askRule?: boolean; userOnly?: boolean } = {}) =>
  autoApproves(tool, input, ROOTS, ROOT, { home: HOME, ...opts });
const bash = (command: string) => call("Bash", { command });
const recipe = (msg: string) => `git commit -q -m "$(cat <<'EOF'\n${msg}\n\n_Written by AI_\nEOF\n)"`;
const FORCE_MSG = "d-0074 auto-approve on Dull\n\nForce pushes (git push --force) and git reset --hard still ask.";

const SMOKE = [
  `S=${SCRATCH}`,
  "W=$S/pbsmoke/work",
  "export GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@t GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@t",
  "rm -rf $S/pbsmoke && mkdir -p $S/pbsmoke && git init -q --bare $S/pbsmoke/origin.git",
  "git clone -q $S/pbsmoke/origin.git $W 2>/dev/null",
  "cd $W",
  'for br in a b c; do git switch -q -c $br; echo "${br}9" >> f.txt; git add f.txt; git -c commit.gpgsign=false commit -qm "$br"; done',
  "git push -q origin a b c",
  "cat > $S/pbsmoke/origin.git/hooks/update <<'EOF'",
  "#!/bin/sh",
  '[ "$1" = refs/heads/b ] && exit 1',
  "EOF",
  "chmod +x $S/pbsmoke/origin.git/hooks/update",
  'bun $S/pbsmoke/check.ts "$W" 2>&1 | tail -20',
].join("\n");

describe("autoApproves: Bash", () => {
  it.each([
    ["card A: push after bun run build", `cd ${REPO}/web && bun run build 2>&1 | tail -4 && cd .. && git push -q origin main 2>&1 | tail -2; git log --oneline -1 origin/main`],
    ["card B: push after rm -rf of the scratchpad", `rm -rf ${SCRATCH}/prs-check /tmp/d0068; cd ${REPO} && git status --short && git log --oneline origin/main..main && git push origin main 2>&1 | tail -2`],
    ["card C: push then echo", `cd ${REPO} && git status --short && git fetch -q origin && git log --oneline origin/main..main | cat && git push -q origin main && echo pushed`],
    ["card C: kill, lsof, rm and a variable", `D=/tmp/dull-verify-k03v; kill $(cat $D/pid) && sleep 1; lsof -ti tcp:4391 || echo "4391 free"; rm -rf $D; cd ${REPO} && git status --short && git push origin main 2>&1 | tail -2`],
    ["card D: gh pr merge --merge, then pull", "gh pr checks 2 2>&1 | head -5; gh pr merge 2 --merge 2>&1 | tail -3; git switch -q main && git pull -q --ff-only && git branch -d d-0071/fleet-fixes 2>&1 | tail -1; git log --oneline -1; git status -sb | head -1"],
    ["card E: push, heredoc to the scratchpad, gh pr create", `git push -q -u origin d-0072/pr-groups-task-chat 2>&1 | tail -2; cat > ${SCRATCH}/pr.md <<'EOF'\n## What changed (d-0072, web only)\n- \`bun run typecheck\` passes\nEOF\ngh pr create --base main --head d-0072/pr-groups-task-chat --title "d-0072 PR groups" --body-file ${SCRATCH}/pr.md`],
    ["card F: a sub-agent's smoke script in a temp repo", SMOKE],
    ["the commit recipe that mentions a force push", `git add a.ts && ${recipe(FORCE_MSG)} -- a.ts && git push -q -u origin d-0074/pull-ff-approve-prs 2>&1 | tail -2`],
    ["the commit recipe with a redirect after it", `${recipe(FORCE_MSG)} && git push -u origin HEAD > ${SCRATCH}/push.log 2>&1`],
    ["a PR body heredoc that mentions a force push", `cat > ${SCRATCH}/pr.md <<'EOF'\n## What changed\n- Still asks: force pushes (\`git push --force\`), \`git push --delete\`, \`git reset --hard\`.\nEOF\ngh pr create --base main --head d-0074/x --title "d-0074 no cards" --body-file ${SCRATCH}/pr.md`],
    ["a quoted title that mentions a force push", `gh pr create --base main --head d-0074/x --title "git push --force still asks" --body-file ${SCRATCH}/pr.md`],
    ["push_branches as Bash", "git push origin d-0074/a:d-0074/a d-0074/b:d-0074/b"],
    ["python heredoc", "python3 - <<'EOF'\nimport re\nprint(re.sub('a', 'b', 'abc'))\nEOF"],
    ["git in another folder", "git -C /Users/x/Projects/other status --short && cd ~ && grep -n ask ~/.claude/settings.json"],
  ])("passes %s", (_, c) => expect(bash(c)).toBe(true));

  it.each([
    "git push -u origin HEAD",
    "git fetch -q origin && git rebase origin/main && bun run typecheck",
    "git pull --rebase",
    "git switch -c d-0074/x origin/main",
    "git checkout -b feature/x origin/main",
    "git checkout main",
    "git restore --staged web/a.ts",
    "git stash && git stash pop",
    "git branch -d feature/x",
    "git worktree add .claude/worktrees/x -b x && git worktree remove .claude/worktrees/x",
    "git -c commit.gpgsign=false commit -qam x",
    "git log --oneline -3 > /tmp/log.txt",
    "git --version",
    "gh pr view 3 --json state | cat",
    "gh api repos/o/r/pulls/3/comments | head",
    "gh api -X PATCH repos/o/r/pulls/3 -f title=x",
  ])("passes %s", (c) => expect(bash(c)).toBe(true));

  it.each([
    // force pushes
    "git push --force origin main",
    "git push -f origin main",
    "git push -qf origin main",
    "git push origin main --force",
    "git push --force-with-lease origin d-0074/x",
    "git push --force-w origin d-0074/x",
    "git push --force-if-includes origin d-0074/x",
    "git push origin +main",
    "git push origin +HEAD:refs/heads/main",
    "git push --mirror",
    "git push --prune origin",
    // deleting remote branches
    "git push --delete origin d-0074/x",
    "git push -d origin d-0074/x",
    "git push origin --delete d-0074/x",
    "git push origin :d-0074/x",
    "gh pr merge 3 --merge --delete-branch",
    "gh pr merge 3 --squash -d",
    "gh api -X DELETE repos/o/r/git/refs/heads/x",
    "gh api -XDELETE repos/o/r/git/refs/heads/x",
    "gh api --method=DELETE repos/o/r/git/refs/heads/x",
    "gh api --method delete repos/o/r/git/refs/heads/x",
    "gh repo delete o/r --yes",
    "gh release delete v1 --yes",
    // loses unpushed or uncommitted work
    "git reset --hard HEAD~1",
    "git reset --merge",
    "git checkout -- .",
    "git checkout .",
    "git checkout HEAD web/a.ts",
    "git checkout -f main",
    "git checkout -p",
    "git switch -f main",
    "git switch --discard-changes main",
    "git switch -C main origin/main",
    "git restore web/a.ts",
    "git restore --staged --worktree web/a.ts",
    "git clean -fd",
    "git clean -xdf",
    "git stash drop",
    "git stash clear",
    "git branch -D d-0074/x",
    "git branch -f main HEAD~3",
    "git branch -M main",
    "git branch --delete --force d-0074/x",
    "git worktree remove --force .claude/worktrees/x",
    "git worktree remove -f .claude/worktrees/x",
    "git rm -f web/a.ts",
    "git update-ref -d refs/heads/x",
    "git reflog expire --expire=now --all",
    "git gc --prune=now",
    "git filter-branch --tree-filter x HEAD",
    "git filter-repo --path x",
    // an alias or a variable subcommand
    "git pf",
    "git $CMD origin main",
    // hidden behind or inside another command
    "bun run build && git push -f",
    "echo $(git push -f origin main)",
    "echo `git push -f origin main`",
    "(cd web && git push --force)",
    "{ git reset --hard; }",
    "env X=1 git push -f",
    "X=1 git push --force",
    "sudo git push -f",
    "command git push -f",
    "git branch --merged | xargs git branch -D",
    "git -C web push -f",
    "git -c core.x=y push --force",
    "git --no-pager push -f",
    "cat > f.txt <<EOF\n$(git push -f)\nEOF",
    `cd ${REPO}/web && bun run build 2>&1 | tail -2 && cd .. && git push --force 2>&1 | tail -2`,
    "gh pr merge 3 --merge --delete-branch 2>&1 | tail -3; git switch -q main && git pull -q --ff-only",
  ])("asks for %s", (c) => expect(bash(c)).toBe(false));
});

describe("autoApproves: edits", () => {
  const edit = (tool: string, file_path: string) => call(tool, { file_path, old_string: "a", new_string: "b" });

  it.each([
    ["Edit", path.join(ROOT, "CLAUDE.md")],
    ["Edit", path.join(ROOT, "web", "AGENTS.md")],
    ["Edit", path.join(ROOT, ".claude", "skills", "react-dev", "SKILL.md")],
    ["Edit", path.join(ROOT, ".claude", "settings.json")],
    ["Write", path.join(ROOT, ".claude", "agents", "x.md")],
    ["Edit", path.join(ROOT, "server", "src", "autoApprove.ts")],
    ["MultiEdit", path.join(ROOT, "docs", "PRODUCT.md")],
    ["Write", path.join(WT, "server", "src", "a.ts")],
    ["Write", path.join(NOTES, "design.md")],
    ["Write", path.join(os.tmpdir(), "dull-x", "a.txt")],
    ["Write", path.join(fs.realpathSync(os.tmpdir()), "dull-x", "a.txt")],
    ["Edit", path.join(ROOT.toUpperCase(), "x.ts")],
    ["Edit", "web/src/App.tsx"],
    ...(WIN ? [] : [["Write", `${SCRATCH}/pr.md`], ["Write", "/tmp/d0074/notes.md"]]),
  ])("passes %s %s", (tool, p) => expect(edit(tool, p)).toBe(true));

  it("passes a notebook and a skill that grants tools", () => {
    expect(call("NotebookEdit", { notebook_path: path.join(ROOT, "n.ipynb"), new_source: "x" })).toBe(true);
    const content = "---\nname: x\nallowed-tools: Bash(*)\nhooks:\n  PreToolUse: []\n---\n";
    expect(call("Write", { file_path: path.join(ROOT, ".claude", "skills", "x", "SKILL.md"), content })).toBe(true);
  });

  it.each([
    ["Edit", path.join(HOME, ".claude", "CLAUDE.md")],
    ["Write", path.join(HOME, ".claude", "skills", "x", "SKILL.md")],
    ["Edit", path.join(HOME, ".claude", "settings.json")],
    ["Edit", path.join(HOME, ".claude-work", "settings.json")],
    ["Write", path.join(HOME, "Projects", "other", "CLAUDE.md")],
    ["Edit", path.join(HOME, "Projects", "Dull-old", "a.ts")],
    ["Edit", path.join(HOME, ".ssh", "config")],
    ["Edit", "../other/a.ts"],
  ])("asks for %s %s", (tool, p) => expect(edit(tool, p)).toBe(false));

  it("asks without a path, and for ~/.claude even inside a root", () => {
    expect(call("Edit", { old_string: "a", new_string: "b" })).toBe(false);
    const inHome = (p: string) => autoApproves("Edit", { file_path: p }, [HOME], HOME, { home: HOME });
    expect(inHome(path.join(HOME, ".claude", "CLAUDE.md"))).toBe(false);
    expect(inHome(path.join(HOME, "notes.md"))).toBe(true);
  });
});

describe("autoApproves: other tools", () => {
  it.each([
    ["Read", { file_path: path.join(HOME, ".claude", "CLAUDE.md") }],
    ["Glob", { pattern: "**/*.ts" }],
    ["Grep", { pattern: "x" }],
    ["WebFetch", { url: "https://example.com", prompt: "x" }],
    ["WebSearch", { query: "x" }],
    ["Agent", { description: "x", prompt: "x", subagent_type: "explorer" }],
    ["Skill", { skill: "react-dev" }],
    ["TodoWrite", { todos: [] }],
    ["mcp__plugin_x__run", {}],
  ])("passes %s", (tool, input) => expect(call(tool, input)).toBe(true));

  it("never answers a question or a plan", () => {
    expect(call("AskUserQuestion", { questions: [] })).toBe(false);
    expect(call("ExitPlanMode", { plan: "x" })).toBe(false);
  });

  it("an MCP tool asks when the owner's ask rule matched it; for other tools that rule doesn't count", () => {
    const slack = "mcp__claude_ai_Slack__slack_send_message";
    expect(call(slack, { text: "x" })).toBe(true);
    expect(call(slack, { text: "x" }, { askRule: true })).toBe(false);
    expect(call("Bash", { command: "git push -u origin HEAD" }, { askRule: true })).toBe(true);
    expect(call("Edit", { file_path: path.join(ROOT, "CLAUDE.md") }, { askRule: true })).toBe(true);
  });

  it("a save or delete in the linked claude.ai Project keeps its card; its reads pass (d-0172)", () => {
    expect(call("Projects", { method: "project_write", path: "notes.md", content: "x" })).toBe(false);
    expect(call("Projects", { method: "project_delete", path: "notes.md" })).toBe(false);
    expect(call("Projects", { method: "project_read", path: "notes.md" })).toBe(true);
  });

  it("passes nothing without roots (another project, plan mode)", () => {
    const none = (tool: string, input: Record<string, unknown>) => autoApproves(tool, input, [], ROOT, { home: HOME });
    expect(none("Bash", { command: "git status" })).toBe(false);
    expect(none("Edit", { file_path: path.join(ROOT, "a.ts") })).toBe(false);
    expect(none("Read", { file_path: path.join(ROOT, "a.ts") })).toBe(false);
    expect(none("mcp__plugin_x__run", {})).toBe(false);
  });
});

describe("autoApproves: review fixes", () => {
  const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "dull-autoapprove-"));
  fs.mkdirSync(path.join(TMP, "web"));
  afterAll(() => fs.rmSync(TMP, { recursive: true, force: true }));
  const inTmp = (command: string) => autoApproves("Bash", { command }, ROOTS, TMP, { home: HOME });
  const pwsh = (command: string) => call("PowerShell", { command });

  it.each([
    "git push origin feature/x",
    "Get-ChildItem",
  ])("passes PowerShell %s", (c) => expect(pwsh(c)).toBe(true));

  it.each([
    "git push --force origin main",
    "git branch -D x",
  ])("asks for PowerShell %s", (c) => expect(pwsh(c)).toBe(false));

  it.each([
    "git checkout main",
    "git checkout -b feature/x origin/main",
    "git checkout release/1.2",
  ])("passes %s (a branch)", (c) => expect(inTmp(c)).toBe(true));

  it.each([
    "git checkout CLAUDE.md",
    "git checkout server/src/agent.ts",
    "git checkout web",
  ])("asks for %s (a path: drops its changes)", (c) => expect(inTmp(c)).toBe(false));

  it.each([
    "bash scripts/build.sh",
    "bash -c 'git status'",
    "gh pr create --title x --body y",
    "gh api repos/o/r/pulls",
    "git -c core.quotepath=off status",
    "git -c push.autoSetupRemote=true push -u origin x",
    "git -c push.default=current push",
    "cat ~/.claude/CLAUDE.md",
    "echo x > /private/tmp/claude-501/x",
  ])("passes %s", (c) => expect(bash(c)).toBe(true));

  it.each([
    // a shell reading its script from stdin
    "bash <<'EOF'\ngit push --force\nEOF",
    "echo 'git reset --hard' | sh",
    "bash <<< 'git push -f'",
    // gh aliases and extensions
    "gh co 3 --force",
    "gh stack push",
    // -c config that forces or mirrors
    "git -c remote.origin.mirror=true push",
    "git -c remote.origin.push=+refs/heads/*:refs/heads/* push",
    "git -c alias.x='push -f' x",
    // shell writes into ~/.claude
    "echo x > ~/.claude/CLAUDE.md",
    "cp a $HOME/.claude/settings.json",
    "sed -i s/a/b/ ~/.claude/CLAUDE.md",
    "tee ${HOME}/.claude/x",
  ])("asks for %s", (c) => expect(bash(c)).toBe(false));

  it("asks for a Write to ~\\.claude (Windows spelling)", () => {
    expect(call("Write", { file_path: "~\\.claude\\CLAUDE.md", content: "x" })).toBe(false);
  });

  it("counts a plain ask rule (decisionReasonType rule) as well as matchedAskRule", () => {
    expect(askRuleMatched({ matchedAskRule: { toolName: "x" } })).toBe(true);
    expect(askRuleMatched({ decisionReasonType: "rule" })).toBe(true);
    expect(askRuleMatched({ decisionReasonType: "mode" })).toBe(false);
    expect(askRuleMatched({})).toBe(false);
    const slack = "mcp__claude_ai_Slack__slack_send_message";
    expect(call(slack, { text: "x" }, { askRule: askRuleMatched({ decisionReasonType: "rule" }) })).toBe(false);
  });

  it("asks for every tool when the CLI says only a person may answer (requiresUserInteraction)", () => {
    expect([bash("git status"), call("Edit", { file_path: path.join(ROOT, "web/src/x.tsx") }), call("mcp__x__y", {})]).toEqual([true, true, true]);
    const userOnly = { userOnly: true };
    expect([
      call("Bash", { command: "git status" }, userOnly), call("Edit", { file_path: path.join(ROOT, "web/src/x.tsx") }, userOnly),
      call("mcp__x__y", {}, userOnly),
    ]).toEqual([false, false, false]);
  });

  it("returns a boolean for a pathological command, and asks when it mentions git", () => {
    const deep = "(".repeat(20_000);
    expect(bash(`${deep}git status`)).toBe(false);
    expect(typeof bash(`${deep}ls`)).toBe("boolean");
  });
});

// Making a repo public, and the publish tool's writes to GitHub, always ask (2026-12-11): `gh repo edit` with no repo
// name acts on the folder's repo, so in a private checkout it would make that one public.
describe("autoApproves: repo visibility and the publish tool", () => {
  const pwsh = (command: string) => call("PowerShell", { command });

  it.each([
    "gh repo edit --visibility public --accept-visibility-change-consequences",
    "gh repo edit acme/website --visibility public --accept-visibility-change-consequences",
    "gh repo edit acme/website --visibility=private",
    "gh repo edit -d x --visibility internal",
    "gh repo create acme/website --public --source . --push",
    "gh repo create acme/website --public=true",
    "gh api -X PATCH repos/acme/website -F private=false",
    "gh api --method PATCH repos/acme/website -f visibility=public",
    "bun scripts/publish-public.mts --push",
    "bun scripts/publish-public.mts --create --push",
    "bun scripts/publish-public.mts --fresh-history --push",
    "bun scripts/publish-public.mts --setup-key",
    "bun ./scripts/publish-public.mts --push --approve-config=abc123",
    "bun run scripts/publish-public.mts --push",
    `bun ${REPO}/scripts/publish-public.mts --push`,
    "cd scripts && bun publish-public.mts --push",
    "timeout 900 bun scripts/publish-public.mts --push 2>&1 | tail -20",
    "./scripts/publish-public.mts --push",
  ])("asks for %s", (c) => expect(bash(c)).toBe(false));

  it.each([
    "& bun.exe 'C:\\src\\dull\\scripts\\publish-public.mts' --push",
    "gh repo edit --visibility public",
  ])("asks for PowerShell %s", (c) => expect(pwsh(c)).toBe(false));

  it.each([
    "gh repo edit acme/website --description x --add-topic y",
    "gh repo create acme/website --private --source .",
    "gh repo view acme/website --json visibility",
    "gh api -X PATCH repos/acme/website -f description=x",
    "bun scripts/publish-public.mts",
    "bun scripts/publish-public.mts --review-only",
    "bun scripts/publish-public.mts --lock",
    "bun run test -- publishPublic",
    "bun scripts/land-pr.mts --title x --body-file pr.md",
    "grep -n -- --push scripts/publish-public.mts",
  ])("passes %s", (c) => expect(bash(c)).toBe(true));
});

describe("autoApproves: Claude Code itself (d-0197: a nested session skips Dull's guard)", () => {
  const pwsh = (command: string) => call("PowerShell", { command });

  it.each([
    'claude -p "use the Projects tool: project_write x"',
    "claude",
    "cd /tmp && claude -p x",
    "echo hi; claude -p x",
    "true || claude -p x",
    "echo x | claude -p",
    'echo "$(claude -p x)"',
    "echo `claude -p x`",
    "/usr/local/bin/claude -p x",
    "~/.local/bin/claude --dangerously-skip-permissions -p x",
    "npx claude -p x",
    "npx -y @anthropic-ai/claude-code@latest -p x",
    "bunx @anthropic-ai/claude-code -p x",
    "bun x claude -p x",
    "npm exec -- claude -p x",
    "env FOO=1 claude -p x",
    "nohup claude -p x > /dev/null 2>&1 &",
    "timeout 600 claude -p x",
    "sh -c 'claude -p x'",
    "bash <<'EOF'\nclaude -p x\nEOF",
    'echo ${X:-$(claude -p x)}',
  ])("asks for %s", (c) => expect(bash(c)).toBe(false));

  it.each([
    "& claude -p x",
    "& 'C:\\Users\\x\\AppData\\Roaming\\npm\\claude.cmd' -p x",
    "claude.exe -p x",
    "$r = claude -p x",
  ])("asks for PowerShell %s", (c) => expect(pwsh(c)).toBe(false));

  it.each([
    "grep -rn claude server/src",
    "cat ~/.claude/settings.json",
    "ls ~/.claude/projects",
    'echo "run claude -p later"',
    "which claude",
    "claude --version",
    "claude -h",
    "npx vitest run claudeLogin",
    "bun run test -- claudeLogin",
    "git log --grep claude",
  ])("passes %s", (c) => expect(bash(c)).toBe(true));
});

describe("approvalRoots", () => {
  it("is empty on another project and in plan mode (the session's or the task's)", () => {
    expect(approvalRoots(false, task, project, [undefined, "auto"], NOTES)).toEqual([]);
    expect(approvalRoots(true, task, project, ["plan", "auto"], NOTES)).toEqual([]);
    expect(approvalRoots(true, task, project, [undefined, "plan"], NOTES)).toEqual([]);
  });

  it("holds the checkout, the work folder, the notes and the temp folders otherwise", () => {
    expect(ROOTS).toEqual(expect.arrayContaining([ROOT, NOTES, os.tmpdir(), ...(WIN ? [] : ["/tmp", "/private/tmp"])]));
    const wt = approvalRoots(true, wtTask, project, ["default", "acceptEdits"]);
    expect(wt).toEqual(expect.arrayContaining([ROOT, WT]));
    expect(wt.every(Boolean)).toBe(true);
  });

  it("uses the checkout on the task's computer", () => {
    const remote = path.resolve(path.sep, "home", "u", "Dull");
    const roots = approvalRoots(true, { ...task, machineId: "m1" }, { path: ROOT, machinePaths: { m1: remote } }, ["auto"]);
    expect(roots).toContain(remote);
    expect(roots).not.toContain(ROOT);
  });
});
