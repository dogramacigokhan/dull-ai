import type { Capability } from "@shared/types";
import { Layers } from "lucide-react";
import { useId, useState } from "react";
import { Chip, ChipRow } from "@/components/Chip";
import { Field } from "@/components/Field";
import { InfoTip } from "@/components/InfoTip";
import { MarkdownTextarea } from "@/components/MarkdownTextarea";
import { ProjectName } from "@/components/ProjectName";
import { ResponsivePanel } from "@/components/ResponsivePanel";
import { Segmented } from "@/components/Segmented";
import { TagInput } from "@/components/TagInput";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { useAppState } from "@/lib/state";
import { useCreateCapability, useDeleteCapability, useUpdateCapability } from "./api";

const KIND_OPTIONS = [
  { value: "cli", label: "CLI" },
  { value: "note", label: "Note" },
] as const;

type Draft = Pick<
  Capability,
  | "name"
  | "kind"
  | "command"
  | "description"
  | "usage"
  | "projectIds"
  | "tags"
  | "usesCreds"
  | "autoApprove"
  | "enabled"
>;

const EMPTY: Draft = {
  name: "",
  kind: "cli",
  command: "",
  description: "",
  usage: "",
  projectIds: [],
  tags: [],
  usesCreds: false,
  autoApprove: false,
  enabled: true,
};

/** Add or edit a capability (a CLI agents may run, or a note they read). */
export function CapabilityPanel({
  capability,
  open,
  onOpenChange,
}: {
  /** Absent = add a new one. */
  capability?: Capability;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const formId = useId();
  const create = useCreateCapability();
  const update = useUpdateCapability(capability?.id ?? "");
  const pending = create.isPending || update.isPending;
  const close = () => onOpenChange(false);

  function save(draft: Draft) {
    if (pending) return;
    if (capability) update.mutate(draft, { onSuccess: close });
    else create.mutate(draft, { onSuccess: close });
  }

  return (
    <ResponsivePanel
      open={open}
      onOpenChange={onOpenChange}
      title={capability ? `Edit ${capability.name}` : "Add capability"}
      sub="Agents see it in their prompt, scoped to its projects"
      tall
      footer={
        <>
          {capability && <RemoveButton capability={capability} onDone={close} />}
          <span className="flex-1" />
          <Button variant="ghost" onClick={close}>
            Cancel
          </Button>
          <Button type="submit" form={formId} variant="primary" disabled={pending}>
            {capability ? "Save" : "Add"}
          </Button>
        </>
      }
    >
      <CapabilityForm formId={formId} initial={capability ?? EMPTY} onSave={save} />
    </ResponsivePanel>
  );
}

function RemoveButton({ capability, onDone }: { capability: Capability; onDone: () => void }) {
  const [confirm, setConfirm] = useState(false);
  const remove = useDeleteCapability(capability.id);
  return (
    <Button
      variant={confirm ? "danger" : "ghost"}
      disabled={remove.isPending}
      onClick={() => (confirm ? remove.mutate(undefined, { onSuccess: onDone }) : setConfirm(true))}
    >
      {confirm ? "Remove for good" : "Remove…"}
    </Button>
  );
}

function CapabilityForm({
  formId,
  initial,
  onSave,
}: {
  formId: string;
  initial: Draft;
  onSave: (draft: Draft) => void;
}) {
  const id = useId();
  const projects = useAppState((s) => s.projects).data ?? [];
  const [d, setD] = useState<Draft>({ ...initial, tags: initial.tags ?? [] });
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setD((prev) => ({ ...prev, [key]: value }));
  const toggleProject = (projectId: string) =>
    set(
      "projectIds",
      d.projectIds.includes(projectId)
        ? d.projectIds.filter((p) => p !== projectId)
        : [...d.projectIds, projectId],
    );

  return (
    <form
      id={formId}
      className="flex flex-col gap-5"
      onSubmit={(e) => {
        e.preventDefault();
        if (!d.name.trim()) return;
        onSave({ ...d, name: d.name.trim(), command: d.command.trim() });
      }}
    >
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-end gap-3">
        <Field label="Name" htmlFor={`${id}-name`}>
          <Input
            id={`${id}-name`}
            value={d.name}
            onChange={(e) => set("name", e.target.value)}
            placeholder="GitHub"
            required
          />
        </Field>
        <Segmented
          label="Kind"
          value={d.kind}
          options={KIND_OPTIONS}
          onChange={(kind) => set("kind", kind)}
        />
      </div>
      {d.kind === "cli" && (
        <Field label="Command" htmlFor={`${id}-cmd`} hint="A name on PATH or an absolute path">
          <Input
            id={`${id}-cmd`}
            value={d.command}
            onChange={(e) => set("command", e.target.value)}
            placeholder="gh"
            spellCheck={false}
            className="font-mono text-[13px]"
          />
        </Field>
      )}
      <Field
        label="What it can do"
        htmlFor={`${id}-desc`}
        hint="One or two sentences; the routine suggester reads it too"
      >
        <MarkdownTextarea
          id={`${id}-desc`}
          rows={2}
          className="min-h-11"
          value={d.description}
          onChange={(e) => set("description", e.target.value)}
        />
      </Field>
      <Field label="Usage notes for agents" htmlFor={`${id}-usage`} optional>
        <MarkdownTextarea
          id={`${id}-usage`}
          rows={4}
          value={d.usage}
          onChange={(e) => set("usage", e.target.value)}
          placeholder="Key commands, how auth works, cautions"
          className="font-mono text-[13px]"
        />
      </Field>
      <Field label="Projects">
        <ChipRow label="Projects">
          <Chip pressed={d.projectIds.length === 0} onClick={() => set("projectIds", [])} icon={Layers}>
            All projects
          </Chip>
          {projects.map((p) => (
            <Chip key={p.id} pressed={d.projectIds.includes(p.id)} onClick={() => toggleProject(p.id)}>
              <ProjectName project={p} />
            </Chip>
          ))}
        </ChipRow>
      </Field>
      <Field
        label={
          <>
            Tags
            <InfoTip label="About tags">
              Projects and specializations it serves, e.g. ios, app-store, mygame. Agents may update them.
            </InfoTip>
          </>
        }
        htmlFor={`${id}-tags`}
        optional
      >
        <TagInput id={`${id}-tags`} label="Tags" value={d.tags} onChange={(tags) => set("tags", tags)} />
      </Field>
      <div className="flex flex-col">
        {d.kind === "cli" && (
          <>
            <SwitchRow
              id={`${id}-creds`}
              label="Uses credentials"
              tip="It may get a credential file path as an argument (e.g. --key @file:~/creds/…). The guard allows only that; the CLI reads the key itself."
              checked={d.usesCreds}
              onChange={(v) => set("usesCreds", v)}
            />
            <SwitchRow
              id={`${id}-auto`}
              label="Auto-approve"
              tip="Agents run it without asking (adds an allow rule for this command)."
              checked={d.autoApprove}
              onChange={(v) => set("autoApprove", v)}
            />
          </>
        )}
        <SwitchRow id={`${id}-on`} label="Enabled" checked={d.enabled} onChange={(v) => set("enabled", v)} />
      </div>
    </form>
  );
}

function SwitchRow({
  id,
  label,
  tip,
  checked,
  onChange,
}: {
  id: string;
  label: string;
  tip?: string;
  checked: boolean;
  onChange: (on: boolean) => void;
}) {
  return (
    <div className="flex min-h-11 items-center gap-3 text-[14px]">
      <span className="flex flex-1 items-center gap-1.5">
        <label htmlFor={id}>{label}</label>
        {tip && <InfoTip label={`About ${label.toLowerCase()}`}>{tip}</InfoTip>}
      </span>
      <Switch id={id} checked={checked} onCheckedChange={onChange} />
    </div>
  );
}
