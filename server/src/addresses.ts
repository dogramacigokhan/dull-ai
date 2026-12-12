// Where this server listens and where other devices and runners reach it: the port, the OS, and the LAN / VPN addresses for
// Settings › About (About.urls), the boot banner and the runner installer's copy-ready commands. Pure parts take their inputs.
import { execFileSync } from "node:child_process";
import os from "node:os";
import type { ServerPlatform } from "../../shared/types.ts";

export const DEFAULT_PORT = 4280;
/** PORT, default 4280. */
export const serverPort = (env: Record<string, string | undefined> = process.env) => Number(env.PORT ?? DEFAULT_PORT);

export const platformOf = (p: string): ServerPlatform => (p === "win32" ? "windows" : p === "darwin" ? "macos" : "linux");

/** The listen address takes every interface (DULL_HOST unset, 0.0.0.0 or ::). */
export const listensOnAll = (host: string) => host === "0.0.0.0" || host === "::";
const loopback = (host: string) => /^(localhost|127\.\d+\.\d+\.\d+|::1|::ffff:127\.0\.0\.1)$/i.test(host);

type Interfaces = NodeJS.Dict<os.NetworkInterfaceInfo[]>;

/**
 * The addresses others reach this server at: every non-internal IPv4 address (LAN, VPN; no link-local 169.254.x.x) when it
 * listens on every interface; else the one address it listens on (none when that is a loopback one).
 */
export function lanHosts(host: string, ifaces: Interfaces): string[] {
  if (!listensOnAll(host)) return loopback(host) ? [] : [host.includes(":") ? `[${host}]` : host];
  const ips = Object.values(ifaces).flat()
    .filter((i): i is os.NetworkInterfaceInfo => !!i && i.family === "IPv4" && !i.internal && !i.address.startsWith("169.254."))
    .map((i) => i.address);
  return [...new Set(ips)];
}

/** About.urls: `http://<address>:<port>` per lanHosts, then `http://<name>.local:<port>` on macOS (Bonjour) when listening on all. */
export function serverUrls(o: { host: string; port: number; ifaces: Interfaces; platform: ServerPlatform; localName: string | null }): string[] {
  const urls = lanHosts(o.host, o.ifaces).map((h) => `http://${h}:${o.port}`);
  if (o.platform === "macos" && o.localName && listensOnAll(o.host)) urls.push(`http://${o.localName}.local:${o.port}`);
  return urls;
}

/** A DNS label made of letters, digits and hyphens, or null. */
const dnsLabel = (s: string | undefined) => (s && /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/.test(s) ? s : null);

let bonjour: string | null | undefined;
/** macOS: the Bonjour name (`scutil --get LocalHostName`, read once), else the host name's first label; null elsewhere. */
export function macLocalName(): string | null {
  if (process.platform !== "darwin") return null;
  if (bonjour !== undefined) return bonjour;
  let name: string | undefined;
  try { name = execFileSync("scutil", ["--get", "LocalHostName"], { encoding: "utf8", timeout: 2000 }).trim(); } catch { /* not set */ }
  bonjour = dnsLabel(name) ?? dnsLabel(os.hostname().split(".")[0]);
  return bonjour;
}

/** This server's About.urls now (interfaces change: Wi-Fi, VPN up or down). */
export const currentUrls = (host: string, port: number) =>
  serverUrls({ host, port, ifaces: os.networkInterfaces(), platform: platformOf(process.platform), localName: macLocalName() });
