// The cross-site check on /api writes (security.ts): a browser's write must come from the page's own host.
import { describe, expect, it } from "vitest";
import { originOk } from "../src/security.ts";

const HOST = "192.0.2.10:4280";

describe("originOk", () => {
  it("reads always pass; writes without Origin (runner, curl, e2e) pass", () => {
    for (const m of ["GET", "HEAD", "OPTIONS", "get"]) expect(originOk(m, "http://evil.example", HOST, undefined, false)).toBe(true);
    for (const m of ["POST", "PUT", "PATCH", "DELETE"]) expect(originOk(m, undefined, HOST, undefined, false)).toBe(true);
  });
  it("a write from the same host passes; another host, port, a bad or null Origin gets refused", () => {
    expect(originOk("POST", `http://${HOST}`, HOST, undefined, false)).toBe(true);
    expect(originOk("DELETE", "http://LOCALHOST:4280", "localhost:4280", undefined, true)).toBe(true);
    expect(originOk("POST", "http://evil.example", HOST, undefined, false)).toBe(false);
    expect(originOk("POST", "http://192.0.2.10:5173", HOST, undefined, false)).toBe(false);
    expect(originOk("PATCH", "null", HOST, undefined, false)).toBe(false);
    expect(originOk("PUT", "not a url", HOST, undefined, false)).toBe(false);
    expect(originOk("POST", `http://${HOST}`, undefined, undefined, false)).toBe(false);
  });
  it("X-Forwarded-Host counts only from a loopback socket (the Vite dev proxy)", () => {
    expect(originOk("POST", "http://192.0.2.10:5173", "localhost:4280", "192.0.2.10:5173", true)).toBe(true);
    expect(originOk("POST", "http://192.0.2.10:5173", "localhost:4280", "192.0.2.10:5173, x", true)).toBe(true);
    expect(originOk("POST", "http://evil.example", HOST, "evil.example", false)).toBe(false);
  });
});
