import type { Machine, Project, Routine, Task } from "@shared/types";
import { ChevronDown, Info, Package, TriangleAlert, ZapOff } from "lucide-react";
import { Card } from "@/components/Card";
import { EmptyState } from "@/components/EmptyState";
import { IconChip } from "@/components/IconChip";
import { PROJECT_ICON } from "@/components/labels";
import { Page, PageHeader } from "@/components/PageHeader";
import { StatusDot } from "@/components/StatusDot";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { errorMessage } from "@/lib/api";
import { isPaired, machineById, machinesOf, machineStatus } from "@/lib/machines";
import { useAppState } from "@/lib/state";
import { useNow } from "@/lib/useNow";
import { BuildLauncher } from "./BuildLauncher";
import { BuildList } from "./BuildList";
import { buildCounts, routineBuilds } from "./model";

/**
 * /builds (mock builds.html; PRODUCT §18): one section per project with build routines (Routine.build), each routine a
 * launcher generated from its params beside its latest builds. Builds run scripts only: no agent, no tokens.
 */
export function BuildsPage() {
  const state = useAppState((s) => ({
    routines: s.routines.filter((r) => r.build && !r.archived),
    projects: s.projects,
    tasks: s.tasks,
    machines: machinesOf(s),
  }));
  const now = useNow();

  if (state.isPending || state.isError) {
    return (
      <Page>
        <PageHeader title="Builds" />
        {state.isPending ? (
          <div className="grid gap-8 min-[1100px]:grid-cols-[minmax(0,440px)_minmax(0,1fr)]">
            <Skeleton className="h-[520px] rounded-lg" />
            <Skeleton className="h-64 rounded-lg" />
          </div>
        ) : (
          <Card>
            <EmptyState
              icon={TriangleAlert}
              tone="red"
              title="Couldn't load the builds"
              action={<Button onClick={() => void state.refetch()}>Retry</Button>}
            >
              {errorMessage(state.error)}
            </EmptyState>
          </Card>
        )}
      </Page>
    );
  }

  const { routines, projects, tasks, machines } = state.data;
  const sections = projectSections(routines, projects);
  const counts = buildCounts(tasks, new Set(routines.map((r) => r.id)));
  const buildMachines = [...new Set(routines.map((r) => r.build?.machineId ?? "local"))]
    .map((id) => machineById(id, machines))
    .filter(isPaired);

  return (
    <Page>
      <PageHeader
        title="Builds"
        meta={
          routines.length > 0 && (
            <>
              {buildMachines.map((m) => (
                <MachineStat key={m.id} machine={m} now={now} />
              ))}
              <span>
                <b className="num font-semibold text-ink">{counts.building}</b> building ·{" "}
                <b className="num font-semibold text-ink">{counts.waiting}</b> waiting
              </span>
              <span
                data-tone="green"
                className="inline-flex h-6 items-center gap-1.5 rounded-full bg-[color-mix(in_oklab,var(--tone)_15%,transparent)] pr-2.5 pl-2 text-xs leading-none font-semibold whitespace-nowrap text-tone-ink [--icon:13px]"
              >
                <ZapOff aria-hidden />
                No agent, 0 tokens
              </span>
            </>
          )
        }
      />
      {sections.length === 0 ? (
        <Card>
          <EmptyState icon={Package} title="No build routines yet">
            An agent can make one: save_routine with params and build.
          </EmptyState>
        </Card>
      ) : (
        sections.map(({ projectId, project, routines: mine }) => (
          <ProjectSection
            key={projectId}
            projectId={projectId}
            project={project}
            routines={mine}
            tasks={tasks}
            machines={machines}
            now={now}
          />
        ))
      )}
      {sections.length > 0 && <HowItRuns />}
    </Page>
  );
}

/** Build routines by project (the projects' order; routines by name). A routine whose project is gone keeps its own. */
function projectSections(routines: readonly Routine[], projects: readonly Project[]) {
  const byProject = new Map<string, Routine[]>();
  for (const r of routines.toSorted((a, b) => a.name.localeCompare(b.name))) {
    const id = r.build?.projectId ?? "";
    byProject.set(id, [...(byProject.get(id) ?? []), r]);
  }
  const order = (id: string) => {
    const i = projects.findIndex((p) => p.id === id);
    return i < 0 ? projects.length : i;
  };
  return [...byProject.entries()]
    .toSorted(([a], [b]) => order(a) - order(b))
    .map(([projectId, mine]) => ({
      projectId,
      project: projects.find((p) => p.id === projectId),
      routines: mine,
    }));
}

function MachineStat({ machine, now }: { machine: Machine; now: Date }) {
  const status = machineStatus(machine, now);
  return (
    <span className="inline-flex items-center gap-1.5" title={status.label}>
      <StatusDot tone={status.tone} />
      {machine.name} {machine.status}
    </span>
  );
}

function ProjectSection({
  projectId,
  project,
  routines,
  tasks,
  machines,
  now,
}: {
  projectId: string;
  project: Project | undefined;
  routines: Routine[];
  tasks: Task[];
  machines: Machine[];
  now: Date;
}) {
  const headingId = `builds-project-${projectId}`;
  return (
    <section aria-labelledby={headingId} className="flex min-w-0 flex-col gap-4">
      <div className="flex min-h-8 items-center gap-2.5">
        <IconChip icon={project ? PROJECT_ICON[project.kind] : Package} size="sm" />
        <h2 id={headingId} className="truncate text-xl font-[650] tracking-[-0.015em]">
          {project?.name ?? "Unknown project"}
        </h2>
      </div>
      {routines.map((r) => {
        const machine = machineById(r.build?.machineId ?? "local", machines);
        return (
          <div
            key={r.id}
            className="grid items-start gap-8 min-[1100px]:grid-cols-[minmax(0,440px)_minmax(0,1fr)]"
          >
            <BuildLauncher
              routine={r}
              project={project}
              machine={machine}
              machines={machines}
              tasks={tasks}
              now={now}
            />
            <BuildList
              routine={r}
              builds={routineBuilds(tasks, r.id)}
              tasks={tasks}
              machine={machine}
              now={now}
            />
          </div>
        );
      })}
    </section>
  );
}

/** "How it runs", collapsed: the four points the owner reviewed in the mock. */
function HowItRuns() {
  return (
    <details className="group rounded-lg bg-surface shadow-md">
      <summary className="flex min-h-12 cursor-pointer list-none items-center gap-2.5 px-4 text-[14px] font-semibold text-ink [--icon:17px] lg:px-5 [&::-webkit-details-marker]:hidden">
        <Info aria-hidden className="text-ink-3" />
        How it runs
        <ChevronDown
          aria-hidden
          className="ml-auto text-ink-3 transition-transform duration-(--dur-2) group-open:rotate-180"
        />
      </summary>
      <ol className="flex list-decimal flex-col gap-2 pr-4 pb-4 pl-9 text-[13px] leading-normal text-ink-2 lg:pr-5 lg:pl-10 [&_b]:font-semibold [&_b]:text-ink">
        <li>
          <b>No agent.</b> The build computer runs the routine's scripts, one step after another. A failure
          stops there and you get a push; <b>Ask an agent</b> is your call.
        </li>
        <li>
          <b>Branch.</b> The build uses the branch you pick as it is on GitHub: commits that are only on this
          computer are not in it.
        </li>
        <li>
          <b>Agents</b> start the same build with one tool call (start_build) and the same choices; nothing
          after that call uses tokens.
        </li>
        <li>
          <b>One at a time.</b> In a project that runs one task at a time, builds and its other tasks on that
          computer take turns (they share its Unity Editor, for example).
        </li>
      </ol>
    </details>
  );
}
