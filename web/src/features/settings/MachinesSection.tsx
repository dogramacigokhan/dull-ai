import { folderOn } from "@shared/folders";
import type { Machine, Project, ServerPlatform } from "@shared/types";
import { Ellipsis, Laptop, Link2, Monitor, Pencil, Plus, ShieldOff, Trash2 } from "lucide-react";
import { useRef, useState } from "react";
import { Battery } from "@/components/Battery";
import { HelpButton } from "@/components/guide/HelpButton";
import { IconChip } from "@/components/IconChip";
import { InfoTip } from "@/components/InfoTip";
import { StatusDot } from "@/components/StatusDot";
import { Tag } from "@/components/Tag";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  isPaired,
  LOCAL_MACHINE,
  machineBattery,
  machineStatus,
  pairedMachines,
  selfUpdates,
  updateBadge,
} from "@/lib/machines";
import { PLATFORM_LABEL } from "@/lib/setup";
import { useNow } from "@/lib/useNow";
import { useCreatePairing, useDeleteMachine, useRenameMachine, useRevokeMachine } from "./api";
import { PairPanel, type PairTarget } from "./PairPanel";
import { RenameForm } from "./RenameForm";
import { Group, SettingRow } from "./SettingRow";

/**
 * Settings → Machines (docs/MACHINES.md): This PC, then each paired machine (status, battery, runner version, its folders) with
 * Rename, Pair again, Revoke and Remove; "Pair a new machine" opens the pairing panel. The code lives only in that
 * panel: the mutation (gcTime 0) is reset when it closes.
 */
export function MachinesSection({
  machines,
  projects,
  urls,
  platform,
}: {
  machines: Machine[];
  projects: Project[];
  /** The server's addresses (About.urls), for the pairing panel's install command. */
  urls: readonly string[];
  /** The server computer's OS (About.platform): This PC's sub line when the server sends no os line. */
  platform: ServerPlatform;
}) {
  const now = useNow(60_000);
  const pairing = useCreatePairing();
  const [target, setTarget] = useState<PairTarget | null>(null);
  const local = machines.find((m) => !isPaired(m)) ?? LOCAL_MACHINE;

  const pair = (machine: Machine | null) => {
    const next = { machineId: machine?.id ?? null, name: machine?.name ?? null, before: machines };
    setTarget(next);
    pairing.mutate(next.machineId);
  };
  const close = () => {
    setTarget(null);
    pairing.reset();
  };

  return (
    <Group
      id="g-machines"
      title={
        <>
          Machines
          <HelpButton guide="pair-computer" />
        </>
      }
    >
      <SettingRow
        icon={Monitor}
        title={local.name}
        sub={[local.os, local.hostname].filter(Boolean).join(" · ") || PLATFORM_LABEL[platform]}
        end={<span className="text-[13px] text-ink-3">Runs the app</span>}
      />
      {pairedMachines(machines).map((m) => (
        <MachineRow
          key={m.id}
          machine={m}
          projects={projects.filter((p) => folderOn(p, m.id)).length}
          now={now}
          onPair={() => pair(m)}
        />
      ))}
      <button
        type="button"
        onClick={() => pair(null)}
        className="relative flex min-h-14 w-full items-center gap-3 px-4 py-2.5 text-left transition-colors duration-(--dur-1) [--row-inset:58px] hover:bg-fill"
      >
        <IconChip icon={Plus} size="sm" />
        <span className="flex min-w-0 flex-col gap-px">
          <span className="text-[15px] font-[550]">Pair a new machine</span>
          <span className="truncate text-[13px] text-ink-3">
            Run a project&apos;s tasks on another computer
          </span>
        </span>
      </button>
      <PairPanel
        target={target}
        pairing={pairing}
        machines={machines}
        urls={urls}
        onNewCode={() => target && pair(machines.find((m) => m.id === target.machineId) ?? null)}
        onClose={close}
      />
    </Group>
  );
}

function MachineRow({
  machine: m,
  projects,
  now,
  onPair,
}: {
  machine: Machine;
  /** How many projects have a folder on it (Remove only when none, and no unfinished task runs there). */
  projects: number;
  now: Date;
  onPair: () => void;
}) {
  const [renaming, setRenaming] = useState(false);
  const status = machineStatus(m, now);
  const update = updateBadge(m);
  const version = m.runnerVersion ? `runner ${m.runnerVersion}` : null;
  const battery = machineBattery(m);

  return (
    <div className="relative flex min-w-0 items-start gap-3 px-4 py-3 [--row-inset:58px]">
      <IconChip icon={Laptop} size="sm" className="mt-0.5" />
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        {renaming ? (
          <MachineRename machine={m} onDone={() => setRenaming(false)} />
        ) : (
          <span className="truncate text-[15px] font-[550]">{m.name}</span>
        )}
        <span className="flex min-w-0 items-center gap-1.5 text-[13px] text-ink-2">
          <StatusDot tone={status.tone} live={false} />
          <span className="truncate">{status.label}</span>
        </span>
        {battery && (
          <Battery battery={battery} text="line" className="min-w-0 gap-1.5 text-[13px] text-ink-2" />
        )}
        {(m.os || version || update) && (
          <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-[13px] text-ink-3">
            <span className="min-w-0 truncate">{[m.os, version].filter(Boolean).join(" · ")}</span>
            {update && (
              <span className="inline-flex items-center gap-1">
                <Tag tone={update.tone} title={`Latest runner: ${m.latestRunnerVersion}`}>
                  {update.text}
                </Tag>
                <InfoTip label="How the runner updates">
                  {selfUpdates(m) ? (
                    <>It updates itself once nothing runs on {m.name} (agents can ask it to update now).</>
                  ) : (
                    <>
                      Run <code className="font-mono">dull-runner update</code> on {m.name} once: later
                      updates are automatic.
                    </>
                  )}
                  {m.update === "needed" && " Its tasks wait until then."}
                </InfoTip>
              </span>
            )}
          </span>
        )}
        {m.roots.length > 0 && (
          <span className="truncate font-mono text-[12px] text-ink-3" title={m.roots.join("\n")}>
            {m.roots.join(" · ")}
          </span>
        )}
      </div>
      <MachineMenu machine={m} projects={projects} onRename={() => setRenaming(true)} onPair={onPair} />
    </div>
  );
}

function MachineRename({ machine, onDone }: { machine: Machine; onDone: () => void }) {
  const rename = useRenameMachine(machine.id);
  return (
    <RenameForm
      name={machine.name}
      label="Machine name"
      maxLength={40}
      saving={rename.isPending}
      onSave={(name) => rename.mutate(name, { onSuccess: onDone })}
      onDone={onDone}
    />
  );
}

/** Rename · Pair again (offline / revoked) · Revoke and Remove, each a second tap to confirm (the menu stays open). */
function MachineMenu({
  machine: m,
  projects,
  onRename,
  onPair,
}: {
  machine: Machine;
  projects: number;
  onRename: () => void;
  onPair: () => void;
}) {
  const [confirm, setConfirm] = useState<"revoke" | "remove" | null>(null);
  const revoke = useRevokeMachine(m.id);
  const remove = useDeleteMachine(m.id);
  // Rename focuses its field: don't hand the focus back to the menu button.
  const keepFocus = useRef(false);
  const revoked = m.status === "revoked";
  const removeBlocked = !revoked
    ? "revoke first"
    : projects > 0
      ? `${projects} ${projects === 1 ? "project has a folder" : "projects have folders"} on it`
      : null;

  return (
    <DropdownMenu onOpenChange={(open) => !open && setConfirm(null)}>
      <DropdownMenuTrigger asChild>
        <Button size="icon-sm" aria-label={`Actions for ${m.name}`} className="-mr-1.5 bg-fill">
          <Ellipsis aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        onCloseAutoFocus={(e) => {
          if (keepFocus.current) e.preventDefault();
          keepFocus.current = false;
        }}
      >
        <DropdownMenuItem
          onSelect={() => {
            keepFocus.current = true;
            onRename();
          }}
        >
          <Pencil aria-hidden />
          Rename
        </DropdownMenuItem>
        {m.status !== "online" && (
          <DropdownMenuItem onSelect={onPair}>
            <Link2 aria-hidden />
            Pair again
          </DropdownMenuItem>
        )}
        <DropdownMenuSeparator />
        {!revoked && (
          <DropdownMenuItem
            variant="destructive"
            disabled={revoke.isPending}
            onSelect={(e) => {
              if (confirm !== "revoke") {
                e.preventDefault();
                setConfirm("revoke");
              } else revoke.mutate();
            }}
          >
            <ShieldOff aria-hidden />
            {confirm === "revoke" ? "Tap again to revoke" : "Revoke…"}
          </DropdownMenuItem>
        )}
        <DropdownMenuItem
          variant="destructive"
          disabled={removeBlocked !== null || remove.isPending}
          onSelect={(e) => {
            if (confirm !== "remove") {
              e.preventDefault();
              setConfirm("remove");
            } else remove.mutate();
          }}
        >
          <Trash2 aria-hidden />
          {removeBlocked
            ? `Remove · ${removeBlocked}`
            : confirm === "remove"
              ? "Tap again to remove"
              : "Remove…"}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
