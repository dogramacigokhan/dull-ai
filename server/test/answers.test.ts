import { describe, expect, it } from "vitest";
import { answerInput } from "../src/util.ts";

describe("answerInput (AskUserQuestion answer → CLI updatedInput)", () => {
  it("keeps string answers, drops blank ones (skipped questions)", () => {
    expect(answerInput({ answers: { "Q1?": " Yes ", "Q2?": "  ", "Q3?": 7 } })).toEqual({
      answers: { "Q1?": "Yes" },
      annotations: undefined,
      response: undefined,
    });
  });

  it("keeps only set notes / previews, also for a skipped question", () => {
    const r = answerInput({
      answers: { "Q1?": "A" },
      annotations: { "Q1?": { notes: " after launch ", preview: "" }, "Q2?": { notes: "ask me later" }, "Q3?": { notes: " " } },
    });
    expect(r.annotations).toEqual({ "Q1?": { notes: "after launch" }, "Q2?": { notes: "ask me later" } });
  });

  it("trims the response and ignores malformed bodies", () => {
    expect(answerInput({ answers: ["x"], annotations: "x", response: "  Explain first  " })).toEqual({
      answers: {},
      annotations: undefined,
      response: "Explain first",
    });
  });
});
