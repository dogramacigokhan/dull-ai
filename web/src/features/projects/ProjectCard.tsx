import { folderOn } from "@shared/folders";
import type { Capability, Machine, Project, Routine, Task } from "@shared/types";
import { ListChecks, Lock, Pencil, ScanSearch, TriangleAlert } from "lucide-react";
import { Link } from "react-router";
import { IconChip } from "@/components/IconChip";
import { InfoTip } from "@/components/InfoTip";
import { PROJECT_ICON } from "@/components/labels";
import { MachineBadge } from "@/components/MachineBadge";
import { Markdown } from "@/components/Markdown";
import { StatusPill } from "@/components/StatusPill";
import { Tag } from "@/components/Tag";
import { Button } from "@/components/ui/button";
import { errorMessage } from "@/lib/api";
import { stamp } from "@/lib/format";
import { pairedMachines, projectMachines } from "@/lib/machines";
import type { PullLine } from "@/lib/pull";
import { cn } from "@/lib/utils";
import { useInspectProject } from "./api";
import { ProjectFacts } from "./Facts";
import { KIND_LABEL, projectNumbers, toolsFor, usualRoutine } from "./model";
import { EditProjectPanel } from "./ProjectForm";

/**
 * The mock's .project-card: kind, path, live counts, what agents see there (the last Inspect), actions. `editing` = its
 * edit panel is open (the page keeps it in the URL).
 */
export function ProjectCard({
  project,
  tasks,
  routines,
  capabilities,
  machines,
  pull,
  now,
  editing,
  onEditingChange,
}: {
  project: Project;
  tasks: readonly Task[];
  routines: readonly Routine[];
  capabilities: readonly Capability[];
  machines: readonly Machine[];
  /** Its auto-pull line while pulling is on (projectPullLine). */
  pull: PullLine | null;
  now: Date;
  editing: boolean;
  onEditingChange: (open: boolean) => void;
}) {
  const inspect = useInspectProject();
  // Inspect runs on this PC's folder only (docs/MACHINES.md §1)
  const onPc = Boolean(project.path);
  // its folder on each computer; one plain path line until a machine is paired
  const folders = pairedMachines(machines).length
    ? projectMachines(project, machines).map((m) => ({ machine: m, path: folderOn(project, m.id) ?? "" }))
    : null;
  const n = projectNumbers(project.id, tasks);
  // The server stores every Inspect on the project (SSE "project"); the mutation's answer only bridges the gap.
  const fresh = inspect.data?.path.toLowerCase() === project.path.toLowerCase() ? inspect.data : null;
  const inspection = project.inspection ?? fresh;
  const defaultRoutine = routines.find((r) => r.id === project.defaultRoutineId) ?? null;

  return (
    <article className="flex min-w-0 flex-col gap-4 rounded-lg bg-surface p-4 shadow-md lg:p-5">
      <header className="flex min-w-0 items-center gap-3">
        <IconChip icon={PROJECT_ICON[project.kind]} size="lg" />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <h2 className="flex min-w-0 items-center gap-2 text-lg leading-[1.25] font-[650] tracking-[-0.015em]">
            <span className="truncate">{project.name}</span>
            {project.exclusive && (
              <>
                <Tag icon={Lock}>Exclusive</Tag>
                <InfoTip label="What exclusive means">One agent at a time; other tasks queue.</InfoTip>
              </>
            )}
          </h2>
          <p className="truncate text-sm text-ink-2">{KIND_LABEL[project.kind]}</p>
          {!folders && <FolderPath path={project.path} />}
        </div>
      </header>
      {folders && (
        <ul aria-label="Folders" className="-mt-1 flex flex-col gap-1.5">
          {folders.map((f) => (
            <li key={f.machine.id} className="flex min-w-0 items-center gap-2">
              <MachineBadge machine={f.machine} className="flex-none" />
              <FolderPath path={f.path} />
            </li>
          ))}
        </ul>
      )}

      {(n.needsYou > 0 || n.running > 0 || n.queued > 0) && (
        <div className="flex flex-wrap items-center gap-1.5">
          {n.needsYou > 0 && (
            <StatusPill status="waiting">
              {n.needsYou} {n.needsYou === 1 ? "needs" : "need"} you
            </StatusPill>
          )}
          {n.running > 0 && <StatusPill status="running">{n.running} running</StatusPill>}
          {n.queued > 0 && <StatusPill status="queued">{n.queued} queued</StatusPill>}
        </div>
      )}
      {project.description && (
        <p className="line-clamp-2 text-[14px] text-ink-2">
          <Markdown inline>{project.description}</Markdown>
        </p>
      )}

      <ProjectFacts
        inspection={inspection?.exists ? inspection : null}
        tools={toolsFor(project, capabilities)}
        routine={defaultRoutine ?? usualRoutine(project.id, tasks, routines)}
        routineIsDefault={!!defaultRoutine}
      />
      {!inspection && !inspect.isError && (
        <p className="-mt-2 text-xs text-ink-3">
          {onPc
            ? "Inspect to see its guidelines, skills, sub-agents and MCP."
            : "Inspect runs on this computer only; this project has no folder here."}
        </p>
      )}
      {inspection && !inspection.exists && (
        <p className="-mt-2 flex items-center gap-1.5 text-xs text-red-ink [--icon:14px]">
          <TriangleAlert aria-hidden />
          Folder not found
        </p>
      )}
      {inspection?.exists && project.inspection && (
        <p className="-mt-2 text-xs text-ink-3">Inspected {stamp(project.inspection.at, now)}</p>
      )}
      {inspect.isError && <p className="-mt-2 text-xs text-red-ink">{errorMessage(inspect.error)}</p>}
      {pull && (
        <p
          data-tone={pull.tone}
          className={cn("-mt-2 truncate text-xs", pull.tone ? "text-tone-ink" : "text-ink-3")}
          title={pull.text}
        >
          {pull.text}
        </p>
      )}

      <footer className="mt-auto flex flex-wrap items-center gap-2">
        <Button size="sm" asChild>
          <Link to="/tasks">
            <ListChecks aria-hidden />
            Tasks <span className="num text-ink-3">{n.total}</span>
          </Link>
        </Button>
        {onPc && (
          <Button size="sm" disabled={inspect.isPending} onClick={() => inspect.mutate(project.path)}>
            <ScanSearch aria-hidden />
            {inspect.isPending ? "Inspecting…" : "Inspect"}
          </Button>
        )}
        <Button size="sm" variant="ghost" onClick={() => onEditingChange(true)}>
          <Pencil aria-hidden />
          Edit
        </Button>
        <span className="ml-auto text-xs text-ink-3">Added {stamp(project.createdAt, now)}</span>
      </footer>

      <EditProjectPanel project={project} routines={routines} open={editing} onOpenChange={onEditingChange} />
    </article>
  );
}

function FolderPath({ path }: { path: string }) {
  return (
    <p
      className="min-w-0 truncate font-mono text-[12px] font-medium tracking-[-0.01em] text-ink-3"
      title={path}
    >
      {path}
    </p>
  );
}
