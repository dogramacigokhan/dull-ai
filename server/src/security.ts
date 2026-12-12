// Browser-side hardening: response headers on everything, and a cross-site check on /api writes (CSRF). The session
// cookie is SameSite=Lax already; the Origin check also covers sites on the same LAN/VPN host and older browsers.
import type { NextFunction, Request, Response } from "express";
import { isLoopback } from "./auth.ts";

/**
 * On every response: never framed (clickjacking), images only from this site (an image elsewhere named in agent text
 * would load with no click: the web app renders those as links; this is the second line), no MIME sniffing, no Dull
 * URLs in the Referer sent to other sites. Only img-src: the page's inline theme script rules out a strict default-src.
 */
export const CSP = "frame-ancestors 'none'; img-src 'self' data: blob:";

export function securityHeaders(_req: Request, res: Response, next: NextFunction) {
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Content-Security-Policy", CSP);
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "same-origin");
  next();
}

const SAFE = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * A browser sends Origin with every write; it must name the host the request was sent to. No Origin = not a browser
 * (the runner, curl, e2e): allowed. From a proxy on this computer (the Vite dev server on :5173 forwards with xfwd),
 * X-Forwarded-Host is the host the browser saw.
 */
export function originOk(
  method: string, origin: string | undefined, host: string | undefined, forwardedHost: string | undefined, socketIsLoopback: boolean,
): boolean {
  if (SAFE.has(method.toUpperCase()) || origin === undefined) return true;
  let from: string;
  try { from = new URL(origin).host; } catch { return false; } // "null" (sandboxed frames, some redirects) too
  const to = (socketIsLoopback && forwardedHost ? forwardedHost.split(",")[0].trim() : host) ?? "";
  return from !== "" && from.toLowerCase() === to.toLowerCase();
}

const first = (h: string | string[] | undefined) => (Array.isArray(h) ? h[0] : h);

/** Mounted on /api before every route (login included): a cross-site write gets 403. */
export function sameOrigin(req: Request, res: Response, next: NextFunction) {
  const ok = originOk(req.method, first(req.headers.origin), req.headers.host, first(req.headers["x-forwarded-host"]),
    isLoopback(req.socket.remoteAddress ?? ""));
  if (ok) next();
  else res.status(403).json({ error: "Refused: this request came from another site." });
}
