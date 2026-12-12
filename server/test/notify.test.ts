// Pushover: level -> priority, quiet hours, the write-only keys endpoint, and the form fields sent (fetch stubbed); the
// fan-out to Pushover and web push (web-push mocked). DULL_SECRETS_DIR is a temp folder (vitest.config.ts): never the
// real keys, never a real request.
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NotificationSettings } from "../../shared/types.ts";
import { inQuietHours, messageFields, notify, priorityFor, pushOwner, pushoverConfigured, setPushover } from "../src/notify.ts";
import { addDevice, deviceId, initWebPush, vapidPublicKey } from "../src/webPush.ts";
import { db } from "../src/store.ts";

const sendNotification = vi.hoisted(() => vi.fn());
vi.mock("web-push", () => ({ default: { sendNotification, generateVAPIDKeys: () => ({ publicKey: "BPUBLICKEY", privateKey: "PRIVATEKEY" }) } }));

const at = (hh: number, mm = 0) => new Date(2026, 10, 13, hh, mm);
const settings = (extra: Partial<NotificationSettings> = {}): NotificationSettings => ({
  provider: "pushover", configured: true, pushover: true, devices: [], publicUrl: "http://192.0.2.245:4280/",
  events: { needsYou: "high", failed: "high", done: "normal", milestone: "off" }, ...extra,
});
const secretsFile = () => path.join(process.env.DULL_SECRETS_DIR!, "pushover.json");
const TOKEN = "atoken1234567890abcdefghijklmn";
const USER = "uuser1234567890abcdefghijklmno";

describe("inQuietHours", () => {
  it("handles a same-day window", () => {
    const q = { from: "13:00", to: "15:30" };
    expect(inQuietHours(q, at(13))).toBe(true);
    expect(inQuietHours(q, at(15, 29))).toBe(true);
    expect(inQuietHours(q, at(15, 30))).toBe(false);
    expect(inQuietHours(q, at(9))).toBe(false);
  });
  it("handles a window across midnight", () => {
    const q = { from: "22:00", to: "07:00" };
    expect(inQuietHours(q, at(23, 59))).toBe(true);
    expect(inQuietHours(q, at(0))).toBe(true);
    expect(inQuietHours(q, at(6, 59))).toBe(true);
    expect(inQuietHours(q, at(7))).toBe(false);
    expect(inQuietHours(q, at(21, 59))).toBe(false);
  });
  it("is never quiet without a usable window", () => {
    expect(inQuietHours(undefined, at(23))).toBe(false);
    expect(inQuietHours({ from: "22:00", to: "22:00" }, at(22))).toBe(false);
    expect(inQuietHours({ from: "late", to: "07:00" }, at(3))).toBe(false);
  });
});

describe("priorityFor", () => {
  it("maps levels to Pushover priorities and off to null", () => {
    const n = settings({ events: { needsYou: "high", failed: "normal", done: "quiet", milestone: "off" } });
    expect(priorityFor(n, "needsYou", at(12))).toBe(1);
    expect(priorityFor(n, "failed", at(12))).toBe(0);
    expect(priorityFor(n, "done", at(12))).toBe(-1);
    expect(priorityFor(n, "milestone", at(12))).toBeNull();
  });
  it("sends everything quiet inside quiet hours, but keeps off events off", () => {
    const n = settings({ quietHours: { from: "22:00", to: "07:00" } });
    expect(priorityFor(n, "needsYou", at(2))).toBe(-1);
    expect(priorityFor(n, "milestone", at(2))).toBeNull();
    expect(priorityFor(n, "needsYou", at(8))).toBe(1);
  });
});

describe("messageFields", () => {
  it("titles a push with the event's label unless a title is given (Ready for review)", () => {
    const task = { id: "t_1", title: "Fix crash" };
    expect(messageFields(settings(), "done", task, "All green", 0).title).toBe("Done");
    expect(messageFields(settings(), "done", task, "All green", 0, "Ready for review")).toMatchObject({ title: "Ready for review", message: "Fix crash\nAll green" });
  });
});

describe("setPushover (PUT /api/notifications/pushover)", () => {
  it("rejects missing or empty keys without echoing them", () => {
    expect(() => setPushover({ token: TOKEN })).toThrow(/required/);
    expect(() => setPushover({ token: "  ", user: USER })).toThrow(/required/);
    try { setPushover({ token: TOKEN, user: "" }); } catch (e: any) { expect(e.message).not.toContain(TOKEN); }
  });
  it("writes the keys to the secrets dir and answers with configured: true and no secrets", () => {
    const res = setPushover({ token: ` ${TOKEN} `, user: USER });
    expect(JSON.parse(fs.readFileSync(secretsFile(), "utf8"))).toEqual({ token: TOKEN, user: USER });
    expect(res.notifications.configured).toBe(true);
    expect(pushoverConfigured()).toBe(true);
    const json = JSON.stringify(res);
    expect(json).not.toContain(TOKEN);
    expect(json).not.toContain(USER);
  });
});

describe("notify", () => {
  const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => new Response("{\"status\":1}", { status: 200 }));
  beforeEach(() => {
    vi.stubGlobal("fetch", fetchMock);
    fetchMock.mockClear();
    setPushover({ token: TOKEN, user: USER });
    db.settings.notifications = settings();
  });
  afterEach(() => vi.unstubAllGlobals());

  it("posts the form fields: keys, event title, task title + one line, priority, deep link", async () => {
    expect(await notify("needsYou", { id: "t_1", title: "Fix the settings crash" }, "Claude wants to use Bash:\n  npm test")).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api.pushover.net/1/messages.json");
    expect(init.method).toBe("POST");
    expect(Object.fromEntries(init.body as URLSearchParams)).toEqual({
      token: TOKEN, user: USER, title: "Needs you", message: "Fix the settings crash\nClaude wants to use Bash: npm test", priority: "1",
      url: "http://192.0.2.245:4280/tasks/t_1", url_title: "Open task",
    });
  });
  it("sends nothing for an event that is off, and leaves out the link without a public URL", async () => {
    expect(await notify("milestone", { id: "t_1", title: "X" }, "Step done")).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
    db.settings.notifications = settings({ publicUrl: "" });
    await notify("done", { id: "t_1", title: "X" }, "All green");
    const fields = Object.fromEntries(fetchMock.mock.calls[0][1].body as URLSearchParams);
    expect(fields.priority).toBe("0");
    expect(fields).not.toHaveProperty("url");
  });
  it("never throws when Pushover refuses, and logs no secrets", async () => {
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ status: 0, token: "invalid", errors: ["application token is invalid"] }), { status: 400 }));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await notify("failed", { id: "t_1", title: "X" }, "Boom")).toBe(false);
    const logged = log.mock.calls.flat().join(" ");
    expect(logged).toContain("application token is invalid");
    expect(logged).not.toContain(TOKEN);
    log.mockRestore();
  });
});

describe("notify through both channels", () => {
  const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => new Response("{\"status\":1}", { status: 200 }));
  const APPLE = "https://web.push.apple.com/QGuQyavXutnMH5zM";
  const sub = { endpoint: APPLE, keys: { p256dh: "BFake-p256dh-of-the-test-phone", auth: "fake-auth-of-the-test-phone" } }; // made up: web-push is mocked
  const pushoverFields = () => Object.fromEntries(fetchMock.mock.calls[0][1].body as URLSearchParams);
  const webSent = (i = 0) => ({ payload: JSON.parse(sendNotification.mock.calls[i][1]), urgency: sendNotification.mock.calls[i][2].urgency });
  const webPushFile = path.join(process.env.DULL_SECRETS_DIR!, "webpush.json");
  let log: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    vi.stubGlobal("fetch", fetchMock);
    fetchMock.mockClear();
    sendNotification.mockReset().mockResolvedValue({ statusCode: 201 });
    setPushover({ token: TOKEN, user: USER });
    fs.rmSync(webPushFile, { force: true });
    initWebPush();
    db.settings.notifications = settings();
    vapidPublicKey(); // the browser fetches the key before it subscribes
    addDevice({ subscription: sub, name: "iPhone" }, "https://dull.example.com");
    log = vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => { vi.unstubAllGlobals(); log.mockRestore(); });

  it("sends the same push to Pushover and to every device: task page, one per task, urgency from the level", async () => {
    expect(await notify("needsYou", { id: "t_1", title: "Fix crash" }, "Claude wants Bash")).toBe(true);
    expect(pushoverFields()).toMatchObject({ title: "Needs you", message: "Fix crash\nClaude wants Bash", url: "http://192.0.2.245:4280/tasks/t_1" });
    expect(webSent()).toEqual({
      payload: { title: "Needs you", body: "Fix crash\nClaude wants Bash", url: "/tasks/t_1", tag: "task-t_1", silent: false }, urgency: "high",
    });
    db.settings.notifications.events.done = "quiet";
    await notify("done", { id: "t_1", title: "Fix crash" }, "");
    expect(webSent(1)).toMatchObject({ payload: { body: "Fix crash", silent: true }, urgency: "normal" });
  });
  it("leaves Pushover out when its switch is off, and still pushes to the devices", async () => {
    db.settings.notifications.pushover = false;
    expect(await notify("failed", { id: "t_1", title: "X" }, "Boom")).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(sendNotification).toHaveBeenCalledTimes(1);
    expect(await pushOwner("Dull is down", "Port 4280 is taken")).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(webSent(1)).toEqual({ payload: { title: "Dull is down", body: "Port 4280 is taken", url: "/", tag: "dull-server", silent: false }, urgency: "high" });
  });
  it("pushes to the devices in webpush.json while the settings mirror is still empty (before boot: portCheck.ts)", async () => {
    db.settings.notifications.pushover = false;
    fs.writeFileSync(webPushFile, JSON.stringify({
      publicKey: "BPUBLICKEY", privateKey: "PRIVATEKEY", devices: [{ id: deviceId(APPLE), ...sub, name: "iPhone", addedAt: "2026-12-01T00:00:00.000Z" }],
    }));
    initWebPush();
    db.settings.notifications.devices = []; // loadSettings empties it; only boot's initNotifications fills it
    sendNotification.mockClear();
    expect(await pushOwner("Dull is down", "Port 4280 is taken")).toBe(true);
    expect(sendNotification).toHaveBeenCalledTimes(1);
    expect(webSent().payload).toMatchObject({ title: "Dull is down", tag: "dull-server" });
  });
  it("answers as soon as one channel sent, without waiting for the other", async () => {
    sendNotification.mockReturnValue(new Promise(() => {})); // a push service that never answers
    expect(await pushOwner("Dull is down", "Port 4280 is taken")).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it("opens an in-app path inside the app, and through the link base on Pushover (none without one)", async () => {
    const approve = { url: "/messages/dull-agent", title: "Open the Dull agent" };
    await notify("needsYou", { id: "dull-agent", title: "Dull agent" }, "Approve", "Needs you", approve);
    expect(pushoverFields()).toMatchObject({ url: "http://192.0.2.245:4280/messages/dull-agent", url_title: "Open the Dull agent" });
    expect(webSent().payload.url).toBe("/messages/dull-agent");
    fetchMock.mockClear();
    db.settings.notifications.publicUrl = "";
    await notify("needsYou", { id: "dull-agent", title: "Dull agent" }, "Approve", "Needs you", approve);
    expect(pushoverFields()).not.toHaveProperty("url");
    expect(webSent(1).payload.url).toBe("/messages/dull-agent");
    fetchMock.mockClear();
    await notify("done", { id: "t_2", title: "Build" }, "", "Build ready", { url: "https://example.com/install", title: "Install" });
    expect(pushoverFields()).toMatchObject({ url: "https://example.com/install", url_title: "Install" });
    expect(webSent(2).payload.url).toBe("https://example.com/install");
  });
  it("removes a device the push service calls gone (410)", async () => {
    sendNotification.mockRejectedValueOnce(Object.assign(new Error("Received unexpected response code"), { statusCode: 410, body: "" }));
    db.settings.notifications.pushover = false;
    expect(await notify("failed", { id: "t_1", title: "X" }, "Boom")).toBe(false);
    expect(db.settings.notifications.devices).toEqual([]);
  });
  it("keeps a device that failed otherwise, with its last error (cleared by the next success)", async () => {
    sendNotification.mockRejectedValueOnce(Object.assign(new Error("Received unexpected response code"), { statusCode: 500, body: "{\"reason\":\"InternalServerError\"}" }));
    expect(await notify("failed", { id: "t_1", title: "X" }, "Boom")).toBe(true); // Pushover still sent
    // notify answered with Pushover's success; the web push finishes on its own
    await vi.waitFor(() => expect(db.settings.notifications.devices).toEqual([
      { id: deviceId(APPLE), name: "iPhone", addedAt: expect.any(String), lastError: "500 InternalServerError" },
    ]));
    expect(log.mock.calls.flat().join(" ")).not.toContain(APPLE);
    await notify("failed", { id: "t_1", title: "X" }, "Boom");
    await vi.waitFor(() => expect(db.settings.notifications.devices[0]).not.toHaveProperty("lastError"));
  });
});
