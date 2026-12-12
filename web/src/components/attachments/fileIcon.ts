import type { Attachment } from "@shared/types";
import {
  File,
  FileArchive,
  FileCode,
  FileImage,
  FileMusic,
  FilePlay,
  FileSpreadsheet,
  FileText,
  type LucideIcon,
} from "lucide-react";

type FileKind = "archive" | "sheet" | "code" | "text" | "image" | "audio" | "video" | "other";

/** Looked up, never built in render (react-hooks/static-components): `const Icon = FILE_ICON[fileKind(a)]`. */
export const FILE_ICON = {
  archive: FileArchive,
  sheet: FileSpreadsheet,
  code: FileCode,
  text: FileText,
  image: FileImage,
  audio: FileMusic,
  video: FilePlay,
  other: File,
} as const satisfies Record<FileKind, LucideIcon>;

const BY_EXTENSION: [RegExp, FileKind][] = [
  [/\.(zip|tar|gz|tgz|7z|rar|bz2|xz)$/i, "archive"],
  [/\.(csv|tsv|xlsx?|ods|numbers)$/i, "sheet"],
  [/\.(json|ya?ml|xml|html?|css|[cm]?[jt]sx?|py|cs|go|rs|java|kt|swift|sh|ps1|sql|toml)$/i, "code"],
  [/\.(pdf|txt|md|log|docx?|rtf|odt|pages)$/i, "text"],
  [/\.(png|jpe?g|gif|webp|svg|heic|bmp|tiff?)$/i, "image"],
  [/\.(mp3|m4a|wav|ogg|flac|aac)$/i, "audio"],
  [/\.(mp4|mov|webm|mkv|avi)$/i, "video"],
];

/** A file's kind from its type, else its extension (many files come as application/octet-stream). */
export function fileKind({ type, name }: Pick<Attachment, "type" | "name">): FileKind {
  const t = type.toLowerCase();
  if (t.startsWith("image/")) return "image";
  if (t.startsWith("video/")) return "video";
  if (t.startsWith("audio/")) return "audio";
  if (t === "application/pdf" || t.startsWith("text/plain") || t === "text/markdown") return "text";
  return BY_EXTENSION.find(([ext]) => ext.test(name))?.[1] ?? "other";
}

/** The server shows these in the browser (GET /api/uploads); anything else downloads. */
export const opensInline = ({ type }: Pick<Attachment, "type">) =>
  /^(image\/(png|jpeg|gif|webp)|application\/pdf|text\/|audio\/|video\/)/i.test(type);
