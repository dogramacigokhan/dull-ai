// Owner decisions shared between related tasks (d-0075): the decision note, a related card's entry, the cards answered
// lately, which entries a card shows, and how a resolved card updates the cards that list it.
import { describe, expect, it } from "vitest";
import type { PendingRequest, Question, QuestionAnswer, RelatedQuestion, Task, TaskEvent, TaskEventEnvelope } from "../../shared/types.ts";
import { taskRef } from "../../shared/taskRef.ts";
import {
  answeredLately, decisionNote, MAX_RELATED, pickRelated, pickText, RECENT_MS, relatedEntry, shareAnswer, stillOpen,
} from "../src/decisions.ts";
import { db, draftTask, readEvents } from "../src/store.ts";

const q = (question: string, labels: string[] = []): Question =>
  ({ question, header: "H", multiSelect: false, options: labels.map((label) => ({ label, description: `the ${label} way` })) });
const WARN = q("  Should warn logs go to the logging service?\nThe d-0060 rule says no.", ["Yes", "No"]);
const HELPER = q("Which helper?", ["Explicit", "Implicit"]);
const card = (id: string, questions: Question[], createdAt = "2026-11-25T10:00:00.000Z"): PendingRequest =>
  ({ id, kind: "question", toolName: "AskUserQuestion", title: "Claude has a question", summary: "", input: {}, questions, canAlwaysAllow: false, createdAt });
const answer = (answers: Record<string, string>, notes: Record<string, string> = {}, response?: string): QuestionAnswer => ({
  answers,
  ...(Object.keys(notes).length ? { annotations: Object.fromEntries(Object.entries(notes).map(([k, n]) => [k, { notes: n }])) } : {}),
  ...(response ? { response } : {}),
});

describe("stillOpen", () => {
  it("started and not done, failed, stopped or a draft", () => {
    const at = "2026-11-25T10:00:00.000Z";
    for (const status of ["running", "waiting", "review", "paused", "queued"] as const) expect(stillOpen({ startedAt: at, status })).toBe(true);
    for (const status of ["done", "failed", "stopped", "draft"] as const) expect(stillOpen({ startedAt: at, status })).toBe(false);
    expect(stillOpen({ startedAt: null, status: "queued" })).toBe(false);
  });
});

describe("pickText and relatedEntry", () => {
  it("pickText: the pick, its option's description only when described and it is a label, then the note; nothing = undefined", () => {
    const a = answer({ [WARN.question]: "No", [HELPER.question]: "A helper of my own" }, { [WARN.question]: "keep errors only", "Other?": "just a note" });
    expect(pickText(WARN, a)).toBe("No · note: keep errors only");
    expect(pickText(WARN, a, true)).toBe("No (the No way) · note: keep errors only");
    expect(pickText(HELPER, a, true)).toBe("A helper of my own");
    expect(pickText(q("Other?"), a)).toBe("note: just a note");
    expect(pickText(q("Skipped?"), a)).toBeUndefined();
  });
  it("an open card: each question's first line; answered: each answer, or only the own-words reply", () => {
    const req = card("r1", [WARN, HELPER, q("Skipped?")]);
    expect(relatedEntry("t2", req, ["#7"])).toEqual({
      taskId: "t2", requestId: "r1", askedAt: req.createdAt, via: ["#7"],
      questions: [{ question: "Should warn logs go to the logging service?" }, { question: "Which helper?" }, { question: "Skipped?" }],
    });
    const at = "2026-11-25T11:00:00.000Z";
    const picks = answer({ [WARN.question]: "No", [HELPER.question]: "Explicit" }, { [HELPER.question]: "one per module" });
    expect(relatedEntry("t2", req, ["#7"], { at, answer: picks })).toMatchObject({
      answeredAt: at,
      questions: [
        { question: "Should warn logs go to the logging service?", answer: "No" }, { question: "Which helper?", answer: "Explicit · note: one per module" },
        { question: "Skipped?" },
      ],
    });
    const replied = relatedEntry("t2", req, ["#7"], { at, answer: answer({ [WARN.question]: "No" }, {}, "Drop warn logs everywhere.") });
    expect(replied.reply).toBe("Drop warn logs everywhere.");
    expect(replied.questions.every((x) => !("answer" in x))).toBe(true);
  });
  it("clips a long first line, answer and reply", () => {
    const req = card("r1", [q("x".repeat(300))]);
    const e = relatedEntry("t2", req, [], { at: "", answer: answer({ ["x".repeat(300)]: "y".repeat(1500) }) });
    expect([e.questions[0].question.length, e.questions[0].answer!.length]).toEqual([200, 1000]);
    expect(relatedEntry("t2", req, [], { at: "", answer: answer({}, {}, "z".repeat(3000)) }).reply!.length).toBe(2000);
  });
});

describe("decisionNote", () => {
  const from = { num: 73, title: "Logging service warn logs" };
  it("names the task, what it shares, each question's first line and the exact answer (pick, description, note)", () => {
    const req = card("r1", [WARN, HELPER, q("Skipped?")]);
    const text = decisionNote(from, ["#123", "feature/x"], req, answer({ [WARN.question]: "No", [HELPER.question]: "Mine" }, { [WARN.question]: "errors only" }));
    expect(text).toBe([
      `[Dull] The owner decided in ${taskRef(73)} "Logging service warn logs", which shares #123, feature/x with your task:`,
      `- "Should warn logs go to the logging service?": No (the No way) · note: errors only`,
      `- "Which helper?": Mine`,
      `- "Skipped?": (no answer)`,
      "If it touches your work, follow it and don't ask the owner the same again. If your work needs a different call, " +
        `ask the owner and name this decision (${taskRef(73)}). No reply needed.`,
    ].join("\n"));
    expect(text.startsWith("[Dull] The owner decided in d-0073")).toBe(true);
  });
  it("an own-words reply: the questions, then the reply instead of the picks", () => {
    const text = decisionNote(from, ["#7"], card("r1", [WARN, HELPER]), answer({ [WARN.question]: "Yes" }, {}, "Only errors, never warnings."));
    expect(text.split("\n").slice(1, 4)).toEqual([
      `- "Should warn logs go to the logging service?"`, `- "Which helper?"`, "The owner's reply, in their own words: Only errors, never warnings.",
    ]);
    expect(text).not.toContain("Yes");
  });
});

describe("answeredLately and pickRelated", () => {
  const NOW = Date.parse("2026-11-26T12:00:00.000Z");
  const ago = (ms: number) => new Date(NOW - ms).toISOString();
  const DAY = 24 * 60 * 60_000;
  let seq = 0;
  const row = (at: string, event: TaskEvent): TaskEventEnvelope => ({ seq: ++seq, taskId: "t2", at, event });
  const asked = (req: PendingRequest) => row(req.createdAt, { kind: "request", request: req });
  const resolved = (requestId: string, at: string, decision: "answered" | "deny" | "allow", a?: QuestionAnswer) =>
    row(at, { kind: "request_resolved", requestId, decision, ...(a ? { answer: a } : {}) });

  it("answeredLately: only question cards answered (with the answer kept) in the last 3 days", () => {
    const fresh = card("fresh", [HELPER], ago(2 * DAY)), edge = card("edge", [HELPER], ago(4 * DAY)), old = card("old", [HELPER], ago(5 * DAY));
    const denied = card("denied", [HELPER], ago(DAY)), legacy = card("legacy", [HELPER], ago(DAY));
    const approval = { ...card("approval", []), kind: "approval" as const };
    const a = answer({ [HELPER.question]: "Explicit" });
    const rows = [
      asked(fresh), asked(edge), asked(old), asked(denied), asked(legacy), asked(approval),
      resolved("old", ago(RECENT_MS + 1), "answered", a), resolved("edge", ago(RECENT_MS), "answered", a), resolved("fresh", ago(DAY), "answered", a),
      resolved("denied", ago(DAY), "deny"), resolved("legacy", ago(DAY), "answered"), resolved("approval", ago(DAY), "answered", a),
      resolved("unknown", ago(DAY), "answered", a),
    ];
    const got = answeredLately("t2", rows, ["#7"], NOW);
    expect(got.map((e) => [e.requestId, e.answeredAt, e.questions[0].answer])).toEqual([["edge", ago(RECENT_MS), "Explicit"], ["fresh", ago(DAY), "Explicit"]]);
    expect(got[0]).toMatchObject({ taskId: "t2", via: ["#7"], askedAt: edge.createdAt });
  });
  it("pickRelated: one entry per card (the first), open ones first, then the newest (answered or asked); at most 5", () => {
    const e = (requestId: string, askedAt: string, answeredAt?: string): RelatedQuestion =>
      ({ taskId: "t2", requestId, askedAt, via: ["#7"], questions: [], ...(answeredAt ? { answeredAt } : {}) });
    const picked = pickRelated([
      e("a1", ago(5 * DAY), ago(DAY)), e("o1", ago(3 * DAY)), e("a2", ago(2 * DAY), ago(2 * DAY)), e("o2", ago(DAY)),
      e("o1", ago(0)), e("a3", ago(6 * DAY), ago(DAY / 2)), e("o3", ago(DAY / 4)),
    ]);
    expect(MAX_RELATED).toBe(5);
    expect(picked.map((x) => x.requestId)).toEqual(["o3", "o2", "o1", "a3", "a1"]);
    expect(picked.find((x) => x.requestId === "o1")!.askedAt).toBe(ago(3 * DAY));
  });
});

describe("shareAnswer (the cards that list a resolved card)", () => {
  const started = (title: string, status: Task["status"], pending: PendingRequest[] = [], description = ""): Task => {
    const t = draftTask(title, description, null);
    Object.assign(t, { status, startedAt: "2026-11-26T10:00:00.000Z", pending });
    db.tasks.push(t);
    return t;
  };
  const listed = (asker: Task, req: PendingRequest) => relatedEntry(asker.id, req, ["#7"]);
  const relatedOf = (t: Task) => db.tasks.find((x) => x.id === t.id)!.pending.map((p) => p.related?.map((e) => e.requestId));

  it("declined or cancelled: drops out of the cards that list it (the field goes when nothing is left); no decision rows", () => {
    const mine = card("req-a", [HELPER]), other = card("req-c", [HELPER]);
    const a = started("Asker", "waiting", [mine]);
    const b = started("Lister", "waiting", [
      { ...card("req-b1", [WARN]), related: [listed(a, mine)] },
      { ...card("req-b2", [WARN]), related: [listed(a, mine), relatedEntry("tX", other, ["#7"])] },
    ]);
    shareAnswer(a.id, mine, "deny");
    expect(relatedOf(b)).toEqual([undefined, ["req-c"]]);
    expect(db.tasks.find((x) => x.id === b.id)!.pending[0]).not.toHaveProperty("related");
    expect([...readEvents(a.id), ...readEvents(b.id)].filter((e) => e.event.kind === "system")).toEqual([]);
  });
  it("answered: the entry shows the answer; each still-open related task gets the decision row (a done one doesn't), the asker a 'shared with' row", () => {
    const pr = (n: number) => `Fix https://github.com/acme/app/pull/${n}`;
    const mine = card("req-d", [HELPER]);
    const a = started("Asker 2", "waiting", [mine], pr(7));
    const b = started("Lister 2", "waiting", [{ ...card("req-e", [WARN]), related: [listed(a, mine)] }], pr(7));
    const c = started("Finished", "done", [], pr(7)), d = started("Elsewhere", "review", [], pr(8));
    shareAnswer(a.id, mine, "answered", answer({ [HELPER.question]: "Explicit" }, { [HELPER.question]: "always" }));
    const entry = db.tasks.find((x) => x.id === b.id)!.pending[0].related![0];
    expect(entry).toMatchObject({ requestId: "req-d", via: ["#7"], questions: [{ question: "Which helper?", answer: "Explicit · note: always" }] });
    expect(entry.answeredAt).toBeTruthy();
    const rows = (t: Task) => readEvents(t.id).flatMap((e) => (e.event.kind === "system" ? [e.event.text] : []));
    expect(rows(b)).toEqual([`Owner decision from ${taskRef(a.num)} shared with this task's agent`]);
    expect([rows(c), rows(d)]).toEqual([[], []]);
    expect(rows(a)).toEqual([`Owner decision shared with ${taskRef(b.num)}`]);
  });
});
