// Web push: which endpoints may be sent to, the device id the browser shares, the devices file (endpoints and keys never
// leave it) and a send's options. web-push is mocked: no real key pair, no request. DULL_SECRETS_DIR is a temp folder.
import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "../src/store.ts";
import { addDevice, deviceId, initWebPush, isPushEndpoint, removeDevice, sendWebPush, vapidPublicKey } from "../src/webPush.ts";

const sendNotification = vi.hoisted(() => vi.fn());
vi.mock("web-push", () => ({ default: { sendNotification, generateVAPIDKeys: () => ({ publicKey: "BPUBLICKEY", privateKey: "PRIVATEKEY" }) } }));

const file = () => path.join(process.env.DULL_SECRETS_DIR!, "webpush.json");
const stored = () => JSON.parse(fs.readFileSync(file(), "utf8"));
const APPLE = "https://web.push.apple.com/QGuQyavXutnMH5zM";
// Made up: web-push is mocked, so only their shape (base64url) counts
const KEYS = { p256dh: "BFake-p256dh-of-the-test-phone", auth: "fake-auth-of-the-test-phone" };
/** A URL with user info on a push host (built, so the public copy's scan doesn't read user@host as an email). */
const withUser = (userInfo: string, host: string) => `https://${userInfo}@${host}/x`;
const body = (endpoint = APPLE, name: unknown = "iPhone", keys: Record<string, unknown> = KEYS) => ({ subscription: { endpoint, keys }, name });

beforeEach(() => {
  fs.rmSync(file(), { force: true });
  initWebPush();
  sendNotification.mockReset();
});

describe("isPushEndpoint", () => {
  it("takes https addresses on the big push services", () => {
    for (const url of [
      APPLE, "https://api.push.apple.com/3/device/abc", "https://fcm.googleapis.com/fcm/send/abc:def",
      "https://updates.push.services.mozilla.com/wpush/v2/gAAAA", "https://wns2-par02p.notify.windows.com/w/?token=BQYAAA",
    ]) expect(isPushEndpoint(url), url).toBe(true);
  });
  it("refuses anything else", () => {
    for (const url of [
      "http://web.push.apple.com/abc", "https://evilpush.apple.com.attacker.net/x", "https://evilpush.apple.com/x",
      "https://push.apple.com.example.com/x", "https://example.com/push.apple.com", "https://192.0.2.1/x", "not a url", "",
      `https://web.push.apple.com/${"a".repeat(2048)}`,
      // web-push's legacy url.parse would send these elsewhere (127.0.0.1) or with a port / credentials
      "https://127.0.0.1'.fcm.googleapis.com/x", "https://web.push.apple.com:8443/x", withUser("user:pass", "web.push.apple.com"),
      withUser("user", "fcm.googleapis.com"), "https://fcm.googleapis.com/x y", "https://fcm.googleapis.com\\@127.0.0.1/x",
    ]) expect(isPushEndpoint(url), url).toBe(false);
    expect(isPushEndpoint(undefined)).toBe(false);
  });
});

describe("deviceId", () => {
  it("matches the browser's id for the same endpoint (shared vector)", () => {
    expect(deviceId(APPLE)).toBe("jQHOPxU8QrNvTZgEVTIRlX");
  });
});

describe("the devices", () => {
  it("refuses an endpoint off the push services and malformed keys, without echoing them", () => {
    expect(() => addDevice(body("https://example.com/hook"), "")).toThrow("That isn't a push service address.");
    expect(() => addDevice(body("http://web.push.apple.com/x"), "")).toThrow("That isn't a push service address.");
    expect(() => addDevice({ name: "x" }, "")).toThrow(/push service address/);
    expect(() => addDevice(body(APPLE, "iPhone", { p256dh: "not base64!", auth: KEYS.auth }), "")).toThrow(/keys/);
    expect(() => addDevice(body(APPLE, "iPhone", { p256dh: KEYS.p256dh, auth: "a".repeat(201) }), "")).toThrow(/keys/);
    expect(fs.existsSync(file())).toBe(false);
  });
  it("stores endpoint and keys in the secrets file; settings carry only id, name and addedAt", () => {
    const s = addDevice(body(APPLE, "  iPhone\n "), "https://dull.example.com");
    expect(s.notifications.devices).toEqual([{ id: deviceId(APPLE), name: "iPhone", addedAt: expect.any(String) }]);
    const json = JSON.stringify(db.settings);
    expect(json).not.toContain(APPLE);
    expect(json).not.toContain(KEYS.p256dh);
    expect(stored().devices[0]).toMatchObject({ id: deviceId(APPLE), endpoint: APPLE, keys: KEYS, origin: "https://dull.example.com" });
  });
  it("refreshes a device with the same endpoint (keeps addedAt), names a nameless one Browser", async () => {
    addDevice(body(APPLE, ""), "");
    const addedAt = stored().devices[0].addedAt;
    await new Promise((r) => setTimeout(r, 5));
    addDevice(body(APPLE, "iPhone", { ...KEYS, auth: "bnewAuthKey_-" }), "");
    expect(stored().devices).toHaveLength(1);
    expect(stored().devices[0]).toMatchObject({ name: "iPhone", addedAt, keys: { auth: "bnewAuthKey_-" } });
    expect(db.settings.notifications.devices.map((d) => d.name)).toEqual(["iPhone"]);
  });
  it("keeps at most 20, dropping the oldest", () => {
    for (let i = 0; i < 21; i++) addDevice(body(`${APPLE}${i}`, `D${i}`), "");
    expect(db.settings.notifications.devices.map((d) => d.name)).toEqual(Array.from({ length: 20 }, (_, i) => `D${i + 1}`));
  });
  it("removes a device by id, 404 for an unknown one; boot reads them back from the file", () => {
    addDevice(body(APPLE), "");
    addDevice(body(`${APPLE}2`, "Mac · Safari"), "");
    expect(() => removeDevice("nope")).toThrow(/not found/);
    removeDevice(deviceId(APPLE));
    db.settings.notifications.devices = [];
    initWebPush();
    expect(db.settings.notifications.devices.map((d) => d.name)).toEqual(["Mac · Safari"]);
  });
  it("makes the VAPID pair once and keeps the private key out of everything but the file", () => {
    expect(vapidPublicKey()).toBe("BPUBLICKEY");
    expect(stored()).toMatchObject({ publicKey: "BPUBLICKEY", privateKey: "PRIVATEKEY" });
    expect(JSON.stringify(db.settings)).not.toContain("PRIVATEKEY");
  });
  it("drops the devices when it makes a new pair: they were subscribed with the old key", () => {
    addDevice(body(APPLE), "");
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    vapidPublicKey();
    expect(stored()).toMatchObject({ publicKey: "BPUBLICKEY", devices: [] });
    expect(db.settings.notifications.devices).toEqual([]);
    log.mockRestore();
  });
  it("moves a file that doesn't parse aside (logging none of it) and starts empty", () => {
    fs.writeFileSync(file(), `{"privateKey":"PRIVATEKEY",`);
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    initWebPush();
    expect(db.settings.notifications.devices).toEqual([]);
    expect(fs.existsSync(file())).toBe(false);
    const aside = fs.readdirSync(path.dirname(file())).filter((f) => f.startsWith("webpush.json.bad-"));
    expect(aside).toHaveLength(1);
    expect(fs.readFileSync(path.join(path.dirname(file()), aside[0]), "utf8")).toBe(`{"privateKey":"PRIVATEKEY",`);
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls.flat().join(" ")).not.toContain("PRIVATEKEY");
    log.mockRestore();
  });
});

describe("sendWebPush", () => {
  beforeEach(() => { vapidPublicKey(); }); // the browser fetches the key before it subscribes
  it("sends the payload with the VAPID details, subject = the device's https origin else a mailto", async () => {
    sendNotification.mockResolvedValue({ statusCode: 201 });
    addDevice(body(APPLE), "https://dull.example.com");
    addDevice(body(`${APPLE}2`, "Laptop"), "http://localhost:4280");
    const payload = { title: "Dull", body: "Hi", url: "/settings", tag: "dull-test" };
    expect(await sendWebPush(payload, "high")).toEqual({ sent: 2, errors: [] });
    const [sub, json, options] = sendNotification.mock.calls[0];
    expect(sub).toEqual({ endpoint: APPLE, keys: KEYS });
    expect(JSON.parse(json)).toEqual(payload);
    expect(options).toEqual({
      vapidDetails: { subject: "https://dull.example.com", publicKey: "BPUBLICKEY", privateKey: "PRIVATEKEY" }, TTL: 86400, urgency: "high", timeout: 10000,
    });
    expect(sendNotification.mock.calls[1][2].vapidDetails.subject).toBe("mailto:dull@example.com");
  });
  it("sends to one device when asked, and never throws", async () => {
    addDevice(body(APPLE), "");
    addDevice(body(`${APPLE}2`, "Laptop"), "");
    sendNotification.mockImplementation(() => { throw new Error("boom"); });
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await sendWebPush({ title: "t", body: "b", url: "/" }, "normal", deviceId(`${APPLE}2`))).toEqual({ sent: 0, errors: ["Laptop: boom"] });
    expect(sendNotification).toHaveBeenCalledTimes(1);
    log.mockRestore();
  });
});
