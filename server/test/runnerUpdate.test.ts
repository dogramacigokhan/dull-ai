// Runner self-update (d-0084): requestUpdate over a real runner connection (answer, guards, timeout, a lost connection),
// the update_status frame's checks, and the update_runner tool's targets and lines.
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { RUNNER_PROTOCOL, RUNNER_WS_PATH, type RunnerFrame, type ServerFrame } from "../../shared/runner.ts";
import type { Machine } from "../../shared/types.ts";
import { createPairing, handleUpgrade, pair, requestUpdate, revokeMachine, toUpdateStatus } from "../src/machines.ts";
import { statusLine, updateTargets } from "../src/runnerUpdate.ts";
import { LOCAL_NAME } from "../src/util.ts";

describe("requestUpdate over a runner connection", () => {
  let server: http.Server;
  let port = 0;
  const sockets: WebSocket[] = [];
  const pairOnly = (name: string, version: string) =>
    pair({ code: createPairing(null).code, name, version, protocol: RUNNER_PROTOCOL }, "192.0.2.40");

  /** A connected runner (version) that answers `update` frames with answer(f) (null = silence). */
  async function fakeRunner(name: string, version: string, answer: (f: Extract<ServerFrame, { t: "update" }>) => RunnerFrame | null = () => null) {
    const { machineId, token } = pairOnly(name, version);
    const ws = new WebSocket(`ws://127.0.0.1:${port}${RUNNER_WS_PATH}`, { headers: { Authorization: `Bearer ${token}` } });
    sockets.push(ws);
    await new Promise((resolve, reject) => { ws.once("open", resolve); ws.once("error", reject); });
    const got: ServerFrame[] = [];
    const welcome = new Promise<void>((resolve) => ws.on("message", (d) => {
      const f = JSON.parse(String(d)) as ServerFrame;
      got.push(f);
      if (f.t === "welcome") resolve();
      if (f.t === "update") { const a = answer(f); if (a) ws.send(JSON.stringify(a)); }
    }));
    ws.send(JSON.stringify({ t: "hello", version, protocol: RUNNER_PROTOCOL, os: "macOS 26.1 (arm64)", arch: "arm64", hostname: name, roots: ["/Users/me/Projects"], node: "v24" }));
    await welcome;
    return { machineId, ws, got };
  }

  beforeAll(async () => {
    server = http.createServer().on("upgrade", handleUpgrade);
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    port = (server.address() as AddressInfo).port;
  });
  afterAll(() => {
    for (const ws of sockets) ws.close();
    server.close();
  });

  it("sends `update` with now and resolves with the runner's checked answer", async () => {
    const mac = await fakeRunner("Up Mac", "0.8.0", (f) => ({
      t: "update_status", id: f.id, state: f.now ? "updating" : "waiting", from: "0.8.0", to: "0.8.1", detail: "1 session runs\nstill",
    }));
    await expect(requestUpdate(mac.machineId, false)).resolves.toEqual({ state: "waiting", from: "0.8.0", to: "0.8.1", detail: "1 session runs still" });
    await expect(requestUpdate(mac.machineId, true)).resolves.toMatchObject({ state: "updating" });
    expect(mac.got.filter((f) => f.t === "update").map((f) => (f as { now: boolean }).now)).toEqual([false, true]);
  });

  it("an older runner gets the manual command and no frame; offline, revoked, unknown and this computer get a line", async () => {
    const old = await fakeRunner("Old Mac", "0.7.0");
    await expect(requestUpdate(old.machineId, false)).rejects.toThrow(
      "Old Mac's runner 0.7.0 can't update itself: run `dull-runner update` in Terminal on Old Mac (once; later updates are automatic)");
    expect(old.got.some((f) => f.t === "update")).toBe(false);
    const away = pairOnly("Away Mac", "0.8.0");
    await expect(requestUpdate(away.machineId, false)).rejects.toThrow("Away Mac is offline");
    revokeMachine(away.machineId);
    await expect(requestUpdate(away.machineId, false)).rejects.toThrow("Away Mac is revoked");
    await expect(requestUpdate("m_nope", false)).rejects.toThrow("No paired machine m_nope");
    await expect(requestUpdate("local", false)).rejects.toThrow(`${LOCAL_NAME} has no runner`);
  });

  it("no answer in time, or the connection goes before the answer: rejected", async () => {
    const slow = await fakeRunner("Slow Mac", "0.8.0");
    await expect(requestUpdate(slow.machineId, false, 50)).rejects.toThrow("Slow Mac didn't answer the update within 0 s");
    const gone = await fakeRunner("Gone Mac", "0.8.0", () => { setTimeout(() => gone.ws.close(), 10); return null; });
    await expect(requestUpdate(gone.machineId, true)).rejects.toThrow("Lost the connection to Gone Mac");
  });
});

describe("update_status frames (toUpdateStatus)", () => {
  it("keeps a known state; an unknown one is failed; texts are one line and clipped; an empty to is null", () => {
    expect(toUpdateStatus({ state: "current", from: "0.8.0", to: "0.8.0", detail: "" })).toEqual({ state: "current", from: "0.8.0", to: "0.8.0", detail: "" });
    expect(toUpdateStatus({ state: "off", from: "0.8.0", to: "", detail: "x".repeat(600) })).toMatchObject({ to: null });
    expect(toUpdateStatus({ state: "off", from: 3, detail: "x".repeat(600) }).detail.length).toBeLessThanOrEqual(500);
    expect(toUpdateStatus({ state: "exploded", from: "0.8.0", to: null, detail: "boom" })).toEqual({
      state: "failed", from: "0.8.0", to: null, detail: "an unreadable answer (state exploded)",
    });
  });
});

describe("update_runner: targets and lines", () => {
  const m = (id: string, name: string, status: Machine["status"]) => ({ id, name, status }) as Machine;
  const machines = [m("m_a", "Mac", "online"), m("m_b", "Studio", "offline"), m("m_c", "Old", "online")];

  it("none named = every online paired machine; none online or none paired = a line", () => {
    expect(updateTargets(machines, undefined)).toEqual([machines[0], machines[2]]);
    expect(updateTargets(machines, "  ")).toEqual([machines[0], machines[2]]);
    expect(updateTargets([machines[1]!], undefined)).toBe("No paired machine is online (Studio: offline): each runner checks for an update when it connects.");
    expect(updateTargets([], undefined)).toBe("No machine is paired.");
  });

  it("one by name or id (any case); this computer and an unknown name get a line", () => {
    expect(updateTargets(machines, "studio")).toEqual([machines[1]]);
    expect(updateTargets(machines, "M_C")).toEqual([machines[2]]);
    expect(updateTargets(machines, "local")).toBe(`${LOCAL_NAME} has no runner: it is the server.`);
    expect(updateTargets(machines, "Laptop")).toBe('No paired machine "Laptop". Paired: Mac (m_a), Studio (m_b), Old (m_c).');
  });

  it("a line: state, from → to when they differ, the detail", () => {
    expect(statusLine("Mac", { state: "updating", from: "0.8.0", to: "0.8.1", detail: "back in a minute" })).toBe("Mac: updating, 0.8.0 → 0.8.1 · back in a minute");
    expect(statusLine("Mac", { state: "current", from: "0.8.1", to: "0.8.1", detail: "" })).toBe("Mac: current, on 0.8.1");
    expect(statusLine("Mac", { state: "off", from: "0.8.1", to: null, detail: "not its LaunchAgent" })).toBe("Mac: off, on 0.8.1 · not its LaunchAgent");
  });
});
