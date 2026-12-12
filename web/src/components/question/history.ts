// A question request as the chat history shows it once it is over (run feed, threads): what was asked and what the
// owner sent, read-only. Older request_resolved rows carry only `note` (the answers comma-joined, or the reply).
import type { PendingRequest, Question, TaskEvent } from "@shared/types";
import { PICKS_MARK, firstLine, questionKind, splitRecommended } from "./model";

type Resolved = Extract<TaskEvent, { kind: "request_resolved" }>;

export type QuestionResolution = Pick<Resolved, "decision" | "note" | "answer" | "context"> & { at: string };

export const resolutionOf = (e: Resolved, at: string): QuestionResolution => ({
  at,
  decision: e.decision,
  note: e.note,
  answer: e.answer,
  context: e.context,
});

export interface AnswerRecord {
  q: Question;
  /** Picked option labels as sent (" (Recommended)" kept), in option order. */
  picked: string[];
  own: string;
  note: string;
  preview: { label: string; preview: string } | null;
  skipped: boolean;
}

export interface QuestionRecord {
  status: "answered" | "unanswered";
  askedAt: string;
  answeredAt?: string;
  context?: string;
  title: string;
  summary: string;
  questions: AnswerRecord[];
  /** Older rows with several questions: the answers comma-joined, shown once. */
  answers: string;
  reply: string;
}

function readAnswer(q: Question, text: string): { picked: string[]; own: string } {
  const labels = q.options.map((o) => o.label);
  if (!text || questionKind(q) !== "choice") return { picked: [], own: text };
  if (labels.includes(text)) return { picked: [text], own: "" };
  if (!q.multiSelect) return { picked: [], own: text };
  const picked: string[] = [];
  let rest = text;
  for (const label of labels) {
    if (rest === label) return { picked: [...picked, label], own: "" };
    if (!rest.startsWith(`${label}, `)) continue;
    picked.push(label);
    rest = rest.slice(label.length + 2);
  }
  return { picked, own: rest };
}

function previewOf(q: Question, picked: string[], preview: string | undefined) {
  if (!preview) return null;
  const label =
    q.options.find((o) => picked.includes(o.label) && o.preview === preview)?.label ?? picked[0] ?? "";
  return { label, preview };
}

const shown = (a: AnswerRecord) =>
  [...a.picked.map((l) => splitRecommended(l).text), a.own].filter(Boolean).join(", ");

const withoutPicks = (response: string) => {
  const i = response.lastIndexOf(PICKS_MARK);
  return (i >= 0 ? response.slice(0, i) : response).trim();
};

export function questionRecord(request: PendingRequest, resolution?: QuestionResolution): QuestionRecord {
  const qs = request.questions ?? [];
  const answered = resolution?.decision === "answered";
  const sent = resolution?.decision === "answered" ? resolution.answer : undefined;
  const legacyNote = answered && !sent ? (resolution.note ?? "") : "";
  const legacyReply = legacyNote.includes(PICKS_MARK);
  const legacy = legacyReply ? "" : legacyNote.trim();
  const questions = qs.map((q): AnswerRecord => {
    const text = sent ? (sent.answers[q.question] ?? "") : qs.length === 1 ? legacy : "";
    const { picked, own } = readAnswer(q, text);
    const annotation = sent?.annotations?.[q.question];
    const note = annotation?.notes ?? "";
    return {
      q,
      picked,
      own,
      note,
      preview: previewOf(q, picked, annotation?.preview),
      skipped: !!sent && !text && !note,
    };
  });
  const answers = qs.length === 1 ? "" : legacy;
  const context = request.context ?? resolution?.context;
  const reply = sent?.response ? withoutPicks(sent.response) : legacyReply ? withoutPicks(legacyNote) : "";
  const first = qs[0];
  const title =
    qs.length > 1
      ? `${qs.length} questions`
      : first
        ? first.header || firstLine(first.question)
        : request.title;
  const summary = answered
    ? questions.map(shown).filter(Boolean).join(", ") ||
      firstLine(reply) ||
      firstLine(answers) ||
      firstLine(questions.find((a) => a.note)?.note ?? "") ||
      "Answered"
    : "Not answered";
  return {
    status: answered ? "answered" : "unanswered",
    askedAt: request.createdAt,
    ...(answered ? { answeredAt: resolution.at } : {}),
    ...(context ? { context } : {}),
    title,
    summary,
    questions,
    answers,
    reply,
  };
}
