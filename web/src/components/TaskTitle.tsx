import type { Task } from "@shared/types";
import { afterProjectPrefix } from "@shared/projects";
import { useAppState } from "@/lib/state";
import { ProjectName } from "./ProjectName";

/**
 * A task's title as visible text: a started task's "<project name>: " prefix (Task.title) shows the project with its
 * logo (ProjectName); any other title is plain.
 */
export function TaskTitle({ task }: { task: Pick<Task, "title" | "projectId"> }) {
  const project = useAppState((s) =>
    task.projectId ? s.projects.find((p) => p.id === task.projectId) : undefined,
  ).data;
  const rest = project ? afterProjectPrefix(task.title, project.name) : null;
  if (!project || rest === null) return task.title;
  return (
    <>
      <ProjectName project={project} />
      {": "}
      {rest}
    </>
  );
}
