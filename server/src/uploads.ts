// Attachments (d-0096, docs/PRODUCT.md §38): photos and files the owner attaches to a new task or a chat message. Stored on
// this computer at <data>/uploads/<id>/<name> with a sidecar <data>/uploads/<id>.json (the Attachment record). The agent
// gets text only: an "Attached files" section with each file's path, which it opens with Read; a task on a paired machine
// gets ids and the read_attachment tool instead (the files stay here). Never imports agent.ts (agent.ts imports this).
import fs from "node:fs";
import path from "node:path";
import express, { Router, type NextFunction, type Request, type Response } from "express";
import { tool } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import type { Attachment, Task, TaskEvent } from "../../shared/types.ts";
import { isImage, MAX_ATTACHMENTS, safeFileName, sizeText, UPLOAD_MAX_BYTES } from "../../shared/attachments.ts";
import { taskMachine } from "../../shared/folders.ts";
import { LOCAL_MACHINE } from "../../shared/runner.ts";
import { checkToolCall } from "../../scripts/creds-guard.mjs";
import { agentGuard, db, DATA_DIR } from "./store.ts";
import { badRequest, newId, notFound } from "./util.ts";

export const UPLOADS_DIR = path.join(DATA_DIR, "uploads");
const ID = /^[A-Za-z0-9_-]{1,64}$/;
const sidecar = (id: string) => path.join(UPLOADS_DIR, `${id}.json`);
/** Where an upload's file is (root: the uploads folder). */
export const uploadPath = (a: Pick<Attachment, "id" | "name">, root = UPLOADS_DIR) => path.join(root, a.id, a.name);

/** An upload's own record (from its sidecar); null for an unknown or malformed id. */
export function findUpload(id: string): Attachment | null {
  if (!ID.test(id)) return null;
  try {
    const a = JSON.parse(fs.readFileSync(sidecar(id), "utf8")) as Attachment;
    return a?.id === id && typeof a.name === "string" && typeof a.type === "string" && typeof a.size === "number" ? a : null;
  } catch { return null; }
}

/** Stores one upload; the sidecar goes last, so a half-written file stays unknown. */
export function saveUpload(name: string, type: string, bytes: Buffer): Attachment {
  const a: Attachment = { id: newId("up"), name: safeFileName(name), type, size: bytes.length };
  fs.mkdirSync(path.join(UPLOADS_DIR, a.id), { recursive: true });
  fs.writeFileSync(uploadPath(a), bytes);
  fs.writeFileSync(sidecar(a.id), JSON.stringify(a));
  return a;
}

/** X-File-Type -> a MIME type: "type/subtype" lower case, else application/octet-stream. */
export function mimeOf(v: unknown): string {
  const t = String(v ?? "").trim().toLowerCase();
  return /^[a-z0-9][\w.+-]*\/[a-z0-9][\w.+-]*$/.test(t) ? t : "application/octet-stream";
}

/**
 * `attachments` from a request body as the server's own records: absent / null = none; else at most MAX_ATTACHMENTS
 * objects with a known id (400 otherwise), deduped by id.
 */
export function attachmentsOf(value: unknown): Attachment[] {
  if (value == null) return [];
  if (!Array.isArray(value)) throw badRequest("attachments must be a list.");
  if (value.length > MAX_ATTACHMENTS) throw badRequest(`At most ${MAX_ATTACHMENTS} files at a time.`);
  const out = new Map<string, Attachment>();
  for (const v of value) {
    const id = (v as { id?: unknown } | null)?.id;
    const a = typeof id === "string" ? findUpload(id) : null;
    if (!a) throw badRequest("Unknown attachment.");
    out.set(a.id, a);
  }
  return [...out.values()];
}

/** A task's files plus a message's (a message to a draft), deduped; 400 past MAX_ATTACHMENTS. */
export function mergeAttachments(had: readonly Attachment[] = [], more: readonly Attachment[] = []): Attachment[] {
  const all = [...new Map([...had, ...more].map((a) => [a.id, a])).values()];
  if (all.length > MAX_ATTACHMENTS) throw badRequest(`A task takes at most ${MAX_ATTACHMENTS} files.`);
  return all;
}

// ---------- what the agent reads (pure) ----------
export type UserRow = Extract<TaskEvent, { kind: "user" }>;
/** The owner's "user" row: the text, the files when there are any. */
export const userRow = (text: string, files: readonly Attachment[] = [], agentId?: string): UserRow =>
  ({ kind: "user", text, ...(agentId ? { agentId } : {}), ...(files.length ? { attachments: [...files] } : {}) });

/** A files-only row in the Messages list: "Attached screenshot.png", "Attached 2 files". */
export const attachedText = (files: readonly Attachment[]) =>
  files.length === 1 ? `Attached ${files[0].name}` : `Attached ${files.length} files`;

/**
 * where: local = the agent runs on this computer (it opens the paths with Read); remote = a paired machine (ids and
 * read_attachment: the files stay here). ids: the Dull agent (no Read tool): ids next to the paths, read_attachment, and
 * create_task carries them to a new task. root: the uploads folder (tests).
 */
export interface SectionOpts { where: "local" | "remote"; ids?: boolean; root?: string }
const READ_TOOL = "mcp__dull__read_attachment { id } (images and text files)";

/** The "Attached files" section of an agent's message; "" without files. */
export function attachmentSection(files: readonly Attachment[], o: SectionOpts): string {
  if (!files.length) return "";
  const what = (a: Attachment) => `- ${a.name} (${a.type}, ${sizeText(a.size)})`;
  if (o.where === "remote")
    return [`Attached files (${files.length}), kept on the Dull server's computer, not on this machine: open one with ${READ_TOOL}.`,
      ...files.map((a) => `${what(a)}, id ${a.id}`)].join("\n");
  const where = (a: Attachment) => uploadPath(a, o.root).replaceAll("\\", "/");
  return [
    `Attached files (${files.length}):`,
    ...files.map((a) => `${what(a)}${o.ids ? `, id ${a.id}` : ""}: ${where(a)}`),
    o.ids ? `Open one with ${READ_TOOL}; create_task { attachments: [ids] } carries them to a new task.`
      : "Open them with Read (it shows images and PDFs); copy a file into the project when it belongs there.",
  ].join("\n");
}

/** The text with the files' section after a blank line; the section alone for an empty text; the text alone without files. */
export function withAttachments(text: string, files: readonly Attachment[], o: SectionOpts): string {
  const section = attachmentSection(files, o);
  if (!section) return text;
  return text.trim() ? `${text}\n\n${section}` : section;
}

/** Local or remote wording for a task: by its computer. */
export const filesWhere = (t: Pick<Task, "projectId" | "machineId">): SectionOpts["where"] =>
  taskMachine(t) === LOCAL_MACHINE ? "local" : "remote";
/** A task's own files (Task.attachments) as a section for its prompt; "" without. */
export const taskFilesSection = (t: Pick<Task, "projectId" | "machineId" | "attachments">) =>
  attachmentSection(t.attachments ?? [], { where: filesWhere(t) });

// ---------- read_attachment (paired machines, the Dull agent) ----------
const IMAGE_MAX = 5 * 1024 * 1024;
const TEXT_MAX = 256 * 1024;
/** What read_attachment hands over: a picture (raster image ≤ 5 MB), text (no NUL in its first 8 KB, ≤ 256 KB) or nothing. */
export function readKind(a: Attachment, head: Buffer): "image" | "text" | "none" {
  if (isImage(a)) return a.size <= IMAGE_MAX ? "image" : "none";
  return a.size <= TEXT_MAX && !head.subarray(0, 8192).includes(0) ? "text" : "none";
}

const text = (t: string, isError = false) => ({ content: [{ type: "text" as const, text: t }], ...(isError ? { isError } : {}) });

export const readAttachmentTool = () =>
  tool("read_attachment",
    "Open a file the owner attached, by its id from the Attached files list (the files stay on the Dull server's computer): " +
    "an image comes back as a picture, a text file as its text; other files can't travel.",
    { id: z.string().describe("The file's id from the Attached files list") },
    async (a) => {
      const f = findUpload(a.id.trim());
      if (!f) return text(`No attached file with id ${a.id}.`, true);
      // the credentials guard, as for a Read of the file here (a key or .env the owner uploaded stays unread)
      const guard = checkToolCall("Read", { file_path: uploadPath(f) }, UPLOADS_DIR, agentGuard(), db.capabilities);
      if (!guard.allowed) return text(guard.reason ?? "Blocked by the credentials guard.", true);
      let bytes: Buffer;
      try { bytes = fs.readFileSync(uploadPath(f)); } catch { return text(`${f.name} is gone from the server.`, true); }
      const kind = readKind(f, bytes);
      if (kind === "image") return { content: [{ type: "image" as const, data: bytes.toString("base64"), mimeType: f.type }] };
      if (kind === "text") return text(`${f.name} (${f.type}, ${sizeText(f.size)}):\n\n${bytes.toString("utf8")}`);
      return text(`${f.name}: this ${f.type} file of ${sizeText(f.size)} can't travel to this machine.`);
    });

/** addCoordinatorTools factory (index.ts): read_attachment for a task whose computer isn't this one (checked at each session open). */
export function attachmentTools(taskId: string) {
  const t = db.tasks.find((x) => x.id === taskId);
  return t && filesWhere(t) === "remote" ? [readAttachmentTool()] : [];
}

// ---------- REST (index.ts mounts it under /api, signed in) ----------
/** Shown in the browser: raster images, PDF, plain text, audio, video. Everything else downloads. */
const inline = (type: string) =>
  isImage({ type }) || ["application/pdf", "text/plain"].includes(type) || type.startsWith("audio/") || type.startsWith("video/");
/** Content-Disposition with an ASCII fallback and the RFC 5987 UTF-8 name. */
export function disposition(a: Pick<Attachment, "name" | "type">): string {
  const ascii = a.name.replace(/[^\x20-\x7e]|["\\]/g, "_");
  const utf8 = encodeURIComponent(a.name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `${inline(a.type.toLowerCase()) ? "inline" : "attachment"}; filename="${ascii}"; filename*=UTF-8''${utf8}`;
}

export const uploadRoutes = Router();
// POST /api/uploads: the raw bytes (any Content-Type; index.ts keeps the JSON parser off this path).
uploadRoutes.post("/uploads", express.raw({ type: () => true, limit: UPLOAD_MAX_BYTES }), (req, res) => {
  let name = "";
  try { name = decodeURIComponent(String(req.headers["x-file-name"] ?? "")).trim(); } catch { throw badRequest("The file name isn't valid (X-File-Name)."); }
  if (!name) throw badRequest("The file needs a name (X-File-Name).");
  const body: unknown = req.body;
  if (!Buffer.isBuffer(body) || !body.length) throw badRequest("The file is empty.");
  res.json(saveUpload(name, mimeOf(req.headers["x-file-type"]), body));
});
uploadRoutes.get("/uploads/:id/:name", (req, res) => {
  const a = findUpload(req.params.id);
  if (!a || a.name !== req.params.name) throw notFound("File");
  const type = a.type.toLowerCase();
  res.setHeader("Content-Type", type === "text/plain" ? "text/plain; charset=utf-8" : a.type);
  res.setHeader("Content-Disposition", disposition(a));
  if (type !== "application/pdf") res.setHeader("Content-Security-Policy", "sandbox; frame-ancestors 'none'"); // the browser's PDF viewer needs script
  res.setHeader("Cache-Control", "private, max-age=31536000, immutable"); // an id's file never changes
  res.sendFile(uploadPath(a), { dotfiles: "allow" }, (err) => { // Range requests (video) included
    if (!err || res.headersSent) return;
    res.removeHeader("Content-Disposition");
    res.status(404).json({ error: "File not found" }); // its sidecar outlived the file
  });
});
// body-parser's 413 as the app's JSON error (index.ts's handler would make it a 500)
uploadRoutes.use((err: any, _req: Request, res: Response, next: NextFunction) => {
  if (err?.type !== "entity.too.large") return next(err);
  res.status(413).json({ error: `The file is larger than ${sizeText(UPLOAD_MAX_BYTES)}.` });
});
