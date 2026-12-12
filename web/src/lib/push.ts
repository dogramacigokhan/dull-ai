// Web push on this device (d-0150): the service worker (public/sw.js), this browser's subscription and whether it
// can get push at all. An iPhone needs iOS 16.4+, an https address and Dull opened from its Home Screen icon; the
// permission prompt shows only from a tap. The pure parts (pushSupport, deviceName, deviceIdOf) are unit-tested.
import type { Settings } from "@shared/types";
import { api, ApiError } from "./api";

export type PushSupport = "ready" | "needsHttps" | "needsHomeScreen" | "unsupported";

export interface PushEnv {
  /** A secure context: https, or localhost on a computer. */
  secure: boolean;
  serviceWorker: boolean;
  pushManager: boolean;
  /** An iPhone or iPad: its browsers get push only in the Home Screen app. */
  ios: boolean;
  /** Opened from the Home Screen icon (display-mode standalone). */
  standalone: boolean;
}

/** What this browser still needs before it can get push, in the order the owner fixes it. */
export function pushSupport(env: PushEnv): PushSupport {
  if (!env.secure) return "needsHttps";
  // iOS Safari tabs have no PushManager: the Home Screen app is the fix, not "unsupported"
  if (env.ios && !env.standalone) return "needsHomeScreen";
  if (!env.serviceWorker || !env.pushManager) return "unsupported";
  return "ready";
}

/** An iPad's Safari says Macintosh; its touch points give it away. */
const isIpad = (ua: string, maxTouchPoints: number) =>
  /iPad/.test(ua) || (/Macintosh/.test(ua) && maxTouchPoints > 1);
const isIos = (ua: string, maxTouchPoints: number) => /iPhone|iPod/.test(ua) || isIpad(ua, maxTouchPoints);

// First match wins: Edge and Opera also say Chrome, Chrome also says Safari, Android also says Linux.
const BROWSERS: readonly (readonly [RegExp, string])[] = [
  [/Edg(?:A|iOS)?\//, "Edge"],
  [/OPR\//, "Opera"],
  [/SamsungBrowser\//, "Samsung Internet"],
  [/Firefox\/|FxiOS\//, "Firefox"],
  [/Chrome\/|CriOS\//, "Chrome"],
  [/Safari\//, "Safari"],
];
const SYSTEMS: readonly (readonly [RegExp, string])[] = [
  [/Android/, "Android"],
  [/CrOS/, "ChromeOS"],
  [/Windows/, "Windows"],
  [/Macintosh|Mac OS X/, "Mac"],
  [/Linux/, "Linux"],
];

/** The name a device gets in the list: "iPhone", "iPad", "Android · Chrome", "Mac · Safari", "Windows · Edge". */
export function deviceName(ua: string, maxTouchPoints: number): string {
  if (/iPhone/.test(ua)) return "iPhone";
  if (isIpad(ua, maxTouchPoints)) return "iPad";
  const system = SYSTEMS.find(([re]) => re.test(ua))?.[1];
  const browser = BROWSERS.find(([re]) => re.test(ua))?.[1];
  return [system, browser].filter(Boolean).join(" · ") || "Browser";
}

/** A phone or tablet (the row's icon). */
export const isMobileName = (name: string) => /^(iPhone|iPad|Android)/.test(name);

/**
 * A device's id: the first 22 characters of base64url(SHA-256(endpoint)), the same the server computes
 * (PushDevice.id), so this browser finds itself in NotificationSettings.devices.
 */
export async function deviceIdOf(endpoint: string): Promise<string> {
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(endpoint)));
  return btoa(String.fromCharCode(...hash))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "")
    .slice(0, 22);
}

/** This browser, read now. */
export function currentEnv(): PushEnv {
  const nav = navigator as Navigator & { standalone?: boolean };
  return {
    secure: window.isSecureContext,
    serviceWorker: "serviceWorker" in navigator,
    pushManager: "PushManager" in window,
    ios: isIos(navigator.userAgent, navigator.maxTouchPoints),
    standalone: window.matchMedia("(display-mode: standalone)").matches || nav.standalone === true,
  };
}

export const thisDeviceName = () => deviceName(navigator.userAgent, navigator.maxTouchPoints);

/**
 * Registers /sw.js once at startup (where a service worker can run: https or localhost) and opens the in-app path it
 * posts when a notification is tapped while Dull is open. Errors are logged, never thrown.
 */
export function registerServiceWorker(navigate: (path: string) => void): void {
  if (!("serviceWorker" in navigator) || !window.isSecureContext) return;
  navigator.serviceWorker.addEventListener("message", (e: MessageEvent) => {
    const data = e.data as { type?: unknown; url?: unknown } | null;
    if (data?.type === "dull:open" && typeof data.url === "string" && data.url.startsWith("/"))
      navigate(data.url);
  });
  navigator.serviceWorker
    .register("/sw.js", { scope: "/" })
    .catch((e: unknown) => console.error("Service worker registration failed:", e));
}

/** "granted" | "denied" | "default"; "default" where the browser has no notifications at all. */
export const notificationPermission = (): NotificationPermission =>
  "Notification" in window ? Notification.permission : "default";

/**
 * The permission prompt. Call it synchronously in the tap handler and hand the promise to enablePush: iOS shows the
 * prompt only from a user gesture, and anything awaited first (a mutation's own steps too) loses it.
 */
export const askPermission = (): Promise<NotificationPermission> =>
  "Notification" in window ? Notification.requestPermission() : Promise.resolve("default");

async function subscription(): Promise<PushSubscription | null> {
  if (!("serviceWorker" in navigator)) return null;
  const registration = await navigator.serviceWorker.getRegistration("/");
  return (await registration?.pushManager?.getSubscription()) ?? null;
}

const fromBase64Url = (s: string) =>
  Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (s.length % 4)) % 4)), (c) =>
    c.charCodeAt(0),
  );

/** The server forgets this subscription's device (already gone is fine), then the browser drops it. */
async function forget(sub: PushSubscription): Promise<void> {
  await api.removePushDevice(await deviceIdOf(sub.endpoint)).catch((e: unknown) => {
    if (!(e instanceof ApiError && e.status === 404)) throw e;
  });
  await sub.unsubscribe();
}

/**
 * Turns push on for this browser: once `permission` (askPermission, started in the tap) is granted, subscribes
 * afresh with the server's key and adds this device on the server. Enable runs only from Off, so a subscription the
 * browser still holds is stale (another key, or one the server dropped): it is forgotten first, never reused.
 */
export async function enablePush(permission: Promise<NotificationPermission>): Promise<Settings> {
  const answer = await permission;
  if (answer !== "granted") {
    throw new Error(
      answer === "denied" ? "Notifications are blocked for Dull." : "Notifications weren't allowed.",
    );
  }
  // register is a no-op for the same script; ready waits until it is active (it skips waiting)
  await navigator.serviceWorker.register("/sw.js", { scope: "/" });
  const [{ publicKey }, registration] = await Promise.all([api.webPushKey(), navigator.serviceWorker.ready]);
  const stale = await registration.pushManager.getSubscription();
  if (stale) await forget(stale);
  const sub = await registration.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: fromBase64Url(publicKey),
  });
  return api.addPushDevice({ subscription: sub.toJSON(), name: thisDeviceName() });
}

/** Turns push off for this browser: the server forgets the device, then it unsubscribes. */
export async function disablePush(): Promise<void> {
  const sub = await subscription();
  if (sub) await forget(sub);
}

/** This browser's device id (its current subscription's), or null when it has none. */
export async function thisDeviceId(): Promise<string | null> {
  const sub = await subscription();
  return sub ? deviceIdOf(sub.endpoint) : null;
}
