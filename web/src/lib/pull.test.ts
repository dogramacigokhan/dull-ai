import type { Project } from "@shared/types";
import { describe, expect, it } from "vitest";
import { projectPullLine, pullLine } from "./pull";

const NOW = new Date("2026-11-22T12:00:00.000Z");
const at = "2026-11-22T11:57:00.000Z";
const project = (over: Partial<Project> = {}): Project => ({
  id: "p1",
  name: "Game",
  path: "/Users/me/Projects/Game",
  kind: "other",
  description: "",
  exclusive: false,
  createdAt: at,
  ...over,
});

describe("pullLine", () => {
  it("reads Dull's line by default and a project's without origin/main", () => {
    expect(pullLine(undefined, true, NOW).text).toBe("Checks origin/main every hour");
    expect(pullLine(undefined, true, NOW, "project").text).toBe("Off");
    expect(pullLine({ every: "12h" }, true, NOW, "project").text).toBe(
      "Checks for new commits every 12 hours",
    );
    expect(pullLine({ every: "never" }, true, NOW).text).toBe("Off");
  });

  it("shows the last check with its tone", () => {
    const last = { at, kind: "failed" as const, text: "Couldn't fetch: offline" };
    expect(pullLine({ every: "daily", last }, true, NOW, "project")).toEqual({
      text: "Couldn't fetch: offline · 3m ago",
      tone: "red",
    });
  });
});

describe("projectPullLine", () => {
  it("is null while off or with no folder on this PC", () => {
    expect(projectPullLine(project(), undefined, true, NOW)).toBeNull();
    expect(
      projectPullLine(project({ path: "", autoPull: { every: "2h" } }), undefined, true, NOW),
    ).toBeNull();
  });

  it("reads Dull's from the settings, hourly when an older server sends none", () => {
    const dull = project({ self: true });
    expect(projectPullLine(dull, undefined, true, NOW)?.text).toBe("Pulls every hour");
    expect(projectPullLine(dull, { every: "never" }, true, NOW)).toBeNull();
  });

  it("joins the interval and the last status", () => {
    const last = { at, kind: "handed-over" as const, text: "main can't fast-forward to origin/main" };
    expect(projectPullLine(project({ autoPull: { every: "12h", last } }), undefined, true, NOW)).toEqual({
      text: "Pulls every 12 hours · main can't fast-forward to origin/main · 3m ago",
      tone: "amber",
    });
    expect(projectPullLine(project({ autoPull: { every: "12h", last } }), undefined, false, NOW)?.text).toBe(
      "Pulls every 12 hours · Paused: started without bun start",
    );
  });
});
