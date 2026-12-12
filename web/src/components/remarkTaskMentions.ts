import { splitTaskMentions } from "@shared/taskRef";

/** The slice of an mdast node this plugin reads and writes. */
export interface MdNode {
  type: string;
  value?: string;
  children?: MdNode[];
  data?: { hName?: string; hProperties?: Record<string, unknown> };
}

/** Links and code blocks keep their text as written. */
const SKIP = new Set(["link", "linkReference", "code", "definition", "html"]);

/** Becomes `<task-mention mention="d-0042">` (Markdown renders it); the child keeps the original look. */
const mentionNode = (mention: string, child: MdNode): MdNode => ({
  type: "taskMention",
  children: [child],
  data: { hName: "task-mention", hProperties: { mention } },
});

function wholeMention(value: string): string | null {
  const parts = splitTaskMentions(value);
  const [only] = parts;
  return parts.length === 1 && typeof only === "object" ? only.mention : null;
}

function withMentions(node: MdNode): MdNode[] {
  if (node.type === "text" && node.value) {
    const parts = splitTaskMentions(node.value);
    if (parts.length === 1 && typeof parts[0] === "string") return [node];
    return parts.map((p) =>
      typeof p === "string"
        ? { type: "text", value: p }
        : mentionNode(p.mention, { type: "text", value: p.mention }),
    );
  }
  if (node.type === "inlineCode" && node.value) {
    const mention = wholeMention(node.value);
    return [mention ? mentionNode(mention, node) : node];
  }
  if (node.children && !SKIP.has(node.type)) node.children = node.children.flatMap(withMentions);
  return [node];
}

/**
 * remark plugin (owner, 2026-11-23): task refs and old "t_" ids in text, and inline code that is only one, become
 * `task-mention` nodes; Markdown links the ones that name a task. Text only, so the parse stays memoizable.
 */
export const remarkTaskMentions = () => (tree: MdNode) => {
  withMentions(tree);
};
