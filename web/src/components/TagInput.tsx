import { MAX_TAGS, normalizeTags } from "@shared/tags";
import { X } from "lucide-react";
import { useState, type KeyboardEvent } from "react";
import { cn } from "@/lib/utils";
import { Tag } from "./Tag";

/**
 * Tags in a field-toned box: chips with a remove button, then an inline input that adds on Enter, comma or blur
 * (normalized like the server stores them: "App Store" → "app-store"; duplicates dropped; at most MAX_TAGS).
 * Backspace in the empty input removes the last chip. Controlled: `onChange` gets the whole new list.
 */
export function TagInput({
  value,
  onChange,
  label,
  id,
  placeholder = "mygame, unity…",
  disabled,
}: {
  value: readonly string[];
  onChange: (tags: string[]) => void;
  /** Accessible name of the input, e.g. "Tags". */
  label: string;
  id?: string;
  placeholder?: string;
  disabled?: boolean;
}) {
  const [draft, setDraft] = useState("");
  const full = value.length >= MAX_TAGS;

  function commit(raw: string) {
    setDraft("");
    if (!raw.trim()) return;
    const next = normalizeTags([...value, ...raw.split(",")]);
    if (next.join() !== value.join()) onChange(next);
  }

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if ((e.key === "Enter" && draft.trim()) || e.key === ",") {
      e.preventDefault();
      commit(draft);
    } else if (e.key === "Backspace" && !draft && value.length) {
      e.preventDefault();
      onChange(value.slice(0, -1));
    }
  }

  return (
    <div
      className={cn(
        "flex min-h-11 w-full min-w-0 flex-wrap items-center gap-1.5 rounded-sm bg-fill px-2 py-[7px] transition-[background,box-shadow] duration-(--dur-1) hover:bg-fill-2",
        "focus-within:bg-transparent focus-within:shadow-[inset_0_0_0_1.5px_var(--accent),0_0_0_4px_var(--accent-soft)]",
        disabled && "pointer-events-none opacity-50",
      )}
    >
      {value.map((tag) => (
        <Tag key={tag} className="h-7 gap-0.5 pr-1 pl-2.5 text-[12.5px] font-medium">
          {tag}
          <button
            type="button"
            aria-label={`Remove ${tag}`}
            disabled={disabled}
            // Keep focus in the input: a blur would commit the draft with a value this click's list doesn't hold yet.
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => onChange(value.filter((t) => t !== tag))}
            className="grid size-5 place-items-center rounded-full text-ink-3 transition-colors duration-(--dur-1) [--icon:13px] hover:bg-fill-2 hover:text-ink"
          >
            <X aria-hidden />
          </button>
        </Tag>
      ))}
      <input
        id={id}
        aria-label={label}
        value={draft}
        disabled={disabled}
        onChange={(e) => (e.target.value.includes(",") ? commit(e.target.value) : setDraft(e.target.value))}
        onKeyDown={onKeyDown}
        onBlur={() => commit(draft)}
        placeholder={full ? `Max ${MAX_TAGS}` : value.length ? "Add" : placeholder}
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        enterKeyHint="done"
        className="h-7 min-w-[8ch] flex-1 bg-transparent px-1.5 text-body text-ink outline-none placeholder:text-ink-3"
      />
    </div>
  );
}
