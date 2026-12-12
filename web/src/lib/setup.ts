// Setting up other devices (docs/guide): which of the server's addresses another device should use, the runner's
// install and pairing commands per OS, and the OS this browser runs on. Pure (no React).
import type { ServerPlatform } from "@shared/types";

export const PLATFORM_LABEL = {
  macos: "macOS",
  linux: "Linux",
  windows: "Windows",
} as const satisfies Record<ServerPlatform, string>;

/**
 * How another device reaches an address: `lan` = a private IPv4 or a `.local` name (same network), `vpn` = Tailscale
 * (100.64.0.0/10 or a `.ts.net` name), `loopback` = only this computer, `other` = anything else (a router DNS name, a
 * MagicDNS short name, a public address).
 */
export type AddressKind = "lan" | "vpn" | "loopback" | "other";

function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
}

export function addressKind(url: string): AddressKind {
  const host = hostOf(url);
  if (host === null) return "other";
  if (host === "localhost" || host === "[::1]" || /^127\./.test(host)) return "loopback";
  if (host.endsWith(".ts.net")) return "vpn";
  const ip = /^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(host);
  if (ip) {
    const a = Number(ip[1]);
    const b = Number(ip[2]);
    if (a === 100 && b >= 64 && b <= 127) return "vpn";
    if (a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31) || (a === 169 && b === 254))
      return "lan";
    return "other";
  }
  return host.endsWith(".local") ? "lan" : "other";
}

/** Best first for another device: private LAN IPs, `.local` names, other names, VPN, loopback last. */
function rank(url: string): number {
  const kind = addressKind(url);
  if (kind === "lan") return hostOf(url)?.endsWith(".local") ? 1 : 0;
  return { other: 2, vpn: 3, loopback: 4 }[kind];
}

/** The given addresses, unique (trailing slashes dropped), best first for another device; stable within a rank. */
export function rankUrls(urls: readonly string[]): string[] {
  const unique = [...new Set(urls.map((u) => u.trim().replace(/\/+$/, "")).filter(Boolean))];
  return unique.toSorted((a, b) => rank(a) - rank(b));
}

/** The address a phone or runner should use: the best of the server's addresses, else this page's origin. */
export const preferredUrl = (urls: readonly string[], origin: string): string =>
  rankUrls([...urls, origin])[0] ?? origin;

/** Host (IPv4, name or [IPv6]), optional port and a plain path: nothing a shell treats specially inside "…". */
const SAFE_URL = /^https?:\/\/([a-z0-9.-]+|\[[0-9a-f:.]+\])(:\d{1,5})?(\/[\w.~/-]*)?$/i;

/**
 * A typed server address as the runner gets it: trimmed, `http://` added when no scheme is given, trailing slashes
 * dropped. Null when it isn't an http(s) address made of plain characters (so it is safe inside shell quotes).
 */
export function cleanServerUrl(raw: string): string | null {
  let url = raw.trim().replace(/\/+$/, "");
  if (!url) return null;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) url = `http://${url}`;
  if (!SAFE_URL.test(url)) return null;
  const host = hostOf(url);
  return host ? url : null;
}

/**
 * The desktop OS this browser runs on, from its user agent; null on phones and tablets (an iPad asking for the desktop
 * site says "Macintosh": `touchPoints` > 1 tells it apart) and on anything unknown.
 */
export function desktopOs(userAgent: string, touchPoints = 0): ServerPlatform | null {
  if (/iphone|ipad|ipod|android|mobile/i.test(userAgent)) return null;
  if (/windows/i.test(userAgent)) return "windows";
  if (/macintosh|mac os x/i.test(userAgent)) return touchPoints > 1 ? null : "macos";
  if (/linux|x11|cros/i.test(userAgent)) return "linux";
  return null;
}

/**
 * A runner profile name as typed → `work`: lower case, spaces → "-", only a-z 0-9 and "-", at most 20 characters (the
 * runner's and the installer's PROFILE_RE).
 */
export function profileName(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, "-")
    .replace(/[^a-z0-9-]/g, "")
    .replace(/-{2,}/g, "-")
    .slice(0, 20)
    .replace(/^-+|-+$/g, "");
}

export interface RunnerCommands {
  /** The one-liner that installs the runner (and its command) on that computer. */
  install: string;
  /** `dull-runner pair` (or `dull-runner-<profile> pair`). */
  pair: string;
  /** Starts it with the computer. */
  service: string;
}

/**
 * The commands that set up a runner for the server at `serverUrl` (already cleaned): the installer one-liner for that
 * OS (sh or PowerShell), then pair and service install. A profile (a second runner on a computer that serves another
 * Dull server too) adds `&profile=<name>` and makes the command `dull-runner-<name>`.
 */
export function runnerCommands(os: ServerPlatform, serverUrl: string, profile = ""): RunnerCommands {
  const name = profileName(profile);
  // The query value: percent-encoded, but ":" and "/" kept so the address stays readable.
  const value = encodeURIComponent(serverUrl).replace(/%3A/gi, ":").replace(/%2F/gi, "/");
  const query = `url=${value}${name ? `&profile=${name}` : ""}`;
  const install =
    os === "windows"
      ? `irm "${serverUrl}/runner/install.ps1?${query}" | iex`
      : `curl -fsSL "${serverUrl}/runner/install.sh?${query}" | sh`;
  const cli = name ? `dull-runner-${name}` : "dull-runner";
  return { install, pair: `${cli} pair`, service: `${cli} service install` };
}
