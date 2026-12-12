import { describe, expect, it } from "vitest";
import { isOwnUploadUrl, rehypeRemoteImages } from "./markdownImages";
import type { HastNode } from "./markdownSource";

const ORIGIN = "http://192.0.2.10:4280";

describe("isOwnUploadUrl", () => {
  it("this site's uploads pass: relative paths and this origin", () => {
    for (const src of ["/api/uploads/x.png", "/api/uploads/u1/shot.png", "api/uploads/u1/a b.png", `${ORIGIN}/api/uploads/u1/x.png`])
      expect(isOwnUploadUrl(src, ORIGIN)).toBe(true);
  });
  it("this site's other paths are refused: an endless stream, the API, a way out of uploads", () => {
    for (const src of ["/api/stream", "/api/tasks", `${ORIGIN}/api/stream`, "/api/uploads/../stream", "/api/uploads", "./x.png", "?x=1"])
      expect(isOwnUploadUrl(src, ORIGIN)).toBe(false);
  });
  it("anything else is refused: other hosts, ports, schemes, protocol-relative and backslash tricks, data:, junk", () => {
    for (const src of [
      "https://evil.example/p.png?d=secret", "//evil.example/p.png", "/\\evil.example/p.png", "\\\\evil.example/p.png",
      "http://192.0.2.10:5173/x.png", "https://192.0.2.10:4280/x.png", "data:image/png;base64,AAAA", "javascript:alert(1)",
      "http://[::1", "", "  ", undefined, 42,
    ])
      expect(isOwnUploadUrl(src, ORIGIN)).toBe(false);
  });
});

const img = (src: string, alt = ""): HastNode => ({ type: "element", tagName: "img", properties: { src, alt }, children: [] });
const el = (tagName: string, children: HastNode[], properties: Record<string, unknown> = {}): HastNode => ({
  type: "element", tagName, properties, children,
});
const run = (children: HastNode[]) => {
  const tree: HastNode = { type: "root", children };
  rehypeRemoteImages(ORIGIN)()(tree);
  return tree.children;
};

describe("rehypeRemoteImages", () => {
  it("keeps this site's images, turns others into a link (alt, else the URL, as its text)", () => {
    const own = img("/api/uploads/u1/x.png", "shot");
    expect(run([el("p", [own, img("https://evil.example/p.png?d=1", "chart"), img("https://evil.example/q.png")])])).toEqual([
      el("p", [
        own,
        el("a", [{ type: "text", value: "chart" }], { href: "https://evil.example/p.png?d=1" }),
        el("a", [{ type: "text", value: "https://evil.example/q.png" }], { href: "https://evil.example/q.png" }),
      ]),
    ]);
  });
  it("inside a link (a badge), or without an http(s) src, the image is its text alone", () => {
    const badge = el("a", [img("https://img.example/b.svg", "build")], { href: "https://ci.example" });
    const text = (value: string): HastNode => ({ type: "text", value });
    expect(run([el("p", [badge, img("", "lost"), img("javascript:alert(1)"), img("//evil.example/p.png", "rel")])])).toEqual([
      el("p", [el("a", [text("build")], { href: "https://ci.example" }), text("lost"), text("image"), text("rel")]),
    ]);
  });
  it("this site's paths other than uploads never load: a relative one is its text, an absolute one a link", () => {
    const text = (value: string): HastNode => ({ type: "text", value });
    const upload = img("/api/uploads/x.png");
    expect(run([el("p", [img("/api/stream"), img("/api/tasks", "tasks"), img(`${ORIGIN}/api/stream`), upload])])).toEqual([
      el("p", [text("image"), text("tasks"), el("a", [text(`${ORIGIN}/api/stream`)], { href: `${ORIGIN}/api/stream` }), upload]),
    ]);
  });
});
