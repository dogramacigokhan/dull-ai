import {
  Activity,
  CalendarSync,
  Ellipsis,
  FolderGit2,
  LayoutDashboard,
  ListChecks,
  MessageCircle,
  Package,
  Settings,
  Workflow,
  Wrench,
  type LucideIcon,
} from "lucide-react";
import type { To } from "react-router";

export interface NavItem {
  to: string;
  label: string;
  icon: LucideIcon;
}

// DESIGN §2 shell: sidebar (desktop) groups and the phone tab bar share these.
export const NAV = {
  dashboard: { to: "/", label: "Dashboard", icon: LayoutDashboard },
  tasks: { to: "/tasks", label: "Tasks", icon: ListChecks },
  messages: { to: "/messages", label: "Messages", icon: MessageCircle },
  routines: { to: "/routines", label: "Routines", icon: Workflow },
  projects: { to: "/projects", label: "Projects", icon: FolderGit2 },
  tools: { to: "/tools", label: "Tools", icon: Wrench },
  builds: { to: "/builds", label: "Builds", icon: Package },
  schedules: { to: "/schedules", label: "Schedules", icon: CalendarSync },
  system: { to: "/system", label: "System", icon: Activity },
  settings: { to: "/settings", label: "Settings", icon: Settings },
  more: { to: "/more", label: "More", icon: Ellipsis },
} as const satisfies Record<string, NavItem>;

/** The task chat: the coordinator's thread in Messages. */
export const taskChatPath = (taskId: string) => `/messages/${encodeURIComponent(`task:${taskId}`)}`;

/** A draft's routine pick (the new-task flow's second step). */
export const routinePickPath = (taskId: string) => `/tasks/${encodeURIComponent(taskId)}/routine`;

/** /login?next=…: where to go after signing in. Only a path on this site (no "//host" or "https://…"), else "/". */
export const safeNext = (next: string | null) =>
  next && next.startsWith("/") && !next.startsWith("//") && !next.startsWith("/\\") ? next : "/";

/** The /login link that comes back to this page after signing in. */
export const loginPath = (pathname: string, search: string) =>
  pathname === "/" && !search ? "/login" : `/login?next=${encodeURIComponent(pathname + search)}`;

/**
 * Where a task ref opens the task panel (owner, 2026-11-23): this page with `?task=<id>`, its other params kept. /new
 * reads `?task` as the draft it edits, so a ref there opens the panel on /tasks.
 */
export function taskPanelTarget(pathname: string, search: string, taskId: string): To {
  if (pathname === "/new") return { pathname: "/tasks", search: `?${new URLSearchParams({ task: taskId })}` };
  const params = new URLSearchParams(search);
  params.set("task", taskId);
  return { pathname, search: `?${params}` };
}

/** Pages reached through More on a phone (the More tab is current on them). */
export const MORE_PATHS = [
  "/more",
  "/routines",
  "/projects",
  "/tools",
  "/builds",
  "/schedules",
  "/system",
  "/settings",
];

/**
 * Route `handle` of full-height screens (the chat screens): AppShell drops main's padding, always or from 1024px only
 * ("desktop": the Messages list is still a padded page on phones).
 */
export type Flush = "always" | "desktop";
export interface RouteHandle {
  flush?: Flush;
}

/** The deepest matched route's flush (React Router hands handles over untyped). */
export function flushOf(handles: readonly unknown[]): Flush | undefined {
  for (const handle of handles.toReversed()) {
    const flush = (handle as RouteHandle | null | undefined)?.flush;
    if (flush === "always" || flush === "desktop") return flush;
  }
  return undefined;
}
