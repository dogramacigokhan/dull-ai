import type { Machine } from "@shared/types";
import { Link } from "react-router";
import { Battery } from "@/components/Battery";
import { StatusDot } from "@/components/StatusDot";
import { machineBattery, machineStatus, pairedMachines, STATUS_WORD } from "@/lib/machines";

/**
 * The dashboard's machine status (only once a machine is paired): per paired machine a dot + "Mac · Online", its
 * battery while online (hover: the line), and "Update needed" in amber (its tasks wait). Tap → Settings › Machines.
 */
export function MachinesChip({ machines, now }: { machines: readonly Machine[]; now: Date }) {
  const paired = pairedMachines(machines);
  if (paired.length === 0) return null;
  return (
    <Link
      to="/settings#g-machines"
      aria-label="Machines"
      className="hit-44 inline-flex min-h-7 max-w-full flex-wrap items-center gap-x-3 gap-y-0.5 rounded-full bg-fill px-3 py-1 text-[13px] font-[550] text-ink-2 transition-colors duration-(--dur-1) hover:bg-fill-2 hover:text-ink"
    >
      {paired.map((m) => {
        const battery = machineBattery(m);
        return (
          <span key={m.id} className="inline-flex min-w-0 items-center gap-1.5 whitespace-nowrap">
            <StatusDot tone={machineStatus(m, now).tone} live={false} />
            {m.name} · {STATUS_WORD[m.status]}
            {battery && <Battery battery={battery} text="percent" className="ml-0.5" />}
            {m.update === "needed" && <span className="text-amber-ink">· Update needed</span>}
          </span>
        );
      })}
    </Link>
  );
}
