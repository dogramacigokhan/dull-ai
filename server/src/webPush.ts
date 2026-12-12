// Web push (d-0150), the second notification channel next to Pushover (notify.ts sends through both). The VAPID key
// pair and each device's push endpoint + keys live outside data/ in <secrets dir>/webpush.json (util.secretsFile): only
// this server process reads or writes that file; settings, the API, SSE and logs only ever carry a device's id, name,
// addedAt and lastError (PushDevice). Sends go only to the big push services (isPushEndpoint: no requests elsewhere).
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import webpush from "web-push";
import type { PushDevice, Settings, WebPushPayload } from "../../shared/types.ts";
import { db, persist } from "./store.ts";
import { broadcast } from "./bus.ts";
import { badRequest, clip, ensureSecretsDir, notFound, now, oneLine, secretsFile } from "./util.ts";

const MAX_DEVICES = 20;
const PUSH_HOSTS = ["push.apple.com", "fcm.googleapis.com", "push.services.mozilla.com", "notify.windows.com"];

// ---------- pure ----------
/** The device id the browser computes too (web/src/lib/push.ts deviceIdOf): base64url(SHA-256(endpoint)), 22 chars. */
export const deviceId = (endpoint: string) => createHash("sha256").update(endpoint).digest("base64url").slice(0, 22);

/**
 * An https address on one of the big push services (Apple, Google, Mozilla, Microsoft), else false. Strict enough that
 * web-push's legacy url.parse reads the same host: a plain DNS name, no port, no user info, no quote, brace, angle
 * bracket, backslash, backtick or whitespace anywhere (`https://127.0.0.1'.fcm.googleapis.com/` would go to 127.0.0.1).
 */
export function isPushEndpoint(url: unknown): url is string {
  if (typeof url !== "string" || url.length > 2048 || /['"{}`<>\\\s]/.test(url) || !URL.canParse(url)) return false;
  const u = new URL(url);
  const host = u.hostname.toLowerCase();
  return u.protocol === "https:" && u.port === "" && !u.username && !u.password && /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host) &&
    PUSH_HOSTS.some((h) => host === h || host.endsWith(`.${h}`));
}

const isKey = (v: unknown): v is string => typeof v === "string" && v.length <= 200 && /^[A-Za-z0-9_-]+={0,2}$/.test(v);

// ---------- the secrets file (server process only) ----------
interface StoredDevice extends PushDevice { endpoint: string; keys: { p256dh: string; auth: string }; origin?: string }
interface WebPushFile { publicKey?: string; privateKey?: string; devices: StoredDevice[] }

const webPushFile = () => secretsFile("webpush.json");
let state: WebPushFile | null = null;

function read(): WebPushFile {
  const file = webPushFile();
  let text: string, raw: any;
  try { text = fs.readFileSync(file, "utf8"); } catch { return { devices: [] }; }
  try { raw = JSON.parse(text); } catch {
    // Moved aside, not overwritten by the next save; the log never carries the contents (the parse error quotes them).
    const aside = `${file}.bad-${now().replace(/[:.]/g, "-")}`;
    let kept: string;
    try { fs.renameSync(file, aside); kept = `moved to ${path.basename(aside)}`; } catch (e: any) { kept = `not moved aside: ${e?.code ?? "error"}`; }
    console.error(`web push: webpush.json doesn't parse; ${kept}; starting with no key pair and no devices`);
    return { devices: [] };
  }
  const keysOk = typeof raw?.publicKey === "string" && typeof raw?.privateKey === "string";
  const devices = (Array.isArray(raw?.devices) ? raw.devices : []).filter((d: any): d is StoredDevice =>
    typeof d?.id === "string" && isPushEndpoint(d.endpoint) && isKey(d.keys?.p256dh) && isKey(d.keys?.auth) &&
    typeof d.name === "string" && typeof d.addedAt === "string");
  return keysOk ? { publicKey: raw.publicKey, privateKey: raw.privateKey, devices } : { devices };
}
const load = () => (state ??= read());
/** Atomic: a crash mid-write leaves the old file, never half of one. */
function save(s: WebPushFile) {
  const file = webPushFile();
  ensureSecretsDir(file);
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(s), { mode: 0o600 });
  fs.renameSync(`${file}.tmp`, file);
}

/** Any device gets web push: read from the file itself, so it holds before boot too (portCheck.ts pushOwner). */
export const hasWebPushDevices = () => load().devices.length > 0;

const publicView = ({ id, name, addedAt, lastError }: StoredDevice): PushDevice => ({ id, name, addedAt, ...(lastError ? { lastError } : {}) });

/** settings.notifications.devices from the file's devices, saved and sent to every client. */
function sync() {
  db.settings.notifications.devices = load().devices.map(publicView);
  persist("settings");
  broadcast("settings", db.settings);
}

/** Boot (notify.ts initNotifications): read the file afresh; settings.json never holds the devices (loadSettings). */
export function initWebPush() {
  state = read();
  db.settings.notifications.devices = state.devices.map(publicView);
}

/** GET /api/notifications/webpush/key: the VAPID public key, the pair made and saved on first use. */
export function vapidPublicKey(): string {
  return vapidKeys().publicKey;
}
/** The pair, made on first use. A new pair drops the devices: they were subscribed with the old key (every send: 403). */
function vapidKeys() {
  const s = load();
  if (!s.publicKey || !s.privateKey) {
    const k = webpush.generateVAPIDKeys();
    const dropped = s.devices.length;
    s.publicKey = k.publicKey;
    s.privateKey = k.privateKey;
    s.devices = [];
    save(s);
    if (dropped) {
      console.log(`web push: new key pair, ${dropped} device(s) removed (subscribed with the old one)`);
      sync();
    }
  }
  return { publicKey: s.publicKey, privateKey: s.privateKey! };
}

/**
 * POST /api/notifications/webpush/devices: add the device, or refresh the one with that endpoint (keeps addedAt, clears
 * lastError). At most MAX_DEVICES: the oldest go. Answers with the settings (the public device list).
 */
export function addDevice(body: unknown, origin: string): Settings {
  const b = (body ?? {}) as Record<string, any>;
  const sub = b.subscription ?? {};
  // Never echo the endpoint or keys back, not even in errors.
  if (!isPushEndpoint(sub.endpoint)) throw badRequest("That isn't a push service address.");
  if (!isKey(sub.keys?.p256dh) || !isKey(sub.keys?.auth)) throw badRequest("The subscription's keys are missing or malformed.");
  const name = clip(oneLine(typeof b.name === "string" ? b.name : ""), 60) || "Browser";
  const o = clip(origin.trim(), 200);
  const s = load();
  const id = deviceId(sub.endpoint);
  const fields = { endpoint: sub.endpoint, keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth }, name, ...(o ? { origin: o } : {}) };
  const i = s.devices.findIndex((d) => d.id === id);
  if (i >= 0) s.devices[i] = { id, addedAt: s.devices[i].addedAt, ...fields };
  else s.devices.push({ id, addedAt: new Date().toISOString(), ...fields });
  if (s.devices.length > MAX_DEVICES) s.devices = s.devices.slice(-MAX_DEVICES); // appended in order: the oldest first
  save(s);
  sync();
  return db.settings;
}

/** DELETE /api/notifications/webpush/devices/:id. */
export function removeDevice(id: string): Settings {
  const s = load();
  const i = s.devices.findIndex((d) => d.id === id);
  if (i < 0) throw notFound("Device");
  s.devices.splice(i, 1);
  save(s);
  sync();
  return db.settings;
}

// ---------- sending ----------
/** A failed send as "<status> <reason>": Apple's JSON `reason`, Mozilla's `message`, else the error's own message. */
function failure(e: any): string {
  let body: any;
  try { body = JSON.parse(e?.body); } catch { /* not JSON */ }
  const reason = typeof body?.reason === "string" ? body.reason : typeof body?.message === "string" ? body.message : String(e?.message ?? e);
  return clip(oneLine(typeof e?.statusCode === "number" ? `${e.statusCode} ${reason}` : reason), 120);
}

/**
 * Send to every device (or only `onlyId`) at once. A device the push service calls gone (404/410) is removed; another
 * failure becomes its lastError, a success clears it. Never throws; errors are "<device name>: <failure>".
 */
export async function sendWebPush(payload: WebPushPayload, urgency: "normal" | "high", onlyId?: string): Promise<{ sent: number; errors: string[] }> {
  try {
    const pick = () => load().devices.filter((d) => onlyId === undefined || d.id === onlyId);
    if (!pick().length) return { sent: 0, errors: [] };
    const { publicKey, privateKey } = vapidKeys(); // before picking: a new pair drops the devices
    const targets = pick();
    if (!targets.length) return { sent: 0, errors: [] };
    const json = JSON.stringify(payload);
    const results = await Promise.allSettled(targets.map(async (d) => webpush.sendNotification(
      { endpoint: d.endpoint, keys: d.keys }, json,
      {
        vapidDetails: { subject: d.origin?.startsWith("https://") ? d.origin : "mailto:dull@example.com", publicKey, privateKey },
        TTL: 86400, urgency, timeout: 10000,
      },
    )));
    const s = load(); // the same object unless initWebPush ran meanwhile; devices are found again by id
    let sent = 0, changed = false;
    const errors: string[] = [];
    results.forEach((r, i) => {
      const d = s.devices.find((x) => x.id === targets[i].id);
      const name = targets[i].name;
      if (r.status === "fulfilled") {
        sent++;
        if (d?.lastError) { delete d.lastError; changed = true; }
        return;
      }
      const status = (r.reason as any)?.statusCode;
      if (status === 404 || status === 410) {
        console.log(`web push: ${name} is gone (${status}), removed`);
        errors.push(`${name}: the push service says it's gone (${status}), removed`);
        if (d) { s.devices.splice(s.devices.indexOf(d), 1); changed = true; }
        return;
      }
      const why = failure(r.reason);
      console.error(`web push to ${name} failed: ${why}`);
      errors.push(`${name}: ${why}`);
      if (d && d.lastError !== why) { d.lastError = why; changed = true; }
    });
    if (changed) { save(s); sync(); }
    return { sent, errors };
  } catch (e: any) {
    console.error("web push failed:", e?.message ?? e);
    return { sent: 0, errors: [String(e?.message ?? e)] };
  }
}
