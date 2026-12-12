import type { IntegrationInfo } from "@shared/types";
import { Plus, RefreshCw } from "lucide-react";
import { Link, useNavigate } from "react-router";
import { HelpButton } from "@/components/guide/HelpButton";
import { IconChip } from "@/components/IconChip";
import { IntegrationIcon } from "@/components/IntegrationIcon";
import { StatusDot } from "@/components/StatusDot";
import { Tag } from "@/components/Tag";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { draftPath } from "@/features/new-task";
import { ago } from "@/lib/format";
import { canRetry, dataAdapterFolder, integrationStatus } from "@/lib/integrations";
import { useAppState, useIntegrations } from "@/lib/state";
import { useNow } from "@/lib/useNow";
import { cn } from "@/lib/utils";
import {
  useConnectIntegration,
  useCreateIntegrationDraft,
  useRescanIntegrations,
  useSetIntegrationEnabled,
} from "./api";
import { ADD_INTEGRATION, untouchedAddDraft } from "./model";
import { Group, SettingRow } from "./SettingRow";

const SOURCE = {
  repo: { label: "Shipped", where: "Comes with Dull: integrations/ in Dull's folder" },
  data: { label: "Yours", where: "Yours: integrations/ in the data folder" },
} as const satisfies Record<IntegrationInfo["source"], { label: string; where: string }>;

/**
 * Settings → Integrations (docs/INTEGRATIONS.md): every integration Dull found, also the ones that are off or invalid,
 * with its state, the switch and Retry; then Rescan and Add an integration. `dataDir` = About.dataDir (where the owner's
 * adapters go).
 */
export function IntegrationsSection({ dataDir }: { dataDir: string }) {
  const list = useIntegrations();
  const now = useNow(60_000);
  const rescan = useRescanIntegrations();
  const folder = dataAdapterFolder(dataDir);
  return (
    <Group
      id="g-integrations"
      title={
        <>
          Integrations
          <HelpButton guide="integrations" />
        </>
      }
    >
      {list.length === 0 && (
        <p className="relative px-4 py-3 text-[13px] text-ink-3">
          No integrations yet: add one to let Dull&apos;s agents hand work to another AI tool.
        </p>
      )}
      {list.map((i) => (
        <IntegrationRow key={i.id} integration={i} now={now} />
      ))}
      <SettingRow
        icon={RefreshCw}
        title="Rescan"
        sub={
          <span title={`${folder}\nintegrations/ in Dull's folder`}>
            Reads <span className="font-mono">{folder}</span> and Dull&apos;s own integrations/
          </span>
        }
        end={
          <Button size="sm" disabled={rescan.isPending} onClick={() => rescan.mutate()}>
            <RefreshCw aria-hidden className={rescan.isPending ? "animate-spin" : undefined} />
            Rescan
          </Button>
        }
      />
      <AddIntegrationRow />
    </Group>
  );
}

/**
 * Add an integration: opens a draft on Dull's own project in the describe form (an earlier one still as it was made, else
 * a new one), without a routine so it can't start by itself before the owner names the tool; the pick then starts on
 * the add-integration routine (`?routine=`).
 */
function AddIntegrationRow() {
  const navigate = useNavigate();
  const create = useCreateIntegrationDraft();
  const target = useAppState((s) => {
    const projectId = s.projects.find((p) => p.self)?.id ?? null;
    return { projectId, draftId: untouchedAddDraft(s.tasks, projectId)?.id ?? null };
  }).data;
  const open = (taskId: string) => void navigate(draftPath(taskId, ADD_INTEGRATION.routineId));
  const add = () => {
    if (!target) return;
    if (target.draftId) open(target.draftId);
    else create.mutate(target.projectId, { onSuccess: (task) => open(task.id) });
  };
  return (
    <button
      type="button"
      onClick={add}
      disabled={!target || create.isPending}
      className="relative flex min-h-14 w-full items-center gap-3 px-4 py-2.5 text-left transition-colors duration-(--dur-1) [--row-inset:58px] hover:bg-fill disabled:opacity-60"
    >
      <IconChip icon={Plus} size="sm" />
      <span className="flex min-w-0 flex-col gap-px">
        <span className="text-[15px] font-[550]">Add an integration</span>
        <span className="truncate text-[13px] text-ink-3">
          A task on Dull writes the adapter for your tool
        </span>
      </span>
    </button>
  );
}

/**
 * One integration: icon, name and where it lives, what it is for, its state (with when it last connected while on), the
 * server's line (the adapter's words, or why it is off or invalid), what `detect` found, the tool it needs; the switch
 * (not on an invalid one) and Retry while it is on and not ready.
 */
function IntegrationRow({ integration: i, now }: { integration: IntegrationInfo; now: Date }) {
  const connect = useConnectIntegration();
  const setEnabled = useSetIntegrationEnabled();
  const status = integrationStatus(i);
  const connecting = i.on && (i.state === "connecting" || connect.isPending);
  // while the switch is being saved, show it moved already
  const enabled = setEnabled.isPending ? setEnabled.variables.enabled : i.enabled;
  const source = SOURCE[i.source];
  return (
    <div className="relative flex min-w-0 items-start gap-3 px-4 py-3 [--row-inset:58px]">
      <IntegrationIcon integrationId={i.id} size="lg" alt="" className="mt-0.5" />
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <span className="text-[15px] font-[550] [overflow-wrap:anywhere]">{i.name}</span>
          <Tag title={source.where}>{source.label}</Tag>
        </span>
        {i.description && <span className="text-[13px] text-ink-2">{i.description}</span>}
        <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 text-[13px] text-ink-3">
          <StatusDot tone={status.tone} live={connecting} />
          <span className="text-ink-2">{status.label}</span>
          {i.on && i.checkedAt && <span>· checked {ago(i.checkedAt, now)}</span>}
        </span>
        {status.line && (
          <span
            className={cn("text-[13px] [overflow-wrap:anywhere]", i.problem ? "text-red-ink" : "text-ink-3")}
          >
            {status.line}
          </span>
        )}
        {i.available && (
          <span className="text-[13px] text-ink-3 [overflow-wrap:anywhere]">
            Available{i.availableLine ? `: ${i.availableLine}` : ""}
          </span>
        )}
        {i.requiresTool && (
          <span className="text-[13px] text-ink-3 [overflow-wrap:anywhere]">
            Uses the {i.requiresTool} tool from{" "}
            <Link
              to="/tools"
              className="font-[550] text-ink-2 underline decoration-ink-4 decoration-1 underline-offset-2 hover:text-ink hover:decoration-ink-2"
            >
              Tools
            </Link>
          </span>
        )}
        {canRetry(i) && (
          <Button
            size="sm"
            disabled={connecting}
            onClick={() => connect.mutate(i.id)}
            className="mt-1 self-start"
          >
            <RefreshCw aria-hidden className={connecting ? "animate-spin" : undefined} />
            Retry
          </Button>
        )}
      </div>
      {!i.problem && (
        <Switch
          aria-label={`Use ${i.name}`}
          checked={enabled}
          disabled={setEnabled.isPending}
          onCheckedChange={(on) => setEnabled.mutate({ id: i.id, enabled: on })}
          className="mt-0.5"
        />
      )}
    </div>
  );
}
