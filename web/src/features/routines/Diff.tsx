import { cn } from "@/lib/utils";
import type { DiffLine } from "./model";

/** The mock's .diff: mono lines on a fill, + green / − red, "…" for folded unchanged runs. */
export function Diff({
  lines,
  label,
  wrap,
}: {
  lines: readonly (DiffLine | { kind: "gap" })[];
  label: string;
  /** Wrap long lines (guidelines) instead of scrolling sideways (steps). */
  wrap?: boolean;
}) {
  return (
    <div
      role="group"
      aria-label={label}
      className="overflow-x-auto rounded-sm bg-fill py-2 font-mono text-[12.5px] leading-[1.7] font-medium"
    >
      {lines.map((line, i) =>
        line.kind === "gap" ? (
          <span key={i} className="block px-3.5 text-ink-3">
            {"  "}…
          </span>
        ) : (
          <span
            key={i}
            className={cn(
              "block px-3.5 text-ink-2",
              wrap ? "pl-[29px] -indent-[15px] whitespace-pre-wrap" : "whitespace-pre",
              line.kind === "add" && "bg-[color-mix(in_oklab,var(--green)_13%,transparent)] text-green-ink",
              line.kind === "del" && "bg-[color-mix(in_oklab,var(--red)_11%,transparent)] text-red-ink",
            )}
          >
            <span aria-hidden className={cn(line.kind === "same" && "text-ink-3")}>
              {line.kind === "add" ? "+ " : line.kind === "del" ? "− " : "  "}
            </span>
            <span className="sr-only">
              {line.kind === "add" ? "added: " : line.kind === "del" ? "removed: " : ""}
            </span>
            {line.n !== undefined && `${line.n}  `}
            {line.text}
          </span>
        ),
      )}
    </div>
  );
}
