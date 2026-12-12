import type { SystemRange } from "@shared/types";

/** Every TanStack Query key in the app. Never inline key arrays elsewhere. */
export const qk = {
  /** GET /api/auth (the login page: sign in, create the password, or "set it on the PC first"). */
  auth: () => ["auth"] as const,
  /** GET /api/state: the AppState snapshot, patched by SSE (lib/ssePatches.ts). */
  state: () => ["state"] as const,
  /** GET /api/tasks/:id/events, appended by the SSE "event" stream while the query exists. */
  taskEvents: (taskId: string) => ["task-events", taskId] as const,
  /** Live text tokens of the current assistant turn (SSE "delta"; not persisted). Create with initialData "". */
  taskLive: (taskId: string) => ["task-live", taskId] as const,
  /** GET /api/messages/:agentId, appended by SSE "message". */
  thread: (agentId: string) => ["thread", agentId] as const,
  /** GET /api/messages/search?q= (the Messages search; not patched by SSE, short-lived). */
  messageSearch: (q: string) => ["message-search", q] as const,
  /** GET /api/briefs/:agentId, replaced by SSE "brief". */
  brief: (agentId: string) => ["brief", agentId] as const,
  /** GET /api/system?range=…; the "10m" history is extended by SSE "system" (this PC) and "machine_system" samples. */
  system: (range: SystemRange) => ["system", range] as const,
  /** GET /api/routines/review/runs (Settings → Routine review → Stats); polled while a review runs. */
  reviewRuns: () => ["review-runs"] as const,
  /** GET /api/builds/:routineId/branches (the Builds page's branch picker; the server fetches at most once a minute). */
  buildBranches: (routineId: string) => ["build-branches", routineId] as const,
  /** GET /api/builds/:routineId/commits?branch= (the commit sheet under a branch; loaded when the sheet opens). */
  buildCommits: (routineId: string, branch: string) => ["build-commits", routineId, branch] as const,
  /** This browser's web push device id + notification permission (lib/push.ts; no server call). */
  pushDevice: () => ["push-device"] as const,
  /** GET /api/prs (sidebar and More page PRs; polled, no SSE). */
  prs: () => ["prs"] as const,
  /** The latest SSE "system" sample (sidebar meters, More row). Set by SSE only; null until one arrives. */
  systemLatest: () => ["system-latest"] as const,
};

/** Caches only SSE writes (no server endpoint): never invalidate or refetch them. */
export const isSseOnly = (key: readonly unknown[]) => key[0] === "system-latest" || key[0] === "task-live";
