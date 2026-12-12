// POST /api/uploads (d-0096): one file's raw bytes → its Attachment, which then rides on a task or a message. Same
// conventions as lib/api.ts (same origin, session cookie, ApiError with the server's message).
import { UPLOAD_MAX_BYTES } from "@shared/attachments";
import type { Attachment } from "@shared/types";
import { ApiError, responseError } from "./api";

/** Why a file can't be sent, checked before any upload; null = fine. */
export function fileProblem(file: Pick<File, "name" | "size">): string | null {
  if (file.size > UPLOAD_MAX_BYTES) return `${file.name} is larger than 100 MB.`;
  if (file.size === 0) return `${file.name} is empty.`;
  return null;
}

/** Upload one file. Throws ApiError ("Couldn't upload <name>: …"); an abort rethrows the AbortError. */
export async function uploadFile(file: File, signal?: AbortSignal): Promise<Attachment> {
  const problem = fileProblem(file);
  if (problem) throw new ApiError(400, problem);
  let res: Response;
  try {
    res = await fetch("/api/uploads", {
      method: "POST",
      credentials: "include",
      headers: {
        // always octet-stream, so the server's JSON parser never touches the bytes; the real type goes in X-File-Type
        "Content-Type": "application/octet-stream",
        "X-File-Name": encodeURIComponent(file.name),
        "X-File-Type": file.type || "application/octet-stream",
      },
      body: file,
      signal,
    });
  } catch (e) {
    if (signal?.aborted) throw e;
    throw new ApiError(0, `Couldn't upload ${file.name}: can't reach the Dull server.`);
  }
  if (!res.ok) {
    const error = await responseError(res);
    throw new ApiError(error.status, `Couldn't upload ${file.name}: ${error.message}`);
  }
  return (await res.json()) as Attachment;
}
