import { useQuery, useQueryClient } from "@tanstack/react-query";
import { lazy, Suspense, useEffect } from "react";
import { Navigate, Outlet, useLocation, useMatches, useNavigate } from "react-router";
import { isUnauthorized } from "@/lib/api";
import { trackKeyboard } from "@/lib/keyboard";
import { flushOf, loginPath } from "@/lib/nav";
import { useLiveUpdates } from "@/lib/sse";
import { stateQuery } from "@/lib/state";
import { usePref } from "@/lib/usePref";
import { cn } from "@/lib/utils";
import { Sidebar } from "./Sidebar";
import { TabBar } from "./TabBar";

const TaskPanelHost = lazy(() => import("@/features/task-panel").then((m) => ({ default: m.TaskPanelHost })));

const isBool = (v: unknown): v is boolean => typeof v === "boolean";

const isTyping = (el: EventTarget | null) =>
  el instanceof HTMLElement && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));

/**
 * The signed-in frame (mock .app): sidebar ≥1024px, floating tab bar below, the page in between.
 * Owns the AppState query (401 → /login?next=this page), the live SSE stream, the "N" = new task shortcut and the
 * keyboard tracking (<html data-keyboard>) and the task panel of every page (`?task=<id>`, TaskPanelHost). Full-height
 * routes (handle `flush`, the chat screens) get no page padding. The sidebar's collapsed state (icons only) is kept per
 * device.
 */
export function AppShell() {
  const state = useQuery(stateQuery);
  useLiveUpdates(useQueryClient());
  const navigate = useNavigate();
  const { pathname, search } = useLocation();
  const flush = flushOf(useMatches().map((m) => m.handle));
  const [collapsed, setCollapsed] = usePref("shell.sidebar-collapsed", false, isBool);

  useEffect(() => trackKeyboard(), []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "n" || e.metaKey || e.ctrlKey || e.altKey || isTyping(e.target)) return;
      e.preventDefault();
      void navigate("/new");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [navigate]);

  if (isUnauthorized(state.error)) return <Navigate to={loginPath(pathname, search)} replace />;

  return (
    <div
      className={cn(
        "min-h-dvh pr-(--safe-r) pl-(--safe-l) lg:grid",
        collapsed
          ? "lg:grid-cols-[var(--sidebar-w-collapsed)_minmax(0,1fr)]"
          : "lg:grid-cols-[var(--sidebar-w)_minmax(0,1fr)]",
      )}
    >
      <a
        href="#main"
        className="absolute -top-16 left-3 z-[100] rounded-full bg-primary px-4 py-2.5 text-on-primary focus:top-[calc(var(--safe-t)+8px)]"
      >
        Skip to content
      </a>
      <Sidebar collapsed={collapsed} onCollapsedChange={setCollapsed} />
      <main
        id="main"
        className={cn(
          "min-w-0",
          flush !== "always" && "px-(--gutter) pt-[calc(var(--safe-t)+20px)] pb-[calc(var(--dock)+32px)]",
          flush ? "lg:p-0" : "lg:pt-9 lg:pb-16",
        )}
      >
        <Outlet />
      </main>
      <TabBar />
      <Suspense fallback={null}>
        <TaskPanelHost />
      </Suspense>
    </div>
  );
}
