// Attachments (d-0096, docs/PRODUCT.md §38): the pure parts of uploads.ts and shared/attachments.ts, plus the upload
// records against this file's temp data folder (test/setup.ts).
import { describe, expect, it } from "vitest";
import type { Attachment } from "../../shared/types.ts";
import { safeFileName, sizeText } from "../../shared/attachments.ts";
import {
  attachedText, attachmentSection, attachmentsOf, disposition, filesWhere, findUpload, mergeAttachments, mimeOf, readKind,
  readAttachmentTool, saveUpload, uploadPath, withAttachments,
} from "../src/uploads.ts";

const png: Attachment = { id: "up_a", name: "shot.png", type: "image/png", size: 2048 };
const pdf: Attachment = { id: "up_b", name: "spec.pdf", type: "application/pdf", size: 3 * 1024 * 1024 };
const root = "D:\\data\\uploads";

describe("attachmentSection", () => {
  it("local: paths with forward slashes and the Read hint", () => {
    expect(attachmentSection([png, pdf], { where: "local", root })).toBe([
      "Attached files (2):",
      "- shot.png (image/png, 2 KB): D:/data/uploads/up_a/shot.png",
      "- spec.pdf (application/pdf, 3 MB): D:/data/uploads/up_b/spec.pdf",
      "Open them with Read (it shows images and PDFs); copy a file into the project when it belongs there.",
    ].join("\n"));
  });

  it("local with ids (the Dull agent): ids next to the paths, read_attachment and create_task", () => {
    const s = attachmentSection([png], { where: "local", ids: true, root });
    expect(s).toContain("- shot.png (image/png, 2 KB), id up_a: D:/data/uploads/up_a/shot.png");
    expect(s).toContain("mcp__dull__read_attachment { id }");
    expect(s).toContain("create_task { attachments: [ids] }");
    expect(s).not.toContain("Open them with Read");
  });

  it("remote: ids only, no paths of this computer", () => {
    const s = attachmentSection([png], { where: "remote", root });
    expect(s).toMatch(/^Attached files \(1\), kept on the Dull server's computer, not on this machine: open one with mcp__dull__read_attachment/);
    expect(s).toContain("- shot.png (image/png, 2 KB), id up_a");
    expect(s).not.toContain("D:/data");
  });

  it("is empty without files", () => expect(attachmentSection([], { where: "local" })).toBe(""));
});

describe("withAttachments", () => {
  it("text, a blank line, the section", () => {
    expect(withAttachments("Fix this", [png], { where: "remote" })).toMatch(/^Fix this\n\nAttached files \(1\)/);
  });
  it("the section alone for an empty text, the text alone without files", () => {
    expect(withAttachments("  ", [png], { where: "remote" })).toMatch(/^Attached files \(1\)/);
    expect(withAttachments("Fix this", [], { where: "local" })).toBe("Fix this");
  });
});

it("filesWhere: a project task on a paired machine is remote; no machine or no project is local", () => {
  expect(filesWhere({ projectId: "p1", machineId: "m_mac" })).toBe("remote");
  expect(filesWhere({ projectId: "p1", machineId: null })).toBe("local");
  expect(filesWhere({ projectId: null, machineId: "m_mac" })).toBe("local");
});

it("attachedText: one name, else a count", () => {
  expect(attachedText([png])).toBe("Attached shot.png");
  expect(attachedText([png, pdf])).toBe("Attached 2 files");
});

describe("readKind", () => {
  const text = (size: number): Attachment => ({ id: "up_t", name: "log.txt", type: "text/plain", size });
  it("raster images up to 5 MB", () => {
    expect(readKind(png, Buffer.alloc(0))).toBe("image");
    expect(readKind({ ...png, size: 6 * 1024 * 1024 }, Buffer.alloc(0))).toBe("none");
  });
  it("text up to 256 KB without a NUL in its first 8 KB", () => {
    expect(readKind(text(100), Buffer.from("hello"))).toBe("text");
    expect(readKind(text(300 * 1024), Buffer.from("hello"))).toBe("none");
    expect(readKind({ ...pdf, size: 100 }, Buffer.from([0x25, 0x50, 0x00]))).toBe("none");
    expect(readKind(text(10_000), Buffer.concat([Buffer.alloc(9000, 0x61), Buffer.from([0])]))).toBe("text");
  });
  it("SVG is not an image (it can carry script): read as text", () => {
    expect(readKind({ id: "up_s", name: "a.svg", type: "image/svg+xml", size: 100 }, Buffer.from("<svg/>"))).toBe("text");
  });
});

it("mimeOf: lower-cased type/subtype, else octet-stream", () => {
  expect(mimeOf(" Image/PNG ")).toBe("image/png");
  expect(mimeOf("application/vnd.openxmlformats-officedocument.wordprocessingml.document"))
    .toBe("application/vnd.openxmlformats-officedocument.wordprocessingml.document");
  for (const bad of [undefined, "", "png", "text/html; charset=utf-8", "a/b/c"]) expect(mimeOf(bad)).toBe("application/octet-stream");
});

it("disposition: inline for what a browser shows, an ASCII fallback and the UTF-8 name", () => {
  expect(disposition(png)).toBe(`inline; filename="shot.png"; filename*=UTF-8''shot.png`);
  expect(disposition({ name: "a.zip", type: "application/zip" })).toMatch(/^attachment; /);
  expect(disposition({ name: "a.svg", type: "image/svg+xml" })).toMatch(/^attachment; /);
  expect(disposition({ name: `Çay "1" (x).txt`, type: "text/plain" }))
    .toBe(`inline; filename="_ay _1_ (x).txt"; filename*=UTF-8''%C3%87ay%20%221%22%20%28x%29.txt`);
});

describe("safeFileName", () => {
  it("keeps the last path segment", () => {
    expect(safeFileName("../../etc/passwd")).toBe("passwd");
    expect(safeFileName("C:\\Users\\me\\shot.png")).toBe("shot.png");
  });
  it("replaces reserved and control characters, trims dots and spaces", () => {
    expect(safeFileName(`a<b>c:d"e|f?g*h\u0001.txt`)).toBe("a_b_c_d_e_f_g_h_.txt");
    expect(safeFileName("  .hidden. ")).toBe("hidden");
  });
  it("prefixes Windows device names", () => {
    expect(safeFileName("CON")).toBe("_CON");
    expect(safeFileName("nul.txt")).toBe("_nul.txt");
    expect(safeFileName("com1.log")).toBe("_com1.log");
    expect(safeFileName("console.txt")).toBe("console.txt");
  });
  it("cuts long names to 120 characters, the extension kept", () => {
    const s = safeFileName(`${"x".repeat(200)}.jpeg`);
    expect(s).toHaveLength(120);
    expect(s.endsWith("x.jpeg")).toBe(true);
  });
  it("empty after that = file", () => {
    expect(safeFileName("...")).toBe("file");
    expect(safeFileName("dir/")).toBe("file");
  });
});

it("sizeText: B, one decimal under 10, rounded above", () => {
  expect(sizeText(820)).toBe("820 B");
  expect(sizeText(1024)).toBe("1 KB");
  expect(sizeText(1536)).toBe("1.5 KB");
  expect(sizeText(240 * 1024)).toBe("240 KB");
  expect(sizeText(1.2 * 1024 * 1024)).toBe("1.2 MB");
  expect(sizeText(100 * 1024 * 1024)).toBe("100 MB");
});

describe("upload records", () => {
  it("saveUpload stores the file and its record; findUpload reads it back", () => {
    const a = saveUpload("../notes/my shot.png", "image/png", Buffer.from("png-bytes"));
    expect(a).toMatchObject({ name: "my shot.png", type: "image/png", size: 9 });
    expect(a.id).toMatch(/^up_[\w-]{8}$/);
    expect(findUpload(a.id)).toEqual(a);
    expect(uploadPath(a)).toMatch(/uploads[\\/]up_[\w-]{8}[\\/]my shot\.png$/);
    expect(findUpload("up_missing")).toBeNull();
    expect(findUpload("../x")).toBeNull();
  });

  it("attachmentsOf: the server's records by id, deduped; 400 for anything else", () => {
    const a = saveUpload("a.txt", "text/plain", Buffer.from("a"));
    const b = saveUpload("b.txt", "text/plain", Buffer.from("b"));
    expect(attachmentsOf(undefined)).toEqual([]);
    expect(attachmentsOf(null)).toEqual([]);
    // the client's name/size are ignored: the record wins
    expect(attachmentsOf([{ id: a.id, name: "evil.exe", size: 1 }, { id: b.id }, { id: a.id }])).toEqual([a, b]);
    expect(() => attachmentsOf("x")).toThrow("attachments must be a list.");
    expect(() => attachmentsOf([{ id: "up_nope" }])).toThrow("Unknown attachment.");
    expect(() => attachmentsOf([null])).toThrow("Unknown attachment.");
    expect(() => attachmentsOf(Array.from({ length: 21 }, () => ({ id: a.id })))).toThrow("At most 20 files at a time.");
  });

  it("mergeAttachments: deduped by id, 400 past 20", () => {
    const many = Array.from({ length: 20 }, (_, i): Attachment => ({ ...png, id: `up_${i}` }));
    expect(mergeAttachments(many.slice(0, 2), many.slice(1, 3)).map((a) => a.id)).toEqual(["up_0", "up_1", "up_2"]);
    expect(mergeAttachments(many, [many[0]])).toHaveLength(20);
    expect(() => mergeAttachments(many, [png])).toThrow("A task takes at most 20 files.");
  });
});

describe("read_attachment", () => {
  const read = (id: string) => readAttachmentTool().handler({ id }, {}) as Promise<{ content: { type: string; text?: string }[]; isError?: boolean }>;
  it("hands over a text file; a credential file stays unread (the guard, as for a Read)", async () => {
    const note = saveUpload("note.txt", "text/plain", Buffer.from("hello"));
    expect((await read(note.id)).content[0].text).toContain("hello");
    const key = saveUpload("server.key", "text/plain", Buffer.from("secret"));
    const blocked = await read(key.id);
    expect(blocked.isError).toBe(true);
    expect(blocked.content[0].text).toMatch(/^Credentials guard:/);
    expect(blocked.content[0].text).not.toContain("secret");
  });
});
