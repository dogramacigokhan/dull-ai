// Project names (shared/projects.ts, owner 2026-11-21): the "<project name>: " title prefix a task gets when it starts,
// and project lookups by id or name when two projects share a name ("App" in Unity and in React Native).
import { describe, expect, it } from "vitest";
import { afterProjectPrefix, findProject, withProjectPrefix } from "../../shared/projects.ts";
import { loadSettings } from "../src/store.ts";

describe("task title prefix", () => {
  it("adds the project's name once; a title that already carries it stays", () => {
    expect(withProjectPrefix("Fix the login", "App")).toBe("App: Fix the login");
    expect(withProjectPrefix("App: Fix the login", "App")).toBe("App: Fix the login");
    expect(withProjectPrefix("App Fix", "App")).toBe("App: App Fix");
  });
  it("splits the rest off only after the exact prefix", () => {
    expect(afterProjectPrefix("App: Fix the login", "App")).toBe("Fix the login");
    expect(afterProjectPrefix("Fix the login", "App")).toBeNull();
    expect(afterProjectPrefix("app: Fix", "App")).toBeNull();
  });
});

describe("findProject", () => {
  const projects = [
    { id: "app", name: "App" },
    { id: "app-mB_T", name: "App" },
    { id: "backend", name: "Backend" },
  ];
  it("finds by exact id first, then by a unique name (any case)", () => {
    expect(findProject(projects, " app-mB_T ")?.id).toBe("app-mB_T");
    expect(findProject(projects, "app")?.id).toBe("app");
    expect(findProject(projects, "BACKEND")?.id).toBe("backend");
    expect(findProject(projects, "nope")).toBeNull();
  });
  it("refuses a name several projects share", () => {
    expect(() => findProject(projects, "App")).toThrow("Several projects are named App: use the id (app, app-mB_T).");
  });
});

describe("default permission mode", () => {
  it("is Auto on a fresh install; a saved choice stays", () => {
    expect(loadSettings({}).defaultPermissionMode).toBe("auto");
    expect(loadSettings({ defaultPermissionMode: "default" }).defaultPermissionMode).toBe("default");
    expect(loadSettings({ defaultPermissionMode: "plan" }).defaultPermissionMode).toBe("plan");
  });
});
