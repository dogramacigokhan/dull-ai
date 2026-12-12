import type { SystemRange } from "@shared/types";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import {
  Bot,
  CircleAlert,
  Clock,
  Cpu,
  HardDrive,
  ListOrdered,
  MemoryStick,
  Microchip,
  Network,
  RotateCw,
  Server,
  type LucideIcon,
} from "lucide-react";
import { useMemo, type ReactNode } from "react";
import { AreaChartCard } from "@/components/charts/AreaChartCard";
import { Card } from "@/components/Card";
import { EmptyState } from "@/components/EmptyState";
import { projectBeside } from "@/components/labels";
import { Page, PageHeader } from "@/components/PageHeader";
import { ProjectName } from "@/components/ProjectName";
import { Segmented } from "@/components/Segmented";
import { StatusDot } from "@/components/StatusDot";
import { TaskTitle } from "@/components/TaskTitle";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { api, errorMessage } from "@/lib/api";
import { bytes, clock, dayClock, duration, rate } from "@/lib/format";
import { qk } from "@/lib/queryKeys";
import { useLiveStatus } from "@/lib/sse";
import { useAppState, useLocalName } from "@/lib/state";
import { oneOf, usePref } from "@/lib/usePref";
import { useNow } from "@/lib/useNow";
import { CoreHeatStrip } from "./CoreHeatStrip";
import { short, systemCharts } from "./model";
import { ProcessTable } from "./ProcessTable";

const RANGES = [
  { value: "10m", label: "10m" },
  { value: "1h", label: "1h" },
  { value: "24h", label: "24h" },
] as const satisfies readonly { value: SystemRange; label: string }[];
const isRange = oneOf(["10m", "1h", "24h"] as const);

/** The process list only comes with GET /api/system: refetch every 10s (24h points are 2 minutes apart). */
const REFRESH_MS: Record<SystemRange, number> = { "10m": 10_000, "1h": 10_000, "24h": 120_000 };

const pct = (v: number) => `${Math.round(v)}`;

/** /system — PC stats over 10m / 1h / 24h, uptime, server, agents, queue, processes by task. */
export function SystemPage() {
  const [range, setRange] = usePref<SystemRange>("system.range", "10m", isRange);
  const now = useNow(10_000);
  const live = useLiveStatus();
  const localName = useLocalName();
  const history = useQuery({
    queryKey: qk.system(range),
    queryFn: ({ signal }) => api.system(range, signal),
    staleTime: Infinity,
    refetchInterval: REFRESH_MS[range],
    placeholderData: keepPreviousData,
  });
  const app = useAppState((s) => ({ tasks: s.tasks, projects: s.projects, agents: s.agents })).data;
  const samples = history.data?.samples;
  const charts = useMemo(() => systemCharts(samples ?? []), [samples]);

  const header = (
    <PageHeader
      title="System"
      actions={<Segmented label="Time range" value={range} options={RANGES} onChange={setRange} />}
      meta={
        <>
          <span className="inline-flex items-center gap-1.5">
            <StatusDot status={live === "open" ? "done" : "failed"} />
            <b className="font-semibold text-ink">{localName}</b>
          </span>
          {samples?.at(-1) && <Fact icon={Cpu}>{samples.at(-1)!.cores.length} threads</Fact>}
          {samples?.at(-1) && <Fact icon={MemoryStick}>{bytes(samples.at(-1)!.memTotal)}</Fact>}
          {charts.hasGpu && samples?.at(-1)?.vramTotal !== undefined && (
            <Fact icon={Microchip}>GPU · {bytes(samples.at(-1)!.vramTotal!)} VRAM</Fact>
          )}
        </>
      }
    />
  );

  if (history.isPending) {
    return (
      <Page>
        {header}
        <Skeleton className="h-28 rounded-lg" />
        <div className="grid gap-4 lg:grid-cols-2">
          <Skeleton className="h-64 rounded-lg lg:col-span-2" />
          <Skeleton className="h-64 rounded-lg" />
          <Skeleton className="h-64 rounded-lg" />
        </div>
      </Page>
    );
  }
  if (history.isError && !history.data) {
    return (
      <Page>
        {header}
        <EmptyState
          icon={CircleAlert}
          tone="red"
          title="Couldn't load the system stats"
          action={
            <Button onClick={() => void history.refetch()}>
              <RotateCw aria-hidden />
              Retry
            </Button>
          }
        >
          {errorMessage(history.error)}
        </EmptyState>
      </Page>
    );
  }

  const { snapshot } = history.data;
  const last = samples?.at(-1);
  const uptimeS = last?.uptimeS ?? snapshot.uptimeS;
  const liveAgents = (app?.agents ?? []).filter(
    (a) => a.status === "working" || a.status === "needs-you" || a.status === "idle",
  );
  const queued = (app?.tasks ?? []).filter((t) => t.status === "queued");
  const firstQueued = queued.at(-1); // tasks are newest first: the last one waits longest
  const queuedProject = projectBeside(
    firstQueued,
    app?.projects.find((p) => p.id === firstQueued?.projectId),
  );
  const vram = last && last.vramUsed !== undefined && last.vramTotal ? last : null;

  return (
    <Page>
      {header}

      <Card className="grid grid-cols-2 gap-x-4 gap-y-5 lg:grid-cols-4 lg:gap-5 lg:p-5" aria-label="Status">
        <Kpi icon={Clock} label="Uptime" value={duration(uptimeS * 1000)}>
          since {dayClock(now.getTime() - uptimeS * 1000, now)}
        </Kpi>
        <Kpi
          icon={Server}
          label="Server"
          value={
            <span className="inline-flex items-center gap-2 font-sans tracking-[-0.025em]">
              <StatusDot status={live === "open" ? "done" : live === "down" ? "failed" : "queued"} />
              {live === "open" ? "Online" : live === "down" ? "Offline" : "Connecting"}
            </span>
          }
        >
          up {duration(snapshot.serverUptimeS * 1000)}
        </Kpi>
        <Kpi icon={Bot} label="Agents" value={snapshot.agents}>
          <span className="whitespace-nowrap">
            {liveAgents.filter((a) => a.role === "coordinator").length} coordinators ·
          </span>{" "}
          <span className="whitespace-nowrap">
            {liveAgents.filter((a) => a.role === "subagent").length} sub-agents
          </span>
        </Kpi>
        <Kpi icon={ListOrdered} label="Queue" value={snapshot.queue}>
          {firstQueued ? (
            <>
              <TaskTitle task={firstQueued} />
              {queuedProject && (
                <>
                  {" · "}
                  <ProjectName project={queuedProject} />
                </>
              )}
            </>
          ) : (
            "empty"
          )}
        </Kpi>
      </Card>

      <div className="grid gap-4 lg:grid-cols-2">
        <AreaChartCard
          className="lg:col-span-2"
          title="CPU"
          icon={Cpu}
          value={last ? <Unit value={pct(last.cpu)} unit="%" /> : "–"}
          sub={
            charts.cpuAvg !== null && charts.cpuPeak !== null
              ? `avg ${pct(charts.cpuAvg)}% · peak ${pct(charts.cpuPeak)}%`
              : undefined
          }
          data={charts.cpu}
          series={[{ key: "cpu", label: "CPU" }]}
          yFormat={pct}
          xFormat={clock}
        >
          {last && <CoreHeatStrip cores={last.cores} />}
        </AreaChartCard>

        <AreaChartCard
          title="Memory"
          icon={MemoryStick}
          value={
            last ? (
              <Unit value={short(last.memUsed / 1024 ** 3)} unit={`/ ${short(charts.memTotalGb)} GB`} />
            ) : (
              "–"
            )
          }
          sub={last ? `${pct((last.memUsed / last.memTotal) * 100)}% used` : undefined}
          data={charts.mem}
          series={[{ key: "used", label: "used GB" }]}
          yDomain={[0, Math.max(1, Math.ceil(charts.memTotalGb))]}
          yFormat={short}
        />

        {charts.hasGpu && (
          <AreaChartCard
            title="GPU"
            icon={Microchip}
            value={last?.gpu !== undefined ? <Unit value={pct(last.gpu)} unit="%" /> : "–"}
            sub={vram ? `VRAM ${bytes(vram.vramUsed!)} / ${bytes(vram.vramTotal!)}` : undefined}
            data={charts.gpu}
            series={[
              { key: "util", label: "util %" },
              { key: "vram", label: "VRAM %", color: 2 },
            ]}
            yFormat={pct}
          />
        )}

        <AreaChartCard
          title="Disk"
          icon={HardDrive}
          value={last ? <RateValue bps={last.diskRead + last.diskWrite} /> : "–"}
          sub={last ? `read ${rate(last.diskRead)} · write ${rate(last.diskWrite)}` : undefined}
          data={charts.disk}
          series={[
            { key: "read", label: `read ${charts.diskUnit.label}` },
            { key: "write", label: `write ${charts.diskUnit.label}`, color: 2 },
          ]}
          yDomain={[0, "auto"]}
          yFormat={short}
        />

        <AreaChartCard
          title="Network"
          icon={Network}
          value={last ? <RateValue bps={last.netDown} suffix=" ↓" /> : "–"}
          sub={last ? `up ${rate(last.netUp)}` : undefined}
          data={charts.net}
          series={[
            { key: "down", label: `down ${charts.netUnit.label}` },
            { key: "up", label: `up ${charts.netUnit.label}`, color: 2 },
          ]}
          yDomain={[0, "auto"]}
          yFormat={short}
        />
      </div>

      <section aria-labelledby="proc-h" className="flex min-w-0 flex-col gap-3">
        <div className="flex min-h-8 items-center justify-between gap-3">
          <h2 id="proc-h" className="text-lg font-[650] tracking-[-0.015em]">
            Processes
          </h2>
          <span className="text-sm text-ink-3">by task · every 10s</span>
        </div>
        {snapshot.processes.length === 0 ? (
          <Card>
            <EmptyState title="No process data yet">The list fills while this page is open.</EmptyState>
          </Card>
        ) : (
          <ProcessTable
            processes={snapshot.processes}
            tasks={app?.tasks ?? []}
            projects={app?.projects ?? []}
          />
        )}
      </section>
    </Page>
  );
}

function Fact({ icon: Icon, children }: { icon: LucideIcon; children: ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <Icon aria-hidden />
      {children}
    </span>
  );
}

/** The mock's .stat with an icon label (KPI strip). */
function Kpi({
  icon: Icon,
  label,
  value,
  children,
}: {
  icon: LucideIcon;
  label: string;
  value: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <span className="flex items-center gap-1.5 text-xs font-[550] text-ink-3 [--icon:14px]">
        <Icon aria-hidden />
        {label}
      </span>
      <span className="font-mono text-2xl leading-[1.15] font-semibold tracking-[-0.04em] tabular-nums">
        {value}
      </span>
      {children && <span className="truncate text-xs text-ink-3">{children}</span>}
    </div>
  );
}

function Unit({ value, unit }: { value: string; unit: string }) {
  return (
    <>
      {value}
      <small className="ml-0.5 text-[13px] font-medium tracking-normal text-ink-3">{unit}</small>
    </>
  );
}

function RateValue({ bps, suffix = "" }: { bps: number; suffix?: string }) {
  const [value = "0", unit = ""] = rate(bps).split(" ");
  return <Unit value={value} unit={`${unit}${suffix}`} />;
}
