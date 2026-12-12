import { createBrowserRouter } from "react-router";
import type { RouteHandle } from "@/lib/nav";
import { AppShell } from "./AppShell";
import { LoginPage } from "./LoginPage";
import { NotFoundPage, RouteError } from "./RouteError";

// Routes = docs/DESIGN.md §2. Feature pages are lazy (one chunk each); the shell and login are not.
// The chat screens (task chats, threads) are full height: `handle.flush` drops the shell's padding (AppShell).
const FLUSH = { flush: "always" } satisfies RouteHandle;
const FLUSH_DESKTOP = { flush: "desktop" } satisfies RouteHandle;
export const router = createBrowserRouter([
  { path: "/login", Component: LoginPage },
  {
    Component: AppShell,
    ErrorBoundary: RouteError,
    children: [
      {
        // Pathless: page errors render inside the shell, so navigation keeps working.
        ErrorBoundary: RouteError,
        children: [
          {
            index: true,
            lazy: () =>
              import("@/features/dashboard/DashboardPage").then((m) => ({ Component: m.DashboardPage })),
          },
          {
            path: "system",
            lazy: () => import("@/features/system/SystemPage").then((m) => ({ Component: m.SystemPage })),
          },
          {
            path: "tasks",
            lazy: () => import("@/features/tasks/TasksPage").then((m) => ({ Component: m.TasksPage })),
          },
          {
            path: "new",
            lazy: () => import("@/features/new-task/NewTaskPage").then((m) => ({ Component: m.NewTaskPage })),
          },
          {
            path: "tasks/:id/routine",
            lazy: () =>
              import("@/features/new-task/PickRoutinePage").then((m) => ({ Component: m.PickRoutinePage })),
          },
          {
            path: "tasks/:id",
            lazy: () => import("@/features/messages/ThreadPage").then((m) => ({ Component: m.TaskRedirect })),
          },
          {
            // The list stays mounted beside the chat (two panes on desktop).
            path: "messages",
            handle: FLUSH_DESKTOP,
            lazy: () =>
              import("@/features/messages/MessagesPage").then((m) => ({ Component: m.MessagesPage })),
            children: [
              {
                index: true,
                lazy: () =>
                  import("@/features/messages/ThreadPage").then((m) => ({ Component: m.MessagesHome })),
              },
              {
                path: ":agentId",
                handle: FLUSH,
                lazy: () =>
                  import("@/features/messages/ThreadPage").then((m) => ({ Component: m.ThreadPage })),
              },
            ],
          },
          {
            path: "routines",
            lazy: () =>
              import("@/features/routines/RoutinesPage").then((m) => ({ Component: m.RoutinesPage })),
          },
          {
            path: "routines/:id",
            lazy: () =>
              import("@/features/routines/RoutineDetailPage").then((m) => ({
                Component: m.RoutineDetailPage,
              })),
          },
          {
            path: "projects",
            lazy: () =>
              import("@/features/projects/ProjectsPage").then((m) => ({ Component: m.ProjectsPage })),
          },
          {
            path: "tools",
            lazy: () => import("@/features/tools/ToolsPage").then((m) => ({ Component: m.ToolsPage })),
          },
          {
            path: "builds",
            lazy: () => import("@/features/builds/BuildsPage").then((m) => ({ Component: m.BuildsPage })),
          },
          {
            path: "schedules",
            lazy: () =>
              import("@/features/schedules/SchedulesPage").then((m) => ({ Component: m.SchedulesPage })),
          },
          {
            path: "settings",
            lazy: () =>
              import("@/features/settings/SettingsPage").then((m) => ({ Component: m.SettingsPage })),
          },
          {
            path: "more",
            lazy: () => import("@/features/more/MorePage").then((m) => ({ Component: m.MorePage })),
          },
          { path: "*", Component: NotFoundPage },
        ],
      },
    ],
  },
]);
