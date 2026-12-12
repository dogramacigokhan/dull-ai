import { MAX_ATTACHMENTS } from "@shared/attachments";
import type { Attachment } from "@shared/types";
import { describe, expect, it } from "vitest";
import {
  failed,
  fromAttachments,
  isAttachmentList,
  pastedFiles,
  patchItem,
  readyOf,
  settled,
  withAttachments,
} from "./attachments";

const att = (id: string): Attachment => ({ id, name: `${id}.png`, type: "image/png", size: 10 });

describe("withAttachments", () => {
  it("adds each attachment once, keeps the list when nothing is new, and stops at MAX_ATTACHMENTS", () => {
    const list = fromAttachments([att("a")]);
    expect(readyOf(withAttachments(list, [att("a"), att("b"), att("b")])).map((a) => a.id)).toEqual([
      "a",
      "b",
    ]);
    expect(withAttachments(list, [att("a")])).toBe(list);
    const many = Array.from({ length: MAX_ATTACHMENTS + 5 }, (_, i) => att(`x${i}`));
    expect(withAttachments(list, many)).toHaveLength(MAX_ATTACHMENTS);
  });
});

describe("an upload's answer", () => {
  it("settles or fails its own item, and changes nothing once it was removed", () => {
    const file = new File(["x"], "a.txt", { type: "text/plain" });
    const list = [
      {
        key: "k",
        name: "a.txt",
        type: "text/plain",
        size: 1,
        preview: null,
        status: "uploading" as const,
        file,
      },
    ];
    expect(patchItem(list, "k", settled(att("a")))[0]).toMatchObject({
      key: "k",
      status: "ready",
      name: "a.png",
    });
    expect(patchItem(list, "k", failed("Too big"))[0]).toMatchObject({ status: "failed", error: "Too big" });
    expect(patchItem(list, "gone", failed("x"))).toBe(list);
  });
});

describe("pastedFiles", () => {
  const data = (files: File[], text = "") => ({
    files: files as unknown as FileList,
    getData: (type: string) => (type === "text/plain" ? text : ""),
  });
  const shot = new File(["x"], "image.png", { type: "image/png" });

  it("takes a paste of files, but a paste with text stays a text paste", () => {
    expect(pastedFiles(data([shot]))).toEqual([shot]);
    expect(pastedFiles(data([shot], "copied from Word"))).toEqual([]);
    expect(pastedFiles(data([], "plain"))).toEqual([]);
  });
});

describe("isAttachmentList", () => {
  it("accepts stored attachments only", () => {
    expect(isAttachmentList([att("a")])).toBe(true);
    expect(isAttachmentList([{ id: "a", name: "a" }])).toBe(false);
    expect(isAttachmentList("a")).toBe(false);
  });
});
