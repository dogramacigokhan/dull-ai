// Owner replies (ownerReplies.ts): the open list, what a reply covers, the turn-end plan and the envelope's numbers.
import { describe, expect, it } from "vitest";
import {
  coverReply, dropMessage, envelopeSeqs, openMessage, ownerMessage, REPLY_SEND_BACKS, replyPlan, replyResult, replySendBackText,
} from "../src/ownerReplies.ts";
import { hhmm } from "../src/util.ts";

const AT = "2026-12-07T20:38:00.000Z";
const open = (...seqs: number[]) => seqs.map((seq) => ({ seq, sentBack: 0 }));
const none = () => false;

describe("open list", () => {
  it("opens each message once, oldest first; a withdrawn one drops", () => {
    expect(openMessage(openMessage(openMessage(undefined, 12), 9), 12)).toEqual(open(9, 12));
    expect(dropMessage(open(9, 12), 9)).toEqual(open(12));
    expect(dropMessage(undefined, 9)).toEqual([]);
  });
});

describe("coverReply", () => {
  it("no to = every open message; a full reply closes them, a partial one closes none", () => {
    expect(coverReply(open(3, 5), undefined, false, none)).toEqual({ list: [], to: [3, 5] });
    expect(coverReply(open(3, 5), [], true, none)).toEqual({ list: open(3, 5), to: [3, 5] });
  });

  it("named: only those (deduped), and an earlier known message counts without reopening anything", () => {
    expect(coverReply(open(3, 5), [5, 5], false, none)).toEqual({ list: open(3), to: [5] });
    expect(coverReply(open(3), [1, 3, 99], false, (s) => s === 1)).toEqual({ list: [], to: [1, 3] });
  });

  it("none of the named ones valid: an error naming the open ones, nothing closed", () => {
    const r = coverReply(open(3, 5), [99], false, none);
    expect("error" in r && r.error).toMatch(/message 99 isn't.*Open: message 3, message 5/);
    expect("error" in coverReply(undefined, [99], false, none)).toBe(true);
  });

  it("nothing open and no to: a plain message to the owner", () => {
    expect(coverReply(undefined, undefined, false, none)).toEqual({ list: [], to: [] });
  });
});

describe("replyPlan", () => {
  const all = () => true;
  it("sends back only what the agent took in and isn't waiting on", () => {
    const r = replyPlan(open(3, 5, 7), (s) => s !== 7, (s) => s === 5);
    expect(r.sendBack).toEqual([3]);
    expect(r.gaveUp).toEqual([]);
    expect(r.list).toEqual([{ seq: 3, sentBack: 1 }, { seq: 5, sentBack: 0 }, { seq: 7, sentBack: 0 }]);
  });

  it(`gives up after ${REPLY_SEND_BACKS} send-backs, then leaves it alone`, () => {
    let list = open(3);
    for (let i = 0; i < REPLY_SEND_BACKS; i++) list = replyPlan(list, all, none).list;
    const end = replyPlan(list, all, none);
    expect(end).toEqual({ list: [{ seq: 3, sentBack: REPLY_SEND_BACKS, gaveUp: true }], sendBack: [], gaveUp: [3] });
    expect(replyPlan(end.list, all, none)).toMatchObject({ sendBack: [], gaveUp: [] });
  });
});

describe("texts", () => {
  it("the envelope carries its number, and envelopeSeqs reads it back out of joined and wrapped texts", () => {
    const one = ownerMessage("Which port?", 42, AT);
    expect(one.startsWith(`[Dull] The owner wrote in your Messages thread (message 42, ${hhmm(AT)}):\n\nWhich port?\n\nAnswer it with the reply tool (to: [42])`)).toBe(true);
    expect(envelopeSeqs(`[Dull] You just woke up.\n\n---\n\n${one}\n\n${ownerMessage("And?", 43, AT)}`)).toEqual([42, 43]);
    expect(envelopeSeqs("Continue.")).toEqual([]);
  });

  it("send-back and reply result quote the messages", () => {
    const msgs = [{ seq: 42, at: AT, text: "Which\nport?" }];
    expect(replySendBackText(msgs)).toContain(`- message 42 (${hhmm(AT)}): «Which port?»`);
    expect(replySendBackText(msgs)).toContain("to: [42]");
    expect(replyResult([])).toBe("Sent to the owner.");
    expect(replyResult(msgs)).toBe(`Sent to the owner. Still open: message 42 (${hhmm(AT)}) «Which port?».`);
  });
});
