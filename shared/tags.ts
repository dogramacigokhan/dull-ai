// Tags on routines and tools (owner, 2026-11-14): pure helpers shared by the server and the web app.
// Server: import from "../../shared/tags.ts"; web: "@shared/tags".

/** At most this many tags per routine or tool. */
export const MAX_TAGS = 8;
/** At most this many characters per tag. */
export const MAX_TAG_LENGTH = 24;

/**
 * One tag in its stored form: lowercase kebab-case ("App Store" → "app-store", "react_native" → "react-native"),
 * letters, digits, "-" and "." only, at most MAX_TAG_LENGTH characters. "" when nothing is left.
 */
export function normalizeTag(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[\s_/]+/g, "-")
    .replace(/[^a-z0-9.-]/g, "")
    .replace(/-{2,}/g, "-")
    .replace(/^[-.]+|[-.]+$/g, "")
    .slice(0, MAX_TAG_LENGTH)
    .replace(/[-.]+$/g, "");
}

/**
 * A tag list in its stored form: each tag normalized, empty ones and duplicates dropped (first wins, order kept), capped
 * at MAX_TAGS. Accepts anything (REST bodies, MCP input, old data): a string is split on commas; non-strings are dropped.
 */
export function normalizeTags(input: unknown): string[] {
  const raw = typeof input === "string" ? input.split(",") : Array.isArray(input) ? input : [];
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const tag = normalizeTag(item);
    if (tag && !out.includes(tag)) out.push(tag);
    if (out.length >= MAX_TAGS) break;
  }
  return out;
}
