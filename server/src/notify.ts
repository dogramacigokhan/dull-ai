// Notifications (docs/PRODUCT.md §6), two channels, each on its own: Pushover and web push (webPush.ts, d-0150). The
// event levels, quiet hours and link base apply to both. Pushover's app token + user key live outside data/ in
// <secrets dir>/pushover.json (util.secretsFile): only this server process reads or writes that file; the API, SSE and
// logs only ever say `configured: true|false`.
import fs from "node:fs";
import { Router } from "express";
import type { NotificationSettings, NotifyEvent, NotifyLevel, Settings, Task, WebPushPayload } from "../../shared/types.ts";
import { db, persist } from "./store.ts";
import { broadcast } from "./bus.ts";
import { badRequest, clip, ensureSecretsDir, HttpError, notFound, oneLine, secretsFile } from "./util.ts";
import { addDevice, hasWebPushDevices, initWebPush, removeDevice, sendWebPush, vapidPublicKey } from "./webPush.ts";

const API = "https://api.pushover.net/1/messages.json";

// ---------- the secrets file (server process only) ----------
const pushoverFile = () => secretsFile("pushover.json");
interface PushoverKeys { token: string; user: string }

export const pushoverConfigured = () => fs.existsSync(pushoverFile());
function readKeys(): PushoverKeys | null {
  try {
    const k = JSON.parse(fs.readFileSync(pushoverFile(), "utf8"));
    return typeof k?.token === "string" && typeof k?.user === "string" ? k : null;
  } catch { return null; }
}

/** Boot: `configured` and the web push devices come from the secrets files, never from settings.json. */
export function initNotifications() {
  db.settings.notifications.configured = pushoverConfigured();
  initWebPush();
}

/** PUT /api/notifications/pushover: validate, write the keys (mkdir -p), answer with the settings (configured: true). */
export function setPushover(body: unknown): Settings {
  const b = (body ?? {}) as Record<string, unknown>;
  const token = typeof b.token === "string" ? b.token.trim() : "";
  const user = typeof b.user === "string" ? b.user.trim() : "";
  // Never echo the values back, not even in errors.
  if (!token || !user) throw badRequest("Both the app token and the user key are required.");
  if (token.length > 200 || user.length > 200) throw badRequest("That doesn't look like a Pushover key.");
  const file = pushoverFile();
  ensureSecretsDir(file);
  fs.writeFileSync(file, JSON.stringify({ token, user }), { mode: 0o600 });
  db.settings.notifications.configured = true;
  persist("settings");
  broadcast("settings", db.settings);
  return db.settings;
}

// ---------- level -> priority, quiet hours (pure) ----------
const PRIORITY: Record<Exclude<NotifyLevel, "off">, number> = { quiet: -1, normal: 0, high: 1 };
const LABEL: Record<NotifyEvent, string> = { needsYou: "Needs you", failed: "Failed", done: "Done", milestone: "Milestone" };

const minutes = (hhmm: string) => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm.trim());
  return m && +m[1] < 24 && +m[2] < 60 ? +m[1] * 60 + +m[2] : null;
};

/** Inside quiet hours at this local time? "22:00"–"07:00" spans midnight; from = to or bad times = never. */
export function inQuietHours(q: NotificationSettings["quietHours"] | null | undefined, at: Date): boolean {
  if (!q) return false;
  const from = minutes(q.from), to = minutes(q.to);
  if (from === null || to === null || from === to) return false;
  const m = at.getHours() * 60 + at.getMinutes();
  return from < to ? m >= from && m < to : m >= from || m < to;
}

/** Pushover priority for an event (quiet -1, normal 0, high 1; quiet hours make it -1), or null when the event is off. */
export function priorityFor(n: NotificationSettings, event: NotifyEvent, at: Date): number | null {
  const level = n.events[event] ?? "off";
  if (level === "off") return null;
  return inQuietHours(n.quietHours, at) ? PRIORITY.quiet : PRIORITY[level];
}

const detailOf = (line: string) => clip(oneLine(line), 300);

/**
 * The Pushover form fields (without the keys): title = the event's label unless given (attention.ts: "Ready for
 * review"), message = task title + one line, url = `link` when given (a build's "Install"; an in-app path gets the link
 * base, none without one), else the task in the app (none without a link base).
 */
export function messageFields(
  n: NotificationSettings, event: NotifyEvent, task: Pick<Task, "id" | "title">, line: string, priority: number, title?: string, link?: PushLink,
) {
  const base = n.publicUrl.trim().replace(/\/+$/, "");
  const detail = detailOf(line);
  const url = link ? (link.url.startsWith("/") ? (base ? `${base}${link.url}` : "") : link.url) : base ? `${base}/tasks/${task.id}` : "";
  return {
    title: title ?? LABEL[event], message: clip(detail ? `${task.title}\n${detail}` : task.title, 1000), priority: String(priority),
    ...(url ? { url, url_title: link?.title ?? "Open task" } : {}),
  };
}

/**
 * The web push payload: the same title and text (shorter), url = `link` (an in-app path or an absolute URL) else the
 * task's page, one notification per task (tag), silent at the quiet level.
 */
export function webPayload(
  event: NotifyEvent, task: Pick<Task, "id" | "title">, line: string, priority: number, title?: string, link?: PushLink,
): WebPushPayload {
  const detail = detailOf(line);
  return {
    title: title ?? LABEL[event], body: clip(detail ? `${task.title}\n${detail}` : task.title, 600),
    url: link?.url ?? `/tasks/${task.id}`, tag: `task-${task.id}`, silent: priority < 0,
  };
}

/** A push's own link instead of the task's: an in-app path ("/messages/dull") or an absolute URL (a build's "Install"). */
export interface PushLink { url: string; title: string }

// ---------- sending ----------
async function send(keys: PushoverKeys, fields: Record<string, string>) {
  const res = await fetch(API, { method: "POST", body: new URLSearchParams({ token: keys.token, user: keys.user, ...fields }) });
  if (res.ok) return;
  // Pushover answers { status: 0, errors: [...] }; only the error texts are surfaced (never the request).
  const errors = await res.json().then((j: any) => (Array.isArray(j?.errors) ? j.errors.join("; ") : ""), () => "");
  throw new Error(`Pushover ${res.status}${errors ? `: ${errors}` : ""}`);
}

/** Pushover's keys when its channel is on (the owner's switch) and set up, else null. */
const pushoverKeys = (n: NotificationSettings) => (n.pushover !== false ? readKeys() : null);

/**
 * Both channels at once: Pushover (`pushover`, when it is on and set up) and web push (`web`, when a device has it).
 * True as soon as one channel sent (the slower one carries on: portCheck.ts gives pushOwner 10 s, a web push may take
 * that long), false once none did; a failure is logged as `${what} failed: …` (web push logs its own, per device).
 */
function fanOut(what: string, pushover: (() => Promise<void>) | null, web: (() => Promise<{ sent: number }>) | null): Promise<boolean> {
  const channels: Promise<boolean>[] = [];
  if (pushover) channels.push(pushover().then(() => true));
  if (web) channels.push(web().then((r) => r.sent > 0));
  const sent = channels.map((c) => c.then(
    (ok) => (ok ? true : Promise.reject(null)),
    (e) => { console.error(`${what} failed:`, e?.message ?? e); return Promise.reject(null); },
  ));
  return Promise.any(sent).catch(() => false); // no channels: an empty any rejects too
}

/**
 * Notify about a task event through both channels. Never throws (fire and forget from the agent runner). Returns
 * whether any channel sent it: false when the event is off, no channel is set up, or the sends failed (logged without
 * secrets).
 */
export async function notify(event: NotifyEvent, task: Pick<Task, "id" | "title">, line: string, title?: string, link?: PushLink): Promise<boolean> {
  try {
    const n = db.settings.notifications;
    const priority = priorityFor(n, event, new Date());
    if (priority === null) return false;
    const keys = pushoverKeys(n);
    return await fanOut(`notify (${event})`,
      keys && (() => send(keys, messageFields(n, event, task, line, priority, title, link))),
      hasWebPushDevices() ? () => sendWebPush(webPayload(event, task, line, priority, title, link), priority >= 1 ? "high" : "normal") : null);
  } catch (e: any) {
    console.error(`notify (${event}) failed:`, e?.message ?? e);
    return false;
  }
}

/**
 * A push about the server itself, not a task (portCheck.ts: it can't serve its port), through both channels: high
 * priority (quiet in quiet hours), whatever the event levels say, no link (web push: the app). Never throws; true when
 * it went out.
 */
export async function pushOwner(title: string, message: string): Promise<boolean> {
  try {
    const n = db.settings.notifications;
    const quiet = inQuietHours(n.quietHours, new Date());
    const keys = pushoverKeys(n);
    return await fanOut(`push (${title})`,
      keys && (() => send(keys, { title, message: clip(message, 1000), priority: String(quiet ? PRIORITY.quiet : PRIORITY.high) })),
      hasWebPushDevices() ? () => sendWebPush({ title, body: clip(message, 600), url: "/", tag: "dull-server", silent: quiet }, "high") : null);
  } catch (e: any) {
    console.error(`push (${title}) failed:`, e?.message ?? e);
    return false;
  }
}

// ---------- REST ----------
export const notificationRoutes = Router();
notificationRoutes.put("/notifications/pushover", (req, res) => { res.json(setPushover(req.body)); });
notificationRoutes.post("/notifications/test", async (_req, res) => {
  const keys = readKeys();
  if (!keys) throw badRequest("Pushover isn't set up yet: enter the app token and user key first.");
  const n = db.settings.notifications;
  const base = n.publicUrl.trim().replace(/\/+$/, "");
  try {
    await send(keys, { title: "Dull", message: "Test notification: Pushover works.", priority: "0", ...(base ? { url: base, url_title: "Open Dull" } : {}) });
  } catch (e: any) {
    throw new HttpError(502, e?.message ?? "Pushover didn't accept the test.");
  }
  res.status(204).end();
});

// Web push (webPush.ts): the key the browser subscribes with, its devices, a test.
notificationRoutes.get("/notifications/webpush/key", (_req, res) => { res.json({ publicKey: vapidPublicKey() }); });
notificationRoutes.post("/notifications/webpush/devices", (req, res) => { res.json(addDevice(req.body, req.get("origin") ?? "")); });
notificationRoutes.delete("/notifications/webpush/devices/:id", (req, res) => { res.json(removeDevice(req.params.id)); });
notificationRoutes.post("/notifications/webpush/test", async (req, res) => {
  const id = typeof req.body?.id === "string" && req.body.id ? req.body.id as string : undefined;
  const devices = db.settings.notifications.devices;
  if (!devices.length) throw badRequest("No device gets push yet: turn it on in Settings on the device first.");
  const device = id === undefined ? undefined : devices.find((d) => d.id === id);
  if (id !== undefined && !device) throw notFound("Device");
  const r = await sendWebPush(
    { title: "Dull", body: `Test notification: push works on ${device?.name ?? "your devices"}.`, url: "/settings", tag: "dull-test" }, "normal", id);
  if (!r.sent) throw new HttpError(502, r.errors.join("; ") || "No device took the test.");
  res.status(204).end();
});
