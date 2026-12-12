// Owner decisions shared between related tasks (owner, 2026-11-26; PRODUCT §35, d-0075). Tasks that share a PR or a branch
// (prs.ts relatedTasks) see each other's question cards: a new card lists the related tasks' open ones and those answered
// in the last 3 days (PendingRequest.related), and their open cards list it back. When the owner answers, every still-open
// related task's coordinator gets the decision as a server line, and the cards that list it show the answer; a declined or
// cancelled card drops out of them. Approvals and plans never. The glue never throws: nothing here may block the card or
// the owner's answer.
import type { PendingRequest, Question, QuestionAnswer, RelatedQuestion, Task, TaskEvent, TaskEventEnvelope } from "../../shared/types.ts";
import { taskRef } from "../../shared/taskRef.ts";
import { deliverToCoordinator } from "./agentMessages.ts";
import { relatedTasks } from "./prs.ts";
import { addEvent, db, readEventsWith, updateTask } from "./store.ts";
import { clip, now } from "./util.ts";

/** How long an answered card stays on related cards. */
export const RECENT_MS = 3 * 24 * 60 * 60_000;
/** The most related cards one card lists. */
export const MAX_RELATED = 5;

type Decision = Extract<TaskEvent, { kind: "request_resolved" }>["decision"];
const ENDED: readonly Task["status"][] = ["done", "failed", "stopped", "draft"];
const REQUEST_ROWS = '"kind":"request';

/** Started and not done, failed, stopped or a draft: its coordinator still gets decisions. */
export const stillOpen = (t: Pick<Task, "startedAt" | "status">) => !!t.startedAt && !ENDED.includes(t.status);

/** A question's first line, as related cards and the decision note show it. */
export const questionLine = (q: Pick<Question, "question">) => clip(q.question.trim().split("\n")[0].trim(), 200);

/**
 * The owner's answer to one question: the pick (with the picked option's description when `described` and the pick is
 * one option's label), then " · note: …" when they added one; undefined = skipped.
 */
export function pickText(q: Pick<Question, "question" | "options">, answer: QuestionAnswer, described = false): string | undefined {
  const pick = answer.answers[q.question];
  const description = described && pick ? (q.options ?? []).find((o) => o.label === pick)?.description : undefined;
  const note = answer.annotations?.[q.question]?.notes;
  return [pick && (description ? `${pick} (${description})` : pick), note && `note: ${note}`].filter(Boolean).join(" · ") || undefined;
}

/**
 * Question request `req` of task `taskId` as a related card's entry; with `answered`, each question's answer (pickText) or,
 * when the owner replied in their own words, only that reply.
 */
export function relatedEntry(
  taskId: string, req: Pick<PendingRequest, "id" | "createdAt" | "questions">, via: string[],
  answered?: { at: string; answer: QuestionAnswer },
): RelatedQuestion {
  const reply = answered?.answer.response;
  return {
    taskId,
    requestId: req.id,
    askedAt: req.createdAt,
    via,
    questions: (req.questions ?? []).map((q) => {
      const answer = answered && !reply ? pickText(q, answered.answer) : undefined;
      return { question: questionLine(q), ...(answer ? { answer: clip(answer, 1000) } : {}) };
    }),
    ...(answered ? { answeredAt: answered.at } : {}),
    ...(reply ? { reply: clip(reply, 2000) } : {}),
  };
}

/** Task `taskId`'s question cards answered in the last RECENT_MS before `nowMs`, from its log's request rows, as entries. */
export function answeredLately(taskId: string, rows: readonly TaskEventEnvelope[], via: string[], nowMs: number): RelatedQuestion[] {
  const asked = new Map<string, PendingRequest>();
  const out: RelatedQuestion[] = [];
  for (const { at, event: e } of rows) {
    if (e.kind === "request" && e.request.kind === "question") asked.set(e.request.id, e.request);
    else if (e.kind === "request_resolved" && e.decision === "answered" && e.answer && Date.parse(at) >= nowMs - RECENT_MS) {
      const req = asked.get(e.requestId);
      if (req) out.push(relatedEntry(taskId, req, via, { at, answer: e.answer }));
    }
  }
  return out;
}

/** The entries a card shows: the first one per request, the open ones first, then the newest (asked or answered); ≤ 5. */
export function pickRelated(entries: readonly RelatedQuestion[]): RelatedQuestion[] {
  const one = new Map<string, RelatedQuestion>();
  for (const e of entries) if (!one.has(e.requestId)) one.set(e.requestId, e);
  const when = (e: RelatedQuestion) => e.answeredAt ?? e.askedAt;
  return [...one.values()]
    .sort((a, b) => Number(!!a.answeredAt) - Number(!!b.answeredAt) || when(b).localeCompare(when(a)))
    .slice(0, MAX_RELATED);
}

/**
 * The server line a related task's coordinator gets when the owner answered question card `req` in task `from`, which
 * shares `via` with it. Starts "[Dull] The owner decided in d-NNNN" (the e2e fake model keys on it).
 */
export function decisionNote(
  from: Pick<Task, "num" | "title">, via: readonly string[], req: Pick<PendingRequest, "questions">, answer: QuestionAnswer,
): string {
  const ref = taskRef(from.num);
  const qs = req.questions ?? [];
  const lines = answer.response
    ? [...qs.map((q) => `- "${questionLine(q)}"`), `The owner's reply, in their own words: ${answer.response}`]
    : qs.map((q) => `- "${questionLine(q)}": ${pickText(q, answer, true) ?? "(no answer)"}`);
  return [
    `[Dull] The owner decided in ${ref} "${from.title}", which shares ${via.join(", ")} with your task:`,
    ...lines,
    "If it touches your work, follow it and don't ask the owner the same again. If your work needs a different call, " +
      `ask the owner and name this decision (${ref}). No reply needed.`,
  ].join("\n");
}

/**
 * A new question card `req` in task `taskId` (agent.ts canUseTool, before the card is saved): sets `req.related` to the
 * related tasks' open question cards and those answered lately (left out when none), and puts `req` on their open question
 * cards. Never throws.
 */
export function relatedForNewCard(taskId: string, req: PendingRequest): void {
  try {
    const nowMs = Date.now();
    const entries: RelatedQuestion[] = [];
    for (const { taskId: id, via } of relatedTasks(taskId)) {
      const t = db.tasks.find((x) => x.id === id);
      if (!t) continue;
      const open = t.pending.filter((p) => p.kind === "question" && p.id !== req.id);
      entries.push(...open.map((p) => relatedEntry(id, p, via)), ...answeredLately(id, readEventsWith(id, REQUEST_ROWS), via, nowMs));
      if (!open.length) continue;
      const mine = relatedEntry(taskId, req, via);
      updateTask(id, (x) => {
        for (const p of x.pending) if (p.kind === "question") p.related = pickRelated([mine, ...(p.related ?? [])]);
      });
    }
    const related = pickRelated(entries);
    if (related.length) req.related = related;
  } catch (e) {
    console.error(`Related question cards for ${taskId} failed: ${(e as Error)?.message ?? e}`);
  }
}

/**
 * The owner resolved question card `req` of task `taskId` (agent.ts clearPending, after its request_resolved row).
 * Answered: the cards that list it show the answer, every still-open related task's coordinator gets decisionNote, and
 * both logs get a system row. Any other decision drops it from those cards. Never throws.
 */
export function shareAnswer(taskId: string, req: PendingRequest, decision: Decision, answer?: QuestionAnswer): void {
  try {
    const answered = decision === "answered" && answer ? { at: now(), answer } : null;
    for (const t of db.tasks) {
      if (!t.pending.some((p) => p.related?.some((e) => e.requestId === req.id))) continue;
      updateTask(t.id, (x) => {
        for (const p of x.pending) {
          const was = p.related?.find((e) => e.requestId === req.id);
          if (!was) continue;
          const rest = p.related!.filter((e) => e !== was);
          const next = answered ? pickRelated([...rest, relatedEntry(taskId, req, was.via, answered)]) : rest;
          if (next.length) p.related = next;
          else delete p.related;
        }
      });
    }
    if (!answered) return;
    const from = db.tasks.find((x) => x.id === taskId);
    if (!from) return;
    const shared: string[] = [];
    for (const { taskId: id, via } of relatedTasks(taskId)) {
      const t = db.tasks.find((x) => x.id === id);
      if (!t || !stillOpen(t)) continue;
      try {
        deliverToCoordinator(id, decisionNote(from, via, req, answered.answer));
        addEvent(id, { kind: "system", text: `Owner decision from ${taskRef(from.num)} shared with this task's agent` });
        shared.push(taskRef(t.num));
      } catch (e) {
        console.error(`Sharing the owner's decision from ${taskId} with ${id} failed: ${(e as Error)?.message ?? e}`);
      }
    }
    if (shared.length) addEvent(taskId, { kind: "system", text: `Owner decision shared with ${shared.join(", ")}` });
  } catch (e) {
    console.error(`Sharing the owner's decision from ${taskId} failed: ${(e as Error)?.message ?? e}`);
  }
}
