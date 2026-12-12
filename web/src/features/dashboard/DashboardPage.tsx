import { useQuery } from "@tanstack/react-query";
import { ChevronRight, CircleAlert, LayoutList, RotateCw, Workflow } from "lucide-react";
import { useMemo } from "react";
import { Link } from "react-router";
import { AttentionMark } from "@/components/AttentionMark";
import { NeedsYouCard } from "@/components/NeedsYouCard";
import { EmptyState } from "@/components/EmptyState";
import { Page, PageHeader } from "@/components/PageHeader";
import { Segmented } from "@/components/Segmented";
import { StatusDot } from "@/components/StatusDot";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useTaskParam } from "@/features/task-panel";
import { extNeedsCount, Slot, slotFilled } from "@/ext";
import { errorMessage } from "@/lib/api";
import { jobsCount } from "@/lib/integrations";
import { loginLimit } from "@/lib/planLimit";
import { stateQuery, useMachines } from "@/lib/state";
import { askerName, needsItems } from "@/lib/tasks";
import { useMediaQuery } from "@/lib/useMediaQuery";
import { useNow } from "@/lib/useNow";
import { oneOf, usePref } from "@/lib/usePref";
import { LiveGraph } from "./LiveGraph";
import { LiveTree } from "./LiveTree";
import { MachinesChip } from "./MachinesChip";
import { fleetFinished, groupLive } from "./model";
import { PlanLimitCard } from "./PlanLimitCard";
import { PlanUsage } from "./PlanUsage";
import { SystemRows } from "./SystemRows";

/** The graph needs room for four columns (DESIGN §7); narrower screens pick tiles or graph. */
const WIDE = "(min-width: 1200px)";
const LIVE_VIEWS = [
  { value: "tiles", label: "Tiles", icon: LayoutList },
  { value: "graph", label: "Graph", icon: Workflow },
] as const;
const isLiveView = oneOf(LIVE_VIEWS.map((v) => v.value));

/** / — what needs the owner, the live work of every project and computer, their system stats. `?task=<id>` opens the node panel. */
export function DashboardPage() {
  const state = useQuery(stateQuery);
  const now = useNow();
  const wide = useMediaQuery(WIDE);
  const [liveView, setLiveView] = usePref("dashboard.live-view", "tiles", isLiveView);
  const showGraph = wide || liveView === "graph";
  const selectedTaskId = useTaskParam().taskId;
  const { projects, tasks, agents } = state.data ?? {};
  const machines = useMachines();

  const groups = useMemo(
    () =>
      projects && tasks && agents
        ? groupLive(
            projects,
            tasks,
            agents,
            now,
            machines.map((m) => m.id),
          )
        : null,
    [projects, tasks, agents, now, machines],
  );
  const items = useMemo(() => (tasks ? needsItems(tasks) : []), [tasks]);

  if (state.isPending) return <DashboardSkeleton />;
  if (!state.data || !groups) {
    return (
      <Page>
        <PageHeader title="Dashboard" />
        <EmptyState
          icon={CircleAlert}
          tone="red"
          title="Couldn't load the dashboard"
          action={
            <Button onClick={() => void state.refetch()}>
              <RotateCw aria-hidden />
              Retry
            </Button>
          }
        >
          {errorMessage(state.error)}
        </EmptyState>
      </Page>
    );
  }

  const allTasks = state.data.tasks;
  // the login at its plan limit while it holds a task; an extension shows its own cards instead ("dashboard.needs")
  const limit = slotFilled("dashboard.needs") ? undefined : loginLimit(state.data.usage, allTasks, now);
  const extraNeeds = extNeedsCount(state.data, "dashboard") + (limit ? 1 : 0);
  const count = (pred: (t: (typeof allTasks)[number]) => boolean) => allTasks.filter(pred).length;
  const running = count((t) => t.status === "running" && t.pending.length === 0);
  const needs = count((t) => t.pending.length > 0 || t.status === "waiting") + extraNeeds;
  const review = count((t) => t.status === "review");
  const queued = count((t) => t.status === "queued");
  const paused = count((t) => t.status === "paused" && t.pending.length === 0);
  const liveAgents = state.data.agents.filter(
    (a) => a.status === "working" || a.status === "needs-you",
  ).length;
  // "3 on Example fleet" (one integration), else "5 jobs"
  const jobs = jobsCount(
    (groups?.active ?? [])
      .flatMap((g) => g.tasks.flatMap((i) => i.task.fleet ?? []))
      .filter((j) => !fleetFinished(j)),
    state.data.integrations,
  );

  return (
    <Page>
      <PageHeader
        title="Dashboard"
        meta={
          <>
            <MetaStat dot="running" n={running} label="running" />
            <span className="inline-flex items-center gap-1.5">
              <AttentionMark />
              <b className="num font-semibold text-ink">{needs}</b> need you
            </span>
            <MetaStat dot="review" n={review} label="review" />
            <MetaStat dot="queued" n={queued} label="queued" />
            {paused > 0 && <MetaStat dot="paused" n={paused} label="paused" />}
            <MachinesChip machines={machines} now={now} />
          </>
        }
      />

      <Slot
        name="dashboard.usage"
        usage={state.data.usage}
        now={now}
        fallback={<PlanUsage usage={state.data.usage} now={now} />}
      />

      <section aria-labelledby="needs-h" className="flex min-w-0 flex-col gap-3">
        <SectionHead
          id="needs-h"
          title="Needs you"
          count={extraNeeds + items.length}
          link={{ to: "/tasks", label: "All tasks" }}
        />
        {extraNeeds + items.length === 0 ? (
          <p className="text-sm text-ink-3">Nothing needs you right now.</p>
        ) : (
          <div className="flex min-w-0 flex-col gap-3">
            <Slot name="dashboard.needs" now={now} />
            {limit && <PlanLimitCard waiting={limit.waiting} until={limit.until} now={now} />}
            {items.map((item) => (
              <NeedsYouCard
                key={item.key}
                item={item}
                now={now}
                project={state.data.projects.find((p) => p.id === item.task.projectId)}
                agentName={askerName(item, state.data.agents)}
              />
            ))}
          </div>
        )}
      </section>

      <section aria-labelledby="live-h" className="flex min-w-0 flex-col gap-3">
        <div className="flex min-h-8 items-center justify-between gap-3">
          <h2 id="live-h" className="text-lg font-[650] tracking-[-0.015em]">
            Live
          </h2>
          <div className="flex items-center gap-3">
            <span className="inline-flex items-center gap-2 text-sm text-ink-3">
              <StatusDot status={liveAgents > 0 ? "running" : "idle"} />
              <span className="num">{liveAgents}</span> agents ·{" "}
              {jobs && (
                <>
                  <span className="num">{jobs.n}</span> {jobs.label} ·{" "}
                </>
              )}
              <Link to="/projects" className="hover:text-ink">
                <span className="num">{state.data.projects.length}</span> projects
              </Link>
            </span>
            {!wide && (
              <Segmented
                label="Live view"
                value={liveView}
                options={LIVE_VIEWS}
                onChange={setLiveView}
                iconOnly
              />
            )}
          </div>
        </div>
        {showGraph ? (
          <LiveGraph groups={groups} selectedTaskId={selectedTaskId} now={now} />
        ) : (
          <LiveTree groups={groups} now={now} />
        )}
      </section>

      <section aria-labelledby="sys-h" className="flex min-w-0 flex-col gap-3">
        <SectionHead id="sys-h" title="System" link={{ to: "/system", label: "Details" }} />
        <SystemRows />
      </section>
    </Page>
  );
}

function SectionHead({
  id,
  title,
  count,
  link,
}: {
  id: string;
  title: string;
  count?: number;
  link: { to: string; label: string };
}) {
  return (
    <div className="flex min-h-8 items-center justify-between gap-3">
      <h2 id={id} className="flex items-center gap-2 text-lg font-[650] tracking-[-0.015em]">
        {title}
        {count !== undefined && count > 0 && (
          <span
            data-tone="amber"
            className="inline-grid h-5 min-w-5 place-items-center rounded-full bg-amber px-1.5 font-mono text-[11px] font-bold text-on-amber"
          >
            {count}
          </span>
        )}
      </h2>
      <Link
        to={link.to}
        className="inline-flex min-h-8 items-center gap-0.5 text-sm font-[550] text-ink-2 [--icon:16px] hover:text-ink"
      >
        {link.label}
        <ChevronRight aria-hidden />
      </Link>
    </div>
  );
}

function MetaStat({
  dot,
  n,
  label,
}: {
  dot: "running" | "review" | "queued" | "paused";
  n: number;
  label: string;
}) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <StatusDot status={dot} />
      <b className="num font-semibold text-ink">{n}</b> {label}
    </span>
  );
}

function DashboardSkeleton() {
  return (
    <Page>
      <PageHeader title="Dashboard" />
      <div className="grid gap-3 lg:grid-cols-2">
        <Skeleton className="h-44 rounded-lg" />
        <Skeleton className="h-44 rounded-lg" />
      </div>
      <Skeleton className="h-80 rounded-lg" />
    </Page>
  );
}
