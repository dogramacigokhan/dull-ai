import { useLocation } from "react-router";
import { useAppState } from "@/lib/state";
import { useNow } from "@/lib/useNow";
import { TaskPanel } from "./TaskPanel";
import { useTaskParam } from "./useTaskParam";

/**
 * The one task panel (owner, 2026-11-23): `?task=<id>` opens it over any page, so a task ref works everywhere (AppShell
 * mounts it). Not on /new, where `?task` is the draft being edited.
 */
export function TaskPanelHost() {
  const { pathname } = useLocation();
  const { taskId, close } = useTaskParam();
  const now = useNow();
  const task = useAppState((s) => (taskId ? s.tasks.find((t) => t.id === taskId) : undefined)).data;
  return <TaskPanel task={pathname === "/new" ? undefined : task} now={now} onClose={close} />;
}
