// The runner's one-line installer (docs/RUNNER.md), public like the bundle (nothing secret):
//   GET /runner/install.sh  (macOS, Linux: curl -fsSL <server>/runner/install.sh | sh)
//   GET /runner/install.ps1 (Windows: irm <server>/runner/install.ps1 | iex)
//   GET /runner/bootstrap.mjs (the scripts download it and run it with Bun: code, dependencies, then `dull-runner setup`)
// Query: `url` = the server address the runner uses (default: the address this request came to), `profile` = another runner
// on that computer for another server. Both are checked (installerArgs) and quoted for their shell before they go in. The
// scripts are templates in runner/install/, taken from the boot's bundle snapshot (bundle.ts runnerBundle), like the bundle.
import { Router, type Request } from "express";
import { isLoopback, viaHttps } from "./auth.ts";
import { runnerBundle } from "./bundle.ts";
import { badRequest, HttpError } from "./util.ts";

export const INSTALL_SH_PATH = "/runner/install.sh";
export const INSTALL_PS1_PATH = "/runner/install.ps1";
export const BOOTSTRAP_PATH = "/runner/bootstrap.mjs";
export const PROFILE_RE = /^[a-z0-9-]{1,20}$/; // runner/src/install.ts PROFILE_RE

/**
 * A server address the runner may use: http(s), a host (name, IPv4 or [IPv6]) with an optional port and path, nothing
 * else (no user, query or fragment). Returns it without trailing slashes, or null. Its characters can't break out of a
 * quoted shell string, and the scripts quote it anyway.
 */
export function safeServerUrl(raw: string): string | null {
  let u: URL;
  try { u = new URL(raw.trim()); } catch { return null; }
  if ((u.protocol !== "http:" && u.protocol !== "https:") || u.username || u.password || u.search || u.hash) return null;
  const out = `${u.protocol}//${u.host}${u.pathname}`.replace(/\/+$/, "");
  return /^https?:\/\/[A-Za-z0-9.\-[\]:]+(\/[A-Za-z0-9._~%\-/]*)?$/.test(out) ? out : null;
}

/** The installer's url and profile from the query, else the request's own address. Throws 400 on a bad one. */
export function installerArgs(query: { url?: unknown; profile?: unknown }, origin: string): { url: string; profile: string } {
  const given = typeof query.url === "string" && query.url.trim() ? query.url : null;
  const url = safeServerUrl(given ?? origin);
  if (!url) throw badRequest(given ? `Not a server address: ${JSON.stringify(given)} (use http://<address>:<port>).` : "Add ?url=http://<server address>:<port>.");
  const profile = typeof query.profile === "string" ? query.profile.trim() : "";
  if (profile && !PROFILE_RE.test(profile)) throw badRequest("A profile name is 1 to 20 lowercase letters, digits or hyphens.");
  return { url, profile };
}

const shQuote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
const psQuote = (s: string) => `'${s.replace(/'/g, "''")}'`;

/** A template with __DULL_URL__ and __DULL_PROFILE__ filled in, quoted for its shell (sh: LF line ends). */
export function fillInstaller(template: string, kind: "sh" | "ps1", a: { url: string; profile: string }): string {
  const quote = kind === "sh" ? shQuote : psQuote;
  if (!template.includes("__DULL_URL__") || !template.includes("__DULL_PROFILE__")) throw new HttpError(500, "The installer template has no placeholders.");
  const text = template.replaceAll("__DULL_URL__", quote(a.url)).replaceAll("__DULL_PROFILE__", quote(a.profile));
  return kind === "sh" ? text.replace(/\r\n/g, "\n") : text;
}

/** The address this request came to (https behind a local proxy that took https: auth.ts viaHttps). */
const originOf = (req: Request) =>
  `${viaHttps(req.secure, isLoopback(req.socket.remoteAddress ?? ""), req.headers["x-forwarded-proto"]) ? "https" : "http"}://${req.headers.host ?? ""}`;

const template = (rel: string) => {
  const text = runnerBundle().files[rel];
  if (text === undefined) throw new HttpError(500, `${rel} isn't in this server's runner bundle.`);
  return text;
};

export const installRoutes = Router();
for (const [route, rel, kind] of [[INSTALL_SH_PATH, "runner/install/install.sh", "sh"], [INSTALL_PS1_PATH, "runner/install/install.ps1", "ps1"]] as const) {
  installRoutes.get(route, (req, res) => {
    const text = fillInstaller(template(rel), kind, installerArgs(req.query as Record<string, unknown>, originOf(req)));
    res.setHeader("Cache-Control", "no-store");
    res.type("text/plain; charset=utf-8").send(text);
  });
}
installRoutes.get(BOOTSTRAP_PATH, (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.type("text/javascript; charset=utf-8").send(template("runner/install/bootstrap.mjs"));
});
