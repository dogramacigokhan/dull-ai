import type { CurrentText } from "./steps";

/**
 * The current step(s) in a line (build `text` with currentText()): "2a + 2b" in ink-3, the first one's title, then
 * "+1 more" for the other parallel members (docs/PARALLEL.md §5). `num` false = leave the numbers out. The caller's box
 * truncates it, so a second member never changes the layout.
 */
export function CurrentStepText({ text, num = true }: { text: CurrentText; num?: boolean }) {
  return (
    <>
      {num && text.num && <span className="num text-ink-3">{text.num} </span>}
      {text.title}
      {text.more > 0 && <span className="text-ink-3"> +{text.more} more</span>}
    </>
  );
}
