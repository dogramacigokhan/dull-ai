// Sign-in (docs/PRODUCT.md §8): one password for the owner, created on this computer first, then typed (or autofilled by the
// browser) on any device. <secrets dir>/auth.json (util.secretsFile) holds { salt, hash, session }: a scrypt hash of the
// password and a random session secret. Only this server process reads or writes that file; it is never logged, and
// no response body carries any of it (the session secret travels only as a device's HttpOnly cookie).
// Forgot the password: delete auth.json on this computer (the owner, by hand), then create a new one at http://localhost:<port>.
// The session cookie is per port (cookieName), so two servers on one host (localhost:4280 and :4281) keep their own sign-in.
import crypto from "node:crypto";
import fs from "node:fs";
import { promisify } from "node:util";
import { Router, type NextFunction, type Request, type Response } from "express";
import type { AuthStatus } from "../../shared/types.ts";
import { closeAll } from "./bus.ts";
import { badRequest, ensureSecretsDir, HttpError, secretsFile } from "./util.ts";
import { DEFAULT_PORT, serverPort } from "./addresses.ts";

/**
 * The session cookie's name for a server on `port`: "dull_session" on 4280 (as before, so nobody is signed out), else
 * "dull_session_<port>". Cookies ignore the port, so two servers on one host name would otherwise overwrite each other's.
 */
export const cookieName = (port: number) => (port === DEFAULT_PORT ? "dull_session" : `dull_session_${port}`);
const PORT = serverPort();
const COOKIE = cookieName(PORT);
const MAX_AGE_S = 60 * 60 * 24 * 400; // browsers cap cookies at 400 days
const MIN_LENGTH = 8;
const MAX_LENGTH = 200;
const ON_THE_SERVER = `open http://localhost:${PORT} on the computer Dull runs on`;
const scrypt = promisify(crypto.scrypt) as (password: string, salt: string, keylen: number) => Promise<Buffer>;

interface AuthFile { salt: string; hash: string; session: string }

// ---------- the secrets file (read on every check, so deleting it resets the password without a restart) ----------
const authFile = () => secretsFile("auth.json");
function readAuth(): AuthFile | null {
  try {
    const a = JSON.parse(fs.readFileSync(authFile(), "utf8"));
    return typeof a?.salt === "string" && typeof a?.hash === "string" && typeof a?.session === "string" ? a : null;
  } catch { return null; }
}
function writeAuth(a: AuthFile) {
  const file = authFile();
  ensureSecretsDir(file);
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(a), { mode: 0o600 });
  fs.renameSync(`${file}.tmp`, file);
}
export const passwordSet = () => readAuth() !== null;

// ---------- pure helpers ----------
export async function hashPassword(password: string, salt = crypto.randomBytes(16).toString("base64url")) {
  return { salt, hash: (await scrypt(password, salt, 64)).toString("base64url") };
}
export async function verifyPassword(password: string, stored: { salt: string; hash: string }) {
  const got = await scrypt(password, stored.salt, 64);
  const want = Buffer.from(stored.hash, "base64url");
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}
const sameSecret = (a: string, b: string) => {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};
const newSession = () => crypto.randomBytes(32).toString("base64url");

export const isLoopback = (ip: string) => ip === "127.0.0.1" || ip === "::1" || ip === "::ffff:127.0.0.1";
/**
 * The client's address. X-Forwarded-For counts only on a loopback socket (the Vite dev proxy, `xfwd`), so a phone using
 * the dev server isn't taken for this computer; from any other address the header is ignored.
 */
export function clientIp(socketAddress: string | undefined, forwardedFor: string | string[] | undefined) {
  const ip = socketAddress ?? "";
  const fwd = Array.isArray(forwardedFor) ? forwardedFor.at(-1) : forwardedFor;
  return isLoopback(ip) && fwd ? fwd.split(",").at(-1)!.trim() : ip;
}

/** Failed sign-ins per IP: `max` failures within `windowMs` lock that IP until enough of them age out. */
export function createLimiter(max = 5, windowMs = 5 * 60_000) {
  const fails = new Map<string, number[]>();
  const recent = (ip: string, at: number) => (fails.get(ip) ?? []).filter((t) => at - t < windowMs);
  return {
    /** Milliseconds until this IP may try again (0 = now). */
    retryIn(ip: string, at = Date.now()) {
      const r = recent(ip, at);
      return r.length >= max ? r[r.length - max]! + windowMs - at : 0;
    },
    fail(ip: string, at = Date.now()) {
      for (const k of fails.keys()) if (!recent(k, at).length) fails.delete(k);
      fails.set(ip, [...recent(ip, at), at]);
    },
    reset(ip: string) { fails.delete(ip); },
  };
}

function newPassword(password: unknown): string {
  if (typeof password !== "string" || password.length < MIN_LENGTH) throw badRequest(`Use at least ${MIN_LENGTH} characters.`);
  if (password.length > MAX_LENGTH) throw badRequest("That password is too long.");
  return password;
}

// ---------- operations (the routes are thin wrappers; tests call these with any IP) ----------
const limiter = createLimiter();

/**
 * The Host header names this computer by a loopback name (localhost, 127.0.0.1, [::1]; any port, any case). A loopback
 * socket alone isn't enough for first-run setup: by DNS rebinding a page at evil.example reaches localhost:4280 from the
 * owner's browser, but its requests still carry Host: evil.example.
 */
export const loopbackHost = (host: string | undefined) => /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(host ?? "");

export function authStatus(ip: string, host: string | undefined): AuthStatus {
  const configured = passwordSet();
  return { configured, canSetup: !configured && isLoopback(ip) && loopbackHost(host) };
}

/**
 * First run: only from this computer (a loopback socket and Host header) and only while no password exists. Returns the
 * session secret for the cookie.
 */
export async function createPassword(password: unknown, ip: string, host: string | undefined): Promise<string> {
  if (!isLoopback(ip) || !loopbackHost(host)) throw new HttpError(403, `Create the password there first: ${ON_THE_SERVER}.`);
  if (passwordSet()) throw new HttpError(409, "A password is already set. Sign in instead.");
  const next = { ...(await hashPassword(newPassword(password))), session: newSession() };
  if (passwordSet()) throw new HttpError(409, "A password is already set. Sign in instead."); // set meanwhile
  writeAuth(next);
  return next.session;
}

/**
 * Rate-limited check; a success clears that IP's failures. The attempt counts as a failure BEFORE the (slow) hash check,
 * so a burst of parallel requests can't all pass `retryIn` while the first ones are still hashing.
 */
async function passwordOk(password: unknown, ip: string, stored: AuthFile) {
  const wait = limiter.retryIn(ip);
  if (wait > 0) throw new HttpError(429, `Too many wrong passwords. Try again in ${Math.ceil(wait / 60_000)} min.`);
  limiter.fail(ip);
  const ok = typeof password === "string" && password.length <= MAX_LENGTH && (await verifyPassword(password, stored));
  if (ok) limiter.reset(ip);
  return ok;
}

/** Returns the session secret for the cookie. */
export async function login(password: unknown, ip: string): Promise<string> {
  const stored = readAuth();
  if (!stored) throw new HttpError(409, `No password yet: ${ON_THE_SERVER} to create it.`);
  if (!(await passwordOk(password, ip, stored))) throw new HttpError(401, "Wrong password.");
  return stored.session;
}

/** A new password and a new session secret, so every other device is signed out. Returns the new secret. */
export async function changePassword(current: unknown, password: unknown, ip: string): Promise<string> {
  const stored = readAuth();
  if (!stored) throw new HttpError(409, `No password yet: ${ON_THE_SERVER} to create it.`);
  const pw = newPassword(password);
  if (!(await passwordOk(current, ip, stored))) throw new HttpError(403, "The current password is wrong.");
  const next = { ...(await hashPassword(pw)), session: newSession() };
  writeAuth(next);
  return next.session;
}

export function sessionOk(cookieHeader: string | undefined): boolean {
  const value = new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`).exec(cookieHeader ?? "")?.[1];
  const stored = value ? readAuth() : null;
  return !!stored && sameSecret(value!, stored.session);
}

// ---------- REST (mounted on /api before requireSession) ----------
const ipOf = (req: Request) => clientIp(req.socket.remoteAddress, req.headers["x-forwarded-for"]);
/** HTTPS as the browser saw it: TLS on this socket, or a proxy on this computer (Tailscale Serve, Caddy) that took https. */
export const viaHttps = (secure: boolean, socketIsLoopback: boolean, forwardedProto: string | string[] | undefined) =>
  secure || (socketIsLoopback && String(forwardedProto ?? "").split(",")[0].trim().toLowerCase() === "https");
const cookie = (req: Request, res: Response, value: string, maxAge: number) => {
  const secure = viaHttps(req.secure, isLoopback(req.socket.remoteAddress ?? ""), req.headers["x-forwarded-proto"]) ? "; Secure" : "";
  res.setHeader("Set-Cookie", `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`);
};

export function requireSession(req: Request, res: Response, next: NextFunction) {
  if (sessionOk(req.headers.cookie)) return next();
  res.status(401).json({ error: "Unauthorized" });
}

export const authRoutes = Router();
authRoutes.get("/auth", (req, res) => { res.json(authStatus(ipOf(req), req.headers.host)); });
authRoutes.post("/auth/setup", async (req, res) => {
  cookie(req, res, await createPassword(req.body?.password, ipOf(req), req.headers.host), MAX_AGE_S);
  res.status(204).end();
});
authRoutes.post("/login", async (req, res) => {
  cookie(req, res, await login(req.body?.password, ipOf(req)), MAX_AGE_S);
  res.status(204).end();
});
authRoutes.post("/logout", (req, res) => {
  cookie(req, res, "", 0);
  res.status(204).end();
});
authRoutes.post("/auth/password", requireSession, async (req, res) => {
  cookie(req, res, await changePassword(req.body?.current, req.body?.password, ipOf(req)), MAX_AGE_S);
  res.status(204).end();
  closeAll(); // open live streams were signed in with the old secret; this device reconnects with the new cookie
});
