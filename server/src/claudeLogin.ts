// The server's own Claude login: the one Claude Code runs with when nothing overrides it. Its config folder, the env
// every Claude Code process of Dull starts from (baseEnv), the CLI the SDK bundles, and its status (db.login) from
// `claude auth status --json`: at boot, every 10 minutes and on POST /api/login/check. Nothing here reads a token: the
// CLI says whether a login exists.
import { execFile } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import type { LoginStatus } from "../../shared/types.ts";
import { scrubEnv } from "../../scripts/creds-guard.mjs";
import { db, setLogin } from "./store.ts";
import { now } from "./util.ts";

type Env = Record<string, string | undefined>;

const CHECK_EVERY_MS = 10 * 60_000;

/**
 * The folder as the login is keyed by it: trimmed, quotes stripped, `~` expanded, absolute (else null), no trailing slash,
 * no `..`, NFC. No realpath: the Mac Keychain item is named after this exact string.
 */
export function normalizeFolder(input: string, home = os.homedir(), platform: string = process.platform): string | null {
  const p = platform === "win32" ? path.win32 : path.posix;
  let s = input.trim();
  if (s.length >= 2 && (s[0] === '"' || s[0] === "'") && s.at(-1) === s[0]) s = s.slice(1, -1).trim();
  if (s === "~") s = home;
  else if (s.startsWith("~/") || (platform === "win32" && s.startsWith("~\\"))) s = p.join(home, s.slice(2));
  const absolute = platform === "win32" ? /^([a-zA-Z]:[\\/]|[\\/]{2}[^\\/])/.test(s) : s.startsWith("/");
  return absolute ? p.resolve(s).normalize("NFC") : null;
}

/** The login's folder: the server env's CLAUDE_CONFIG_DIR, else ~/.claude. */
export function claudeConfigDir(env: Env = process.env, home = os.homedir()): string {
  const v = env.CLAUDE_CONFIG_DIR?.trim();
  if (!v) return path.join(home, ".claude");
  return normalizeFolder(v, home) ?? path.resolve(v).normalize("NFC");
}

/** The login's global config (user-scope MCP servers): inside CLAUDE_CONFIG_DIR when set, else ~/.claude.json. */
export const globalConfigFile = (env: Env = process.env, home = os.homedir()) =>
  env.CLAUDE_CONFIG_DIR?.trim() ? path.join(claudeConfigDir(env, home), ".claude.json") : path.join(home, ".claude.json");

/** The env every Claude Code process of Dull starts from: the server's, without the guard's secret variables. Callers add their own after it. */
export const baseEnv = (): Env => ({ ...scrubEnv(process.env, db.guard), CLAUDE_AGENT_SDK_CLIENT_APP: "routines/0.1" });

function isoOf(v: unknown): string | null {
  const n = typeof v === "number" ? v : typeof v === "string" && /^\d+(\.\d+)?$/.test(v.trim()) ? Number(v) : null;
  const ms = n !== null ? (n < 1e12 ? n * 1000 : n) : typeof v === "string" ? Date.parse(v) : NaN;
  return Number.isFinite(ms) && ms > 0 && ms < 8.64e15 ? new Date(ms).toISOString() : null;
}

export type AuthStatusFields = Pick<LoginStatus, "login" | "email" | "orgName" | "plan" | "loginExpiresAt">;

/** `claude auth status --json` output; null when it is not that JSON. loginExpiresAt: ISO string or epoch s/ms -> ISO. */
export function parseAuthStatus(stdout: string): AuthStatusFields | null {
  const parse = (s: string): unknown => {
    try {
      return JSON.parse(s);
    } catch {
      return null;
    }
  };
  let v = parse(stdout.trim());
  if (v === null) {
    const start = stdout.indexOf("{");
    const end = stdout.lastIndexOf("}");
    if (start >= 0 && end > start) v = parse(stdout.slice(start, end + 1));
  }
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  if (typeof o.loggedIn !== "boolean") return null;
  const text = (x: unknown) => (typeof x === "string" && x.trim() ? x.trim() : null);
  return { login: o.loggedIn ? "ok" : "logged_out", email: text(o.email), orgName: text(o.orgName), plan: text(o.subscriptionType), loginExpiresAt: isoOf(o.loginExpiresAt) };
}

let cliPath: string | null = null;

/** The Claude Code binary the SDK bundles (found the way the SDK finds it), else `claude` on PATH. */
export function claudeCliPath(): string {
  if (cliPath) return cliPath;
  const { platform, arch } = process;
  const report = platform === "linux" ? (process.report?.getReport() as { header?: { glibcVersionRuntime?: string } } | undefined) : undefined;
  const musl = platform === "linux" && report?.header?.glibcVersionRuntime === undefined;
  const suffixes = platform === "linux" ? (musl ? [`linux-${arch}-musl`, `linux-${arch}`] : [`linux-${arch}`, `linux-${arch}-musl`]) : [`${platform}-${arch}`];
  const require = createRequire(import.meta.url);
  for (const s of suffixes) {
    try {
      const p = require.resolve(`@anthropic-ai/claude-agent-sdk-${s}/claude${platform === "win32" ? ".exe" : ""}`);
      if (fs.existsSync(p)) return (cliPath = p);
    } catch {}
  }
  return (cliPath = "claude");
}

export type LoginFields = Pick<LoginStatus, "login" | "email" | "orgName" | "plan" | "loginExpiresAt" | "error">;

/** The login Claude Code has with `env`, from `claude auth status --json`. Failures are a fixed text, never the CLI's output. */
export function readLogin(env: Env, timeoutMs = 10_000): Promise<LoginFields> {
  const empty = { email: null, orgName: null, plan: null, loginExpiresAt: null };
  return new Promise((resolve) => {
    const opts = { env, timeout: timeoutMs, windowsHide: true, encoding: "utf8" as const, maxBuffer: 1 << 20 };
    execFile(claudeCliPath(), ["auth", "status", "--json"], opts, (err, stdout) => {
      const parsed = parseAuthStatus(String(stdout ?? ""));
      // it exits 1 when logged out, with the JSON on stdout
      if (parsed && (!err || typeof err.code === "number")) return resolve({ ...parsed, error: null });
      const fail = (error: string) => resolve({ login: "error", ...empty, error });
      if (err?.code === "ENOENT") fail("Claude Code was not found.");
      else if (err?.killed) fail("The login check timed out.");
      else fail("The login check failed.");
    });
  });
}

// ---------- the login's status (db.login) ----------
let nameOf = () => "Claude";
/** What rows and log lines call the server's login ("Claude" unless an extension names it). */
export const loginName = () => nameOf();
/** An extension that lists the server's login among others names it (the one place the name comes from). */
export const setLoginName = (fn: () => string) => { nameOf = fn; };

let pending: Promise<LoginStatus> | null = null;

/** The login read again (no file changes from Dull): db.login, SSE "login" when it changed. A call while one is under way gets that one's result. */
export function checkLogin(): Promise<LoginStatus> {
  pending ??= readLogin(baseEnv()).then((l) => setLogin({ ...l, checkedAt: now() })).finally(() => { pending = null; });
  return pending;
}

/** Boot: the login now (not awaited), then every 10 minutes. */
export function initLogin() {
  const check = () => { checkLogin().catch(() => console.error("Could not check the Claude login.")); };
  check();
  setInterval(check, CHECK_EVERY_MS).unref();
}
