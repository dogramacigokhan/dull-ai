import type { HastNode } from "./markdownSource";

/**
 * An image the app may load from agent text: only an upload on this site (a relative URL like /api/uploads/…, or this
 * origin's). Anything else would load with no click: another site gets its URL (data an agent put in the query string)
 * and the owner's IP; another path on this site could be a stream that never ends (/api/stream) and hold one of the
 * browser's few connections. data: and javascript: have no origin, so they never pass.
 */
export function isOwnUploadUrl(src: unknown, origin: string): boolean {
  if (typeof src !== "string" || !src.trim()) return false;
  try {
    const url = new URL(src, origin);
    return url.origin === origin && url.pathname.startsWith("/api/uploads/");
  } catch {
    return false;
  }
}

/**
 * rehype plugin: an image other than this site's uploads becomes a link to it, its alt (else its URL) as the text, so it
 * never loads unasked; inside a link, or without an http(s) URL, it is that text alone (no `<a>` in `<a>`). Each Markdown
 * mode then renders the link as it renders any link (new tab, plain text, inert preview text).
 */
export const rehypeRemoteImages = (origin: string) => () => (tree: HastNode) => {
  const walk = (parent: HastNode, inLink: boolean) => {
    parent.children = parent.children?.map((child) => {
      if (child.type !== "element") return child;
      if (child.tagName !== "img") {
        walk(child, inLink || child.tagName === "a");
        return child;
      }
      const src = child.properties?.src;
      if (isOwnUploadUrl(src, origin)) return child;
      const href = typeof src === "string" && /^https?:\/\//i.test(src) ? src : ""; // data:, javascript:, //host: text only
      const alt = child.properties?.alt;
      const text: HastNode = { type: "text", value: (typeof alt === "string" && alt.trim()) || href || "image" };
      return inLink || !href ? text : { type: "element", tagName: "a", properties: { href }, children: [text] };
    });
  };
  walk(tree, false);
};
