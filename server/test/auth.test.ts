// Password sign-in (auth.ts): hashing, first-run setup (empty + this computer only), the brute-force limiter, password change
// rotating the session, and that no response body ever carries the stored secrets. The secrets folder is a temp one
// (vitest.config.ts; a sub-folder here so the Pushover tests never share it): never the real one.
import fs from "node:fs";
import type { AddressInfo } from "node:net";
import path from "node:path";
import express, { type NextFunction, type Request, type Response } from "express";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  authRoutes, authStatus, changePassword, clientIp, cookieName, createLimiter, createPassword, hashPassword, isLoopback, login,
  loopbackHost, requireSession, sessionOk, verifyPassword, viaHttps,
} from "../src/auth.ts";
import { serverPort } from "../src/addresses.ts";

process.env.DULL_SECRETS_DIR = path.join(process.env.DULL_SECRETS_DIR!, "auth-test");
const authFile = () => path.join(process.env.DULL_SECRETS_DIR!, "auth.json");
const stored = () => JSON.parse(fs.readFileSync(authFile(), "utf8")) as { salt: string; hash: string; session: string };
const COOKIE = cookieName(serverPort()); // dull_session unless PORT is set
const cookie = (session: string) => `other=1; ${COOKIE}=${session}`;
const HERE = "127.0.0.1"; // this computer
const LOCAL = "localhost:4280"; // its Host header there
const PW = "correct horse battery";

beforeEach(() => fs.rmSync(authFile(), { force: true }));

describe("cookieName (one sign-in per server)", () => {
  it("dull_session on 4280, as before; any other port gets its own name", () => {
    expect(cookieName(4280)).toBe("dull_session");
    expect(cookieName(4281)).toBe("dull_session_4281");
    expect(cookieName(80)).toBe("dull_session_80");
  });
  it("a cookie of another port's server doesn't sign in here", async () => {
    await createPassword(PW, HERE, LOCAL);
    const other = COOKIE === "dull_session" ? "dull_session_4281" : "dull_session";
    expect(sessionOk(`${other}=${stored().session}`)).toBe(false);
    expect(sessionOk(`${other}=${stored().session}; ${COOKIE}=${stored().session}`)).toBe(true);
  });
});

describe("hashPassword / verifyPassword", () => {
  it("accepts the password and rejects others; a fresh salt per hash", async () => {
    const a = await hashPassword(PW);
    expect(await verifyPassword(PW, a)).toBe(true);
    expect(await verifyPassword(`${PW}!`, a)).toBe(false);
    expect(await verifyPassword("", a)).toBe(false);
    const b = await hashPassword(PW);
    expect(b.salt).not.toBe(a.salt);
    expect(b.hash).not.toBe(a.hash);
  });
});

describe("isLoopback / clientIp", () => {
  it("knows this computer's addresses", () => {
    for (const ip of ["127.0.0.1", "::1", "::ffff:127.0.0.1"]) expect(isLoopback(ip)).toBe(true);
    for (const ip of ["192.0.2.50", "::ffff:192.0.2.245", "192.0.2.3", ""]) expect(isLoopback(ip)).toBe(false);
  });
  it("trusts X-Forwarded-For only from a loopback socket (the Vite dev proxy)", () => {
    expect(clientIp("::1", "::ffff:192.0.2.50")).toBe("::ffff:192.0.2.50");
    expect(clientIp("127.0.0.1", "10.0.0.9, ::ffff:192.0.2.50")).toBe("::ffff:192.0.2.50");
    expect(clientIp("::ffff:192.0.2.50", "127.0.0.1")).toBe("::ffff:192.0.2.50");
    expect(clientIp("::1", undefined)).toBe("::1");
  });
});

describe("createPassword (first run)", () => {
  it("only from this computer, only while none is set", async () => {
    expect(authStatus(HERE, LOCAL)).toEqual({ configured: false, canSetup: true });
    expect(authStatus("192.0.2.50", LOCAL)).toEqual({ configured: false, canSetup: false });
    await expect(createPassword(PW, "192.0.2.50", LOCAL)).rejects.toMatchObject({ status: 403, message: expect.stringMatching(/on the computer Dull runs on/) });
    await expect(createPassword("short", HERE, LOCAL)).rejects.toMatchObject({ status: 400 });
    expect(fs.existsSync(authFile())).toBe(false);

    const session = await createPassword(PW, HERE, LOCAL);
    expect(session).toBe(stored().session);
    expect(stored().hash).not.toContain(PW);
    expect(authStatus(HERE, LOCAL)).toEqual({ configured: true, canSetup: false });
    await expect(createPassword("another password", HERE, LOCAL)).rejects.toMatchObject({ status: 409 });
    expect(await login(PW, "10.1.0.1")).toBe(session);
  });
  it("only when the Host header names this computer too (DNS rebinding: a page at evil.example on a loopback socket)", async () => {
    for (const h of ["localhost", "LOCALHOST:4280", "127.0.0.1:5173", "[::1]:4280", "[::1]"]) expect(loopbackHost(h)).toBe(true);
    for (const h of ["evil.example:4280", "localhost.evil.example", "127.0.0.1.nip.io", "192.0.2.50:4280", "[::2]", "", undefined])
      expect(loopbackHost(h)).toBe(false);
    expect(authStatus(HERE, "evil.example:4280")).toEqual({ configured: false, canSetup: false });
    await expect(createPassword(PW, HERE, "evil.example:4280")).rejects.toMatchObject({ status: 403 });
    expect(fs.existsSync(authFile())).toBe(false);
  });
  it("login before any password says where to create it", async () => {
    await expect(login(PW, "10.1.0.2")).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/on the computer Dull runs on/) });
  });
});

describe("createLimiter", () => {
  it("locks an IP after 5 failures in 5 minutes until they age out; a success resets it", () => {
    const l = createLimiter(5, 300_000);
    for (let i = 0; i < 4; i++) l.fail("a", 1000 + i);
    expect(l.retryIn("a", 2000)).toBe(0);
    l.fail("a", 1004);
    expect(l.retryIn("a", 2000)).toBe(1000 + 300_000 - 2000);
    expect(l.retryIn("b", 2000)).toBe(0);
    expect(l.retryIn("a", 301_000)).toBe(0); // the oldest failure aged out
    l.reset("a");
    expect(l.retryIn("a", 2000)).toBe(0);
  });
  it("login answers 429 after 5 wrong passwords from one IP, other IPs still sign in", async () => {
    await createPassword(PW, HERE, LOCAL);
    for (let i = 0; i < 5; i++) await expect(login("wrong password", "10.2.0.1")).rejects.toMatchObject({ status: 401 });
    await expect(login(PW, "10.2.0.1")).rejects.toMatchObject({ status: 429, message: expect.stringMatching(/try again in 5 min/i) });
    expect(await login(PW, "10.2.0.2")).toBe(stored().session);
  });
  it("a parallel burst gets no more than 5 guesses (the attempt counts before the hash check)", async () => {
    await createPassword(PW, HERE, LOCAL);
    const results = await Promise.allSettled(Array.from({ length: 12 }, () => login("wrong password", "10.2.0.3")));
    const status = results.map((r) => (r.status === "rejected" ? (r.reason as { status: number }).status : 200));
    expect(status.filter((s) => s === 401)).toHaveLength(5);
    expect(status.filter((s) => s === 429)).toHaveLength(7);
  });
});

describe("changePassword", () => {
  it("needs the current password, then rotates the session (other devices signed out)", async () => {
    const old = await createPassword(PW, HERE, LOCAL);
    expect(sessionOk(cookie(old))).toBe(true);
    await expect(changePassword("not it at all", "a new password", "10.3.0.1")).rejects.toMatchObject({ status: 403 });
    await expect(changePassword(PW, "short", "10.3.0.1")).rejects.toMatchObject({ status: 400 });

    const next = await changePassword(PW, "a new password", "10.3.0.1");
    expect(next).not.toBe(old);
    expect(sessionOk(cookie(old))).toBe(false);
    expect(sessionOk(cookie(next))).toBe(true);
    await expect(login(PW, "10.3.0.2")).rejects.toMatchObject({ status: 401 });
    expect(await login("a new password", "10.3.0.2")).toBe(next);
  });
  it("sessionOk rejects a missing, empty or wrong cookie", async () => {
    await createPassword(PW, HERE, LOCAL);
    expect(sessionOk(undefined)).toBe(false);
    expect(sessionOk(`${COOKIE}=`)).toBe(false);
    expect(sessionOk(cookie("nope"))).toBe(false);
  });
});

describe("REST", () => {
  let base = "";
  let close = () => {};
  beforeAll(async () => {
    const app = express();
    app.use(express.json());
    app.use("/api", authRoutes);
    app.use("/api", requireSession);
    app.get("/api/me", (_req, res) => { res.status(204).end(); });
    app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
      res.status(err?.status ?? 500).json({ error: err?.message ?? "Server error" });
    });
    const server = app.listen(0, "127.0.0.1");
    await new Promise((r) => server.once("listening", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
    close = () => server.close();
  });
  afterAll(() => close());

  it("runs setup → sign out → login → change, and no body or header besides Set-Cookie leaks a secret", async () => {
    let jar = "";
    const seen: { url: string; status: number; text: string; headers: string; setCookie: string }[] = [];
    const call = async (method: string, url: string, body?: unknown) => {
      const r = await fetch(base + url, {
        method, body: body === undefined ? undefined : JSON.stringify(body),
        headers: { "Content-Type": "application/json", Cookie: jar },
      });
      const setCookie = r.headers.get("set-cookie") ?? "";
      if (setCookie) jar = setCookie.split(";")[0]!;
      const headers = [...r.headers].filter(([k]) => k !== "set-cookie").map(([k, v]) => `${k}: ${v}`).join("\n");
      seen.push({ url, status: r.status, text: await r.text(), headers, setCookie });
      return r.status;
    };

    expect(await call("GET", "/me")).toBe(401);
    expect(await call("GET", "/auth")).toBe(200);
    expect(JSON.parse(seen.at(-1)!.text)).toEqual({ configured: false, canSetup: true });
    expect(await call("POST", "/login", { password: PW })).toBe(409);
    expect(await call("POST", "/auth/setup", { password: PW })).toBe(204);
    const first = stored();
    expect(seen.at(-1)!.setCookie).toMatch(/HttpOnly/);
    expect(seen.at(-1)!.setCookie).toMatch(/SameSite=Lax/);
    expect(await call("GET", "/me")).toBe(204);
    expect(await call("POST", "/auth/setup", { password: PW })).toBe(409);
    expect(await call("POST", "/logout")).toBe(204);
    expect(await call("GET", "/me")).toBe(401);
    expect(await call("POST", "/login", { password: "wrong password" })).toBe(401);
    expect(await call("POST", "/login", { password: PW })).toBe(204);
    expect(await call("GET", "/me")).toBe(204);
    expect(await call("POST", "/auth/password", { current: "wrong password", password: "a new password" })).toBe(403);
    expect(await call("POST", "/auth/password", { current: PW, password: "a new password" })).toBe(204);
    const second = stored();
    expect(await call("GET", "/me")).toBe(204); // this device got the new cookie
    expect(await call("GET", "/auth")).toBe(200);

    const secrets = [first.salt, first.hash, first.session, second.salt, second.hash, second.session, PW, "a new password"];
    for (const r of seen) for (const s of secrets) {
      expect(r.text, `${r.url} body`).not.toContain(s);
      expect(r.headers, `${r.url} headers`).not.toContain(s);
    }
    // Set-Cookie carries only the session secret, never the hash or salt.
    for (const r of seen) for (const s of [first.salt, first.hash, second.salt, second.hash]) expect(r.setCookie).not.toContain(s);
    expect(seen.filter((r) => r.setCookie).map((r) => r.setCookie).join("\n")).not.toMatch(/Secure/); // plain http
  });

  it("marks the cookie Secure behind an HTTPS proxy on this computer", async () => {
    const r = await fetch(`${base}/auth/setup`, {
      method: "POST", body: JSON.stringify({ password: PW }),
      headers: { "Content-Type": "application/json", "X-Forwarded-Proto": "https" },
    });
    expect(r.status).toBe(204);
    expect(r.headers.get("set-cookie")).toMatch(/; Secure$/);
  });
});

describe("viaHttps (the cookie's Secure flag)", () => {
  it("TLS on the socket, or X-Forwarded-Proto https from a loopback proxy only", () => {
    expect(viaHttps(true, false, undefined)).toBe(true);
    expect(viaHttps(false, true, "https")).toBe(true);
    expect(viaHttps(false, true, "HTTPS, http")).toBe(true);
    expect(viaHttps(false, true, "http")).toBe(false);
    expect(viaHttps(false, false, "https")).toBe(false); // a LAN client can't claim it
    expect(viaHttps(false, true, undefined)).toBe(false);
  });
});
