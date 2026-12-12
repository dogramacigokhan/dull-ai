import type { Machine, Project, Routine, Task } from "@shared/types";
import { stepCounts, usedIn } from "@shared/routineTree";
import {
  Archive,
  ArchiveRestore,
  ChevronLeft,
  Copy,
  Ellipsis,
  FileText,
  Layers,
  Pencil,
  Play,
  SearchX,
  TriangleAlert,
  WandSparkles,
} from "lucide-react";
import { useState, type ReactNode } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { Card } from "@/components/Card";
import { EmptyState } from "@/components/EmptyState";
import { Page, PageHeader } from "@/components/PageHeader";
import { Section } from "@/components/Section";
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
import { Skeleton } from "@/components/ui/skeleton";
import { errorMessage } from "@/lib/api";
import { duration, stamp } from "@/lib/format";
import { machinesOf } from "@/lib/machines";
import { useAppState } from "@/lib/state";
import { useNow } from "@/lib/useNow";
import { useArchiveRoutine, useCreateRoutine, useOptimize, useUpdateRoutine } from "./api";
import { BuildBinding } from "./BuildBinding";
import { FavoriteButton } from "./FavoriteButton";
import { CATEGORY_LABEL, finishedRuns, openSuggestions, optimizationsFor, routineNumbers } from "./model";
import { OptimizerSection } from "./OptimizerSection";
import { Guidelines, RecentRuns, Versions, WhenToUse } from "./RoutineAbout";
import { RoutineFormPanel } from "./RoutineForm";
import { RoutineStepTree } from "./RoutineStepTree";
import { EditStepsPanel } from "./RoutineSteps";
import { SuggestionCard } from "./SuggestionCard";

const backLink = (
  <Link
    to="/routines"
    className="-ml-1.5 inline-flex min-h-8 items-center gap-1 self-start rounded-full pr-2 text-sm font-medium text-ink-2 hover:text-ink"
  >
    <ChevronLeft aria-hidden />
    Routines
  </Link>
);

/** /routines/:id (mock routine-detail.html): steps, agent suggestions, optimizer, when to use, versions, runs. */
export function RoutineDetailPage() {
  const { id = "" } = useParams();
  const state = useAppState((s) => ({
    routine: s.routines.find((r) => r.id === id) ?? null,
    tasks: s.tasks,
    projects: s.projects,
    routines: s.routines,
    machines: machinesOf(s),
  }));

  if (state.isPending) {
    return (
      <Page>
        <PageHeader eyebrow={backLink} title={<Skeleton className="h-9 w-56" />} />
        <Skeleton className="h-24 rounded-lg" />
        <Skeleton className="h-64 rounded-lg" />
      </Page>
    );
  }
  if (state.isError || !state.data.routine) {
    return (
      <Page narrow>
        <PageHeader eyebrow={backLink} title="Routine" />
        <Card>
          {state.isError ? (
            <EmptyState
              icon={TriangleAlert}
              tone="red"
              title="Couldn't load the routine"
              action={<Button onClick={() => void state.refetch()}>Retry</Button>}
            >
              {errorMessage(state.error)}
            </EmptyState>
          ) : (
            <EmptyState
              icon={SearchX}
              title="Routine not found"
              action={
                <Button asChild>
                  <Link to="/routines">All routines</Link>
                </Button>
              }
            />
          )}
        </Card>
      </Page>
    );
  }
  // key: a different routine starts with fresh panels and drafts
  return (
    <RoutineDetail
      key={id}
      routine={state.data.routine}
      tasks={state.data.tasks}
      projects={state.data.projects}
      routines={state.data.routines}
      machines={state.data.machines}
    />
  );
}

function RoutineDetail({
  routine,
  tasks,
  projects,
  routines,
  machines,
}: {
  routine: Routine;
  tasks: Task[];
  projects: Project[];
  routines: Routine[];
  machines: Machine[];
}) {
  const now = useNow(60_000);
  const navigate = useNavigate();
  const [editingSteps, setEditingSteps] = useState(false);
  const [editingAbout, setEditingAbout] = useState(false);
  const optimize = useOptimize();
  const archive = useArchiveRoutine(routine.id);
  const unarchive = useUpdateRoutine(routine.id);
  const duplicate = useCreateRoutine();

  const numbers = routineNumbers(routine, tasks);
  const suggestions = openSuggestions(routine.id, tasks);
  const runs = finishedRuns(routine.id, tasks);
  const proposals = optimizationsFor(routine.id, tasks);
  const recent = tasks
    .filter((t) => t.routine?.routineId === routine.id && t.status !== "draft")
    .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, 5);
  const projectOf = (projectId: string | null) => projects.find((p) => p.id === projectId);
  const counts = stepCounts(routine.steps);
  const parents = usedIn(routine.id, routines);

  const runOptimizer = () => {
    const last = runs[0];
    if (last) optimize.mutate(last.id);
    document.getElementById("optimizer")?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  return (
    <Page>
      <PageHeader
        stack
        eyebrow={backLink}
        title={
          <>
            {routine.name}
            <span className="ml-2 font-mono text-[17px] font-medium tracking-[-0.01em] text-ink-3">
              v{routine.version}
            </span>
            <FavoriteButton routine={routine} className="-my-2 ml-1 align-middle lg:ml-1.5" />
          </>
        }
        meta={
          <>
            <Tag>{CATEGORY_LABEL[routine.category]}</Tag>
            {routine.archived && <Tag tone="amber">Archived</Tag>}
            {numbers.running > 0 && (
              <span className="inline-flex items-center gap-1.5">
                <StatusDot status="running" />
                <b className="num">{numbers.running}</b> running
              </span>
            )}
            {numbers.suggestions > 0 && (
              <a href="#suggestions" className="hover:text-ink">
                <b className="num">{numbers.suggestions}</b>{" "}
                {numbers.suggestions === 1 ? "suggestion" : "suggestions"}
              </a>
            )}
            <span>
              <b className="num">{counts.steps}</b> {counts.steps === 1 ? "step" : "steps"}
            </span>
            {counts.parallel > 0 && (
              <span>
                <b className="num">{counts.parallel}</b> parallel
              </span>
            )}
            {counts.scripted > 0 && (
              <span>
                <b className="num">{counts.scripted}</b> scripted
              </span>
            )}
            {counts.nested > 0 && (
              <span>
                <b className="num">{counts.nested}</b> nested
              </span>
            )}
            <span>
              v{routine.version} since <b>{stamp(routine.versionAt ?? routine.updatedAt, now)}</b>
            </span>
          </>
        }
        actions={
          <>
            <Button variant="primary" asChild>
              <Link to="/new">
                <Play aria-hidden />
                Use for a task
              </Link>
            </Button>
            <Button
              onClick={runOptimizer}
              disabled={!runs.length || optimize.isPending}
              title={runs.length ? undefined : "Run it on a task first"}
            >
              <WandSparkles aria-hidden />
              {optimize.isPending ? "Optimizing…" : "Optimize"}
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button size="icon" className="bg-fill" aria-label="Routine actions">
                  <Ellipsis aria-hidden />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onSelect={() => setEditingSteps(true)}>
                  <Pencil aria-hidden />
                  Edit steps
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => setEditingAbout(true)}>
                  <FileText aria-hidden />
                  Edit details
                </DropdownMenuItem>
                <DropdownMenuItem
                  disabled={duplicate.isPending}
                  onSelect={() =>
                    duplicate.mutate(
                      {
                        name: `${routine.name}-copy`,
                        category: routine.category,
                        whenToUse: routine.whenToUse,
                        steps: routine.steps,
                        guidelines: routine.guidelines,
                        projectKinds: routine.projectKinds,
                        tags: routine.tags ?? [],
                      },
                      { onSuccess: (r) => void navigate(`/routines/${encodeURIComponent(r.id)}`) },
                    )
                  }
                >
                  <Copy aria-hidden />
                  Duplicate
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                {routine.archived ? (
                  <DropdownMenuItem
                    disabled={unarchive.isPending}
                    onSelect={() => unarchive.mutate({ archived: false })}
                  >
                    <ArchiveRestore aria-hidden />
                    Restore to the library
                  </DropdownMenuItem>
                ) : (
                  <DropdownMenuItem
                    variant="destructive"
                    disabled={archive.isPending}
                    onSelect={() =>
                      archive.mutate(undefined, { onSuccess: () => void navigate("/routines") })
                    }
                  >
                    <Archive aria-hidden />
                    Archive
                  </DropdownMenuItem>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          </>
        }
      />

      <div className="grid gap-8 min-[1240px]:grid-cols-[minmax(0,1fr)_340px] min-[1240px]:items-start min-[1240px]:gap-10">
        <div className="flex min-w-0 flex-col gap-8">
          <Card aria-label="Stats" className="grid grid-cols-4 gap-3">
            <Stat
              label="Runs"
              value={String(routine.stats.runs)}
              sub={numbers.running ? `${numbers.running} running` : undefined}
            />
            <Stat
              label="Success"
              value={numbers.success === null ? "–" : String(Math.round(numbers.success * 100))}
              unit={numbers.success === null ? undefined : "%"}
              sub={routine.stats.failed ? `${routine.stats.failed} failed` : undefined}
            />
            <Stat
              label="Avg"
              value={numbers.avgMs === null ? "–" : duration(numbers.avgMs)}
              sub={
                numbers.minMs !== null && numbers.maxMs !== null && numbers.minMs !== numbers.maxMs
                  ? `${duration(numbers.minMs)}–${duration(numbers.maxMs)}`
                  : undefined
              }
            />
            <Stat
              label="Suggestions"
              value={String(suggestions.length)}
              sub={proposals.length ? `+ v${routine.version + 1} plan` : undefined}
            />
          </Card>

          {parents.length > 0 && (
            <dl className="-mb-3 flex flex-wrap items-center gap-x-4 gap-y-2">
              <dt className="text-sm text-ink-3">Used in</dt>
              <dd className="flex min-w-0 flex-wrap gap-2">
                {parents.map((p) => (
                  <Link
                    key={p.routine.id}
                    to={`/routines/${encodeURIComponent(p.routine.id)}`}
                    className="group/chip inline-flex min-h-[34px] max-w-full items-center gap-1.5 rounded-full bg-fill px-3.5 text-[13px] font-[550] text-ink-2 transition-colors duration-(--dur-1) [--icon:15px] hover:bg-fill-2 hover:text-ink"
                  >
                    <Layers aria-hidden className="flex-none" />
                    <span className="truncate">{p.routine.name}</span>
                    <span className="flex-none font-mono text-[11.5px] font-medium tracking-[-0.01em] text-ink-3 group-hover/chip:text-ink-2">
                      {p.version ? `pins v${p.version}` : "latest"}
                    </span>
                  </Link>
                ))}
              </dd>
            </dl>
          )}

          <BuildBinding routine={routine} projects={projects} machines={machines} />

          <Section
            id="steps-h"
            title="Steps"
            count={routine.steps.length}
            action={
              <Button size="sm" variant="ghost" onClick={() => setEditingSteps(true)}>
                <Pencil aria-hidden />
                Edit
              </Button>
            }
          >
            <Card className="px-2 py-2.5 lg:px-2 lg:py-2.5">
              {routine.steps.length ? (
                <RoutineStepTree routine={routine} />
              ) : (
                <EmptyState
                  title="No steps yet"
                  action={<Button onClick={() => setEditingSteps(true)}>Add steps</Button>}
                />
              )}
            </Card>
          </Section>

          {suggestions.length > 0 && (
            <div id="suggestions" className="scroll-mt-32">
              <Section id="sugg-h" title="Agent suggestions" count={suggestions.length}>
                <div className="flex flex-col gap-3">
                  {suggestions.map(({ task, suggestion }) => (
                    <SuggestionCard
                      key={suggestion.id}
                      routine={routine}
                      task={task}
                      suggestion={suggestion}
                      project={projectOf(task.projectId)}
                      now={now}
                    />
                  ))}
                </div>
              </Section>
            </div>
          )}

          <OptimizerSection
            routine={routine}
            tasks={tasks}
            lastRun={runs[0] ?? null}
            optimize={optimize}
            now={now}
          />
        </div>

        <aside aria-label="About this routine" className="flex min-w-0 flex-col gap-8">
          <WhenToUse routine={routine} onEdit={() => setEditingAbout(true)} />
          <Guidelines routine={routine} onEdit={() => setEditingAbout(true)} />
          <Versions routine={routine} tasks={tasks} proposed={proposals.length > 0} now={now} />
          <RecentRuns tasks={recent} projects={projects} />
        </aside>
      </div>

      <EditStepsPanel routine={routine} open={editingSteps} onOpenChange={setEditingSteps} />
      <RoutineFormPanel routine={routine} open={editingAbout} onOpenChange={setEditingAbout} />
    </Page>
  );
}

function Stat({ label, value, unit, sub }: { label: string; value: string; unit?: string; sub?: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <span className="text-xs font-[550] text-ink-3">{label}</span>
      <span className="truncate font-mono text-2xl leading-[1.15] font-semibold tracking-[-0.04em] text-ink tabular-nums">
        {value}
        {unit && <small className="ml-0.5 text-[13px] font-medium tracking-normal text-ink-3">{unit}</small>}
      </span>
      {sub && <span className="truncate text-xs text-ink-3">{sub}</span>}
    </div>
  );
}
