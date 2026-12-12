import type { ModelOption, Task } from "@shared/types";
import { describe, expect, it } from "vitest";
import {
  ADD_INTEGRATION,
  effortsFor,
  isPolicy,
  lastReviewText,
  modelValues,
  reviewTimes,
  untouchedAddDraft,
  withModel,
} from "./model";

describe("Add an integration", () => {
  // as the server keeps it: title and description trimmed
  const made = (id: string, over: Partial<Task> = {}) =>
    ({
      id,
      status: "draft",
      projectId: "dull",
      routine: null,
      title: ADD_INTEGRATION.title,
      description: ADD_INTEGRATION.description.trim(),
      ...over,
    }) as Task;

  it("opens the draft it made while it is untouched, else makes a new one", () => {
    expect(untouchedAddDraft([made("t-1")], "dull")?.id).toBe("t-1");
    expect(untouchedAddDraft([made("t-1")], null)).toBeNull();
    expect(untouchedAddDraft([made("t-1", { title: "Add an integration for Cursor" })], "dull")).toBeNull();
    expect(untouchedAddDraft([made("t-1", { description: "Which tool: Cursor" })], "dull")).toBeNull();
    expect(
      untouchedAddDraft(
        [made("t-1", { routine: { routineId: "add-integration" } as Task["routine"] })],
        "dull",
      ),
    ).toBeNull();
    expect(untouchedAddDraft([made("t-1", { status: "queued" })], "dull")).toBeNull();
  });
});

const OPTIONS: ModelOption[] = [
  { value: "opus", label: "Opus", description: "", efforts: ["low", "medium", "high", "xhigh", "max"] },
  { value: "sonnet", label: "Sonnet", description: "", efforts: ["low", "medium", "high"] },
  { value: "haiku", label: "Haiku", description: "" },
];

describe("model settings", () => {
  it("keeps the effort only when the new model takes it", () => {
    expect(withModel({ model: "opus", effort: "xhigh" }, "sonnet", OPTIONS)).toEqual({ model: "sonnet" });
    expect(withModel({ model: "opus", effort: "high" }, "sonnet", OPTIONS)).toEqual({
      model: "sonnet",
      effort: "high",
    });
    expect(withModel({ model: "sonnet", effort: "high" }, "haiku", OPTIONS)).toEqual({ model: "haiku" });
  });

  it("knows the policy per role", () => {
    expect(isPolicy("coordinator", { model: "opus", effort: "xhigh" })).toBe(true);
    expect(isPolicy("coordinator", { model: "opus" })).toBe(false);
    expect(isPolicy("research", { model: "sonnet" })).toBe(true);
  });

  it("offers the server's models plus the current one, aliases before the list loads", () => {
    expect(modelValues("claude-opus-5-5", OPTIONS)).toEqual(["claude-opus-5-5", "opus", "sonnet", "haiku"]);
    expect(modelValues("opus", [])).toEqual(["opus", "sonnet", "haiku"]);
    expect(effortsFor("haiku", OPTIONS)).toBeNull();
    expect(effortsFor("haiku", [])).toHaveLength(5);
  });
});

describe("routine review", () => {
  it("offers every hour and keeps a stored time that isn't on the hour", () => {
    expect(reviewTimes("04:00")).toHaveLength(24);
    const odd = reviewTimes("04:30");
    expect(odd).toHaveLength(25);
    expect(odd.slice(4, 7)).toEqual(["04:00", "04:30", "05:00"]);
  });

  it("says when the last review ran", () => {
    const now = new Date(2026, 10, 14, 9, 30);
    expect(lastReviewText(undefined, now)).toBe("Never");
    expect(lastReviewText(new Date(2026, 10, 14, 4, 0).toISOString(), now)).toBe("Today 04:00");
    expect(lastReviewText(new Date(2026, 10, 13, 4, 0).toISOString(), now)).toBe("Yesterday 04:00");
    expect(lastReviewText(new Date(2026, 10, 10, 4, 0).toISOString(), now)).toBe("Tue 04:00");
  });
});
