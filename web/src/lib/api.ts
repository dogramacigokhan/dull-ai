// Typed fetch wrapper over the REST list at the bottom of shared/types.ts. Same origin (Vite proxies /api
// in dev), session cookie auth (set by the password sign-in), JSON in and out. Every call throws ApiError on a
// non-2xx answer.
import type {
  AgentInfo,
  ApiError as ApiErrorBody,
  AppState,
  Attachment,
  AuthStatus,
  Brief,
  BuildBranches,
  BuildCommits,
  Capability,
  Conversation,
  DullRespondBody,
  IntegrationInfo,
  GuardCheck,
  GuardConfig,
  GuardVerdict,
  Machine,
  MessageSearch,
  MigrationWhen,
  PairingCode,
  Project,
  ProjectInspection,
  PullRequests,
  RespondBody,
  ReviewRun,
  Routine,
  RoutineOptimization,
  RoutineSuggestion,
  Schedule,
  ScheduleCreate,
  SchedulePatch,
  Settings,
  SettingsPatch,
  StartBuildBody,
  SystemHistory,
  SystemRange,
  Task,
  TaskEventEnvelope,
  TaskMigration,
  ThreadEntry,
  WithdrawResult,
} from "@shared/types";

export class ApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

export const isUnauthorized = (error: unknown) => error instanceof ApiError && error.status === 401;

/** The message to show for any error (toasts, inline error states). */
export const errorMessage = (error: unknown) =>
  error instanceof Error ? error.message : typeof error === "string" ? error : "Something went wrong.";

type Method = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";

/** A non-2xx answer as an ApiError with the server's `{ error }` message (else its status text). */
export async function responseError(res: Response): Promise<ApiError> {
  let message = res.statusText || `HTTP ${res.status}`;
  try {
    const data = (await res.json()) as Partial<ApiErrorBody>;
    if (data.error) message = data.error;
  } catch {
    // not JSON: keep the status text
  }
  return new ApiError(res.status, message);
}

/** Files ride on a body only when there are some (older bodies stay as they were). */
const withFiles = (attachments: Attachment[] | undefined) => (attachments?.length ? { attachments } : {});

/** One call of the REST API. Exported for an extension's own routes (the core's calls are `api` below). */
export async function request<T>(
  method: Method,
  path: string,
  body?: unknown,
  signal?: AbortSignal,
): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      method,
      credentials: "include",
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal,
    });
  } catch (e) {
    if (signal?.aborted) throw e;
    throw new ApiError(0, "Can't reach the Dull server.");
  }
  if (!res.ok) throw await responseError(res);
  if (res.status === 204) return undefined as T;
  // 202 Accepted may come without a body
  const text = await res.text();
  return (text ? JSON.parse(text) : undefined) as T;
}

const id = encodeURIComponent;

/** PATCH /api/tasks/:id body (`ext`: each extension's part, by id; docs/EXTENSIONS.md). */
export type TaskPatch = Partial<
  Pick<
    Task,
    | "title"
    | "description"
    | "projectId"
    | "folder"
    | "machineId"
    | "worktree"
    | "routine"
    | "permissionMode"
    | "model"
    | "effort"
    | "startAt"
    | "startAfter"
    | "attachments"
    | "ext"
  >
>;

/** POST /api/tasks/:id/migrate body (docs/MACHINES.md §11): when defaults to "now", whileOffline to "keep". */
export interface MigrateBody {
  to: string;
  when?: MigrationWhen;
  whileOffline?: TaskMigration["whileOffline"];
}

export const api = {
  // auth + state (the password is only ever sent, never returned)
  authStatus: (signal?: AbortSignal) => request<AuthStatus>("GET", "/auth", undefined, signal),
  /** First run, from this PC only. Sets the cookie. */
  setupPassword: (password: string) => request<void>("POST", "/auth/setup", { password }),
  login: (password: string) => request<void>("POST", "/login", { password }),
  /** Signs out every other device; this one gets the new cookie. */
  changePassword: (body: { current: string; password: string }) =>
    request<void>("POST", "/auth/password", body),
  logout: () => request<void>("POST", "/logout"),
  me: (signal?: AbortSignal) => request<void>("GET", "/me", undefined, signal),
  state: (signal?: AbortSignal) => request<AppState>("GET", "/state", undefined, signal),

  // projects
  /** path = this PC's folder ("" = none); machinePaths = the folder on each paired machine (PATCH: "" removes one). */
  createProject: (body: Partial<Project>) => request<Project>("POST", "/projects", body),
  updateProject: (projectId: string, patch: Partial<Project>) =>
    request<Project>("PATCH", `/projects/${id(projectId)}`, patch),
  deleteProject: (projectId: string) => request<void>("DELETE", `/projects/${id(projectId)}`),
  inspectProject: (path: string) => request<ProjectInspection>("POST", "/projects/inspect", { path }),

  // machines (docs/MACHINES.md). The pairing code is shown once: never keep it in the query cache.
  /** A new code (replaces an open one); machineId = re-pair that machine (projects keep their folders there). */
  createPairing: (body: { machineId?: string } = {}) =>
    request<PairingCode>("POST", "/machines/pairing", body),
  renameMachine: (machineId: string, name: string) =>
    request<Machine>("PATCH", `/machines/${id(machineId)}`, { name }),
  /** Forgets its token and closes its connection; it stays listed as revoked, its tasks wait. */
  revokeMachine: (machineId: string) => request<Machine>("POST", `/machines/${id(machineId)}/revoke`),
  /** 400 while a project has a folder on it or an unfinished task runs there. */
  deleteMachine: (machineId: string) => request<void>("DELETE", `/machines/${id(machineId)}`),

  // routines
  createRoutine: (body: Partial<Routine> & { name: string }) => request<Routine>("POST", "/routines", body),
  /** Step / guideline / whenToUse changes create a new version; name / category / tags don't. */
  updateRoutine: (routineId: string, patch: Partial<Routine> & { note?: string }) =>
    request<Routine>("PATCH", `/routines/${id(routineId)}`, patch),
  /** Archives (the server keeps it). */
  archiveRoutine: (routineId: string) => request<void>("DELETE", `/routines/${id(routineId)}`),
  /** Restore: the server saves vN+1 with that version's content (400 for an unknown version). */
  restoreRoutine: (routineId: string, version: number) =>
    request<Routine>("POST", `/routines/${id(routineId)}/restore`, { version }),
  /** Wakes the Dull agent for a routine review now (202). */
  reviewRoutines: () => request<void>("POST", "/routines/review"),
  /** Recorded routine reviews, newest first (up to 365). 404 on a server older than review stats. */
  reviewRuns: (signal?: AbortSignal) =>
    request<ReviewRun[]>("GET", "/routines/review/runs", undefined, signal),

  // builds (a routine with `build`; its tasks run scripts only)
  /** 201 Task: waits "queued" while it has startAt / startAfter (400 for a bad param, time or task). */
  startBuild: (routineId: string, body: StartBuildBody) =>
    request<Task>("POST", `/builds/${id(routineId)}/start`, body),
  /** origin's branches of the build project's folder on this PC, newest first (+ this PC's unpushed counts). */
  buildBranches: (routineId: string, signal?: AbortSignal) =>
    request<BuildBranches>("GET", `/builds/${id(routineId)}/branches`, undefined, signal),
  /** The newest 50 commits on origin/<branch> in that same folder, newest first (the head first). */
  buildCommits: (routineId: string, branch: string, signal?: AbortSignal) =>
    request<BuildCommits>("GET", `/builds/${id(routineId)}/commits?branch=${id(branch)}`, undefined, signal),

  // pull requests
  /** `fresh`: the refresh button (GitHub asked again unless the last query is under 5 s old). */
  prs: (signal?: AbortSignal, fresh?: boolean) =>
    request<PullRequests>("GET", fresh ? "/prs?fresh=1" : "/prs", undefined, signal),

  // tasks
  createTask: (body: {
    title: string;
    description: string;
    projectId?: string | null;
    machineId?: string | null;
    worktree?: boolean;
    /** From POST /api/uploads (uploadFile). */
    attachments?: Attachment[];
    /** Each extension's part, by id (its taskFields body). */
    ext?: Task["ext"];
  }) => request<Task>("POST", "/tasks", body),
  updateTask: (taskId: string, patch: TaskPatch) => request<Task>("PATCH", `/tasks/${id(taskId)}`, patch),
  deleteTask: (taskId: string) => request<void>("DELETE", `/tasks/${id(taskId)}`),
  taskToDraft: (taskId: string) => request<Task>("POST", `/tasks/${id(taskId)}/draft`),
  taskEvents: (taskId: string, signal?: AbortSignal) =>
    request<TaskEventEnvelope[]>("GET", `/tasks/${id(taskId)}/events`, undefined, signal),
  suggestRoutine: (taskId: string) => request<RoutineSuggestion>("POST", `/tasks/${id(taskId)}/suggest`),
  startTask: (taskId: string) => request<Task>("POST", `/tasks/${id(taskId)}/start`),
  /** ask = queued message to the coordinator; log = one-shot over the log (adds a report). */
  askSummary: (taskId: string, mode: "ask" | "log") =>
    request<Task>("POST", `/tasks/${id(taskId)}/summary`, { mode }),
  refreshSteps: (taskId: string) => request<Task>("POST", `/tasks/${id(taskId)}/steps/refresh`),
  /** text may be "" when the message carries only files. */
  sendTaskMessage: (taskId: string, text: string, attachments?: Attachment[]) =>
    request<Task>("POST", `/tasks/${id(taskId)}/message`, { text, ...withFiles(attachments) }),
  stopTask: (taskId: string, hard = false) => request<Task>("POST", `/tasks/${id(taskId)}/stop`, { hard }),
  /** The owner's Pause: the turn stops, the task ends "paused" (pausedFor "owner"); 400 unless running or waiting. */
  pauseTask: (taskId: string) => request<Task>("POST", `/tasks/${id(taskId)}/pause`),
  /** Schedule a move to another computer (one at a time; 400 when the task or the target can't). */
  migrateTask: (taskId: string, body: MigrateBody) =>
    request<Task>("POST", `/tasks/${id(taskId)}/migrate`, body),
  /** Cancel it (400 none scheduled, 409 while its session is closing). */
  cancelMigration: (taskId: string) => request<Task>("DELETE", `/tasks/${id(taskId)}/migrate`),
  /** Try a task held by a plan limit again now (400 when it isn't held); a limit that still holds holds it again. */
  resumeNow: (taskId: string) => request<Task>("POST", `/tasks/${id(taskId)}/resume-now`),
  withdrawQueued: (taskId: string, seq: number, andLater: boolean) =>
    request<WithdrawResult>("POST", `/tasks/${id(taskId)}/queued/${seq}/withdraw`, { andLater }),
  /** Send now (d-0135): interrupts the running turn so the queued owner message runs next (409 taken in / no turn). */
  sendQueuedNow: (taskId: string, seq: number) =>
    request<Task>("POST", `/tasks/${id(taskId)}/queued/${seq}/now`),
  respond: (taskId: string, body: RespondBody) => request<Task>("POST", `/tasks/${id(taskId)}/respond`, body),
  completeTask: (taskId: string) => request<Task>("POST", `/tasks/${id(taskId)}/complete`),
  optimizeRoutine: (taskId: string) => request<RoutineOptimization>("POST", `/tasks/${id(taskId)}/optimize`),
  applyOptimization: (taskId: string, body: { asNewRoutine?: boolean; name?: string } = {}) =>
    request<Routine>("POST", `/tasks/${id(taskId)}/apply-optimization`, body),
  /** Discard: clears Task.optimization. */
  discardOptimization: (taskId: string) => request<Task>("DELETE", `/tasks/${id(taskId)}/optimization`),
  saveTaskRoutine: (taskId: string, name?: string) =>
    request<Routine>("POST", `/tasks/${id(taskId)}/save-routine`, { name }),
  /** The server applies the change to the task's saved routine as a new version (400 when its step is gone). */
  acceptSuggestion: (taskId: string, suggestionId: string) =>
    request<Task>("PATCH", `/tasks/${id(taskId)}/suggestions/${id(suggestionId)}`, { status: "accepted" }),
  dismissSuggestion: (taskId: string, suggestionId: string) =>
    request<Task>("PATCH", `/tasks/${id(taskId)}/suggestions/${id(suggestionId)}`, { status: "dismissed" }),

  // settings + notifications (Pushover keys are write-only)
  updateSettings: (patch: SettingsPatch) => request<Settings>("PATCH", "/settings", patch),
  setPushover: (keys: { token: string; user: string }) =>
    request<Settings>("PUT", "/notifications/pushover", keys),
  testNotification: () => request<void>("POST", "/notifications/test"),
  /** Web push (d-0150): the VAPID public key a browser subscribes with (made on first use). */
  webPushKey: () => request<{ publicKey: string }>("GET", "/notifications/webpush/key"),
  /** Adds this browser's subscription (or refreshes the one with that endpoint). */
  addPushDevice: (body: { subscription: PushSubscriptionJSON; name: string }) =>
    request<Settings>("POST", "/notifications/webpush/devices", body),
  removePushDevice: (deviceId: string) =>
    request<Settings>("DELETE", `/notifications/webpush/devices/${id(deviceId)}`),
  /** That device, else every device. */
  testWebPush: (deviceId?: string) =>
    request<void>("POST", "/notifications/webpush/test", deviceId ? { id: deviceId } : {}),
  restartServer: () => request<{ ok: true }>("POST", "/server/restart"),

  // messages
  thread: (agentId: string, signal?: AbortSignal) =>
    request<ThreadEntry[]>("GET", `/messages/${id(agentId)}`, undefined, signal),
  sendAgentMessage: (agentId: string, text: string, attachments?: Attachment[]) =>
    request<ThreadEntry>("POST", `/messages/${id(agentId)}`, { text, ...withFiles(attachments) }),
  /** Every thread's text, newest 60 hits. */
  searchMessages: (q: string, signal?: AbortSignal) =>
    request<MessageSearch>("GET", `/messages/search?q=${id(q)}`, undefined, signal),
  /** Unread → 0 (S3). */
  markRead: (agentId: string) => request<Conversation>("POST", `/messages/${id(agentId)}/read`),
  /** The owner answers one of the Dull agent's approval cards (AgentInfo.pending); SSE "agent" drops the card. */
  respondDull: (body: DullRespondBody) => request<AgentInfo>("POST", "/messages/dull/respond", body),
  brief: (agentId: string, signal?: AbortSignal) =>
    request<Brief>("GET", `/briefs/${id(agentId)}`, undefined, signal),

  // system
  system: (range: SystemRange, signal?: AbortSignal) =>
    request<SystemHistory>("GET", `/system?range=${range}`, undefined, signal),

  // integrations (docs/INTEGRATIONS.md); changes arrive through SSE "integration"
  integrations: (signal?: AbortSignal) =>
    request<IntegrationInfo[]>("GET", "/integrations", undefined, signal),
  rescanIntegrations: () => request<IntegrationInfo[]>("POST", "/integrations/rescan"),
  /** Retry: connects unless ready; answers once the connect is done (≤ 30 s). */
  connectIntegration: (integrationId: string) =>
    request<IntegrationInfo>("POST", `/integrations/${encodeURIComponent(integrationId)}/connect`),
  setIntegrationEnabled: (integrationId: string, enabled: boolean) =>
    request<IntegrationInfo>("PATCH", `/integrations/${encodeURIComponent(integrationId)}`, { enabled }),

  // capabilities
  createCapability: (body: Partial<Capability> & { name: string }) =>
    request<Capability>("POST", "/capabilities", body),
  updateCapability: (capabilityId: string, patch: Partial<Capability>) =>
    request<Capability>("PATCH", `/capabilities/${id(capabilityId)}`, patch),
  deleteCapability: (capabilityId: string) => request<void>("DELETE", `/capabilities/${id(capabilityId)}`),
  detectCapability: (capabilityId: string) =>
    request<Capability>("POST", `/capabilities/${id(capabilityId)}/detect`),

  // scheduled jobs (PRODUCT §44); changes arrive through SSE "schedule" / "schedule_deleted", the run's task through "task"
  createSchedule: (body: ScheduleCreate) => request<Schedule>("POST", "/schedules", body),
  patchSchedule: (scheduleId: string, patch: SchedulePatch) =>
    request<Schedule>("PATCH", `/schedules/${id(scheduleId)}`, patch),
  deleteSchedule: (scheduleId: string) => request<void>("DELETE", `/schedules/${id(scheduleId)}`),
  /** Run now (outside the cadence); 409 while its last run is unfinished. */
  runSchedule: (scheduleId: string) => request<Task>("POST", `/schedules/${id(scheduleId)}/run`),

  // credentials guard
  updateGuard: (patch: Partial<GuardConfig>) => request<GuardConfig>("PATCH", "/guard", patch),
  checkGuard: (body: GuardCheck) => request<GuardVerdict>("POST", "/guard/check", body),
};
