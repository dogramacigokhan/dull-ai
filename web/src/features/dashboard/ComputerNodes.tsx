import type { Machine } from "@shared/types";
import { useQuery } from "@tanstack/react-query";
import { Handle, Position, type Node, type NodeProps } from "@xyflow/react";
import { Laptop, Monitor } from "lucide-react";
import { Link } from "react-router";
import { Battery } from "@/components/Battery";
import { IconChip } from "@/components/IconChip";
import { ProgressRing } from "@/components/ProgressRing";
import { StatusDot } from "@/components/StatusDot";
import type { Tone } from "@/components/status";
import { duration } from "@/lib/format";
import { LOCAL_ID, machineBattery, machineBlock, machineById, machineStatus } from "@/lib/machines";
import { useLiveStatus } from "@/lib/sse";
import { recentSystemQuery, useAppState, useLocalName, useMachines, useSystemLatest } from "@/lib/state";
import { useNow } from "@/lib/useNow";
import { cn } from "@/lib/utils";
import { LINK, NODE } from "./GraphNodes";
import { machineLoad, type MachineLoad } from "./model";

// The LiveGraph's computers column: this PC's hub and a node per paired machine stacked under it (model.layoutGraph).
// Both read their own live data, so SSE ticks don't rebuild the canvas's nodes. Same box: 200 × HUB_H (186).

export type HubFlowNode = Node<Record<string, never>, "hub">;
export type MachineFlowNode = Node<{ machineId: string }, "machine">;

const BOX = "flex min-h-[186px] w-[200px] flex-col gap-3 rounded-xl p-4";

/** A paired machine sends a sample every 5 s while it works: older than this, its rings give way to a note. */
const FRESH_MS = 20_000;

const handle = (id: "top" | "right" | "bottom", type: "source" | "target", position: Position) => (
  <Handle id={id} type={type} position={position} isConnectable={false} />
);

/** This PC: CPU and RAM rings, its agents (with the Dull agent) and queue, uptime. Links to /system. */
export function HubNode(_: NodeProps<HubFlowNode>) {
  const sample = useSystemLatest();
  const online = useLiveStatus() === "open";
  const load = useAppState((s) => machineLoad(LOCAL_ID, s.tasks, s.agents)).data;
  const name = useLocalName();
  return (
    <Link to="/system" className={cn(NODE, LINK, BOX)} aria-label={`${name}: system details`}>
      <span className="flex items-center gap-2.5 font-[650]">
        <IconChip icon={Monitor} size="sm" />
        {name}
        <StatusDot
          status={online ? "running" : "stopped"}
          className="ml-auto"
          title={online ? "Server online" : "Offline"}
        />
      </span>
      <span className="flex gap-3.5">
        <HubRing label="CPU %" value={sample ? sample.cpu / 100 : null} />
        <HubRing label="RAM %" value={sample ? sample.memUsed / sample.memTotal : null} />
      </span>
      <LoadLine load={load} uptimeS={sample?.uptimeS} />
      {handle("right", "source", Position.Right)}
      {handle("bottom", "source", Position.Bottom)}
    </Link>
  );
}

/**
 * A paired machine (the PC drives it): name, battery (while online, idle too; hover: the line) + status dot, CPU / RAM rings from its latest sample while it works and
 * the sample is fresh, else one line (idle, offline since, revoked, update needed, waiting for stats); its agents
 * and queue; uptime from the sample. Links to Settings › Machines.
 */
export function MachineNode({ data }: NodeProps<MachineFlowNode>) {
  const { machineId } = data;
  const machine = machineById(machineId, useMachines());
  const now = useNow(5_000);
  const load = useAppState((s) => machineLoad(machineId, s.tasks, s.agents)).data;
  const samples = useQuery({ ...recentSystemQuery, select: (h) => h.machines?.[machineId] }).data;
  const last = samples?.at(-1);
  const fresh =
    load?.working && last && now.getTime() - Date.parse(last.at) <= FRESH_MS && !machineBlock(machine)
      ? last
      : null;
  const status = machineStatus(machine, now);
  const update = machine.update === "needed";
  const note = fresh ? null : machineNote(machine, load?.working ?? false, Boolean(samples?.length), now);
  const battery = machineBattery(machine);
  return (
    <Link
      to="/settings#g-machines"
      className={cn(NODE, LINK, BOX)}
      aria-label={`${machine.name}: machine settings`}
    >
      <span className="flex min-w-0 items-center gap-2.5 font-[650]">
        <IconChip icon={Laptop} size="sm" />
        <span className="min-w-0 truncate">{machine.name}</span>
        {battery && (
          <Battery battery={battery} text="percent" className="ml-auto text-xs font-medium text-ink-2" />
        )}
        <StatusDot
          tone={update && machine.status === "online" ? "amber" : status.tone}
          live={false}
          className={battery ? undefined : "ml-auto"}
          title={update ? `${status.label} · Update needed` : status.label}
        />
      </span>
      {fresh ? (
        <span className="flex gap-3.5">
          <HubRing label="CPU %" value={fresh.cpu / 100} />
          <HubRing label="RAM %" value={fresh.memTotal ? fresh.memUsed / fresh.memTotal : null} />
        </span>
      ) : (
        <span
          data-tone={note?.tone}
          className={cn(
            "flex h-[60px] items-center text-[13px] leading-snug",
            note?.tone ? "text-tone-ink" : "text-ink-2",
          )}
        >
          <span className="line-clamp-2">{note?.text}</span>
        </span>
      )}
      <LoadLine load={load} uptimeS={fresh?.uptimeS} />
      {handle("top", "target", Position.Top)}
      {handle("right", "source", Position.Right)}
    </Link>
  );
}

/** The machine node's line in place of the rings. */
function machineNote(
  m: Machine,
  working: boolean,
  hasSamples: boolean,
  now: Date,
): { text: string; tone?: Tone } {
  switch (machineBlock(m)) {
    case "revoked":
      return { text: "Revoked", tone: "red" };
    case "offline":
      return { text: machineStatus(m, now).label };
    case "update":
      return { text: "Update needed", tone: "amber" };
    default:
      if (!working) return { text: "Online · idle" };
      // runners older than 0.3.0 never send stats
      return {
        text: !hasSamples && m.update !== "ok" ? "Update the runner to see stats" : "Waiting for stats…",
      };
  }
}

function LoadLine({ load, uptimeS }: { load: MachineLoad | undefined; uptimeS: number | undefined }) {
  return (
    <span className="text-xs leading-[1.45] text-ink-3">
      <span className="num">{load?.agents ?? 0}</span> agents ·{" "}
      <span className="num">{load?.queued ?? 0}</span> queued
      {uptimeS !== undefined && (
        <>
          <br />
          up <span className="num">{duration(uptimeS * 1000)}</span>
        </>
      )}
    </span>
  );
}

function HubRing({ label, value }: { label: string; value: number | null }) {
  return (
    <span className="flex flex-col items-center gap-1">
      <ProgressRing
        value={value}
        label={value === null ? "–" : Math.round(value * 100)}
        color="var(--chart-1)"
        title={value === null ? undefined : `${label.replace(" %", "")} ${Math.round(value * 100)}%`}
      />
      <small className="text-[11px] font-medium text-ink-3">{label}</small>
    </span>
  );
}
