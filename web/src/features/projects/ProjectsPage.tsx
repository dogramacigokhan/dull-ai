import { FolderGit2, FolderPlus, TriangleAlert } from "lucide-react";
import { useState } from "react";
import { useSearchParams } from "react-router";
import { Card } from "@/components/Card";
import { EmptyState } from "@/components/EmptyState";
import { Page, PageHeader } from "@/components/PageHeader";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { errorMessage } from "@/lib/api";
import { machinesOf } from "@/lib/machines";
import { projectPullLine } from "@/lib/pull";
import { useAppState } from "@/lib/state";
import { isLive } from "@/lib/tasks";
import { useNow } from "@/lib/useNow";
import { ProjectCard } from "./ProjectCard";
import { AddProjectPanel } from "./ProjectForm";

/**
 * /projects (mock projects.html): one card per project, Add project. `?edit=<projectId>` = that project's edit panel is
 * open (a task's "Set folder on Mac…" links here); closing it drops the param.
 */
export function ProjectsPage() {
  const state = useAppState((s) => ({
    projects: s.projects,
    tasks: s.tasks,
    routines: s.routines,
    capabilities: s.capabilities,
    machines: machinesOf(s),
    dullAutoPull: s.settings.autoPull,
    supervised: s.about.supervised,
  }));
  const now = useNow(60_000);
  const [adding, setAdding] = useState(false);
  const [params, setParams] = useSearchParams();
  const editing = params.get("edit");
  const setEditing = (id: string | null) =>
    setParams(
      (p) => {
        if (id) p.set("edit", id);
        else p.delete("edit");
        return p;
      },
      { replace: true, preventScrollReset: true },
    );

  const addButton = (
    <Button variant="primary" onClick={() => setAdding(true)}>
      <FolderPlus aria-hidden />
      Add project
    </Button>
  );

  let body;
  if (state.isPending) {
    body = (
      <div className="grid grid-cols-1 gap-3 min-[700px]:grid-cols-2 min-[700px]:gap-4">
        {[0, 1].map((i) => (
          <Skeleton key={i} className="h-72 rounded-lg" />
        ))}
      </div>
    );
  } else if (state.isError) {
    body = (
      <Card>
        <EmptyState
          icon={TriangleAlert}
          tone="red"
          title="Couldn't load projects"
          action={<Button onClick={() => void state.refetch()}>Retry</Button>}
        >
          {errorMessage(state.error)}
        </EmptyState>
      </Card>
    );
  } else if (state.data.projects.length === 0) {
    body = (
      <Card>
        <EmptyState icon={FolderGit2} title="No projects yet" action={addButton}>
          Add a folder; agents work there with its CLAUDE.md, skills and MCP.
        </EmptyState>
      </Card>
    );
  } else {
    const { projects, tasks, routines, capabilities, machines, dullAutoPull, supervised } = state.data;
    body = (
      <div aria-label="Projects" className="grid grid-cols-1 gap-3 min-[700px]:grid-cols-2 min-[700px]:gap-4">
        {projects.map((p) => (
          <ProjectCard
            key={p.id}
            project={p}
            tasks={tasks}
            routines={routines}
            capabilities={capabilities}
            machines={machines}
            pull={projectPullLine(p, dullAutoPull, supervised, now)}
            now={now}
            editing={editing === p.id}
            onEditingChange={(open) => setEditing(open ? p.id : null)}
          />
        ))}
      </div>
    );
  }

  const active = state.data?.tasks.filter(isLive).length ?? 0;
  return (
    <Page>
      <PageHeader
        title="Projects"
        meta={
          state.data && (
            <>
              <span>
                <b className="num">{state.data.projects.length}</b> projects
              </span>
              <span>
                <b className="num">{active}</b> active tasks
              </span>
            </>
          )
        }
        actions={addButton}
      />
      {body}
      <AddProjectPanel open={adding} onOpenChange={setAdding} />
    </Page>
  );
}
