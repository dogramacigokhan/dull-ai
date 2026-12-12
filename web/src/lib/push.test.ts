import { describe, expect, it } from "vitest";
import { deviceIdOf, deviceName, pushSupport, type PushEnv } from "./push";

const READY: PushEnv = {
  secure: true,
  serviceWorker: true,
  pushManager: true,
  ios: false,
  standalone: false,
};

describe("pushSupport", () => {
  it.each<[string, Partial<PushEnv>, ReturnType<typeof pushSupport>]>([
    ["a computer browser over https or localhost", {}, "ready"],
    ["the iPhone Home Screen app over https", { ios: true, standalone: true }, "ready"],
    ["plain http, before anything else", { secure: false, ios: true, serviceWorker: false }, "needsHttps"],
    ["the http Home Screen app", { secure: false, ios: true, standalone: true }, "needsHttps"],
    ["an iPhone Safari tab (no PushManager)", { ios: true, pushManager: false }, "needsHomeScreen"],
    ["a browser without PushManager", { pushManager: false }, "unsupported"],
    ["a browser without service workers", { serviceWorker: false }, "unsupported"],
    ["an old iPhone's Home Screen app", { ios: true, standalone: true, pushManager: false }, "unsupported"],
  ])("%s", (_, env, expected) => {
    expect(pushSupport({ ...READY, ...env })).toBe(expected);
  });
});

describe("deviceName", () => {
  const ua = {
    iphone:
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1",
    ipadDesktop:
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15",
    ipadOld:
      "Mozilla/5.0 (iPad; CPU OS 16_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.4 Mobile/15E148 Safari/604.1",
    android:
      "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.6778.135 Mobile Safari/537.36",
    samsung:
      "Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/26.0 Chrome/122.0.6261.105 Mobile Safari/537.36",
    edge: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.6778.86 Safari/537.36 Edg/131.0.2903.86",
    chromeWin:
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.6778.86 Safari/537.36",
    firefoxMac: "Mozilla/5.0 (Macintosh; Intel Mac OS X 14.7; rv:133.0) Gecko/20100101 Firefox/133.0",
    chromeLinux:
      "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.6778.85 Safari/537.36",
  };

  it.each<[string, string, number, string]>([
    ["iPhone", ua.iphone, 5, "iPhone"],
    ["iPad that says Macintosh", ua.ipadDesktop, 5, "iPad"],
    ["iPad that says iPad", ua.ipadOld, 5, "iPad"],
    ["Mac Safari (no touch)", ua.ipadDesktop, 0, "Mac · Safari"],
    ["Android Chrome", ua.android, 5, "Android · Chrome"],
    ["Samsung Internet", ua.samsung, 5, "Android · Samsung Internet"],
    ["Edge on Windows", ua.edge, 0, "Windows · Edge"],
    ["Chrome on Windows", ua.chromeWin, 0, "Windows · Chrome"],
    ["Firefox on a Mac", ua.firefoxMac, 0, "Mac · Firefox"],
    ["Chrome on Linux", ua.chromeLinux, 0, "Linux · Chrome"],
    ["anything else", "curl/8.0", 0, "Browser"],
  ])("%s", (_, userAgent, touchPoints, expected) => {
    expect(deviceName(userAgent, touchPoints)).toBe(expected);
  });
});

describe("deviceIdOf", () => {
  it("matches the server's id for the same endpoint", async () => {
    await expect(deviceIdOf("https://web.push.apple.com/QGuQyavXutnMH5zM")).resolves.toBe(
      "jQHOPxU8QrNvTZgEVTIRlX",
    );
  });
});
