import type { MachineBattery } from "@shared/types";
import { useId } from "react";
import { batteryLine } from "@/lib/machines";
import { cn } from "@/lib/utils";

type Reading = Pick<MachineBattery, "percent" | "state">;

// A 26 × 13 drawing like the macOS menu bar battery: a rounded outline, the terminal nub on the right, the charge as an
// inner bar (2.5..20.5 wide, a sliver at least). Charging draws a bolt, on power (charged / not charging) a plug, each
// knocked out of the body (a mask cuts a gap around it) so it reads at text size.
const FILL_MAX = 18;
const FILL_MIN = 1.5;
const BOLT = "M12.9 1.2 7.6 7.4h3.3l-.8 4.4 5.3-6.2h-3.3z";
const PLUG =
  "M7.2 3.7h2.3v1.4H7.2zM7.2 7.9h2.3v1.4H7.2zM10.7 2.4h1.4a1.4 1.4 0 0 1 1.4 1.4v5.4a1.4 1.4 0 0 1-1.4 1.4h-1.4a1.4 1.4 0 0 1-1.4-1.4V3.8a1.4 1.4 0 0 1 1.4-1.4zM13.5 5.8h2.3v1.4h-2.3z";

/** The bar's colour: green on power and charging / charged; on battery the text colour, amber at ≤ 20%, red at ≤ 10%. */
function fillOf(b: Reading): { fill: string; opacity?: number } {
  switch (b.state) {
    case "charging":
    case "charged":
      return { fill: "var(--green)" };
    case "ac":
      return { fill: "currentColor", opacity: 0.5 };
    case "discharging":
      return { fill: b.percent <= 10 ? "var(--red)" : b.percent <= 20 ? "var(--amber)" : "currentColor" };
  }
}

/** The drawing alone (decorative: the caller names it). */
function Glyph({ b }: { b: Reading }) {
  const mask = `battery-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const { fill, opacity } = fillOf(b);
  const glyph = b.state === "charging" ? BOLT : b.state === "discharging" ? null : PLUG;
  const width = Math.max(FILL_MIN, (FILL_MAX * Math.min(100, Math.max(0, b.percent))) / 100);
  return (
    <svg viewBox="0 0 26 13" className="h-[0.85em] w-[1.7em] flex-none overflow-visible" aria-hidden>
      {glyph && (
        <mask id={mask} maskUnits="userSpaceOnUse" x="0" y="0" width="26" height="13">
          <rect width="26" height="13" fill="white" />
          <path d={glyph} fill="black" stroke="black" strokeWidth="2.2" strokeLinejoin="round" />
        </mask>
      )}
      <g mask={glyph ? `url(#${mask})` : undefined}>
        <rect
          x="0.75"
          y="0.75"
          width="21.5"
          height="11.5"
          rx="3.25"
          fill="none"
          stroke="currentColor"
          strokeOpacity="0.4"
          strokeWidth="1.5"
        />
        <path d="M23.5 4.3a1.6 1.6 0 0 1 1.5 1.6v1.2a1.6 1.6 0 0 1-1.5 1.6z" fill="currentColor" fillOpacity="0.4" />
        <rect x="2.5" y="2.5" width={width} height="8" rx="1.6" fill={fill} fillOpacity={opacity} />
      </g>
      {glyph && <path d={glyph} fill="currentColor" />}
    </svg>
  );
}

/**
 * A paired machine's battery as a native-looking glyph sized to its text line (1.7em × 0.85em, colours from the text and
 * the theme's green / amber / red). `text`: "percent" adds "85%"; "line" writes the whole batteryLine next to it
 * (Settings). Not tappable (owner, 2026-11-19): the popover's time left was pmset's estimate, which is not reliable, and
 * the glyph + % already say the rest; inside links (the dashboard chip, the graph node) a tap follows the link.
 */
export function Battery({
  battery: b,
  text,
  className,
}: {
  battery: Reading;
  text?: "percent" | "line";
  className?: string;
}) {
  const line = batteryLine(b);
  return (
    <span
      role="img"
      aria-label={`Battery: ${line}`}
      className={cn("inline-flex flex-none items-center gap-1 whitespace-nowrap", className)}
    >
      <Glyph b={b} />
      {text === "percent" && <span className="num">{b.percent}%</span>}
      {text === "line" && <span className="num min-w-0 truncate">{line}</span>}
    </span>
  );
}
