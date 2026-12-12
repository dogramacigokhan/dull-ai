import type { LucideIcon } from "lucide-react";
import { useId, type ReactNode } from "react";
import { Area, AreaChart, CartesianGrid, Tooltip, XAxis, YAxis } from "recharts";
import { clock } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Card } from "../Card";

export interface ChartPoint {
  /** Time (ms since epoch). */
  t: number;
  [series: string]: number;
}

export interface ChartSeries {
  key: string;
  label: string;
  /** --chart-1 (default) or --chart-2. */
  color?: 1 | 2;
}

/**
 * The mock's .chart card (System page): title + big current value, legend, gradient areas, dashed grid,
 * quiet mono axes. Pass memoized `data` (append immutably, keep a bounded window) and a fixed `yDomain`
 * for percentages so live charts don't jump.
 */
export function AreaChartCard({
  title,
  icon: Icon,
  value,
  sub,
  data,
  series,
  yDomain = [0, 100],
  yFormat = (v) => `${v}`,
  xFormat = clock,
  height = 160,
  className,
  children,
}: {
  title: ReactNode;
  icon?: LucideIcon;
  /** The big current value, e.g. "38%". */
  value: ReactNode;
  sub?: ReactNode;
  data: ChartPoint[];
  series: ChartSeries[];
  yDomain?: [number, number] | [number, "auto"];
  yFormat?: (value: number) => string;
  xFormat?: (ms: number) => string;
  height?: number;
  className?: string;
  /** Extra content under the chart (e.g. the System page's per-core strip). */
  children?: ReactNode;
}) {
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const color = (s: ChartSeries) => `var(--chart-${s.color ?? 1})`;
  return (
    <Card className={cn("flex flex-col gap-3", className)}>
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="flex items-center gap-2 text-[13px] font-[550] text-ink-2 [--icon:16px]">
            {Icon && <Icon aria-hidden />}
            {title}
          </span>
          <span className="font-mono text-[22px] leading-[1.2] font-semibold tracking-[-0.04em] tabular-nums">
            {value}
          </span>
          {sub && <span className="text-xs text-ink-3">{sub}</span>}
        </div>
        {series.length > 1 && (
          <div className="flex flex-none gap-3.5 pt-0.5 text-xs text-ink-3">
            {series.map((s) => (
              <span key={s.key} className="inline-flex items-center gap-1.5">
                <i className="h-[3px] w-2.5 rounded-[2px]" style={{ background: color(s) }} />
                {s.label}
              </span>
            ))}
          </div>
        )}
      </div>
      <AreaChart
        responsive
        data={data}
        margin={{ top: 6, right: 16, bottom: 0, left: 0 }}
        style={{ width: "100%", height }}
      >
        <defs>
          {series.map((s) => (
            <linearGradient key={s.key} id={`${id}-${s.key}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={color(s)} stopOpacity={0.2} />
              <stop offset="100%" stopColor={color(s)} stopOpacity={0.02} />
            </linearGradient>
          ))}
        </defs>
        <CartesianGrid vertical={false} stroke="var(--chart-grid)" strokeDasharray="3 3" />
        <XAxis
          dataKey="t"
          type="number"
          scale="time"
          domain={["dataMin", "dataMax"]}
          tickFormatter={xFormat}
          tickLine={false}
          axisLine={false}
          minTickGap={40}
          tick={{ fill: "var(--ink-3)", fontSize: 10.5, fontFamily: "var(--font-mono)" }}
        />
        <YAxis
          domain={yDomain}
          tickFormatter={yFormat}
          tickLine={false}
          axisLine={false}
          width={34}
          tick={{ fill: "var(--ink-3)", fontSize: 10.5, fontFamily: "var(--font-mono)" }}
        />
        <Tooltip
          cursor={{ stroke: "var(--ink-4)", strokeDasharray: "3 3" }}
          labelFormatter={(t) => xFormat(Number(t))}
          formatter={(v, name) => [yFormat(Number(v)), series.find((s) => s.key === name)?.label ?? name]}
          contentStyle={{
            background: "var(--pop)",
            border: 0,
            borderRadius: 10,
            boxShadow: "var(--shadow-lg)",
            fontFamily: "var(--font-mono)",
            fontSize: 12,
          }}
          labelStyle={{ color: "var(--ink-3)" }}
          itemStyle={{ color: "var(--ink)" }}
        />
        {series.map((s) => (
          <Area
            key={s.key}
            type="monotone"
            dataKey={s.key}
            name={s.key}
            stroke={color(s)}
            strokeWidth={1.75}
            fill={`url(#${id}-${s.key})`}
            isAnimationActive={false}
            dot={false}
          />
        ))}
      </AreaChart>
      {children}
    </Card>
  );
}
