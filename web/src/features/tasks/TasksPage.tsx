import type { Machine, Project, Task } from "@shared/types";
import { ChevronDown, ListChecks, Plus, Search, SearchX } from "lucide-react";
import { useMutation } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { Link } from "react-router";
import { toast } from "sonner";
import { AttentionMark } from "@/components/AttentionMark";
import { Card } from "@/components/Card";
import { Chip, ChipRow } from "@/components/Chip";
import { EmptyState } from "@/components/EmptyState";
import { Page, PageHeader } from "@/components/PageHeader";
import { StatusDot } from "@/components/StatusDot";
import { SwipeToDelete } from "@/components/SwipeToDelete";
import type { Tone } from "@/components/status";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { PROJECT_ICON } from "@/components/labels";
import { api, errorMessage } from "@/lib/api";
import { machinesOf, remoteMachineOf } from "@/lib/machines";
import { useAppState } from "@/lib/state";
import { useNow } from "@/lib/useNow";
import { groupTasks, projectCounts, type TaskGroup } from "./model";
import { ROW_SEPARATOR, TaskRow } from "./TaskRow";

/**
 * /tasks: grouped by status (Needs you … Done this week), project chips, search (PRODUCT §4 Tasks). `?task=<id>` opens
 * the task panel (a row's tap; drafts go to their routine editor).
 */
export function TasksPage() {
  const state = useAppState((s) => ({ tasks: s.tasks, projects: s.projects, machines: machinesOf(s) }));
  const now = useNow();
  const [projectId, setProjectId] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const { deleting, deleteDraft } = useDeleteDraft();

  if (state.isPending) return <TasksSkeleton />;
  if (state.isError)
    return (
      <Page>
        <PageHeader title="Tasks" />
        <Card>
          <EmptyState
            icon={ListChecks}
            tone="red"
            title="Couldn't load tasks"
            action={<Button onClick={() => void state.refetch()}>Retry</Button>}
          >
            {errorMessage(state.error)}
          </EmptyState>
        </Card>
      </Page>
    );

  const { projects, machines } = state.data;
  const tasks = deleting.size ? state.data.tasks.filter((t) => !deleting.has(t.id)) : state.data.tasks;
  const groups = groupTasks(tasks, { projectId, query }, now);
  const counts = projectCounts(tasks, now);
  const allGroups = groupTasks(tasks, { projectId: null, query: "" }, now);
  const size = (id: TaskGroup["id"]) => allGroups.find((g) => g.id === id)?.tasks.length ?? 0;
  const byId = new Map(projects.map((p) => [p.id, p]));

  return (
    <Page>
      <PageHeader
        title="Tasks"
        meta={
          <>
            <MetaStat n={size("needs")} label="need you" mark={<AttentionMark />} />
            <MetaStat n={size("running")} label="running" mark={<StatusDot status="running" />} />
            <MetaStat n={size("queued")} label="queued" mark={<StatusDot status="queued" />} />
            <MetaStat n={size("paused")} label="paused" mark={<StatusDot status="paused" />} />
            <MetaStat n={size("review")} label="review" mark={<StatusDot status="review" />} />
          </>
        }
      />

      {tasks.length === 0 ? (
        <Card>
          <EmptyState
            icon={ListChecks}
            title="No tasks yet"
            action={
              <Button variant="primary" asChild>
                <Link to="/new">
                  <Plus aria-hidden />
                  New task
                </Link>
              </Button>
            }
          >
            Describe what should happen, pick a routine, start.
          </EmptyState>
        </Card>
      ) : (
        <>
          <div className="flex min-w-0 flex-col gap-3 lg:flex-row lg:items-center lg:gap-4">
            <label className="relative flex items-center lg:flex-[0_0_280px]">
              <Search aria-hidden className="pointer-events-none absolute left-3.5 text-ink-3" />
              <span className="sr-only">Search tasks</span>
              <Input
                type="search"
                placeholder="Search tasks"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                className="rounded-full pl-[42px]"
              />
            </label>
            <ChipRow label="Filter by project" className="lg:min-w-0 lg:flex-auto">
              <Chip pressed={projectId === null} onClick={() => setProjectId(null)} count={counts.all}>
                All
              </Chip>
              {projects.map((p) => (
                <Chip
                  key={p.id}
                  pressed={projectId === p.id}
                  onClick={() => setProjectId(projectId === p.id ? null : p.id)}
                  icon={PROJECT_ICON[p.kind]}
                  count={counts.byProject.get(p.id) ?? 0}
                >
                  {p.name}
                </Chip>
              ))}
            </ChipRow>
          </div>

          {groups.length === 0 ? (
            <Card>
              <EmptyState icon={SearchX} title="No matching tasks">
                {query ? `Nothing matches “${query}”.` : "No tasks in this project this week."}
              </EmptyState>
            </Card>
          ) : (
            <div className="flex flex-col gap-6">
              {groups.map((g) => (
                <Group
                  key={g.id}
                  group={g}
                  projects={byId}
                  machines={machines}
                  now={now}
                  onDeleteDraft={deleteDraft}
                />
              ))}
            </div>
          )}
        </>
      )}
    </Page>
  );
}

function MetaStat({ n, label, mark }: { n: number; label: string; mark: ReactNode }) {
  if (n === 0) return null;
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
      {mark}
      <b className="num font-semibold text-ink">{n}</b> {label}
    </span>
  );
}

function CountBadge({ n, tone }: { n: number; tone?: Tone }) {
  return (
    <span
      data-tone={tone}
      className="inline-grid h-[22px] min-w-[22px] place-items-center rounded-full bg-[color-mix(in_oklab,var(--tone,var(--ink-3))_16%,transparent)] px-[7px] font-mono text-[12px] font-semibold text-tone-ink"
    >
      {n}
    </span>
  );
}

function Group({
  group,
  projects,
  machines,
  now,
  onDeleteDraft,
}: {
  group: TaskGroup;
  projects: Map<string, Project>;
  machines: Machine[];
  now: Date;
  onDeleteDraft: (task: Task) => void;
}) {
  const rows = (
    <Card flush>
      <div className="flex flex-col">
        {group.tasks.map((t: Task) => {
          const project = t.projectId ? projects.get(t.projectId) : undefined;
          const row = (
            <TaskRow
              key={t.id}
              task={t}
              project={project}
              machine={remoteMachineOf(t, machines)}
              machines={machines}
              now={now}
            />
          );
          return group.id === "draft" ? (
            <SwipeToDelete key={t.id} onDelete={() => onDeleteDraft(t)} className={ROW_SEPARATOR}>
              {row}
            </SwipeToDelete>
          ) : (
            row
          );
        })}
      </div>
    </Card>
  );
  const title = (
    <h2 className="flex items-center gap-2 text-lg font-[650] tracking-[-0.015em]">
      {group.title} <CountBadge n={group.tasks.length} tone={group.tone} />
    </h2>
  );

  if (group.collapsed)
    return (
      <details className="group/done">
        <summary className="flex min-h-8 cursor-pointer list-none items-center justify-between gap-3 rounded-sm group-open/done:mb-3 [&::-webkit-details-marker]:hidden">
          {title}
          <ChevronDown
            aria-hidden
            className="text-ink-2 transition-transform duration-(--dur-2) [--icon:16px] group-open/done:rotate-180"
          />
        </summary>
        {rows}
      </details>
    );
  return (
    <section className="flex min-w-0 flex-col gap-3">
      <div className="flex min-h-8 items-center">{title}</div>
      {rows}
    </section>
  );
}

const UNDO_MS = 5000;

/**
 * Swipe-deleting a draft hides it at once and offers Undo for 5s; only then is it deleted on the server
 * (the task_deleted SSE removes it from the cache; a failure is toasted globally and shows the row again).
 */
function useDeleteDraft() {
  const [deleting, setDeleting] = useState<ReadonlySet<string>>(() => new Set());
  const show = (taskId: string) => setDeleting((prev) => new Set([...prev].filter((id) => id !== taskId)));
  const remove = useMutation({ mutationFn: api.deleteTask, onError: (_error, taskId) => show(taskId) });

  const deleteDraft = (task: Task) => {
    setDeleting((prev) => new Set(prev).add(task.id));
    const timer = window.setTimeout(() => remove.mutate(task.id), UNDO_MS);
    toast("Draft deleted", {
      description: task.title,
      duration: UNDO_MS,
      action: {
        label: "Undo",
        onClick: () => {
          window.clearTimeout(timer);
          show(task.id);
        },
      },
    });
  };
  return { deleting, deleteDraft };
}

function TasksSkeleton() {
  return (
    <Page>
      <PageHeader title="Tasks" />
      <Skeleton className="h-11 w-full rounded-full lg:w-[280px]" />
      <Card flush className="flex flex-col gap-4 p-4">
        {[0, 1, 2].map((i) => (
          <div key={i} className="flex items-center gap-3">
            <Skeleton className="size-8 rounded-full" />
            <div className="flex flex-1 flex-col gap-2">
              <Skeleton className="h-4 w-1/2" />
              <Skeleton className="h-3 w-1/3" />
            </div>
          </div>
        ))}
      </Card>
    </Page>
  );
}
