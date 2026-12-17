// The setup guides (docs/guide/*.md, the same files GitHub shows), bundled as text and shown behind the app's "?"
// buttons: the README's table gives their order, titles and one-line blurbs; placeholders get this server's real
// address and port. Pure (no React).
import type { About } from "@shared/types";
import alwaysOn from "@guide/always-on.md?raw";
import awayFromHome from "@guide/away-from-home.md?raw";
import claudeAccounts from "@guide/claude-accounts.md?raw";
import fixedAddress from "@guide/fixed-address.md?raw";
import integrations from "@guide/integrations.md?raw";
import notifications from "@guide/notifications.md?raw";
import pairComputer from "@guide/pair-computer.md?raw";
import password from "@guide/password.md?raw";
import reachFromPhone from "@guide/reach-from-phone.md?raw";
import readme from "@guide/README.md?raw";
import secretsFolder from "@guide/secrets-folder.md?raw";
import security from "@guide/security.md?raw";
import severalServers from "@guide/several-servers.md?raw";
import { preferredUrl } from "./setup";

export const GUIDE_SOURCES = {
  "reach-from-phone": reachFromPhone,
  "fixed-address": fixedAddress,
  "away-from-home": awayFromHome,
  "pair-computer": pairComputer,
  "several-servers": severalServers,
  "always-on": alwaysOn,
  password,
  "secrets-folder": secretsFolder,
  notifications,
  integrations,
  "claude-accounts": claudeAccounts,
  security,
} as const;

export type GuideId = keyof typeof GUIDE_SOURCES;
/** What the guide panel shows: one guide, or the list of all of them. */
export type GuideView = GuideId | "index";

export const INDEX_SOURCE = readme;

const isGuideId = (id: string): id is GuideId => Object.hasOwn(GUIDE_SOURCES, id);

export interface GuideEntry {
  id: GuideId;
  title: string;
  /** When you need it (the README table's second column). */
  blurb: string;
}

/** The README's table rows `| [Title](id.md) | blurb |`, in order; rows naming an unknown guide are skipped. */
export function parseIndex(md: string): GuideEntry[] {
  const entries: GuideEntry[] = [];
  for (const line of md.split(/\r?\n/)) {
    const row = /^\|\s*\[([^\]]+)\]\(([\w-]+)\.md\)\s*\|\s*(.+?)\s*\|\s*$/.exec(line);
    if (row && isGuideId(row[2]!)) entries.push({ id: row[2], title: row[1]!, blurb: row[3]! });
  }
  return entries;
}

export interface GuideParts {
  /** The first `# ` heading. */
  title: string;
  /** The text under `## In short` (without its heading); null when the guide has none. */
  short: string | null;
  /** Everything after the title, minus the In short section. */
  body: string;
}

/** A guide split into its title, its In short section and the rest. */
export function splitGuide(md: string): GuideParts {
  const lines = md.replace(/\r\n/g, "\n").split("\n");
  const titleAt = lines.findIndex((l) => /^# /.test(l));
  const title = titleAt >= 0 ? lines[titleAt]!.slice(2).trim() : "";
  const rest = titleAt >= 0 ? lines.slice(titleAt + 1) : lines;
  const shortAt = rest.findIndex((l) => /^## In short\s*$/i.test(l));
  if (shortAt < 0) return { title, short: null, body: rest.join("\n").trim() };
  const nextAt = rest.findIndex((l, i) => i > shortAt && /^## /.test(l));
  const end = nextAt < 0 ? rest.length : nextAt;
  return {
    title,
    short: rest
      .slice(shortAt + 1, end)
      .join("\n")
      .trim(),
    body: [...rest.slice(0, shortAt), ...rest.slice(end)].join("\n").trim(),
  };
}

export interface GuideVars {
  /** The address another device reaches this server at, e.g. `http://192.168.1.20:4280`. */
  serverUrl: string;
  port: string;
}

/** `{{serverUrl}}` and `{{port}}` filled in; any other `{{…}}` stays as written. */
export function fillPlaceholders(md: string, vars: GuideVars): string {
  return md.replace(/\{\{(\w+)\}\}/g, (all, name: string) =>
    Object.hasOwn(vars, name) ? vars[name as keyof GuideVars] : all,
  );
}

/** A link inside a guide → the guide it opens (`x.md`, `./x.md#part`; `README.md` = the list), else null. */
export function guideIdFromHref(href: string | undefined): GuideView | null {
  const file = /^(?:\.\/)?([\w-]+)\.md(?:#.*)?$/.exec(href ?? "")?.[1];
  if (!file) return null;
  if (file === "README") return "index";
  return isGuideId(file) ? file : null;
}

/**
 * This server's address and port for the guides: the best of its addresses for another device (else this page's
 * origin) and its port (else this page's). `about` is undefined before sign-in.
 */
export function guideVars(
  about: Pick<About, "urls" | "port"> | undefined,
  location: Pick<Location, "origin" | "port" | "protocol">,
): GuideVars {
  const pagePort = location.port || (location.protocol === "https:" ? "443" : "80");
  return {
    serverUrl: preferredUrl(about?.urls ?? [], location.origin),
    port: String(about?.port ?? pagePort),
  };
}

/** One guide, ready to show: placeholders filled, split into title / In short / rest. */
export const guide = (id: GuideId, vars: GuideVars): GuideParts => splitGuide(guideText(id, vars));

/**
 * A guide's text as the app shows it: placeholders filled, and a link to a repository file outside the guides
 * (`[LEGAL.md](../../LEGAL.md)`, which works on GitHub) shown as its plain text, since the app doesn't serve those files.
 */
export const guideText = (id: GuideId, vars: GuideVars): string =>
  fillPlaceholders(GUIDE_SOURCES[id], vars).replace(/\[([^\]]+)\]\((?:\.\.\/)+[^)]*\)/g, "$1");

/** The guides in the README's order, with titles and blurbs. */
export const GUIDE_INDEX: readonly GuideEntry[] = parseIndex(INDEX_SOURCE);

/** A guide's title as the list shows it (its own `# ` heading when the list lacks it). */
export const guideTitle = (id: GuideId): string =>
  GUIDE_INDEX.find((e) => e.id === id)?.title ?? splitGuide(GUIDE_SOURCES[id]).title;
