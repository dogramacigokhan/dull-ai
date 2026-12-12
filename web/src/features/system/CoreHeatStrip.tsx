/**
 * The mock's .heat: one cell per CPU thread, tinted by its load (chart blue over the fill tone), with the
 * busiest thread named. Up to 16 cells per row.
 */
export function CoreHeatStrip({ cores }: { cores: number[] }) {
  if (cores.length === 0) return null;
  const peak = cores.reduce((best, v, i) => (v > (cores[best] ?? 0) ? i : best), 0);
  const min = Math.round(Math.min(...cores));
  const max = Math.round(Math.max(...cores));
  return (
    <div className="mt-2 flex flex-col gap-2">
      <div className="flex items-center justify-between gap-3">
        <span className="text-xs font-[550] text-ink-3">Per thread</span>
        <span className="text-xs text-ink-3">
          peak T{peak + 1} <span className="num text-ink-2">{max}%</span>
        </span>
      </div>
      <div
        role="img"
        aria-label={`Load per thread, ${min} to ${max} percent`}
        className="grid gap-[3px]"
        style={{ gridTemplateColumns: `repeat(${Math.min(16, cores.length)}, minmax(0, 1fr))` }}
      >
        {cores.map((v, i) => (
          <i
            key={i}
            title={`T${i + 1}: ${Math.round(v)}%`}
            className="h-[22px] rounded-[5px]"
            style={{
              background: `color-mix(in oklab, var(--chart-1) ${Math.round(Math.min(100, Math.max(0, v)))}%, var(--fill))`,
            }}
          />
        ))}
      </div>
    </div>
  );
}
