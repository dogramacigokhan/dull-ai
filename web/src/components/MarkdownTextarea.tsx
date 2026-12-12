import { useLayoutEffect, useRef, useState, type ComponentProps, type MouseEvent } from "react";
import { cn } from "@/lib/utils";
import { Markdown } from "./Markdown";
import { pointOffset, selectionOffsets } from "./markdownSource";
import { fieldControlClass } from "./ui/input";
import { Textarea } from "./ui/textarea";

type Range = { start: number; end: number; backward: boolean };
const caret = (at: number): Range => ({ start: at, end: at, backward: false });

function revealCaret(field: HTMLTextAreaElement, at: number) {
  if (field.scrollHeight <= field.clientHeight) return;
  const { value, selectionStart, selectionEnd, selectionDirection, clientHeight } = field;
  const height = field.style.height;
  field.style.height = `${field.offsetHeight}px`;
  field.value = value.slice(0, at);
  const caretBottom = field.scrollHeight;
  field.value = value;
  field.style.height = height;
  field.setSelectionRange(selectionStart, selectionEnd, selectionDirection);
  field.scrollTop = caretBottom <= clientHeight ? 0 : caretBottom - clientHeight / 2;
}

let tracking = false;
let pressed = false;
let onRelease: (() => void)[] = [];

function trackPresses(doc: Document) {
  if (tracking) return;
  tracking = true;
  const press = () => {
    pressed = true;
  };
  const release = () => {
    pressed = false;
    const run = onRelease;
    onRelease = [];
    for (const fn of run) setTimeout(fn);
  };
  doc.addEventListener("pointerdown", press, true);
  doc.addEventListener("pointerup", release, true);
  doc.addEventListener("pointercancel", release, true);
}

/** Runs `fn` after the click a blur may be part of: once any pointer press ends, then one tick later. */
function afterClick(fn: () => void) {
  if (pressed) onRelease.push(fn);
  else setTimeout(fn);
}

/**
 * A prose field that shows its markdown rendered while it is not focused (d-0043). The textarea stays mounted under
 * the preview (invisible, still focusable: labels, Tab, forms and screen readers keep working); a click on the preview
 * focuses it with the caret at the clicked spot in the source, a drag selection selects that range.
 */
export function MarkdownTextarea({
  value,
  className,
  onFocus,
  onBlur,
  ref,
  ...props
}: ComponentProps<typeof Textarea> & { value: string }) {
  const field = useRef<HTMLTextAreaElement | null>(null);
  const pending = useRef<Range | null>(null);
  const [focused, setFocused] = useState(false);
  const preview = !focused && value.trim() !== "";

  useLayoutEffect(() => {
    const range = pending.current;
    pending.current = null;
    if (!focused || !range || !field.current) return;
    field.current.setSelectionRange(range.start, range.end, range.backward ? "backward" : "forward");
    revealCaret(field.current, range.backward ? range.start : range.end);
  }, [focused]);

  const setRef = (el: HTMLTextAreaElement | null) => {
    field.current = el;
    if (typeof ref === "function") ref(el);
    else if (ref) ref.current = el;
  };

  const edit = (e: MouseEvent<HTMLDivElement>) => {
    const el = field.current;
    if (!el || props.disabled) return;
    const root = e.currentTarget;
    const doc = root.ownerDocument;
    const range =
      selectionOffsets(root, doc.getSelection(), value.length) ??
      caret(pointOffset(root, e.clientX, e.clientY, value.length));
    el.focus({ preventScroll: true });
    if (doc.activeElement !== el) return;
    pending.current = range;
    el.setSelectionRange(range.start, range.end, range.backward ? "backward" : "forward");
  };

  return (
    <div className="relative min-w-0">
      <Textarea
        {...props}
        ref={setRef}
        value={value}
        className={cn(
          className,
          preview && "pointer-events-none absolute inset-0 h-full resize-none opacity-0",
        )}
        onFocus={(e) => {
          trackPresses(e.currentTarget.ownerDocument);
          setFocused(true);
          onFocus?.(e);
        }}
        onBlur={(e) => {
          const el = e.currentTarget;
          afterClick(() => {
            if (el.ownerDocument.activeElement !== el) setFocused(false);
          });
          onBlur?.(e);
        }}
      />
      {preview && (
        <div
          aria-hidden
          tabIndex={-1}
          aria-invalid={props["aria-invalid"]}
          onClick={edit}
          className={cn(
            fieldControlClass,
            "relative min-h-[88px] max-h-[calc(var(--vvh,100dvh)*0.45)] overflow-y-auto",
            props.disabled ? "cursor-not-allowed opacity-50" : "cursor-text",
            className,
          )}
        >
          <Markdown preview>{value}</Markdown>
        </div>
      )}
    </div>
  );
}
