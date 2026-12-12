import { useId, useMemo } from "react";
import { Area, AreaChart, YAxis } from "recharts";
import type { Tone } from "../status";

/**
 * The mock's .spark: a tiny area line without axes (system tiles, sidebar). Live data → no animation.
 * `domain` fixes the y range (0–100 for percentages) so the line doesn't jump.
 */
export function Sparkline({
  values,
  tone,
  domain = [0, 100],
  height = 36,
  className,
}: {
  values: number[];
  /** Default: chart blue (--chart-1). */
  tone?: Tone;
  domain?: [number, number] | ["auto", "auto"];
  height?: number;
  className?: string;
}) {
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const data = useMemo(() => values.map((v, i) => ({ i, v })), [values]);
  const color = tone ? `var(--tone)` : "var(--chart-1)";
  return (
    <div data-tone={tone} className={className} style={{ height }}>
      <AreaChart
        responsive
        data={data}
        margin={{ top: 2, right: 0, bottom: 0, left: 0 }}
        style={{ width: "100%", height }}
      >
        <defs>
          <linearGradient id={`spark-${id}`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={color} stopOpacity={0.22} />
            <stop offset="100%" stopColor={color} stopOpacity={0.02} />
          </linearGradient>
        </defs>
        <YAxis hide domain={domain} />
        <Area
          type="monotone"
          dataKey="v"
          stroke={color}
          strokeWidth={1.75}
          fill={`url(#spark-${id})`}
          isAnimationActive={false}
          dot={false}
          activeDot={false}
        />
      </AreaChart>
    </div>
  );
}
