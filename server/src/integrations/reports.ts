// Usage reports (owner, 2026-11-23): where an integration asks for them (manifest report.required, or improvements), each
// coordinator it is on for sends an end-of-task report with <prefix>_report: how it used the integration, what worked, what
// didn't, what could improve (the manifest's report.guide adds wording, e.g. tags). The server stores it on the task
// (Task.integrationReports) and, with `improvements`, messages the Dull agent, which folds the reports with <prefix>_draft
// + save_<prefix>_draft into two drafts (owner, 2026-11-24): Dull and communication items into the Dull draft (Dull's own
// project, auto-implemented), items for the integration itself into its draft (improvements.projectId, the owner reviews
// it before starting). Each is updated while the owner hasn't acted on it (never started, unedited, not deleted), else a
// new one is made, unless the Dull agent adopts a never-started draft it made by hand as the Dull draft.
import { createHash } from "node:crypto";
import { tool } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import type { IntegrationReport, Project, Task } from "../../../shared/types.ts";
import { db, draftTask, saveTask, taskIdOf, updateTask } from "../store.ts";
import { addCoordinatorTools, integrationsOn } from "../agent.ts";
import { coordinatorId } from "../agents.ts";
import { sendAgentMessage } from "../agentMessages.ts";
import { DULL_AGENT } from "../messages.ts";
import { TASK_STEP } from "../progress.ts";
import { isSelfProject } from "../seed.ts";
import { applyRoutine, DEFAULT_ROUTINE, routineForTask } from "../taskRoutine.ts";
import { clip, hhmm, now, oneLine } from "../util.ts";
import { wantsReport } from "./manifest.ts";
import { activeIntegrations, type Integration } from "./registry.ts";

const FIELD_MAX = 1500;
const MAX_LISTED = 10;

const reply = (text: string) => ({ content: [{ type: "text" as const, text }] });
const failed = (text: string) => ({ ...reply(text), isError: true });
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const wordRe = (name: string) => new RegExp(`\\b${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i");


// ---------- pure ----------
/** Fingerprint of a draft's owner-editable fields: a different one later = the owner edited it. */
export function draftPrint(t: Task): string {
  const fields = [
    t.title, t.description, t.projectId, t.folder, t.machineId ?? null, !!t.worktree, t.routine, t.model, t.effort, t.permissionMode,
    t.startAt ?? null, t.startAfter ?? null,
  ];
  return createHash("sha1").update(JSON.stringify(fields)).digest("hex");
}

export type DraftKind = "dull" | "integration";

/** The improvements draft of that integration and kind the Dull agent wrote last (latest writtenAt), or null. */
export function currentDraft(tasks: Task[], integration: string, kind: DraftKind = "dull"): Task | null {
  let best: Task | null = null;
  for (const t of tasks) {
    const d = t.integrationDraft;
    if (d?.integration === integration && d.kind === kind && (!best || d.writtenAt > best.integrationDraft!.writtenAt)) best = t;
  }
  return best;
}

/** The project the integration's own draft goes to (improvements.projectId: an id, else a name). */
export const toolProject = (projects: Project[], i: Pick<Integration, "manifest">) => {
  const want = i.manifest.improvements?.projectId?.trim();
  if (!want) return undefined;
  return projects.find((p) => p.id === want) ?? projects.find((p) => p.name.trim().toLowerCase() === want.toLowerCase());
};

const neverStarted = (t: Task) => t.status === "draft" && !t.sessionId && !t.startedAt;

/** The owner hasn't acted on it: still a draft, never started, and unedited since the Dull agent wrote it. */
export const updatable = (t: Task) => neverStarted(t) && draftPrint(t) === t.integrationDraft?.print;

/** Never-started drafts naming the integration without the marker and off its project: save_<prefix>_draft can adopt them. */
export const adoptableDrafts = (tasks: Task[], i: Pick<Integration, "name" | "manifest">) => {
  const projectId = toolProject(db.projects, i)?.id;
  return tasks.filter((t) => neverStarted(t) && !t.integrationDraft && wordRe(i.name).test(t.title) && (!projectId || t.projectId !== projectId));
};

/** Tasks whose report for the integration isn't in a draft yet, oldest report first; the newest MAX_LISTED. */
export const unfoldedReports = (tasks: Task[], integration: string) =>
  tasks.filter((t) => t.integrationReports?.[integration] && !t.integrationReports[integration].draftId)
    .sort((a, b) => a.integrationReports![integration].at.localeCompare(b.integrationReports![integration].at))
    .slice(-MAX_LISTED);

const jobsLine = (t: Task, i: Pick<Integration, "id" | "name">) => {
  const jobs = (t.fleet ?? []).filter((j) => j.integration === i.id);
  return jobs.length ? `Its ${i.name} jobs: ${jobs.map((j) => `${j.id} ${j.state}`).join(", ")}` : "";
};
const indent = (s: string, pad: string) => s.replace(/\n/g, `\n${pad}`);
const LABELS: [keyof IntegrationReport, string][] = [
  ["used", "Sent / kept local"], ["worked", "Worked"], ["didnt", "Friction"], ["improve", "Next time"],
];
export const reportLines = (r: IntegrationReport, pad: string) => LABELS.map(([k, label]) => `${pad}${label}: ${indent(String(r[k]), `${pad}  `)}`);
const sameReport = (a: IntegrationReport, b: IntegrationReport) => LABELS.every(([k]) => a[k] === b[k]);

// The rule's essentials also ride on the message and the tool, where the Dull agent acts on them.
const split = (i: Integration) => {
  const project = toolProject(db.projects, i)?.name ?? i.manifest.improvements?.projectId;
  return `Dull and communication items go into the Dull draft (description: Dull's own project, auto-implemented)` +
    (project ? `; items for ${i.name} itself into the ${i.name} draft (integrationDescription: on the ${project} project for the ` +
      "owner's review; it never starts by itself)." : `; items for ${i.name} itself stay in your thread for the owner.`);
};
const DRAFT_SHAPE = "Each draft: first Repeating (each gap in two or more tasks that its side can fix: a missing tool, unclear " +
  "instructions, a reason for keeping work local), then its items, each with the tasks that reported it and how often it came up; " +
  "the Dull draft ends with a short Keep list of what worked. Merge duplicates; drop one-off noise and what is already fixed. Leave " +
  "out a draft the reports add nothing new to; with neither, the reports are only marked read.";
const NO_REPLY = (i: Integration) => "Don't reply to the coordinator or message the owner per report. When the same gap shows up in two " +
  `or more tasks, put it under Repeating in its draft and tell the owner once in your thread. When the ${i.name} draft is created ` +
  "or changes, tell the owner in one line in your thread what it holds now.";
const guided = (text: string, guide: string) => (guide ? `${text}\n${guide}` : text);

// ---------- create or update the drafts ----------
export interface SavedDrafts {
  dull: { draft: Task; created: boolean; adopted: boolean } | null;
  integration: { draft: Task; created: boolean; changed: boolean } | null;
  marked: number;
}

/**
 * The Dull agent's save for one integration. With a description, the current Dull draft gets it while updatable, else a new
 * one does (Dull's own project). With `adopt` (a never-started draft other than the current one, not on the integration's
 * project), that draft becomes the Dull draft: its title stays, the description replaces its text when given. With an
 * integrationDescription, the current integration draft gets it while updatable, else a new one does on its project;
 * `changed` = created or a different text. Then the listed tasks' reports are marked with a written draft's id, the Dull
 * one first (without a draft change: the current Dull draft's, else "none" = read). Unknown ids and tasks without a report
 * are skipped. The Dull draft gets `routineId`, else keeps its routine, else gets the default one unless set to Auto;
 * the integration draft keeps its routine, else gets the default. Throws, changing nothing, when `adopt` names no task or
 * one that isn't a never-started draft or is on the integration's project, `routineId` no routine it can take, or an
 * integrationDescription has no project to go to.
 */
export function saveImprovementsDraft(i: Integration, a: {
  description?: string; integrationDescription?: string; taskIds: string[]; adopt?: string; routineId?: string;
}): SavedDrafts {
  const text = a.description?.trim();
  const ownText = a.integrationDescription?.trim();
  const current = currentDraft(db.tasks, i.id);
  const project = toolProject(db.projects, i);
  const adoptId = a.adopt?.trim();
  let toAdopt: Task | undefined;
  if (adoptId && adoptId !== current?.id) {
    toAdopt = db.tasks.find((t) => t.id === adoptId);
    if (!toAdopt) throw new Error(`No task ${adoptId}: nothing saved.`);
    if (!neverStarted(toAdopt)) throw new Error(`${adoptId} isn't a draft that never started, so it can't be adopted: nothing saved.`);
    if (project && toAdopt.projectId === project.id)
      throw new Error(`${adoptId} is on the ${project.name} project: only the Dull draft can be adopted. Nothing saved.`);
  }
  const selfId = db.projects.find(isSelfProject)?.id ?? null;
  let picked: ReturnType<typeof routineForTask> | undefined;
  if (a.routineId?.trim()) {
    try { picked = routineForTask(a.routineId, { projectId: toAdopt ? toAdopt.projectId : selfId }); }
    catch (e: any) { throw new Error(`${e?.message ?? e} Nothing saved.`); }
  }
  if (ownText && !project)
    throw new Error(`No project ${i.manifest.improvements?.projectId ?? "(improvements.projectId)"} for the ${i.name} draft: nothing saved.`);

  let dull: SavedDrafts["dull"] = null;
  const dullDraft = toAdopt ?? (text && current && updatable(current) ? current : null);
  if (dullDraft || text) {
    const draft = dullDraft ?? draftTask(`${i.name} improvements`, text!, selfId, null);
    if (text) draft.description = text;
    const routine = picked ?? (draft.routine || draft.autoRoutine ? undefined : defaultRoutine(draft));
    if (routine) applyRoutine(draft, routine);
    draft.integrationDraft = { integration: i.id, writtenAt: now(), print: draftPrint(draft), kind: "dull" };
    saveTask(draft);
    dull = { draft, created: !dullDraft, adopted: !!toAdopt };
  }

  let own: SavedDrafts["integration"] = null;
  if (ownText) {
    const cur = currentDraft(db.tasks, i.id, "integration");
    const kept = cur && updatable(cur) ? cur : null;
    const draft = kept ?? draftTask(`${i.name} system improvements`, ownText, project!.id, null);
    const changed = !kept || draft.description !== ownText;
    draft.description = ownText;
    const routine = draft.routine || draft.autoRoutine ? undefined : defaultRoutine(draft);
    if (routine) applyRoutine(draft, routine);
    draft.integrationDraft = { integration: i.id, writtenAt: now(), print: draftPrint(draft), kind: "integration" };
    saveTask(draft);
    own = { draft, created: !kept, changed };
  }

  const draftId = (dull?.draft ?? own?.draft ?? current)?.id ?? "none";
  let marked = 0;
  for (const id of new Set(a.taskIds.map((s) => s.trim()))) {
    if (!db.tasks.find((t) => t.id === id)?.integrationReports?.[i.id]) continue;
    updateTask(id, (t) => { t.integrationReports![i.id].draftId = draftId; });
    marked++;
  }
  return { dull, integration: own, marked };
}

/** The Dull agent's own change to a draft (its routine): an improvements draft it could update stays the one reports go into. */
export function ownDraftChange(t: Task, change: () => void) {
  const ours = !!t.integrationDraft && updatable(t);
  change();
  if (ours) { t.integrationDraft!.print = draftPrint(t); saveTask(t); }
}

const defaultRoutine = (t: Task) => {
  try { return routineForTask(DEFAULT_ROUTINE, t); } catch { return undefined; } // renamed or archived: no routine
};

// ---------- the coordinator's tool ----------
function reportText(i: Integration, t: Task, r: IntegrationReport): string {
  return [
    `${i.name} report from "${t.title}" (${t.id})`,
    ...reportLines(r, "- "),
    jobsLine(t, i),
    `\nFold it into the ${i.name} improvements drafts: ${i.prefix}_draft, then save_${i.prefix}_draft (leave out a draft it adds ` +
    `nothing new to). ${split(i)} ${guided(DRAFT_SHAPE, i.improvementsGuide)}`,
    NO_REPLY(i),
  ].filter(Boolean).join("\n");
}

export function reportTool(taskId: string, i: Integration) {
  const required = !!i.manifest.report?.required;
  return tool(`${i.prefix}_report`,
    guided(`Your end-of-task ${i.name} usage report for the owner: call it once, before your final report (stepId "${TASK_STEP}" ` +
    `done). This IS the ${i.name} usage report${i.manifest.improvements ? ": it reaches the Dull agent, which folds it into the owner's " +
      `improvements drafts, so don't also send it with message_agent` : ""}. Calling it again replaces your earlier report.` +
    (required ? " Without it the task can't finish or go to review." : ""), i.reportGuide),
    {
      used: z.string().describe(`Sent: each job, what went and what came back. Kept local: every piece that could have gone to ${i.name}, ` +
        "each with its reason and one category: packages | unpushed | secrets/local tool | quick iteration | runner refused | fleet " +
        "can't (say what) | other (say what). A minor task (a question, or one quick change) writes only 'minor task'."),
      worked: z.string().describe("What worked: concrete"),
      didnt: z.string().describe(`Friction: what made ${i.name} harder to use (a missing tool, unclear instructions, a failure or slow ` +
        "reply, a wrong repo or setting), or none"),
      improve: z.string().describe(`Next time: what would have let more go to ${i.name}, and how Dull, agent communication or ${i.name} ` +
        "could improve"),
    },
    async (a) => {
      const field = (s: string) => clip(s.trim(), FIELD_MAX);
      const r: IntegrationReport = { at: now(), used: field(a.used), worked: field(a.worked), didnt: field(a.didnt), improve: field(a.improve) };
      const prev = db.tasks.find((x) => x.id === taskId)?.integrationReports?.[i.id];
      if (prev && sameReport(prev, r)) return reply("Already sent; nothing changed.");
      const t = updateTask(taskId, (x) => {
        x.integrationReports = { ...x.integrationReports, [i.id]: r };
        if (x.integrationReportMissing) {
          delete x.integrationReportMissing[i.id];
          if (!Object.keys(x.integrationReportMissing).length) delete x.integrationReportMissing;
        }
      });
      if (!i.manifest.improvements) return reply("Report saved.");
      try {
        sendAgentMessage(coordinatorId(taskId), DULL_AGENT, reportText(i, t, r), false);
      } catch (e: any) {
        return reply(`Report saved, but the message to the Dull agent failed (${clip(oneLine(String(e?.message ?? e)), 200)}). ` +
          "It still sees the report when it next folds reports; don't send it again.");
      }
      return reply("Report saved and sent to the Dull agent, which folds it into the owner's improvements drafts.");
    },
    { alwaysLoad: true }); // never deferred: the rule asks every coordinator here to call it before its last report
}

// Coordinators of tasks an integration with reports is on for get its report tool (never Dull's own work).
addCoordinatorTools((taskId) => {
  const t = db.tasks.find((x) => x.id === taskId);
  return t ? integrationsOn(t).filter(wantsReport).map((i) => reportTool(taskId, i)) : [];
});

// ---------- the Dull agent's tools and rule ----------
/** What <prefix>_draft shows the Dull agent. */
export function draftText(i: Integration): string {
  const none = "none to update (none yet, or the owner started, edited or deleted the last one)";
  const current = currentDraft(db.tasks, i.id);
  const adoptable = adoptableDrafts(db.tasks, i).map((t) => `"${t.title}" (${t.id})`);
  const dull = current && updatable(current)
    ? `Dull draft "${current.title}" (${current.id}):\n${current.description}`
    : `Dull draft: ${none}, so saving description creates a new one.` +
      (adoptable.length ? `\nDrafts you could adopt (save_${i.prefix}_draft adopt): ${adoptable.join(", ")}` : "");
  const ownCurrent = currentDraft(db.tasks, i.id, "integration");
  const project = toolProject(db.projects, i);
  const own = !project
    ? `${i.name} draft: there is no project ${i.manifest.improvements?.projectId ?? "for it (improvements.projectId)"}, so integrationDescription can't be saved.`
    : ownCurrent && updatable(ownCurrent)
      ? `${i.name} draft "${ownCurrent.title}" (${ownCurrent.id}, ${project.name} project):\n${ownCurrent.description}`
      : `${i.name} draft: ${none}, so saving integrationDescription creates a new one on the ${project.name} project.`;
  const today = now().slice(0, 10);
  const reports = unfoldedReports(db.tasks, i.id).map((t) => {
    const r = t.integrationReports![i.id];
    const when = r.at.slice(0, 10) === today ? hhmm(r.at) : r.at.slice(0, 10);
    return [`- "${t.title}" (${t.id}) · ${when}`, ...reportLines(r, "  "), ...(jobsLine(t, i) ? [`  ${jobsLine(t, i)}`] : [])].join("\n");
  });
  return `${dull}\n\n${own}\n\n${reports.length ? `Reports not in a draft yet:\n${reports.join("\n")}` : "No reports waiting."}`;
}

export function draftTools(i: Integration) {
  return [
    tool(`${i.prefix}_draft`,
      `The ${i.name} improvements drafts save_${i.prefix}_draft would update now: the Dull draft (Dull's own project) and the ` +
      `${i.name} draft, each with id, title and full description, or none; then the reports not folded into a draft yet.`,
      {},
      async () => reply(draftText(i))),
    tool(`save_${i.prefix}_draft`,
      guided(`Save the ${i.name} improvements drafts and mark the reports they cover. ${split(i)} Each draft is updated while the ` +
      "owner hasn't touched it (never started, unedited), else a new one is created; adopt makes an existing never-started draft " +
      `the Dull draft instead. ${DRAFT_SHAPE}`, i.improvementsGuide),
      {
        description: z.string().optional().describe("The whole new Dull draft text (markdown): Dull and communication items. Omit " +
          "it when the reports add nothing new to it"),
        integrationDescription: z.string().optional().describe(`The whole new ${i.name} draft text (markdown): items for ${i.name} ` +
          "itself, saved on its project for the owner's review. Omit it when the reports add nothing new to it. When it is created " +
          "or changes, tell the owner in one line in your thread"),
        taskIds: z.array(z.string()).describe("The ids of the tasks whose reports this covers"),
        adopt: z.string().optional().describe(`Once: the id of a never-started draft you made yourself for these improvements (not ` +
          `one on the ${i.name} project). It becomes the Dull draft reports go into (its title stays; description replaces its ` +
          "text when given), instead of a second draft"),
        routineId: z.string().optional().describe(`The Dull draft's routine, a routine id from list_routines. Default: the draft's ` +
          `routine, else ${DEFAULT_ROUTINE}. On Dull's own project a draft with a routine starts by itself 5 minutes after its last ` +
          `change. The ${i.name} draft keeps its routine, else gets ${DEFAULT_ROUTINE}`),
      },
      async (a) => {
        let res: SavedDrafts;
        try {
          res = saveImprovementsDraft(i, {
            description: a.description, integrationDescription: a.integrationDescription, taskIds: a.taskIds.map(taskIdOf),
            adopt: a.adopt && taskIdOf(a.adopt), routineId: a.routineId,
          });
        } catch (e: any) {
          return failed(String(e?.message ?? e));
        }
        const { dull, integration: own, marked } = res;
        if (!dull && !own) return reply(`Marked ${plural(marked, "report")} as read; no draft change.`);
        const lines: string[] = [];
        if (dull) {
          const verb = dull.adopted ? "Adopted" : dull.created ? "Created" : "Updated";
          const routine = dull.draft.routine ? `routine ${dull.draft.routine.name}` : "no routine";
          lines.push(`${verb} the Dull draft "${dull.draft.title}" (${dull.draft.id}, ${routine}).`);
        }
        if (own) {
          const d = own.draft;
          lines.push(own.changed
            ? `${own.created ? "Created" : "Updated"} the ${i.name} draft "${d.title}" (${d.id}) for the owner's review: tell the ` +
              "owner in one line in your thread what it holds now."
            : `The ${i.name} draft (${d.id}) is unchanged.`);
        }
        lines.push(`${plural(marked, "report")} folded in.`);
        return reply(lines.join("\n"));
      }),
  ];
}

/** The integrations whose reports the Dull agent folds: on here, with `improvements`. */
export const foldingIntegrations = () => activeIntegrations().filter((i) => !!i.manifest.improvements);

/** The Dull agent's system prompt section for one integration with `improvements` (dullAgent.ts). */
export const dullRule = (i: Integration) => [
  `## ${i.name} reports`,
  `- Coordinators on this computer send a ${i.name} usage report when their task ends: what they sent to ${i.name}, what they kept ` +
  `local and why, friction, and what would let more go to ${i.name} next time (a minor task says only that). Each reaches you as a ` +
  `message. Fold it in: ${i.prefix}_draft (the drafts you can still update and the reports not in one yet), then save_${i.prefix}_draft ` +
  "with the whole new text of each draft it adds to and the task ids it covers. A report that comes as a plain message (older " +
  "sessions) counts the same: include its task id.",
  `- Two drafts. ${split(i)}`,
  `- If you already created a ${i.name} improvements draft yourself (${i.prefix}_draft lists it), pass its id as adopt once in ` +
  `save_${i.prefix}_draft: it becomes the Dull draft reports go into, instead of a second draft.`,
  "- The Dull draft is a task on Dull's own project that makes the Dull and communication improvements, concrete and short. It " +
  `carries a routine (routineId, else ${DEFAULT_ROUTINE}), so it starts by itself 5 minutes after its last change; clear_routine ` +
  "holds it, and your routine changes keep it the draft reports go into.",
  `- The ${i.name} draft is a task on its own project for improvements to ${i.name} itself. The owner reviews it before starting; it ` +
  "never starts by itself. When it is created or changes, tell the owner in one line in your thread what it holds now.",
  `- ${DRAFT_SHAPE}`,
  ...(i.improvementsGuide ? [i.improvementsGuide] : []),
  "- The server updates each draft only while the owner hasn't touched it (never started, unedited); otherwise it creates a new one.",
  "- Don't reply to the coordinator or message the owner per report. When the same gap (a missing tool, unclear instructions, a " +
  "limit, a reason for keeping work local) shows up in two or more tasks, put it at the top of its draft as Repeating and tell the " +
  "owner once in your thread.",
].join("\n");

/** The Dull agent's per-task digest lines about its usage reports (dullAgent.ts). */
export function reportDigest(t: Task): string[] {
  const folded = (draftId?: string) => (!draftId ? "not folded yet" : draftId === "none" ? "read, nothing added" : `folded into ${draftId}`);
  const name = (id: string) => activeIntegrations().find((i) => i.id === id)?.name ?? id;
  return [
    ...Object.entries(t.integrationReports ?? {}).map(([id, r]) =>
      `${name(id)} report (${hhmm(r.at)}): ${folded(r.draftId)} · used: ${clip(oneLine(r.used), 200)}`),
    ...Object.entries(t.integrationReportMissing ?? {}).map(([id, at]) =>
      `Ended without a ${name(id)} report (${hhmm(at)}), after being sent back once to file one.`),
  ];
}
