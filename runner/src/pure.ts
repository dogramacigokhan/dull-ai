// Pure helpers of the runner (the server's unit tests import them too).
import {
  CREDENTIAL_FILES, isNotesPath, NOTES_FILE_MAX, NOTES_TOTAL_MAX, REMOTE_OPTION_KEYS, type NotesFiles, type RunnerBattery, type RunnerGuard,
} from "../../shared/runner.ts";
import { isProtectedPath } from "../../scripts/creds-guard.mjs";

/**
 * `real` (a realpath) is one of the roots or inside one (roots realpath'd too). Windows compares case-insensitively; a
 * bare filesystem root ("/") is never a valid root.
 */
export function insideRoots(real: string, roots: string[], caseInsensitive: boolean): boolean {
  const norm = (p: string) => {
    const s = p.replace(/\\/g, "/").replace(/\/+$/, "");
    return caseInsensitive ? s.toLowerCase() : s;
  };
  const r = norm(real);
  return roots.some((root) => {
    const x = norm(root);
    return x !== "" && (r === x || r.startsWith(`${x}/`));
  });
}

/** Only the whitelisted query() options of an `open` frame (the server sends no more; this keeps it that way). */
export function pickOptions(o: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of REMOTE_OPTION_KEYS) if (o[k] !== undefined) out[k] = o[k];
  return out;
}

/**
 * The hook events of an `open` frame's limits.hooks this runner relays: known SDK events (HOOK_EVENTS), once each, never
 * PreToolUse (this machine's own guard hook has it).
 */
export function relayedHooks<E extends string>(names: unknown, known: readonly E[]): E[] {
  if (!Array.isArray(names)) return [];
  return known.filter((e) => e !== "PreToolUse" && names.includes(e));
}

/** This machine's own guard settings (its config.json): decided on the machine, never by the server. */
export interface LocalGuard {
  /** Secret-looking env var names this machine's owner lets through scrubEnv to its agents and scripts. */
  passEnv?: string[];
  /** This machine's credentials folder (absolute): protected explicitly. */
  credsDir?: string | null;
}

/**
 * The guard this runner enforces. The guard's defaults are a floor the server can only raise: always on; protected paths
 * and files = the defaults plus the server's (it can add, never remove); exceptions (allowPaths, passEnv) only those the
 * defaults have too (the server can drop one, never add one: an exception weakens the guard); plus this machine's extras:
 * its credentials folder and macOS Keychains protected, and the env names its own config passes (passEnv; on macOS also
 * SSH_AUTH_SOCK, a socket path that ssh-agent based git needs).
 */
export function runnerGuard(fromServer: Partial<RunnerGuard> | null, defaults: RunnerGuard, platform: string, local: LocalGuard = {}): RunnerGuard {
  const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x.trim() !== "") : []);
  const union = (floor: string[], extra: unknown) => [...new Set([...floor, ...list(extra)])];
  const within = (floor: string[], given: unknown) => (Array.isArray(given) ? floor.filter((x) => list(given).includes(x)) : floor);
  const g: RunnerGuard = {
    enabled: true,
    protectedPaths: union(defaults.protectedPaths, fromServer?.protectedPaths),
    protectedFiles: union(defaults.protectedFiles, fromServer?.protectedFiles),
    allowPaths: within(defaults.allowPaths, fromServer?.allowPaths),
    passEnv: union(within(defaults.passEnv, fromServer?.passEnv), list(local.passEnv).filter((n) => ENV_NAME.test(n))),
  };
  if (local.credsDir?.trim()) g.protectedPaths = union(g.protectedPaths, [local.credsDir.trim()]);
  if (platform === "darwin") {
    g.protectedPaths = union(g.protectedPaths, ["~/Library/Keychains"]);
    g.passEnv = union(g.passEnv, ["SSH_AUTH_SOCK"]);
  }
  return g;
}

// ---------- the login shell's environment (POSIX) ----------
/** A plain environment variable name. */
export const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const ENV_MARK = "__DULL_RUNNER_ENV_";
/**
 * What the login shell runs (`<shell> -l -i -c <this>`): begin marker, `env -0`, end marker. The markers are put together
 * by printf, so the command text itself never holds them; rc-file noise before or after them is ignored.
 */
export const LOGIN_ENV_COMMAND = `printf '\\n${ENV_MARK}%s__\\n' BEGIN; /usr/bin/env -0; printf '\\n${ENV_MARK}%s__\\n' END`;

/** The variables of a LOGIN_ENV_COMMAND output (NUL-separated NAME=value records between the markers), or null. */
export function parseEnvDump(out: string): Record<string, string> | null {
  const begin = `${ENV_MARK}BEGIN__\n`;
  const end = `\n${ENV_MARK}END__`;
  const b = out.indexOf(begin);
  const e = out.lastIndexOf(end);
  if (b < 0 || e < b + begin.length) return null;
  const body = out.slice(b + begin.length, e);
  if (body && !body.includes("\0")) return null; // not env -0 output
  const vars: Record<string, string> = {};
  for (const rec of body.split("\0")) {
    const eq = rec.indexOf("=");
    const name = eq > 0 ? rec.slice(0, eq) : "";
    if (ENV_NAME.test(name)) vars[name] = rec.slice(eq + 1);
  }
  return Object.keys(vars).length ? vars : null;
}

/**
 * A login shell's per-session variables: never taken over (PWD, SHLVL, the terminal's, the prompt's, launchd's XPC_*: macOS
 * sets XPC_SERVICE_NAME=0 in every fork() child, so the capture always says 0 and would hide the runner's own label, d-0136).
 */
export const isSessionEnv = (name: string) =>
  /^(PWD|OLDPWD|SHLVL|_|COLORTERM|PS\d|RPS\d|PROMPT\w*|RPROMPT\w*|TERM\w*|ITERM\w*|LC_TERMINAL\w*|ZSH\w*|_?P9K\w*|POWERLEVEL\w*|XPC_\w+)$/.test(name);
/**
 * Variables the runner keeps from its own (launchd's) env when it has them: who and where it is, its ssh-agent, its own
 * settings (DULL_*, and ROUTINES_*: their pre-Dull names).
 */
const keepsOwn = (name: string) => /^(HOME|USER|LOGNAME|TMPDIR|SSH_AUTH_SOCK)$/.test(name) || /^(DULL|ROUTINES)_/.test(name);

/** The runner's env with the login shell's merged in (its session variables left out; HOME, USER, … kept when present). */
export function mergeLoginEnv(own: Record<string, string | undefined>, login: Record<string, string>): Record<string, string | undefined> {
  const out = { ...own };
  for (const [k, v] of Object.entries(login)) {
    if (isSessionEnv(k) || (keepsOwn(k) && own[k] !== undefined)) continue;
    out[k] = v;
  }
  return out;
}

/** Claude Code's own login variables (= creds-guard's CLAUDE_AUTH_ENV): kept for agents, never for scripts or config. */
export const CLAUDE_LOGIN_ENV = /^(ANTHROPIC_API_KEY|ANTHROPIC_AUTH_TOKEN|CLAUDE_CODE_OAUTH_TOKEN)$/i;

/**
 * config.json `env`: explicit, non-secret overrides (applied last). Names must be plain; values strings; a secret-looking
 * name (`isSecret`, e.g. one scrubEnv strips) is refused: secrets stay in the login shell or the CLI's own store.
 */
export function envOverrides(raw: unknown, isSecret: (name: string) => boolean): { env: Record<string, string>; refused: string[] } {
  const env: Record<string, string> = {};
  const refused: string[] = [];
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { env, refused };
  for (const [k, v] of Object.entries(raw)) {
    if (!ENV_NAME.test(k) || typeof v !== "string" || isSecret(k) || CLAUDE_LOGIN_ENV.test(k)) refused.push(k);
    else env[k] = v;
  }
  return { env, refused };
}

/** Names of `env` that `scrub` (creds-guard scrubEnv with this machine's guard) takes away from agents. Sorted, names only. */
export const strippedEnvNames = (env: Record<string, string | undefined>, scrub: (e: Record<string, string | undefined>) => Record<string, unknown>) => {
  const kept = scrub(env);
  return Object.keys(env).filter((k) => !(k in kept)).sort();
};

/** `~` / `~/…` → under `home`; else as given. */
export const expandHome = (p: string, home: string) => (p === "~" ? home : p.startsWith("~/") ? `${home.replace(/[\\/]+$/, "")}/${p.slice(2)}` : p);

/** Why this machine refuses to run a session with these options (never without permission checks), or null. */
export function refusedOptions(o: Record<string, unknown> | null | undefined): string | null {
  if (o?.permissionMode === "bypassPermissions" || o?.allowDangerouslySkipPermissions)
    return "This runner never runs agents without permission checks (bypassPermissions). Pick another permission mode.";
  return null;
}

/** The names to look a capability's command up by on this machine: its basename (no .exe/.cmd/.bat/.ps1), then its id. */
export function toolCandidates(command: string, id: string): string[] {
  const base = command.trim().replace(/^["']|["']$/g, "").replace(/\\/g, "/").split("/").pop() ?? "";
  const name = base.replace(/\.(exe|cmd|bat|ps1)$/i, "");
  return [...new Set([name, id].filter((n) => /^[\w.+-]+$/.test(n)))];
}
/** The first path in `command -v` / `where` output, or null. */
export const firstLine = (out: string): string | null => out.split(/\r?\n/).map((s) => s.trim()).find(Boolean) ?? null;
/** `--version` output → its first non-empty line, ≤ 80 characters, or null. */
export const versionLine = (out: string): string | null => firstLine(out)?.slice(0, 80) ?? null;

/** The capabilities for this machine's guard: as sent, plus a copy per CLI found here with this machine's path. */
export function capsWithPaths<C extends { id: string; command: string }>(caps: C[], found: { id: string; found: boolean; path: string | null }[]): C[] {
  const extra = caps.flatMap((c) => {
    const hit = found.find((r) => r.id === c.id && r.found && r.path);
    return hit && hit.path !== c.command ? [{ ...c, command: hit.path! }] : [];
  });
  return [...caps, ...extra];
}

/** The last `max` characters of a script's output (the server cuts its tail for the log). */
export const lastChars = (s: string, max = 16_000) => (s.length > max ? s.slice(-max) : s);

/**
 * A failed connection, readable: Node's fetch only says "fetch failed" and keeps the reason in its cause (EHOSTUNREACH,
 * ECONNREFUSED, ENOTFOUND, ETIMEDOUT, …; an AggregateError's first code when several addresses were tried). On macOS
 * EHOSTUNREACH to a LAN address is usually the Local Network permission (a launchd service without it can't reach the LAN).
 */
export function netErrorText(e: unknown, platform: string): string {
  type Coded = { message?: unknown; code?: unknown; cause?: Coded; errors?: Coded[] };
  const err = e as Coded | null | undefined;
  const text = String(err?.message ?? e);
  const c = err?.cause?.code ?? err?.cause?.errors?.find((x) => x?.code)?.code ?? err?.code;
  const code = typeof c === "string" && c ? c : null;
  const out = code && !text.includes(code) ? `${text} (${code})` : text;
  return platform === "darwin" && /\bEHOSTUNREACH\b/.test(out)
    ? `${out}. macOS: allow Local Network for bun in System Settings › Privacy & Security › Local Network.`
    : out;
}

/** Reconnect delay: 1 s doubling to 30 s, ±20% jitter so machines don't reconnect in step. */
export function backoffMs(attempt: number, rand = Math.random()): number {
  const base = Math.min(30_000, 1000 * 2 ** Math.max(0, attempt));
  return Math.round(base * (0.8 + 0.4 * rand));
}

/**
 * ExitPlanMode with only planFilePath: the plan's text goes along as `plan` (the server can't read files on this machine).
 * `read` returns null when the file can't (or may not) be read.
 */
export function withPlan(tool: string, input: Record<string, unknown>, read: (file: string) => string | null): { input: Record<string, unknown>; added: boolean } {
  if (tool !== "ExitPlanMode" || input.plan || typeof input.planFilePath !== "string") return { input, added: false };
  const plan = read(input.planFilePath);
  return plan ? { input: { ...input, plan }, added: true } : { input, added: false };
}
/** The added `plan` stays out of what the SDK gets back. */
export function withoutPlan<R>(result: R, added: boolean): R {
  const r = result as { behavior?: string; updatedInput?: Record<string, unknown> };
  if (!added || r?.behavior !== "allow" || !r.updatedInput || !("plan" in r.updatedInput)) return result;
  const { plan: _plan, ...rest } = r.updatedInput;
  return { ...r, updatedInput: rest } as R;
}

// ---------- stats (stats.ts; docs/MACHINES.md §10) ----------
/** = os.CpuInfo["times"] (ms per state since boot). */
export interface CpuTimes { user: number; nice: number; sys: number; idle: number; irq: number }

/** CPU busy % over all cores between two os.cpus() readings: Σbusy / Σtotal × 100, one decimal, 0..100 (0 when no time passed). */
export function cpuBusy(prev: readonly { times: CpuTimes }[], next: readonly { times: CpuTimes }[]): number {
  const sum = (cpus: readonly { times: CpuTimes }[]) => cpus.reduce((a, { times: t }) => {
    const busy = t.user + t.nice + t.sys + t.irq;
    return { busy: a.busy + busy, total: a.total + busy + t.idle };
  }, { busy: 0, total: 0 });
  const a = sum(prev), b = sum(next);
  const total = b.total - a.total;
  if (!(total > 0)) return 0;
  return Math.round(Math.min(100, Math.max(0, ((b.busy - a.busy) / total) * 100)) * 10) / 10;
}

/**
 * macOS `vm_stat` → memory used in bytes, counted like Activity Monitor / Stats: (active + inactive + speculative + wired +
 * occupied by compressor − purgeable − file-backed) × the page size of its header. Null when the header or one of active,
 * inactive, wired down, occupied by compressor is missing (speculative, purgeable and file-backed count 0 when absent).
 */
export function parseVmStat(text: string): { used: number } | null {
  const pageSize = Number(/page size of (\d+) bytes/.exec(text)?.[1]);
  if (!(pageSize > 0)) return null;
  const pages = new Map<string, number>();
  for (const line of text.split(/\r?\n/)) {
    const m = /^"?([^":]+)"?:\s+(\d+)\.?\s*$/.exec(line.trim());
    if (m) pages.set(m[1]!.trim().toLowerCase(), Number(m[2]));
  }
  const get = (k: string) => pages.get(k);
  const [active, inactive, wired, compressor] = ["pages active", "pages inactive", "pages wired down", "pages occupied by compressor"].map(get);
  if (active === undefined || inactive === undefined || wired === undefined || compressor === undefined) return null;
  const opt = (k: string) => get(k) ?? 0;
  const used = active + inactive + opt("pages speculative") + wired + compressor - opt("pages purgeable") - opt("file-backed pages");
  return { used: Math.max(0, used) * pageSize };
}

/**
 * macOS `netstat -ib -n` → bytes received / sent since boot over the Wi-Fi and Ethernet interfaces: only the `<Link#N>`
 * row of each `en<digits>` interface (a trailing `*` = down, still counted so the sum doesn't jump); lo*, utun* (a VPN
 * such as Twingate or Tailscale would count its traffic twice), awdl, llw, bridge, anpi, ap … are left out. Columns are read from the
 * end of the row (Address may be empty): Ibytes = 5th from the end, Obytes = 2nd from the end. Null without such a row.
 */
export function parseNetstatIb(text: string): { rx: number; tx: number } | null {
  let rx = 0, tx = 0, found = false;
  for (const line of text.split(/\r?\n/)) {
    const t = line.trim().split(/\s+/);
    if (t.length < 8 || !/^en\d+\*?$/.test(t[0]!) || !/^<Link#\d+>$/.test(t[2]!)) continue;
    const ib = t[t.length - 5]!, ob = t[t.length - 2]!;
    if (!/^\d+$/.test(ib) || !/^\d+$/.test(ob)) continue;
    rx += Number(ib);
    tx += Number(ob);
    found = true;
  }
  return found ? { rx, tx } : null;
}

/**
 * macOS `iostat -Id` → MB transferred (read + write) since boot over every disk: the last line made only of numbers holds
 * `KB/t xfrs MB` per disk, so every third number is a disk's MB. Null without such a line.
 */
export function parseIostatMB(text: string): number | null {
  const rows = text.split(/\r?\n/).map((l) => l.trim().split(/\s+/)).filter((t) => t.length && t.every((x) => /^\d+(\.\d+)?$/.test(x)));
  const last = rows.at(-1);
  if (!last || last.length % 3 !== 0) return null;
  let mb = 0;
  for (let i = 2; i < last.length; i += 3) mb += Number(last[i]);
  return mb;
}

/**
 * Per-second rate of a counter since boot between two readings `seconds` apart (real time, so a reading right after the
 * machine woke averages over its sleep). Null without a baseline, when no time passed, or when it went backwards (a
 * reboot, an interface reset): the caller re-baselines with the new reading.
 */
export function perSecond(prev: number | null, next: number | null, seconds: number): number | null {
  if (prev === null || next === null || !(seconds > 0) || next < prev) return null;
  return Math.round((next - prev) / seconds);
}

// ---------- battery (battery.ts; docs/MACHINES.md §10b) ----------
/**
 * macOS `pmset -g batt` → the internal battery: its `-InternalBattery-0 (id=…)\t85%; discharging; 4:12 remaining present:
 * true` line. State: discharging; charging or "finishing charge" → charging; charged; "AC attached" / "not charging" → ac.
 * Minutes from "H:MM remaining" while charging or discharging (to full / to empty); null for "(no estimate)", for charged
 * and ac, and for a discharging 0:00 (macOS prints it while it is still estimating). Percent rounded, clamped 0..100.
 * null = no battery (a desktop Mac: only the "Now drawing from" line); undefined = unexpected output.
 */
export function parsePmsetBatt(text: string): RunnerBattery | null | undefined {
  const line = text.split(/\r?\n/).find((l) => l.includes("InternalBattery"));
  if (!line) return /Now drawing from/.test(text) ? null : undefined;
  const m = /\s(\d+(?:\.\d+)?)%;\s*([^;]+?)\s*(?:;\s*(.*))?$/.exec(line);
  if (!m) return undefined;
  const percent = Math.min(100, Math.max(0, Math.round(Number(m[1]))));
  const word = m[2]!.toLowerCase();
  const rest = (m[3] ?? "").toLowerCase();
  const state: RunnerBattery["state"] | null =
    word === "ac attached" || word === "not charging" || /\bnot charging\b/.test(rest) ? "ac"
    : word === "discharging" ? "discharging"
    : word === "charging" || word === "finishing charge" ? "charging"
    : word === "charged" ? "charged"
    : null;
  if (!state) return undefined;
  const time = /(\d+):(\d{2}) remaining/.exec(rest);
  let minutesLeft = time && (state === "charging" || state === "discharging") ? Number(time[1]) * 60 + Number(time[2]) : null;
  if (state === "discharging" && minutesLeft === 0) minutesLeft = null;
  return { percent, state, minutesLeft };
}

// ---------- a task's notes folder (notes.ts; notes_get / notes_put, runner 0.7.0; d-0070, docs/MACHINES.md §11.6) ----------
/** A notes frame's task id names one folder (remoteNotesDir): letters, digits, "_" and "-" only. */
export const isTaskId = (id: unknown): id is string => typeof id === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(id);

/**
 * A credential-looking file name (the last segment of `rel`): CREDENTIAL_FILES or one of the guard's protectedFiles, matched
 * the way the guard matches them (creds-guard isProtectedPath, any case). A notes carry never reads or sends one.
 */
export function isCredentialFile(rel: string, protectedFiles: readonly string[] = []): boolean {
  const base = String(rel).split("/").pop() ?? "";
  return isProtectedPath(base, { enabled: true, protectedPaths: [], allowPaths: [], passEnv: [], protectedFiles: [...CREDENTIAL_FILES, ...protectedFiles] });
}

/**
 * What a notes frame carries (NotesFiles) of candidate files: notes paths only (isNotesPath), no credential-looking names
 * (isCredentialFile with the guard's protectedFiles), text only (a string without a NUL byte), each ≤ NOTES_FILE_MAX chars,
 * together ≤ NOTES_TOTAL_MAX (the largest left out first). Used on both ends: for a folder read off disk and for a frame
 * received. skipped = the paths left out, sorted.
 */
export function selectNotes(found: readonly { rel: string; text: unknown }[], protectedFiles: readonly string[] = []): { files: NotesFiles; skipped: string[] } {
  const skipped: string[] = [];
  const ok: { rel: string; text: string }[] = [];
  for (const f of found) {
    if (isNotesPath(f.rel) && !isCredentialFile(f.rel, protectedFiles) && typeof f.text === "string" && f.text.length <= NOTES_FILE_MAX && !f.text.includes("\u0000")) ok.push({ rel: f.rel, text: f.text });
    else skipped.push(String(f.rel));
  }
  ok.sort((a, b) => a.text.length - b.text.length);
  let total = 0;
  const keep: typeof ok = [];
  for (const f of ok) {
    if (total + f.text.length > NOTES_TOTAL_MAX) { skipped.push(f.rel); continue; }
    total += f.text.length;
    keep.push(f);
  }
  const files: NotesFiles = {};
  for (const f of keep.sort((a, b) => (a.rel < b.rel ? -1 : 1))) files[f.rel] = f.text;
  return { files, skipped: skipped.sort() };
}

/** A received `files` value (untrusted) as candidates for selectNotes: an object's entries, else none. */
export const notesEntries = (files: unknown): { rel: string; text: unknown }[] =>
  files && typeof files === "object" && !Array.isArray(files) ? Object.entries(files).map(([rel, text]) => ({ rel, text })) : [];
