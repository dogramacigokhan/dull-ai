import { describe, expect, it } from "vitest";
import { remarkTaskMentions, type MdNode } from "./remarkTaskMentions";

const text = (value: string): MdNode => ({ type: "text", value });
const para = (...children: MdNode[]): MdNode => ({
  type: "root",
  children: [{ type: "paragraph", children }],
});
const mention = (m: string, child: MdNode = text(m)): MdNode => ({
  type: "taskMention",
  children: [child],
  data: { hName: "task-mention", hProperties: { mention: m } },
});
const run = (tree: MdNode) => {
  remarkTaskMentions()(tree);
  return tree.children?.[0]?.children;
};

describe("remarkTaskMentions", () => {
  it("splits refs and old ids out of text, also inside emphasis", () => {
    expect(
      run(para(text("see d-0042 and t_AbCd_f12."), { type: "emphasis", children: [text("d-0007")] })),
    ).toEqual([
      text("see "),
      mention("d-0042"),
      text(" and "),
      mention("t_AbCd_f12"),
      text("."),
      { type: "emphasis", children: [mention("d-0007")] },
    ]);
  });

  it("links inline code only when it is one mention", () => {
    const code = { type: "inlineCode", value: "d-0042" };
    const longer = { type: "inlineCode", value: "git log d-0042" };
    expect(run(para(code, longer))).toEqual([mention("d-0042", code), longer]);
  });

  it("leaves links, code blocks and text without mentions alone", () => {
    const link = { type: "link", children: [text("d-0042")] };
    const plain = text("nothing here, not dd-0042 or a/t_AbCdEf12");
    const tree: MdNode = {
      type: "root",
      children: [
        { type: "paragraph", children: [link, plain] },
        { type: "code", value: "d-0042" },
      ],
    };
    const before = structuredClone(tree);
    remarkTaskMentions()(tree);
    expect(tree).toEqual(before);
  });
});
