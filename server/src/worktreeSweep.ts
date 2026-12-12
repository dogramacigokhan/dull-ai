// Leftover git worktrees (d-0109; owner, 2026-12-03): coordinators ran sub-agents with Agent `isolation: "worktree"`,
// merged their branches and left the trees and branches behind, each with its own node_modules. Claude Code names such a
// tree `<repo>/.claude/worktrees/agent-<sdk task id>` on branch `worktree-agent-<id>`; Dull knows the sub-agent as
// `sub:<taskId>:<sdk task id>` (agents.ts subAgentId). This module:
// - lists a repo's worktrees through a bash probe (probe.ts runProbe: this PC's Git Bash or a paired machine's runner),
// - sorts them per task (report_progress's nudge, the task-end clean) or for a whole machine (the Dull agent's sweep),
// - removes one tree at a time with a bash script that re-checks it, unlinks its links first (git for Windows'
//   `git worktree remove` follows a node_modules junction and empties its target), renames it (on Windows that fails while
//   a process has its folder open; macOS and Linux rename a tree in use all the same), deletes it with its ignored files
//   and drops git's entry for it, then deletes its branch when nothing on it is lost.
// Pure parts first (unit-tested), then the glue over db and runProbe, then the two tools. Never imports agent.ts (agent.ts
// imports this module).
import fs from "node:fs";
import path from "node:path";
import { tool } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import type { Task } from "../../shared/types.ts";
import { folderOn, taskFolder, taskMachine } from "../../shared/folders.ts";
import { LOCAL_MACHINE } from "../../shared/runner.ts";
import { taskRef } from "../../shared/taskRef.ts";
import { addEvent, db } from "./store.ts";
import { runProbe } from "./probe.ts";
import { listMachines, machineName, machineOnline } from "./machines.ts";
import { clip, oneLine } from "./util.ts";

// ---------- scripts (bash 3.2 safe: no associative arrays, no mapfile) ----------
/** A value as one single-quoted bash word. */
const sq = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

const PRELUDE = [
  "export MSYS_NO_PATHCONV=1 GIT_OPTIONAL_LOCKS=0 LC_ALL=C",
  'g() { git -c core.quotepath=off -c core.fsmonitor=false "$@" 2>/dev/null </dev/null; }',
  // Commits on $1 that no other local branch ($2 = the one to leave out, "" = none) and no remote-tracking ref has; "" = unknown.
  'uniq_of() { if [ -n "$2" ]; then g rev-list --count "$1" --not --exclude="$2" --branches --remotes; else g rev-list --count "$1" --not --branches --remotes; fi; }',
  // Uncommitted files in tree $1; untracked links (a node_modules symlink or junction: [ -L ] is true for both) don't count.
  'dirty_of() {',
  '  s=$(g -C "$1" status --porcelain --untracked-files=normal) || return 1',
  "  n=0",
  '  while IFS= read -r l; do',
  '    [ -n "$l" ] || continue',
  '    case "$l" in "?? "*) p=${l:3}; p=${p%/}; if [ -L "$1/$p" ]; then continue; fi ;; esac',
  "    n=$((n+1))",
  '  done <<<"$s"',
  '  echo "$n"',
  "}",
  // git's worktree list, one field per NUL (-z: a path holding a line break can't fake a record); has_field: $1 is one of them
  // git before 2.36 has no -z (e.g. Ubuntu 22.04's 2.34): the line-based listing, its lines turned into NUL fields
  "wtl() { g worktree list --porcelain -z 2>/dev/null || g worktree list --porcelain | tr '\\n' '\\0'; }",
  `has_field() { while IFS= read -r -d '' f; do if [ "$f" = "$1" ]; then return 0; fi; done < <(wtl); return 1; }`,
];

/** Delete local branch $1 when nothing on it is lost (no tree has it, every commit on another branch or a remote). */
const DELETE_BRANCH = [
  'brres() { printf "branch\\t%s\\t%s\\t%s\\t%s\\n" "$1" "$2" "$3" "$4"; }',
  "delbranch() {",
  '  b=$1',
  '  if ! g show-ref --verify --quiet "refs/heads/$b"; then brres none gone "" "$b"; return 0; fi',
  '  if has_field "branch refs/heads/$b"; then brres kept checkedout "" "$b"; return 0; fi',
  '  u=$(uniq_of "refs/heads/$b" "$b")',
  '  if [ -z "$u" ]; then brres kept count "" "$b"; return 0; fi',
  '  if [ "$u" != 0 ]; then brres kept unique "$u" "$b"; return 0; fi',
  '  if g branch -D "$b" >/dev/null; then brres deleted "" "" "$b"; else brres kept failed "" "$b"; fi',
  "}",
];

/**
 * Lists the repo of the folder it runs in. Tab-separated records, the path or name last:
 * `common <git common dir>`, then per worktree (the main one first) `tree <head> <branch|""> <locked 0|1> <prunable 0|1>
 * <unique|""> <created epoch s|""> <dirty|""> <path>`, `trees-end`, with `branches` every local branch no tree has and
 * with no commit of its own (`branch <unique> <checked out 0|1> <name>`), and `end`. Not a repo: `norepo`, `end`.
 * unique = commits on its HEAD no other branch and no remote has; created = when git made it (its admin dir's commondir,
 * else the tree's .git file); dirty (with `dirty`) = uncommitted files, untracked links left out.
 */
export function listScript(opts: { dirty?: boolean; branches?: boolean } = {}): string {
  const lines = [
    ...PRELUDE,
    'common=$(g rev-parse --path-format=absolute --git-common-dir)',
    'if [ -z "$common" ]; then printf "norepo\\nend\\n"; exit 0; fi',
    'printf "common\\t%s\\n" "$common"',
    'mtime() { stat -c %Y "$1" 2>/dev/null || stat -f %m "$1" 2>/dev/null; }',
    "created_of() {",
    '  for a in "$common"/worktrees/*; do',
    '    gd=; [ -f "$a/gitdir" ] && IFS= read -r gd < "$a/gitdir"',
    '    if [ -n "$gd" ] && [ "$gd" = "$1/.git" ]; then mtime "$a/commondir"; return; fi',
    "  done",
    '  [ -f "$1/.git" ] && mtime "$1/.git"',
    "}",
    "first=1; wt=; tb=; nl=$'\\n'; cr=$'\\r'",
    "emit() {",
    '  [ -n "$wt" ] || return 0',
    // these records are lines: a tree whose path holds a line break is left out (never touched); the main one: nothing is
    '  case "$wt" in *"$nl"*|*"$cr"*) if [ "$first" = 1 ]; then printf "norepo\\nend\\n"; exit 0; fi; wt=; return 0 ;; esac',
    '  u=; c=; d=',
    '  if [ "$first" = 1 ]; then first=0',
    '  else',
    '    u=$(uniq_of "$head" "$br")',
    '    if [ "$prun" = 0 ]; then c=$(created_of "$wt")' + (opts.dirty ? '; d=$(dirty_of "$wt")' : "") + "; fi",
    "  fi",
    '  printf "tree\\t%s\\t%s\\t%s\\t%s\\t%s\\t%s\\t%s\\t%s\\n" "$head" "$br" "$lock" "$prun" "$u" "$c" "$d" "$wt"',
    "  wt=",
    "}",
    // tb: every checked-out branch, one per line (a branch name holds no line break)
    "while IFS= read -r -d '' l; do",
    '  case "$l" in',
    '    "worktree "*) emit; wt=${l:9}; head=; br=; lock=0; prun=0 ;;',
    '    "HEAD "*) head=${l:5} ;;',
    '    "branch refs/heads/"*) br=${l:18}; tb=$tb$br$nl ;;',
    '    locked|"locked "*) lock=1 ;;',
    '    prunable|"prunable "*) prun=1 ;;',
    "  esac",
    "done < <(wtl)",
    "emit",
    'printf "trees-end\\n"',
  ];
  if (opts.branches)
    lines.push(
      "g for-each-ref --format='%(refname)' refs/heads/ | while IFS= read -r r; do",
      '  b=${r#refs/heads/}; [ -n "$b" ] || continue',
      '  co=0; if printf "%s" "$tb" | grep -qxF -- "$b"; then co=1; fi',
      '  [ "$co" = 0 ] || continue',
      '  u=$(uniq_of "refs/heads/$b" "$b")',
      '  [ "$u" = 0 ] || continue',
      '  printf "branch\\t%s\\t%s\\t%s\\n" "$u" "$co" "$b"',
      "done",
    );
  lines.push('printf "end\\n"');
  return lines.join("\n") + "\n";
}

/**
 * Removes ONE worktree; run it in the repo's main folder, never inside the tree. It re-checks everything first: a listed,
 * non-main worktree of this repo on `branch` (null = detached), not locked, its `.git` a link into this repo at the
 * listed HEAD, no uncommitted file, no commit of its own. A tree whose folder is gone: git's entry for it is dropped.
 * Then it is renamed to `<path>.dull-removing` (on Windows that fails while a process has its folder open: kept,
 * untouched; macOS and Linux rename a tree in use all the same), its links are unlinked (depth ≤ 3: node_modules
 * junctions and symlinks; one that stays: renamed back, kept), it is deleted with its ignored files (node_modules, build
 * output, a copied .env) and only its own git entry is dropped (never `git worktree prune`: that drops every entry whose
 * folder is missing, e.g. a tree on an unmounted volume); its branch goes when nothing on it is lost. Prints
 * `result <removed|pruned|kept|partial> <code> <arg> <path>` and, for a tree with a branch, a `branch` record (DELETE_BRANCH).
 */
export function removeScript(tree: { path: string; branch: string | null }): string {
  return [
    ...PRELUDE,
    ...DELETE_BRANCH,
    `t=${sq(tree.path)}; want=${sq(tree.branch ?? "")}`,
    'res() { printf "result\\t%s\\t%s\\t%s\\t%s\\n" "$1" "$2" "$3" "$t"; }',
    'common=$(g rev-parse --path-format=absolute --git-common-dir)',
    'if [ -z "$common" ]; then res kept git ""; exit 0; fi',
    // git's entry for this tree only, once its .git is gone
    "drop_entry() {",
    '  for a in "$common"/worktrees/*; do',
    '    gd=; [ -f "$a/gitdir" ] && IFS= read -r gd < "$a/gitdir"',
    '    if [ -n "$gd" ] && [ "$gd" = "$t/.git" ] && [ ! -e "$gd" ] && [ ! -L "$gd" ]; then rm -rf "$a"; fi',
    "  done",
    "}",
    "n=0; at=0; cur=; head=; br=; lock=0; prun=0",
    "while IFS= read -r -d '' l; do",
    '  case "$l" in',
    '    "worktree "*) n=$((n+1)); cur=${l:9}; if [ "$cur" = "$t" ]; then at=$n; fi ;;',
    '    "HEAD "*) if [ "$cur" = "$t" ]; then head=${l:5}; fi ;;',
    '    "branch refs/heads/"*) if [ "$cur" = "$t" ]; then br=${l:18}; fi ;;',
    '    locked|"locked "*) if [ "$cur" = "$t" ]; then lock=1; fi ;;',
    '    prunable|"prunable "*) if [ "$cur" = "$t" ]; then prun=1; fi ;;',
    "  esac",
    "done < <(wtl)",
    'if [ "$n" = 0 ]; then res kept git ""; exit 0; fi',
    // gone meanwhile (an earlier run dropped its entry)
    'if [ "$at" = 0 ] && [ ! -e "$t" ]; then res pruned "" ""; if [ -n "$want" ]; then delbranch "$want"; fi; exit 0; fi',
    'if [ "$at" = 0 ]; then res kept unlisted ""; exit 0; fi',
    'if [ "$at" = 1 ]; then res kept main ""; exit 0; fi',
    'if [ "$br" != "$want" ]; then res kept branch "$br"; exit 0; fi',
    'if [ "$lock" = 1 ]; then res kept locked ""; exit 0; fi',
    'if [ "$prun" = 1 ] || [ ! -e "$t" ]; then',
    "  drop_entry",
    '  if has_field "worktree $t"; then res kept listed ""; exit 0; fi',
    '  res pruned "" ""',
    '  if [ -n "$br" ]; then delbranch "$br"; fi',
    "  exit 0",
    "fi",
    // the folder holds this repo's worktree at the listed HEAD (a reused path may hold another checkout)
    'if [ ! -f "$t/.git" ]; then res kept notlink ""; exit 0; fi',
    'if [ "$(g -C "$t" rev-parse --path-format=absolute --git-common-dir)" != "$common" ]; then res kept otherrepo ""; exit 0; fi',
    'if [ "$(g -C "$t" rev-parse HEAD)" != "$head" ]; then res kept head ""; exit 0; fi',
    'd=$(dirty_of "$t") || { res kept status ""; exit 0; }',
    'if [ "$d" != 0 ]; then res kept dirty "$d"; exit 0; fi',
    'u=$(uniq_of "$head" "$br")',
    'if [ -z "$u" ]; then res kept count ""; exit 0; fi',
    'if [ "$u" != 0 ]; then res kept unique "$u"; exit 0; fi',
    // renamed first (on Windows that fails while in use: then nothing in it changed; macOS and Linux rename it anyway),
    // then its links (one rm for all; rmdir for one rm left), and nothing is deleted while one remains (it is renamed back)
    'gone="$t.dull-removing"; i=0',
    'while [ -e "$gone" ] || [ -L "$gone" ]; do i=$((i+1)); gone="$t.dull-removing-$i"; done',
    'e=$(mv "$t" "$gone" 2>&1) || { res kept inuse "$(printf "%s" "$e" | head -1)"; exit 0; }',
    'find "$gone" -mindepth 1 -maxdepth 3 -type l -exec rm -f {} + 2>/dev/null',
    'left=$(find "$gone" -mindepth 1 -maxdepth 3 -type l 2>/dev/null)',
    'if [ -n "$left" ]; then',
    '  while IFS= read -r k; do rmdir "$k" 2>/dev/null; done <<<"$left"',
    '  k=$(find "$gone" -mindepth 1 -maxdepth 3 -type l 2>/dev/null | head -1)',
    '  if [ -n "$k" ]; then mv "$gone" "$t" 2>/dev/null; res kept unlink "${k#"$gone"/}"; exit 0; fi',
    "fi",
    'rm -rf "$gone" 2>/dev/null',
    "drop_entry",
    'if [ -e "$gone" ]; then res partial remains "$gone"; elif has_field "worktree $t"; then res partial entry "git\'s entry for it"; else res removed "" ""; fi',
    'if [ -n "$br" ]; then delbranch "$br"; fi',
  ].join("\n") + "\n";
}

/** Deletes the named local branches that no tree has and that have no commit of their own (one `branch` record each). */
export function branchScript(names: readonly string[]): string {
  return [...PRELUDE, ...DELETE_BRANCH, ...names.map((b) => `delbranch ${sq(b)}`)].join("\n") + "\n";
}

// ---------- parsing ----------
export interface Tree {
  /** As git prints it (forward slashes on Windows too). */
  path: string;
  head: string;
  /** null = detached HEAD (or none). */
  branch: string | null;
  locked: boolean;
  /** Its folder is gone: `git worktree prune` drops it. */
  prunable: boolean;
  /** Commits on its HEAD that no other branch and no remote has; null = not counted (the main tree) or unknown. */
  unique: number | null;
  /** When git made it (epoch ms); null = unknown. */
  created: number | null;
  /** Uncommitted files (untracked links left out); null = not counted. */
  dirty: number | null;
}

/** A local branch no tree has, with no commit of its own (listScript with `branches`). */
export interface Branch { name: string; unique: number; checkedOut: boolean }

export type Listing =
  | { repo: false }
  | { repo: true; common: string; trees: Tree[]; branches: Branch[]; /** the branch records were cut off */ cut: boolean };

const num = (s: string | undefined): number | null => (s && /^\d+$/.test(s) ? Number(s) : null);
/** Splits a record into `n` fields, the last one keeping any tab (a path). */
function fields(line: string, n: number): string[] {
  const parts = line.split("\t");
  return parts.length <= n ? parts : [...parts.slice(0, n - 1), parts.slice(n - 1).join("\t")];
}

/** listScript's output; null = cut off or unreadable (no `trees-end`, or no main tree). The first tree is the main one. */
export function parseList(output: string): Listing | null {
  const lines = output.replace(/\r\n?/g, "\n").split("\n");
  if (lines.includes("norepo")) return { repo: false };
  let common = "";
  let treesEnd = false;
  let end = false;
  const trees: Tree[] = [];
  const branches: Branch[] = [];
  for (const line of lines) {
    if (line === "trees-end") treesEnd = true;
    else if (line === "end") end = true;
    else if (line.startsWith("common\t")) common = line.slice(7);
    else if (line.startsWith("tree\t") && !treesEnd) {
      const [, head, branch, locked, prunable, unique, created, dirty, p] = fields(line, 9);
      if (!p) continue;
      const at = num(created);
      trees.push({
        path: p, head: head ?? "", branch: branch || null, locked: locked === "1", prunable: prunable === "1",
        unique: num(unique), created: at === null ? null : at * 1000, dirty: num(dirty),
      });
    } else if (line.startsWith("branch\t") && treesEnd) {
      const [, unique, checkedOut, name] = fields(line, 4);
      const u = num(unique);
      if (name && u !== null) branches.push({ name, unique: u, checkedOut: checkedOut === "1" });
    }
  }
  if (!treesEnd || !common || !trees.length) return null;
  return { repo: true, common, trees, branches, cut: !end };
}

export interface RemoveResult {
  path: string;
  state: "removed" | "pruned" | "kept" | "partial";
  /** kept: why; partial: what remains. */
  why: string;
  branch?: BranchResult;
}
export interface BranchResult { name: string; state: "deleted" | "kept" | "none"; why: string }

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

function keptWhy(code: string, arg: string): string {
  const n = Number(arg);
  switch (code) {
    case "unlisted": return "not a worktree of this repo";
    case "main": return "the main checkout";
    case "branch": return `its branch is now ${arg || "a detached HEAD"}`;
    case "locked": return "locked";
    case "notlink": return "its .git isn't a worktree link";
    case "otherrepo": return "its folder holds another repo's checkout";
    case "head": return "its HEAD isn't the one git lists";
    case "listed": return "its folder is gone but git still lists it";
    case "status": return "git status failed in it";
    case "dirty": return plural(n, "uncommitted file");
    case "count": return "couldn't count its commits";
    case "unique": return `${plural(n, "commit")} on no other branch or remote`;
    case "unlink": return `couldn't unlink ${arg}`;
    case "inuse": return `in use: couldn't rename it${arg ? ` (${clip(arg, 120)})` : ""}`;
    case "git": return "git worktree list failed";
    default: return code || "unknown";
  }
}

function branchWhy(state: string, code: string, arg: string): string {
  if (state === "deleted") return "";
  switch (code) {
    case "gone": return "already gone";
    case "checkedout": return "checked out in another worktree";
    case "count": return "couldn't count its commits";
    case "unique": return `${plural(Number(arg), "commit")} not merged`;
    case "failed": return "git branch -D failed";
    default: return code;
  }
}

function branchOf(line: string): BranchResult | null {
  const [, state, code, arg, name] = fields(line, 5);
  if (!name || !["deleted", "kept", "none"].includes(state)) return null;
  return { name, state: state as BranchResult["state"], why: branchWhy(state, code, arg ?? "") };
}

/** removeScript's output; null = no result record (it didn't run to the end). */
export function parseRemoved(output: string): RemoveResult | null {
  const lines = output.replace(/\r\n?/g, "\n").split("\n");
  const r = lines.find((l) => l.startsWith("result\t"));
  if (!r) return null;
  const [, state, code, arg, p] = fields(r, 5);
  if (!p || !["removed", "pruned", "kept", "partial"].includes(state)) return null;
  const out: RemoveResult = { path: p, state: state as RemoveResult["state"], why: state === "kept" ? keptWhy(code, arg ?? "") : state === "partial" ? arg ?? "" : "" };
  const b = lines.find((l) => l.startsWith("branch\t"));
  const branch = b ? branchOf(b) : null;
  if (branch) out.branch = branch;
  return out;
}

/** branchScript's output, one per branch. */
export const parseBranches = (output: string): BranchResult[] =>
  output.replace(/\r\n?/g, "\n").split("\n").filter((l) => l.startsWith("branch\t")).flatMap((l) => branchOf(l) ?? []);

// ---------- sorting ----------
/** The SDK task id when the path is Claude Code's isolated sub-agent tree `.../.claude/worktrees/agent-<id>`, else null. */
export function agentIdOf(treePath: string): string | null {
  return /[\\/]\.claude[\\/]worktrees[\\/]agent-([A-Za-z0-9_-]+)[\\/]*$/.exec(treePath)?.[1] ?? null;
}

/** For comparing paths: forward slashes, `..` resolved, no trailing slash, a drive path lower-cased. */
export function normPath(p: string): string {
  const s = path.posix.normalize(p.replace(/\\/g, "/")).replace(/(.)\/+$/, "$1");
  return /^[A-Za-z]:/.test(s) ? s.toLowerCase() : s;
}
const within = (inner: string, outer: string) => inner === outer || inner.startsWith(outer.endsWith("/") ? outer : `${outer}/`);

/** A sub-agent Dull knows, by its SDK task id. running = not done or failed. */
export interface AgentRef { taskId: string; running: boolean }
/** A task as the sorting needs it. active = its agents may still work in a tree (running or waiting). */
export interface TaskRef { id: string; num: number; startedAt: string | null; finishedAt: string | null; active: boolean }

export interface SortInput {
  /** listScript's trees, the main one first. */
  trees: Tree[];
  /** Never touched: every project folder on that computer and every task's own worktree (a tree holding one is kept). */
  protectedPaths: readonly string[];
  agents: ReadonlyMap<string, AgentRef>;
  /** Task scope: the task and the other tasks of its project on its computer; sweep: every task (owners and refs). */
  tasks: readonly TaskRef[];
  now: number;
}

/** A tree the task scope lists: one of its finished sub-agents' trees, or one made while it ran (and no other task did). */
export interface TaskLeftover { tree: Tree; kind: "agent" | "made" }

function isProtected(tree: Tree, protectedPaths: readonly string[]): boolean {
  const p = normPath(tree.path);
  return protectedPaths.some((x) => x && within(normPath(x), p));
}

/** [startedAt, finishedAt ?? now] holds `at`. */
const ranAt = (t: TaskRef, at: number, now: number) =>
  !!t.startedAt && Date.parse(t.startedAt) <= at && at <= (t.finishedAt ? Date.parse(t.finishedAt) : now);

/**
 * The task's leftovers. Never: the main tree, a protected one, a running sub-agent's. Its own finished sub-agents' agent
 * trees (removable at its end); other trees (no agent id) made while it ran and no other task of its group did (listed
 * only). Other tasks' agent trees and unknown agent ids are left alone.
 */
export function taskLeftovers(input: SortInput, taskId: string): TaskLeftover[] {
  const task = input.tasks.find((t) => t.id === taskId);
  const out: TaskLeftover[] = [];
  for (const tree of input.trees.slice(1)) {
    if (isProtected(tree, input.protectedPaths)) continue;
    const id = agentIdOf(tree.path);
    if (id) {
      const a = input.agents.get(id);
      if (a && a.taskId === taskId && !a.running) out.push({ tree, kind: "agent" });
      continue;
    }
    const at = tree.created;
    if (!task || at === null || !ranAt(task, at, input.now)) continue;
    if (input.tasks.some((o) => o.id !== taskId && ranAt(o, at, input.now))) continue;
    out.push({ tree, kind: "made" });
  }
  return out;
}

/**
 * clean_worktrees' targets: the task's finished sub-agents' trees and, of `paths` (relative to the repo's main folder, or
 * absolute), only trees taskLeftovers lists for this task; any other tree (another task's, or one made while another
 * task of its project ran) is refused with why.
 */
export function cleanTargets(input: SortInput, taskId: string, paths: readonly string[] = []): { targets: Tree[]; refused: string[] } {
  const main = input.trees[0];
  const leftovers = taskLeftovers(input, taskId);
  const mine = new Set(leftovers.map((x) => normPath(x.tree.path)));
  const targets = new Map(leftovers.filter((x) => x.kind === "agent").map((x) => [normPath(x.tree.path), x.tree]));
  const refused: string[] = [];
  for (const raw of paths) {
    const given = raw.trim();
    if (!given) continue;
    const abs = /^([A-Za-z]:)?[\\/]/.test(given) ? given : `${main.path}/${given.replace(/^\.\//, "")}`;
    const key = normPath(abs);
    const tree = input.trees.find((t) => normPath(t.path) === key);
    const id = tree ? agentIdOf(tree.path) : null;
    const a = id ? input.agents.get(id) : undefined;
    const why = !tree ? "not a worktree of this repo (git worktree list)"
      : tree === main ? "the main checkout"
      : isProtected(tree, input.protectedPaths) ? "a project folder or a task's own worktree (yours goes with remove_worktree)"
      : a?.running ? "its sub-agent still runs"
      : a && a.taskId !== taskId ? "another task's sub-agent tree"
      : !mine.has(key) ? "not this task's (only its finished sub-agents' trees and trees made while no other task of this project ran): " +
        "leave it and name it in your report; never remove it with raw git"
      : "";
    if (why) refused.push(`${given}: ${why}`);
    else targets.set(key, tree!);
  }
  return { targets: [...targets.values()], refused };
}

export interface SweepItem { tree: Tree; action: "remove" | "prune" | "keep"; why: string[] }

/** Trees with no known owner stay this long (a session outside Dull may still use one). */
export const UNOWNED_MS = 24 * 60 * 60_000;

/**
 * A whole repo's trees (the main one and protected ones left out). Removable: in `<main>/.claude/worktrees/`, not locked,
 * no uncommitted file, no commit of its own, its task not running, and with no known owner older than a day. A tree whose
 * folder is gone: prune. Everything else is kept with why.
 */
export function sweepItems(input: SortInput): SweepItem[] {
  const [main, ...rest] = input.trees;
  if (!main) return [];
  const home = `${normPath(main.path)}/.claude/worktrees`;
  const out: SweepItem[] = [];
  for (const tree of rest) {
    if (isProtected(tree, input.protectedPaths)) continue;
    const id = agentIdOf(tree.path);
    const a = id ? input.agents.get(id) : undefined;
    const owner = a ? input.tasks.find((t) => t.id === a.taskId) : undefined;
    const ref = owner ? taskRef(owner.num) : "a deleted task";
    if (a?.running) { out.push({ tree, action: "keep", why: [`its sub-agent still runs (${ref})`] }); continue; }
    if (tree.locked) { out.push({ tree, action: "keep", why: ["locked"] }); continue; }
    if (tree.prunable) { out.push({ tree, action: "prune", why: ["its folder is gone"] }); continue; }
    const why: string[] = [];
    const p = normPath(tree.path);
    if (!p.startsWith(`${home}/`) || p.slice(home.length + 1).includes("/")) why.push("outside .claude/worktrees");
    if (tree.dirty === null) why.push("uncommitted files not checked");
    else if (tree.dirty > 0) why.push(plural(tree.dirty, "uncommitted file"));
    if (tree.unique === null) why.push("couldn't count its commits");
    else if (tree.unique > 0) why.push(`${plural(tree.unique, "commit")} on no other branch or remote`);
    if (owner?.active) why.push(`belongs to running task ${ref}`);
    if (!owner) {
      const at = tree.created;
      // an unfinished task that ran when it was made may have made it (a coordinator's own git worktree add)
      const maker = at === null ? undefined : input.tasks.find((t) => !t.finishedAt && ranAt(t, at, input.now));
      if (at === null) why.push("age unknown, no known owner");
      else if (input.now - at < UNOWNED_MS) why.push("made in the last 24 h, no known owner");
      else if (maker) why.push(`made while ${taskRef(maker.num)} ran, which isn't finished`);
    }
    out.push({ tree, action: why.length ? "keep" : "remove", why });
  }
  return out;
}

/** Branches the merged list leaves out: a repo's usual base is never "left over". */
const BASE_BRANCHES = new Set(["main", "master", "develop", "trunk"]);

/**
 * listScript's branches (no tree, nothing of their own): stale = `worktree-agent-<id>` ones the sweep deletes, unless its
 * sub-agent still runs or its `agent-<id>` tree is still there (an agent that switched its tree to another branch);
 * merged = the others, listed only, base branches left out.
 */
export function sortBranches(branches: readonly Branch[], trees: readonly Tree[], agents: ReadonlyMap<string, AgentRef>): { stale: string[]; merged: string[] } {
  const treeIds = new Set(trees.flatMap((t) => agentIdOf(t.path) ?? []));
  const free = branches.filter((b) => !b.checkedOut && b.unique === 0);
  const stale: string[] = [];
  const merged: string[] = [];
  for (const b of free) {
    const id = /^worktree-agent-(.+)$/.exec(b.name)?.[1];
    if (id) { if (!agents.get(id)?.running && !treeIds.has(id)) stale.push(b.name); }
    else if (!BASE_BRANCHES.has(b.name)) merged.push(b.name);
  }
  return { stale, merged };
}

// ---------- texts ----------
/** The path as the nudge and rows show it: relative to the repo's main folder when inside it. */
export function shownPath(p: string, main: string): string {
  const a = p.replace(/\\/g, "/");
  const m = main.replace(/\\/g, "/").replace(/\/+$/, "");
  return normPath(a).startsWith(`${normPath(m)}/`) ? a.slice(m.length + 1) : a;
}

const mergedText = (t: Tree) =>
  t.prunable ? "folder gone" : t.unique === null ? "merge state unknown" : t.unique === 0 ? "merged" : `${plural(t.unique, "commit")} not merged`;

export const CLEAN_RULE =
  "Right after merging a worktree sub-agent's branch, call mcp__dull__clean_worktrees; for trees you made yourself, pass " +
  "their paths. Dull removes your finished sub-agents' clean, merged trees when the task ends.";

/** report_progress's extra text: the task's leftover trees, then the rule; "" when there are none. */
export function leftoverNudge(items: readonly TaskLeftover[], main: string): string {
  if (!items.length) return "";
  const lines = items.map(({ tree, kind }) =>
    `- ${shownPath(tree.path, main)} (${tree.branch ?? "detached"}, ${kind === "made" ? "made while this task ran: clean it only if you made it" : "finished sub-agent"}): ${mergedText(tree)}`);
  return [`[Dull] Git worktrees left from this task (${items.length}):`, ...lines, CLEAN_RULE].join("\n");
}

const branchText = (b: BranchResult | undefined) =>
  !b || b.state === "none" ? "" : b.state === "deleted" ? `, branch ${b.name} deleted` : `, branch ${b.name} kept (${b.why})`;

/** One result as a phrase: "removed .claude/worktrees/agent-x, branch … deleted", "kept …: 3 uncommitted files". */
export function resultPhrase(r: RemoveResult, main: string): string {
  const p = shownPath(r.path, main);
  switch (r.state) {
    case "removed": return `removed ${p}${branchText(r.branch)}`;
    case "pruned": return `pruned ${p} (its folder was gone)${branchText(r.branch)}`;
    case "partial": return `partly removed ${p}: ${shownPath(r.why, main)} remains${branchText(r.branch)}`;
    default: return `kept ${p}: ${r.why}`;
  }
}

/** The task feed row for a clean: "Worktrees: removed …; kept …: why". "" when there is nothing to tell. */
export function cleanedRow(results: readonly RemoveResult[], main: string): string {
  return results.length ? `Worktrees: ${results.map((r) => resultPhrase(r, main)).join("; ")}` : "";
}

/** One repo in the sweep report. */
export interface RepoSweep {
  main: string;
  items: SweepItem[];
  /** With remove: what each removal did (by tree path). */
  removed?: RemoveResult[];
  /** Stale `worktree-agent-*` branches (no tree, nothing of their own): deleted with remove, else listed. */
  stale: string[];
  staleResults?: BranchResult[];
  /** Other local branches with no tree and nothing of their own (names only, never deleted). */
  merged: string[];
  cut?: boolean;
}

const MAX_NAMES = 30;
const names = (xs: readonly string[]) => (xs.length > MAX_NAMES ? `${xs.slice(0, MAX_NAMES).join(", ")} and ${xs.length - MAX_NAMES} more` : xs.join(", "));

/** The sweep_worktrees answer: per repo what was (or would be) removed and what stays with why. */
export function sweepReport(machine: string, repos: readonly RepoSweep[], remove: boolean, problems: readonly string[] = []): string {
  const out: string[] = [`Worktrees on ${machine}${remove ? "" : " (report only: remove: true removes the removable ones)"}:`];
  for (const r of repos) {
    const lines: string[] = [];
    const done = new Map((r.removed ?? []).map((x) => [normPath(x.path), x]));
    for (const it of r.items) {
      const p = shownPath(it.tree.path, r.main);
      const res = done.get(normPath(it.tree.path));
      if (res) lines.push(`- ${resultPhrase(res, r.main)}`);
      else if (it.action === "keep") lines.push(`- kept ${p} (${it.tree.branch ?? "detached"}): ${it.why.join(", ")}`);
      else lines.push(`- ${it.action === "prune" ? "prunable" : "removable"}: ${p} (${it.tree.branch ?? "detached"})${it.action === "prune" ? ", its folder is gone" : ", clean and merged"}`);
    }
    if (r.staleResults) {
      const deleted = r.staleResults.filter((b) => b.state === "deleted").map((b) => b.name);
      const kept = r.staleResults.filter((b) => b.state === "kept");
      if (deleted.length) lines.push(`- deleted branches: ${names(deleted)}`);
      for (const b of kept) lines.push(`- kept branch ${b.name}: ${b.why}`);
    } else if (r.stale.length) lines.push(`- stale merged branches (deletable): ${names(r.stale)}`);
    if (r.merged.length) lines.push(`- other merged local branches with no worktree (not deleted): ${names(r.merged)}`);
    if (r.cut) lines.push("- (the branch list was cut off)");
    out.push(`${r.main}:`, ...(lines.length ? lines : ["- nothing left over"]));
  }
  if (!repos.length) out.push("No git repo in this computer's project folders.");
  out.push(...problems.map((p) => `! ${p}`));
  return out.join("\n");
}

// ---------- glue (db, runProbe) ----------
const NUDGE_PROBE_S = 8;
const LIST_PROBE_S = 300;
const REMOVE_PROBE_S = 600;

const FINISHED_AGENT = new Set(["done", "failed"]);

/** Dull's sub-agents by SDK task id (agents.ts subAgentId: `sub:<taskId>:<sdk id>`). */
function agentRefs(): Map<string, AgentRef> {
  const out = new Map<string, AgentRef>();
  for (const a of db.agents) {
    const m = a.role === "subagent" ? /^sub:([^:]+):(.+)$/.exec(a.id) : null;
    if (m) out.set(m[2], { taskId: m[1], running: !FINISHED_AGENT.has(a.status) });
  }
  return out;
}

const taskRefOf = (t: Task): TaskRef => ({
  id: t.id, num: t.num, startedAt: t.startedAt, finishedAt: t.finishedAt, active: t.status === "running" || t.status === "waiting",
});

/** Every project folder on that computer and every task's own worktree there (and a no-project task's folder). */
function protectedOn(machineId: string): string[] {
  const out: string[] = [];
  for (const p of db.projects) { const f = folderOn(p, machineId); if (f) out.push(f); }
  for (const t of db.tasks) {
    if (taskMachine(t) !== machineId) continue;
    if (t.worktreeAt) out.push(t.worktreeAt.path);
    if (!t.projectId && t.folder) out.push(t.folder);
  }
  return out;
}

/** The task and the other tasks of its project on its computer (a no-project task: those with its folder). */
function groupOf(t: Task): TaskRef[] {
  const m = taskMachine(t);
  return db.tasks
    .filter((x) => x.id === t.id || (t.projectId ? x.projectId === t.projectId && taskMachine(x) === m : !x.projectId && !!t.folder && x.folder === t.folder))
    .map(taskRefOf);
}

/**
 * This PC, without spawning anything: whether the folder's repo has linked worktrees (git's `<common>/worktrees` has an
 * entry; a folder in a linked worktree: yes). false = none, or not in a repo: no listing needed (most reports). null =
 * can't tell: list.
 */
export function linkedTreesHere(folder: string): boolean | null {
  try {
    for (let dir = path.resolve(folder); ; ) {
      const dotGit = path.join(dir, ".git");
      const st = fs.statSync(dotGit, { throwIfNoEntry: false });
      if (st?.isFile()) return true;
      if (st?.isDirectory()) {
        const admin = path.join(dotGit, "worktrees");
        return fs.existsSync(admin) && fs.readdirSync(admin).length > 0;
      }
      const up = path.dirname(dir);
      if (up === dir) return false;
      dir = up;
    }
  } catch {
    return null;
  }
}

/**
 * Where the task's probes run: its computer and its project's folder there (a no-project task: its folder); null = none.
 * Never the task's own worktree (Task.worktreeAt, the same repo): on Windows a probe's cwd inside it would block its removal.
 */
function placeOf(taskId: string): { t: Task; machineId: string; folder: string } | null {
  const t = db.tasks.find((x) => x.id === taskId);
  if (!t) return null;
  const project = t.projectId ? db.projects.find((p) => p.id === t.projectId) : null;
  const folder = taskFolder({ ...t, worktreeAt: undefined }, project);
  return folder ? { t, machineId: taskMachine(t), folder } : null;
}

/** One listing; a string = why it failed. */
async function listOn(machineId: string, folder: string, opts: { dirty?: boolean; branches?: boolean }, timeoutSec: number, taskId?: string): Promise<Listing | string> {
  const r = await runProbe(machineId, folder, listScript(opts), timeoutSec, { taskId, keep: "head" });
  const listing = parseList(r.output);
  if (listing) return listing;
  return r.ok ? "the worktree listing was cut off" : clip(oneLine(r.output || (r.timedOut ? `timed out after ${timeoutSec} s` : `exit ${r.exitCode}`)), 300);
}

/** Removal work runs one at a time per computer (a listing first, inside the same turn, so it sees the last removal). */
const chains = new Map<string, Promise<unknown>>();
function onMachine<T>(machineId: string, run: () => Promise<T>): Promise<T> {
  const next = (chains.get(machineId) ?? Promise.resolve()).then(run);
  chains.set(machineId, next.catch(() => {}));
  return next;
}

async function removeOn(machineId: string, main: string, tree: Tree, taskId?: string): Promise<RemoveResult> {
  const r = await runProbe(machineId, main, removeScript(tree), REMOVE_PROBE_S, { taskId });
  return parseRemoved(r.output) ?? {
    path: tree.path, state: "kept",
    why: `the removal didn't finish (${clip(oneLine(r.output || (r.timedOut ? `timed out after ${REMOVE_PROBE_S} s` : `exit ${r.exitCode}`)), 200)})`,
  };
}

/** A failing nudge listing is logged once per task and reason (it runs at every milestone). */
const logged = new Set<string>();
function logOnce(taskId: string, text: string) {
  const key = `${taskId} ${text}`;
  if (logged.has(key)) return;
  if (logged.size > 500) logged.clear();
  logged.add(key);
  console.error(`[${taskId}] ${text}`);
}

/**
 * report_progress's nudge (every report but a pending one): the task's leftover trees (taskLeftovers) and the rule. "" when
 * there are none, the task has no folder or isn't in a git repo, or the listing fails (logged).
 */
export async function leftoverNudgeFor(taskId: string): Promise<string> {
  const at = placeOf(taskId);
  if (!at || (at.machineId === LOCAL_MACHINE && linkedTreesHere(at.folder) === false)) return "";
  try {
    const l = await listOn(at.machineId, at.folder, {}, NUDGE_PROBE_S, taskId);
    if (typeof l === "string") { logOnce(taskId, `worktree listing: ${l}`); return ""; }
    if (!l.repo) return "";
    const items = taskLeftovers({ trees: l.trees, protectedPaths: protectedOn(at.machineId), agents: agentRefs(), tasks: groupOf(at.t), now: Date.now() }, taskId);
    return leftoverNudge(items, l.trees[0].path);
  } catch (e: any) {
    console.error(`[${taskId}] worktree nudge: ${e?.message ?? e}`);
    return "";
  }
}

export interface Cleaned {
  results: RemoveResult[];
  /** Explicit paths that weren't removed before any git ran, with why. */
  refused: string[];
  /** The task feed row ("" = nothing removed or kept). */
  row: string;
  /** The tool's answer. */
  text: string;
}

/**
 * Right before a removal (each can take minutes, so the listing's view goes stale): why the tree stays now, "" = it goes.
 * Its sub-agent runs again (SendMessage resumed it), it became protected, or (endOf: the task-end clean) the task runs again.
 */
function staysNow(tree: Tree, machineId: string, endOf?: string): string {
  const id = agentIdOf(tree.path);
  if (id && agentRefs().get(id)?.running) return "its sub-agent runs again";
  if (isProtected(tree, protectedOn(machineId))) return "a project folder or a task's own worktree";
  const t = endOf ? db.tasks.find((x) => x.id === endOf) : undefined;
  return t && taskRefOf(t).active ? "the task runs again" : "";
}

/**
 * Removes the task's finished sub-agents' trees (clean and merged ones; the script keeps the rest, saying why) and, with
 * `paths`, the trees named that are this task's (cleanTargets: never another task's). One at a time per computer, each
 * checked again right before its removal (staysNow; atEnd: the task-end clean, which also stops for a task that runs again).
 */
export function cleanTaskTrees(taskId: string, opts: { paths?: readonly string[]; atEnd?: boolean } = {}): Promise<Cleaned> {
  const at = placeOf(taskId);
  const fail = (text: string): Cleaned => ({ results: [], refused: [], row: "", text });
  if (!at) return Promise.resolve(fail("This task has no folder, so it has no worktrees to clean."));
  return onMachine(at.machineId, async () => {
    const l = await listOn(at.machineId, at.folder, { dirty: true }, LIST_PROBE_S, taskId);
    if (typeof l === "string") return fail(`Couldn't list the worktrees: ${l}`);
    if (!l.repo) return fail(`${at.folder} isn't in a git repo.`);
    const main = l.trees[0].path;
    const { targets, refused } = cleanTargets(
      { trees: l.trees, protectedPaths: protectedOn(at.machineId), agents: agentRefs(), tasks: groupOf(at.t), now: Date.now() }, taskId, opts.paths);
    const results: RemoveResult[] = [];
    for (const tree of targets) {
      const why = staysNow(tree, at.machineId, opts.atEnd ? taskId : undefined);
      results.push(why ? { path: tree.path, state: "kept", why } : await removeOn(at.machineId, main, tree, taskId));
    }
    const row = cleanedRow(results, main);
    const text = [
      row || "No worktree of this task's finished sub-agents to clean.",
      ...refused.map((r) => `Not removed: ${r}`),
    ].join("\n");
    return { results, refused, row, text };
  });
}

/** The last task-end row per task: the same row again (a tree kept for the same reason) isn't added twice. */
const lastRows = new Map<string, string>();

/** A turn ended done or review: the task's finished sub-agents' clean, merged trees go; a row when something was removed or kept. */
export async function cleanAtTaskEnd(taskId: string): Promise<void> {
  if (!db.agents.some((a) => a.role === "subagent" && a.taskId === taskId && FINISHED_AGENT.has(a.status))) return;
  const at = placeOf(taskId);
  if (!at || (at.machineId === LOCAL_MACHINE && linkedTreesHere(at.folder) === false)) return;
  try {
    const r = await cleanTaskTrees(taskId, { atEnd: true });
    if (!r.row || lastRows.get(taskId) === r.row || !db.tasks.some((t) => t.id === taskId)) return;
    lastRows.set(taskId, r.row);
    addEvent(taskId, { kind: "system", text: r.row });
  } catch (e: any) {
    console.error(`[${taskId}] worktree clean at the task's end: ${e?.message ?? e}`);
  }
}

/**
 * Every project folder on that computer (one listing per repo: folders of one repo share its common dir), sorted by
 * sweepItems. With remove: the removable trees go (removeScript re-checks each), prunable entries are pruned, and stale
 * `worktree-agent-*` branches with no tree and nothing of their own are deleted. Returns the report text.
 */
export function sweepMachine(machineId: string, opts: { remove?: boolean } = {}): Promise<string> {
  const name = machineName(machineId);
  if (!machineOnline(machineId)) return Promise.resolve(`${name} is offline: nothing was listed.`);
  return onMachine(machineId, async () => {
    const folders = [...new Set(db.projects.flatMap((p) => folderOn(p, machineId) ?? []))];
    const seen = new Set<string>();
    const repos: RepoSweep[] = [];
    const problems: string[] = [];
    const guarded = protectedOn(machineId);
    for (const folder of folders) {
      const l = await listOn(machineId, folder, { dirty: true, branches: true }, LIST_PROBE_S);
      if (typeof l === "string") { problems.push(`${folder}: ${l}`); continue; }
      if (!l.repo || seen.has(normPath(l.common))) continue;
      seen.add(normPath(l.common));
      const items = sweepItems({ trees: l.trees, protectedPaths: guarded, agents: agentRefs(), tasks: db.tasks.map(taskRefOf), now: Date.now() });
      const main = l.trees[0].path;
      const { stale, merged } = sortBranches(l.branches, l.trees, agentRefs());
      const repo: RepoSweep = { main, items, stale, merged, cut: l.cut };
      if (opts.remove) {
        repo.removed = [];
        for (const it of items) {
          if (it.action === "keep") continue;
          // sorted again right before its removal: a task or its sub-agent may run again while earlier ones take minutes
          const now = sweepItems({ trees: [l.trees[0], it.tree], protectedPaths: protectedOn(machineId), agents: agentRefs(), tasks: db.tasks.map(taskRefOf), now: Date.now() })[0];
          repo.removed.push(!now || now.action === "keep"
            ? { path: it.tree.path, state: "kept", why: now?.why.join(", ") || "a project folder or a task's own worktree" }
            : await removeOn(machineId, main, it.tree));
        }
        const go = sortBranches(l.branches, l.trees, agentRefs()).stale;
        if (go.length) {
          const r = await runProbe(machineId, main, branchScript(go), LIST_PROBE_S);
          repo.staleResults = parseBranches(r.output);
          if (!r.ok && !repo.staleResults.length) problems.push(`${main}: deleting stale branches failed (${clip(oneLine(r.output), 200)})`);
        }
      }
      repos.push(repo);
    }
    return sweepReport(name, repos, !!opts.remove, problems);
  });
}

// ---------- tools ----------
const reply = (text: string, isError = false) => ({ content: [{ type: "text" as const, text }], ...(isError ? { isError: true } : {}) });

/** Every coordinator (agent.ts dullServer): clean its finished sub-agents' trees, and trees it made itself. */
export const cleanWorktreesTool = (taskId: string) =>
  tool("clean_worktrees",
    "Remove this task's finished sub-agents' git worktrees (Agent isolation \"worktree\": .claude/worktrees/agent-<id>) that " +
    "are clean and merged, and their merged branches, unlinking node_modules junctions and symlinks first (git worktree " +
    "remove would empty a junction's target on Windows). paths: trees you made yourself (relative to the repo or absolute); " +
    "another task's tree is refused. It keeps a tree with uncommitted files or unmerged commits and says why; its ignored " +
    "files (node_modules, build output, .env.local) are deleted with it. Only Windows keeps a tree a process still uses: on " +
    "macOS and Linux stop what runs in it first. Call it right after merging a worktree sub-agent's branch.",
    { paths: z.array(z.string()).optional().describe("Worktrees you made yourself while this task ran, e.g. \".claude/worktrees/my-tree\" (git worktree list shows them)") },
    async ({ paths }) => {
      const r = await cleanTaskTrees(taskId, { paths });
      if (r.row) addEvent(taskId, { kind: "system", text: r.row });
      return reply(r.text);
    });

/** The Dull agent (dullAgent.ts appServer): a machine-wide report of leftover worktrees, or their removal. */
export const sweepWorktreesTool = () =>
  tool("sweep_worktrees",
    "Leftover git worktrees in every project's repo on one computer: what is removable (clean, merged, in " +
    ".claude/worktrees, no running task or sub-agent, no-owner ones older than a day) and what stays with why, plus merged " +
    "local branches with no worktree. Report only by default; remove: true removes the removable trees (node_modules links " +
    "unlinked first), prunes entries whose folder is gone and deletes stale merged worktree-agent-* branches.",
    {
      machine: z.string().optional().describe("A computer's name or id (default this one)"),
      remove: z.boolean().optional().describe("true = remove what is removable; default report only"),
    },
    async (a) => {
      const want = a.machine?.trim().toLowerCase();
      const m = want ? listMachines().find((x) => x.id.toLowerCase() === want || x.name.toLowerCase() === want || (want === "local" && x.id === LOCAL_MACHINE)) : undefined;
      if (want && !m) return reply(`No computer "${a.machine}". Computers: ${listMachines().map((x) => `${x.name} (${x.id})`).join(", ")}.`, true);
      return reply(await sweepMachine(m?.id ?? LOCAL_MACHINE, { remove: !!a.remove }));
    });
