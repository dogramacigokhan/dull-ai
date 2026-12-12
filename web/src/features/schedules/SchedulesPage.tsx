import type { Schedule } from "@shared/types";
import { CalendarPlus, CalendarSync, ChevronDown, Info, TriangleAlert } from "lucide-react";
import { useState } from "react";
import { useSearchParams } from "react-router";
import { Card } from "@/components/Card";
import { EmptyState } from "@/components/EmptyState";
import { IconChip } from "@/components/IconChip";
import { PROJECT_ICON } from "@/components/labels";
import { Page, PageHeader } from "@/components/PageHeader";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { errorMessage } from "@/lib/api";
import { machinesOf } from "@/lib/machines";
import { useAppState } from "@/lib/state";
import { useNow } from "@/lib/useNow";
import { scheduleSections } from "./model";
import { ScheduleCard } from "./ScheduleCard";
import { ScheduleEditor } from "./ScheduleEditor";

/** The editor: open or closing, on a new schedule (none) or one (kept while it closes, so its title doesn't flip). */
interface Editing {
  open: boolean;
  schedule?: Schedule;
}

/**
 * /schedules (Library › Schedules; PRODUCT §44): the scheduled jobs by project, each a card with its switch and ⋯ menu;
 * New schedule / a card's name or facts open the editor. `?job=<id>` (a task's "Scheduled" tag) outlines that job.
 */
export function SchedulesPage() {
  const state = useAppState((s) => ({
    schedules: s.schedules ?? [],
    projects: s.projects,
    routines: s.routines,
    tasks: s.tasks,
    machines: machinesOf(s),
  }));
  const now = useNow(60_000);
  const [params] = useSearchParams();
  const focusedId = params.get("job");
  const [editing, setEditing] = useState<Editing>({ open: false });

  const projects = state.data?.projects ?? [];
  const newButton = (
    <Button variant="primary" onClick={() => setEditing({ open: true })} disabled={!state.data}>
      <CalendarPlus aria-hidden />
      New schedule
    </Button>
  );

  let body;
  if (state.isPending) {
    body = (
      <div className="grid grid-cols-1 gap-3 min-[900px]:grid-cols-2 min-[900px]:gap-4">
        {[0, 1].map((i) => (
          <Skeleton key={i} className="h-56 rounded-lg" />
        ))}
      </div>
    );
  } else if (state.isError) {
    body = (
      <Card>
        <EmptyState
          icon={TriangleAlert}
          tone="red"
          title="Couldn't load the schedules"
          action={<Button onClick={() => void state.refetch()}>Retry</Button>}
        >
          {errorMessage(state.error)}
        </EmptyState>
      </Card>
    );
  } else if (state.data.schedules.length === 0) {
    body = (
      <Card>
        <EmptyState icon={CalendarSync} title="No scheduled jobs yet" action={newButton}>
          A job checks a project on a cadence (errors, store reviews, SDK updates) and files what it finds as
          tasks.
        </EmptyState>
      </Card>
    );
  } else {
    const { schedules, routines, tasks, machines } = state.data;
    body = scheduleSections(schedules, projects).map(({ projectId, project, schedules: mine }) => {
      const headingId = `schedules-project-${projectId}`;
      return (
        <section key={projectId} aria-labelledby={headingId} className="flex min-w-0 flex-col gap-4">
          <div className="flex min-h-8 items-center gap-2.5">
            <IconChip icon={project ? PROJECT_ICON[project.kind] : CalendarSync} size="sm" />
            <h2 id={headingId} className="truncate text-xl font-[650] tracking-[-0.015em]">
              {project?.name ?? "Unknown project"}
            </h2>
          </div>
          <div className="grid grid-cols-1 gap-3 min-[900px]:grid-cols-2 min-[900px]:gap-4">
            {mine.map((s) => (
              <ScheduleCard
                key={s.id}
                schedule={s}
                routines={routines}
                machines={machines}
                tasks={tasks}
                now={now}
                focused={s.id === focusedId}
                onEdit={() => setEditing({ open: true, schedule: s })}
              />
            ))}
          </div>
        </section>
      );
    });
  }

  const list = state.data?.schedules ?? [];
  const on = list.filter((s) => s.enabled).length;
  // the live schedule (a run or a toggle may land while the editor is open)
  const edited = editing.schedule && (list.find((s) => s.id === editing.schedule?.id) ?? editing.schedule);
  return (
    <Page>
      <PageHeader
        title="Schedules"
        meta={
          list.length > 0 && (
            <>
              <span>
                <b className="num font-semibold text-ink">{on}</b> on
              </span>
              {list.length > on && (
                <span>
                  <b className="num font-semibold text-ink">{list.length - on}</b> off
                </span>
              )}
            </>
          )
        }
        actions={newButton}
      />
      {body}
      {list.length > 0 && <HowJobsRun />}
      <ScheduleEditor
        open={editing.open}
        onOpenChange={(open) => setEditing((e) => ({ ...e, open }))}
        schedule={edited}
        projectId={projects.length === 1 ? projects[0]?.id : undefined}
      />
    </Page>
  );
}

/** "How jobs run", collapsed (PRODUCT §44 in four points). */
function HowJobsRun() {
  return (
    <details className="group rounded-lg bg-surface shadow-md">
      <summary className="flex min-h-12 cursor-pointer list-none items-center gap-2.5 px-4 text-[14px] font-semibold text-ink [--icon:17px] lg:px-5 [&::-webkit-details-marker]:hidden">
        <Info aria-hidden className="text-ink-3" />
        How jobs run
        <ChevronDown
          aria-hidden
          className="ml-auto text-ink-3 transition-transform duration-(--dur-2) group-open:rotate-180"
        />
      </summary>
      <ol className="flex list-decimal flex-col gap-2 pr-4 pb-4 pl-9 text-[13px] leading-normal text-ink-2 lg:pr-5 lg:pl-10 [&_b]:font-semibold [&_b]:text-ink">
        <li>
          <b>On time, in line.</b> At each time a task starts in the project; while other work of the project
          runs on that computer it waits, then starts by itself. In the server's time zone.
        </li>
        <li>
          <b>Never two at once.</b> While the last run is unfinished a time is skipped, and the card says why.
          After downtime a missed time runs once.
        </li>
        <li>
          <b>Look, don't fix.</b> A run checks and files each finding as a task (at most 5, never one already
          open); those tasks do the work. Its notes carry what it learned to the next run.
        </li>
        <li>
          <b>Quiet when all is well.</b> A run that finds nothing sends no push; one that files tasks or fails
          does.
        </li>
      </ol>
    </details>
  );
}
