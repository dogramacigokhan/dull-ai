// Dull's own project (owner, 2026-11-26; PRODUCT §23): every tool call goes through without a card except force pushes,
// deleting remote branches, git that loses unpushed or uncommitted work, edits outside Dull's folders (e.g. ~/.claude,
// also shell writes into it), changing a GitHub repo's visibility, the publish tool's writes to GitHub (2026-12-11),
// saves and deletes in the linked claude.ai Project (2026-12-12, d-0172), running Claude Code itself (d-0197: a nested
// session skips Dull's guard), questions and plans, and MCP calls one of the owner's ask rules matched (posting as him).
// Bash and PowerShell get the same check. Pure apart from fs reads: a shell command it can't read keeps the card when it
// mentions git, gh or claude, and it never throws.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { folderOn, taskFolder, taskMachine } from "../../shared/folders.ts";
import { projectsWrites } from "../../shared/runner.ts";
import type { Project, Task } from "../../shared/types.ts";

const realpath = (d: string) => {
  try {
    return fs.realpathSync(d);
  } catch {
    return d;
  }
};
const TEMP_DIRS = [
  ...new Set((process.platform === "win32" ? [os.tmpdir()] : [os.tmpdir(), "/tmp", "/private/tmp"]).flatMap((d) => [d, realpath(d)])),
];

/**
 * The folders edits go to without a card: the Dull checkout on the task's computer (its worktrees too), the task's work
 * folder, its notes folder and the temp folders (Claude Code's scratchpad). None on other projects or in plan mode.
 * modes: the session's and the task's permission modes.
 */
export function approvalRoots(
  self: boolean,
  t: Pick<Task, "id" | "projectId" | "machineId" | "folder" | "worktreeAt">,
  project: Pick<Project, "path" | "machinePaths">,
  modes: (string | undefined)[],
  notes?: string,
): string[] {
  if (!self || modes.includes("plan")) return [];
  const dirs = [folderOn(project, taskMachine(t)), taskFolder(t, project), notes, ...TEMP_DIRS];
  return [...new Set(dirs.filter((d): d is string => !!d))];
}

const EDITS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);
const SHELL_TOOLS = new Set(["Bash", "PowerShell"]);

/** Whether one of the owner's ask rules forced the ask, from canUseTool's options. */
export const askRuleMatched = (opts: { matchedAskRule?: unknown; decisionReasonType?: string }): boolean =>
  !!opts.matchedAskRule || opts.decisionReasonType === "rule"; // a plain ask rule only sets the runtime decisionReasonType

/**
 * Whether a tool call that would ask goes through without a card. roots: approvalRoots ([] = never); cwd: the folder a
 * relative path is resolved from (the shell's folder); askRule: one of the owner's ask rules forced the ask; userOnly: the
 * CLI says no automatic approval may answer it (canUseTool's runtime requiresUserInteraction).
 */
export function autoApproves(
  toolName: string,
  input: Record<string, unknown>,
  roots: string[],
  cwd: string,
  opts: { home?: string; askRule?: boolean; userOnly?: boolean } = {},
): boolean {
  const dirs = roots.filter(Boolean);
  if (!dirs.length || opts.userOnly || toolName === "AskUserQuestion" || toolName === "ExitPlanMode") return false;
  const home = opts.home ?? os.homedir();
  const command = SHELL_TOOLS.has(toolName) ? input.command : undefined;
  try {
    if (EDITS.has(toolName)) return editable(input.file_path ?? input.notebook_path, dirs, cwd, home);
    if (SHELL_TOOLS.has(toolName)) {
      return typeof command === "string" && !keepsCard(command, { ps: toolName === "PowerShell", cwd, home, root: command });
    }
    if (projectsWrites(toolName, input)) return false; // the owner's claude.ai Project: outside Dull's folders (d-0172)
    return !(opts.askRule && toolName.startsWith("mcp__"));
  } catch {
    return typeof command === "string" && !MENTIONS.test(command);
  }
}

function within(root: string, p: string): boolean {
  const rel = path.relative(path.resolve(root).toLowerCase(), path.resolve(p).toLowerCase());
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

/** ~, ~/x and ~\x (Windows) under home. */
const tilde = (p: string, home: string) => (/^~([\\/]|$)/.test(p) ? path.join(home, ...p.slice(1).split(/[\\/]/)) : p);
const HOME_VAR = /^(\$HOME|\$\{HOME\}|\$env:(HOME|USERPROFILE)|\$\{env:(HOME|USERPROFILE)\})(?=[\\/]|$)/i;
const shellPath = (p: string, home: string) => tilde(p.replace(HOME_VAR, "~"), home);

function editable(file: unknown, roots: string[], cwd: string, home: string): boolean {
  if (typeof file !== "string" || !file) return false;
  const p = path.resolve(cwd, tilde(file, home));
  return !within(path.join(home, ".claude"), p) && roots.some((r) => within(r, p));
}

// ---------- Bash and PowerShell: the shell lexer ----------
const UNSURE = new Error("unsure");
const unsure = (): never => {
  throw UNSURE;
};
const MENTIONS = /\b(git|gh|claude)\b/i;

/** A word after quote removal. dynamic: it holds an expansion or substitution ($x, $( ), `...`), so its value is unknown. */
type Word = { text: string; dynamic: boolean };
/** A simple command: its words and the targets of its output redirects. */
type Cmd = { words: Word[]; writes: Word[] };
/** ps: PowerShell syntax; cwd: the folder (follows cd); root: the whole command the tool got. */
type Shell = { ps: boolean; cwd: string; home: string; root: string };

/**
 * Whether a shell command keeps its card: a git or gh call in it force pushes, deletes a remote branch, loses work or
 * changes a repo's visibility, it runs the publish tool to write to GitHub, it runs Claude Code, it writes into ~/.claude,
 * or it can't be read and mentions git, gh or claude. depth: how deep in re-read `sh -c` / eval scripts.
 */
function keepsCard(cmd: string, sh: Shell, depth = 0): boolean {
  if (depth > 3) return MENTIONS.test(cmd);
  const at = { ...sh };
  try {
    return commands(cmd, sh.ps).some((c) => callKeeps(c, at, depth));
  } catch {
    return MENTIONS.test(cmd);
  }
}

/**
 * Every simple command in a shell command: also those inside $( ), backticks (bash), ( ), <( ), { } (PowerShell) and
 * heredoc bodies with an unquoted delimiter. Quoted strings, quoted-delimiter heredoc bodies and PowerShell @'...'@ are
 * text. Throws UNSURE only on what doesn't end (a quote, substitution, comment or heredoc) and on a substitution in ${ }.
 */
function commands(src: string, ps: boolean, out: Cmd[] = []): Cmd[] {
  const lx = new Lexer(ps ? src.replace(/\r\n?/g, "\n") : src, out, ps);
  lx.list(false);
  if (lx.heredocs.length) unsure();
  return out;
}

const OPERATOR = " \t\n;&|<>()";
const NAME = /[A-Za-z_]\w*/y;
const HERE_STRING = /@(['"])[ \t]*\n/y;

class Lexer {
  i = 0;
  heredocs: { delim: string; strip: boolean; literal: boolean }[] = [];
  constructor(
    readonly src: string,
    readonly out: Cmd[],
    readonly ps = false,
  ) {}

  /** Reads commands to the end, or when nested to the ")" that closes a "(" or "$(". */
  list(nested: boolean): void {
    const { src, ps } = this;
    let words: Word[] = [];
    let writes: Word[] = [];
    let cur = null as Word | null; // "as": set inside the closures, so no narrowing to null
    let curAt = 0;
    let redirect = ""; // the operator whose target the next word is
    const word = (): Word => {
      if (!cur) {
        cur = { text: "", dynamic: false };
        curAt = this.i;
      }
      return cur;
    };
    const endWord = () => {
      if (cur && !redirect) words.push(cur);
      else if (cur) {
        if (redirect.includes(">") && !(redirect.endsWith("&") && /^(\d+|-)$/.test(cur.text)) && !/^\$null$/i.test(cur.text)) {
          writes.push(cur);
        }
        redirect = "";
      }
      cur = null;
    };
    const endCommand = () => {
      endWord();
      if (words.length || writes.length) this.out.push({ words, writes });
      words = [];
      writes = [];
      redirect = "";
    };

    while (this.i < src.length) {
      const c = src[this.i];
      const next = src[this.i + 1];
      if (c === "'") {
        const end = src.indexOf("'", this.i + 1);
        if (end < 0) unsure();
        word().text += src.slice(this.i + 1, end);
        this.i = end + 1;
      } else if (c === '"') {
        const w = word();
        this.i++;
        this.quoted(w, '"');
      } else if (c === (ps ? "`" : "\\")) {
        if (next !== "\n") word().text += next ?? "";
        this.i += 2;
      } else if (c === "$") {
        this.dollar(word(), false);
      } else if (c === "`") {
        this.backtick(word());
      } else if (c === " " || c === "\t") {
        endWord();
        this.i++;
      } else if (c === "\n") {
        endCommand();
        this.i++;
        this.bodies();
      } else if (c === "#" && !cur) {
        while (this.i < src.length && src[this.i] !== "\n") this.i++;
      } else if (ps && c === "<" && next === "#") {
        const end = src.indexOf("#>", this.i + 2);
        if (end < 0) unsure();
        endWord();
        this.i = end + 2;
      } else if (ps && c === "@" && !cur && this.hereStringAt()) {
        this.hereString(word());
      } else if (ps && (c === "{" || c === "}")) {
        endCommand();
        this.i++;
      } else if (c === ";" || c === "|" || (c === "&" && next !== ">")) {
        endCommand();
        this.i++;
      } else if ((c === "<" || c === ">") && next === "(") {
        word().dynamic = true;
        this.i += 2;
        this.list(true);
      } else if (c === "<" || c === ">" || c === "&") {
        if (cur && (ps ? /^(\d+|\*)$/ : /^\d+$/).test(src.slice(curAt, this.i))) cur = null; // a file descriptor: 2>&1
        else endWord();
        if (src.startsWith("<<", this.i) && src[this.i + 2] !== "<") {
          this.i += 2;
          this.heredoc();
        } else {
          const from = this.i;
          while ("<>&|".includes(src[this.i] ?? " ")) this.i++;
          redirect = src.slice(from, this.i);
        }
      } else if (c === "(") {
        endCommand();
        this.i++;
        this.list(true);
      } else if (c === ")") {
        endCommand();
        this.i++;
        if (nested) return;
      } else {
        word().text += c;
        this.i++;
      }
    }
    endCommand();
    if (nested) unsure();
  }

  /** Double-quoted text after its opening quote (end '"'), or an unquoted heredoc body (end ""): only $ and ` expand. */
  quoted(w: Word, end: string): void {
    const { src, ps } = this;
    for (;;) {
      const d = src[this.i];
      if (d === undefined) return end ? unsure() : undefined;
      const e = src[this.i + 1];
      if (d === end) {
        this.i++;
        return;
      } else if (ps ? d === "`" : d === "\\" && e !== undefined && '$`"\\\n'.includes(e)) {
        if (e !== "\n") w.text += e ?? "";
        this.i += 2;
      } else if (d === "$") {
        this.dollar(w, true);
      } else if (d === "`") {
        this.backtick(w);
      } else {
        w.text += d;
        this.i++;
      }
    }
  }

  /** At a $: a substitution (its commands are read), an expansion, or a $'...' / $"..." string. */
  dollar(w: Word, inQuotes: boolean): void {
    const src = this.src;
    const at = this.i;
    const e = src[at + 1] ?? "";
    if (e === "(") {
      this.i += 2;
      this.list(true);
    } else if (e === "{") {
      let depth = 0;
      let j = at + 1;
      for (; j < src.length; j++) {
        if (src[j] === "\\") j++;
        else if (src[j] === "{") depth++;
        else if (src[j] === "}" && --depth === 0) break;
      }
      if (j >= src.length || /\$\(|`/.test(src.slice(at, j))) unsure();
      this.i = j + 1;
    } else if (e === "'" && !inQuotes) {
      let j = at + 2;
      while (j < src.length && src[j] !== "'") j += src[j] === "\\" ? 2 : 1;
      if (j >= src.length) unsure();
      this.i = j + 1;
    } else if (e === '"' && !inQuotes) {
      this.i += 2;
      return this.quoted(w, '"');
    } else if (/[A-Za-z_]/.test(e)) {
      NAME.lastIndex = at + 1;
      NAME.exec(src);
      this.i = NAME.lastIndex;
    } else if (e && "0123456789@*#?$!-".includes(e)) {
      this.i = at + 2;
    } else {
      w.text += "$";
      this.i = at + 1;
      return;
    }
    w.text += src.slice(at, this.i);
    w.dynamic = true;
  }

  /** A `...` substitution: its commands are read from the unescaped text. */
  backtick(w: Word): void {
    const src = this.src;
    let body = "";
    let j = this.i + 1;
    for (; j < src.length && src[j] !== "`"; j++) {
      if (src[j] === "\\" && j + 1 < src.length) {
        j++;
        body += "$`\\".includes(src[j]) ? src[j] : `\\${src[j]}`;
      } else body += src[j];
    }
    if (j >= src.length) unsure();
    commands(body, false, this.out);
    w.text += src.slice(this.i, j + 1);
    w.dynamic = true;
    this.i = j + 1;
  }

  /** At @'/@" that ends its line: a PowerShell here-string. */
  hereStringAt(): boolean {
    HERE_STRING.lastIndex = this.i;
    return HERE_STRING.test(this.src);
  }

  /** A PowerShell here-string, up to the line that starts with '@ or "@: @'...'@ is text, @"..."@ expands like "...". */
  hereString(w: Word): void {
    const src = this.src;
    const q = src[this.i + 1];
    const start = src.indexOf("\n", this.i) + 1;
    const end = src.indexOf(`\n${q}@`, start - 1);
    if (end < 0) unsure();
    const body = src.slice(start, Math.max(start, end));
    if (q === "'") w.text += body;
    else new Lexer(body, this.out, true).quoted(w, "");
    this.i = end + 3;
  }

  /** Right after <<: reads the delimiter; its body starts at the next newline (bodies). */
  heredoc(): void {
    const src = this.src;
    const strip = src[this.i] === "-";
    if (strip) this.i++;
    while (src[this.i] === " " || src[this.i] === "\t") this.i++;
    let delim = "";
    let literal = false;
    while (this.i < src.length && !OPERATOR.includes(src[this.i])) {
      const d = src[this.i];
      if (d === "'" || d === '"') {
        const end = src.indexOf(d, this.i + 1);
        if (end < 0) unsure();
        delim += src.slice(this.i + 1, end);
        literal = true;
        this.i = end + 1;
      } else if (d === "\\") {
        delim += src[this.i + 1] ?? "";
        literal = true;
        this.i += 2;
      } else {
        delim += d;
        this.i++;
      }
    }
    if (!delim) unsure();
    this.heredocs.push({ delim, strip, literal });
  }

  /** At the start of a line: skips the pending heredoc bodies; one with an unquoted delimiter can hold $( ) and backticks. */
  bodies(): void {
    const src = this.src;
    while (this.heredocs.length) {
      const { delim, strip, literal } = this.heredocs.shift()!;
      const start = this.i;
      for (;;) {
        if (this.i >= src.length) unsure();
        const at = this.i;
        const nl = src.indexOf("\n", at);
        const end = nl < 0 ? src.length : nl;
        this.i = end + 1;
        const line = src.slice(at, end);
        if ((strip ? line.replace(/^\t+/, "") : line) !== delim) continue;
        if (!literal) {
          const body = new Lexer(src.slice(start, at), this.out);
          body.quoted({ text: "", dynamic: false }, "");
          if (body.heredocs.length) unsure();
        }
        break;
      }
    }
  }
}

// ---------- which commands keep the card ----------
const OPENERS = new Set(["if", "then", "else", "elif", "do", "while", "until", "!", "{"]);
const ASSIGNMENT = /^[A-Za-z_]\w*(\[[^\]]*\])?\+?=/;
const WRAPPERS = new Set([
  "env", "command", "builtin", "exec", "nohup", "sudo", "doas", "xargs", "time", "timeout", "nice", "stdbuf", "caffeinate", "noglob",
]);
const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh", "fish", "pwsh", "powershell"]);
const EVALS = new Set(["eval", "iex", "invoke-expression"]);
const CDS = new Set(["cd", "pushd", "chdir", "set-location", "sl", "push-location"]);
// Commands that write their path arguments, and those that write only their target (-t, -Destination, else the last path).
const WRITES_ALL = new Set(["rm", "mv", "tee", "touch", "mkdir", "rmdir", "chmod", "chown", "truncate", "sed", "perl", "dd"]);
const WRITES_DEST = new Set(["cp", "ln", "install", "rsync"]);
// PowerShell's own (it has cp, mv, rm, mkdir and tee as aliases too).
const PS_WRITES_ALL = new Set([
  "set-content", "sc", "add-content", "ac", "out-file", "clear-content", "clc", "new-item", "ni", "md", "remove-item", "ri", "del",
  "erase", "rd", "rename-item", "ren", "rni", "move-item", "mi", "move", "tee-object",
]);
const PS_WRITES_DEST = new Set(["copy-item", "cpi", "copy"]);
const program = (w: Word) => (w.text.split(/[\\/]/).pop() ?? "").toLowerCase().replace(/\.exe$/, "");
// The Claude Code CLI run as a command (d-0197 audit): a nested session has no Dull guard hook, so its tools (the linked
// claude.ai Project's saves and deletes among them) would skip the cards. By any path, as a Windows shim, or by npm's
// package name with a version; npx / bunx / pnpx and npm / pnpm / yarn / bun exec, x or dlx with it among their arguments.
const CLAUDE_CLI = /^(claude|claude-code)(@[^\s/]*)?(\.(cmd|bat|ps1))?$/;
const isClaude = (w: Word) => CLAUDE_CLI.test(program(w));
const PKG_RUNNERS = new Set(["npx", "bunx", "pnpx"]);
const PKG_MANAGERS = new Set(["npm", "pnpm", "yarn", "bun"]);
const PKG_EXEC = new Set(["exec", "x", "dlx"]);
/** A claude call keeps the card unless it only prints the version or the help. */
const claudeKeeps = (args: Word[]) => !(args.length === 1 && ["--version", "-v", "--help", "-h"].includes(args[0].text));
const runsClaude = (name: string, args: Word[]) =>
  (PKG_RUNNERS.has(name) || (PKG_MANAGERS.has(name) && PKG_EXEC.has(args[0]?.text ?? ""))) && args.some(isClaude);
const runs = (w: Word) => {
  const name = program(w);
  return name === "git" || name === "gh" || name === "bun" || EVALS.has(name) || SHELLS.has(name) || WRITES_ALL.has(name) ||
    WRITES_DEST.has(name) || isClaude(w);
};
// The publish tool (scripts/publish-public.mts) run to push, create the repo, replace its history or register a write
// deploy key (the script named by any path, run by bun or itself); plain runs, --review-only and --lock pass.
const PUBLISH_TOOL = /publish-public\.mts$/i;
const PUBLISH_WRITES = new Set(["--push", "--create", "--fresh-history", "--setup-key"]);
const publishKeeps = (words: Word[]) =>
  words.some((w) => PUBLISH_TOOL.test(w.text)) && words.some((w) => PUBLISH_WRITES.has(w.text.split("=")[0]));

function callKeeps({ words, writes }: Cmd, sh: Shell, depth: number): boolean {
  if (writes.some((w) => inClaude(w.text, sh))) return true;
  let k = 0;
  while (k < words.length && (OPENERS.has(words[k].text) || ASSIGNMENT.test(words[k].text))) k++;
  if (sh.ps) k = Math.max(k, words.findIndex((w) => /^([-+*/%]|\?\?)?=$/.test(w.text)) + 1); // $x = git ...
  if (k < words.length && WRAPPERS.has(program(words[k]))) k = words.findIndex((w, j) => j > k && runs(w));
  const cmd = words[k];
  if (!cmd) return false;
  const args = words.slice(k + 1);
  const name = program(cmd);
  if (name === "git") return gitKeeps(args, sh);
  if (name === "gh") return ghKeeps(args);
  if (isClaude(cmd)) return claudeKeeps(args);
  if (runsClaude(name, args)) return true;
  if (name === "bun" || PUBLISH_TOOL.test(name)) return publishKeeps(words.slice(k));
  if (EVALS.has(name)) return keepsCard(args.map((w) => w.text).join(" "), { ...sh, ps: name !== "eval" }, depth + 1);
  if (CDS.has(name)) {
    const to = args.find((w) => !w.text.startsWith("-"));
    if (to) sh.cwd = path.resolve(sh.cwd, shellPath(to.text, sh.home));
    else if (!args.length) sh.cwd = sh.home;
    return false;
  }
  const dest = WRITES_DEST.has(name) || (sh.ps && PS_WRITES_DEST.has(name));
  if (dest || WRITES_ALL.has(name) || (sh.ps && PS_WRITES_ALL.has(name))) return writesClaude(name, dest, args, sh);
  return SHELLS.has(name) && shellKeeps(name, args, sh, depth);
}

const inClaude = (p: string, sh: Shell) => within(path.join(sh.home, ".claude"), path.resolve(sh.cwd, shellPath(p, sh.home)));

/** A writing command that writes inside ~/.claude. dd writes its of=; sed and perl write only with -i. */
function writesClaude(name: string, dest: boolean, args: Word[], sh: Shell): boolean {
  if (name === "dd") return args.some((w) => w.text.startsWith("of=") && inClaude(w.text.slice(3), sh));
  if ((name === "sed" || name === "perl") && !args.some((w) => /^-[A-Za-z0-9]*i|^--in-place/.test(w.text))) return false;
  const paths: string[] = [];
  let target: string | undefined;
  for (let k = 0; k < args.length; k++) {
    const a = args[k].text;
    if (a === "--") {
      paths.push(...args.slice(k + 1).map((w) => w.text));
      break;
    }
    if (!a.startsWith("-") || a === "-") {
      paths.push(a);
      continue;
    }
    const opt = a.split(/[=:]/)[0];
    const value = a.length > opt.length ? a.slice(opt.length + 1) : undefined;
    const isTarget = name !== "rsync" &&
      (/^-[A-Za-z]*t$/.test(opt) || opt === "--target-directory" || (opt.length > 3 && "-destination".startsWith(opt.toLowerCase())));
    if (isTarget) target = value ?? args[++k]?.text;
    else if (value !== undefined && !dest) paths.push(value);
  }
  if (dest) return target !== undefined ? inClaude(target, sh) : paths.length > 1 && inClaude(paths[paths.length - 1], sh);
  return [...paths, ...(target === undefined ? [] : [target])].some((p) => inClaude(p, sh));
}

/**
 * A shell run from a shell: `sh -c` / `pwsh -Command` scripts are read too; one with no script (fed by a pipe, a heredoc
 * or a here-string) keeps the card when the whole command mentions git, gh or claude.
 */
function shellKeeps(name: string, args: Word[], sh: Shell, depth: number): boolean {
  if (name === "pwsh" || name === "powershell") {
    const c = args.findIndex((w) => w.text.length > 1 && "-command".startsWith(w.text.toLowerCase()));
    const script = c < 0 ? "" : args.slice(c + 1).map((w) => w.text).join(" ");
    return script === "-" ? MENTIONS.test(sh.root) : !!script && keepsCard(script, { ...sh, ps: true }, depth + 1);
  }
  const c = args.findIndex((w) => /^-[A-Za-z]*c/.test(w.text));
  if (c >= 0) return args.slice(c + 1).some((w) => !w.text.startsWith("-") && keepsCard(w.text, { ...sh, ps: false }, depth + 1));
  return readsStdin(args) && MENTIONS.test(sh.root);
}

/** A bash-like shell call with no script file: it reads its commands from stdin. */
function readsStdin(args: Word[]): boolean {
  for (let k = 0; k < args.length; k++) {
    const a = args[k].text;
    if (a === "--version" || a === "--help") return false;
    if (a === "-" || a === "--") return k === args.length - 1;
    if (!/^[-+]./.test(a)) return false;
    if (/^-[A-Za-z]*s/.test(a)) return true;
    if (/^[-+][A-Za-z]*o$/i.test(a) || a === "--rcfile" || a === "--init-file") k++;
  }
  return true;
}

type Parsed = { long: string[]; short: string; pos: Word[]; dashDash: boolean };

/** Options and positionals. valueShort / valueLong: options whose value is the rest of the cluster or the next word. */
function parseArgs(args: Word[], valueShort = "", valueLong: string[] = []): Parsed {
  const p: Parsed = { long: [], short: "", pos: [], dashDash: false };
  for (let k = 0; k < args.length; k++) {
    const a = args[k].text;
    if (p.dashDash || !a.startsWith("-") || a === "-") p.pos.push(args[k]);
    else if (a === "--") p.dashDash = true;
    else if (a.startsWith("--")) {
      const name = a.split("=")[0];
      p.long.push(name);
      if (!a.includes("=") && valueLong.includes(name)) k++;
    } else {
      for (let j = 1; j < a.length; j++) {
        p.short += a[j];
        if (!valueShort.includes(a[j])) continue;
        if (j === a.length - 1) k++;
        break;
      }
    }
  }
  return p;
}

// git's own commands: anything else (an alias like `git pf` = push --force, filter-branch, filter-repo) keeps the card.
const GIT_COMMANDS = new Set([
  "add", "am", "apply", "archive", "bisect", "blame", "branch", "bundle", "cat-file", "check-attr", "check-ignore",
  "check-ref-format", "checkout", "cherry", "cherry-pick", "clean", "clone", "commit", "commit-tree", "config",
  "count-objects", "describe", "diff", "diff-files", "diff-index", "diff-tree", "difftool", "fetch", "for-each-ref",
  "format-patch", "fsck", "gc", "grep", "hash-object", "help", "init", "interpret-trailers", "log", "ls-files", "ls-remote",
  "ls-tree", "maintenance", "merge", "merge-base", "merge-file", "mergetool", "mktree", "mv", "name-rev", "notes", "prune",
  "pull", "push", "range-diff", "read-tree", "rebase", "reflog", "remote", "repack", "replace", "reset", "restore",
  "rev-list", "rev-parse", "revert", "rm", "shortlog", "show", "show-branch", "show-ref", "sparse-checkout", "stash",
  "status", "submodule", "switch", "symbolic-ref", "tag", "update-index", "update-ref", "var", "verify-commit",
  "verify-tag", "version", "whatchanged", "worktree", "write-tree",
]);
const GIT_GLOBAL_FLAGS = new Set([
  "-p", "-P", "--paginate", "--no-pager", "--bare", "--no-replace-objects", "--literal-pathspecs", "--glob-pathspecs",
  "--noglob-pathspecs", "--icase-pathspecs", "--no-optional-locks", "--no-advice", "--no-lazy-fetch", "--exec-path",
]);
const GIT_GLOBAL_VALUE = new Set([
  "-C", "-c", "--git-dir", "--work-tree", "--namespace", "--config-env", "--super-prefix", "--attr-source", "--exec-path",
]);
// git takes long options abbreviated, so any prefix of one of these counts.
const LONG_DENY: Record<string, string[]> = {
  push: ["--force", "--force-with-lease", "--force-if-includes", "--mirror", "--prune", "--delete"],
  reset: ["--hard", "--merge"],
  checkout: ["--force", "--patch", "--pathspec-from-file", "--ours", "--theirs"],
  switch: ["--force", "--discard-changes", "--force-create"],
  clean: ["--force"],
  branch: ["--force"],
  rm: ["--force"],
  "update-ref": ["--stdin"],
  gc: ["--prune"],
};
const SHORT_DENY: Record<string, string> = {
  push: "fd", checkout: "fpB", switch: "fC", clean: "f", branch: "DfMC", rm: "f", "update-ref": "d",
};
const VALUE_SHORT: Record<string, string> = { push: "o", clean: "e", branch: "u", stash: "m" };
const VALUE_LONG: Record<string, string[]> = {
  push: ["--push-option", "--repo", "--receive-pack", "--exec"],
  branch: ["--sort", "--format", "--set-upstream-to", "--points-at"],
  clean: ["--exclude"],
  stash: ["--message"],
};

// -c / --config-env keys that force or mirror a push or define an alias (or a key it can't read).
const CONFIG_DENY = /^(remote\..+\.(mirror|push)|alias\..+)$|[$`]/i;

function gitKeeps(args: Word[], sh: Shell): boolean {
  let cwd = sh.cwd;
  let i = 0;
  for (; i < args.length && args[i].text.startsWith("-"); i++) {
    const a = args[i].text;
    if (["--version", "-v", "--help", "-h"].includes(a)) return false;
    if (GIT_GLOBAL_FLAGS.has(a)) continue;
    const eq = a.indexOf("=");
    const flag = GIT_GLOBAL_VALUE.has(a) ? a : eq > 0 && GIT_GLOBAL_VALUE.has(a.slice(0, eq)) ? a.slice(0, eq) : "";
    if (!flag) return true;
    const value = flag === a ? args[++i]?.text : a.slice(eq + 1);
    if (value === undefined) return false;
    if ((flag === "-c" || flag === "--config-env") && CONFIG_DENY.test(value.split("=")[0])) return true;
    if (flag === "-C") cwd = path.resolve(cwd, shellPath(value, sh.home));
  }
  const sub = args[i];
  if (!sub) return false;
  if (sub.dynamic || !GIT_COMMANDS.has(sub.text)) return true;
  const name = sub.text;
  const rest = args.slice(i + 1);
  const p = parseArgs(rest, VALUE_SHORT[name], VALUE_LONG[name]);
  if (p.long.some((n) => (LONG_DENY[name] ?? []).some((o) => o.startsWith(n)))) return true;
  if ([...p.short].some((ch) => (SHORT_DENY[name] ?? "").includes(ch))) return true;
  const pos = p.pos.map((w) => w.text);
  switch (name) {
    case "push": // +refspec forces, :refspec deletes
      return pos.some((r) => r.startsWith("+") || r.startsWith(":"));
    case "checkout": { // a pathspec overwrites the files' changes; a branch name never starts with . / or : nor holds a glob
      const most = p.short.includes("b") || p.long.includes("--orphan") ? 2 : 1;
      if (p.dashDash || pos.length > most || pos.some((x) => /^[./:]|[*?[]/.test(x))) return true;
      return most === 1 && pos.length === 1 && isPath(p.pos[0], cwd, sh.home);
    }
    case "restore":
      return !restoresIndexOnly(rest);
    case "stash":
      return pos[0] === "drop" || pos[0] === "clear";
    case "worktree":
      return pos[0] === "remove" && (p.short.includes("f") || p.long.some((n) => "--force".startsWith(n)));
    case "reflog":
      return pos[0] === "expire" || pos[0] === "delete";
  }
  return false;
}

/** A checkout positional that names a file, not a branch: it has a file extension (not release/1.2) or exists. */
const isPath = (w: Word, cwd: string, home: string) =>
  !w.dynamic && (/\.[A-Za-z]\w*$/.test(w.text) || fs.existsSync(path.resolve(cwd, shellPath(w.text, home))));

/** restore only with --staged (-S) and nothing that touches the working tree: known options only. */
function restoresIndexOnly(rest: Word[]): boolean {
  let staged = false;
  for (let k = 0; k < rest.length; k++) {
    const a = rest[k].text;
    if (a === "--") break;
    if (!a.startsWith("-") || a === "-" || a === "--quiet" || a.startsWith("--source=")) continue;
    if (a === "--staged") staged = true;
    else if (a === "--source") k++;
    else {
      const m = /^-([Sq]*)(s(.*))?$/.exec(a); // -s takes the rest of the cluster or the next word as its value
      if (!m) return false;
      if (m[1].includes("S")) staged = true;
      if (m[2] !== undefined && !m[3]) k++;
    }
  }
  return staged;
}

// gh commands that delete or reset a branch, or change a repo's visibility, with one option ([short or "", long]); value:
// short options taking a value. `gh repo edit` with no repo acts on the folder's repo: in a private checkout it would
// make that one public.
const GH_DENY: Record<string, { flag: [string, string]; value: string }> = {
  "pr merge": { flag: ["d", "--delete-branch"], value: "bFtAR" },
  "pr close": { flag: ["d", "--delete-branch"], value: "cR" },
  "pr checkout": { flag: ["f", "--force"], value: "bR" },
  "repo sync": { flag: ["f", "--force"], value: "bs" },
  "repo edit": { flag: ["", "--visibility"], value: "dh" },
  "repo create": { flag: ["", "--public"], value: "dghlrstp" },
};
// gh's own commands and their aliases (gh 2.98): anything else is a user alias (`gh co`) or an extension (`gh stack`).
const GH_COMMANDS = new Set([
  "agent", "agent-task", "agent-tasks", "agents", "alias", "api", "at", "attestation", "auth", "browse", "cache", "codespace",
  "completion", "config", "copilot", "cs", "discussion", "ext", "extension", "extensions", "gist", "gpg-key", "help", "issue",
  "label", "licenses", "org", "pr", "preview", "project", "release", "repo", "rs", "ruleset", "run", "search", "secret", "skill",
  "skills", "ssh-key", "status", "variable", "version", "workflow",
]);
const GH_VALUE_LONG = [
  "--body", "--body-file", "--subject", "--author-email", "--match-head-commit", "--repo", "--comment", "--branch", "--source",
];

function ghKeeps(args: Word[]): boolean {
  if (!args.length) return false;
  if (args[0].text.startsWith("-")) return !["--version", "--help", "-h"].includes(args[0].text);
  const names: Word[] = [];
  for (const w of args) {
    if (names.length === 3 || w.text.startsWith("-")) break;
    names.push(w);
  }
  if (names.slice(0, 2).some((w) => w.dynamic) || !GH_COMMANDS.has(names[0].text)) return true;
  if (/^ext(ensions?)?$/.test(names[0].text) && names[1]?.text === "exec") return true;
  if (names.slice(1).some((w) => /^(delete|remove)(-|$)|-delete$/.test(w.text))) return true;
  if (names[0].text === "api") return apiKeeps(args.slice(1));
  const deny = GH_DENY[`${names[0].text} ${names[1]?.text}`];
  if (!deny) return false;
  const p = parseArgs(args.slice(2), deny.value, GH_VALUE_LONG);
  return (!!deny.flag[0] && p.short.includes(deny.flag[0])) || p.long.includes(deny.flag[1]);
}

const API_KEEPS = /\bdeleteRef\b|\bforce\s*[:=]\s*true\b|\bprivate\s*[:=]\s*false\b|\bvisibility\s*[:=]\s*"?public\b/i;
/** gh api: a DELETE (or a method it can't see), a ref update that forces or deletes, or a repo made public. */
function apiKeeps(args: Word[]): boolean {
  for (let k = 0; k < args.length; k++) {
    const a = args[k].text;
    const attached = /^(-X=?|--method=)(.+)$/.exec(a);
    const method = a === "-X" || a === "--method" ? args[k + 1] : attached ? { text: attached[2], dynamic: args[k].dynamic } : null;
    if (method && (method.dynamic || method.text.toUpperCase() === "DELETE")) return true;
  }
  return args.some((w) => API_KEEPS.test(w.text));
}
