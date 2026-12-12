import { describe, expect, it } from "vitest";
import type { PendingRequest, ThreadEntry } from "../../shared/types.ts";
import { indexRow, queryWords, rowText, searchRows, snippetOf, type SearchRow } from "../src/messageSearch.ts";

const entry = (seq: number, at: string, event: ThreadEntry["event"], agentId = "task:t1"): ThreadEntry => ({ seq, agentId, at, event });

describe("rowText (what a thread row says)", () => {
  it("messages, agent-to-agent and system rows as one line; questions by title and questions; tool rows not", () => {
    expect(rowText({ kind: "user", text: "Fix the\n\n  login bug" })).toBe("Fix the login bug");
    expect(rowText({ kind: "agent_message", dir: "in", peer: "task:t2", peerName: "API task", text: "Endpoint is /v2" })).toBe("Endpoint is /v2");
    expect(rowText({ kind: "system", text: "Woke up" })).toBe("Woke up");
    const q = { id: "r1", kind: "question", title: "Which theme?", summary: "", questions: [{ question: "Pick a theme", header: "", options: [], multiSelect: false }] } as unknown as PendingRequest;
    expect(rowText({ kind: "request", request: q })).toBe("Which theme? · Pick a theme");
    expect(rowText({ kind: "text", text: "   ", parentToolUseId: null })).toBeNull();
    expect(rowText({ kind: "user_withdrawn", seq: 1 })).toBeNull();
  });
});

describe("searchRows", () => {
  const rows: SearchRow[] = [];
  indexRow(rows, entry(1, "2026-11-20T10:00:00Z", { kind: "user", text: "Add search to Messages" }));
  indexRow(rows, entry(2, "2026-11-21T10:00:00Z", { kind: "text", text: "Search works in the messages list now", parentToolUseId: null }));
  indexRow(rows, entry(3, "2026-11-22T10:00:00Z", { kind: "text", text: "Unrelated", parentToolUseId: null }));
  const dull: SearchRow[] = [];
  indexRow(dull, entry(7, "2026-11-23T10:00:00Z", { kind: "user", text: "messages search is slow?" }, "dull"));

  it("every word must match, any order, any case; newest first across threads", () => {
    const r = searchRows([rows, dull], queryWords("SEARCH messages"));
    expect(r.total).toBe(3);
    expect(r.hits.map((h) => [h.agentId, h.seq])).toEqual([["dull", 7], ["task:t1", 2], ["task:t1", 1]]);
    expect(searchRows([rows, dull], queryWords("search unrelated")).total).toBe(0);
  });
  it("caps the hits, not the total; a 1-char query searches nothing", () => {
    const r = searchRows([rows, dull], queryWords("search"), 1);
    expect(r).toMatchObject({ total: 3, hits: [{ seq: 7 }] });
    expect(searchRows([rows], queryWords(" s ")).total).toBe(0);
  });
  it("a withdrawn message leaves the index", () => {
    const own: SearchRow[] = [];
    indexRow(own, entry(4, "2026-11-24T10:00:00Z", { kind: "user", text: "oops typo" }));
    indexRow(own, entry(5, "2026-11-24T10:01:00Z", { kind: "user_withdrawn", seq: 4 }));
    expect(own).toEqual([]);
  });
});

describe("snippetOf", () => {
  it("keeps short text whole, cuts long text around the first match on a word boundary", () => {
    expect(snippetOf("short one", "short one", ["one"])).toBe("short one");
    const text = `${"lorem ipsum ".repeat(20)}NEEDLE here ${"dolor sit ".repeat(30)}`.trim();
    const s = snippetOf(text, text.toLowerCase(), ["needle"]);
    expect(s.startsWith("…")).toBe(true);
    expect(s.endsWith("…")).toBe(true);
    expect(s).toContain("NEEDLE here");
    expect(s.indexOf("NEEDLE")).toBeLessThanOrEqual(42);
    expect(s.slice(1).startsWith(" ")).toBe(false);
  });
});
