import type { Question } from "@shared/types";
import { describe, expect, it } from "vitest";
import {
  EMPTY_DRAFT,
  buildAnswer,
  canSend,
  isEmptyDraft,
  isQuestionDraft,
  nextUnanswered,
  pickOption,
  sendLabel,
  setNote,
  setReply,
  setText,
  splitRecommended,
  toggleOther,
  answerOf,
  answerDraft,
} from "./model";

const theme: Question = {
  question: "Which theme?",
  header: "Theme",
  multiSelect: false,
  options: [
    { label: "Dark (Recommended)", description: "", preview: "bg: #000" },
    { label: "Light", description: "" },
  ],
};
const platforms: Question = {
  question: "Which platforms?",
  header: "Platforms",
  multiSelect: true,
  options: [
    { label: "iOS", description: "" },
    { label: "Android", description: "" },
    { label: "Web", description: "" },
  ],
};
const name: Question = {
  question: "App name?",
  header: "Name",
  multiSelect: false,
  options: [],
  kind: "text",
};
const size: Question = {
  question: "Batch size?",
  header: "Batch",
  multiSelect: false,
  options: [],
  kind: "number",
  min: 1,
  max: 50,
  unit: "rows",
};

describe("question answers", () => {
  it("picks one option (tap again clears it) and sends the full label with its preview", () => {
    let d = pickOption(EMPTY_DRAFT, theme, "Light");
    d = pickOption(d, theme, "Dark (Recommended)");
    expect(answerOf(theme, answerDraft(d, theme), true)).toBe("Dark");
    expect(buildAnswer([theme], d)).toEqual({
      decision: "answer",
      answers: { "Which theme?": "Dark (Recommended)" },
      annotations: { "Which theme?": { preview: "bg: #000" } },
    });
    expect(isEmptyDraft(pickOption(d, theme, "Dark (Recommended)"))).toBe(true);
    expect(splitRecommended("Light")).toEqual({ text: "Light", recommended: false });
  });

  it("joins multi-select picks in option order, then Other's text; single Other replaces the pick", () => {
    let d = pickOption(EMPTY_DRAFT, platforms, "Web");
    d = pickOption(d, platforms, "iOS");
    d = setText(toggleOther(d, platforms), platforms, " Windows ");
    expect(answerOf(platforms, answerDraft(d, platforms))).toBe("iOS, Web, Windows");
    const single = setText(toggleOther(pickOption(EMPTY_DRAFT, theme, "Light"), theme), theme, "Sepia");
    expect(answerOf(theme, answerDraft(single, theme))).toBe("Sepia");
  });

  it("reads text and number kinds; skips unanswered questions but keeps their notes", () => {
    let d = setText(EMPTY_DRAFT, name, "  MyApp  ");
    d = setNote(d, theme, "either is fine");
    expect(buildAnswer([theme, name, size], d)).toEqual({
      decision: "answer",
      answers: { "App name?": "MyApp" },
      annotations: { "Which theme?": { notes: "either is fine" } },
    });
    expect(answerOf(size, answerDraft(setText(d, size, "60"), size))).toBe("");
    expect(answerOf(size, answerDraft(setText(d, size, "20"), size))).toBe("20 rows");
    expect(answerOf({ ...size, defaultValue: 10 }, answerDraft(d, size))).toBe("10 rows");
    expect(sendLabel([theme, name, size], d)).toBe("Send · 1 of 3");
    expect(nextUnanswered([theme, name, size], d, 1)).toBe(2);
  });

  it("folds the picks and notes into a reply in the owner's own words", () => {
    let d = setNote(pickOption(EMPTY_DRAFT, theme, "Light"), theme, "for now");
    d = setReply(d, " Explain the trade-off first ");
    expect(buildAnswer([theme, platforms], d).response).toBe(
      'Explain the trade-off first\n\nMy picks so far: "Which theme?"="Light" (note: for now)',
    );
    expect(sendLabel([theme, platforms], d)).toBe("Send reply");
    expect(canSend([theme], setReply(EMPTY_DRAFT, "  "))).toBe(false);
    expect(canSend([], setReply(EMPTY_DRAFT, "No"))).toBe(true);
  });

  it("only accepts a well-formed stored draft", () => {
    expect(
      isQuestionDraft({ answers: { q: { picked: ["a"], other: false, text: "", note: "" } }, reply: "" }),
    ).toBe(true);
    expect(isQuestionDraft({ answers: { q: { picked: "a" } }, reply: "" })).toBe(false);
    expect(isQuestionDraft(null)).toBe(false);
  });
});
