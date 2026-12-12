import type { PendingRequest, Question } from "@shared/types";
import { describe, expect, it } from "vitest";
import { questionRecord, type QuestionResolution } from "./history";
import { buildAnswer, EMPTY_DRAFT, pickOption, setNote, setReply, setText, toggleOther } from "./model";

const theme: Question = {
  question: "Which theme?\nIt sets the default.",
  header: "Theme",
  multiSelect: false,
  options: [
    { label: "Dark (Recommended)", description: "Easy on the eyes", preview: "bg: #000" },
    { label: "Light", description: "Classic" },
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
const name: Question = { question: "Name it", header: "", options: [], multiSelect: false, kind: "text" };
const ship: Question = {
  question: "Ship it?",
  header: "Ship",
  multiSelect: true,
  options: [
    { label: "Yes, ship it", description: "" },
    { label: "No", description: "" },
  ],
};

const ASKED = "2026-11-22T10:00:00.000Z";
const ANSWERED = "2026-11-22T10:05:00.000Z";
const request = (...questions: Question[]): PendingRequest => ({
  id: "r1",
  kind: "question",
  toolName: "AskUserQuestion",
  title: "Claude has a question",
  summary: "",
  input: {},
  questions,
  context: "Two ways to go.",
  canAlwaysAllow: false,
  createdAt: ASKED,
});
const sent = (body: ReturnType<typeof buildAnswer>): QuestionResolution => {
  const { decision: _, ...answer } = body;
  return { at: ANSWERED, decision: "answered", answer };
};

describe("questionRecord", () => {
  it("reads a single answered question: the pick, its preview and note, the header first on the row", () => {
    let draft = pickOption(EMPTY_DRAFT, theme, "Dark (Recommended)");
    draft = setNote(draft, theme, "Keep the accent");
    const record = questionRecord(request(theme), sent(buildAnswer([theme], draft)));
    expect(record).toMatchObject({
      status: "answered",
      askedAt: ASKED,
      answeredAt: ANSWERED,
      context: "Two ways to go.",
      title: "Theme",
      summary: "Dark",
      reply: "",
      answers: "",
    });
    expect(record.questions[0]).toMatchObject({
      picked: ["Dark (Recommended)"],
      own: "",
      note: "Keep the accent",
      preview: { label: "Dark (Recommended)", preview: "bg: #000" },
      skipped: false,
    });
  });

  it("splits multi-select picks from the own text, but keeps a single-select own text whole", () => {
    let draft = pickOption(EMPTY_DRAFT, platforms, "Web");
    draft = pickOption(draft, platforms, "iOS");
    draft = toggleOther(draft, platforms);
    draft = setText(draft, platforms, "watchOS");
    draft = toggleOther(draft, theme);
    draft = setText(draft, theme, "Light, but softer");
    const record = questionRecord(request(theme, platforms), sent(buildAnswer([theme, platforms], draft)));
    expect(record.questions.map((a) => [a.picked, a.own])).toEqual([
      [[], "Light, but softer"],
      [["iOS", "Web"], "watchOS"],
    ]);
    expect([record.title, record.summary]).toEqual(["2 questions", "Light, but softer, iOS, Web, watchOS"]);
  });

  it("reads multi-select picks whose labels hold a comma", () => {
    let draft = pickOption(EMPTY_DRAFT, ship, "No");
    draft = pickOption(draft, ship, "Yes, ship it");
    const both = questionRecord(request(ship), sent(buildAnswer([ship], draft)));
    expect([both.questions[0]?.picked, both.questions[0]?.own]).toEqual([["Yes, ship it", "No"], ""]);
    draft = setText(toggleOther(draft, ship), ship, "No, wait");
    const own = questionRecord(request(ship), sent(buildAnswer([ship], draft)));
    expect([own.questions[0]?.picked, own.questions[0]?.own]).toEqual([["Yes, ship it", "No"], "No, wait"]);
  });

  it("marks a skipped question, reads a text answer and strips the folded picks from the reply", () => {
    let draft = setText(EMPTY_DRAFT, name, "Dull");
    draft = setReply(draft, "Go with these.\nThanks");
    const record = questionRecord(request(theme, name), sent(buildAnswer([theme, name], draft)));
    expect(record.questions.map((a) => [a.own, a.skipped])).toEqual([
      ["", true],
      ["Dull", false],
    ]);
    expect([record.reply, record.summary]).toEqual(["Go with these.\nThanks", "Dull"]);
  });

  it("falls back to the reply's first line, then a note, when nothing was picked", () => {
    const reply = questionRecord(
      request(theme),
      sent(buildAnswer([theme], setReply(EMPTY_DRAFT, "Explain first\nplease"))),
    );
    expect(reply.summary).toBe("Explain first");
    const note = questionRecord(
      request(theme),
      sent(buildAnswer([theme], setNote(EMPTY_DRAFT, theme, "Ask design"))),
    );
    expect(note.summary).toBe("Ask design");
  });

  it("reads older rows: one question's note is its answer, several show it once", () => {
    const legacy = (note: string): QuestionResolution => ({ at: ANSWERED, decision: "answered", note });
    const one = questionRecord(request(theme), legacy("Light"));
    expect([one.questions[0]?.picked, one.answers, one.summary]).toEqual([["Light"], "", "Light"]);
    const many = questionRecord(request(theme, platforms), legacy("Light, iOS"));
    expect(many.questions.map((a) => [a.picked, a.skipped])).toEqual([
      [[], false],
      [[], false],
    ]);
    expect([many.answers, many.summary]).toEqual(["Light, iOS", "Light, iOS"]);
  });

  it("reads an older row's own-words reply as the reply, not as the answer", () => {
    const { response } = buildAnswer(
      [theme],
      setReply(pickOption(EMPTY_DRAFT, theme, "Light"), "Explain first\nplease"),
    );
    const record = questionRecord(request(theme), { at: ANSWERED, decision: "answered", note: response });
    expect(record.questions.map((a) => [a.picked, a.own])).toEqual([[[], ""]]);
    expect([record.reply, record.answers, record.summary]).toEqual([
      "Explain first\nplease",
      "",
      "Explain first",
    ]);
  });

  it("takes the context from the resolution when the request row has none", () => {
    const { context: _, ...bare } = request(theme);
    const record = questionRecord(bare, {
      at: ANSWERED,
      decision: "answered",
      note: "Light",
      context: "Late lead-in",
    });
    expect(record.context).toBe("Late lead-in");
  });

  it("is not answered when cancelled or never resolved", () => {
    const cancelled = questionRecord(request(theme), { at: ANSWERED, decision: "cancelled" });
    const open = questionRecord(request(theme));
    for (const record of [cancelled, open]) {
      expect(record).toMatchObject({ status: "unanswered", summary: "Not answered", title: "Theme" });
      expect(record.answeredAt).toBeUndefined();
      expect(record.questions[0]?.picked).toEqual([]);
    }
  });

  it("titles a question without a header by its first line", () => {
    expect(questionRecord(request({ ...theme, header: "" })).title).toBe("Which theme?");
  });
});
