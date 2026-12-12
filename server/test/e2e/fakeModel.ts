// A fake Anthropic Messages API for the e2e suite: an obedient model, so the real Claude Code CLI (tools, MCP, hooks,
// sessions, sub-agents) runs against it with no tokens. It follows directives written in the prompts:
//   Run this exact command with the Bash tool: <command>
//   Call <tool> with <JSON object>
//   reply with exactly: <text> (a literal \n in it is a new line) · reply with the user's answer · reply with the line containing: <text> · Then end your turn
// An owner message ("message N") is answered with the reply tool (to: [N]), then the turn ends with the same text (the CLI
// asks again after a response with no visible text); SKIP_REPLY / NEVER_REPLY in the message hold the reply back (a
// send-back line gets it then / never).
// plus Dull's own protocol prompts (handoff, migration (or a task's own handover: ON_MIGRATION), summary, steps refresh, relay, restart, review, restart-kept question cards, a related task's owner decision, the owner-reply send-back) and
// the routine in the system prompt (steps in order, run_script for script steps, a report per step). Every request is
// logged for the cases. In subscriber mode (the CLI logged in with a fake OAuth token) cases can put a device at its plan
// limit (429) or near it (a warning) until a time.
import http from "node:http";
import path from "node:path";

export const FAKE_MODEL = "fake-e2e";
export const FAKE_KEY = "fake-e2e-key";
export const FAKE_OAUTH = "fake-e2e-oauth";

type Json = any;
interface Block { type: string; text?: string; id?: string; name?: string; input?: Json; tool_use_id?: string; content?: unknown; is_error?: boolean }
export interface Msg { role: string; content: string | Block[] }
export type Action = { kind: "call"; name: string; input: Json } | { kind: "text"; text: string };

export interface FakeRequest {
  n: number;
  at: number;
  session: string;
  /** The CLI's device id: one per Claude config folder (CLAUDE_CONFIG_DIR), so it tells the Claude folders apart. */
  device: string;
  client: string;
  kind: "main" | "structured" | "classifier" | "side";
  system: string;
  messages: Msg[];
  tools: string[];
  text: string;
  answer: Action;
  /** limit: answered 429 at the plan limit (answer not sent); warning: a 200 with allowed_warning headers. */
  rate?: "limit" | "warning";
}

export interface FakeModel {
  url: string;
  requests: FakeRequest[];
  /** Subscriber mode: the other calls the CLI made (method + path), answered with {}. */
  other: string[];
  /** The device ("*" = every device) is at its plan limit until untilMs: 429 with the unified headers. Returns the reset (epoch s). */
  limit(device: string, untilMs: number, claim?: string): number;
  /**
   * limit(), but the reset is `forMs` after the first request it refuses (at most a minute from now until then): a window
   * that load can't use up before the turns reach it. Returns the reset (epoch s) once that request came.
   */
  limitFromFirst(device: string, forMs: number): () => number;
  /** Its 200s carry an allowed_warning for the 5-hour window at `utilization` until untilMs (the window's reset). Returns the reset (epoch s). */
  warn(device: string, utilization: number, untilMs: number): number;
  clearLimits(): void;
  /**
   * The plan meters Dull's usage call reads (GET /e2e/usage, DULL_E2E_USAGE_URL: the CLI reads them from claude.ai, out of
   * the fake's reach): used % per window, resetting at resetsAtMs (default in an hour). null = no plan limits for the login.
   */
  usage(meters: Partial<Record<UsageWindow, number>> | null, resetsAtMs?: number): void;
  /** When each usage read came (ms). */
  usageReads: number[];
  close(): Promise<void>;
}

type UsageWindow = "five_hour" | "seven_day" | "seven_day_opus" | "seven_day_sonnet";

const blocksOf = (c: Msg["content"] | undefined): Block[] => (typeof c === "string" ? [{ type: "text", text: c }] : c ?? []);
export function textOf(c: unknown): string {
  if (typeof c === "string") return c;
  if (!Array.isArray(c)) return "";
  return c.map((b: Block) => (b?.type === "text" ? b.text ?? "" : b?.type === "tool_result" ? textOf(b.content) : "")).join("\n");
}
const isReminder = (t: string) => t.startsWith("<system-reminder>") || t.startsWith("[structured-output-enforce]") || t.startsWith("[Request interrupted by user");
const MID_TURN = "The user sent a new message while you were working:\n";
const MID_TURN_END = "\n\nThis is how Claude Code surfaces messages";
function ownText(m: Msg): string {
  const texts = blocksOf(m.content).filter((b) => b.type === "text" && b.text).map((b) => b.text!);
  // The CLI passes a message the user sent mid-turn on as a system message.
  if (m.role === "system") return texts.filter((t) => t.startsWith(MID_TURN)).join("\n\n");
  return m.role === "user" ? texts.filter((t) => !isReminder(t.trimStart())).join("\n\n") : "";
}
const systemText = (s: unknown) => (typeof s === "string" ? s : Array.isArray(s) ? s.map((b: Block) => b.text ?? "").join("\n") : "");

export type Directive =
  | { kind: "call"; name: string; input: Json }
  | { kind: "reply"; text: string }
  | { kind: "answer" }
  | { kind: "line"; needle: string }
  | { kind: "end" };

function jsonEnd(s: string, start: number): number {
  let depth = 0;
  let inStr = false;
  for (let i = start; i < s.length; i++) {
    const ch = s[i];
    if (inStr) {
      if (ch === "\\") i++;
      else if (ch === '"') inStr = false;
    } else if (ch === '"') inStr = true;
    else if (ch === "{") depth++;
    else if (ch === "}" && --depth === 0) return i + 1;
  }
  return -1;
}

const PATTERNS: { re: RegExp; kind: "bash" | "call" | "reply" | "answer" | "line" | "end" }[] = [
  { re: /Run this exact command with the Bash tool: /g, kind: "bash" },
  { re: /\bCall ([\w-]+) with (?=\{)/g, kind: "call" },
  { re: /reply with exactly: /gi, kind: "reply" },
  { re: /reply with the user's answer/gi, kind: "answer" },
  { re: /reply with the line containing: /gi, kind: "line" },
  { re: /\bThen end your turn\b/g, kind: "end" },
];

export function directives(text: string): Directive[] {
  const out: Directive[] = [];
  let i = 0;
  while (i < text.length) {
    let best: { kind: (typeof PATTERNS)[number]["kind"]; m: RegExpExecArray } | null = null;
    for (const p of PATTERNS) {
      p.re.lastIndex = i;
      const m = p.re.exec(text);
      if (m && (!best || m.index < best.m.index)) best = { kind: p.kind, m };
    }
    if (!best) break;
    const after = best.m.index + best.m[0].length;
    const nl = text.indexOf("\n", after);
    const eol = nl < 0 ? text.length : nl;
    const rest = text.slice(after, eol).trim();
    i = Math.max(eol, after);
    if (best.kind === "bash") out.push({ kind: "call", name: "Bash", input: { command: rest, description: "e2e command", timeout: 600_000 } });
    else if (best.kind === "reply") out.push({ kind: "reply", text: rest.replaceAll("\\n", "\n") });
    else if (best.kind === "answer") out.push({ kind: "answer" });
    else if (best.kind === "line") out.push({ kind: "line", needle: rest });
    else if (best.kind === "end") out.push({ kind: "end" });
    else {
      const end = jsonEnd(text, after); // consumed whole: directives inside its strings (a sub-agent's prompt) stay its own
      if (end < 0) { i = after; continue; }
      try { out.push({ kind: "call", name: best.m[1], input: JSON.parse(text.slice(after, end)) }); } catch { /* not JSON: not a directive */ }
      i = end;
    }
  }
  return out;
}

const SEP = "\n\n---\n\n";
const afterSep = (t: string) => { const i = t.indexOf(SEP); return i < 0 ? t : t.slice(i + SEP.length); };
// The owner's message as a coordinator gets it (ownerReplies.ts ownerMessage): numbered, answered with the reply tool.
const OWNER = /^\[Dull\] The owner wrote in your Messages thread \(message \d+, [^)\n]*\):\n\n/;
const OWNER_END = "\n\nAnswer it with the reply tool";
const OWNER_SEQ = /(?:^|\n)\[Dull\] The owner wrote in your Messages thread \(message (\d+), /g;
/** "- message N (HH:MM): «…»": the owner messages a send-back (replySendBackText) or a continuation note (waitingSection) lists. */
const LISTED_SEQ = /^- message (\d+) \(/gm;
const SEND_BACK = "[Dull] Your turn ended, but the owner is still waiting for your answer to:";
export const REPLY = "mcp__dull__reply";
/** In an owner message: the fake ends that turn without the reply tool (its answer as plain text); sent back, it replies. */
export const SKIP_REPLY = "e2e: no reply tool this turn.";
/** In an owner message: the fake never calls the reply tool for it, not even when sent back (Dull gives up). */
export const NEVER_REPLY = "e2e: never use the reply tool.";

/** The owner messages an instruction asks the agent to answer: its envelopes and the ones it lists as still waiting. */
export function ownerSeqs(raw: string): number[] {
  return [...new Set([...raw.matchAll(OWNER_SEQ), ...raw.matchAll(LISTED_SEQ)].map((m) => Number(m[1])))];
}

export function unwrap(t: string): string {
  if (t.startsWith(MID_TURN)) t = t.slice(MID_TURN.length, t.includes(MID_TURN_END) ? t.indexOf(MID_TURN_END) : undefined);
  if (t.startsWith("[Dull] Your instructions changed")) t = afterSep(t);
  if (t.startsWith("[Dull] You just woke up")) t = afterSep(t);
  const owner = OWNER.exec(t);
  if (owner) t = t.slice(owner[0].length, t.includes(OWNER_END) ? t.lastIndexOf(OWNER_END) : undefined);
  if (t.startsWith("[Dull] Message from another agent:")) {
    const body = t.slice(t.indexOf("\n\n") + 2);
    t = body.includes(SEP) ? body.slice(0, body.lastIndexOf(SEP)) : body;
  }
  if (t.startsWith("# Task: ")) t = t.slice(t.indexOf("\n\n") + 2);
  return t;
}

function continuation(t: string): { task: string; message: string } | null {
  if (!t.startsWith("[Dull] You are continuing")) return null;
  const task = /## Task: [^\n]*\n([\s\S]*?)(?=\n\n## |\n\n---\n\n|$)/.exec(t)?.[1] ?? "";
  return { task, message: unwrap(afterSep(t)) };
}

export interface Step { number: string; id: string; title: string; detail: string; script: boolean; depth: number; leaf: boolean }

export function routineSteps(system: string): Step[] {
  const at = system.indexOf("### Steps\n");
  if (at < 0) return [];
  const lines = system.slice(at + "### Steps\n".length).split("\n");
  const steps: Step[] = [];
  for (const line of lines) {
    if (/^#{2,3} /.test(line)) break;
    const m = /^(\s*)(\S+)\. (.*) \(stepId: ([^)\s]+)\)(.*)$/.exec(line);
    if (m) {
      steps.push({ number: m[2], id: m[4], title: m[3], detail: "", script: m[5].includes("[script]"), depth: m[1].length / 3, leaf: true });
      continue;
    }
    const last = steps.at(-1);
    const own = line.trim();
    if (last && own && !own.startsWith("Script (") && !own.startsWith("```")) last.detail += (last.detail ? "\n" : "") + own;
  }
  steps.forEach((s, i) => { s.leaf = !(steps[i + 1] && steps[i + 1].depth > s.depth); });
  return steps.filter((s) => s.leaf);
}

const RUN_LINE = /^(\S+) .*?: (ok · exit|failed · exit|timed out|blocked by|couldn't run|stopped)/;
function runOutcomes(text: string, steps: Step[], done: Set<string>, failed: Set<string>) {
  for (const line of text.split("\n")) {
    const m = RUN_LINE.exec(line);
    const s = m && steps.find((x) => x.number === m[1]);
    if (!s || !m) continue;
    if (m[2] === "ok · exit") { done.add(s.id); failed.delete(s.id); } else if (!done.has(s.id)) failed.add(s.id);
  }
}

type Plan = Generator<Action, Action, string>;
interface Ctx { cwd: string; system: string; messages: Msg[]; kickoff: string; planFile: string }

const call = (name: string, input: Json): Action => ({ kind: "call", name, input });
const say = (text: string): Action => ({ kind: "text", text });
const report = (stepId: string, status: string, etaMinutes: number) =>
  call("mcp__dull__report_progress", { stepId, status, bullets: [`${stepId} ${status}`], etaMinutes });

function resolved(input: Json, cwd: string): Json {
  if (!input || typeof input !== "object" || typeof input.file_path !== "string" || path.isAbsolute(input.file_path) || !cwd) return input;
  return { ...input, file_path: path.join(cwd, input.file_path) };
}

const answerIn = (result: string) => [...result.matchAll(/="([^"]*)"/g)].at(-1)?.[1] ?? result.trim();

function* follow(ds: Directive[], ctx: Ctx, fallback = "Done."): Plan {
  let reply = fallback;
  let last = "";
  for (const d of ds) {
    if (d.kind === "call" && d.name === "ExitPlanMode" && ctx.planFile && d.input?.plan) yield call("Write", { file_path: ctx.planFile, content: d.input.plan });
    if (d.kind === "call") last = yield call(d.name, resolved(d.input, ctx.cwd));
    else if (d.kind === "reply") reply = d.text;
    else if (d.kind === "answer") reply = answerIn(last);
    else if (d.kind === "line") reply = last.split("\n").find((l) => l.includes(d.needle))?.trim() ?? last.trim();
    else return say(reply);
  }
  return say(reply);
}

function* routine(steps: Step[], done: Set<string>, failed: Set<string>, ctx: Ctx, first: Directive[]): Plan {
  yield* follow(first.filter((d) => d.kind === "call"), ctx);
  let reply = first.filter((d) => d.kind === "reply").at(-1)?.text;
  for (const s of steps) {
    if (done.has(s.id)) continue;
    if (s.script && !failed.has(s.id)) {
      const result = yield call("mcp__dull__run_script", { stepId: s.id });
      runOutcomes(result, steps, done, failed);
      if (done.has(s.id)) continue;
      failed.add(s.id);
    }
    yield report(s.id, "active", 1);
    const ds = directives(s.detail);
    yield* follow(ds.filter((d) => d.kind === "call"), ctx);
    reply = ds.filter((d) => d.kind === "reply").at(-1)?.text ?? reply;
    yield report(s.id, "done", 1);
    done.add(s.id);
    if (ds.some((d) => d.kind === "end")) return say(reply ?? `${s.id} done.`);
  }
  if (!done.has("task")) yield report("task", "done", 0);
  return say(reply ?? "Done.");
}

function brief(ctx: Ctx) {
  const lines = ctx.kickoff.split("\n").map((l) => l.trim()).filter(Boolean);
  return { goal: [lines[0]?.replace(/^# Task: /, "") || "The Dull agent's work"], now: ["Handing over"], facts: lines.slice(1, 6) };
}

/**
 * A task's own handover: the directives after this line in its description answer Dull's migration request instead of the
 * default (update_brief + confirm_migration); the task's own runs (here, and its continuation on the target) never see them.
 */
export const ON_MIGRATION = "On the migration request (e2e):";
const ownPart = (t: string) => { const i = t.indexOf(ON_MIGRATION); return i < 0 ? t : t.slice(0, i); };

function protocol(raw: string, ctx: Ctx): (() => Plan) | null {
  const t = unwrap(raw);
  if (t.startsWith("[Dull] Context handoff:"))
    return function* () { yield call("mcp__dull__update_brief", brief(ctx)); yield call("mcp__dull__confirm_handoff", { ready: true }); return say("Handing over."); };
  const handover = ctx.kickoff.indexOf(ON_MIGRATION);
  if (t.startsWith("[Dull] Migration:") && handover >= 0)
    return function* () { return yield* follow(directives(ctx.kickoff.slice(handover + ON_MIGRATION.length)), ctx, "Handed over."); };
  if (t.startsWith("[Dull] Migration:"))
    return function* () { yield call("mcp__dull__update_brief", brief(ctx)); yield call("mcp__dull__confirm_migration", { sync: "nothing to sync" }); return say("Handed over."); };
  if (t.startsWith("The user asked for a fresh summary."))
    return function* () { yield call("mcp__dull__report_progress", { stepId: "task", status: "active", bullets: ["Summary on request"], etaMinutes: 1 }); return say("Reported."); };
  if (t.startsWith("The user asked you to refresh the task's steps."))
    return function* () {
      yield call("mcp__dull__revise_steps", { steps: [{ stepId: "x1", title: "Refreshed step", status: "active" }], reason: "e2e refresh", etaMinutes: 1 });
      return say("Steps refreshed.");
    };
  const relay = /from Dull:\n\n([\s\S]*?)\n\nForward it verbatim with SendMessage \(to: "([^"]+)"\)/.exec(t);
  if (relay) return function* () { yield call("SendMessage", { to: relay[2], message: relay[1], summary: "Owner's message" }); return say("Forwarded."); };
  if (t.includes("Restart now with restart_server"))
    return function* () { yield call("mcp__dull__restart_server", { reason: "e2e" }); return say("Restart handled."); };
  if (t.startsWith("[Dull] The owner asked for a routine review now.") || t.startsWith("[Dull] Daily routine review."))
    return function* () { return say("Reviewed the routines: nothing to change."); };
  if (t.includes("[Dull] The owner answered the question")) {
    const answer = /^- "[^"\n]*": (.+)$/m.exec(t.slice(t.indexOf("[Dull] The owner answered the question")))?.[1] ?? "(no answer)";
    return function* () { return say(answer); };
  }
  if (t.includes("[Dull] Still open for the owner")) return function* () { return say("Waiting for the owner's answer."); };
  // Sent back to answer the owner (ownerReplies.ts replySendBackText): the answer it wrote as plain text goes into a reply.
  if (t.startsWith(SEND_BACK)) {
    if (t.includes(NEVER_REPLY)) return function* () { return say("Still working on it."); };
    const text = lastSaid(ctx.messages) ?? "Here is my answer.";
    return function* () { yield call(REPLY, { text, to: ownerSeqs(t) }); return say(text); };
  }
  if (t.includes("[Dull] The owner decided in")) {
    const note = t.slice(t.indexOf("[Dull] The owner decided in"));
    const decided = /^- "[^"\n]*": (.+)$/m.exec(note)?.[1] ?? /in their own words: (.+)$/m.exec(note)?.[1] ?? "(no answer)";
    return function* () { return say(`DECISION-NOTED: ${decided}`); };
  }
  return null;
}

/** The agent's newest own text (an earlier turn's answer). */
function lastSaid(messages: Msg[]): string | undefined {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role !== "assistant") continue;
    const text = blocksOf(messages[i].content).filter((b) => b.type === "text").map((b) => b.text ?? "").join("").trim();
    if (text) return text;
  }
  return undefined;
}

interface Used { name: string; input: Json; result: string }
function usedAfter(messages: Msg[], from: number): Used[] {
  const results = new Map<string, string>();
  for (const m of messages) for (const b of blocksOf(m.content)) if (b.type === "tool_result" && b.tool_use_id) results.set(b.tool_use_id, textOf(b.content));
  const out: Used[] = [];
  messages.forEach((m, i) => {
    if (i <= from || m.role !== "assistant") return;
    for (const b of blocksOf(m.content)) if (b.type === "tool_use") out.push({ name: b.name ?? "", input: b.input, result: results.get(b.id ?? "") ?? "" });
  });
  return out;
}

function nextOf(plan: Plan, used: Used[]): Action {
  let r = plan.next();
  for (const u of used) {
    if (r.done) return r.value;
    r = plan.next(u.result);
  }
  return r.value;
}

export function decide(system: string, messages: Msg[]): Action {
  const all = [system, ...messages.map((m) => textOf(m.content))].join("\n");
  const cwd = /Primary working directory: (.+)/.exec(all)?.[1]?.trim() ?? "";
  const kickoffMsg = messages.find((m) => ownText(m));
  const planFile = /create your plan at (\S+) using the Write tool/.exec(all)?.[1] ?? ""; // plan mode: ExitPlanMode reads it
  const ctx: Ctx = { cwd, system, messages, kickoff: kickoffMsg ? ownText(kickoffMsg) : "", planFile };
  let at = -1;
  messages.forEach((m, i) => { if (ownText(m)) at = i; });
  if (at < 0) return say("Done.");
  // A rejected tool use (the app interrupting the turn, a denial) says to stop and wait: the turn ends here.
  const newest = messages.at(-1)!;
  const rejected = blocksOf(newest.content).some((b) => b.type === "tool_result" && textOf(b.content).includes("STOP what you are doing"));
  if (rejected && !ownText(newest)) return say("Stopped, waiting for the user.");
  const instruction = ownText(messages[at]);
  // A protocol request riding on a tool result after the instruction (e.g. the handoff on report_progress's answer).
  for (let i = messages.length - 1; i > at; i--) {
    const riding = blocksOf(messages[i].content).filter((b) => b.type === "tool_result").map((b) => textOf(b.content)).join("\n");
    const req = riding.match(/\[Dull\] (Context handoff|Migration):[\s\S]*/)?.[0];
    const p = req ? protocol(req, ctx) : null;
    if (p) return nextOf(p(), usedAfter(messages, i));
  }
  const cont = continuation(instruction);
  const ds = cont ? [...directives(ownPart(cont.task)), ...directives(cont.message)] : directives(ownPart(unwrap(instruction)));
  // The owner's messages in this instruction are answered with the reply tool: the plan's answer goes into a reply (to: the
  // message numbers), then the turn ends with that text again (an empty end gets "[Your previous response had no visible
  // output…]" from the CLI). Not when the message says to skip it or the plan calls reply itself.
  const seqs = ownerSeqs(instruction);
  const replies = seqs.length > 0 && !instruction.includes(SKIP_REPLY) && !instruction.includes(NEVER_REPLY) && !ds.some((d) => d.kind === "call" && d.name === REPLY);
  const answer = (a: Action): Action => {
    if (!replies || a.kind !== "text") return a;
    return usedAfter(messages, at).some((u) => u.name === REPLY) ? a : call(REPLY, { text: a.text, to: seqs });
  };
  const p = protocol(instruction, ctx);
  if (p) return answer(nextOf(p(), usedAfter(messages, at)));
  const steps = routineSteps(system);
  if (steps.length) {
    const done = new Set<string>();
    const failed = new Set<string>();
    messages.slice(0, at + 1).forEach((m) => runOutcomes(m.role === "user" ? textOf(m.content) : "", steps, done, failed));
    for (const u of usedAfter(messages.slice(0, at), -1)) {
      if (u.name === "mcp__dull__report_progress" && ["done", "skipped"].includes(u.input?.status)) { done.add(u.input.stepId); failed.delete(u.input.stepId); }
      if (u.name === "mcp__dull__run_script") runOutcomes(u.result, steps, done, failed);
    }
    return answer(nextOf(routine(steps, done, failed, ctx, ds), usedAfter(messages, at)));
  }
  if (ds.length) return answer(nextOf(follow(ds, ctx), usedAfter(messages, at)));
  // Nothing to do in this message (a resume note, "Continue.", a finished sub-agent): carry on with the last instruction.
  for (let i = at - 1; i >= 0; i--) {
    const earlier = ownText(messages[i]);
    const eds = earlier ? directives(ownPart(unwrap(earlier))) : [];
    if (eds.length) return answer(nextOf(follow(eds, ctx), usedAfter(messages, i)));
  }
  return answer(say("Done."));
}

function fromSchema(s: Json): Json {
  if (!s || typeof s !== "object") return null;
  if (s.enum) return s.enum[0];
  if (s.anyOf) return s.anyOf.some((x: Json) => x.type === "null") ? null : fromSchema(s.anyOf[0]);
  const type = Array.isArray(s.type) ? (s.type.includes("null") ? "null" : s.type[0]) : s.type;
  if (type === "object") return Object.fromEntries((s.required ?? Object.keys(s.properties ?? {})).map((k: string) => [k, fromSchema(s.properties?.[k])]));
  if (type === "array") return [];
  if (type === "string") return "e2e";
  if (type === "number" || type === "integer") return 0;
  if (type === "boolean") return false;
  return null;
}

export function structured(schema: Json, prompt: string): Json {
  const p = schema?.properties ?? {};
  if (p.kind && p.routineId) {
    const m = /\{"id":"([^"]+)","name":"[^"]*","category":"(\w+)"/.exec(prompt);
    return m
      ? { kind: "existing", routineId: m[1], newRoutine: null, category: m[2], reason: "e2e: the first saved routine", projectId: null }
      : { kind: "new", routineId: null, category: "quick", reason: "e2e: no saved routine", projectId: null,
        newRoutine: { name: "e2e-routine", whenToUse: "e2e", guidelines: "", steps: [{ title: "Do it", detail: "Do the task.", askBeforeContinuing: false, subAgent: null, parallel: false }] } };
  }
  if (p.changes && p.steps) {
    const line = prompt.split("\n").find((l) => l.startsWith("Routine: "));
    const r = line ? JSON.parse(line.slice("Routine: ".length)) : { whenToUse: "", steps: [], guidelines: "" };
    const steps = (r.steps as Json[]).map((s, i) => ({ id: s.id, title: s.title, detail: i === 0 ? `${s.detail} Check it twice.` : s.detail, parallel: !!s.flags?.parallel }));
    return { summary: "e2e: the first step checks twice", whenToUse: r.whenToUse, guidelines: r.guidelines, steps, changes: steps.length ? [{ kind: "edit", text: "Step 1 checks twice" }] : [] };
  }
  if (p.bullets && p.risks) return { bullets: ["e2e summary of the log"], risks: [] };
  // commandReview.ts: the command reviewer
  if (p.verdict && p.risk) return { description: "e2e review: the commands print text", risk: "low", verdict: "looks fine", concerns: [] };
  return fromSchema(schema);
}

let ids = 0;
function sse(res: http.ServerResponse, a: Action, inputTokens: number, headers: Record<string, string>) {
  res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", ...headers });
  const ev = (type: string, data: Json) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  ev("message_start", { message: { id: `msg_fake_${++ids}`, type: "message", role: "assistant", model: FAKE_MODEL, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: inputTokens, output_tokens: 1 } } });
  if (a.kind === "text") {
    ev("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
    ev("content_block_delta", { index: 0, delta: { type: "text_delta", text: a.text } });
  } else {
    ev("content_block_start", { index: 0, content_block: { type: "tool_use", id: `toolu_fake_${++ids}`, name: a.name, input: {} } });
    ev("content_block_delta", { index: 0, delta: { type: "input_json_delta", partial_json: JSON.stringify(a.input) } });
  }
  ev("content_block_stop", { index: 0 });
  ev("message_delta", { delta: { stop_reason: a.kind === "text" ? "end_turn" : "tool_use", stop_sequence: null }, usage: { output_tokens: 8 } });
  ev("message_stop", {});
  res.end();
}

function message(a: Action, inputTokens: number, stops: string[] = []) {
  const stop = a.kind === "text" ? stops.find((s) => a.text.includes(s)) : undefined;
  const content = a.kind === "text" ? [{ type: "text", text: stop ? a.text.slice(0, a.text.indexOf(stop)) : a.text }] : [{ type: "tool_use", id: `toolu_fake_${++ids}`, name: a.name, input: a.input }];
  const stopReason = stop ? "stop_sequence" : a.kind === "text" ? "end_turn" : "tool_use";
  return { id: `msg_fake_${++ids}`, type: "message", role: "assistant", model: FAKE_MODEL, content, stop_reason: stopReason, stop_sequence: stop ?? null, usage: { input_tokens: inputTokens, output_tokens: 8 } };
}

const CLASSIFIER = "You are a security monitor for autonomous AI coding agents";

const UNIFIED = "anthropic-ratelimit-unified";
const limitHeaders = (claim: string, resetS: number) => ({
  "Content-Type": "application/json", "x-should-retry": "false", [`${UNIFIED}-status`]: "rejected", [`${UNIFIED}-representative-claim`]: claim,
  [`${UNIFIED}-reset`]: String(resetS), [`${UNIFIED}-overage-status`]: "rejected", [`${UNIFIED}-overage-disabled-reason`]: "org_level_disabled",
});
const warningHeaders = (utilization: number, resetS: number) => ({
  [`${UNIFIED}-status`]: "allowed_warning", [`${UNIFIED}-representative-claim`]: "five_hour", [`${UNIFIED}-reset`]: String(resetS),
  [`${UNIFIED}-5h-utilization`]: String(utilization), [`${UNIFIED}-5h-surpassed-threshold`]: utilization >= 0.9 ? "0.9" : "0.75", [`${UNIFIED}-5h-reset`]: String(resetS),
});

/** subscriber: only the OAuth form is accepted (else only the API key), and other paths get {}. */
export function startFakeModel(onViolation: (why: string) => void, opts: { subscriber?: boolean } = {}): Promise<FakeModel> {
  const subscriber = !!opts.subscriber;
  const requests: FakeRequest[] = [];
  const other: string[] = [];
  const limits = new Map<string, { resetS: number; claim: string; forMs?: number }>();
  const warnings = new Map<string, { resetS: number; utilization: number }>();
  const usageReads: number[] = [];
  let usage: Json = { rate_limits_available: false, rate_limits: null };
  const active = <T extends { resetS: number }>(m: Map<string, T>, device: string) =>
    [m.get(device), m.get("*")].find((x) => x && x.resetS * 1000 > Date.now());
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (d) => (raw += d));
    req.on("end", () => {
      const fail = (code: number, why: string) => { onViolation(why); res.writeHead(code, { "Content-Type": "application/json" }); res.end(JSON.stringify({ type: "error", error: { type: "e2e", message: why } })); };
      // Dull's server asks for the plan meters itself (no credential): the CLI's own call goes to claude.ai
      if (req.method === "GET" && req.url === "/e2e/usage") {
        usageReads.push(Date.now());
        res.writeHead(200, { "Content-Type": "application/json" });
        return res.end(JSON.stringify(usage));
      }
      const key = req.headers["x-api-key"];
      const auth = req.headers.authorization;
      const authOk = subscriber ? auth === `Bearer ${FAKE_OAUTH}` && key === undefined : key === FAKE_KEY && auth === undefined;
      if (!authOk) return fail(401, `${req.method} ${req.url}: not the fake ${subscriber ? "OAuth token" : "key"} (a real credential reached the fake model?)`);
      let body: Json = {};
      try { body = raw ? JSON.parse(raw) : {}; } catch { return fail(400, `${req.url}: not JSON`); }
      const url = req.url ?? "";
      if (url.startsWith("/v1/messages/count_tokens")) {
        res.writeHead(200, { "Content-Type": "application/json" });
        return res.end(JSON.stringify({ input_tokens: Math.ceil(raw.length / 4) }));
      }
      if (subscriber && !url.startsWith("/v1/messages")) {
        other.push(`${req.method} ${url.split("?")[0]}`);
        res.writeHead(200, { "Content-Type": "application/json" });
        return res.end("{}");
      }
      if (req.method !== "POST" || !url.startsWith("/v1/messages")) return fail(404, `unexpected ${req.method} ${url}`);
      if (body.model !== FAKE_MODEL) return fail(404, `asked for model ${String(body.model)} (every model must resolve to ${FAKE_MODEL})`);
      const system = systemText(body.system);
      const messages: Msg[] = body.messages ?? [];
      const tools: string[] = (body.tools ?? []).map((t: Json) => t.name);
      const so = (body.tools ?? []).find((t: Json) => t.name === "StructuredOutput");
      const last = messages.at(-1);
      let kind: FakeRequest["kind"] = "main";
      let answer: Action;
      if (so) {
        kind = "structured";
        const ok = blocksOf(last?.content).some((b) => b.type === "tool_result" && !b.is_error);
        answer = ok ? say("Done.") : call("StructuredOutput", structured(so.input_schema, messages.map((m) => textOf(m.content)).join("\n")));
      } else if (system.includes(CLASSIFIER)) {
        kind = "classifier";
        answer = say("<block>no</block>");
      } else if (!tools.length || !body.stream) {
        kind = "side";
        answer = say("OK");
      } else answer = decide(system, messages);
      let meta: Json = {};
      try { meta = JSON.parse(body.metadata?.user_id ?? "{}"); } catch { /* older format */ }
      const session = String(meta?.session_id ?? "");
      const device = String(meta?.device_id ?? "");
      const client = /client-app\/([^;)\s]+)/.exec(String(req.headers["user-agent"] ?? ""))?.[1] ?? "";
      const text = [system, ...messages.map((m) => textOf(m.content))].join("\n");
      const limit = active(limits, device);
      const warning = limit ? undefined : active(warnings, device);
      const rate = limit ? "limit" as const : warning ? "warning" as const : undefined;
      requests.push({ n: requests.length + 1, at: Date.now(), session, device, client, kind, system, messages, tools, text, answer, ...(rate ? { rate } : {}) });
      if (limit) {
        if (limit.forMs !== undefined) { limit.resetS = resetOf(Date.now() + limit.forMs); delete limit.forMs; }
        res.writeHead(429, limitHeaders(limit.claim, limit.resetS));
        return res.end(JSON.stringify({ type: "error", error: { type: "rate_limit_error", message: "You've hit your 5-hour limit" } }));
      }
      const headers = warning ? warningHeaders(warning.utilization, warning.resetS) : {};
      const inputTokens = Math.ceil(raw.length / 4);
      if (body.stream) sse(res, answer, inputTokens, headers);
      else { res.writeHead(200, { "Content-Type": "application/json", ...headers }); res.end(JSON.stringify(message(answer, inputTokens, body.stop_sequences ?? []))); }
    });
  });
  const resetOf = (untilMs: number) => Math.ceil(untilMs / 1000);
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => {
    const port = (server.address() as { port: number }).port;
    resolve({
      url: `http://127.0.0.1:${port}`, requests, other, usageReads,
      limit: (device, untilMs, claim = "five_hour") => { const resetS = resetOf(untilMs); limits.set(device, { resetS, claim }); return resetS; },
      limitFromFirst: (device, forMs) => {
        const l = { resetS: resetOf(Date.now() + 60_000), claim: "five_hour", forMs };
        limits.set(device, l);
        return () => l.resetS;
      },
      warn: (device, utilization, untilMs) => { const resetS = resetOf(untilMs); warnings.set(device, { resetS, utilization }); return resetS; },
      clearLimits: () => { limits.clear(); warnings.clear(); },
      usage: (meters, resetsAtMs = Date.now() + 3_600_000) => {
        const resets_at = new Date(resetsAtMs).toISOString();
        usage = meters
          ? { rate_limits_available: true, rate_limits: Object.fromEntries(Object.entries(meters).map(([w, pct]) => [w, { utilization: pct, resets_at }])) }
          : { rate_limits_available: false, rate_limits: null };
      },
      close: () => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); }),
    });
  }));
}
