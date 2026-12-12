import { describe, expect, it } from "vitest";
import { loginPath, safeNext, taskPanelTarget } from "./nav";

describe("safeNext", () => {
  it("keeps a path on this site", () => {
    expect(safeNext("/tasks/t_1?x=1")).toBe("/tasks/t_1?x=1");
    expect(safeNext("/")).toBe("/");
  });
  it("falls back to / for anything else", () => {
    for (const next of [null, "", "tasks", "//evil.example", "/\\evil.example", "https://evil.example/"])
      expect(safeNext(next)).toBe("/");
  });
});

describe("loginPath", () => {
  it("comes back to the page it left", () => {
    expect(loginPath("/", "")).toBe("/login");
    expect(loginPath("/tasks/t_1", "?task=a")).toBe(`/login?next=${encodeURIComponent("/tasks/t_1?task=a")}`);
    expect(safeNext(new URLSearchParams(loginPath("/messages/x", "").split("?")[1]).get("next"))).toBe(
      "/messages/x",
    );
  });
});

describe("taskPanelTarget", () => {
  it("opens the panel on this page and keeps its other params", () => {
    expect(taskPanelTarget("/messages/a", "", "t_1")).toEqual({
      pathname: "/messages/a",
      search: "?task=t_1",
    });
    expect(taskPanelTarget("/projects", "?edit=p1&task=t_0", "t_1")).toEqual({
      pathname: "/projects",
      search: "?edit=p1&task=t_1",
    });
  });
  it("leaves /new alone (its ?task is the draft it edits)", () => {
    expect(taskPanelTarget("/new", "?task=t_draft", "t_1")).toEqual({
      pathname: "/tasks",
      search: "?task=t_1",
    });
  });
});
