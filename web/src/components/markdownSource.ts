/** The slice of a hast node this plugin reads and writes. */
export interface HastNode {
  type: string;
  value?: string;
  tagName?: string;
  properties?: Record<string, unknown>;
  children?: HastNode[];
  position?: { start: { offset?: number }; end: { offset?: number } };
}

/** Elements whose text children are only the whitespace between rows or items. */
const NO_WRAP = new Set(["table", "thead", "tbody", "tfoot", "tr", "ul", "ol"]);

function find(source: string, value: string, from: number, to: number): number {
  const at = source.indexOf(value, from);
  if (at !== -1 && at + value.length <= to) return at;
  const trimmed = value.trim();
  const inner = trimmed && trimmed !== value ? source.indexOf(trimmed, from) : -1;
  if (inner === -1 || inner + trimmed.length > to) return -1;
  return Math.max(from, inner - (value.length - value.trimStart().length));
}

/**
 * rehype plugin for the MarkdownTextarea preview: every non-whitespace text node is wrapped in
 * `<span data-sp="<its start offset in the markdown source>">`, so a click can be mapped back to the source.
 */
export const rehypeSourceOffsets = () => (tree: HastNode, file: { value?: unknown }) => {
  const source = typeof file.value === "string" ? file.value : "";
  let cursor = 0;

  const span = (node: HastNode, at: number): HastNode => ({
    type: "element",
    tagName: "span",
    properties: { dataSp: at },
    children: [node],
  });

  const wrapText = (node: HastNode, value: string, limit: number): HastNode[] => {
    const start = node.position?.start.offset;
    const end = Math.min(node.position?.end.offset ?? limit, limit);
    const from = start ?? cursor;
    const at = find(source, value, from, end);
    if (at !== -1) {
      cursor = at + value.length;
      return [span(node, at)];
    }
    if (value.includes("\n")) {
      // code in a list item or quote, or indented code: its text lacks the line prefixes, so each line goes alone
      cursor = from;
      return value.split(/(\n)/).flatMap((part) => {
        const line = { type: node.type, value: part };
        return part.trim() ? wrapText(line, part, end) : part ? [line] : [];
      });
    }
    if (start !== undefined) cursor = Math.max(cursor, end);
    return [span(node, from)];
  };

  const walk = (parent: HastNode, limit: number) => {
    const children = parent.children;
    if (!children) return;
    const wrap = !(parent.type === "element" && NO_WRAP.has(parent.tagName ?? ""));
    parent.children = children.flatMap((node) => {
      if (node.children) {
        const start = node.position?.start.offset;
        if (start !== undefined) cursor = start;
        walk(node, node.position?.end.offset ?? limit);
        return [node];
      }
      const value = node.value;
      if (!wrap || (node.type !== "text" && node.type !== "raw") || !value?.trim()) return [node];
      return wrapText(node, value, limit);
    });
  };

  walk(tree, source.length);
};

const TEXT_NODE = 3;
const ELEMENT_NODE = 1;

function spOf(node: Node): number | null {
  if (node.nodeType !== ELEMENT_NODE) return null;
  const raw = (node as Element).getAttribute("data-sp");
  return raw === null ? null : Number(raw);
}

function spanAround(node: Node, root: Node): Node | null {
  for (let n: Node | null = node; n && n !== root; n = n.parentNode) if (spOf(n) !== null) return n;
  return null;
}

function inside(node: Node, root: Node): boolean {
  for (let n: Node | null = node; n; n = n.parentNode) if (n === root) return true;
  return false;
}

function edgeSpan(node: Node, last: boolean): Node | null {
  if (spOf(node) !== null) return node;
  const kids = Array.from(node.childNodes);
  for (const kid of last ? kids.toReversed() : kids) {
    const span = edgeSpan(kid, last);
    if (span) return span;
  }
  return null;
}

const spanStart = (span: Node) => spOf(span) ?? 0;
const spanEnd = (span: Node) => spanStart(span) + (span.textContent ?? "").length;

function between(root: Node, parent: Node, index: number): number | null {
  let node = parent;
  let at = index;
  for (;;) {
    const kids = Array.from(node.childNodes);
    const before = kids.slice(0, at).toReversed();
    for (const kid of before) {
      const span = edgeSpan(kid, true);
      if (span) return spanEnd(span);
    }
    for (const kid of kids.slice(at)) {
      const span = edgeSpan(kid, false);
      if (span) return spanStart(span);
    }
    const up = node.parentNode;
    if (node === root || !up) return null;
    at = Array.from(up.childNodes).indexOf(node as ChildNode);
    node = up;
  }
}

/**
 * A DOM caret (a node and an offset in it, as from caretPositionFromPoint or a Selection end) inside a rendered
 * `rehypeSourceOffsets` preview → the offset in the markdown source, clamped to `length`. Text in a `data-sp` span maps
 * exactly; a caret between elements or on whitespace maps to the nearest span's end (or start); else `length`.
 * Uses only nodeType, parentNode, childNodes, textContent and getAttribute, so a minimal fake DOM can test it.
 */
export function sourceOffset(root: Node, container: Node | null, offset: number, length: number): number {
  const clamp = (o: number) => Math.max(0, Math.min(o, length));
  if (!container || !inside(container, root)) return length;
  const span = spanAround(container, root);
  if (span) {
    const text = (span.textContent ?? "").length;
    const at = container.nodeType === TEXT_NODE ? Math.min(offset, text) : offset > 0 ? text : 0;
    return clamp(spanStart(span) + at);
  }
  const parent = container.nodeType === TEXT_NODE ? container.parentNode : container;
  const index =
    container.nodeType === TEXT_NODE && parent
      ? Array.from(parent.childNodes).indexOf(container as ChildNode)
      : offset;
  return clamp((parent && between(root, parent, index)) ?? length);
}

/** The source range of a selection made inside the preview, or null when it is collapsed or reaches outside. */
export function selectionOffsets(
  root: Node,
  selection: Pick<
    Selection,
    "isCollapsed" | "anchorNode" | "anchorOffset" | "focusNode" | "focusOffset"
  > | null,
  length: number,
): { start: number; end: number; backward: boolean } | null {
  if (!selection || selection.isCollapsed) return null;
  const { anchorNode, focusNode } = selection;
  if (!anchorNode || !focusNode || !inside(anchorNode, root) || !inside(focusNode, root)) return null;
  const anchor = sourceOffset(root, anchorNode, selection.anchorOffset, length);
  const focus = sourceOffset(root, focusNode, selection.focusOffset, length);
  return { start: Math.min(anchor, focus), end: Math.max(anchor, focus), backward: focus < anchor };
}

/** The source offset under a viewport point (a click) inside the preview `root`. */
export function pointOffset(root: Element, x: number, y: number, length: number): number {
  const doc = root.ownerDocument;
  const pos = doc.caretPositionFromPoint?.(x, y);
  if (pos) return sourceOffset(root, pos.offsetNode, pos.offset, length);
  const range = doc.caretRangeFromPoint?.(x, y);
  return sourceOffset(root, range?.startContainer ?? null, range?.startOffset ?? 0, length);
}
