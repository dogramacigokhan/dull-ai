// One-shot helper calls: suggest a routine, optimize a routine, inspect a project, list models. No tools, no session files
// (the structured call itself: oneShot.ts).
import fs from "node:fs";
import path from "node:path";
import { query, type Query, type SDKControlGetUsageResponse, type SDKRateLimitInfo } from "@anthropic-ai/claude-agent-sdk";
import type {
  MilestoneReport, NewRoutineDraft, ProjectInspection, Routine, RoutineOptimization, RoutineStep, RoutineSuggestion,
  StepFlags, SuggestionKind, TaskEventEnvelope,
} from "../../shared/types.ts";
import { db, DATA_DIR, getProject, getTask, readEvents, setUsage, updateTask } from "./store.ts";
import { broadcast } from "./bus.ts";
import { normalizeSteps } from "./routines.ts";
import { CATEGORIES, toCategory } from "./categories.ts";
import { inputQueue, integrationsOn } from "./agent.ts";
import { currentStep, recordReport, toReport } from "./progress.ts";
import { HttpError, badRequest, clip, LOCAL_NAME_LOWER, now, oneLine } from "./util.ts";
import { capsForProject } from "./capabilities.ts";
import { stepStateLines } from "./steps.ts";
import { guessKind } from "./projects.ts";
import { helperEnv } from "./extensions.ts";
import { baseEnv } from "./claudeLogin.ts";
import { oneShot } from "./oneShot.ts";

// ---------- suggest ("Ask AI": one Opus pick over every routine, steps included; it may also tailor one or write one) ----------
/** A step as the suggester writes it (flags flattened so the schema stays simple). */
interface RawStep { title: string; detail: string; askBeforeContinuing?: boolean; subAgent?: string | null; parallel?: boolean; fleet?: boolean }

/** What the suggester model returns (structured output). */
export interface RawSuggestion {
  kind: string;
  routineId: string | null;
  newRoutine: { name: string; whenToUse: string; steps: RawStep[]; guidelines: string } | null;
  category: string;
  reason: string;
  projectId: string | null;
}

type DraftStep = NewRoutineDraft["steps"][number];
/** `first`: the routine's first step never runs in parallel (nothing before it). */
const draftStep = (s: RawStep, first: boolean): DraftStep => {
  const flags: StepFlags = {};
  if (s.askBeforeContinuing === true) flags.askBeforeContinuing = true;
  if (typeof s.subAgent === "string" && s.subAgent.trim()) flags.subAgent = s.subAgent.trim();
  if (s.parallel === true && !first) flags.parallel = true;
  if (s.fleet === true) flags.fleet = true;
  return { title: oneLine(s.title), detail: (s.detail ?? "").trim(), ...(Object.keys(flags).length ? { flags } : {}) };
};

/**
 * A tailored draft's step kept from its base (same title): it keeps the nested routine or script it runs, and the base's
 * flags, except parallel: the draft's order decides that one.
 */
const fromBase = (s: DraftStep, b: RoutineStep | undefined): DraftStep => {
  if (!b) return s;
  const { parallel: _, ...kept } = b.flags ?? {};
  const flags = { ...kept, ...s.flags };
  return { ...s, ...(Object.keys(flags).length ? { flags } : {}), ...(b.use ? { use: b.use } : b.script ? { script: b.script } : {}) };
};

/** Steps as the suggester and the optimizer see them: what a nested routine or script step runs is named, not editable. */
const shownSteps = (steps: RoutineStep[], ids: boolean) => steps.map((s) => ({
  ...(ids ? { id: s.id } : {}), title: s.title, detail: s.detail, ...(s.flags ? { flags: s.flags } : {}),
  ...(s.use ? { nestedRoutine: s.use.name ?? db.routines.find((r) => r.id === s.use!.routineId)?.name ?? s.use.routineId } : {}),
  ...(s.script ? { script: s.script.run } : {}),
}));

/**
 * Model output -> RoutineSuggestion (kind decides; the model's own kind is a hint):
 * tailored = a known routineId + a draft with steps (name/whenToUse/guidelines default to the base's);
 * new = a named draft with steps when the id is unknown or the model said new; existing = a known routineId (also a
 * tailored one without a usable draft). Nothing usable -> 502. A known routine's own category is used (the UI opens the
 * tab that holds it). The reason is cut to one line.
 */
export function normalizeSuggestion(
  raw: RawSuggestion, ctx: { routines: Routine[]; projectIds: string[]; hadProject: boolean; suggestedBy: string; at: string },
): RoutineSuggestion {
  const picked = ctx.routines.find((r) => r.id === raw.routineId);
  const draft = raw.newRoutine;
  const steps = (draft?.steps ?? []).filter((s) => s.title?.trim()).map((s, i) => draftStep(s, i === 0));
  const name = oneLine(draft?.name ?? "");
  const kind: SuggestionKind | null =
    picked && raw.kind === "tailored" && steps.length ? "tailored"
    : name && steps.length && (!picked || raw.kind === "new") ? "new"
    : picked ? "existing" : null;
  if (!kind) throw new HttpError(502, "The suggester returned no usable routine. Try again.");
  const base = kind === "tailored" ? picked : undefined;
  return {
    kind,
    routineId: kind === "new" ? null : picked!.id,
    newRoutine: kind === "existing" ? null : {
      name: name || base!.name,
      whenToUse: oneLine(draft!.whenToUse ?? "") || (base?.whenToUse ?? ""),
      steps: base ? steps.map((s) => fromBase(s, base.steps.find((b) => oneLine(b.title) === s.title))) : steps,
      guidelines: (draft!.guidelines ?? "").trim() || (base?.guidelines ?? ""),
    },
    category: kind !== "new" ? picked!.category : toCategory(raw.category),
    reason: clip(oneLine(raw.reason ?? ""), 160),
    projectId: !ctx.hadProject && raw.projectId && ctx.projectIds.includes(raw.projectId) ? raw.projectId : null,
    suggestedBy: ctx.suggestedBy,
    at: ctx.at,
  };
}

/** The suggester's and the optimizer's line on parallel steps (docs/PARALLEL.md §4). */
const PARALLEL_LINE = "- parallel: true when the step can run at the same time as the step before it: independent work, e.g. iOS and Android builds " +
  "(steps with it form a group with the step before them; never on the first step). Keep a base's groups unless there is a reason to change them.";
/** The suggester's line on fleet steps, only where an integration is on for the task (integrationsOn; design §6). */
const fleetLine = (ons: readonly { name: string; manifest: { description: string } }[]) =>
  `- fleet: true for a step whose work should go to ${ons.map((i) => `${i.name} (${i.manifest.description})`).join(" or ")}: the ` +
  "coordinator sends it there or says why it stayed local. Else false.";
/** fleet: an integration is on for the task (integrationsOn); without one a step has no fleet field. */
const suggestStep = (fleet: boolean) => ({
  type: "object", additionalProperties: false, required: ["title", "detail", "askBeforeContinuing", "subAgent", "parallel", ...(fleet ? ["fleet"] : [])],
  properties: {
    title: { type: "string" }, detail: { type: "string" }, askBeforeContinuing: { type: "boolean" }, subAgent: { type: ["string", "null"] },
    parallel: { type: "boolean" }, ...(fleet ? { fleet: { type: "boolean" } } : {}),
  },
});
const suggestSchema = (fleet: boolean) => ({
  type: "object", additionalProperties: false, required: ["kind", "routineId", "newRoutine", "category", "reason", "projectId"],
  properties: {
    kind: { type: "string", enum: ["existing", "tailored", "new"] },
    routineId: { type: ["string", "null"] },
    newRoutine: { anyOf: [{ type: "null" }, { type: "object", additionalProperties: false, required: ["name", "whenToUse", "steps", "guidelines"],
      properties: { name: { type: "string" }, whenToUse: { type: "string" }, steps: { type: "array", items: suggestStep(fleet) }, guidelines: { type: "string" } } }] },
    category: { type: "string", enum: CATEGORIES },
    reason: { type: "string" },
    projectId: { type: ["string", "null"] },
  },
});

export async function suggestRoutine(taskId: string): Promise<RoutineSuggestion> {
  const t = getTask(taskId);
  const project = t.projectId ? getProject(t.projectId) : null;
  const ons = integrationsOn(t);
  const fleet = ons.length > 0;
  // Kind filter is a hard constraint (a Unity routine never fits a web project), not a ranking.
  const routines = db.routines.filter((r) => !r.archived && (!project || !r.projectKinds.length || r.projectKinds.includes(project.kind)));
  const shown = routines.map((r) => ({
    id: r.id, name: r.name, category: r.category, whenToUse: r.whenToUse, projectKinds: r.projectKinds, ...(r.tags.length ? { tags: r.tags } : {}),
    steps: shownSteps(r.steps, false),
    guidelines: r.guidelines, runs: r.stats.runs, done: r.stats.done,
  }));
  const prompt = [
    "You pick the routine for a software task in Dull, the owner's app that runs coding agents on their projects. A routine is a list of steps that a coding agent (the coordinator) follows in the project.",
    "Read every saved routine below, steps included. You are not limited to them; choose one of three kinds:",
    "- existing: a saved routine fits this task well as it is.",
    "- tailored: a saved routine is a good base, but this task needs different steps (add, remove, reorder or rewrite steps; adjust the guidelines). Keep the base's steps that still apply word for word, so the owner sees exactly what changed.",
    "- new: no saved routine is a good base; write one for this task.",
    "Prefer existing when it fits well; don't tailor for wording alone.",
    "Tags name the projects and specializations a routine or tool is tied to (none = general-purpose): prefer routines whose tags fit this task's project and work.",
    "Categories (groups): quick = one contained change or answer in one session (bug fixes, small features, polish); feature = multi-step builds with a plan, milestones and owner reviews (new apps too) - quick vs feature is about size; design = mocks and visual directions before any app code; research = investigate, compare or measure, nothing shipped (spikes, reports); release = builds, store uploads, store assets and App Review; content = marketing, outreach, copy and translations.",
    `Task title: ${t.title}`,
    `Task description: ${t.description || "(none)"}`,
    project ? `Project: ${project.name} (${project.kind}) - ${project.description}` : "Project: not chosen yet",
    `Routines: ${JSON.stringify(shown)}`,
    project ? "" : `Projects: ${JSON.stringify(db.projects.map((p) => ({ id: p.id, name: p.name, kind: p.kind, description: p.description })))}`,
    `Tools installed on ${LOCAL_NAME_LOWER} that agents can use: ${JSON.stringify(capsForProject(db.capabilities, project).map((c) => ({ name: c.name, description: c.description, ...(c.tags.length ? { tags: c.tags } : {}) })))}. A new routine may rely on them (e.g. store releases via these CLIs).`,
    "Return:",
    "- kind: existing, tailored or new.",
    "- routineId: the saved routine's id (existing, or the base you tailored); null for new.",
    "- newRoutine: null for existing. Tailored: the whole routine as this task should run it (name: the base's name, whenToUse, every step in order, guidelines: the base's, adjusted). New: name (short, kebab-case like the others), whenToUse (one sentence), 3-7 steps, guidelines (short markdown or \"\").",
    "- Each step: a short title and a one-sentence detail; askBeforeContinuing true where the coordinator should stop for the owner's review (keep the base's review gates); subAgent \"coder\", \"researcher\" or \"mechanic\" when a sub-agent should do the step, else null.",
    PARALLEL_LINE,
    fleet ? fleetLine(ons) : "",
    "- A step with nestedRoutine runs another saved routine, one with script runs a command. When tailoring, keep such a step's title word for word, so it keeps what it runs; you can't create them.",
    "- category: the saved routine's category (existing, tailored), or the category for the new one.",
    "- reason: one short line (at most 15 words) on why it fits THIS task (for tailored: what you changed).",
    "- projectId: when no project was chosen, the most likely project id from the list, else null.",
  ].filter(Boolean).join("\n");
  const raw = await oneShot<RawSuggestion>(prompt, suggestSchema(fleet), "suggest");
  const suggestion = normalizeSuggestion(raw, {
    routines, projectIds: db.projects.map((p) => p.id), hadProject: !!project, suggestedBy: db.settings.models.suggest.model, at: now(),
  });
  updateTask(taskId, (x) => { x.routineSuggestion = suggestion; });
  return suggestion;
}

// ---------- optimize ----------
function condenseLog(events: TaskEventEnvelope[], max = 60_000): string {
  const lines: string[] = [];
  const withdrawn = new Set(events.flatMap(({ event: e }) => (e.kind === "user_withdrawn" ? [e.seq] : [])));
  for (const { seq, event: e } of events) {
    switch (e.kind) {
      case "user": if (!withdrawn.has(seq)) lines.push(`USER: ${clip(e.text, 1500)}`); break;
      case "text": lines.push(`${e.parentToolUseId ? "SUBAGENT" : "AGENT"}: ${clip(e.text, 1500)}`); break;
      case "tool": lines.push(`TOOL ${e.name}: ${clip(e.summary, 200)}`); break;
      case "tool_result": if (e.isError) lines.push(`  -> ERROR: ${clip(e.preview, 300)}`); break;
      case "step": lines.push(`STEP ${e.stepId} -> ${e.status}${e.note ? ` (${e.note})` : ""}`); break;
      case "script": {
        const r = e.run;
        const why = r.outcome !== "ok" && r.output ? `: ${clip(oneLine(r.output), 300)}` : "";
        lines.push(`SCRIPT ${r.stepId} (by ${r.by}) -> ${r.outcome}${r.exitCode !== null ? ` exit ${r.exitCode}` : ""} in ${Math.round(r.durationMs / 1000)}s${why}`);
        break;
      }
      case "report": lines.push(`REPORT ${e.report.stepId} -> ${e.report.status}: ${e.report.bullets.join("; ")}${e.report.risks?.length ? ` | risks: ${e.report.risks.join("; ")}` : ""}`); break;
      case "suggestion": lines.push(`AGENT SUGGESTED ${e.suggestion.change}: ${e.suggestion.text} (why: ${e.suggestion.reason})`); break;
      case "request": lines.push(`ASKED USER [${e.request.kind}]: ${e.request.title} ${e.request.summary}`); break;
      case "request_resolved": lines.push(`USER ${e.decision}${e.note ? `: ${e.note}` : ""}`); break;
      case "result": lines.push(`TURN ENDED ${e.ok ? "ok" : "with error"} after ${e.turns} turns`); break;
      case "status": if (e.status === "stopped") lines.push(`STOPPED: ${e.detail ?? ""}`); break;
      case "error": lines.push(`ERROR: ${e.message}`); break;
    }
  }
  let text = lines.join("\n");
  if (text.length > max) text = text.slice(0, max * 0.3) + "\n…(middle of the log omitted)…\n" + text.slice(-max * 0.7);
  return text;
}

/**
 * An optimizer step -> a routine step: the schema has no flags, nested routines or scripts except `parallel`, so a kept step
 * keeps its base's (by id) and `parallel` comes from the model (normalizeSteps drops it on the first step). Pure.
 */
export function optimizedStep(s: { id: string; title: string; detail: string; parallel?: boolean }, b: RoutineStep | undefined): Partial<RoutineStep> {
  const { parallel: _, ...kept } = b?.flags ?? {};
  const flags = { ...kept, ...(s.parallel === true ? { parallel: true } : {}) };
  return { id: s.id, title: s.title, detail: s.detail, ...(Object.keys(flags).length ? { flags } : {}), use: b?.use, script: b?.script };
}

export async function optimizeRoutine(taskId: string): Promise<RoutineOptimization> {
  const t = getTask(taskId);
  if (!t.routine) throw badRequest("This task ran without a routine.");
  const events = readEvents(taskId);
  if (!events.length) throw badRequest("Nothing has run yet.");
  const r = t.routine;
  const open = t.suggestions.filter((s) => s.status === "open");
  // Improve the saved routine (not the task's one-off copy); the user's per-task edits are evidence, not the baseline.
  const saved = r.routineId ? db.routines.find((x) => x.id === r.routineId) : undefined;
  const base = saved ?? r;
  const shape = (x: typeof base) => JSON.stringify({ name: x.name, whenToUse: x.whenToUse, steps: shownSteps(x.steps, true), guidelines: x.guidelines });
  const prompt = [
    "You improve reusable routines: step-by-step procedures a coding agent follows. Below is a routine and a condensed log of one task that used it. Propose the next version of the routine so future tasks of the same kind go better.",
    "Rules:",
    "- Keep what worked. Change only what the run gives evidence for: steps skipped as irrelevant, work the agent had to do that no step covered, user corrections or denials, errors, questions the routine could have answered, and the agent's own suggestions.",
    "- Keep it general for its 'when to use'; nothing specific to this one task. If the user adjusted the routine for this task, carry an adjustment over only when it would help other tasks of this kind too.",
    "- Keep the existing step id for steps you keep or edit; use \"new\" as the id of added steps.",
    "- A step with nestedRoutine runs another saved routine, one with script runs a command: you may edit its title and detail, but keep it with its id (the app keeps what it runs). You can't create such steps.",
    PARALLEL_LINE,
    "- If nothing should change, return the routine unchanged and say so in summary with an empty changes list.",
    `Routine: ${shape(base)}`,
    saved && r.modified ? `For this task the user adjusted it to: ${shape(r)}` : "",
    `Task: ${t.title} - ${t.description || "(no description)"} | final status: ${t.status}`,
    `Step results: ${JSON.stringify(t.steps)}`,
    open.length ? `Agent suggestions: ${JSON.stringify(open.map((s) => ({ change: s.change, stepId: s.stepId, text: s.text, reason: s.reason })))}` : "",
    `Run log:\n${condenseLog(events)}`,
  ].filter(Boolean).join("\n");
  type OptStep = { id: string; title: string; detail: string; parallel?: boolean };
  const raw = await oneShot<{ summary: string; whenToUse: string; steps: OptStep[]; guidelines: string; changes: RoutineOptimization["changes"] }>(prompt, {
    type: "object", additionalProperties: false, required: ["summary", "whenToUse", "steps", "guidelines", "changes"],
    properties: {
      summary: { type: "string" }, whenToUse: { type: "string" }, guidelines: { type: "string" },
      steps: { type: "array", items: { type: "object", additionalProperties: false, required: ["id", "title", "detail", "parallel"],
        properties: { id: { type: "string" }, title: { type: "string" }, detail: { type: "string" }, parallel: { type: "boolean" } } } },
      changes: { type: "array", items: { type: "object", additionalProperties: false, required: ["kind", "text"],
        properties: { kind: { type: "string", enum: ["add", "remove", "edit", "reorder", "guideline"] }, text: { type: "string" } } } },
    },
  });
  const steps = raw.steps.map((s) => optimizedStep(s, base.steps.find((x) => x.id === s.id)));
  const opt: RoutineOptimization = { routineId: r.routineId, summary: raw.summary, whenToUse: raw.whenToUse, steps: normalizeSteps(steps, base.steps), guidelines: raw.guidelines, changes: raw.changes, at: now() };
  updateTask(taskId, (x) => { x.optimization = opt; });
  return opt;
}

// ---------- summarize from log (no interruption: a one-shot over the condensed log, settings.models.summary) ----------
const SUMMARY_SCHEMA = {
  type: "object", additionalProperties: false, required: ["bullets", "risks"],
  properties: { bullets: { type: "array", items: { type: "string" } }, risks: { type: "array", items: { type: "string" } } },
};

/** A MilestoneReport (source "log") for the task's current step from its event log. Leaves steps and ETA alone. */
export async function summarizeFromLog(taskId: string): Promise<MilestoneReport> {
  const t = getTask(taskId);
  const events = readEvents(taskId);
  if (!events.some((e) => e.event.kind !== "status")) throw badRequest("Nothing has run yet.");
  const prompt = [
    "You summarize a coding agent's progress for the task's owner, who reads it on a phone. Use only facts from the log below.",
    "Return bullets: 1-3 short bullets (at most 12 words each) on where the whole task stands: what is done, what is in progress, what comes next.",
    "Return risks: 0-2 short risks or blockers (errors, denials, open questions); an empty list when there are none.",
    `Task: ${t.title} - ${t.description || "(no description)"} | status: ${t.status}`,
    t.steps.length ? `Steps:\n${stepStateLines(t, false).join("\n")}` : "",
    `Run log (oldest first):\n${condenseLog(events, 30_000)}`,
  ].filter(Boolean).join("\n");
  const raw = await oneShot<{ bullets: string[]; risks: string[] }>(prompt, SUMMARY_SCHEMA, "summary");
  const fresh = getTask(taskId); // the run went on while the one-shot ran
  const { stepId, status } = currentStep(fresh);
  const report: MilestoneReport = {
    ...toReport({ stepId, status: "active", bullets: raw.bullets, risks: raw.risks, etaMinutes: null }, now()),
    status, etaAt: fresh.etaAt, source: "log",
  };
  recordReport(taskId, report);
  return report;
}

// ---------- zero-token probes ----------
const within = <T>(p: Promise<T>, ms: number, what: string) =>
  Promise.race([p, new Promise<never>((_, rej) => setTimeout(() => rej(new Error(`${what} timed out`)), ms).unref())]);

type Init = Awaited<ReturnType<Query["initializationResult"]>>;
type Env = Record<string, string | undefined>;
/** A Claude Code session that is never sent a message (no model call): `read` asks it what it needs, then it closes. `env`: the login it runs with (extensions.ts helperEnv by default). */
async function probe<T>(
  cwd: string, settingSources: ("user" | "project" | "local")[], read: (q: Query, init: Init) => Promise<T>, env: Env = helperEnv().env,
) {
  const input = inputQueue();
  const q = query({ prompt: input, options: { cwd, settingSources, persistSession: false, env } });
  try {
    return await read(q, await within(q.initializationResult(), 45_000, "Claude Code start"));
  } finally { input.close(); q.close(); }
}

/** MCP servers' status, waiting up to ~8s for pending ones. */
async function mcpStatus(q: Query) {
  let mcp: Awaited<ReturnType<Query["mcpServerStatus"]>> = [];
  const status = () => within(q.mcpServerStatus(), 5_000, "MCP status").catch(() => mcp);
  mcp = await status();
  for (let i = 0; i < 8 && mcp.some((s) => s.status === "pending"); i++) { await new Promise((r) => setTimeout(r, 1000)); mcp = await status(); }
  return mcp;
}

/**
 * The 5-hour window's wake-up call (wakeUp.ts): one tiny message on the cheapest model, about 800 input tokens (Claude
 * Code's own floor) and a one-word reply. Caching off, so nothing is written to the prompt cache. `env`: the login it
 * runs with; its rate_limit_events go to `rateLimit`.
 */
export async function wakeUpPing(env: Env, rateLimit: (info: SDKRateLimitInfo) => void): Promise<void> {
  let err = "";
  for await (const m of query({
    prompt: "hi",
    options: {
      model: "haiku", systemPrompt: "Reply with one word.", thinking: { type: "disabled" }, maxTurns: 1, title: "Wake-up",
      tools: [], settingSources: [], persistSession: false, cwd: DATA_DIR,
      env: { ...env, DISABLE_PROMPT_CACHING: "1" },
    },
  })) {
    if (m.type === "rate_limit_event") rateLimit(m.rate_limit_info);
    // an API error (expired login, 429, overloaded) comes as a "success" with is_error
    if (m.type === "result" && m.subtype === "success" && m.is_error) err = oneLine(m.result) || "API error";
    else if (m.type === "result" && m.subtype !== "success") err = m.errors.join("; ") || m.subtype;
  }
  if (err) throw new Error(err);
}

/** The plan's rate limits of the login `env` runs with, as /usage shows them (about 1s). The SDK marks this call experimental: its shape may change. */
export const planUsage = (env: Env): Promise<SDKControlGetUsageResponse> => process.env.DULL_E2E_USAGE_URL
  ? e2eUsage(process.env.DULL_E2E_USAGE_URL)
  : probe(DATA_DIR, [], (q) =>
    within(q.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors: true }), 30_000, "Plan usage"), env);

/**
 * e2e only (DULL_E2E_USAGE_URL: the fake model's settable usage answer). The CLI reads the meters from claude.ai's own
 * endpoint (not ANTHROPIC_BASE_URL) with the login's profile scope, which the suite's fake OAuth login has no stand-in for.
 */
async function e2eUsage(url: string): Promise<SDKControlGetUsageResponse> {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`e2e usage answer ${r.status}`);
  return (await r.json()) as SDKControlGetUsageResponse;
}

/** The model list and the server's login's plan: the probe runs on that login, as the only call that refreshes its plan (the wake-up needs it). */
export async function loadModels() {
  const init = await probe(DATA_DIR, [], async (_q, init) => init, baseEnv());
  db.models = init.models.map((m) => ({
    value: m.value, label: m.displayName, description: m.description,
    ...(m.supportsEffort && m.supportedEffortLevels?.length ? { efforts: m.supportedEffortLevels } : {}),
  }));
  broadcast("models", db.models);
  if (init.account?.subscriptionType) setUsage({ plan: init.account.subscriptionType });
}

export async function inspectProject(dir: string): Promise<ProjectInspection> {
  const p = path.resolve(dir).replace(/\\/g, "/");
  const exists = fs.existsSync(p) && fs.statSync(p).isDirectory();
  const base: ProjectInspection = { path: p, exists, suggestedName: path.basename(p), suggestedKind: exists ? guessKind(p) : "other", hasClaudeMd: false, skills: [], agents: [], mcpServers: [] };
  if (!exists) return base;
  base.hasClaudeMd = fs.existsSync(path.join(p, "CLAUDE.md")) || fs.existsSync(path.join(p, ".claude", "CLAUDE.md"));
  const { init, mcp } = await probe(p, ["user", "project", "local"], async (q, init) => ({ init, mcp: await mcpStatus(q) }));
  const builtinAgents = /^(general-purpose|Explore|Plan|statusline-setup|claude-code-guide|claude|deep-reviewer|web-fetch|fork)$/;
  base.skills = init.commands.map((c) => c.name);
  base.agents = init.agents.map((a) => a.name).filter((n) => !builtinAgents.test(n));
  base.mcpServers = mcp.map((s) => ({ name: s.name, status: s.status }));
  return base;
}


