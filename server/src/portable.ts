// Tooling and state that travel between computers (owner, 2026-11-25, d-0070; docs/MACHINES.md §11.6). Pure: the repo
// probe (git state + portability findings) as a bash script and its parser, the texts made of them, and the path mapping
// a migration applies to the diary and notes. agent.ts runs the probe (probe.ts) and acts on it.
import type { GuardConfig, HandoverGit, PortabilityHit } from "../../shared/types.ts";
import { CREDENTIAL_FILES } from "../../shared/runner.ts";
import { clip } from "./util.ts";

/** What the probe found in a task's folder. git = null: not a git repo (or git failed). */
export interface RepoProbe { git: HandoverGit | null; hits: PortabilityHit[] }

// ---------- the probe script ----------
/** Caps: @line / @file lines the script prints, findings kept, a finding's text. */
const MAX_LINES = 200;
const MAX_FILES = 50;
const MAX_HITS = 50;
const TEXT_MAX = 120;

/**
 * Paths no scan reads (lowercase globs, relative to the task's folder): credentials first (the server runs the probe
 * outside the agents' guard, so it must never read or print them; the live guard's own rules come on top, guardSkipGlobs),
 * then tests, fixtures, logs and lockfiles.
 */
const SKIP_GLOBS = [
  "**/creds/**", ...CREDENTIAL_FILES.map((g) => `**/${g}`),
  "**/test/**", "**/tests/**", "**/__tests__/**", "**/fixtures/**", "**/*.test.*", "**/*.spec.*",
  "**/*.log", "**/*.lock", "**/*.lockb", "**/*-lock.json", "**/*-lock.yaml",
];

/** A glob -> ERE (POSIX, for awk), read as the guard reads globs: "**\/" = any folders, "**" = anything, "*" / "?" within a segment. */
function globEre(g: string): string {
  let re = "";
  for (let i = 0; i < g.length; i++) {
    const c = g[i]!;
    if (c === "*" && g[i + 1] === "*") {
      i++;
      if (g[i + 1] === "/") { re += "(.*/)?"; i++; } else re += ".*";
    } else if (c === "*") re += "[^/]*";
    else if (c === "?") re += "[^/]";
    else re += c.replace(/[.+^$()|[\]{}\\]/g, "\\$&");
  }
  return re;
}
/**
 * Every skipped path (SKIP_GLOBS + extra), anchored, lowercase (awk matches tolower(path)). Applied to file NAMES before
 * git diff or grep opens a file. Not git pathspec excludes: on a paired machine the runner's credentials guard blocks a
 * command that names credential paths (":(exclude)**\/creds/**"), while an anchored regex passes as a regex.
 */
const skipEre = (extra: readonly string[]) => `^(${[...new Set([...SKIP_GLOBS, ...extra])].map(globEre).join("|")})$`;

/** A guard path or a folder as compared here: "/", Git Bash /d/ -> d:/, ~ -> home (null: unknown), no trailing "/", lowercase. */
function absNorm(p: string, home: string | null): string | null {
  let s = p.trim().replace(/\\/g, "/");
  if (s === "~" || s.startsWith("~/")) {
    if (!home) return null;
    s = home.replace(/\\/g, "/") + s.slice(1);
  }
  s = s.replace(/^\/([a-zA-Z])(\/|$)/, "$1:/");
  if (!/^[a-zA-Z]:\//.test(s) && !s.startsWith("/")) s = `/${s}`; // the guard reads a relative rule from the root
  return s.replace(/\/+$/, "").toLowerCase();
}

/**
 * The live guard's rules as probe skip globs relative to the task's folder (the owner's additions to the guard apply to the
 * probe too): protected file names anywhere, "**\/…" path globs as they are, an absolute protected path inside the folder
 * as its relative part ("**" = everything when the folder is inside one). Absolute globs, and ~ without a home, aren't
 * mapped. Lowercase, deduped, no control characters (they go into the script). home = that computer's home, null = unknown.
 */
export function guardSkipGlobs(guard: Pick<GuardConfig, "protectedPaths" | "protectedFiles">, folder: string, home: string | null): string[] {
  const out = guard.protectedFiles.map((g) => `**/${g.trim()}`);
  const root = absNorm(folder, home);
  for (const rule of guard.protectedPaths) {
    const r = rule.trim().replace(/\\/g, "/");
    if (r.startsWith("**/")) { out.push(r); continue; }
    const abs = /[*?]/.test(r) ? null : absNorm(r, home);
    if (!abs || !root) continue;
    if (root === abs || root.startsWith(`${abs}/`)) out.push("**");
    else if (abs.startsWith(`${root}/`)) { const rel = abs.slice(root.length + 1); out.push(rel, `${rel}/**`); }
  }
  return [...new Set(out.map((g) => g.toLowerCase()))].filter((g) => g !== "**/" && !/[\u0000-\u001f\u007f]/.test(g));
}

/**
 * The cheap line prefilter (lowercase ERE): drive paths, home and temp folders, Windows shells and script files. JS
 * classifies what passes (classify). The awk form runs on " " + tolower(line) + " " (no anchors needed). The folder names
 * end in a one-letter class ("/privat[e]/"): the same regex, but the script text names no "/private/" path that a guard rule
 * such as "**\/private/**" would take for one (a paired machine's runner checks the script).
 */
const PRE_TAIL = String.raw`/user[s]/|/hom[e]/|appdata(/|\\)+local|/tm[p]/claude|/privat[e]/|/va[r]/folder[s]/|powershell|pwsh|cmd(\.exe)? +/c|cmd\.exe|\.ps1|\.psm1|\.bat`;
const DRIVE_PRE = String.raw`[a-z]:(/|\\)`;
const PRE_GREP = String.raw`(^|[^a-z0-9_])${DRIVE_PRE}|${PRE_TAIL}|\.cmd($|[ "'` + "`])";
const PRE_AWK = String.raw`[^a-z0-9_]${DRIVE_PRE}|${PRE_TAIL}|\.cmd[ "'` + "`]";

/** Single-quoted for bash. */
function sq(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}
/** An ERE as an awk regex literal. */
const awkRe = (ere: string) => `/${ere.replace(/\//g, "\\/")}/`;

/** awk: a line's text from 40 chars before its first prefilter match, 200 chars long (keeps the output small). */
const AWK_CUT = `function cut(t,  s) { s = 1; if (match(" " tolower(t) " ", ${awkRe(PRE_AWK)})) { s = RSTART - 40; if (s < 1) s = 1 } return substr(t, s, 200) }`;

/**
 * awk over `git diff -U0`: tracks the file (+++ b/…) and the new line number (@@ … +c,d @@), prints the added lines that
 * pass the prefilter as "@line <path>\t<n>\t<text>". Counts a hunk's added lines, so an added line starting "++ " isn't
 * taken for a header. skip = skipEre.
 */
const awkDiff = (skip: string) => [
  AWK_CUT,
  `/^diff --git / { rem = 0; f = ""; skip = 1; next }`,
  `rem > 0 && /^\\+/ { if (!skip && match(" " tolower($0) " ", ${awkRe(PRE_AWK)})) print "@line " f "\\t" n "\\t" cut(substr($0, 2)); n++; rem--; next }`,
  `rem > 0 { next }`,
  `/^\\+\\+\\+ / { f = substr($0, 5); sub(/\\t$/, "", f); if (substr(f, 1, 2) == "b/") f = substr(f, 3); else f = ""; skip = (f == "" || tolower(f) ~ ${awkRe(skip)}); next }`,
  `/^@@ / { k = split($3, p, ","); n = substr(p[1], 2) + 0; rem = (k > 1 ? p[2] + 0 : 1); next }`,
].join("\n");

/** awk over `grep -nH` output ("path:n:text"). */
const AWK_GREP = [
  AWK_CUT,
  `{ if (!match($0, /:[0-9]+:/)) next; f = substr($0, 1, RSTART - 1); n = substr($0, RSTART + 1, RLENGTH - 2); t = substr($0, RSTART + RLENGTH); print "@line " f "\\t" n "\\t" cut(t) }`,
].join("\n");

/** awk: untracked names that may be read. */
const awkKeep = (skip: string) => `tolower($0) !~ ${awkRe(skip)}`;
/** awk over `git diff --name-status`: "<status>\t<path>" of the changed files that may be read. */
const awkChanged = (skip: string) => `BEGIN { FS = "\\t" } NF >= 2 && tolower($2) !~ ${awkRe(skip)} { print $1 "\\t" $2 }`;
/** awk: Windows script files among new names. */
const AWK_FILE = `tolower($0) ~ /\\.(ps1|psm1|bat|cmd|vbs)$/ { print "@file " $0 }`;
/** git diff as the scan reads it: no colour, external diff or textconv, fixed a/ b/ prefixes, paths relative to the folder. */
const DIFF_OPTS = "--no-color --no-ext-diff --no-textconv --relative --src-prefix=a/ --dst-prefix=b/";

/** ISO times only: `since` lands in the script. */
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

/**
 * Bash, run in the task's folder (Git Bash on this PC, bash 3.2 + BSD tools on a Mac): the git state, then (since = an ISO
 * time, the task's start) the portability findings among what the repo gained since. Read-only (no index write: optional
 * locks off; core.fsmonitor off, so the repo's own config runs no command). Every line tagged for parseRepoProbe; the git
 * lines come first (probe.ts keeps the head of a long output), "@end" last (absent = cut off). Paths relative to the folder,
 * forward slashes. skip = more globs no scan reads (guardSkipGlobs: the live guard's rules), on top of SKIP_GLOBS.
 */
export function repoProbeScript(since: string | null, skip: readonly string[] = []): string {
  const git = "git -c core.quotepath=off -c core.fsmonitor=false";
  const lines = [
    "export MSYS_NO_PATHCONV=1 GIT_OPTIONAL_LOCKS=0 GIT_LITERAL_PATHSPECS=1 LC_ALL=C",
    `g() { ${git} "$@" 2>/dev/null; }`,
    "g rev-parse --is-inside-work-tree >/dev/null || { echo @norepo; echo @end; exit 0; }",
    'echo "@branch $(g symbolic-ref --short -q HEAD || echo HEAD)"',
    'h=$(g rev-parse --short=8 -q --verify HEAD) && echo "@head $h"',
    "echo \"@remotes $(g remote | wc -l | tr -d ' ')\"",
    'u=$(g rev-parse --abbrev-ref --symbolic-full-name "@{u}") && [ -n "$u" ] && echo "@upstream $u $(g rev-parse --short=8 "@{u}")"',
    'echo "@local $(g rev-list --count HEAD --not --remotes)"',
    "echo \"@dirty $(g status --porcelain | wc -l | tr -d ' ')\"",
  ];
  if (since && ISO.test(since)) {
    // names first (no file is opened), filtered; then only the kept files are diffed or grepped (never xargs on nothing:
    // a bare `git diff base --` would read every file; grep gets /dev/null first, so it never reads stdin). Untracked names
    // reach grep only as regular files, never symlinks (grep would follow one out of the repo).
    const ere = skipEre(skip);
    lines.push(
      `base=$(g rev-list -1 --before=${sq(since)} HEAD)`,
      'if [ -n "$base" ]; then',
      `  ch=$(g diff --name-status --no-renames ${DIFF_OPTS} "$base" -- . | awk ${sq(awkChanged(ere))} | head -2000)`,
      `  un=$(g ls-files -o --exclude-standard | awk ${sq(awkKeep(ere))} | head -500)`,
      `  { printf '%s\\n' "$ch" | awk 'BEGIN { FS = \"\\t\" } $1 == \"A\" { print $2 }'; printf '%s\\n' "$un"; } | awk ${sq(AWK_FILE)} | sort -u | head -${MAX_FILES}`,
      `  pre=${sq(PRE_GREP)}`,
      "  {",
      `    if [ -n "$ch" ]; then printf '%s\\n' "$ch" | cut -f2 | tr '\\n' '\\000' | xargs -0 ${git} diff -U0 ${DIFF_OPTS} "$base" -- 2>/dev/null | awk ${sq(awkDiff(ere))}; fi`,
      `    if [ -n "$un" ]; then printf '%s\\n' "$un" | while IFS= read -r f; do if [ -f "$f" ] && [ ! -L "$f" ]; then printf '%s\\n' "$f"; fi; done | tr '\\n' '\\000' | xargs -0 grep -nIHiE "$pre" -- /dev/null 2>/dev/null | awk ${sq(AWK_GREP)}; fi`,
      `  } | head -${MAX_LINES}`,
      "fi",
    );
  }
  lines.push("echo @end");
  return lines.join("\n") + "\n";
}

// ---------- parsing ----------
/** Chars a path token holds (stops at whitespace, quotes, markup brackets, list separators). */
const P = String.raw`[^\s"'\`<>|*?,;]`;
const DRIVE_PATH = String.raw`(?<![\w/\\])[A-Za-z]:[\\/]${P}*`;
const HOME_PATH = String.raw`(?<![\w.~/\\-])\/(?:Users|home)\/[^\s"'\`<>|*?,;/\\]+\/${P}*`;
const POSIX_TEMP = String.raw`(?<![\w.~/\\-])\/(?:tmp\/claude|private\/tmp\/|private\/var\/folders\/|var\/folders\/)${P}*`;
/** Drive paths, home folders and POSIX temp folders (case-sensitive: "/users/1" is a URL route, not a Mac home). */
const PATHS = new RegExp(`${DRIVE_PATH}|${HOME_PATH}|${POSIX_TEMP}`, "g");
/** A Windows temp folder without a drive (%USERPROFILE%\AppData\Local\Temp\…, ~/AppData/…). */
const BARE_TEMP = new RegExp(String.raw`(?<!${P})${P}*?AppData[\\/]+Local[\\/]+Temp(?!\w)${P}*`, "gi");
const IS_TEMP = /AppData[\\/]+Local[\\/]+Temp(?!\w)|^\/(?:tmp\/claude|private\/tmp\/|private\/var\/folders\/|var\/folders\/)/i;
const IS_DRIVE = /^[A-Za-z]:/;
/** Windows-only commands and script files (a .cmd file only as a whole word: opts.cmd is code). */
const TOOLS = new RegExp([
  String.raw`(?<![\w.$-])(?:powershell|pwsh)(?:\.exe)?(?![\w-])`,
  String.raw`(?<![\w.$-])cmd(?:\.exe)?\s+\/[ck]\b`,
  String.raw`(?<![\w.$-])cmd\.exe(?![\w-])`,
  String.raw`(?<![\w.~/\\-])[\w.~/\\-]*[\w-]\.(?:ps1|psm1|bat)(?![\w-])`,
  // x.cmd quoted, after a folder, or as the line's command (not opts.cmd in code or prose)
  String.raw`(?<=["'\`])[\w.-]*[\w-]\.cmd(?=["'\`])|(?<=[/\\])[\w.-]*[\w-]\.cmd(?![\w.(-])|(?<=^\s*)[\w.-]*[\w-]\.cmd(?=\s|$)`,
].join("|"), "gi");

/** Brackets and sentence punctuation around a matched path. */
const trimPath = (s: string) => s.replace(/^[([{]+/, "").replace(/[.,:;!?)\]}…]+$/, "");

/** All path tokens in a line, in order. */
function pathsIn(text: string): { at: number; path: string }[] {
  const all = [...text.matchAll(PATHS), ...text.matchAll(BARE_TEMP)].map((m) => ({ at: m.index ?? 0, path: trimPath(m[0]) }));
  return all.filter((p) => p.path.length >= 3).sort((a, b) => a.at - b.at);
}

/** An added line -> its finding: a temp folder wins over an absolute path, a path over a Windows tool; null = none exact. */
function classify(text: string): Pick<PortabilityHit, "kind" | "text"> | null {
  const paths = pathsIn(text);
  const temp = paths.find((p) => IS_TEMP.test(p.path));
  if (temp) return { kind: "temp-path", text: clip(temp.path, TEXT_MAX) };
  const abs = paths.find((p) => IS_DRIVE.test(p.path) || /^\/(?:Users|home)\//.test(p.path));
  if (abs) return { kind: "absolute-path", text: clip(abs.path, TEXT_MAX) };
  const tool = text.match(TOOLS);
  return tool ? { kind: "windows-tool", text: clip(trimPath(tool[0]), TEXT_MAX) } : null;
}

const int = (s: string | undefined) => { const n = parseInt(s ?? "", 10); return Number.isFinite(n) && n > 0 ? n : 0; };

/** The probe's output -> its findings (`at` stamps HandoverGit.at). Unknown lines are ignored. */
export function parseRepoProbe(output: string, at: string): RepoProbe {
  const lines = output.split(/\r?\n/);
  // cut off (probe.ts keeps the head of a long output, or a timeout): the last line may be partial
  if (!lines.includes("@end") && /^@(line|file) /.test(lines[lines.length - 1] ?? "")) lines.pop();
  let norepo = false;
  let branch = "";
  let head = "";
  let remotes = 0;
  let upstream: string | null = null;
  let upstreamHead: string | null = null;
  let local = 0;
  let dirty = 0;
  const hits: PortabilityHit[] = [];
  const seen = new Set<string>();
  const add = (h: PortabilityHit) => {
    const k = hitKey(h);
    if (hits.length < MAX_HITS && !seen.has(k)) { seen.add(k); hits.push(h); }
  };
  for (const raw of lines) {
    const line = raw.replace(/\r$/, "");
    const sp = line.indexOf(" ");
    const tag = sp < 0 ? line : line.slice(0, sp);
    const rest = sp < 0 ? "" : line.slice(sp + 1);
    switch (tag) {
      case "@norepo": norepo = true; break;
      case "@branch": branch = rest.trim(); break;
      case "@head": head = rest.trim(); break;
      case "@remotes": remotes = int(rest.trim()); break;
      case "@upstream": {
        const [ref, sha] = rest.trim().split(" ");
        if (ref) { upstream = ref; upstreamHead = sha || null; }
        break;
      }
      case "@local": local = int(rest.trim()); break;
      case "@dirty": dirty = int(rest.trim()); break;
      case "@file": {
        const file = rest.trim().replace(/\\/g, "/");
        if (file) add({ kind: "windows-tool", file, text: clip(file, TEXT_MAX) });
        break;
      }
      case "@line": {
        const [file, n, ...text] = rest.split("\t");
        const found = file ? classify(text.join("\t")) : null;
        if (found) add({ kind: found.kind, file: file!.replace(/\\/g, "/"), ...(int(n) ? { line: int(n) } : {}), text: found.text });
        break;
      }
    }
  }
  const git: HandoverGit | null = norepo || !head ? null : {
    branch: branch || "HEAD", head, upstream, upstreamHead, ahead: local, dirty, hasRemote: remotes > 0, at,
  };
  return { git, hits };
}

// ---------- texts ----------
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/** The upstream as information: "upstream origin/main (b1c2d3e4)". */
const upstreamInfo = (g: HandoverGit) => `upstream ${g.upstream}${g.upstreamHead ? ` (${g.upstreamHead})` : ""}`;

/**
 * One line for rows and notes (ahead = commits on no remote branch): "main a1b2c3d4 = origin/main" (HEAD is the upstream),
 * "feat a1b2c3d4 · all on a remote branch · upstream origin/main (b1c2d3e4)", "main a1b2c3d4 · 3 commits not on any remote ·
 * upstream origin/main (b1c2d3e4)", "wip/x a1b2c3d4 · no upstream · 5 commits not on any remote", "main a1b2c3d4 · no
 * remote"; + " · 4 uncommitted".
 */
export function gitLine(g: HandoverGit): string {
  const off = `${plural(g.ahead, "commit")} not on any remote`;
  const where = !g.hasRemote ? " · no remote"
    : !g.upstream ? (g.ahead ? ` · no upstream · ${off}` : " · no upstream, all on a remote branch")
    : g.ahead ? ` · ${off} · ${upstreamInfo(g)}`
    : g.upstreamHead === g.head ? ` = ${g.upstream}` : ` · all on a remote branch · ${upstreamInfo(g)}`;
  return `${g.branch} ${g.head}${where}${g.dirty ? ` · ${g.dirty} uncommitted` : ""}`;
}

/**
 * confirm_migration's refusal while commits are on no remote branch (none: no remote, or all pushed somewhere). The advice:
 * `git push` when the upstream is the branch's own (origin/feat for feat), else `git push -u origin <branch>`.
 */
export function unpushedRefusal(g: HandoverGit): string | null {
  if (!g.hasRemote || !g.ahead) return null;
  const commits = plural(g.ahead, "commit");
  const then = "then call confirm_migration again. If you can't push, pass unpushed with why.";
  if (g.branch === "HEAD") {
    return `HEAD (detached) has ${commits} not on any remote (HEAD ${g.head}): put them on a branch and push it ` +
      `(\`git switch -c <branch>\`, \`git push -u origin <branch>\`), ${then}`;
  }
  const up = g.upstream ? `, ${g.upstream}${g.upstreamHead ? ` ${g.upstreamHead}` : ""}` : "";
  const push = g.upstream?.endsWith(`/${g.branch}`) ? "git push" : `git push -u origin ${g.branch}`;
  return `${g.branch} has ${commits} not on any remote (HEAD ${g.head}${up}): push them (\`${push}\`), ${then}`;
}

const KIND_LABEL: Record<PortabilityHit["kind"], string> = {
  "windows-tool": "Windows-only tool", "absolute-path": "absolute path", "temp-path": "temp folder",
};

/** One finding as a line: "tools/x.ps1 · Windows-only tool", "docs/a.md:12 · D:/Projects/X/docs/a.md · absolute path". */
export function hitLine(h: PortabilityHit): string {
  if (!h.line && h.text === h.file) return `${h.file} · ${KIND_LABEL[h.kind]}`;
  return `${h.file}${h.line ? `:${h.line}` : ""} · ${h.text} · ${KIND_LABEL[h.kind]}`;
}
/** Dedupe key of a finding (a milestone flags each one once). */
export const hitKey = (h: PortabilityHit) => `${h.kind}|${h.file}|${h.text}`;

/** Findings a nudge lists before "and N more". */
const NUDGE_MAX = 10;

/** report_progress's extra text for new findings at a milestone ("" when none). */
export function portabilityNudge(hits: PortabilityHit[]): string {
  if (!hits.length) return "";
  const shown = hits.slice(0, NUDGE_MAX).map((h) => `- ${hitLine(h)}`);
  const more = hits.length > NUDGE_MAX ? [`- and ${hits.length - NUDGE_MAX} more`] : [];
  return [
    "[Dull] Portability check (what the repo gained since this task started, your commits and others'; the task may move to " +
    "another computer):",
    ...shown, ...more,
    "Kept tooling must run on every computer: the project's runtime, repo-relative paths (no drive letters, home or temp " +
    "folders); OS-specific bits only inside one entry point. Throwaway probes belong in your session scratchpad, not the " +
    "repo. Fix the ones your work added, or say in your next report why one must stay.",
  ].join("\n");
}

// ---------- path mapping ----------
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const normFolder = (p: string) => p.trim().replace(/\\/g, "/").replace(/\/+$/, "");

/**
 * The project's folder on one computer -> its folder on another, in free text (diary, notes): a Windows folder with both
 * slash styles, any case (as Windows is), and in its Git Bash form (/d/…: a lowercase drive letter, then the folders in
 * their real case, as Git Bash prints them; "/d/projects/x/items" may be a URL route); a POSIX folder as written. The path
 * after the root takes the target's separators. "D:/P/X/a.md" with from "D:/P/X", to "/Users/me/P/X" ->
 * "/Users/me/P/X/a.md"; "D:/P/X2" stays.
 */
export function mapRoot(text: string, from: string, to: string): string {
  const f = normFolder(from);
  const t = normFolder(to);
  if (!text || !f || !t || f === t) return text;
  const drive = /^([A-Za-z]):(\/.*)?$/.exec(f);
  const segs = (drive ? drive[2] ?? "" : f).split("/").filter(Boolean).map(escapeRe);
  const sep = String.raw`[\\/]+`;
  const notInPath = String.raw`(?<![\w.~/\\-])`;
  // a Windows root: "D:" then its folders with either separator, any case; or Git Bash "/d" then its folders as written
  const root = drive
    ? String.raw`(?:(?<![\w/\\])${anyCase(drive[1]!)}:${segs.map((s) => sep + anyCase(s)).join("")}` +
      String.raw`|${notInPath}\/${drive[1]!.toLowerCase()}${segs.map((s) => String.raw`\/+` + s).join("")})`
    : String.raw`${notInPath}\/` + segs.join(sep);
  // then the end of the folder's name (a sentence's full stop is fine), and the rest of the path
  const re = new RegExp(String.raw`${root}(?![\w-]|\.[\w-])((?:[\\/][^\s"'\`<>|,;()[\]{}]*)?)`, "g");
  const toPosix = !/^[A-Za-z]:/.test(t);
  return text.replace(re, (_m, tail: string) => t + (toPosix ? tail.replace(/\\+/g, "/") : tail));
}

/** An escaped regex source matching its letters in either case ("Ab" -> "[aA][bB]"; escapes hold no letters). */
const anyCase = (src: string) =>
  [...src].map((c) => {
    const l = c.toLowerCase();
    const u = c.toUpperCase();
    return l !== u && l.length === 1 && u.length === 1 ? `[${l}${u}]` : c;
  }).join("");

/** foreignPaths' POSIX folders that don't exist on Windows. */
const POSIX_ABS = new RegExp(String.raw`(?<![\w.~/\\-])\/(?:Users|home|private|var\/folders|tmp)\/${P}*`, "g");
const DRIVE_ABS = new RegExp(String.raw`(?<![\w/\\])[A-Za-z]:[\\/]${P}*`, "g");

/** Absolute paths left in text that can't exist on the target (a drive letter on a Mac; /Users/… on Windows), ≤ 8. */
export function foreignPaths(text: string, opts: { toWindows: boolean }): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(opts.toWindows ? POSIX_ABS : DRIVE_ABS)) {
    const p = clip(trimPath(m[0]), 100);
    if (p.length >= 3 && !out.includes(p)) out.push(p);
    if (out.length >= 8) break;
  }
  return out;
}
