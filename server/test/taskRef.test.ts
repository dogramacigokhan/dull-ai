// Task refs (shared/taskRef.ts): the "d-0042" format, typed refs, lookup by ref or id, and mentions in text.
import { describe, expect, it } from "vitest";
import { findTask, parseTaskRef, splitTaskMentions, taskRef } from "../../shared/taskRef.ts";

describe("taskRef / parseTaskRef", () => {
  it("pads to 4 digits and reads typed refs back", () => {
    expect(taskRef(42)).toBe("d-0042");
    expect(taskRef(12345)).toBe("d-12345");
    for (const s of ["d-0042", "d-42", "D42", " d-0042 "]) expect(parseTaskRef(s)).toBe(42);
    for (const s of ["d-0", "t_AbCd1234", "42", "d-", "d-4x"]) expect(parseTaskRef(s)).toBeNull();
  });
});

describe("findTask", () => {
  const tasks = [{ id: "t_AbCd1234", num: 7 }, { id: "t_EfGh567-", num: 42 }];
  it("finds by id first, then by typed ref", () => {
    expect(findTask(tasks, "t_EfGh567-")?.num).toBe(42);
    expect(findTask(tasks, "d-0007")?.id).toBe("t_AbCd1234");
    expect(findTask(tasks, "d-8")).toBeUndefined();
    expect(findTask(tasks, "t_missing1")).toBeUndefined();
  });
});

describe("splitTaskMentions", () => {
  it("splits out refs and t_ ids, also at the edges and next to punctuation", () => {
    expect(splitTaskMentions("see d-0042, then t_EfGh567-.")).toEqual(["see ", { mention: "d-0042" }, ", then ", { mention: "t_EfGh567-" }, "."]);
    expect(splitTaskMentions("(d-0001)")).toEqual(["(", { mention: "d-0001" }, ")"]);
    expect(splitTaskMentions("task:t_ab_cdEF1")).toEqual(["task:", { mention: "t_ab_cdEF1" }]);
  });
  it("leaves longer words, short numbers, dates and paths alone", () => {
    for (const s of ["id-0042", "d-42", "d-2026-11-23", "t_AbCd1234x", "notes/t_AbCd1234/a.md", "nothing here"]) {
      expect(splitTaskMentions(s)).toEqual([s]);
    }
    expect(splitTaskMentions("")).toEqual([]);
  });
});
