import type { SettingsPatch } from "@shared/types";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { api, ApiError } from "@/lib/api";
import { disablePush, enablePush, notificationPermission, thisDeviceId } from "@/lib/push";
import { qk } from "@/lib/queryKeys";
import { ADD_INTEGRATION } from "./model";

// Settings mutations. The server answers and broadcasts "settings"; the SSE patch updates the cache.

export const useUpdateSettings = () =>
  useMutation({ mutationFn: (patch: SettingsPatch) => api.updateSettings(patch) });

/**
 * Store the Pushover keys (write-only: the server never returns them). gcTime 0 drops the mutation, and with it
 * the keys it was called with, from the cache as soon as the form closes; errors show inline.
 */
export const useSetPushover = () =>
  useMutation({
    mutationFn: (keys: { token: string; user: string }) => api.setPushover(keys),
    gcTime: 0,
    meta: { silent: true },
  });

/** Change the sign-in password (signs out every other device). Like the keys: gcTime 0, errors inline. */
export const useChangePassword = () =>
  useMutation({
    mutationFn: (body: { current: string; password: string }) => api.changePassword(body),
    gcTime: 0,
    meta: { silent: true },
  });

/**
 * Routine review now: the server wakes the Dull agent (202); it saves what it improves as new versions. The review
 * stats refetch (the new run shows as running).
 */
export const useReviewRoutines = () => {
  const client = useQueryClient();
  return useMutation({
    mutationFn: () => api.reviewRoutines(),
    onSuccess: () => {
      toast("Dull agent is reviewing");
      void client.invalidateQueries({ queryKey: qk.reviewRuns() });
    },
  });
};

/**
 * The recorded routine reviews (Settings → Routine review → Stats), fetched while the panel is open and every 5s while
 * one is running. A server older than review stats answers 404: no runs.
 */
export const useReviewRuns = (enabled: boolean) =>
  useQuery({
    queryKey: qk.reviewRuns(),
    queryFn: ({ signal }) =>
      api.reviewRuns(signal).catch((e: unknown) => {
        if (e instanceof ApiError && e.status === 404) return [];
        throw e;
      }),
    enabled,
    refetchInterval: (query) => (query.state.data?.some((r) => r.status === "running") ? 5000 : false),
  });

/** 400 = not set up, 502 = Pushover's own error text: shown inline. */
export const useTestNotification = () =>
  useMutation({ mutationFn: () => api.testNotification(), meta: { silent: true } });

// ---------- web push (d-0150); the device list arrives through SSE "settings" ----------

/**
 * This browser's device id (null without a subscription) and notification permission. Checked again on focus, so
 * coming back from the iPhone's Settings shows the new permission.
 */
export const useThisPushDevice = (enabled: boolean) =>
  useQuery({
    queryKey: qk.pushDevice(),
    queryFn: async () => ({ id: await thisDeviceId(), permission: notificationPermission() }),
    enabled,
  });

/**
 * Turn push on here. Pass askPermission() started in the tap itself: iOS prompts only from a gesture, and a mutation
 * runs its function a few microtasks later. Errors show inline.
 */
export const useEnablePush = () => {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (permission: Promise<NotificationPermission>) => enablePush(permission),
    meta: { silent: true },
    onSettled: () => client.invalidateQueries({ queryKey: qk.pushDevice() }),
  });
};

export const useDisablePush = () => {
  const client = useQueryClient();
  return useMutation({
    mutationFn: () => disablePush(),
    onSettled: () => client.invalidateQueries({ queryKey: qk.pushDevice() }),
  });
};

/** Another device's Remove button (404 = already gone). */
export const useRemovePushDevice = () =>
  useMutation({ mutationFn: (deviceId: string) => api.removePushDevice(deviceId) });

/** A test push to one device; 502 = the push service's refusal, shown inline. */
export const useTestWebPush = () =>
  useMutation({ mutationFn: (deviceId: string) => api.testWebPush(deviceId), meta: { silent: true } });

/**
 * Restart the server: a preflight (type-check + test boot, ~5–20s), then the supervisor starts it again and the SSE
 * connection comes back by itself. Running tasks resume on their own. A failed preflight shows inline (long output).
 */
export const useRestartServer = () =>
  useMutation({
    mutationFn: () => api.restartServer(),
    meta: { silent: true },
    onSuccess: () => toast("Restarting the server. This page reconnects by itself."),
  });

// ---------- machines (docs/MACHINES.md); results arrive through SSE "machine" / "machine_deleted" ----------

/**
 * A pairing code, shown once in the Pair panel. Like the Pushover keys: gcTime 0 and reset when the panel closes, so
 * the code lives only while the panel shows it (never in the query cache or storage); errors show inline.
 */
export const useCreatePairing = () =>
  useMutation({
    mutationFn: (machineId: string | null) => api.createPairing(machineId ? { machineId } : {}),
    gcTime: 0,
    meta: { silent: true },
  });

export const useRenameMachine = (machineId: string) =>
  useMutation({ mutationFn: (name: string) => api.renameMachine(machineId, name) });

export const useRevokeMachine = (machineId: string) =>
  useMutation({ mutationFn: () => api.revokeMachine(machineId) });

export const useDeleteMachine = (machineId: string) =>
  useMutation({ mutationFn: () => api.deleteMachine(machineId) });

// ---------- integrations (AppState.integrations; changes arrive through SSE "integration") ----------

/** Settings → integration → Retry: connects unless ready (answers within 30 s); the new state arrives through SSE. */
export const useConnectIntegration = () =>
  useMutation({ mutationFn: (id: string) => api.connectIntegration(id) });

/** The Enable switch (kept in the data folder's integrations.json); the new state arrives through SSE. */
export const useSetIntegrationEnabled = () =>
  useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) => api.setIntegrationEnabled(id, enabled),
  });

/**
 * Add an integration: a draft on Dull's own project (`projectId`; null when there is none) WITHOUT a routine, since a
 * Dull draft with one starts by itself 5 minutes after its last change; the owner names the tool first.
 */
export const useCreateIntegrationDraft = () =>
  useMutation({
    mutationFn: (projectId: string | null) =>
      api.createTask({ title: ADD_INTEGRATION.title, description: ADD_INTEGRATION.description, projectId }),
  });

/** Rescan: reads both adapter folders again; the list arrives through SSE, the toast says how many it found. */
export const useRescanIntegrations = () =>
  useMutation({
    mutationFn: () => api.rescanIntegrations(),
    onSuccess: (list) =>
      toast(
        list.length === 0
          ? "No integrations found"
          : `${list.length} ${list.length === 1 ? "integration" : "integrations"} found`,
      ),
  });
