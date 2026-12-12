import type { Question, QuestionAnnotations, RespondBody } from "@shared/types";

// The question form's pure logic (no React): the owner's draft for one AskUserQuestion request, what each question's
// answer reads as, and the RespondBody built from it. How the CLI shows it to the agent (shared/types.ts RespondBody):
// each answered question becomes "Q"="A" (+ its preview and notes); a question without a key is skipped; a non-empty
// `response` replaces everything, so the picks are folded into it.

/** The owner's draft for one question (keyed by question text in QuestionDraft.answers). */
export interface AnswerDraft {
  /** Picked option labels, in pick order (choice). */
  picked: string[];
  /** "Other…" is chosen (choice). */
  other: boolean;
  /** The own text: Other's text (choice), the answer (text kind), the number as typed (number kind). */
  text: string;
  note: string;
}

export interface QuestionDraft {
  answers: Record<string, AnswerDraft>;
  /** The reply in the owner's own words for the whole request. */
  reply: string;
}

export type AnswerBody = Omit<Extract<RespondBody, { decision: "answer" }>, "requestId">;

export const EMPTY_DRAFT: QuestionDraft = { answers: {}, reply: "" };
const EMPTY_ANSWER: AnswerDraft = { picked: [], other: false, text: "", note: "" };

export const answerDraft = (draft: QuestionDraft, q: Question): AnswerDraft =>
  draft.answers[q.question] ?? EMPTY_ANSWER;

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

function isAnswerDraft(v: unknown): v is AnswerDraft {
  return (
    isRecord(v) &&
    Array.isArray(v.picked) &&
    v.picked.every((p) => typeof p === "string") &&
    typeof v.other === "boolean" &&
    typeof v.text === "string" &&
    typeof v.note === "string"
  );
}

/** A stored draft (localStorage is an untrusted boundary). */
export function isQuestionDraft(v: unknown): v is QuestionDraft {
  return (
    isRecord(v) &&
    typeof v.reply === "string" &&
    isRecord(v.answers) &&
    Object.values(v.answers).every(isAnswerDraft)
  );
}

/** Nothing typed or picked (a stored draft is then removed). */
export const isEmptyDraft = (draft: QuestionDraft) =>
  draft.reply.trim() === "" &&
  Object.values(draft.answers).every(
    (a) => a.picked.length === 0 && !a.other && a.text === "" && a.note === "",
  );

// ---------- edits (each returns a new draft) ----------

function patch(draft: QuestionDraft, q: Question, change: Partial<AnswerDraft>): QuestionDraft {
  return { ...draft, answers: { ...draft.answers, [q.question]: { ...answerDraft(draft, q), ...change } } };
}

/** Tap an option: single-select picks it (or clears it when tapped again), multi-select toggles it. */
export function pickOption(draft: QuestionDraft, q: Question, label: string): QuestionDraft {
  const a = answerDraft(draft, q);
  const on = a.picked.includes(label);
  if (q.multiSelect)
    return patch(draft, q, { picked: on ? a.picked.filter((l) => l !== label) : [...a.picked, label] });
  return patch(draft, q, { picked: on ? [] : [label], other: false });
}

/** Tap "Other…": single-select makes it the answer instead of a picked option, multi-select adds it to the picks. */
export function toggleOther(draft: QuestionDraft, q: Question): QuestionDraft {
  const a = answerDraft(draft, q);
  return patch(draft, q, q.multiSelect || a.other ? { other: !a.other } : { other: true, picked: [] });
}

export const setText = (draft: QuestionDraft, q: Question, text: string) => patch(draft, q, { text });
export const setNote = (draft: QuestionDraft, q: Question, note: string) => patch(draft, q, { note });
export const setReply = (draft: QuestionDraft, reply: string): QuestionDraft => ({ ...draft, reply });

// ---------- reading a question's answer ----------

const RECOMMENDED = /\s*\(recommended\)\s*$/i;

/** "Dark (Recommended)" → { text: "Dark", recommended: true }; the full label is what gets sent. */
export function splitRecommended(label: string): { text: string; recommended: boolean } {
  return RECOMMENDED.test(label)
    ? { text: label.replace(RECOMMENDED, ""), recommended: true }
    : { text: label, recommended: false };
}

export const firstLine = (text: string) => text.trim().split("\n")[0]?.trim() ?? "";

/** text / number, else choice (also for a kind this app doesn't know yet: its "Other…" still takes free text). */
export const questionKind = (q: Question) => (q.kind === "text" || q.kind === "number" ? q.kind : "choice");

/** A number question's value: the typed number, else its default; null = none or out of min..max. */
export function numberValue(q: Question, a: AnswerDraft): number | null {
  const typed = a.text.trim();
  const n = typed === "" ? q.defaultValue : Number(typed);
  if (n === undefined || !Number.isFinite(n)) return null;
  if ((q.min !== undefined && n < q.min) || (q.max !== undefined && n > q.max)) return null;
  return n;
}

/**
 * What the agent reads as this question's answer ("" = unanswered, so skipped). Multi-select picks come in option
 * order, then Other's text. `display` drops the " (Recommended)" suffixes for the app's own summary line.
 */
export function answerOf(q: Question, a: AnswerDraft, display = false): string {
  const kind = questionKind(q);
  if (kind === "text") return a.text.trim();
  if (kind === "number") {
    const n = numberValue(q, a);
    return n === null ? "" : q.unit ? `${n} ${q.unit}` : String(n);
  }
  const picked = q.options
    .map((o) => o.label)
    .filter((label) => a.picked.includes(label))
    .map((label) => (display ? splitRecommended(label).text : label));
  const own = a.other ? a.text.trim() : "";
  if (!q.multiSelect) return a.other ? own : (picked[0] ?? "");
  return [...picked, own].filter(Boolean).join(", ");
}

/** The picked option whose preview to show: the last one picked that has a preview. */
export function pickedPreview(q: Question, a: AnswerDraft): { label: string; preview: string } | null {
  for (const label of a.picked.toReversed()) {
    const preview = q.options.find((o) => o.label === label)?.preview;
    if (preview) return { label, preview };
  }
  return null;
}

/** The preview sent with the answer: only when exactly one picked option has one (it then belongs to that pick). */
function sentPreview(q: Question, a: AnswerDraft): string | undefined {
  const previews = a.picked.flatMap((label) => q.options.find((o) => o.label === label)?.preview ?? []);
  return previews.length === 1 ? previews[0] : undefined;
}

export const isAnswered = (q: Question, draft: QuestionDraft) => answerOf(q, answerDraft(draft, q)) !== "";

/** How many questions have an answer. */
export const answeredCount = (questions: readonly Question[], draft: QuestionDraft) =>
  questions.filter((q) => isAnswered(q, draft)).length;

/** The question to open: the first unanswered one at or after `from` (wrapping), else -1. */
export function nextUnanswered(questions: readonly Question[], draft: QuestionDraft, from = 0): number {
  for (let k = 0; k < questions.length; k++) {
    const i = (from + k) % questions.length;
    if (!isAnswered(questions[i]!, draft)) return i;
  }
  return -1;
}

// ---------- sending ----------

/** Something to send: an answer or a note on any question, or a reply. */
export function canSend(questions: readonly Question[], draft: QuestionDraft): boolean {
  if (draft.reply.trim() !== "") return true;
  return questions.some((q) => isAnswered(q, draft) || answerDraft(draft, q).note.trim() !== "");
}

export const PICKS_MARK = "\n\nMy picks so far: ";

/**
 * The answer body: `answers` for the answered questions only (the rest are skipped), `annotations` for notes and the
 * picked preview, and `response` when the owner replied in their own words, with the picks folded in (the CLI shows
 * the agent only the response then).
 */
export function buildAnswer(questions: readonly Question[], draft: QuestionDraft): AnswerBody {
  const answers: Record<string, string> = {};
  const annotations: QuestionAnnotations = {};
  const picks: string[] = [];
  for (const q of questions) {
    const a = answerDraft(draft, q);
    const answer = answerOf(q, a);
    const notes = a.note.trim();
    const preview = answer ? sentPreview(q, a) : undefined;
    if (answer) answers[q.question] = answer;
    if (notes || preview)
      annotations[q.question] = { ...(notes ? { notes } : {}), ...(preview ? { preview } : {}) };
    if (answer || notes)
      picks.push(
        `"${q.question}"=${answer ? `"${answer}"` : "(no answer)"}${notes ? ` (note: ${notes})` : ""}`,
      );
  }
  const reply = draft.reply.trim();
  return {
    decision: "answer",
    answers,
    ...(Object.keys(annotations).length > 0 ? { annotations } : {}),
    ...(reply ? { response: picks.length > 0 ? `${reply}${PICKS_MARK}${picks.join(", ")}` : reply } : {}),
  };
}

/** The Send button's label: "Send reply", "Send · 1 of 2", "Send". */
export function sendLabel(questions: readonly Question[], draft: QuestionDraft): string {
  if (draft.reply.trim() !== "") return "Send reply";
  return questions.length > 1 ? `Send · ${answeredCount(questions, draft)} of ${questions.length}` : "Send";
}
