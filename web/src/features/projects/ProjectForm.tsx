import { claudeProjectId, claudeProjectUrl } from "@shared/projects";
import type { Machine, Project, ProjectKind, PullEvery, Routine } from "@shared/types";
import { Check, ExternalLink, FolderInput, Plus, ScanSearch, TriangleAlert, X } from "lucide-react";
import { useId, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { Field, NativeSelect } from "@/components/Field";
import { IconChip } from "@/components/IconChip";
import { InfoTip } from "@/components/InfoTip";
import { MarkdownTextarea } from "@/components/MarkdownTextarea";
import { ProjectName } from "@/components/ProjectName";
import { ResponsivePanel } from "@/components/ResponsivePanel";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { errorMessage } from "@/lib/api";
import {
  insideRoots,
  LOCAL_ID,
  machineById,
  pairedMachines,
  pathPlaceholder,
  suggestedFolder,
} from "@/lib/machines";
import { PROJECT_PULL_EVERY, PULL_EVERY, pullLine } from "@/lib/pull";
import { useAppState, useMachines } from "@/lib/state";
import { useNow } from "@/lib/useNow";
import { useCreateProject, useDeleteProject, useInspectProject, useUpdateProject } from "./api";
import { ProjectFacts } from "./Facts";
import { KIND_LABEL, KINDS, routinesForKind } from "./model";

const EXCLUSIVE_TIP =
  "One agent at a time on each computer. For projects that share one running app, like the Unity Editor.";

function KindSelect({
  id,
  value,
  onChange,
}: {
  id: string;
  value: ProjectKind;
  onChange: (k: ProjectKind) => void;
}) {
  return (
    <NativeSelect id={id} value={value} onChange={(e) => onChange(e.target.value as ProjectKind)}>
      {KINDS.map((k) => (
        <option key={k} value={k}>
          {KIND_LABEL[k]}
        </option>
      ))}
    </NativeSelect>
  );
}

function ExclusiveRow({
  id,
  checked,
  onChange,
}: {
  id: string;
  checked: boolean;
  onChange: (on: boolean) => void;
}) {
  return (
    <div className="flex min-h-11 items-center gap-3 text-[14px]">
      <span className="flex flex-1 items-center gap-1.5">
        <label htmlFor={id}>Exclusive</label>
        <InfoTip label="What exclusive means">{EXCLUSIVE_TIP}</InfoTip>
      </span>
      <Switch id={id} checked={checked} onCheckedChange={onChange} />
    </div>
  );
}

const INSPECT_TIP = (
  <InfoTip label="What Inspect does">
    Reads the folder like an agent would: guidelines, skills, sub-agents, MCP. No model call, nothing changes.
    Runs on this computer only.
  </InfoTip>
);

const PULL_TIP = (
  <InfoTip label="How pulling updates works">
    Fetches the branch&apos;s upstream (the default branch, like origin/main) on that interval. Once no task
    works in this folder, it fast-forwards with no agent; if it can&apos;t, the Dull agent starts a merge task
    that explains each conflict and asks you to check it.
  </InfoTip>
);

/** Edit › Pull updates: Dull's own is set in Settings › About; any other project pulls its folder on this PC only. */
function PullField({
  id,
  project,
  pcFolder,
  every,
  onChange,
}: {
  id: string;
  project: Project;
  pcFolder: boolean;
  every: PullEvery;
  onChange: (every: PullEvery) => void;
}) {
  const supervised = useAppState((s) => s.about.supervised).data ?? true;
  const now = useNow(60_000);
  if (project.self)
    return (
      <Field label="Pull updates">
        <p className="text-[14px] text-ink-2">
          Dull&apos;s own pulls are set in{" "}
          <Link to="/settings#g-about" className="font-[550] text-ink hover:underline">
            Settings › About
          </Link>
        </p>
      </Field>
    );
  const label = (
    <>
      Pull updates
      {PULL_TIP}
    </>
  );
  if (!pcFolder)
    return (
      <Field label={label}>
        <p className="text-[14px] text-ink-3">Pulls run on this computer&apos;s folder only.</p>
      </Field>
    );
  const line =
    every === "never" ? null : pullLine({ ...project.autoPull, every }, supervised, now, "project");
  return (
    <Field
      label={label}
      htmlFor={id}
      hint={
        line && (
          <span data-tone={line.tone} className={line.tone && "text-tone-ink"}>
            {line.text}
          </span>
        )
      }
    >
      <NativeSelect id={id} value={every} onChange={(e) => onChange(e.target.value as PullEvery)}>
        {PROJECT_PULL_EVERY.map((e) => (
          <option key={e} value={e}>
            {PULL_EVERY[e].label}
          </option>
        ))}
      </NativeSelect>
    </Field>
  );
}

const CLAUDE_PROJECT_HINT = "Tasks in this project can read its instructions, docs and files.";

/**
 * Edit › Claude Project (d-0172): the owner's claude.ai Project, pasted as its link; Save stores its id, Clear unlinks it.
 * saved: Project.claudeProject (the id), for the "Linked" mark.
 */
function ClaudeProjectField({
  id,
  value,
  saved,
  onChange,
}: {
  id: string;
  value: string;
  saved: string | undefined;
  onChange: (value: string) => void;
}) {
  const uuid = claudeProjectId(value);
  const bad = Boolean(value.trim()) && !uuid;
  return (
    <Field
      label="Claude Project"
      htmlFor={id}
      optional
      hint={
        bad ? (
          <span className="text-red-ink">Paste a claude.ai project link</span>
        ) : uuid && uuid === saved ? (
          <>
            <span className="font-[550] text-green-ink">Linked.</span> {CLAUDE_PROJECT_HINT}
          </>
        ) : (
          CLAUDE_PROJECT_HINT
        )
      }
    >
      <div className="flex gap-2">
        <Input
          id={id}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder="https://claude.ai/project/…"
          spellCheck={false}
          autoComplete="off"
          aria-invalid={bad || undefined}
          className="font-mono text-[13px]"
        />
        {uuid && (
          <Button asChild className="min-h-11">
            <a href={claudeProjectUrl(uuid)} target="_blank" rel="noopener noreferrer">
              <ExternalLink aria-hidden />
              Open
            </a>
          </Button>
        )}
        {value && (
          <Button
            size="icon"
            className="size-11"
            aria-label="Clear the Claude Project"
            onClick={() => onChange("")}
          >
            <X aria-hidden />
          </Button>
        )}
      </div>
    </Field>
  );
}

/** Under a machine's folder field: its runner's folders, or why the path won't work there. */
function folderHint(machine: Machine, path: string): ReactNode {
  const p = path.trim();
  if (p && !p.startsWith("/"))
    return <span className="text-red-ink">An absolute path on {machine.name}, starting with /</span>;
  if (machine.roots.length === 0)
    return (
      <span className="text-amber-ink">
        {machine.name} hasn&apos;t reported its folders yet: start its runner first
      </span>
    );
  if (p && !insideRoots(p, machine.roots))
    return (
      <span className="text-red-ink">
        Outside {machine.name}&apos;s folders ({machine.roots.join(", ")})
      </span>
    );
  return (
    <>
      Inside <span className="font-mono">{machine.roots.join(", ")}</span>
    </>
  );
}

/**
 * A paired machine's folder (Project.machinePaths): an absolute path inside its roots. While empty, one tap fills
 * "<its first root>/<this PC folder's name>" (the owner's repos have the same names on both).
 */
function MachineFolderField({
  machine,
  value,
  onChange,
  pcPath,
}: {
  machine: Machine;
  value: string;
  onChange: (path: string) => void;
  pcPath: string;
}) {
  const id = useId();
  const suggestion = value.trim() ? null : suggestedFolder(machine, pcPath);
  return (
    <Field label={`Folder on ${machine.name}`} htmlFor={id} optional hint={folderHint(machine, value)}>
      <Input
        id={id}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={pathPlaceholder(machine)}
        spellCheck={false}
        autoComplete="off"
        className="font-mono text-[13px]"
      />
      {suggestion && (
        <Button
          size="sm"
          className="max-w-full self-start"
          onClick={() => onChange(suggestion)}
          aria-label={`Use ${suggestion}`}
        >
          <FolderInput aria-hidden />
          <span className="truncate font-mono text-[12px]">{suggestion}</span>
        </Button>
      )}
    </Field>
  );
}

/** The paired machines' folder fields, in the machines' order. */
function MachineFolders({
  machines,
  paths,
  onChange,
  pcPath,
}: {
  machines: readonly Machine[];
  paths: Record<string, string>;
  onChange: (paths: Record<string, string>) => void;
  pcPath: string;
}) {
  return machines.map((m) => (
    <MachineFolderField
      key={m.id}
      machine={m}
      value={paths[m.id] ?? ""}
      onChange={(path) => onChange({ ...paths, [m.id]: path })}
      pcPath={pcPath}
    />
  ));
}

/** The machine folders that are filled in (trimmed): POST /api/projects' machinePaths. */
const filledPaths = (paths: Record<string, string>) =>
  Object.fromEntries(
    Object.entries(paths)
      .map(([id, p]) => [id, p.trim()] as const)
      .filter(([, p]) => p),
  );

/**
 * Add a project (mock projects.html #add-project): this PC's folder → Inspect → name, kind, exclusive; once a machine is
 * paired, also its folder on each machine (at least one folder; a project may live on a machine only, kind by hand).
 */
export function AddProjectPanel({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <ResponsivePanel open={open} onOpenChange={onOpenChange} title="Add project">
      {/* mounted only while open: every opening starts empty */}
      <AddProjectForm onDone={() => onOpenChange(false)} />
    </ResponsivePanel>
  );
}

function AddProjectForm({ onDone }: { onDone: () => void }) {
  const id = useId();
  const machines = useMachines();
  const local = machineById(LOCAL_ID, machines);
  const paired = pairedMachines(machines);
  const [path, setPath] = useState("");
  const [paths, setPaths] = useState<Record<string, string>>({});
  const [name, setName] = useState("");
  const [kind, setKind] = useState<ProjectKind>("other");
  const [exclusive, setExclusive] = useState(false);
  const inspect = useInspectProject();
  const create = useCreateProject();
  const found = inspect.data?.exists ? inspect.data : null;
  const machinePaths = filledPaths(paths);
  const hasFolder = Boolean(path.trim()) || Object.keys(machinePaths).length > 0;

  function runInspect() {
    if (!path.trim()) return;
    inspect.mutate(path.trim(), {
      onSuccess: (result) => {
        if (!result.exists) return;
        setName((n) => n || result.suggestedName);
        setKind(result.suggestedKind);
        setExclusive(result.suggestedKind === "unity");
      },
    });
  }

  return (
    <form
      className="flex flex-col gap-5"
      onSubmit={(e) => {
        e.preventDefault();
        if (!hasFolder || create.isPending) return;
        create.mutate(
          {
            path: path.trim(),
            ...(Object.keys(machinePaths).length ? { machinePaths } : {}),
            name: name.trim() || undefined,
            kind,
            exclusive,
          },
          { onSuccess: onDone },
        );
      }}
    >
      <Field
        label={
          <>
            {paired.length ? `Folder on ${local.name}` : "Folder"}
            {INSPECT_TIP}
          </>
        }
        htmlFor={`${id}-path`}
        optional={paired.length > 0}
      >
        <div className="flex gap-2">
          <Input
            id={`${id}-path`}
            value={path}
            onChange={(e) => setPath(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !found) {
                e.preventDefault();
                runInspect();
              }
            }}
            placeholder={pathPlaceholder(local)}
            spellCheck={false}
            autoComplete="off"
            autoFocus
            className="font-mono text-[13px]"
          />
          <Button className="min-h-11" onClick={runInspect} disabled={!path.trim() || inspect.isPending}>
            <ScanSearch aria-hidden />
            {inspect.isPending ? "Inspecting…" : "Inspect"}
          </Button>
        </div>
      </Field>

      <div aria-live="polite">
        {inspect.isError && (
          <p className="flex items-center gap-2 text-sm text-red-ink [--icon:16px]">
            <TriangleAlert aria-hidden />
            {errorMessage(inspect.error)}
          </p>
        )}
        {inspect.data && !inspect.data.exists && (
          <p className="flex items-center gap-2 text-sm text-red-ink [--icon:16px]">
            <TriangleAlert aria-hidden />
            Folder not found: <span className="mono">{inspect.data.path}</span>
          </p>
        )}
        {found && (
          <div className="flex flex-col gap-3 rounded-md bg-fill px-3.5 py-3">
            <div className="flex items-center gap-2 text-sm">
              <IconChip icon={Check} tone="green" size="xs" />
              <b className="font-semibold">Found</b>
              <span className="text-ink-2">{KIND_LABEL[found.suggestedKind]}</span>
            </div>
            <ProjectFacts inspection={found} />
          </div>
        )}
      </div>

      <MachineFolders machines={paired} paths={paths} onChange={setPaths} pcPath={path} />

      <div className="grid grid-cols-2 gap-3">
        <Field label="Name" htmlFor={`${id}-name`}>
          <Input
            id={`${id}-name`}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Folder name"
          />
        </Field>
        <Field label="Kind" htmlFor={`${id}-kind`}>
          <KindSelect id={`${id}-kind`} value={kind} onChange={setKind} />
        </Field>
      </div>
      <ExclusiveRow id={`${id}-excl`} checked={exclusive} onChange={setExclusive} />

      <div className="flex items-center gap-3">
        <Button variant="ghost" onClick={onDone}>
          Cancel
        </Button>
        <span className="flex-1" />
        <Button type="submit" variant="primary" disabled={!hasFolder || create.isPending}>
          <Plus aria-hidden />
          Add project
        </Button>
      </div>
    </form>
  );
}

/**
 * Edit a project's name, kind, folders, description, default routine, pull updates, machine check, Claude Project and
 * exclusive flag; remove it.
 */
export function EditProjectPanel({
  project,
  routines,
  open,
  onOpenChange,
}: {
  project: Project;
  routines: readonly Routine[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <ResponsivePanel
      open={open}
      onOpenChange={onOpenChange}
      title={
        <>
          Edit <ProjectName project={project} />
        </>
      }
    >
      <EditProjectForm project={project} routines={routines} onDone={() => onOpenChange(false)} />
    </ResponsivePanel>
  );
}

function EditProjectForm({
  project,
  routines,
  onDone,
}: {
  project: Project;
  routines: readonly Routine[];
  onDone: () => void;
}) {
  const id = useId();
  const machines = useMachines();
  const local = machineById(LOCAL_ID, machines);
  const paired = pairedMachines(machines);
  const [name, setName] = useState(project.name);
  const [kind, setKind] = useState(project.kind);
  const [path, setPath] = useState(project.path);
  const [paths, setPaths] = useState<Record<string, string>>(project.machinePaths ?? {});
  const [description, setDescription] = useState(project.description);
  const [exclusive, setExclusive] = useState(project.exclusive);
  const [routineId, setRoutineId] = useState(project.defaultRoutineId ?? "");
  const savedEvery = project.autoPull?.every ?? "never";
  const [every, setEvery] = useState<PullEvery>(savedEvery);
  const [check, setCheck] = useState(project.machineCheck ?? "");
  const [claude, setClaude] = useState(project.claudeProject ? claudeProjectUrl(project.claudeProject) : "");
  const [confirmRemove, setConfirmRemove] = useState(false);
  const update = useUpdateProject(project.id);
  const remove = useDeleteProject(project.id);
  // only the machines whose folder changed ("" removes it there)
  const changedPaths = Object.fromEntries(
    paired
      .map((m) => [m.id, (paths[m.id] ?? "").trim()] as const)
      .filter(([mid, p]) => p !== (project.machinePaths?.[mid] ?? "")),
  );
  const hasFolder = Boolean(path.trim()) || paired.some((m) => (paths[m.id] ?? "").trim());
  const pullChanged = !project.self && Boolean(path.trim()) && every !== savedEvery;
  // "" clears it; the Dull project has none
  const checkChanged = !project.self && check.trim() !== (project.machineCheck ?? "");
  // a link that isn't a claude.ai project's holds Save (the field says why); "" unlinks it
  const claudeId = claudeProjectId(claude);
  const claudeBad = Boolean(claude.trim()) && !claudeId;
  const claudeChanged = !claudeBad && (claudeId ?? undefined) !== project.claudeProject;
  const canSave = Boolean(name.trim()) && hasFolder && !claudeBad;

  return (
    <form
      className="flex flex-col gap-5"
      onSubmit={(e) => {
        e.preventDefault();
        if (!canSave || update.isPending) return;
        update.mutate(
          {
            name: name.trim(),
            kind,
            description: description.trim(),
            exclusive,
            defaultRoutineId: routineId || null,
            ...(path.trim() !== project.path ? { path: path.trim() } : {}),
            ...(Object.keys(changedPaths).length ? { machinePaths: changedPaths } : {}),
            ...(pullChanged ? { autoPull: { every } } : {}),
            ...(checkChanged ? { machineCheck: check.trim() } : {}),
            ...(claudeChanged ? { claudeProject: claudeId ?? "" } : {}),
          },
          { onSuccess: onDone },
        );
      }}
    >
      <div className="grid grid-cols-2 gap-3">
        <Field label="Name" htmlFor={`${id}-name`}>
          <Input id={`${id}-name`} value={name} onChange={(e) => setName(e.target.value)} required />
        </Field>
        <Field label="Kind" htmlFor={`${id}-kind`}>
          <KindSelect id={`${id}-kind`} value={kind} onChange={setKind} />
        </Field>
      </div>
      <Field
        label={paired.length ? `Folder on ${local.name}` : "Folder"}
        htmlFor={`${id}-path`}
        optional={paired.length > 0}
        hint={
          !hasFolder ? (
            <span className="text-red-ink">A project needs a folder on one computer</span>
          ) : undefined
        }
      >
        <Input
          id={`${id}-path`}
          value={path}
          onChange={(e) => setPath(e.target.value)}
          placeholder={pathPlaceholder(local)}
          spellCheck={false}
          className="font-mono text-[13px]"
        />
      </Field>
      <MachineFolders machines={paired} paths={paths} onChange={setPaths} pcPath={path} />
      <Field label="Description" htmlFor={`${id}-desc`} optional>
        <MarkdownTextarea
          id={`${id}-desc`}
          rows={2}
          className="min-h-11"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
        />
      </Field>
      <Field label="Default routine" htmlFor={`${id}-routine`} optional>
        <NativeSelect id={`${id}-routine`} value={routineId} onChange={(e) => setRoutineId(e.target.value)}>
          <option value="">None</option>
          {routinesForKind(kind, routines, project.defaultRoutineId).map((r) => (
            <option key={r.id} value={r.id}>
              {r.name}
              {r.archived ? " (archived)" : ""}
            </option>
          ))}
        </NativeSelect>
      </Field>
      <PullField
        id={`${id}-pull`}
        project={project}
        pcFolder={Boolean(path.trim())}
        every={every}
        onChange={setEvery}
      />
      {!project.self && (
        <Field
          label="Machine check"
          htmlFor={`${id}-check`}
          optional
          hint="Runs in the project folder on the computer a task migrates to; its output goes to the agent. Leave empty for none."
        >
          <Input
            id={`${id}-check`}
            value={check}
            onChange={(e) => setCheck(e.target.value)}
            placeholder="bun tools/doctor.mjs"
            spellCheck={false}
            autoComplete="off"
            className="font-mono text-[13px]"
          />
        </Field>
      )}
      <ClaudeProjectField
        id={`${id}-claude`}
        value={claude}
        saved={project.claudeProject}
        onChange={setClaude}
      />
      <ExclusiveRow id={`${id}-excl`} checked={exclusive} onChange={setExclusive} />
      <div className="flex flex-wrap items-center gap-3">
        <Button
          variant={confirmRemove ? "danger" : "ghost"}
          disabled={remove.isPending}
          onClick={() => {
            if (confirmRemove) {
              remove.mutate(undefined, { onSuccess: onDone, onError: () => setConfirmRemove(false) });
            } else {
              remove.reset();
              setConfirmRemove(true);
            }
          }}
        >
          {confirmRemove ? "Remove from Dull" : "Remove…"}
        </Button>
        <span className="flex-1" />
        <Button variant="ghost" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" disabled={!canSave || update.isPending}>
          Save
        </Button>
      </div>
      {confirmRemove && (
        <p className="text-xs text-ink-3">Only the project entry goes; the folders and their files stay.</p>
      )}
      {remove.isError && (
        <p role="alert" className="text-xs text-red-ink">
          {errorMessage(remove.error)}
        </p>
      )}
    </form>
  );
}
