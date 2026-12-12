// A task's git worktree, made the way Claude Code's --worktree makes one (layout, branch, `worktree` settings), with no model call.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile, type ExecFileException } from "node:child_process";
import { isSafeBranch } from "../../shared/params.ts";
import type { TaskWorktree } from "../../shared/types.ts";
import { syncSpawn } from "./syncSpawn.ts";
import { clip, oneLine } from "./util.ts";

export interface WorktreeSettings {
  sparsePaths?: string[];
  symlinkDirectories?: string[];
  baseRef?: "fresh" | "head";
}

export interface CreateWorktreeOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
  fetchTimeoutMs?: number;
  claudeDir?: string;
  fallbackName?: string;
  base?: string;
  branch?: string;
  cleanup?: TaskWorktree["cleanup"];
}

export interface CreatedWorktree {
  worktree: TaskWorktree;
  note?: string;
  row: string;
}

const WORKTREES = path.join(".claude", "worktrees");
const BRANCH_PREFIX = "worktree-";
const NAME_MAX = 40;

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

function cleanPaths(v: unknown): string[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const paths = v
    .filter((p): p is string => typeof p === "string")
    .map((p) => p.trim().replace(/\\/g, "/").replace(/^(\.?\/)+/, "").replace(/\/+$/, ""))
    .filter((p) => p && p !== "." && !p.split("/").includes(".."));
  return paths.length || !v.length ? [...new Set(paths)] : undefined;
}

export function resolveWorktreeSettings(sources: unknown[]): WorktreeSettings {
  const blocks = sources.flatMap((s) => (isObject(s) && isObject(s.worktree) ? [s.worktree] : []));
  const out: WorktreeSettings = {};
  for (const key of ["sparsePaths", "symlinkDirectories"] as const) {
    const paths = blocks.map((b) => cleanPaths(b[key])).find((p) => p !== undefined);
    if (paths?.length) out[key] = paths;
  }
  const baseRef = blocks.map((b) => b.baseRef).find((v) => v === "fresh" || v === "head");
  if (baseRef) out.baseRef = baseRef;
  return out;
}

export function settingsFiles(folder: string, toplevel: string, claudeDir = defaultClaudeDir()): string[] {
  const at = (dir: string) => [path.join(dir, ".claude", "settings.local.json"), path.join(dir, ".claude", "settings.json")];
  return [...at(folder), ...(path.resolve(toplevel) === path.resolve(folder) ? [] : at(toplevel)), path.join(claudeDir, "settings.json")];
}

export function readWorktreeSettings(folder: string, toplevel: string, claudeDir?: string): WorktreeSettings {
  const read = (file: string): unknown => {
    try {
      return JSON.parse(fs.readFileSync(file, "utf8"));
    } catch {
      return undefined;
    }
  };
  return resolveWorktreeSettings(settingsFiles(folder, toplevel, claudeDir).map(read));
}

const defaultClaudeDir = () => process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude");

function slug(text: string): string {
  let s = text
    .normalize("NFKD")
    .replace(/[̀-ͯ'’]/g, "")
    .split(/\b([A-Z][A-Z0-9]+-\d+)\b/)
    .map((part, i) => (i % 2 ? part : part.toLowerCase()))
    .join("")
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/([-._])[-._]+/g, "$1")
    .replace(/^[-._]+|[-._]+$/g, "");
  if (s.length > NAME_MAX) {
    s = s.slice(0, NAME_MAX);
    const cut = s.lastIndexOf("-");
    s = (cut >= NAME_MAX / 2 ? s.slice(0, cut) : s).replace(/[-._]+$/, "");
  }
  return s.replace(/\.lock$/i, "-lock");
}

export function worktreeName(title: string, fallback = "task"): string {
  return slug(title) || slug(fallback) || "task";
}

export function uniqueName(name: string, taken: Iterable<string>): string {
  const lower = new Set([...taken].map((t) => t.toLowerCase()));
  let out = name;
  for (let i = 2; lower.has(out.toLowerCase()); i++) out = `${name}-${i}`;
  return out;
}

export function folderInWorktree(toplevel: string, folder: string, worktreePath: string): string | null {
  const rel = path.relative(toplevel, folder);
  return rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel) ? null : path.join(worktreePath, rel);
}

export function sparseCovers(rel: string, sparsePaths: string[]): boolean {
  return !rel || sparsePaths.some((p) => rel === p || rel.startsWith(`${p}/`) || p.startsWith(`${rel}/`));
}

export function worktreeRow(wt: TaskWorktree, note?: string): string {
  const parts = [`Worktree: .claude/worktrees/${path.basename(wt.path)}`, `branch ${wt.branch}`, `from ${wt.base}`];
  if (wt.sparsePaths?.length) parts.push(`sparse: ${wt.sparsePaths.join(", ")}`);
  if (note) parts.push(note);
  return parts.join(" · ");
}

function gitEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: "0" };
  for (const k of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR"]) delete env[k];
  return env;
}

/** The repo's root in this OS's path form (git prints C:/… on Windows), or null outside a repo. */
export function gitToplevel(folder: string): string | null {
  const r = syncSpawn("git", ["-C", folder, "rev-parse", "--show-toplevel"], {
    encoding: "utf8", env: gitEnv(), timeout: 5000, stdio: ["ignore", "pipe", "ignore"], windowsHide: true,
  });
  const top = r.status === 0 ? r.stdout.trim() : "";
  return top ? path.resolve(top) : null;
}

type Git = (args: string[], timeout?: number) => Promise<string>;

const stopped = () => Object.assign(new Error("Stopped while creating the worktree"), { name: "AbortError" });

function gitFailure(args: string[], stderr: string, err: ExecFileException, timeout: number): Error {
  const what = `git ${args.slice(0, 2).filter((a) => !a.startsWith("-")).join(" ")}`;
  if (err.code === "ENOENT") return new Error("git is not installed or not on PATH");
  if (err.killed) return new Error(`${what} timed out after ${Math.round(timeout / 1000)} s`);
  const lines = stderr.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const fatal = lines.filter((l) => /^(fatal|error):/.test(l)).map((l) => l.replace(/^(fatal|error):\s*/, ""));
  return new Error(`${what} failed: ${clip(oneLine((fatal.length ? fatal : lines).join(" ") || err.message), 400)}`);
}

function gitIn(cwd: string, o: { timeout: number; signal?: AbortSignal; raw?: boolean }): Git {
  return (args, timeout = o.timeout) =>
    new Promise((resolve, reject) => {
      const opts = { env: gitEnv(), timeout, signal: o.signal, maxBuffer: 64 << 20, windowsHide: true };
      execFile("git", ["-C", cwd, ...args], opts, (err, stdout, stderr) => {
        if (!err) resolve(o.raw ? String(stdout) : String(stdout).trim());
        else reject(o.signal?.aborted ? stopped() : gitFailure(args, String(stderr), err, timeout));
      });
    });
}

const refExists = (git: Git, ref: string) => git(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]).then(() => true, () => false);

async function originDefault(git: Git): Promise<string | null> {
  const head = await git(["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"]).catch(() => "");
  if (head) return head;
  for (const b of ["main", "master"]) if (await refExists(git, `refs/remotes/origin/${b}`)) return `origin/${b}`;
  return null;
}

type Base = { base: string; note?: string };

async function resolveBase(git: Git, baseRef: WorktreeSettings["baseRef"], fetchTimeout: number, signal?: AbortSignal): Promise<Base> {
  if (baseRef === "head") return { base: "HEAD" };
  if (!(await git(["remote"])).split(/\s+/).includes("origin")) return { base: "HEAD", note: "no origin remote" };
  const ref = await originDefault(git);
  if (!ref) return { base: "HEAD", note: "origin's default branch is unknown here" };
  return fetchOrigin(git, ref, fetchTimeout, signal);
}

async function givenBase(git: Git, base: string, fetchTimeout: number, signal?: AbortSignal): Promise<Base> {
  if (/^-|\s/.test(base)) throw new Error(`Not a valid base: ${base}`);
  if (base.startsWith("origin/") && isSafeBranch(base.slice("origin/".length))) return fetchOrigin(git, base, fetchTimeout, signal);
  if (!(await refExists(git, base))) throw new Error(`The base ${base} is not a commit in this repository`);
  return { base };
}

async function fetchOrigin(git: Git, ref: string, fetchTimeout: number, signal?: AbortSignal): Promise<Base> {
  const branch = ref.slice("origin/".length);
  try {
    await git(["fetch", "--no-tags", "origin", `+refs/heads/${branch}:refs/remotes/${ref}`], fetchTimeout);
    return { base: ref };
  } catch (e) {
    if (signal?.aborted) throw e;
    const why = clip((e as Error).message, 200);
    if (!(await refExists(git, ref))) throw new Error(`Could not fetch ${ref} and there is no local copy of it: ${why}`);
    return { base: ref, note: `could not fetch ${ref} (${why}), so from the local copy` };
  }
}

async function takenNames(git: Git, dir: string): Promise<string[]> {
  const dirs = fs.existsSync(dir) ? fs.readdirSync(dir) : [];
  const lines = (args: string[]) => git(args).then((out) => out.split(/\r?\n/).filter(Boolean));
  const registered = (await lines(["worktree", "list", "--porcelain"])).filter((l) => l.startsWith("worktree ")).map((l) => path.basename(l.slice(9)));
  const prefix = `refs/heads/${BRANCH_PREFIX}`;
  const branches = (await lines(["for-each-ref", "--format=%(refname)", "refs/heads/"])).filter((r) => r.startsWith(prefix)).map((r) => r.slice(prefix.length));
  return [...dirs, ...registered, ...branches];
}

const lexists = (p: string) => {
  try {
    fs.lstatSync(p);
    return true;
  } catch {
    return false;
  }
};

export async function createWorktree(folder: string, title: string, opts: CreateWorktreeOptions = {}): Promise<CreatedWorktree> {
  const o = { timeout: opts.timeoutMs ?? 300_000, signal: opts.signal };
  if (o.signal?.aborted) throw stopped();
  let real: string;
  try {
    real = fs.realpathSync.native(folder);
  } catch {
    throw new Error(`Folder not found: ${folder}`);
  }
  const git = gitIn(real, o);
  const toplevel = path.resolve(
    await git(["rev-parse", "--show-toplevel"]).catch((e) => {
      throw o.signal?.aborted ? e : new Error(`Not in a git repository: ${folder}`);
    }),
  );
  const common = path.resolve(real, await git(["rev-parse", "--path-format=absolute", "--git-common-dir"]));
  const mainRoot = path.basename(common) === ".git" ? path.dirname(common) : toplevel;
  const rel = path.relative(toplevel, real).split(path.sep).join("/");
  const settings = readWorktreeSettings(real, toplevel, opts.claudeDir);
  const sparse = settings.sparsePaths;
  if (sparse && !sparseCovers(rel, sparse)) {
    throw new Error(`The sparse checkout (worktree.sparsePaths: ${sparse.join(", ")}) leaves out the task folder ${rel}: add it to worktree.sparsePaths in the Claude settings`);
  }

  if (opts.branch !== undefined) {
    if (!isSafeBranch(opts.branch)) throw new Error(`Not a valid branch name: ${opts.branch}`);
    if (await refExists(git, `refs/heads/${opts.branch}`)) throw new Error(`Branch ${opts.branch} already exists`);
  }

  const fetchTimeout = opts.fetchTimeoutMs ?? 180_000;
  const { base, note } = opts.base
    ? await givenBase(git, opts.base, fetchTimeout, o.signal)
    : await resolveBase(git, settings.baseRef, fetchTimeout, o.signal);
  const name = uniqueName(worktreeName(title, opts.fallbackName), await takenNames(git, path.join(mainRoot, WORKTREES)));
  const wt = path.join(mainRoot, WORKTREES, name);
  const branch = opts.branch ?? BRANCH_PREFIX + name;
  const taskFolder = folderInWorktree(toplevel, real, wt);
  if (!taskFolder) throw new Error(`The task folder ${folder} is outside its git checkout ${toplevel}`);

  let added = false;
  try {
    if (sparse) {
      await git(["worktree", "add", "--no-track", "--no-checkout", "-b", branch, wt, base]);
      added = true;
      const inWt = gitIn(wt, o);
      await inWt(["sparse-checkout", "set", "--cone", "--", ...sparse]);
      await inWt(["read-tree", "-mu", "HEAD"]);
    } else {
      await git(["worktree", "add", "--no-track", "-b", branch, wt, base]);
      added = true;
    }
    if (!fs.existsSync(taskFolder)) throw new Error(`The task folder ${rel} is not in the new worktree (is it tracked in git?)`);
  } catch (e) {
    // Only what this call made: a failed add may have hit another task's worktree or branch of the same name.
    if (added) {
      const cleanup = gitIn(real, { timeout: 60_000 });
      await cleanup(["worktree", "remove", "--force", wt]).catch(() => {});
      await cleanup(["branch", "-D", branch]).catch(() => {});
    }
    throw e;
  }

  const notes = note ? [note] : [];
  for (const dir of settings.symlinkDirectories ?? []) {
    const src = path.join(mainRoot, dir);
    const dst = path.join(wt, dir);
    if (!fs.existsSync(src) || lexists(dst)) continue;
    try {
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.symlinkSync(src, dst, "junction");
    } catch (e) {
      notes.push(`could not link ${dir}: ${clip((e as Error).message, 120)}`);
    }
  }

  const worktree: TaskWorktree = {
    path: wt, folder: taskFolder, branch, base, ...(sparse ? { sparsePaths: sparse } : {}), ...(opts.cleanup ? { cleanup: opts.cleanup } : {}),
  };
  const allNotes = notes.join(" · ") || undefined;
  return { worktree, note: allNotes, row: worktreeRow(worktree, allNotes) };
}

export type RemovedWorktree = { removed: true; row: string } | { removed: false; why: string[]; row: string };

interface Inspected {
  main: string;
  exists: boolean;
  branch: string | null;
  /** The task's own branches (they go with it): the one it was made with, and HEAD's when it is a rename of that one. */
  own: string[];
  /** Links out of the worktree (scanStatus), relative to it: unlinked before git removes it. */
  links: string[];
  why: string[];
}

const REMOVE_TIMEOUT = 120_000;

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

const samePath = (a: string, b: string) => {
  const real = (p: string) => {
    try {
      return fs.realpathSync.native(p);
    } catch {
      return path.resolve(p);
    }
  };
  return real(a) === real(b);
};

/** Commits on `revs` that no remote-tracking ref and no local branch outside `skip` has (--exclude takes the short branch name). */
const unshared = (git: Git, revs: string[], skip: (string | null)[]) =>
  git(["rev-list", "--count", ...revs, "--not", ...[...new Set(skip)].flatMap((b) => (b ? [`--exclude=${b}`] : [])), "--branches", "--remotes"]).then(Number);

/** `branch` got its name by a rename of `from` (git branch -m writes this reflog entry, and a rename keeps the older ones). */
const renamedFrom = (git: Git, branch: string, from: string) =>
  git(["reflog", "show", "--format=%gs", `refs/heads/${branch}`, "--"]).then(
    (log) => log.split(/\r?\n/).some((l) => l.startsWith(`Branch: renamed refs/heads/${from} to refs/heads/`)),
    () => false,
  );

/** Only branches the task made: one the agent checked out (an owner's) or made itself (checkout -b) stays. */
async function ownBranches(git: Git, wt: TaskWorktree, head: string | null): Promise<string[]> {
  const own = (await refExists(git, `refs/heads/${wt.branch}`)) ? [wt.branch] : [];
  if (head && head !== wt.branch && (await renamedFrom(git, head, wt.branch))) own.push(head);
  return own;
}

/** `at` is a link (symlink or junction) to a place outside the worktree `wtPath`, e.g. a node_modules linked from the main checkout. */
function linksOut(wtPath: string, at: string): boolean {
  try {
    if (!fs.lstatSync(at).isSymbolicLink()) return false;
    const rel = path.relative(wtPath, path.resolve(path.dirname(at), fs.readlinkSync(at)));
    return rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel);
  } catch {
    return false;
  }
}

/**
 * Untracked and ignored entries (`git status -z --untracked-files=all --ignored=matching`) that are, or sit under, a link
 * out of the worktree: those links are unlinked before git removes the worktree (git for Windows follows a junction and
 * would empty its target, e.g. the main checkout's node_modules), and their entries aren't the task's uncommitted work.
 * Git for Windows sees a junction as a folder: it lists the files in it, or the folder when an ignore pattern matches it.
 */
export function scanStatus(status: string, wtPath: string): { dirty: number; links: string[] } {
  const entries = status.split("\0").filter(Boolean);
  const seen = new Map<string, boolean>();
  const out = (rel: string) => {
    if (!seen.has(rel)) seen.set(rel, linksOut(wtPath, path.join(wtPath, rel)));
    return seen.get(rel)!;
  };
  const links = new Set<string>();
  let dirty = 0;
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (/^.?[RC]/.test(entry)) i++;
    const ignored = entry.startsWith("!! ");
    const parts = entry.slice(3).replace(/\/+$/, "").split("/");
    const link = ignored || entry.startsWith("?? ") ? parts.map((_, k) => parts.slice(0, k + 1).join("/")).find(out) : undefined;
    if (link) links.add(link);
    else if (!ignored) dirty++;
  }
  return { dirty, links: [...links] };
}

async function listedBranch(main: string, wtPath: string, timeout: number): Promise<string | null> {
  const out = await gitIn(main, { timeout })(["worktree", "list", "--porcelain"]).catch(() => "");
  const block = out.split(/\r?\n\r?\n/).map((b) => b.split(/\r?\n/)).find((l) => l[0].startsWith("worktree ") && path.resolve(l[0].slice(9)) === path.resolve(wtPath));
  const ref = block?.find((l) => l.startsWith("branch refs/heads/"));
  return ref ? ref.slice("branch refs/heads/".length) : null;
}

async function inspect(wt: TaskWorktree, timeout: number): Promise<Inspected> {
  const main = path.resolve(wt.path, "../../..");
  if (!fs.existsSync(wt.path)) {
    const branch = await listedBranch(main, wt.path, timeout);
    return { main, exists: false, branch, own: await ownBranches(gitIn(main, { timeout }), wt, branch).catch(() => []), links: [], why: [] };
  }
  const git = gitIn(wt.path, { timeout });
  const [top = "", common = ""] = (await git(["rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir"])).split(/\r?\n/);
  if (!samePath(top, wt.path) || !samePath(common, path.join(main, ".git"))) throw new Error(`not a git worktree of ${main}`);
  const branch = (await git(["symbolic-ref", "--quiet", "HEAD"]).catch(() => "")).replace(/^refs\/heads\//, "") || null;
  const status = await gitIn(wt.path, { timeout, raw: true })(["status", "--porcelain=v1", "-z", "--untracked-files=all", "--ignored=matching"]);
  const why: string[] = [];
  const { dirty, links } = scanStatus(status, wt.path);
  if (dirty) why.push(plural(dirty, "uncommitted file"));
  const own = await ownBranches(git, wt, branch);
  // HEAD's work and the branches about to go: on a remote, or on a local branch that stays (not HEAD's own: its work counts as unpushed)
  const ahead = await unshared(git, ["HEAD", ...own.map((b) => `refs/heads/${b}`)], [branch, ...own]);
  if (ahead) why.push(`${plural(ahead, "commit")} on no remote (${[...new Set([branch ?? "detached HEAD", ...own])].join(", ")})`);
  return { main, exists: true, branch, own, links, why };
}

export async function worktreeSafety(wt: TaskWorktree, opts: { timeoutMs?: number } = {}): Promise<{ safe: boolean; why: string[] }> {
  const why = await inspect(wt, opts.timeoutMs ?? REMOVE_TIMEOUT).then((s) => s.why, (e: Error) => [e.message]);
  return { safe: !why.length, why };
}

export async function removeWorktree(wt: TaskWorktree, opts: { timeoutMs?: number } = {}): Promise<RemovedWorktree> {
  const timeout = opts.timeoutMs ?? REMOVE_TIMEOUT;
  const where = `.claude/worktrees/${path.basename(wt.path)}`;
  const kept = (why: string[]): RemovedWorktree => ({ removed: false, why, row: `Worktree kept: ${where} · ${why.join(", ")}` });
  const s = await inspect(wt, timeout).catch((e: Error) => e);
  if (s instanceof Error) return kept([s.message]);
  if (s.why.length) return kept(s.why);
  const git = gitIn(s.main, { timeout });
  if (s.exists) {
    // Links out of the worktree go first (ours from symlinkDirectories, an agent's own): git for Windows follows a junction
    // and would empty its target, e.g. the main checkout's node_modules.
    const taskFolder = path.join(s.main, path.relative(wt.path, wt.folder));
    const links = new Set(s.links);
    for (const dir of readWorktreeSettings(taskFolder, s.main).symlinkDirectories ?? []) {
      if (linksOut(wt.path, path.join(wt.path, dir))) links.add(dir);
    }
    for (const rel of links) {
      try {
        if (lexists(path.join(wt.path, rel))) fs.unlinkSync(path.join(wt.path, rel));
      } catch (e) {
        return kept([`could not unlink ${rel}: ${clip((e as Error).message, 120)}`]);
      }
    }
    const failed = await git(["worktree", "remove", "--force", wt.path]).then(() => null, (e: Error) => e.message);
    if (failed) return kept([failed]);
  } else {
    await git(["worktree", "prune"]).catch(() => {});
  }
  const parts = [`Worktree removed: ${where}`];
  for (const b of s.own) {
    const deleted = (await unshared(git, [`refs/heads/${b}`], s.own).catch(() => -1)) === 0 && (await git(["branch", "-D", b]).then(() => true, () => false));
    parts.push(`branch ${b} ${deleted ? "deleted" : "kept"}`);
  }
  return { removed: true, row: parts.join(" · ") };
}
