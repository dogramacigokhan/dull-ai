import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { envVar, legacySecretsDir } from "./legacy.ts";

export const now = () => new Date().toISOString();
export const newId = (prefix: string) => `${prefix}_${crypto.randomBytes(6).toString("base64url")}`;
export const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + "…" : s);
export const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();
/** A branch name safe for a brief and an argument: no spaces, no "..", not starting with "-". */
export const validBranch = (b: string) => /^[\w.\/-]+$/.test(b) && !b.startsWith("-") && !b.includes("..") && !b.endsWith("/");
/** The computer the server runs on (Machine "local"), as the app and agents name it: "This Mac" on macOS, else "This PC" (Windows, Linux). */
export const LOCAL_NAME = process.platform === "darwin" ? "This Mac" : "This PC";
/** An example project folder on an OS, for hints: C:/Code/<name>, /Users/me/Projects/<name>, /home/me/projects/<name>. */
export const exampleFolder = (name: string, platform: string = process.platform) =>
  `${platform === "win32" ? "C:/Code" : platform === "darwin" ? "/Users/me/Projects" : "/home/me/projects"}/${name}`;
/** LOCAL_NAME mid-sentence: "this Mac" / "this PC". */
export const LOCAL_NAME_LOWER = `t${LOCAL_NAME.slice(1)}`;
/** "14:05" in the server's local time (the computer it runs on). */
export const hhmm = (iso: string) => new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
/** "22:00", "tomorrow at 07:00", "Nov 20 at 07:00" (this PC's local time). */
export function whenText(iso: string, nowMs = Date.now()): string {
  const at = new Date(iso);
  const hm = `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
  const day = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((day(at) - day(new Date(nowMs))) / 86_400_000);
  if (days === 0) return hm;
  if (days === 1) return `tomorrow at ${hm}`;
  return `${at.toLocaleDateString("en-US", { month: "short", day: "numeric" })} at ${hm}`;
}
/** The given keys of a request body that are set (undefined ones left out). */
export const pick = <T extends object>(src: any, keys: (keyof T)[]) =>
  Object.fromEntries(keys.filter((k) => src?.[k] !== undefined).map((k) => [k, src[k]])) as Partial<T>;
/** A file name for an id that may hold ":" (agent ids): injective and Windows-safe. */
export const fileSafe = (id: string) =>
  encodeURIComponent(id).replace(/[!'()*~.]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

/**
 * An owner's AskUserQuestion answer as the CLI takes it (updatedInput): string answers (blank = skipped, left out), notes /
 * previews only when set, a trimmed response. The CLI shows the agent only `response` when it is set (the web folds picks in).
 */
export function answerInput(body: { answers?: unknown; annotations?: unknown; response?: unknown }) {
  const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
  const entries = (v: unknown) => (v && typeof v === "object" && !Array.isArray(v) ? Object.entries(v) : []);
  const answers = Object.fromEntries(entries(body.answers).map(([q, a]) => [q, str(a)]).filter(([, a]) => a));
  const notes = entries(body.annotations)
    .map(([q, a]) => {
      const x = (a ?? {}) as { notes?: unknown; preview?: unknown };
      const n = { ...(str(x.notes) ? { notes: str(x.notes) } : {}), ...(str(x.preview) ? { preview: str(x.preview) } : {}) };
      return [q, n] as const;
    })
    .filter(([, n]) => Object.keys(n).length);
  const response = str(body.response);
  return { answers, annotations: notes.length ? Object.fromEntries(notes) : undefined, response: response || undefined };
}

export class HttpError extends Error {
  constructor(public status: number, message: string) { super(message); }
}
export const notFound = (what: string) => new HttpError(404, `${what} not found`);
export const badRequest = (msg: string) => new HttpError(400, msg);

type Env = Record<string, string | undefined>;

/** The server's data folder: DULL_DATA, else <repo>/data. */
export const dataDirOf = (env: Env = process.env) =>
  path.resolve(envVar("DATA", env) || path.join(import.meta.dirname, "../../data"));

/** DULL_SECRETS_DIR (or the pre-Dull ROUTINES_SECRETS_DIR) with "~" = the home folder; undefined when unset or empty. */
function envSecretsDir(env: Env, home: string): string | undefined {
  const given = envVar("SECRETS_DIR", env)?.trim();
  if (!given) return undefined;
  return given === "~" || /^~[\\/]/.test(given) ? path.join(home, given.slice(1)) : given;
}

/**
 * The server's secrets folder, outside data/ and the repo: DULL_SECRETS_DIR when it is an absolute path (a relative one is
 * ignored, with a boot warning), else the pre-Dull D:/creds/routines on Windows when it holds auth.json (legacy.ts), else
 * ~/creds/dull. Never from a file in data/: agents can write there. The env is read at call time, so tests point it at a
 * temp folder. Only this server process reads or writes there; its agents never can (store.agentGuard).
 */
export function secretsDir(env: Env = process.env, home = os.homedir(), legacy = legacySecretsDir): string {
  const given = envSecretsDir(env, home);
  if (given && path.isAbsolute(given)) return path.resolve(given);
  return legacy() ?? path.join(home, "creds", "dull");
}

/** The secrets folder's boot warnings (index.ts logs them once): a relative DULL_SECRETS_DIR, a folder outside creds/. */
export function secretsDirWarnings(env: Env = process.env, home = os.homedir(), legacy = legacySecretsDir): string[] {
  const out: string[] = [];
  const given = envSecretsDir(env, home);
  if (given && !path.isAbsolute(given)) out.push(`DULL_SECRETS_DIR is not an absolute path, so it is ignored: ${given}`);
  const dir = secretsDir(env, home, legacy);
  if (!dir.split(/[\\/]+/).some((s) => s.toLowerCase() === "creds"))
    out.push(`The secrets folder ${dir} is not under a creds/ folder: Dull's agents can't read it, but other Claude Code ` +
      "sessions can, as the global guard hook doesn't know it. Move it under ~/creds or another creds/ folder.");
  return out;
}

/** A file in the secrets folder (secretsDir). */
export const secretsFile = (name: string) => path.join(secretsDir(), name);

/** mkdir -p of the secrets folder a file goes in, owner-only (0o700) where it is created (POSIX; Windows ignores modes). */
export const ensureSecretsDir = (file: string) => { fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 }); };

/** One-line description of a tool call for the activity stream and approval cards. */
export function summarizeTool(name: string, input: any): string {
  const i = input ?? {};
  const short = (p: unknown) => String(p ?? "").replace(/\\/g, "/");
  switch (name) {
    case "Bash":
    case "PowerShell":
      return oneLine(String(i.command ?? ""));
    case "Read":
    case "Write":
    case "Edit":
    case "NotebookEdit":
      return short(i.file_path ?? i.notebook_path);
    case "Glob":
      return `${i.pattern ?? ""}${i.path ? ` in ${short(i.path)}` : ""}`;
    case "Grep":
      return `"${i.pattern ?? ""}"${i.path ? ` in ${short(i.path)}` : ""}${i.glob ? ` (${i.glob})` : ""}`;
    case "WebFetch":
      return String(i.url ?? "");
    case "WebSearch":
      return String(i.query ?? "");
    case "Agent":
    case "Task":
      return `${i.subagent_type ?? "agent"}: ${oneLine(String(i.description ?? i.prompt ?? ""))}`;
    case "Skill":
      return String(i.skill ?? i.name ?? "");
    case "TodoWrite":
      return `${(i.todos ?? []).length} todos`;
    case "AskUserQuestion":
      return (i.questions ?? []).map((q: any) => q.question).join(" · ");
    case "mcp__dull__service_start":
      return `${oneLine(String(i.command ?? ""))} (service ${i.name ?? ""}${i.port ? `, port ${i.port}` : ""})`;
    case "mcp__dull__add_tool": // the CLI it registers
      return `${oneLine(String(i.command ?? ""))}${i.name ? ` (tool ${i.name})` : ""}`;
    case "mcp__dull__push_branches":
      return `git push origin (fast-forward only): ${(Array.isArray(i.pairs) ? i.pairs : []).map((p: any) => `${p?.local} → ${p?.remote}`).join(", ")}`;
    case "Artifact":
      return [i.action ?? "publish", short(i.file_path ?? i.url ?? (i.file_paths ?? []).join(", ")), i.title ? `"${i.title}"` : ""].filter(Boolean).join(" ");
    default: {
      const first = Object.entries(i).find(([, v]) => typeof v === "string" || typeof v === "number");
      return first ? `${first[0]}: ${oneLine(String(first[1]))}` : "";
    }
  }
}

/** Text of a tool_result content block. */
export function resultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content))
    return content.map((c: any) => (c?.type === "text" ? c.text : c?.type ? `[${c.type}]` : "")).join("\n");
  return "";
}

/** Text preview of a tool_result content block. */
export function resultPreview(content: unknown, max = 600): string {
  return clip(resultText(content), max);
}
