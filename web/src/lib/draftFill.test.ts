import { describe, expect, it, vi } from "vitest";
import { fillDraft, onDraftFill, withDraft } from "./draftFill";
import { writePref } from "./usePref";

vi.mock("./usePref", () => ({
  readPref: (key: string, fallback: string) => (key === "draft.task:t2" ? "typed" : fallback),
  writePref: vi.fn(),
}));

describe("withDraft", () => {
  it("puts the restored text first and the draft after a blank line", () => {
    expect(withDraft("a\n\nb", "")).toBe("a\n\nb");
    expect(withDraft("a", "  \n")).toBe("a");
    expect(withDraft("a", "typed")).toBe("a\n\ntyped");
  });
});

describe("fillDraft", () => {
  it("goes to the composer listening on the key; an older composer's cleanup keeps the newer one", () => {
    const first = vi.fn();
    const second = vi.fn();
    const offFirst = onDraftFill("task:t1", first);
    const offSecond = onDraftFill("task:t1", second);
    offFirst();
    fillDraft("task:t1", "hi");
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledExactlyOnceWith("hi", []);
    offSecond();
    fillDraft("task:t1", "later");
    expect(second).toHaveBeenCalledOnce();
  });

  it("without a composer, puts the text in front of the stored draft", () => {
    fillDraft("task:t2", "back");
    expect(writePref).toHaveBeenLastCalledWith("draft.task:t2", "back\n\ntyped");
  });

  it("without a composer, adds the files to the stored ones once each; no text leaves the text alone", () => {
    const a = { id: "u1", name: "a.png", type: "image/png", size: 3 };
    vi.mocked(writePref).mockClear();
    fillDraft("task:t3", "", [a, a]);
    expect(writePref).toHaveBeenCalledExactlyOnceWith("draft-files.task:t3", [a]);
  });
});
