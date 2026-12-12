// Remote machines: pairing codes (format, typed input, expiry, single use, re-pair), runner tokens, versions, battery frames,
// a split hello over a real WebSocket.
import http from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import {
  bearer, codeMatches, consumeCode, createPairing, CROCKFORD, findMachine, handleUpgrade, issueCode, newCode, normalizeCode, pair, sha256, toBattery,
  tokenMachine, toUsageAnswer, updateFor, CODE_TTL_MS,
} from "../src/machines.ts";
import { RUNNER_PART_CHARS, RUNNER_PROTOCOL, RUNNER_WS_PATH, splitFrame, type RunnerFrame, type ServerFrame } from "../../shared/runner.ts";

const T0 = Date.UTC(2026, 10, 14, 12, 0, 0);

describe("pairing codes", () => {
  it("are 10 Crockford base32 characters shown as XXXXX-XXXXX", () => {
    const c = newCode();
    expect(c).toMatch(/^[0-9A-HJKMNP-TV-Z]{5}-[0-9A-HJKMNP-TV-Z]{5}$/);
    expect(newCode(new Uint8Array([0, 1, 2, 3, 4, 31, 32, 33, 255, 254]))).toBe("01234-Z01ZY");
    expect(CROCKFORD).toHaveLength(32);
    expect(CROCKFORD).not.toMatch(/[ILOU]/);
  });
  it("typed input is normalized: case, dashes, spaces, O → 0, I / L → 1", () => {
    expect(normalizeCode("ab1c0-d2ef3")).toBe("AB1C0D2EF3");
    expect(normalizeCode(" ab1co d2ef3 ")).toBe("AB1C0D2EF3");
    expect(normalizeCode("Il1Oo")).toBe("11100");
  });
  it("match: the right code (also typed loosely) before it expires; not a wrong one or after 10 min", () => {
    const { code, open } = issueCode(T0, null, new Uint8Array([10, 11, 12, 13, 14, 15, 16, 17, 18, 19]));
    expect(code).toBe("ABCDE-FGHJK");
    expect(open.hash).toBe(sha256("ABCDEFGHJK")); // only the hash is kept
    expect(codeMatches(open, "ABCDE-FGHJK", T0)).toBe(true);
    expect(codeMatches(open, "abcde fghjk", T0 + 1000)).toBe(true);
    expect(codeMatches(open, "ABCDE-FGHJM", T0)).toBe(false);
    expect(codeMatches(open, "ABCDE-FGHJK", T0 + CODE_TTL_MS)).toBe(false);
    expect(codeMatches(null, "ABCDE-FGHJK", T0)).toBe(false);
    expect(codeMatches(open, 12345, T0)).toBe(false);
  });
  it("single use; a new code replaces the open one; a re-pair code carries its machine", () => {
    const a = createPairing(null, T0);
    expect(a.machineId).toBeNull();
    expect(new Date(a.expiresAt).getTime()).toBe(T0 + CODE_TTL_MS);
    const b = createPairing("m_mac", T0);
    expect(consumeCode(a.code, T0)).toBeNull(); // replaced
    expect(consumeCode(b.code, T0 + 1000)).toEqual({ machineId: "m_mac" });
    expect(consumeCode(b.code, T0 + 2000)).toBeNull(); // used
    const c = createPairing(null, T0);
    expect(consumeCode(c.code, T0 + CODE_TTL_MS + 1)).toBeNull(); // expired
  });
});

describe("runner tokens", () => {
  it("only the sha256 is stored; a token finds its machine, anything else none", () => {
    const hashes = { m_a: sha256("token-a"), m_b: sha256("token-b"), broken: "not-hex" };
    expect(tokenMachine("token-b", hashes)).toBe("m_b");
    expect(tokenMachine("token-c", hashes)).toBeNull();
    expect(tokenMachine("token-a", {})).toBeNull();
  });
  it("Bearer header", () => {
    expect(bearer("Bearer abc_DEF-1")).toBe("abc_DEF-1");
    expect(bearer("bearer x")).toBe("x");
    expect(bearer("Basic x")).toBeNull();
    expect(bearer(undefined)).toBeNull();
  });
});

describe("runner versions", () => {
  it("protocol differs → needed; version differs → available", () => {
    expect(updateFor(RUNNER_PROTOCOL, "0.1.0", "0.1.0")).toBe("ok");
    expect(updateFor(RUNNER_PROTOCOL, "0.0.9", "0.1.0")).toBe("available");
    expect(updateFor(RUNNER_PROTOCOL + 1, "0.1.0", "0.1.0")).toBe("needed");
    expect(updateFor(Number("x"), "0.1.0", "0.1.0")).toBe("needed");
  });
});

describe("usage frames (toUsageAnswer, d-0132)", () => {
  it("the usage call's answer; an error or an unreadable frame is an error", () => {
    const limits = { seven_day: { utilization: 2, resets_at: "2026-12-11T18:00:00Z" } };
    expect(toUsageAnswer({ t: "usage", id: "u1", available: true, limits })).toEqual({ available: true, limits });
    expect(toUsageAnswer({ t: "usage", id: "u1", available: false })).toEqual({ available: false, limits: null });
    expect(toUsageAnswer({ t: "usage", id: "u1", error: "The usage call\ntimed out" })).toEqual({ error: "The usage call timed out" });
    expect(toUsageAnswer({ t: "usage", id: "u1", available: "yes" })).toEqual({ error: "an unreadable answer" });
    expect(toUsageAnswer({ t: "usage", id: "u1", available: true, limits: [1] })).toEqual({ error: "an unreadable answer" });
  });
});

describe("battery frames (toBattery)", () => {
  const AT = "2026-11-18T07:00:00.000Z";
  it("a valid reading, stamped; percent rounded and clamped; only the known keys", () => {
    expect(toBattery({ percent: 85, state: "discharging", minutesLeft: 252 }, AT)).toEqual({ percent: 85, state: "discharging", minutesLeft: 252, at: AT });
    expect(toBattery({ percent: 99.6, state: "charging", minutesLeft: 5, extra: "x" }, AT)).toEqual({ percent: 100, state: "charging", minutesLeft: 5, at: AT });
    expect(toBattery({ percent: -3, state: "ac", minutesLeft: null }, AT)?.percent).toBe(0);
    expect(toBattery({ percent: 140, state: "charged" }, AT)).toEqual({ percent: 100, state: "charged", minutesLeft: null, at: AT });
  });
  it("minutes: a whole number 0..10080, else null (the reading stays)", () => {
    expect(toBattery({ percent: 50, state: "discharging", minutesLeft: 10_081 }, AT)?.minutesLeft).toBeNull();
    expect(toBattery({ percent: 50, state: "discharging", minutesLeft: -1 }, AT)?.minutesLeft).toBeNull();
    expect(toBattery({ percent: 50, state: "discharging", minutesLeft: 12.5 }, AT)?.minutesLeft).toBeNull();
    expect(toBattery({ percent: 50, state: "discharging", minutesLeft: "30" }, AT)?.minutesLeft).toBeNull();
  });
  it("no battery (null) or not a battery = null", () => {
    expect(toBattery(null, AT)).toBeNull();
    expect(toBattery([85, "charging"], AT)).toBeNull();
    expect(toBattery({ percent: "85", state: "charging" }, AT)).toBeNull();
    expect(toBattery({ percent: Number.NaN, state: "charging" }, AT)).toBeNull();
    expect(toBattery({ percent: 85, state: "exploding" }, AT)).toBeNull();
  });
});

describe("split runner frames on the connection", () => {
  it("a hello sent as parts is joined, dispatched and answered with welcome", async () => {
    const { machineId, token } = pair({ code: createPairing(null).code, name: "Split Mac", version: "0.6.0", protocol: RUNNER_PROTOCOL }, "192.0.2.10");
    const server = http.createServer().on("upgrade", handleUpgrade);
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const ws = new WebSocket(`ws://127.0.0.1:${(server.address() as AddressInfo).port}${RUNNER_WS_PATH}`, { headers: { Authorization: `Bearer ${token}` } });
    try {
      await new Promise((resolve, reject) => { ws.once("open", resolve); ws.once("error", reject); });
      const welcome = new Promise<ServerFrame>((resolve) => ws.on("message", (d) => {
        const f = JSON.parse(String(d)) as ServerFrame;
        if (f.t === "welcome") resolve(f);
      }));
      const hello: RunnerFrame = {
        t: "hello", version: "0.6.0", protocol: RUNNER_PROTOCOL, os: "x".repeat(RUNNER_PART_CHARS), arch: "arm64", hostname: "mac", roots: ["/Users/me/Projects"], node: "v24",
      };
      const parts = splitFrame(JSON.stringify(hello), "0");
      expect(parts).toHaveLength(2);
      for (const p of parts) ws.send(p);
      expect(await welcome).toMatchObject({ t: "welcome", machineId, name: "Split Mac" });
      expect(findMachine(machineId)).toMatchObject({ status: "online", roots: ["/Users/me/Projects"] });
    } finally {
      ws.close();
      server.close();
    }
  });
});
