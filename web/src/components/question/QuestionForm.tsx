import type { PendingRequest, Question, RelatedQuestion } from "@shared/types";
import { Check, ChevronDown, ChevronRight, MessageSquare, Send, X } from "lucide-react";
import { useId, type KeyboardEvent } from "react";
import { cn } from "@/lib/utils";
import { ClampedMarkdown } from "../ClampedMarkdown";
import { MarkdownTextarea } from "../MarkdownTextarea";
import { Tag } from "../Tag";
import { Button } from "../ui/button";
import {
  answerDraft,
  answerOf,
  answeredCount,
  canSend,
  firstLine,
  isAnswered,
  nextUnanswered,
  sendLabel,
  setReply,
  type QuestionDraft,
} from "./model";
import { QuestionBody } from "./QuestionBody";
import { RelatedQuestions } from "./RelatedQuestions";

/**
 * An AskUserQuestion request as a compact accordion: the coordinator's context (clamped), related tasks' questions
 * (RelatedQuestions), then one row per question
 * (status mark, header, first line → current answer); one question open at a time, a single-select tap opens the next
 * unanswered one. Then the reply in the owner's own words when it's open. Controlled: the host keeps the draft, the
 * open question and the reply toggle (QuestionRequest). Ctrl/Cmd+Enter anywhere in it sends.
 */
export function QuestionForm({
  request,
  related,
  draft,
  onChange,
  open,
  onOpen,
  replyOpen,
  focusReply,
  onCloseReply,
  onSend,
}: {
  request: PendingRequest;
  /** request.related without the entries whose card is gone (useLiveRelated). */
  related: readonly RelatedQuestion[];
  draft: QuestionDraft;
  onChange: (next: QuestionDraft) => void;
  /** Index of the open question (-1 = none). */
  open: number;
  onOpen: (index: number) => void;
  replyOpen: boolean;
  /** The owner just opened the reply: focus it. */
  focusReply: boolean;
  onCloseReply: () => void;
  onSend: () => void;
}) {
  const questions = request.questions ?? [];
  const id = useId();
  const many = questions.length > 1;

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      onSend();
    }
  };

  return (
    <div onKeyDown={onKeyDown} className="flex min-w-0 flex-col gap-3">
      {request.context && <ClampedMarkdown text={request.context} className="text-sm text-ink-2" />}
      {related.length > 0 && <RelatedQuestions related={related} />}
      {questions.length === 0 && <p className="text-body font-[550]">{request.title}</p>}

      {many ? (
        <ul className="flex min-w-0 flex-col">
          {questions.map((q, i) => {
            const expanded = open === i;
            return (
              <li key={i} className="min-w-0 border-t border-hairline first:border-t-0">
                <QuestionHead
                  q={q}
                  index={i}
                  draft={draft}
                  expanded={expanded}
                  controls={`${id}-q${i}`}
                  onClick={() => onOpen(expanded ? -1 : i)}
                />
                {expanded && (
                  <QuestionBody
                    id={`${id}-q${i}`}
                    q={q}
                    draft={draft}
                    onChange={onChange}
                    onPicked={() => {
                      const next = nextUnanswered(questions, draft, i + 1);
                      if (next !== -1 && next !== i) onOpen(next);
                    }}
                  />
                )}
              </li>
            );
          })}
        </ul>
      ) : (
        questions[0] && (
          <div className="flex min-w-0 flex-col gap-2">
            {questions[0].header && (
              <Tag tone="neutral" className="self-start">
                {questions[0].header}
              </Tag>
            )}
            <QuestionBody q={questions[0]} draft={draft} onChange={onChange} />
          </div>
        )
      )}

      {replyOpen && (
        <Reply
          questions={questions}
          draft={draft}
          onChange={onChange}
          focus={focusReply}
          onClose={questions.length > 0 ? onCloseReply : undefined}
        />
      )}
    </div>
  );
}

/** The current answer as one line: the picks / own text, or "Note" when only a note is written. */
function summaryOf(q: Question, draft: QuestionDraft): string {
  const a = answerDraft(draft, q);
  return answerOf(q, a, true) || (a.note.trim() ? "Note" : "");
}

/**
 * One question as a row: mark (number → green check once answered), header, first line, the answer on the right.
 * Expanded (the form's open question) it shows just the mark and the header: the full text follows below.
 * Without `controls` it is a plain row (the dashboard card's list, which opens the form).
 */
export function QuestionHead({
  q,
  index,
  draft,
  expanded = false,
  controls,
  wrap = false,
  onClick,
}: {
  q: Question;
  index: number;
  draft: QuestionDraft;
  expanded?: boolean;
  /** The id of the body it expands (accordion). */
  controls?: string;
  /** The first line wraps (up to 3 lines) instead of being cut to one. */
  wrap?: boolean;
  onClick: () => void;
}) {
  const answered = isAnswered(q, draft);
  const summary = summaryOf(q, draft);
  const Chevron = controls ? ChevronDown : ChevronRight;
  return (
    <button
      type="button"
      onClick={onClick}
      aria-expanded={controls ? expanded : undefined}
      aria-controls={controls && expanded ? controls : undefined}
      className={cn(
        "group flex min-h-11 w-full min-w-0 gap-2.5 text-left",
        wrap ? "items-start py-3" : "items-center py-1.5",
      )}
    >
      {answered ? (
        <span className="grid size-5 flex-none place-items-center rounded-full bg-green text-surface [--icon:13px]">
          <Check aria-hidden className="[stroke-width:3]" />
          <span className="sr-only">Answered</span>
        </span>
      ) : (
        <span className="num grid size-5 flex-none place-items-center rounded-full text-[11px] font-semibold text-ink-3 shadow-[inset_0_0_0_1.5px_var(--ink-4)]">
          {index + 1}
        </span>
      )}
      {q.header && <Tag tone="neutral">{q.header}</Tag>}
      {expanded ? (
        <span className="flex-1" />
      ) : (
        <>
          <span
            className={cn(
              "min-w-0 flex-1 text-sm text-ink-2 group-hover:text-ink",
              wrap ? "line-clamp-3 break-words" : "truncate",
            )}
          >
            {firstLine(q.question)}
          </span>
          {summary && (
            <span
              className={cn(
                "min-w-0 max-w-[45%] flex-none truncate text-sm font-[550]",
                answered ? "text-ink" : "text-ink-3",
              )}
            >
              {summary}
            </span>
          )}
        </>
      )}
      <Chevron
        aria-hidden
        className={cn(
          "text-ink-3 transition-transform duration-(--dur-1) [--icon:16px]",
          expanded && "rotate-180",
          wrap && "mt-0.5",
        )}
      />
    </button>
  );
}

/** The needs-you list: one row per question; a row opens the form at that question. */
export function QuestionRows({
  request,
  draft,
  onOpen,
  wrap,
}: {
  request: PendingRequest;
  draft: QuestionDraft;
  onOpen: (index: number) => void;
  wrap?: boolean;
}) {
  const questions = request.questions ?? [];
  if (questions.length === 0) return <p className="line-clamp-2 text-sm text-ink-2">{request.title}</p>;
  return (
    <ul className="-my-1.5 flex min-w-0 flex-col">
      {questions.map((q, i) => (
        <li key={i} className="min-w-0 border-t border-hairline first:border-t-0">
          <QuestionHead q={q} index={i} draft={draft} wrap={wrap} onClick={() => onOpen(i)} />
        </li>
      ))}
    </ul>
  );
}

/** The reply in the owner's own words for the whole request (sent as the response, picks folded in). */
function Reply({
  questions,
  draft,
  onChange,
  focus,
  onClose,
}: {
  questions: readonly Question[];
  draft: QuestionDraft;
  onChange: (next: QuestionDraft) => void;
  focus: boolean;
  /** Absent when the reply is the only way to answer (no questions). */
  onClose?: () => void;
}) {
  const id = useId();
  const picks = questions.filter((q) => isAnswered(q, draft) || answerDraft(draft, q).note.trim()).length;
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <div className="flex min-h-8 items-center justify-between gap-2">
        <label htmlFor={id} className="text-[13px] font-[650] text-ink-2">
          Your reply
        </label>
        {onClose && (
          <Button size="icon-sm" aria-label="Discard the reply" onClick={onClose}>
            <X aria-hidden />
          </Button>
        )}
      </div>
      <MarkdownTextarea
        id={id}
        autoFocus={focus}
        placeholder="Reply in your own words, e.g. none of these, explain first"
        value={draft.reply}
        onChange={(e) => onChange(setReply(draft, e.target.value))}
        className="min-h-[88px]"
      />
      {draft.reply.trim() !== "" && (
        <p className="text-xs text-ink-3">
          {picks > 0 ? "Sends just your reply, with your picks written into it" : "Sends just your reply"}
        </p>
      )}
    </div>
  );
}

/** "Reply in your own words" (while the reply is closed) and Send with its progress ("Send · 1 of 2"). */
export function QuestionFooter({
  questions,
  draft,
  replyOpen,
  onReply,
  busy,
  onSend,
}: {
  questions: readonly Question[];
  draft: QuestionDraft;
  replyOpen: boolean;
  onReply: () => void;
  busy: boolean;
  onSend: () => void;
}) {
  const partial = draft.reply.trim() === "" && answeredCount(questions, draft) < questions.length;
  return (
    <div className="flex w-full min-w-0 flex-wrap items-center gap-2">
      {!replyOpen && (
        <Button size="sm" variant="ghost" onClick={onReply}>
          <MessageSquare aria-hidden />
          <span>
            Reply<span className="max-[420px]:hidden"> in your own words</span>
          </span>
        </Button>
      )}
      <Button
        size="sm"
        variant="primary"
        className="ml-auto min-w-[112px]"
        disabled={!canSend(questions, draft) || busy}
        title={partial ? "Unanswered questions are skipped" : undefined}
        onClick={onSend}
      >
        <Send aria-hidden />
        {busy ? "Sending…" : sendLabel(questions, draft)}
      </Button>
    </div>
  );
}
