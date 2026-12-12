#!/usr/bin/env node
// Credentials guard. Two uses:
//  1. Imported by the Dull server as a PreToolUse hook for every agent it runs.
//  2. Run as a Claude Code PreToolUse command hook (reads hook JSON on stdin) to protect ALL sessions on this PC.
// Rule: agents may never read, grep, print, copy or edit credential files or secret env vars. The only allowed
// use of a credential path is as an argument to a single call of a registered CLI marked "usesCreds".
// Shell commands are checked with their env references expanded ($X, ${X}, $env:X, %X%; reasons name the variable,
// never its value); a variable whose value points at credentials may not be read in code, and one in passEnv (kept for
// the CLIs that read it themselves) may not be named in a command at all.
// Config: ../data/guard.json and ../data/capabilities.json (edited from the Dull app). Built-in defaults apply if missing.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const DEFAULT_GUARD = {
  enabled: true,
  protectedPaths: ["~/creds", "**/creds/**", "~/.ssh", "~/.aws", "~/.config/gcloud", "~/.claude/.credentials.json", "~/Library/Keychains"],
  protectedFiles: ["*.p8", "*.p12", "*.pfx", "*.pem", "*.key", "*.jks", "*.keystore", "keystore.properties", ".env", ".env.*", "*service-account*.json", "id_rsa*", "id_ed25519*", ".netrc", ".npmrc", ".pypirc"],
  // ~/creds/README.md: a credentials folder's README holds pointers to the keys, nothing secret (owner, 2026-11-13).
  allowPaths: ["**/.env.example", "**/.env.sample", "**/.env.template", "~/creds/README.md"],
  passEnv: [],
};

const SECRET_ENV = /(token|secret|passw|api_?key|private_?key|credential|auth(?!or)|cookie)/i;
// Claude Code itself needs these to authenticate: kept in the agent process, but envAccess() stops agents reading them.
const CLAUDE_AUTH_ENV = /^(ANTHROPIC_API_KEY|ANTHROPIC_AUTH_TOKEN|CLAUDE_CODE_OAUTH_TOKEN)$/i;
const HOME = os.homedir().replace(/\\/g, "/");
const FILE_TOOLS = { Read: ["file_path"], Write: ["file_path"], Edit: ["file_path"], MultiEdit: ["file_path"], NotebookEdit: ["notebook_path"], NotebookRead: ["notebook_path"] };
const SHELL_TOOLS = new Set(["Bash", "PowerShell"]);
// Built-ins that only take text (a sub-agent's final report, messages, notifications): a report saying "no creds were
// opened" or naming ~/.ssh/config is a mention, not a read (the path scan below blocked such handbacks).
const IGNORED_TOOLS = new Set(["Glob", "Agent", "Task", "TodoWrite", "WebSearch", "WebFetch", "AskUserQuestion", "ExitPlanMode", "EnterPlanMode", "Skill", "ToolSearch",
  "SubagentHandback", "SendMessage", "SendUserMessage", "PushNotification"]);
// The Dull app's own in-process tools that only take text or read app state (never files). Add a new app tool
// here only if it never reads or writes files. Under both MCP server names: "dull", and the pre-Dull "routines" (the app
// was called Routines until 2026-11-20; this file is live for every session at once, also while a pre-Dull server runs).
const APP_TEXT_TOOLS = new Set([
  "update_brief", "report_progress", "suggest_routine_change", "confirm_handoff", "list_agents", "message_agent",
  "message_coordinator", "list_tasks", "get_task", "list_routines", "list_projects", "create_task",
].flatMap((t) => [`mcp__dull__${t}`, `mcp__routines__${t}`]));

// ---------- paths ----------
/** Normalize a path for comparison: forward slashes, git-bash /d/ -> d:/, ~ expanded, resolved against cwd, lowercase. */
export function normPath(p, cwd = process.cwd()) {
  let s = String(p).trim().replace(/^@file:/i, "").replace(/^["']+|["']+$/g, "").replace(/\\/g, "/");
  if (!s) return "";
  s = s.replace(/^\/([a-zA-Z])(\/|$)/, "$1:/").replace(/^\/mnt\/([a-z])\//, "$1:/");
  if (s === "~" || s.startsWith("~/")) s = HOME + s.slice(1);
  else if (/^\$home\b|^\$env:userprofile\b|^%userprofile%/i.test(s)) s = s.replace(/^\$home|^\$env:userprofile|^%userprofile%/i, HOME);
  const abs = /^[a-zA-Z]:\//.test(s) || s.startsWith("/") ? s : path.posix.join(String(cwd).replace(/\\/g, "/"), s);
  return path.posix.normalize(abs).replace(/\/+$/, "").toLowerCase();
}

const globCache = new Map();
function globRe(glob) {
  if (!globCache.has(glob)) {
    let re = "";
    for (let i = 0; i < glob.length; i++) {
      const c = glob[i];
      if (c === "*" && glob[i + 1] === "*") { i++; if (glob[i + 1] === "/") { re += "(?:.*/)?"; i++; } else re += ".*"; }
      else if (c === "*") re += "[^/]*";
      else if (c === "?") re += "[^/]";
      else re += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    }
    globCache.set(glob, new RegExp(`^${re}$`, "i"));
  }
  return globCache.get(glob);
}
const hasGlob = (s) => /[*?]/.test(s);

function matchesPathRule(p, rule) {
  const r = normPath(rule, "/");
  if (!hasGlob(rule)) return p === r || p.startsWith(r + "/");
  const re = globRe(rule.startsWith("**") ? rule.replace(/\\/g, "/").toLowerCase() : r);
  // "**/creds/**" should also match the folder itself
  return re.test(p) || re.test(p + "/") || re.test(p + "/x");
}

export function isProtectedPath(p, cfg) {
  if (!p) return false;
  if (cfg.allowPaths.some((a) => matchesPathRule(p, a))) return false;
  if (cfg.protectedPaths.some((r) => matchesPathRule(p, r))) return true;
  const base = p.split("/").pop();
  return cfg.protectedFiles.some((g) => globRe(g.toLowerCase()).test(base));
}

/** True if `p` is a folder that contains an absolute protected folder (e.g. Grep over D:/). */
function containsProtectedRoot(p, cfg) {
  return cfg.protectedPaths.some((r) => !hasGlob(r) && normPath(r, "/").startsWith(p + "/"));
}

// ---------- environment variables ----------
/** env[name]; `anyCase` also matches another case (Windows names: $env:X, %X%, code accessors). */
function envValue(env, name, anyCase) {
  const v = env[name];
  if (v !== undefined || !anyCase) return v;
  const lower = name.toLowerCase();
  for (const k in env) if (k.toLowerCase() === lower) return env[k];
  return undefined;
}

// One pass, so an expanded value is never expanded again: PowerShell ${env:X} / $env:X, bash ${X} / ${X:-word} / $X, cmd %X%.
const ENV_REF = /\$\{env:([A-Za-z_]\w*)\}|\$env:([A-Za-z_]\w*)|\$\{([A-Za-z_]\w*)(?:(:?)([-=?+])([^}]*))?\}|\$([A-Za-z_]\w*)|%([A-Za-z_]\w*)%/gi;

/** `text` with its env references expanded from `env`. Unset names stay as written; ${X:-word} / ${X-word} give word then (as bash does). */
function expandEnv(text, env) {
  if (!/[$%]/.test(text)) return text;
  return text.replace(ENV_REF, (m, psBraced, ps, name, colon, op, word, bare, cmd) => {
    if (psBraced || ps || cmd) return envValue(env, psBraced || ps || cmd, true) ?? m;
    if (bare) return env[bare] ?? m;
    const v = env[name];
    if (!op) return v ?? m;
    const set = v !== undefined && (!colon || v !== "");
    if (op === "-" || op === "=") return set ? v : word;
    if (op === "+") return set ? word : "";
    return set ? v : m;
  });
}

/**
 * A "path variable": its value is an absolute or ~ path to protected credentials, or a folder holding a protected root
 * (D:/ holds D:/creds). The home folder and its parents don't count: ~ is always at hand, and the path checks guard
 * what is under it.
 */
function isCredsPath(value, cfg, env) {
  const s = String(value ?? "").trim().replace(/^["']+|["']+$/g, "");
  if (!/^(~(?=[\\/]|$)|[\\/]|[A-Za-z]:[\\/])/.test(s)) return false;
  const p = normPath(s, "/");
  if (isProtectedPath(p, cfg)) return true;
  if (!containsProtectedRoot(p, cfg)) return false;
  const homes = [HOME, env.HOME, env.USERPROFILE].filter(Boolean).map((h) => normPath(h, "/"));
  return !homes.some((h) => h === p || h.startsWith(p + "/"));
}

// What reads an env var's value in code or by name: process.env.X / ["X"], os.environ["X"] / .get("X"), getenv("X"),
// ENV["X"], [Environment]::GetEnvironmentVariable("X"), PowerShell $env:X / ${env:X}. (printenv X: envReads.)
const ENV_READ = /\$\{?env:([A-Za-z_]\w*)|process\.env\.([A-Za-z_]\w*)|process\.env\[\s*["']([^"']+)["']|os\.environ\[\s*["']([^"']+)["']|os\.environ\.get\(\s*["']([^"']+)["']|getenv\(\s*["']([^"']+)["']|\bENV\[\s*["']([^"']+)["']|getenvironmentvariable\(\s*["']([^"']+)["']/gi;

// An accessor reads env only where a runtime of its language runs: process.env under node/bun/deno/tsx, os.environ under
// python/pypy, ENV under ruby/julia/crystal, $env: and GetEnvironmentVariable under pwsh/dotnet/csi. A grep pattern, a
// commit message or JS written out by a python script is text.
const RUNTIME = {
  js: /\b(?:node|nodejs|bun|bunx|deno|tsx|ts-node|npx|pnpx|zx|esno|jiti)\b/i,
  py: /\b(?:i?python[\d.]*|pypy[\d.]*|py|uv)\b/i,
  rb: /\b(?:ruby|irb|rails|rake|julia|crystal)\b/i,
  ps: /\b(?:pwsh|powershell|dotnet|csi)\b/i,
};
/** True when `cmd` runs a runtime of `lang` (the PowerShell tool is one itself), named as written or as the shell reads
 *  it once quotes and escapes are gone (n\ode, 'no'de, nod""e). */
const runs = (lang, cmd, shell) => (lang === "ps" && shell === "PowerShell") || RUNTIME[lang].test(cmd) ||
  shellCommands(cmd, shell).some((words) => words.some((w) => RUNTIME[lang].test(w)));
/** The language an accessor's text belongs to; getenv( fits several, so no language. */
const langOf = (accessor) => (/^process\.env/i.test(accessor) ? "js" : /^os\.environ/i.test(accessor) ? "py" : /^env\[/i.test(accessor) ? "rb" : /^\$\{?env:|^getenvironmentvariable/i.test(accessor) ? "ps" : null);

/** The env names a command reads through an accessor, `printenv NAME …` or `declare -p NAME` / `typeset -p NAME`. */
function envReads(cmd, shell) {
  const names = [];
  for (const m of cmd.matchAll(ENV_READ)) {
    const lang = langOf(m[0]);
    if (lang && !runs(lang, cmd, shell)) continue; // text, not code that runs
    // process.env.X = "v" sets it; == => =~ read it. Not in PowerShell: in @{ $env:X = 1 } the key is read.
    if (lang !== "ps" && /^\]?\s*=(?![=>~])/.test(cmd.slice(m.index + m[0].length))) continue;
    names.push(m.slice(1).find(Boolean));
  }
  for (const m of cmd.matchAll(/\b(?:printenv|(?:declare|typeset)(?=\s+-\w*p)(?:\s+-\w+)*)\b([^;&|<>()\n]*)/g))
    names.push(...m[1].trim().split(/\s+/).filter((w) => /^[A-Za-z_]\w*$/.test(w)));
  return names;
}

// ---------- shell commands ----------
// A shell word is a run of adjacent "…", '…' and unquoted segments: "$HOME"/.ssh and ~/".ssh" are one word each.
const SEGMENT = /"([^"]*)"|'([^']*)'|([^\s"';|&<>()`]+)/g;
const WORD = new RegExp(`(?:${SEGMENT.source})+`, "g");
const unflag = (t) => t.replace(/^(?:--?[\w-]+|[A-Za-z_]\w*)=/, "").replace(/^@file:/i, ""); // --flag=, NAME= (F=… ; cat $F)

/** The words of `cmd`, quotes dropped (and a leading --flag= / @file:). With `parts`, a word joined from several
 *  segments is followed by them too, so a quoted value stays checked on its own (X="…", -Path:"…"). */
function tokens(cmd, parts = false) {
  const out = [];
  for (const [w] of cmd.matchAll(WORD)) {
    const segs = [...w.matchAll(SEGMENT)].map((m) => m[1] ?? m[2] ?? m[3]);
    for (const t of [segs.join(""), ...(parts && segs.length > 1 ? segs : [])].map(unflag)) if (t) out.push(t);
  }
  return out;
}
/** With `anchors`, a token starting with ^ is a regex anchor (grep '^\.env'), not a path. */
const looksLikePath = (t, anchors = false) => !(anchors && t.startsWith("^")) && (/[\\/]/.test(t) || /\.[a-z0-9]{1,12}$/i.test(t) || /^~|^creds$/i.test(t));

// <<'EOF' … EOF / <<"EOF" … EOF: bash expands nothing inside a quoted heredoc.
const QUOTED_HEREDOC = /<<-?[ \t]*(['"])([A-Za-z_]\w*)\1[^\n]*\n[\s\S]*?\n[ \t]*\2[ \t]*(?=\n|$)/g;

/** What bash itself would expand: drop quoted heredoc bodies and single-quoted strings. */
const bashExpanded = (cmd) => cmd.replace(QUOTED_HEREDOC, "").replace(/'[^'\n]*'/g, "''");

/** What actually executes: drop quoted heredoc bodies that are only being written to a file (cat/tee > file). */
function executedText(cmd) {
  return cmd.replace(QUOTED_HEREDOC, (m, _q, _tag, offset, whole) => {
    const line = whole.slice(whole.lastIndexOf("\n", offset) + 1, offset);
    return /(^|[;&|(]\s*)(cat|tee)\b/.test(line.trim()) || /^\s*(cat|tee)\b/.test(line) ? "" : m;
  });
}

// env options whose value is the next word (GNU and BSD): -u / --unset NAME, -C / --chdir DIR, -P PATH, -L / -U USER.
const ENV_VALUE_FLAG = /^(?:-[uCPLU]|--unset|--chdir)$/;

/** True when env's arguments run no command, only flags and NAME=val (env -u X and env A=1 print the environment).
 *  -S's string is split and read the same way. */
function envRunsNothing(args) {
  for (let j = 0; j < args.length; j++) {
    const a = args[j];
    const split = a === "-S" || a === "--split-string" ? args[++j] : /^-S.|^--split-string=/.test(a) ? a.replace(/^-S|^--split-string=/, "") : null;
    if (split !== null) return envRunsNothing([...String(split ?? "").split(/\s+/).filter(Boolean), ...args.slice(j + 1)]);
    if (ENV_VALUE_FLAG.test(a)) j++;
    else if (!a.startsWith("-") && !/^[A-Za-z_]\w*=/.test(a)) return false;
  }
  return true;
}

/** The command (as written) when one simple command prints the whole environment: env with only flags and NAME=val,
 *  printenv with only flags, set, export (or export -p), declare / typeset with no args or only -p / -x, compgen -e. */
function listsEnv(words) {
  let k = 0;
  while (k < words.length && /^[A-Za-z_]\w*=/.test(words[k])) k++; // VAR=1 env
  const [first = "", ...args] = words.slice(k);
  const name = path.posix.basename(first.replace(/\\/g, "/")).toLowerCase();
  const listed = (name === "env" && envRunsNothing(args)) || (name === "printenv" && args.every((x) => x.startsWith("-"))) ||
    (name === "set" && !args.length) || (name === "export" && args.every((x) => x === "-p")) ||
    ((name === "declare" || name === "typeset") && args.every((x) => /^-[px]+$/.test(x))) ||
    (name === "compgen" && args.join(" ").toLowerCase() === "-e");
  return listed ? [name, ...args].join(" ") : null;
}

function envAccess(rawCmd, cfg, shell, env) {
  const cmd = executedText(rawCmd);
  const c = cmd.toLowerCase();
  if (/(get-childitem|gci|dir|ls|get-item|gi)\s+env:/i.test(c) || /\[environment\]::getenvironmentvariables/.test(c) ||
    (/process\.env\s*[)\];,]|json\.stringify\(process\.env/.test(c) && runs("js", cmd, shell)) || (/os\.environ\s*[)\];,]/.test(c) && runs("py", cmd, shell)))
    return "Dumping environment variables is not allowed (they may hold secrets).";
  const passed = (name) => cfg.passEnv.some((n) => n.toLowerCase() === name.toLowerCase());
  // A passEnv variable that points at credentials stays in the agents' env for the CLIs that read it themselves, but a
  // command may not name it at all: the guard can't follow its value into a program (gplay --key "$X", node -e …).
  for (const name of cfg.passEnv) {
    if (!/^[A-Za-z_]\w*$/.test(name) || !isCredsPath(envValue(env, name, true), cfg, env)) continue;
    if (new RegExp(`\\b${name}\\b`, "i").test(cmd))
      return `${name} points at protected credentials. It stays in the environment only for the CLIs that read it themselves: run them without naming it (not even as an argument), and never read or print it.`;
  }
  for (const name of envReads(cmd, shell)) {
    if (SECRET_ENV.test(name) && !passed(name)) return `Reading the secret-looking environment variable ${name} is not allowed (matched the code that reads it). To write or search for the name, create the file with the Write or Edit tool, or grep it without an interpreter; to use the value, run the CLI that reads it itself.`;
    if (isCredsPath(envValue(env, name, true), cfg, env)) return `Reading the environment variable ${name} is not allowed: it points at protected credentials.`;
  }
  // In PowerShell, $name is a script variable, not the environment. In bash, $VAR is expanded by the shell itself,
  // except inside single quotes and quoted heredocs (so code written through `cat <<'EOF'` with ${x} templates is fine).
  if (shell !== "PowerShell") {
    for (const m of bashExpanded(rawCmd).matchAll(/\$\{?([A-Za-z_]\w*)\}?|%([A-Za-z_]\w*)%/g)) {
      const name = m[1] ?? m[2];
      if (SECRET_ENV.test(name) && !passed(name)) return `Reading the secret-looking environment variable ${name} is not allowed (the shell would expand it). To write the name literally, single-quote it or write the file with the Write tool.`;
    }
  }
  return null;
}

function credCliNames(caps) {
  const names = new Set();
  for (const c of caps) if (c.enabled !== false && c.usesCreds && c.kind !== "note" && c.command) {
    names.add(normPath(c.command, "/"));
    names.add(path.posix.basename(c.command.replace(/\\/g, "/")).toLowerCase().replace(/\.(exe|cmd|bat|ps1)$/, ""));
    if (c.id) names.add(String(c.id).toLowerCase());
  }
  return names;
}

// ---------- macOS Keychain (the `security` CLI) ----------
// Subcommands that print Keychain secrets; -w (password) and -g (attributes + password) make any other one print them too.
const KEYCHAIN_READS = new Set(["find-generic-password", "find-internet-password", "dump-keychain", "export"]);
const SECRET_FLAG = /^-[A-Za-z]*[wg][A-Za-z]*(?=$|[<>])/;
// Words that run the word after them (and their own options) as the command, shell keywords included.
const CMD_PREFIXES = new Set(["sudo", "env", "command", "exec", "nohup", "time", "nice", "xargs", "!", "{", "if", "then", "else", "elif", "do", "while", "until"]);
const PREFIX_VALUE_FLAG = /^-[aguCDILn]$/; // sudo -u USER, env -u NAME, nice -n 5, xargs -I {}: the next word is the flag's value
const SHELLS = /^(?:(?:ba|z|da|k|fi|pw)?sh|powershell)$/;

/** Split shell text into simple commands (word lists) the way bash runs them: at ; & | newlines ( ) and into $( … ) and
 *  `…` bodies, also inside double quotes. Single quotes are literal, # starts a comment; PowerShell escapes with ` not \. */
function shellCommands(text, shell) {
  const esc = shell === "PowerShell" ? "`" : "\\";
  const cmds = [];
  let i = 0;
  const readDouble = () => {
    let s = "";
    while (i < text.length && text[i] !== '"') {
      const c = text[i++];
      if (c === esc) s += text[i++] ?? "";
      else if (c === "$" && text[i] === "(") { i++; readCommands(")"); }
      else if (c === "`") readCommands("`");
      else s += c;
    }
    i++;
    return s;
  };
  // Reads commands up to `close` (the ")" of a $( or the closing backtick) or the end of the text.
  const readCommands = (close) => {
    let words = [], word = null, depth = 0;
    const endWord = () => { if (word !== null) words.push(word); word = null; };
    const endCmd = () => { endWord(); if (words.length) cmds.push(words); words = []; };
    while (i < text.length) {
      const c = text[i++];
      if (c === esc) { if (text[i] === "\n") i++; else word = (word ?? "") + (text[i++] ?? ""); }
      else if (c === "'") { const j = text.indexOf("'", i); word = (word ?? "") + text.slice(i, j < 0 ? undefined : j); i = j < 0 ? text.length : j + 1; }
      else if (c === '"') word = (word ?? "") + readDouble();
      else if (c === "#" && word === null) { const j = text.indexOf("\n", i); i = j < 0 ? text.length : j; }
      else if (c === "$" && text[i] === "(") { i++; readCommands(")"); word ??= ""; }
      else if (c === "`") { if (close === "`") break; readCommands("`"); word ??= ""; }
      else if (c === ")" && close === ")" && !depth) break;
      else if (c === "(" || c === ")") { depth += c === "(" ? 1 : -1; endCmd(); }
      else if (/[;&|\n]/.test(c)) endCmd();
      else if (/\s/.test(c)) endWord();
      else word = (word ?? "") + c;
    }
    endCmd();
  };
  readCommands(null);
  return cmds;
}

/** Why one simple command lists the environment or reads Keychain secrets (itself, after a prefix such as sudo or
 *  xargs, or through sh -c / eval), or null. */
function keychainRead(words) {
  let k = 0; // skip to the command word: past VAR=1, redirections and prefixes like sudo -u root / env -i
  while (k < words.length) {
    const listed = listsEnv(words.slice(k));
    if (listed) return `Listing environment variables is not allowed (they may hold secrets). Matched: \`${listed}\` as a command. Read one non-secret variable with \`printenv NAME\`; to search for a word, use grep or rg on a file (the word inside a quoted pattern is fine).`;
    const w = words[k];
    if (/^\d*[<>]/.test(w)) k += /^\d*[<>]+$/.test(w) ? 2 : 1;
    else if (/^[A-Za-z_]\w*=/.test(w)) k++;
    else if (CMD_PREFIXES.has(w)) { k++; while (words[k]?.startsWith("-")) k += PREFIX_VALUE_FLAG.test(words[k]) ? 2 : 1; }
    else break;
  }
  const name = (words[k] ?? "").replace(/\\/g, "/").split("/").pop().toLowerCase().replace(/\.exe$/, "");
  const args = words.slice(k + 1);
  if (SHELLS.test(name) || name === "eval") {
    const scripts = name === "eval" ? [args.join(" ")] : args.filter((_, j) => j > 0 && /^-[a-z]*c[a-z]*$/i.test(args[j - 1]));
    for (const s of scripts) { const why = keychainAccess(s, /^pw|^powershell/.test(name) ? "PowerShell" : "Bash"); if (why) return why; }
    return null;
  }
  if (name !== "security") return null;
  let s = 0;
  while (args[s]?.startsWith("-")) s += args[s] === "-p" ? 2 : 1; // global options before the subcommand; -p takes a prompt
  if (args.slice(0, s).some((a) => /^-[a-z]*i/.test(a))) return "An interactive security session (security -i) is not allowed: it could read macOS Keychain secrets.";
  const sub = (args[s] ?? "").toLowerCase();
  const flag = args.find((a) => SECRET_FLAG.test(a));
  if (KEYCHAIN_READS.has(sub) || flag) return `Reading macOS Keychain secrets (security ${[sub, flag].filter(Boolean).join(" ")}) is not allowed. CLIs that keep a login in the Keychain read it themselves.`;
  return null;
}

/** Why a shell command reads macOS Keychain secrets through the `security` CLI, or null. */
function keychainAccess(cmd, shell) {
  for (const words of shellCommands(cmd, shell)) { const why = keychainRead(words); if (why) return why; }
  return null;
}

function checkCommand(rawCmd, cwd, cfg, caps, shell, env) {
  const envWhy = envAccess(rawCmd, cfg, shell, env);
  if (envWhy) return envWhy;
  const cmd = executedText(rawCmd); // file content written via cat/tee heredoc may mention paths (e.g. a signing config)
  const keychain = keychainAccess(cmd, shell);
  if (keychain) return keychain;
  // cmd reads ^ as an escape (type ^C:\creds\x.pem), so with cmd in the command carets are dropped; elsewhere in bash a
  // leading ^ is a regex anchor. PowerShell has neither, so ^… is checked as a path there.
  const viaCmd = [...tokens(cmd), ...shellCommands(cmd, shell).flat()].some((w) => /^cmd(?:\.exe)?$/i.test(path.posix.basename(w.replace(/\\/g, "/"))));
  const anchors = shell !== "PowerShell" && !viaCmd;
  const touches = (raw) => {
    const t = viaCmd ? raw.replace(/\^(.)/g, "$1") : raw;
    return looksLikePath(t, anchors) && isProtectedPath(normPath(t, cwd), cfg);
  };
  // Env references are expanded first, inside single quotes too (bash -c '…'); an expanded token is also checked word by
  // word. A hit is named as written ($CREDS/x.p8), never by its value.
  const hits = tokens(cmd, true).filter((t) => {
    const x = expandEnv(t, env);
    return x === t ? touches(t) : [x, ...x.split(/\s+/)].some((w) => touches(w.replace(/^[A-Za-z_]\w*=/, "")));
  });
  if (!hits.length) return null;
  const simplified = cmd.replace(/\d?>&\d/g, "").trim().replace(/^&\s*/, ""); // drop 2>&1 and PowerShell's call operator
  const chained = /[;&|`<\n\r]|\$\(/.test(simplified);
  const first = expandEnv(tokens(simplified)[0] ?? "", env);
  const names = credCliNames(caps);
  const firstName = path.posix.basename(first.replace(/\\/g, "/")).toLowerCase().replace(/\.(exe|cmd|bat|ps1)$/, "");
  const isCredCli = names.has(normPath(first, "/")) || names.has(firstName);
  if (isCredCli && !chained) return null;
  const allowed = [...names].filter((n) => !n.includes("/")).join(", ") || "none registered";
  return `This command touches protected credentials (${hits.slice(0, 2).join(", ")}). Credential files may only be passed as arguments to a single call of a credential-capable CLI (${allowed}), e.g. --private-key @file:PATH, with no pipes, chaining or substitutions. Never read or print them.`;
}

// ---------- main check ----------
/**
 * `env`: what shell commands' env references expand from (default: this process's env, which agents and the hook share).
 * @returns {{allowed: boolean, reason: string|null}}
 */
export function checkToolCall(toolName, input, cwd, cfg = DEFAULT_GUARD, caps = [], env = process.env) {
  if (!cfg.enabled) return { allowed: true, reason: null };
  const i = input ?? {};
  const deny = (why) => ({ allowed: false, reason: `Credentials guard: ${why}` });
  if (FILE_TOOLS[toolName]) {
    for (const k of FILE_TOOLS[toolName]) if (i[k] && isProtectedPath(normPath(i[k], cwd), cfg)) return deny(`${toolName} on ${i[k]} is blocked. Credential files are never read or edited; pass their path to a credential-capable CLI instead.`);
    return { allowed: true, reason: null };
  }
  if (toolName === "Grep") {
    const p = normPath(i.path ?? cwd, cwd);
    if (isProtectedPath(p, cfg) || containsProtectedRoot(p, cfg) || (i.glob && isProtectedPath(normPath(String(i.glob), p), cfg)))
      return deny(`searching ${i.path ?? cwd} would read protected credentials. Search a narrower path outside credential folders.`);
    return { allowed: true, reason: null };
  }
  if (SHELL_TOOLS.has(toolName)) {
    const why = checkCommand(String(i.command ?? ""), cwd, cfg, caps, toolName, env ?? {});
    return why ? deny(why) : { allowed: true, reason: null };
  }
  if (IGNORED_TOOLS.has(toolName)) return { allowed: true, reason: null };
  // The Dull app's own in-process tools (brief/diary, reports, agent messages) take text and never read files: a diary
  // line like "never read D:/creds" is a mention, not a read (like Write content that names a path).
  // An explicit list, not a prefix: a future app tool that touches files must not inherit the exemption.
  if (APP_TEXT_TOOLS.has(toolName)) return { allowed: true, reason: null };
  // MCP and other tools: block if any string argument points into protected credentials. A path with a folder in it
  // counts anywhere in the text; a bare file name (x.key, creds) only as the whole argument or a quoted literal, so code
  // such as C#'s kv.Key or JS's e.key (Unity execute_code snippets) is not taken for a *.key file.
  const strings = [];
  const walk = (v, d) => { if (d > 4) return; if (typeof v === "string") strings.push(v); else if (v && typeof v === "object") for (const x of Object.values(v)) walk(x, d + 1); };
  walk(i, 0);
  const hasFolder = (t) => /[\\/]/.test(t) || t.startsWith("~");
  for (const s of strings) {
    const whole = s.trim();
    const literals = [...s.matchAll(/"([^"\s]+)"|'([^'\s]+)'/g)].map((m) => m[1] ?? m[2]);
    const candidates = [...tokens(s, true).filter(hasFolder), ...literals, ...(/\s/.test(whole) ? [] : [whole])];
    for (const t of candidates) if (looksLikePath(t) && isProtectedPath(normPath(t, cwd), cfg)) return deny(`${toolName} was given a protected credential path (${t}).`);
  }
  return { allowed: true, reason: null };
}

/** Remove secret-looking variables from an environment before handing it to an agent. */
export function scrubEnv(env, cfg = DEFAULT_GUARD) {
  const keep = new Set(cfg.passEnv.map((n) => n.toLowerCase()));
  const out = {};
  for (const [k, v] of Object.entries(env)) if (!SECRET_ENV.test(k) || keep.has(k.toLowerCase()) || CLAUDE_AUTH_ENV.test(k)) out[k] = v;
  return out;
}

export function loadGuardFiles(dataDir) {
  const read = (f, fb) => { try { return JSON.parse(fs.readFileSync(path.join(dataDir, f), "utf8")); } catch { return fb; } };
  const g = read("guard.json", {});
  return { cfg: { ...DEFAULT_GUARD, ...g }, caps: read("capabilities.json", []) };
}

// ---------- CLI: Claude Code PreToolUse hook ----------
const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  let raw = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (d) => (raw += d));
  process.stdin.on("end", () => {
    try {
      const h = JSON.parse(raw || "{}");
      // ROUTINES_DATA: the pre-Dull name of DULL_DATA
      const dataDir = process.env.DULL_DATA ?? process.env.ROUTINES_DATA ?? path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "data");
      const { cfg, caps } = loadGuardFiles(dataDir);
      const v = checkToolCall(h.tool_name, h.tool_input, h.cwd ?? process.cwd(), cfg, caps);
      if (!v.allowed) process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: v.reason } }));
      process.exit(0);
    } catch (e) {
      process.stderr.write(`creds-guard error (allowed): ${e?.message ?? e}\n`);
      process.exit(0);
    }
  });
}
