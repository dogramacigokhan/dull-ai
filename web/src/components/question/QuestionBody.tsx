import type { Question } from "@shared/types";
import { Check, Pencil, StickyNote } from "lucide-react";
import { useState, type MouseEvent } from "react";
import { cn } from "@/lib/utils";
import { Markdown } from "../Markdown";
import { MarkdownTextarea } from "../MarkdownTextarea";
import { Tag } from "../Tag";
import { Input } from "../ui/input";
import {
  answerDraft,
  firstLine,
  numberValue,
  pickOption,
  pickedPreview,
  questionKind,
  setNote,
  setText,
  splitRecommended,
  toggleOther,
  type QuestionDraft,
} from "./model";

const SMALL_TEXTAREA = "min-h-[68px]";

/**
 * One question, expanded: its full text (markdown, never cropped), the helper line, then by kind the options
 * (radio look for single-select, checkboxes for multi-select, each with its description) + "Other…" with a text box, a
 * text box, or a number field; then an optional note. `onPicked` = a single-select option without a preview was picked
 * by a tap/click (keyboard activation doesn't count, so focus isn't pulled away), for the form's auto-advance.
 */
export function QuestionBody({
  q,
  draft,
  onChange,
  onPicked,
  id,
}: {
  q: Question;
  draft: QuestionDraft;
  onChange: (next: QuestionDraft) => void;
  onPicked?: () => void;
  id?: string;
}) {
  const a = answerDraft(draft, q);
  const kind = questionKind(q);
  // focus a text box only when the owner just opened it (not when a restored draft mounts it: no keyboard on load)
  const [noteOpen, setNoteOpen] = useState(false);
  const [otherFocus, setOtherFocus] = useState(false);
  const preview = kind === "choice" ? pickedPreview(q, a) : null;
  const name = q.header || firstLine(q.question);

  const pick = (label: string, e: MouseEvent) => {
    const next = pickOption(draft, q, label);
    onChange(next);
    // stay on a pick with a preview: the owner picked it to see that preview
    const hasPreview = !!q.options.find((o) => o.label === label)?.preview;
    if (!q.multiSelect && e.detail > 0 && !hasPreview && answerDraft(next, q).picked.length > 0) onPicked?.();
  };

  return (
    <div id={id} className="flex min-w-0 flex-col gap-3 pb-4">
      <Markdown className="text-body leading-normal font-[500] text-ink">{q.question}</Markdown>
      {q.description && <Markdown className="-mt-1.5 text-sm text-ink-3">{q.description}</Markdown>}

      {kind === "choice" && (
        <div role="group" aria-label={name} className="flex min-w-0 flex-col gap-1.5">
          {q.multiSelect && <p className="text-xs text-ink-3">Pick any</p>}
          {q.options.map((o) => (
            <Option
              key={o.label}
              multi={q.multiSelect}
              checked={a.picked.includes(o.label)}
              label={o.label}
              description={o.description}
              onClick={(e) => pick(o.label, e)}
            />
          ))}
          <Option
            multi={q.multiSelect}
            checked={a.other}
            label="Other…"
            own
            onClick={() => {
              setOtherFocus(!a.other);
              onChange(toggleOther(draft, q));
            }}
          />
          {a.other && (
            <MarkdownTextarea
              autoFocus={otherFocus}
              aria-label={`Your answer: ${name}`}
              placeholder="Your answer"
              value={a.text}
              onChange={(e) => onChange(setText(draft, q, e.target.value))}
              className={SMALL_TEXTAREA}
            />
          )}
        </div>
      )}

      {preview && <Preview label={preview.label} preview={preview.preview} />}

      {kind === "text" && (
        <MarkdownTextarea
          aria-label={`Your answer: ${name}`}
          placeholder={q.placeholder || "Your answer"}
          value={a.text}
          onChange={(e) => onChange(setText(draft, q, e.target.value))}
          className={SMALL_TEXTAREA}
        />
      )}

      {kind === "number" && (
        <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1">
          <Input
            type="number"
            inputMode={q.min !== undefined && q.min >= 0 ? "decimal" : undefined}
            aria-label={name}
            min={q.min}
            max={q.max}
            step={q.step}
            placeholder={q.defaultValue !== undefined ? String(q.defaultValue) : q.placeholder}
            value={a.text}
            aria-invalid={a.text.trim() !== "" && numberValue(q, a) === null}
            onChange={(e) => onChange(setText(draft, q, e.target.value))}
            className="w-32"
          />
          {q.unit && <span className="text-sm text-ink-2">{q.unit}</span>}
          <span className="ml-auto text-xs text-ink-3">
            {[
              q.min !== undefined || q.max !== undefined ? `${q.min ?? "…"}–${q.max ?? "…"}` : "",
              q.defaultValue !== undefined && a.text.trim() === "" ? `default ${q.defaultValue}` : "",
            ]
              .filter(Boolean)
              .join(" · ")}
          </span>
        </div>
      )}

      {noteOpen || a.note !== "" ? (
        <label className="flex min-w-0 flex-col gap-1">
          <span className="inline-flex items-center gap-1.5 text-xs font-[600] text-ink-3 [--icon:13px]">
            <StickyNote aria-hidden />
            Note
          </span>
          <MarkdownTextarea
            autoFocus={noteOpen}
            placeholder="A note for the agent"
            value={a.note}
            onChange={(e) => onChange(setNote(draft, q, e.target.value))}
            className={SMALL_TEXTAREA}
          />
        </label>
      ) : (
        <button
          type="button"
          onClick={() => setNoteOpen(true)}
          className="hit-44 inline-flex min-h-8 items-center gap-1.5 self-start text-[13px] font-[550] text-ink-2 [--icon:15px] hover:text-ink"
        >
          <StickyNote aria-hidden />
          Add a note
        </button>
      )}
    </div>
  );
}

export function Preview({ label, preview }: { label: string; preview: string }) {
  return (
    <figure className="flex min-w-0 flex-col gap-1">
      <figcaption className="text-xs text-ink-3">
        Preview{label && ` · ${splitRecommended(label).text}`}
      </figcaption>
      {/* the agent's mockup / snippet, shown as text (never as HTML); wide lines scroll inside the block */}
      <pre className="max-h-64 overflow-auto rounded-sm bg-fill px-3 py-2.5 font-mono text-[12px] leading-normal whitespace-pre text-ink">
        {preview}
      </pre>
    </figure>
  );
}

/** An option row: indicator, label (+ Recommended), its description in full. Without `onClick` it is read-only. */
export function Option({
  multi,
  checked,
  label,
  description,
  own,
  onClick,
}: {
  multi: boolean;
  checked: boolean;
  label: string;
  description?: string;
  /** The "Other…" row. */
  own?: boolean;
  onClick?: (e: MouseEvent) => void;
}) {
  const { text, recommended } = splitRecommended(label);
  const shape = "flex min-h-11 w-full min-w-0 items-start gap-3 rounded-sm bg-fill px-3 py-[11px] text-left";
  const picked = "bg-accent-soft shadow-[inset_0_0_0_1.5px_var(--accent)]";
  const body = (
    <>
      <span
        aria-hidden
        className={cn(
          "mt-px grid size-[18px] flex-none place-items-center transition-[background,box-shadow] duration-(--dur-1) [--icon:13px]",
          multi ? "rounded-[5px]" : "rounded-full",
          !checked && "shadow-[inset_0_0_0_1.5px_var(--ink-3)]",
          checked && (multi ? "bg-accent text-on-accent" : "shadow-[inset_0_0_0_5px_var(--accent)]"),
        )}
      >
        {multi && checked && <Check className="[stroke-width:3]" />}
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span
          className={cn(
            "flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-[14px] leading-snug font-[550] text-ink [--icon:14px]",
            !onClick && !checked && "text-ink-3",
          )}
        >
          {own && <Pencil aria-hidden className="text-ink-3" />}
          <span className="min-w-0 break-words">{text}</span>
          {recommended && <Tag tone="accent">Recommended</Tag>}
        </span>
        {description && (
          <span className="text-[13px] leading-snug break-words text-ink-3">{description}</span>
        )}
      </span>
    </>
  );
  if (!onClick)
    return (
      <div className={cn(shape, checked && picked)}>
        {body}
        {checked && <span className="sr-only">(picked)</span>}
      </div>
    );
  return (
    <button
      type="button"
      {...(multi ? { role: "checkbox", "aria-checked": checked } : { "aria-pressed": checked })}
      onClick={onClick}
      className={cn(
        shape,
        "transition-[background,box-shadow] duration-(--dur-1) hover:bg-fill-2",
        checked && `${picked} hover:bg-accent-soft`,
      )}
    >
      {body}
    </button>
  );
}
