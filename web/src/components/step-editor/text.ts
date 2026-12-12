import type { RoutineStep, StepFlags, StepScript, StepUse } from "@shared/types";
import { joinedFlags, stageLabels } from "@shared/routineTree";
import { DEFAULT_TIMEOUT_SEC, nextStepId, normalizeFlags, stepKey } from "./model";
import { SUB_AGENTS } from "./subAgents";

// The step editor's text form (Text mode, the default): a routine as a numbered list that a phone edits like a note.
//
//   1. Understand the code path
//   Read the relevant code and CLAUDE.md before changing anything.
//
//   2. Build [script, 60 min]
//   ```
//   tools/build.sh
//   ```
//   If it fails: run tools/build.sh by hand on the Mac.
//
//   3a. iOS build [script]
//   ```
//   tools/build.sh ios
//   ```
//
//   3b. Android build [script]
//   ```
//   tools/build.sh android
//   ```
//
//   4. Ship it [routine: store-release v3]
//
// - "N." or "N)" at column 0 starts a step (the number is ignored: order = position); the lines up to the next step are
//   its detail. Such a line starts a step even inside a ``` block, so a block left open ends with its step; a detail or
//   command line that would read as one is written with one leading space more (and read back without it).
// - Parallel steps (docs/PARALLEL.md §5): a number with letters ("3a.", "3b)") joins the step before it when that one
//   has the same number ("3." or "3a."): they run at the same time and the next number waits for all of them. A lone
//   "4b." after "3." is just the next step. Written back by stage: 1, 2, 3a, 3b, 4.
// - Text before the first numbered line (all of it, when nothing is numbered) is split at blank lines (outside ```
//   blocks): a block's first line is a title, the rest its detail. So "Plan\n\nBuild\n\nTest" is three steps.
// - Trailing [tags] on the title, comma-separated, any case: ask · coder / researcher / mechanic / Explore or
//   "agent: <name>" · script · bash / pwsh · "cwd: <folder>" · "5 min" / "90 s" (or "timeout: …") · "routine: <id> v<k>".
//   A script option makes it a script step. An unknown tag leaves the whole bracket in the title (a problem says so).
// - A script's command is the first ``` block in its body; the rest of the body is the detail (the by-hand fallback).
//   A ``` block in a step without [script] is just part of the detail.

export interface TextOptions {
  /** Steps may nest routines (the routine detail); else only a step that already nested one keeps it. */
  nesting?: boolean;
  /** The routines that may be nested: when given, another id is a problem; matched in any case. */
  routineIds?: readonly string[];
  /** The saved steps: a step that matches none of `previous` gets its id back by title, and fresh ids skip theirs. */
  original?: readonly RoutineStep[];
}

export interface ParsedSteps {
  steps: RoutineStep[];
  /** One line per problem, "Step 2: …", in step order. */
  problems: string[];
}

/** "3. Title", "3) Title", "3b. Title" (a parallel step) or a bare "3." at column 0: number, letters, title. */
const STEP_START = /^(\d{1,3})([a-z]{1,2})?[.)](?:[ \t]+(.*))?$/;
/** A line that would read as a step start once its leading spaces were gone. */
const NUMBERED = /^ *\d{1,3}[a-z]{0,2}[.)](?:[ \t]|$)/;
const FENCE_OPEN = /^(`{3,})([^`]*)$/;
const TRAILING_TAGS = /^(.*?)\s*\[([^[\]]*)\]\s*$/;
const TIMEOUT = /^(?:timeout:?\s*)?(\d+)\s*(s|secs?|seconds?|m|mins?|minutes?|h|hrs?|hours?)$/i;
const MAX_TIMEOUT_SEC = 3600;

const escapeLine = (line: string) => (NUMBERED.test(line) ? ` ${line}` : line);
const unescapeLine = (line: string) => (line.startsWith(" ") && NUMBERED.test(line) ? line.slice(1) : line);
const quote = (s: string) => `“${s}”`;

/** A closing fence: only backticks, at least as many as the opening one. */
function closes(line: string, fence: string): boolean {
  const t = line.trimEnd();
  return t.length >= fence.length && /^`+$/.test(t);
}

// ---- steps → text ----

export function stepsToText(steps: readonly RoutineStep[]): string {
  const labels = stageLabels(joinedFlags(steps));
  return steps.map((step, i) => stepToText(step, labels[i]!)).join("\n\n");
}

/** One step under its stage label ("3", "3b"). */
function stepToText(step: RoutineStep, n: string): string {
  const title = step.title.trim();
  const tags = tagsOf(step);
  // A title ending in brackets of its own gets an empty tag list, so its brackets aren't read as tags.
  const tagText = tags.length ? `[${tags.join(", ")}]` : title.endsWith("]") ? "[]" : "";
  const lines = [[`${n}.`, title, tagText].filter(Boolean).join(" ")];
  const run = step.use ? "" : (step.script?.run.trim() ?? "");
  if (run) {
    const fence = fenceFor(run);
    lines.push(fence, ...run.split("\n").map(escapeLine), fence);
  }
  const detail = step.detail.trim();
  if (detail) lines.push(...detail.split("\n").map(escapeLine));
  return lines.join("\n");
}

/** Only what differs from the defaults (agent step, bash, the task's folder, 10 minutes, no flags). */
function tagsOf(step: RoutineStep): string[] {
  const tags: string[] = [];
  if (step.use) {
    tags.push(`routine: ${step.use.routineId}${step.use.version ? ` v${step.use.version}` : ""}`);
  } else if (step.script) {
    const { shell, cwd, timeoutSec } = step.script;
    tags.push("script");
    if (shell === "pwsh") tags.push("pwsh");
    if (cwd?.trim()) tags.push(`cwd: ${cwd.trim()}`);
    if (timeoutSec && timeoutSec !== DEFAULT_TIMEOUT_SEC)
      tags.push(timeoutSec % 60 === 0 ? `${timeoutSec / 60} min` : `${timeoutSec} s`);
  }
  const sub = step.flags?.subAgent?.trim();
  if (sub) tags.push(SUB_AGENTS.some((a) => a.value === sub) ? sub : `agent: ${sub}`);
  if (step.flags?.askBeforeContinuing) tags.push("ask");
  if (step.flags?.fleet) tags.push("fleet");
  return tags;
}

/** ``` unless the command has lines starting with backticks: then one more than the longest run. */
function fenceFor(run: string): string {
  const longest = Math.max(2, ...run.split("\n").map((line) => /^`*/.exec(line)![0].length));
  return "`".repeat(longest + 1);
}

// ---- text → steps ----

interface Section {
  head: string;
  body: string[];
  /** The step's number (null in a block without one) and whether it had letters ("3b"). */
  num: number | null;
  lettered: boolean;
}

interface Tags {
  ask?: boolean;
  fleet?: boolean;
  subAgent?: string;
  script?: boolean;
  shell?: "bash" | "pwsh";
  cwd?: string;
  timeoutSec?: number;
  routine?: StepUse;
}

/** A parsed step before it has an id. */
interface Draft {
  title: string;
  detail: string;
  flags?: StepFlags;
  script?: StepScript;
  use?: StepUse;
  /** Without the "Step n: " prefix. */
  problems: string[];
}

/**
 * Parse the editor's text. `previous` = the steps it replaces (the editor's current list): ids are kept by title,
 * then from `opts.original` by title, then by position; a fresh id is above every id in both. A parsed step that says
 * the same as the step it got its id from (stepKey) is that step itself.
 */
export function textToSteps(
  text: string,
  previous: readonly RoutineStep[],
  opts: TextOptions = {},
): ParsedSteps {
  const original = opts.original ?? [];
  const parts = sections(text.replace(/\r\n?/g, "\n"));
  // "3b." joins the step before when that one is a 3 too (docs/PARALLEL.md §5)
  const joined = parts.map((p, i) => i > 0 && p.lettered && p.num === parts[i - 1]!.num);
  const labels = stageLabels(joined);
  const drafts = parts.map((p, i) => draftOf(p, joined[i]!));
  const ids = assignIds(
    drafts.map((d) => d.title),
    previous,
    original,
  );
  const problems: string[] = [];
  const steps = drafts.map((d, i): RoutineStep => {
    const id = ids[i]!;
    const own = d.title ? [] : ["add a title"];
    own.push(...d.problems);
    const use = d.use && nestedUse(d.use, id, previous, opts, own);
    const step: RoutineStep = {
      id,
      title: d.title,
      detail: d.detail,
      ...(d.flags ? { flags: d.flags } : {}),
      ...(use ? { use } : d.script ? { script: d.script } : {}),
    };
    problems.push(...own.map((p) => `Step ${labels[i]}: ${p}`));
    const before = previous.find((s) => s.id === id) ?? original.find((s) => s.id === id);
    return before && stepKey(before) === stepKey(step) ? before : step;
  });
  return { steps, problems };
}

/** Numbered sections; text before the first one is split into blocks at blank lines. */
function sections(text: string): Section[] {
  const lines = text.split("\n");
  const first = lines.findIndex((line) => STEP_START.test(line));
  const out = blocks(first < 0 ? lines : lines.slice(0, first));
  if (first < 0) return out;
  for (const line of lines.slice(first)) {
    const start = STEP_START.exec(line);
    if (start) out.push({ head: start[3] ?? "", body: [], num: Number(start[1]), lettered: !!start[2] });
    else out.at(-1)!.body.push(line);
  }
  return out;
}

/** Blank-line separated blocks (a blank line inside a ``` block doesn't split): first line = head. */
function blocks(lines: string[]): Section[] {
  const out: Section[] = [];
  let current: string[] = [];
  let fence = "";
  const flush = () => {
    const [head, ...body] = current;
    if (head !== undefined) out.push({ head, body, num: null, lettered: false });
    current = [];
  };
  for (const line of lines) {
    if (fence) {
      if (closes(line, fence)) fence = "";
    } else if (!line.trim()) {
      flush();
      continue;
    } else {
      fence = FENCE_OPEN.exec(line)?.[1] ?? "";
    }
    current.push(line);
  }
  flush();
  return out;
}

function draftOf({ head, body }: Section, parallel: boolean): Draft {
  const problems: string[] = [];
  const { title, tags } = readTitle(head.trim(), problems);
  const lines = body.map(unescapeLine);
  const flags = normalizeFlags({
    askBeforeContinuing: tags.ask,
    subAgent: tags.subAgent,
    parallel,
    fleet: tags.fleet,
  });
  const base = { title, problems, ...(flags ? { flags } : {}) };
  if (tags.routine) {
    if (tags.script) problems.push("a step runs a script or a routine, not both");
    return { ...base, detail: joined(lines), use: tags.routine };
  }
  if (!tags.script) return { ...base, detail: joined(lines) };

  const { run, lang, rest } = splitCommand(lines);
  if (!run) problems.push("add the command in a ``` block");
  const shell = tags.shell ?? (["pwsh", "powershell", "ps1"].includes(lang) ? "pwsh" : undefined);
  const script: StepScript = {
    run,
    ...(shell === "pwsh" ? { shell } : {}),
    ...(tags.cwd ? { cwd: tags.cwd } : {}),
    ...(tags.timeoutSec ? { timeoutSec: tags.timeoutSec } : {}),
  };
  return { ...base, detail: joined(rest), script };
}

const joined = (lines: string[]) => lines.join("\n").trim();

/** The first ``` block (to its closing fence, else to the end of the step) and the lines around it. */
function splitCommand(lines: string[]): { run: string; lang: string; rest: string[] } {
  const open = lines.findIndex((line) => FENCE_OPEN.test(line));
  if (open < 0) return { run: "", lang: "", rest: lines };
  const [, fence = "", lang = ""] = FENCE_OPEN.exec(lines[open]!)!;
  const close = lines.findIndex((line, i) => i > open && closes(line, fence));
  const end = close < 0 ? lines.length : close;
  return {
    run: joined(lines.slice(open + 1, end)),
    lang: lang.trim().toLowerCase(),
    rest: [...lines.slice(0, open), ...lines.slice(end + 1)],
  };
}

/** The title and its trailing [tags]; any unknown tag leaves the whole bracket in the title. */
function readTitle(head: string, problems: string[]): { title: string; tags: Tags } {
  const match = TRAILING_TAGS.exec(head);
  if (!match) return { title: head, tags: {} };
  const tags: Tags = {};
  const misuse: string[] = [];
  const unknown = match[2]!
    .split(",")
    .map((tag) => tag.trim())
    .filter((tag) => tag && !readTag(tag, tags, misuse));
  if (unknown.length) {
    problems.push(
      `unknown ${unknown.length === 1 ? "tag" : "tags"} ${unknown.map(quote).join(", ")} (left in the title)`,
    );
    return { title: head, tags: {} };
  }
  problems.push(...misuse);
  return { title: match[1]!.trim(), tags };
}

/** Read one tag into `t` (a known tag used wrong adds a problem); false = not a tag. */
function readTag(tag: string, t: Tags, problems: string[]): boolean {
  const lower = tag.toLowerCase();
  const agent =
    SUB_AGENTS.find((a) => a.value.toLowerCase() === lower)?.value ??
    /^agent:\s*(.*)$/i.exec(tag)?.[1]?.trim();
  const timeout = TIMEOUT.exec(tag);
  const cwd = /^cwd:\s*(.*)$/i.exec(tag)?.[1]?.trim();
  const routine = /^routine:\s*(\S*)(?:\s+v(\d+))?$/i.exec(tag);

  if (lower === "ask") t.ask = true;
  else if (lower === "fleet") t.fleet = true;
  else if (lower === "script") t.script = true;
  else if (lower === "bash" || lower === "pwsh" || lower === "powershell") {
    t.script = true;
    t.shell = lower === "bash" ? "bash" : "pwsh";
  } else if (agent) {
    if (t.subAgent && t.subAgent !== agent) problems.push("one sub-agent per step");
    t.subAgent = agent;
  } else if (timeout) {
    const unit = timeout[2]!.toLowerCase();
    const sec = Number(timeout[1]) * (unit.startsWith("h") ? 3600 : unit.startsWith("m") ? 60 : 1);
    if (sec < 1 || sec > MAX_TIMEOUT_SEC) problems.push("the timeout is 1 s to 60 min");
    t.script = true;
    t.timeoutSec = Math.min(MAX_TIMEOUT_SEC, Math.max(1, sec));
  } else if (cwd) {
    t.script = true;
    if (/^([a-zA-Z]:|[\\/~])/.test(cwd) || cwd.split(/[\\/]/).includes(".."))
      problems.push("cwd is a folder inside the task's folder");
    else t.cwd = cwd;
  } else if (routine) {
    const version = Number(routine[2] ?? 0);
    if (!routine[1]) problems.push("add the routine's id after “routine:”");
    t.routine = { routineId: routine[1]!, ...(version > 0 ? { version } : {}) };
  } else return false;
  return true;
}

/**
 * The routine a step nests. Without nesting only a step that already nested one (in `previous` or the saved steps)
 * keeps it, unchanged; with `routineIds` the id is checked and spelled as the routine's own.
 */
function nestedUse(
  use: StepUse,
  id: string,
  previous: readonly RoutineStep[],
  opts: TextOptions,
  problems: string[],
): StepUse | undefined {
  if (!opts.nesting) {
    const kept = [...previous, ...(opts.original ?? [])].find((s) => s.id === id && s.use)?.use;
    if (!kept) {
      problems.push("routines can't be nested here");
      return undefined;
    }
    if (kept.routineId !== use.routineId || kept.version !== use.version)
      problems.push("the nested routine can't be changed here");
    return kept;
  }
  if (!use.routineId || !opts.routineIds) return use;
  const real = opts.routineIds.find((r) => r.toLowerCase() === use.routineId.toLowerCase());
  if (!real) problems.push(`no routine ${quote(use.routineId)} to nest`);
  return real ? { ...use, routineId: real } : use;
}

/** Ids by title in `previous`, then by title in `original`, then by position in `previous`; else fresh. */
function assignIds(
  titles: readonly string[],
  previous: readonly RoutineStep[],
  original: readonly RoutineStep[],
): string[] {
  const ids: (string | undefined)[] = titles.map(() => undefined);
  const used = new Set<string>();
  const free = (s: RoutineStep | undefined): s is RoutineStep => !!s && !used.has(s.id);
  const claim = (i: number, s: RoutineStep | undefined) => {
    if (ids[i] !== undefined || !free(s)) return;
    ids[i] = s.id;
    used.add(s.id);
  };
  titles.forEach((title, i) =>
    claim(
      i,
      previous.find((s) => free(s) && s.title.trim() === title),
    ),
  );
  titles.forEach((title, i) =>
    claim(
      i,
      original.find((s) => free(s) && s.title.trim() === title),
    ),
  );
  titles.forEach((_, i) => claim(i, previous[i]));
  const taken = [...original.map((s) => s.id), ...used];
  return ids.map((id) => {
    if (id !== undefined) return id;
    const fresh = nextStepId(previous, taken);
    taken.push(fresh);
    return fresh;
  });
}
