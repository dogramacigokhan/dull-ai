import type { Capability, Machine, Project } from "@shared/types";
import {
  Check,
  ChevronDown,
  Hand,
  Layers,
  Lock,
  Pencil,
  RefreshCw,
  StickyNote,
  Terminal,
  TriangleAlert,
  X,
  Zap,
} from "lucide-react";
import { useState } from "react";
import { IconChip } from "@/components/IconChip";
import { Markdown } from "@/components/Markdown";
import { ProjectName } from "@/components/ProjectName";
import { Tag, TagChips } from "@/components/Tag";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { commandName, shortVersion } from "@/lib/capabilities";
import { ago } from "@/lib/format";
import { isPaired, localName, pairedMachines, toolAvailability, type ToolOnMachine } from "@/lib/machines";
import { cn } from "@/lib/utils";
import { useDetect, useUpdateCapability } from "./api";
import { CapabilityPanel } from "./CapabilityForm";

/**
 * One capability (mock .cap): the summary row (name, command, credentials lock, detected version, auto-approve,
 * project scope) opens its details (description, usage notes, path, switches, re-check, edit). Once a machine is
 * paired, a CLI shows where it is found: "✓ This PC 6.6.1 · ✗ Mac" (This PC from `detected`, the rest from
 * Machine.tools).
 */
export function CapabilityRow({
  capability: c,
  projects,
  machines,
  now,
}: {
  capability: Capability;
  projects: readonly Project[];
  machines: readonly Machine[];
  now: Date;
}) {
  const [editing, setEditing] = useState(false);
  const update = useUpdateCapability(c.id);
  const detect = useDetect();
  const scoped = c.projectIds.map((id) => ({ id, project: projects.find((p) => p.id === id) }));
  // per machine only for an enabled CLI, once a machine is paired
  const perMachine =
    c.kind === "cli" && c.enabled && pairedMachines(machines).length > 0
      ? toolAvailability(c, machines)
      : null;

  return (
    <details className="group relative [&+&]:before:absolute [&+&]:before:top-0 [&+&]:before:right-0 [&+&]:before:left-16 [&+&]:before:h-px [&+&]:before:bg-hairline [&+&]:before:content-['']">
      <summary className="flex min-w-0 cursor-pointer list-none items-start gap-3 px-4 py-3.5 transition-colors duration-(--dur-1) hover:bg-fill lg:px-5 [&::-webkit-details-marker]:hidden">
        <IconChip icon={c.kind === "cli" ? Terminal : StickyNote} />
        <span className="flex min-w-0 flex-1 flex-col gap-1.5">
          <span className="flex min-w-0 items-center gap-2">
            <b
              className={cn(
                "truncate text-[15px] font-semibold tracking-[-0.01em]",
                !c.enabled && "text-ink-3",
              )}
            >
              {c.name}
            </b>
            {c.kind === "cli" && c.command && (
              <code className="max-w-[40%] flex-none truncate text-[13px] text-ink-3" title={c.command}>
                {commandName(c)}
              </code>
            )}
            {c.usesCreds && (
              <Lock aria-label="Uses credentials" className="flex-none text-ink-3 [--icon:14px]" />
            )}
          </span>
          <span className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
            {perMachine ? (
              perMachine.map((t) => <MachineTag key={t.machineId} tool={t} />)
            ) : (
              <DetectedTag capability={c} />
            )}
            <span
              className={cn(
                "inline-flex items-center gap-1 text-xs font-medium [--icon:14px]",
                c.autoApprove ? "text-ink-2" : "text-ink-3",
              )}
            >
              {c.autoApprove ? <Zap aria-hidden /> : <Hand aria-hidden />}
              {c.autoApprove ? "Auto-approve" : "Asks first"}
            </span>
          </span>
          <span className="flex min-w-0 flex-wrap gap-1.5">
            {scoped.length === 0 ? (
              <Tag icon={Layers}>All projects</Tag>
            ) : (
              scoped.map(({ id, project }) => (
                <Tag key={id}>{project ? <ProjectName project={project} /> : id}</Tag>
              ))
            )}
            <TagChips tags={c.tags} />
          </span>
        </span>
        <ChevronDown
          aria-hidden
          className="mt-2 flex-none text-ink-4 transition-transform duration-(--dur-2) ease-(--ease) group-open:rotate-180"
        />
      </summary>

      <div className="flex min-w-0 flex-col gap-3 pr-4 pb-4 pl-16 lg:pr-5 lg:pl-[68px]">
        {c.description && <Markdown className="text-[14px] text-ink-2">{c.description}</Markdown>}
        {c.usage.trim() && (
          <Markdown className="rounded-sm bg-fill px-3.5 py-2.5 text-[13px] leading-normal text-ink">
            {c.usage.trim()}
          </Markdown>
        )}
        {c.kind === "cli" && (
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm">
            <dt className="text-ink-3">{perMachine ? `Path · ${localName(machines)}` : "Path"}</dt>
            <dd className="truncate text-right font-mono text-[12.5px]" title={c.detected?.path ?? undefined}>
              {c.detected?.path ?? "—"}
            </dd>
            {c.detected?.version && (
              <>
                <dt className="text-ink-3">Version</dt>
                <dd className="truncate text-right font-mono text-[12.5px]" title={c.detected.version}>
                  {c.detected.version}
                </dd>
              </>
            )}
            <dt className="text-ink-3">Checked</dt>
            <dd className="text-right">{c.detected ? ago(c.detected.checkedAt, now) : "never"}</dd>
            {perMachine
              ?.filter((t) => isPaired({ id: t.machineId }))
              .map((t) => (
                <ToolOnMachineRow key={t.machineId} tool={t} />
              ))}
          </dl>
        )}
        <label className="flex min-h-9 items-center gap-3 text-[14px]">
          <span className="flex-1">Enabled for agents</span>
          <Switch
            checked={c.enabled}
            disabled={update.isPending}
            onCheckedChange={(enabled) => update.mutate({ enabled })}
          />
        </label>
        {c.kind === "cli" && (
          <label className="flex min-h-9 items-center gap-3 text-[14px]">
            <span className="flex-1">Auto-approve</span>
            <Switch
              checked={c.autoApprove}
              disabled={update.isPending}
              onCheckedChange={(autoApprove) => update.mutate({ autoApprove })}
            />
          </label>
        )}
        <div className="flex flex-wrap items-center gap-2">
          {c.kind === "cli" && (
            <Button size="sm" disabled={detect.isPending} onClick={() => detect.mutate([c.id])}>
              <RefreshCw aria-hidden className={detect.isPending ? "animate-spin" : undefined} />
              Re-check
            </Button>
          )}
          <Button size="sm" variant="ghost" onClick={() => setEditing(true)}>
            <Pencil aria-hidden />
            Edit
          </Button>
        </div>
      </div>
      <CapabilityPanel capability={c} open={editing} onOpenChange={setEditing} />
    </details>
  );
}

/** One machine's verdict for a CLI: found (+ version), not found, or not reported yet. */
function MachineTag({ tool: t }: { tool: ToolOnMachine }) {
  if (t.state === "found")
    return (
      <Tag tone="green" icon={Check} title={t.path ?? undefined}>
        {t.name}
        {t.version && <span className="num">{shortVersion(t.version)}</span>}
      </Tag>
    );
  if (t.state === "missing")
    return (
      <Tag tone="amber" icon={X} title="Not found">
        {t.name}
      </Tag>
    );
  return <Tag title="Not checked yet">{t.name} ?</Tag>;
}

/** Details: a paired machine's path (or why there is none) and version. */
function ToolOnMachineRow({ tool: t }: { tool: ToolOnMachine }) {
  return (
    <>
      <dt className="truncate text-ink-3">{t.name}</dt>
      <dd className="truncate text-right font-mono text-[12.5px]" title={t.path ?? undefined}>
        {t.state === "found"
          ? [t.path, t.version && shortVersion(t.version)].filter(Boolean).join(" · ")
          : null}
        {t.state === "missing" && <span className="font-sans text-ink-3">not found</span>}
        {t.state === "unknown" && <span className="font-sans text-ink-3">not checked yet</span>}
      </dd>
    </>
  );
}

function DetectedTag({ capability: c }: { capability: Capability }) {
  if (!c.enabled) return <Tag>Off</Tag>;
  if (c.kind !== "cli") return <Tag>Note</Tag>;
  if (!c.detected) return <Tag>Not checked</Tag>;
  if (!c.detected.found)
    return (
      <Tag tone="amber" icon={TriangleAlert}>
        Not found
      </Tag>
    );
  return (
    <Tag tone="green" icon={Check} title={c.detected.version ?? undefined}>
      Found{c.detected.version && <span className="num">v{shortVersion(c.detected.version)}</span>}
    </Tag>
  );
}
