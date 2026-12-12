import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Markdown } from "./Markdown";
import { selectionOffsets, sourceOffset } from "./markdownSource";

const SPAN = /<span data-sp="(\d+)">([^<]*)<\/span>/g;
const ENTITIES: Record<string, string> = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#x27;": "'",
};
const decode = (html: string) => html.replace(/&(amp|lt|gt|quot|#x27);/g, (e) => ENTITIES[e] ?? e);

describe("rehypeSourceOffsets", () => {
  it.each([
    "first line\nsecond **bold** line",
    'Tom & "Jerry" <3 run `bun run test` before d-0042',
    "- one\n- see [the docs](https://example.com) and t_AbCdEf12",
    "| a | b |\n| - | - |\n| cell | d-0007 |",
    "```ts\nconst a = 1;\n```\n\nafter",
    "- item\n  ```\n  code1\n  code2\n  ```",
  ])("maps every text run of %j back to its source", (src) => {
    const html = renderToStaticMarkup(createElement(Markdown, { preview: true, children: src }));
    const spans = [...html.matchAll(SPAN)];
    expect(spans.length).toBeGreaterThan(1);
    for (const [, sp, raw = ""] of spans) {
      const text = decode(raw);
      expect(src.slice(Number(sp), Number(sp) + text.length)).toBe(text);
    }
    expect(html.replace(SPAN, "").replace(/<[^>]*>/g, "")).toMatch(/^\s*$/);
  });
});

interface Fake {
  nodeType: number;
  parentNode: Fake | null;
  childNodes: Fake[];
  textContent: string;
  getAttribute?: (name: string) => string | null;
}

const text = (value: string): Fake => ({ nodeType: 3, parentNode: null, childNodes: [], textContent: value });
const el = (sp: number | null, ...childNodes: Fake[]): Fake => {
  const node: Fake = {
    nodeType: 1,
    parentNode: null,
    childNodes,
    get textContent() {
      return childNodes.map((c) => c.textContent).join("");
    },
    getAttribute: (name) => (name === "data-sp" && sp !== null ? String(sp) : null),
  };
  for (const child of childNodes) child.parentNode = node;
  return node;
};
const dom = (n: Fake) => n as unknown as Node;

// "hello **bold** end" as the preview renders it: <div><p><span>hello </span><strong><span>bold</span></strong>…
const hello = text("hello ");
const bold = text("bold");
const end = text(" end");
const p = el(null, el(0, hello), el(null, el(8, bold)), el(14, end));
const root = el(null, p);
const at = (node: Fake | null, offset: number, length = 18) =>
  sourceOffset(dom(root), node && dom(node), offset, length);

describe("sourceOffset", () => {
  it("maps a caret in a span's text to the span's offset plus the caret, clamped to the span and length", () => {
    expect(at(hello, 3)).toBe(3);
    expect(at(bold, 2)).toBe(10);
    expect(at(bold, 99)).toBe(12);
    expect(at(end, 4, 15)).toBe(15);
  });

  it("maps a caret between elements to the nearest span's end, or start when nothing is before it", () => {
    expect(at(p, 0)).toBe(0);
    expect(at(p, 1)).toBe(6);
    expect(at(p, 2)).toBe(12);
    expect(at(root, 1)).toBe(18);
  });

  it("maps a caret outside the root, or none, to the value's length", () => {
    expect(at(null, 0)).toBe(18);
    expect(at(el(0, text("elsewhere")), 1)).toBe(18);
  });
});

describe("selectionOffsets", () => {
  const select = (
    anchor: Fake,
    anchorOffset: number,
    focus: Fake,
    focusOffset: number,
    isCollapsed = false,
  ) =>
    selectionOffsets(
      dom(root),
      { isCollapsed, anchorNode: dom(anchor), anchorOffset, focusNode: dom(focus), focusOffset },
      18,
    );

  it("orders the range and keeps the selection's direction", () => {
    expect(select(hello, 1, end, 2)).toEqual({ start: 1, end: 16, backward: false });
    expect(select(end, 2, hello, 1)).toEqual({ start: 1, end: 16, backward: true });
  });

  it("is null when collapsed or reaching outside the root", () => {
    expect(selectionOffsets(dom(root), null, 18)).toBeNull();
    expect(select(hello, 1, hello, 1, true)).toBeNull();
    expect(select(hello, 1, text("outside"), 0)).toBeNull();
  });
});
