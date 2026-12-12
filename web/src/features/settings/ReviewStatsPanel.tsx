import type { ReviewRun } from "@shared/types";
import { ChartColumn, TriangleAlert } from "lucide-react";
import { useState, type ReactNode } from "react";
import { EmptyState } from "@/components/EmptyState";
import { ResponsivePanel } from "@/components/ResponsivePanel";
import { StatusPill } from "@/components/StatusPill";
import { Tag } from "@/components/Tag";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { errorMessage } from "@/lib/api";
import { tokens } from "@/lib/context";
import { dayClock, duration, usd } from "@/lib/format";
import { usageModelName } from "@/lib/models";
import { useAppState } from "@/lib/state";
import { useNow } from "@/lib/useNow";
import { cn } from "@/lib/utils";
import { useReviewRuns } from "./api";
import { reviewStats, runCost, runTokens, type ReviewModelRow } from "./reviewStats";

const PAGE = 30;

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
/** 1.4, 2, 0.3 */
const decimal = (n: number) => String(Number(n.toFixed(1)));

/**
 * Settings → Routine review → Stats (owner, 2026-11-14): what the reviews of the last 30 days took and cost — KPI
 * tiles, usage by model, then every recorded run (newest first). Tokens count input + output + cache read + write.
 */
export function ReviewStatsPanel({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const runs = useReviewRuns(open);
  return (
    <ResponsivePanel
      open={open}
      onOpenChange={onOpenChange}
      title="Review stats"
      sub="Routine review · last 30 days"
      wide
    >
      {runs.isPending ? (
        <div className="flex flex-col gap-6">
          <div className="grid grid-cols-2 gap-2 lg:grid-cols-6">
            {[0, 1, 2, 3, 4].map((i) => (
              <Skeleton key={i} className={cn("h-[84px] rounded-md", i === 0 && "col-span-2")} />
            ))}
          </div>
          <Skeleton className="h-40 rounded-md" />
        </div>
      ) : runs.isError ? (
        <EmptyState
          icon={TriangleAlert}
          tone="red"
          title="Couldn't load review stats"
          action={<Button onClick={() => void runs.refetch()}>Retry</Button>}
        >
          {errorMessage(runs.error)}
        </EmptyState>
      ) : runs.data.length === 0 ? (
        <EmptyState icon={ChartColumn} title="No reviews recorded yet">
          Stats start with this version.
        </EmptyState>
      ) : (
        <Stats runs={runs.data} />
      )}
    </ResponsivePanel>
  );
}

function Stats({ runs }: { runs: readonly ReviewRun[] }) {
  const now = useNow(60_000);
  const models = useAppState((s) => s.models).data ?? [];
  const [shown, setShown] = useState(PAGE);
  const s = reviewStats(runs, now);

  return (
    <div className="flex flex-col gap-6">
      <div className="grid grid-cols-2 gap-2 lg:grid-cols-6">
        <Kpi
          className="col-span-2"
          label="Reviews"
          value={String(s.total)}
          sub={
            <>
              done <b className="num font-semibold text-ink-2">{s.done}</b> · skipped{" "}
              <b className="num font-semibold text-ink-2">{s.skipped}</b> · failed{" "}
              <b className={cn("num font-semibold", s.failed ? "text-red-ink" : "text-ink-2")}>{s.failed}</b>
              {s.running > 0 && (
                <>
                  {" "}
                  · running <b className="num font-semibold text-ink-2">{s.running}</b>
                </>
              )}
            </>
          }
        />
        <Kpi label="Avg time" value={s.avgMs === null ? "–" : duration(s.avgMs)} sub="per review" />
        <Kpi label="Avg tokens" value={s.avgTokens === null ? "–" : tokens(s.avgTokens)} sub="incl. cache" />
        <Kpi
          label="Cost"
          value={usd(s.costUsd)}
          sub={s.avgCostUsd === null ? "30 days" : `avg ${usd(s.avgCostUsd)}`}
        />
        <Kpi label="Changes" value={s.avgChanges === null ? "–" : decimal(s.avgChanges)} sub="per review" />
      </div>

      {s.byModel.length > 0 && (
        <Block title="By model">
          {s.byModel.map((row) => (
            <ModelRow key={row.key} row={row} name={usageModelName(row.model, models)} />
          ))}
        </Block>
      )}

      <Block title="Runs" count={runs.length} aside="tokens incl. cache">
        {runs.slice(0, shown).map((run) => (
          <RunRow key={run.id} run={run} now={now} />
        ))}
      </Block>
      {runs.length > shown && (
        <Button
          size="sm"
          variant="ghost"
          className="-mt-4 self-center"
          onClick={() => setShown((n) => n + PAGE)}
        >
          Show more
        </Button>
      )}
    </div>
  );
}

/** A KPI tile: label, a big number, one small line. */
function Kpi({
  label,
  value,
  sub,
  className,
}: {
  label: string;
  value: string;
  sub: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("flex min-w-0 flex-col gap-0.5 rounded-md bg-fill px-3 py-2.5", className)}>
      <span className="truncate text-xs font-[550] text-ink-3">{label}</span>
      <span className="truncate font-mono text-xl leading-[1.2] font-semibold tracking-[-0.04em] text-ink tabular-nums">
        {value}
      </span>
      <span className="truncate text-xs text-ink-3">{sub}</span>
    </div>
  );
}

/** A titled list on the fill tone (rows split by hairlines). */
function Block({
  title,
  count,
  aside,
  children,
}: {
  title: string;
  count?: number;
  aside?: string;
  children: ReactNode;
}) {
  return (
    <section className="flex min-w-0 flex-col gap-2">
      <h3 className="flex items-baseline gap-2 px-1 text-[13px] font-semibold text-ink-3">
        {title}
        {count !== undefined && <span className="num font-medium">{count}</span>}
        {aside && <span className="ml-auto truncate text-xs font-normal">{aside}</span>}
      </h3>
      <ul className="flex flex-col rounded-md bg-fill [&>*+*]:shadow-[inset_0_1px_0_var(--hairline)]">
        {children}
      </ul>
    </section>
  );
}

function ModelRow({ row, name }: { row: ReviewModelRow; name: string }) {
  return (
    <li className="flex min-w-0 flex-col gap-0.5 px-3.5 py-2.5">
      <span className="flex min-w-0 items-baseline gap-2 text-[14px]">
        <b className="truncate font-semibold">{name}</b>
        {row.effort && <span className="text-[13px] text-ink-3">· {row.effort}</span>}
        <span className="text-[13px] text-ink-3">· {plural(row.runs, "run", "runs")}</span>
        <span className="num ml-auto font-semibold">{usd(row.costUsd)}</span>
      </span>
      <span className="num text-xs text-ink-3">
        in {tokens(row.inputTokens)} · out {tokens(row.outputTokens)} · cache read{" "}
        {tokens(row.cacheReadTokens)} · cache write {tokens(row.cacheCreationTokens)}
      </span>
    </li>
  );
}

function RunRow({ run, now }: { run: ReviewRun; now: Date }) {
  const total = runTokens(run);
  const cost = runCost(run);
  const facts = [
    run.durationMs !== undefined && duration(run.durationMs),
    total !== null && `${tokens(total)} tokens`,
    run.changes !== undefined && plural(run.changes, "change", "changes"),
    run.routines > 0 && plural(run.routines, "routine", "routines"),
  ].filter(Boolean);
  return (
    <li className="flex min-w-0 flex-col gap-1 px-3.5 py-2.5">
      <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-[14px]">
        <b className="num font-[550]">{dayClock(run.at, now)}</b>
        <Tag>{run.asked ? "Now" : "Daily"}</Tag>
        {run.status === "skipped" && <StatusPill status="skipped">Nothing to review</StatusPill>}
        {run.status === "running" && <StatusPill status="running" />}
        {run.status === "failed" && <StatusPill status="failed" />}
        {cost !== null && <span className="num ml-auto font-semibold">{usd(cost)}</span>}
      </span>
      {facts.length > 0 && <span className="num truncate text-xs text-ink-3">{facts.join(" · ")}</span>}
      {run.status === "failed" && run.error && (
        <p title={run.error} className="line-clamp-2 text-xs break-words text-red-ink">
          {run.error}
        </p>
      )}
    </li>
  );
}
