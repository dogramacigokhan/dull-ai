// Attachments (d-0096): photos and files the owner attaches to a new task or a chat message (types.ts Attachment). Pure
// helpers shared by the server and the web app. Server: import from "../../shared/attachments.ts"; web: "@shared/attachments".
import type { Attachment } from "./types.ts";

/** One upload's limit (POST /api/uploads answers 413 past it). */
export const UPLOAD_MAX_BYTES = 100 * 1024 * 1024;
/** Files on one message or one task. */
export const MAX_ATTACHMENTS = 20;

/** Where the file is served (signed-in cookie; same origin, so an <img src> works). */
export const attachmentUrl = (a: Pick<Attachment, "id" | "name">): string =>
  `/api/uploads/${encodeURIComponent(a.id)}/${encodeURIComponent(a.name)}`;

/** Raster images a browser shows and the agent's Read tool reads as a picture (no SVG: it can carry script). */
const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);
export const isImage = (a: Pick<Attachment, "type">): boolean => IMAGE_TYPES.has(a.type.toLowerCase());

/**
 * A file name that is safe as one path segment on Windows, macOS and Linux: no folders (the last segment of a path),
 * no control or reserved characters (< > : " / \ | ? *), no leading or trailing dots and spaces, at most 120 characters
 * (the extension kept), and not a Windows device name. Empty after that = "file".
 */
export function safeFileName(name: string): string {
  const last = name.split(/[\\/]/).pop() ?? "";
  // eslint-disable-next-line no-control-regex
  let s = last.replace(/[\u0000-\u001f\u007f<>:"|?*]/g, "_").replace(/^[\s.]+|[\s.]+$/g, "");
  if (s.length > 120) {
    const dot = s.lastIndexOf(".");
    const ext = dot > 0 && s.length - dot <= 16 ? s.slice(dot) : "";
    s = s.slice(0, 120 - ext.length).replace(/[\s.]+$/, "") + ext;
  }
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(s)) s = `_${s}`;
  return s || "file";
}

/** "820 B", "240 KB", "1.2 MB" (1024-based, one decimal under 10). */
export function sizeText(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB"];
  let n = bytes / 1024;
  let i = 0;
  while (n >= 1024 && i < units.length - 1) { n /= 1024; i++; }
  return `${n < 10 ? n.toFixed(1).replace(/\.0$/, "") : Math.round(n)} ${units[i]}`;
}
