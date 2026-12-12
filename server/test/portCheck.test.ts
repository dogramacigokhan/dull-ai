import { describe, expect, it } from "vitest";
import { alertDue, portVerdict, probeHost } from "../src/portCheck.ts";

describe("portVerdict", () => {
  it("passes on two answers with this boot's nonce in a row", () => {
    expect(portVerdict(["ok"], 10, 4280)).toBeNull();
    expect(portVerdict(["ok", "ok"], 20, 4280)).toEqual({ ok: true });
    expect(portVerdict(["none", "ok", "ok"], 3000, 4280)).toEqual({ ok: true });
  });
  it("fails at once when another process answers", () => {
    expect(portVerdict(["other"], 5, 4280)).toEqual({ ok: false, why: "another process answers on port 4280" });
    expect(portVerdict(["ok", "other"], 5, 4280)).toMatchObject({ ok: false });
  });
  it("retries no answer until the limit, then says why", () => {
    expect(portVerdict(["none", "none"], 14_999, 4280)).toBeNull();
    expect(portVerdict(["none", "none"], 15_000, 4280)).toEqual({ ok: false, why: "nothing answers on port 4280 within 15s (connections hang or are refused)" });
    expect(portVerdict(["ok", "none", "ok", "none"], 15_000, 4280)).toMatchObject({ ok: false, why: expect.stringContaining("only some connections") });
  });
});

describe("alertDue", () => {
  const at = "2026-11-25T16:04:00.000Z";
  const t = Date.parse(at);
  it("is due without an earlier push, and 30 minutes after one", () => {
    expect(alertDue(null, t)).toBe(true);
    expect(alertDue("not a time", t)).toBe(true);
    expect(alertDue(at, t + 29 * 60_000)).toBe(false);
    expect(alertDue(at, t + 30 * 60_000)).toBe(true);
  });
});

describe("probeHost", () => {
  it("asks loopback for all interfaces", () => {
    expect(probeHost("0.0.0.0")).toBe("127.0.0.1");
    expect(probeHost("::")).toBe("[::1]");
    expect(probeHost("192.0.2.5")).toBe("192.0.2.5");
    expect(probeHost("fd00::5")).toBe("[fd00::5]");
  });
});
