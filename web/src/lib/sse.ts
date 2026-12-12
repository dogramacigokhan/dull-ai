// The app's one EventSource (GET /api/stream). Every event is applied to the TanStack Query cache with
// the pure patches in ssePatches.ts; a (re)connect refetches everything, the simplest correct recovery.
import type {
  AppState,
  Brief,
  IntegrationInfo,
  SseEventMap,
  SseEventName,
  SystemHistory,
  SystemSample,
  TaskEventEnvelope,
  ThreadEntry,
} from "@shared/types";
import type { QueryClient } from "@tanstack/react-query";
import { useEffect, useSyncExternalStore } from "react";
import { isSseOnly, qk } from "./queryKeys";
import {
  appendDelta,
  appendMachineSample,
  appendSample,
  appendTaskEvent,
  appendThreadEntry,
  endsLiveText,
  isStateEvent,
  patchState,
  SSE_EVENTS,
} from "./ssePatches";

// ---------- connection status (for the "server online" dot) ----------

export type LiveStatus = "connecting" | "open" | "down";
let status: LiveStatus = "connecting";
const statusListeners = new Set<() => void>();

function setStatus(next: LiveStatus) {
  if (next === status) return;
  status = next;
  statusListeners.forEach((fn) => fn());
}

export function useLiveStatus(): LiveStatus {
  return useSyncExternalStore(
    (onChange) => {
      statusListeners.add(onChange);
      return () => statusListeners.delete(onChange);
    },
    () => status,
    () => "connecting",
  );
}

// ---------- event → cache ----------

export function applyEvent(client: QueryClient, name: SseEventName, data: unknown) {
  if (isStateEvent(name)) {
    client.setQueryData<AppState>(
      qk.state(),
      (s) => s && patchState(s, name, data as SseEventMap[typeof name]),
    );
    return;
  }
  switch (name) {
    case "event": {
      const entry = data as TaskEventEnvelope;
      client.setQueryData<TaskEventEnvelope[]>(qk.taskEvents(entry.taskId), (list) =>
        appendTaskEvent(list, entry),
      );
      if (endsLiveText(entry)) {
        client.setQueryData<string>(qk.taskLive(entry.taskId), (live) =>
          live === undefined ? undefined : "",
        );
      }
      break;
    }
    case "delta": {
      const { taskId, text } = data as SseEventMap["delta"];
      client.setQueryData<string>(qk.taskLive(taskId), (live) => appendDelta(live, text));
      break;
    }
    case "message": {
      const entry = data as ThreadEntry;
      client.setQueryData<ThreadEntry[]>(qk.thread(entry.agentId), (list) => appendThreadEntry(list, entry));
      break;
    }
    case "brief": {
      const brief = data as Brief;
      client.setQueryData<Brief>(qk.brief(brief.agentId), (prev) => (prev === undefined ? undefined : brief));
      break;
    }
    case "system": {
      const sample = data as SystemSample;
      client.setQueryData<SystemSample | null>(qk.systemLatest(), sample);
      client.setQueryData<SystemHistory>(qk.system("10m"), (history) => appendSample(history, sample));
      break;
    }
    case "machine_system": {
      const { machineId, sample } = data as SseEventMap["machine_system"];
      client.setQueryData<SystemHistory>(qk.system("10m"), (history) =>
        appendMachineSample(history, machineId, sample),
      );
      break;
    }
    case "integration":
      client.setQueryData<AppState>(qk.state(), (s) => (s ? { ...s, integrations: data as IntegrationInfo[] } : s));
      break;
    case "ping":
      break;
    default:
      name satisfies never;
  }
}

// ---------- connection ----------

/** The server pings every 20s (and sends a system sample every 2s): this long without an event = a dead stream. */
const SILENT_MS = 45_000;
/** Hidden this long (an iPhone home-screen app gets suspended in the background): reconnect on return. */
const AWAY_MS = 10_000;

/**
 * Open the stream; returns the close function. The browser retries dropped connections by itself; when
 * it gives up (a non-200 answer, e.g. 401 or the server restarting), we retry with backoff and re-check
 * the AppState query (a 401 there sends the owner to /login).
 * Coming back to the page (visible after AWAY_MS, a back-forward-cache restore, back online) reconnects at once
 * instead of waiting for a backoff timer or a socket iOS killed while the app was suspended; the reconnect
 * refetches everything (onopen). A watchdog replaces a stream that has gone silent.
 */
export function connectLive(client: QueryClient): () => void {
  let source: EventSource | null = null;
  let retryMs = 1000;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let lastEventAt = Date.now();
  let hiddenAt: number | null = null;

  const reconnect = () => {
    clearTimeout(timer);
    source?.close();
    setStatus("connecting");
    retryMs = 1000;
    open();
  };
  const isOpen = () => source?.readyState === EventSource.OPEN;

  const onVisibility = () => {
    if (document.visibilityState === "hidden") {
      hiddenAt = Date.now();
      return;
    }
    const away = hiddenAt !== null && Date.now() - hiddenAt > AWAY_MS;
    hiddenAt = null;
    if (away || !isOpen()) reconnect();
  };
  const onPageShow = (e: PageTransitionEvent) => {
    if (e.persisted) reconnect();
  };
  const onOnline = () => {
    if (!isOpen()) reconnect();
  };
  const watchdog = setInterval(() => {
    if (document.visibilityState === "visible" && isOpen() && Date.now() - lastEventAt > SILENT_MS)
      reconnect();
  }, 15_000);

  const open = () => {
    lastEventAt = Date.now();
    source = new EventSource("/api/stream", { withCredentials: true });
    source.onopen = () => {
      setStatus("open");
      lastEventAt = Date.now();
      retryMs = 1000;
      // catch up on anything missed while disconnected
      void client.invalidateQueries({ predicate: (q) => !isSseOnly(q.queryKey) });
    };
    source.onerror = () => {
      if (source?.readyState !== EventSource.CLOSED) return setStatus("connecting");
      source.close();
      setStatus("down");
      timer = setTimeout(() => {
        void client.invalidateQueries({ queryKey: qk.state() });
        open();
      }, retryMs);
      retryMs = Math.min(retryMs * 2, 30_000);
    };
    for (const name of SSE_EVENTS) {
      source.addEventListener(name, (e) => {
        lastEventAt = Date.now();
        try {
          applyEvent(client, name, JSON.parse((e as MessageEvent<string>).data));
        } catch (err) {
          console.error(`SSE ${name}:`, err);
        }
      });
    }
  };

  open();
  document.addEventListener("visibilitychange", onVisibility);
  window.addEventListener("pageshow", onPageShow);
  window.addEventListener("online", onOnline);
  return () => {
    document.removeEventListener("visibilitychange", onVisibility);
    window.removeEventListener("pageshow", onPageShow);
    window.removeEventListener("online", onOnline);
    clearInterval(watchdog);
    clearTimeout(timer);
    source?.close();
    setStatus("connecting");
  };
}

/** Keep the live stream open while the signed-in shell is mounted. */
export function useLiveUpdates(client: QueryClient) {
  useEffect(() => connectLive(client), [client]);
}
