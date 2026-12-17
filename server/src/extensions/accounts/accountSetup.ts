// Extra Claude accounts (this PC): a login is per config folder (env CLAUDE_CONFIG_DIR). This module prepares and checks
// such a folder (shared entries linked to the main folder, so settings, skills and resumable sessions are the same on
// every account), copies the main login's MCP servers into it, reads its login status and builds its env. No state of
// its own: functions + fs (accounts.ts keeps the state). The server's own login, its folder and the CLI: claudeLogin.ts.
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AccountSetupIssue, AccountStatus } from "../../../../shared/extensions/accounts/types.ts";
import { readLogin } from "../../claudeLogin.ts";

type Env = Record<string, string | undefined>;

/** Entries of the main folder an extra folder links to. Never: .claude.json, .credentials.json, org policy, caches, history. */
export const SHARED_ENTRIES: readonly string[] = [
  "settings.json", "CLAUDE.md", "agents", "skills", "commands", "hooks", "plugins", "output-styles", "memory", "keybindings.json",
  "statusline-command.sh", "projects", "plans", "file-history", "todos", "session-env",
];
/** Made in the main folder at setup when missing: a session resumes on another account only through these. */
export const MAIN_MADE_DIRS: readonly string[] = ["projects", "plans", "file-history", "todos", "session-env"];

const AUTH_TOKEN_ENV = /^(ANTHROPIC_API_KEY|ANTHROPIC_AUTH_TOKEN|CLAUDE_CODE_OAUTH_TOKEN)$/i;
const errCode = (e: unknown) => String((e as NodeJS.ErrnoException)?.code ?? "error");
const lstatOrNull = (p: string) => fs.promises.lstat(p).catch(() => null);
const statOrNull = (p: string) => fs.promises.stat(p).catch(() => null);

/** True when `child` is strictly inside `parent` (case-insensitive: macOS and Windows disks are). */
const within = (child: string, parent: string) => {
  const rel = path.relative(parent.toLowerCase(), child.toLowerCase());
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
};

/** The real path of `p` (or of its nearest existing parent, with the rest joined on); `p` itself when none resolves. */
async function realPath(p: string): Promise<string> {
  const rest: string[] = [];
  for (let head = p; ; ) {
    const real = await fs.promises.realpath(head).catch(() => null);
    if (real !== null) return path.join(real, ...rest);
    const up = path.dirname(head);
    if (up === head) return p;
    rest.unshift(path.basename(head));
    head = up;
  }
}

/** Why `folder` (normalizeFolder's result) cannot be a new account's folder, as a short sentence; null = it can. */
export async function folderProblem(folder: string | null, mainDir: string, otherFolders: string[]): Promise<string | null> {
  if (!folder) return "Use an absolute folder path, for example ~/.claude-work.";
  if (path.parse(folder).root === folder) return "The folder cannot be the root of a disk.";
  const f = folder.toLowerCase();
  const pairs: [string, string][] = [[folder, mainDir], await Promise.all([realPath(folder), realPath(mainDir)])];
  if (pairs.some(([x, m]) => x.toLowerCase() === m.toLowerCase())) return "That is the main account's folder.";
  if (pairs.some(([x, m]) => within(x, m))) return "The folder cannot be inside the main account's folder.";
  if (pairs.some(([x, m]) => within(m, x))) return "The folder cannot contain the main account's folder.";
  if (otherFolders.some((o) => o.toLowerCase() === f)) return "Another account already uses this folder.";
  let st: fs.Stats;
  try {
    st = await fs.promises.stat(folder);
  } catch (e) {
    if (errCode(e) !== "ENOENT") return "That folder cannot be read.";
    return (await lstatOrNull(folder)) ? "That path is not a folder." : null;
  }
  if (!st.isDirectory()) return "That path is not a folder.";
  const names = await fs.promises.readdir(folder).catch(() => null);
  if (!names) return "That folder cannot be read.";
  const rest = names.filter((n) => n !== ".DS_Store");
  if (rest.length && !rest.includes(".claude.json")) return "That folder is not empty and is not a Claude config folder.";
  return null;
}

/** Any link, also a junction that lstat may report as a folder (Bun on Windows): readlink works on it. */
const isLink = (p: string) => fs.promises.readlink(p).then(() => true, () => false);

/** Whether the link at `link` points at `source`: its target resolved against the link's folder, or the same real path. */
async function linksTo(link: string, source: string, platform: string): Promise<boolean> {
  const raw = await fs.promises.readlink(link).catch(() => null);
  if (raw === null) return false;
  const norm = (s: string) => {
    const r = path.resolve(path.dirname(link), s.replace(/^\\\\\?\\/, ""));
    return platform === "win32" ? r.toLowerCase() : r;
  };
  if (norm(raw) === norm(source)) return true;
  const [a, b] = await Promise.all([fs.promises.realpath(link).catch(() => null), fs.promises.realpath(source).catch(() => null)]);
  return a !== null && a === b;
}

/** `<target>.dull-backup-<yyyymmdd-hhmm>` (local time), then `-2`, `-3`… while taken. */
async function backupPath(target: string, now: Date): Promise<string> {
  const pad = (n: number) => String(n).padStart(2, "0");
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`;
  const base = `${target}.dull-backup-${stamp}`;
  for (let n = 1; ; n++) {
    const name = n === 1 ? base : `${base}-${n}`;
    if (!(await lstatOrNull(name))) return name;
  }
}

export interface SetupSharedOptions {
  now?: Date;
  platform?: NodeJS.Platform;
  /** Only so a test can force the Windows copy fallback. */
  symlink?: typeof fs.promises.symlink;
  /** The entries kept as copies by an earlier setup (ClaudeAccount.copied): refreshed in place, never backed up. */
  copied?: string[];
}

/**
 * Prepares or repairs an extra folder: each SHARED entry of the main folder becomes a link to it; anything else in its
 * place is renamed to a backup, never deleted. Windows: junctions, and files that cannot be linked are copied. `issues` =
 * what still failed. Throws (a plain sentence) only when the folder itself cannot be created.
 */
export async function setupShared(folder: string, mainDir: string, opts: SetupSharedOptions = {}): Promise<{ issues: AccountSetupIssue[]; copied: string[] }> {
  const platform = opts.platform ?? process.platform;
  const symlink = opts.symlink ?? fs.promises.symlink;
  const now = opts.now ?? new Date();
  const issues: AccountSetupIssue[] = [];
  const copied: string[] = [];
  const failed = (entry: string, what: string, e: unknown) => issues.push({ entry, problem: "failed", detail: `${what} (${errCode(e)}).` });
  try {
    await fs.promises.mkdir(folder, { recursive: true, mode: 0o700 });
  } catch (e) {
    throw new Error(`Could not create the folder (${errCode(e)}).`);
  }
  for (const dir of MAIN_MADE_DIRS) {
    await fs.promises.mkdir(path.join(mainDir, dir), { recursive: true }).catch((e) => failed(dir, "Could not create it in the main folder", e));
  }
  for (const entry of SHARED_ENTRIES) {
    const source = path.join(mainDir, entry);
    const main = await statOrNull(source);
    if (!main) continue;
    const target = path.join(folder, entry);
    const here = await lstatOrNull(target);
    if (here && (await linksTo(target, source, platform))) continue;
    if (here?.isFile() && main.isFile() && opts.copied?.includes(entry)) {
      try {
        if (main.mtimeMs > here.mtimeMs) await fs.promises.copyFile(source, target);
        copied.push(entry);
      } catch (e) {
        failed(entry, "Could not copy it", e);
      }
      continue;
    }
    let backup: string | null = null;
    if (here) {
      try {
        backup = await backupPath(target, now);
        await fs.promises.rename(target, backup);
      } catch (e) {
        failed(entry, "Could not move the old one aside", e);
        continue;
      }
    }
    try {
      await symlink(source, target, main.isDirectory() ? (platform === "win32" ? "junction" : "dir") : "file");
    } catch (e) {
      if (platform === "win32" && main.isFile()) {
        const ok = await fs.promises.copyFile(source, target).then(() => true, () => false);
        if (ok) {
          copied.push(entry);
          continue;
        }
      }
      if (backup) await fs.promises.rename(backup, target).catch(() => {});
      failed(entry, "Could not link it", e);
    }
  }
  return { issues, copied };
}

/** setupShared's walk without changes: what a repair would fix. A MAIN_MADE_DIRS entry missing in the main folder counts. */
export async function checkShared(folder: string, mainDir: string, copied: string[], platform: string = process.platform): Promise<AccountSetupIssue[]> {
  const issues: AccountSetupIssue[] = [];
  for (const entry of SHARED_ENTRIES) {
    const source = path.join(mainDir, entry);
    const main = await statOrNull(source);
    if (!main) {
      if (MAIN_MADE_DIRS.includes(entry)) issues.push({ entry, problem: "missing", detail: "Missing in the main folder." });
      continue;
    }
    const target = path.join(folder, entry);
    const here = await lstatOrNull(target);
    if (!here) issues.push({ entry, problem: "missing" });
    else if (await isLink(target)) {
      if (!(await linksTo(target, source, platform))) issues.push({ entry, problem: "wrong_target" });
    } else if (here.isFile() && main.isFile() && copied.includes(entry)) {
      if (main.mtimeMs > here.mtimeMs) issues.push({ entry, problem: "stale_copy" });
    } else issues.push({ entry, problem: "not_linked" });
  }
  return issues;
}

type JsonObject = Record<string, unknown>;

async function readJsonObject(file: string): Promise<JsonObject | "missing" | "bad"> {
  let text: string;
  try {
    text = await fs.promises.readFile(file, "utf8");
  } catch (e) {
    return errCode(e) === "ENOENT" ? "missing" : "bad";
  }
  try {
    const v: unknown = JSON.parse(text);
    return v && typeof v === "object" && !Array.isArray(v) ? (v as JsonObject) : "bad";
  } catch {
    return "bad";
  }
}

async function writeJsonAtomic(file: string, value: JsonObject): Promise<boolean> {
  const tmp = path.join(path.dirname(file), `.claude.json.dull-${crypto.randomBytes(6).toString("hex")}.tmp`);
  try {
    await fs.promises.writeFile(tmp, JSON.stringify(value, null, 2), { mode: 0o600, flag: "wx" });
    await fs.promises.rename(tmp, file);
    return true;
  } catch {
    await fs.promises.rm(tmp, { force: true }).catch(() => {});
    return false;
  }
}

/**
 * Copies only the main login's user-scope MCP servers (`mcpServers` of `mainFile`) into `<folder>/.claude.json`, keeping
 * that file's other keys. Main without the key: removes it there too. The values hold tokens: only the count comes back.
 */
export async function copyMcpServers(mainFile: string, folder: string): Promise<{ count: number } | { error: string }> {
  const main = await readJsonObject(mainFile);
  if (main === "missing") return { error: "The main account's Claude config file was not found." };
  if (main === "bad") return { error: "The main account's Claude config file could not be read." };
  const file = path.join(folder, ".claude.json");
  const extra = await readJsonObject(file);
  if (extra === "bad") return { error: "This account's Claude config file could not be read." };
  const notWritten = { error: "This account's Claude config file could not be written." };
  if (!Object.hasOwn(main, "mcpServers")) {
    if (extra === "missing" || !Object.hasOwn(extra, "mcpServers")) return { count: 0 };
    const { mcpServers: _, ...rest } = extra;
    return (await writeJsonAtomic(file, rest)) ? { count: 0 } : notWritten;
  }
  const servers = main.mcpServers;
  if (!(await writeJsonAtomic(file, { ...(extra === "missing" ? {} : extra), mcpServers: servers }))) return notWritten;
  return { count: servers && typeof servers === "object" ? Object.keys(servers).length : 0 };
}

/**
 * The env an account's Claude Code runs with. Main (null): `base` as is (its CLAUDE_CONFIG_DIR too). Extra:
 * CLAUDE_CONFIG_DIR = its folder and no env auth token (one would override the folder's login) unless keepTokens (e2e).
 */
export function accountEnv(base: Env, configDir: string | null, keepTokens: boolean): Env {
  if (configDir === null) return { ...base };
  const out: Env = {};
  for (const [k, v] of Object.entries(base)) if (!/^CLAUDE_CONFIG_DIR$/i.test(k) && (keepTokens || !AUTH_TOKEN_ENV.test(k))) out[k] = v;
  out.CLAUDE_CONFIG_DIR = configDir;
  return out;
}

export type FolderLoginFields = Pick<AccountStatus, "login" | "email" | "orgName" | "plan" | "loginExpiresAt" | "error">;

/**
 * The login of an extra folder, from `claude auth status --json` run with `env` (claudeLogin.ts readLogin). A missing
 * folder is "folder_missing" without running the CLI (it would create files there).
 */
export async function readFolderLogin(configDir: string, env: Env, timeoutMs = 10_000): Promise<FolderLoginFields> {
  if (!(await statOrNull(configDir))?.isDirectory())
    return { login: "folder_missing", email: null, orgName: null, plan: null, loginExpiresAt: null, error: null };
  return readLogin(env, timeoutMs);
}

/** The guard's protectedPaths entries for an extra folder's login files: `~/…` under home (kept out of prompts), `/` slashes. */
export function guardEntries(folder: string, home = os.homedir()): string[] {
  const dir = folder.replace(/\\/g, "/").replace(/\/+$/, "");
  const h = home.replace(/\\/g, "/").replace(/\/+$/, "");
  const short = dir.toLowerCase().startsWith(`${h.toLowerCase()}/`) ? `~${dir.slice(h.length)}` : dir;
  return [`${short}/.credentials.json`, `${short}/.claude.json`];
}
