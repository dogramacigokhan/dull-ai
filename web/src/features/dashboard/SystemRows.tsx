import { machineWorking } from "@shared/folders";
import type { AgentInfo, Machine, MachineBattery, MachineSample, Task } from "@shared/types";
import { useQuery } from "@tanstack/react-query";
import {
  Cpu,
  HardDrive,
  Laptop,
  MemoryStick,
  Microchip,
  Monitor,
  Network,
  type LucideIcon,
} from "lucide-react";
import { useMemo, type CSSProperties } from "react";
import { Link } from "react-router";
import { Battery } from "@/components/Battery";
import { Sparkline } from "@/components/charts/Sparkline";
import { IconChip } from "@/components/IconChip";
import { StatusDot } from "@/components/StatusDot";
import { duration } from "@/lib/format";
import { LOCAL_ID, localName, machineBattery, machineStatus, pairedMachines } from "@/lib/machines";
import { recentSystemQuery, useAppState, useMachines } from "@/lib/state";
import { useNow } from "@/lib/useNow";
import { cn } from "@/lib/utils";
import { machineLoad, type MachineLoad } from "./model";
import { machineCells, pcCells, type MetricCell } from "./systemCells";

const NO_TASKS: Task[] = [];
const NO_AGENTS: AgentInfo[] = [];

const ICON: Record<MetricCell["key"], LucideIcon> = {
  cpu: Cpu,
  mem: MemoryStick,
  disk: HardDrive,
  net: Network,
  gpu: Microchip,
};

/** One surface per computer (mock .stat-tile tone, denser): header + cells in one row from 1280px, stacked below. */
const ROW =
  "flex min-w-0 flex-col gap-3 rounded-lg bg-surface px-4 py-3.5 shadow-md min-[1280px]:grid min-[1280px]:grid-cols-[184px_minmax(0,1fr)] min-[1280px]:items-center min-[1280px]:gap-0";

/**
 * The dashboard's System section: one compact row per computer (owner, 2026-11-15). This PC always (links to
 * /system); a paired machine (not revoked) as a full row while it works (shared/folders machineWorking: its runner sends
 * stats only then), else one thin status line (owner, 2026-11-15: an absent Mac looked missing).
 * A row: icon, name, uptime, that computer's agents; then CPU, memory, disk, network and (PC, when readable) GPU,
 * each with value, one sub-line and a 3-minute sparkline. Cells line up across rows (`--cols` = the PC's count).
 * Fed by the 10-minute history, which SSE "system" (every 2 s) and "machine_system" (every 5 s) extend.
 */
export function SystemRows() {
  const history = useQuery(recentSystemQuery).data;
  const machines = useMachines();
  const app = useAppState((s) => ({ tasks: s.tasks, agents: s.agents })).data;
  const tasks = app?.tasks ?? NO_TASKS;
  const agents = app?.agents ?? NO_AGENTS;
  const samples = history?.samples;
  const pc = useMemo(() => pcCells(samples ?? []), [samples]);
  const paired = pairedMachines(machines).filter((m) => m.status !== "revoked");
  return (
    <div className="flex flex-col gap-3" style={{ "--cols": pc.length } as CSSProperties}>
      <Link to="/system" className={cn(ROW, "transition-shadow duration-(--dur-2) hover:shadow-lg")}>
        <RowHead
          icon={Monitor}
          name={localName(machines)}
          uptimeS={samples?.at(-1)?.uptimeS ?? history?.snapshot.uptimeS}
          load={machineLoad(LOCAL_ID, tasks, agents)}
        />
        <Cells cells={pc} />
      </Link>
      {paired.map((m) =>
        machineWorking(m.id, tasks) ? (
          <MachineRow
            key={m.id}
            machine={m}
            samples={history?.machines?.[m.id]}
            load={machineLoad(m.id, tasks, agents)}
          />
        ) : (
          <IdleMachineRow key={m.id} machine={m} />
        ),
      )}
    </div>
  );
}

function MachineRow({
  machine,
  samples,
  load,
}: {
  machine: Machine;
  samples: MachineSample[] | undefined;
  load: MachineLoad;
}) {
  const cells = useMemo(() => (samples?.length ? machineCells(samples) : null), [samples]);
  return (
    <section aria-label={`${machine.name} system`} className={ROW}>
      <RowHead
        icon={Laptop}
        name={machine.name}
        uptimeS={samples?.at(-1)?.uptimeS}
        load={load}
        battery={machineBattery(machine)}
      />
      {cells ? (
        <Cells cells={cells} />
      ) : (
        <p className="text-[13px] text-ink-3">
          {/* runners older than 0.3.0 never send stats */}
          {machine.update !== "ok"
            ? `Update the runner on ${machine.name} to see its stats`
            : "Waiting for stats…"}
        </p>
      )}
    </section>
  );
}

/**
 * A paired machine with nothing running on it: one thin line (its runner collects no stats then), its battery at the
 * end while online (owner, 2026-11-18: idle too).
 */
function IdleMachineRow({ machine }: { machine: Machine }) {
  const now = useNow();
  const { label, tone } = machineStatus(machine, now);
  const battery = machineBattery(machine);
  const note =
    machine.update !== "ok"
      ? "update the runner for stats"
      : machine.status === "online"
        ? "idle"
        : null;
  return (
    <section
      aria-label={`${machine.name} system`}
      className="flex min-h-11 min-w-0 items-center gap-2.5 rounded-lg bg-surface px-4 py-2 shadow-sm"
    >
      <IconChip icon={Laptop} size="xs" />
      <b className="flex-none text-sm font-[650]">{machine.name}</b>
      <StatusDot tone={tone} live={false} className="flex-none" />
      <span className="line-clamp-2 min-w-0 text-xs text-ink-3">
        {label}
        {note && ` · ${note}`}
      </span>
      {battery && (
        <Battery battery={battery} text="percent" className="ml-auto text-xs font-medium text-ink-2" />
      )}
    </section>
  );
}

function RowHead({
  icon,
  name,
  uptimeS,
  load,
  battery,
}: {
  icon: LucideIcon;
  name: string;
  uptimeS: number | undefined;
  load: MachineLoad;
  /** A paired machine's battery while online (This PC: none). */
  battery?: MachineBattery | null;
}) {
  return (
    <span className="flex min-w-0 items-center gap-2.5">
      <IconChip icon={icon} size="sm" />
      <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-3 gap-y-0.5 min-[1280px]:flex-col min-[1280px]:gap-0.5">
        <span className="flex min-w-0 max-w-full items-baseline gap-2">
          <b className="truncate text-sm font-[650]">{name}</b>
          {uptimeS !== undefined && (
            <small className="text-xs whitespace-nowrap text-ink-3">
              up <span className="num">{duration(uptimeS * 1000)}</span>
            </small>
          )}
          {battery && (
            <Battery battery={battery} text="percent" className="self-center text-xs font-medium text-ink-2" />
          )}
        </span>
        <small className="max-w-full truncate text-xs text-ink-3">
          <Num n={load.agents} /> agent{load.agents === 1 ? "" : "s"} · <Num n={load.coordinators} /> coord ·{" "}
          <Num n={load.sub} /> sub
        </small>
      </span>
    </span>
  );
}

const Num = ({ n }: { n: number }) => <span className="num">{n}</span>;

/**
 * Three per row on phones; from 700px one row of `--cols` (so a machine's cells sit under the PC's), each cell
 * padded and split from the next by a hairline; from 1280px the first one also from the row's header.
 */
function Cells({ cells }: { cells: MetricCell[] }) {
  return (
    <span className="grid min-w-0 grid-cols-3 gap-x-3 gap-y-3 min-[700px]:grid-cols-[repeat(var(--cols),minmax(0,1fr))] min-[700px]:gap-x-0 min-[700px]:[&>*]:border-l min-[700px]:[&>*]:border-hairline min-[700px]:[&>*]:px-4 min-[700px]:[&>*:first-child]:border-l-0 min-[700px]:[&>*:first-child]:pl-0 min-[700px]:[&>*:last-child]:pr-0 min-[1280px]:[&>*:first-child]:border-l min-[1280px]:[&>*:first-child]:pl-4">
      {cells.map((c) => (
        <Cell key={c.key} cell={c} />
      ))}
    </span>
  );
}

/** Label, value, sub-line, sparkline: stacked below 1280px; from there label | sub over value | sparkline. */
function Cell({ cell }: { cell: MetricCell }) {
  const Icon = ICON[cell.key];
  const peak = cell.rate ? Math.max(1, ...cell.values) : 100;
  return (
    <span className="grid min-w-0 grid-cols-1 content-start [grid-template-areas:'label'_'value'_'sub'_'spark'] min-[1280px]:grid-cols-[auto_minmax(0,1fr)] min-[1280px]:gap-x-3 min-[1280px]:gap-y-1 min-[1280px]:[grid-template-areas:'label_sub'_'value_spark']">
      <span className="flex min-w-0 items-center gap-1 text-xs font-[550] text-ink-3 [grid-area:label] [--icon:13px]">
        <Icon aria-hidden className="flex-none" />
        <span className="truncate">{cell.label}</span>
      </span>
      <Value value={cell.value} unit={cell.unit} />
      <span
        title={cell.sub || undefined}
        className="truncate text-xs leading-4 text-ink-3 [grid-area:sub] min-[1280px]:self-center min-[1280px]:text-right"
      >
        {cell.sub || " "}
      </span>
      <Sparkline
        values={cell.values}
        domain={[0, peak]}
        height={20}
        className="mt-1 min-w-0 [grid-area:spark] min-[1280px]:mt-0 min-[1280px]:self-center"
      />
    </span>
  );
}

function Value({ value, unit }: { value: string; unit: string }) {
  return (
    <span className="font-mono text-[15px] leading-5 font-semibold tracking-[-0.03em] whitespace-nowrap tabular-nums [grid-area:value]">
      {value}
      {unit && value !== "–" && (
        <small className="ml-0.5 text-[11px] font-medium tracking-normal text-ink-3">{unit}</small>
      )}
    </span>
  );
}
