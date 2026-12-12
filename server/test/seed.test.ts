// Dull itself is a built-in project (owner, 2026-11-13): withSelfProject adds it on boot when no project has the repo's folder.
import { describe, expect, it } from "vitest";
import type { Project, Routine } from "../../shared/types.ts";
import { SELF_ROOT, holdsSelf, isSelfProject, projectOut, seedProjects, seedRoutines, withSeeds, withSelfProject } from "../src/seed.ts";

const ROOT = "D:/Projects/Dull";
const project = (id: string, path: string): Project => ({ id, name: id, path, kind: "web", description: "", exclusive: false, createdAt: "2026-11-13T14:00:00.000Z" });

describe("withSelfProject", () => {
  it("adds Dull when no project has the repo's folder, leaving the others untouched", () => {
    const others = [project("mygame", "D:/Projects/MyGame"), project("myapp", "D:/Projects/MyApp")];
    const copy = structuredClone(others);
    const out = withSelfProject(others, ROOT);
    expect(out).toHaveLength(3);
    expect(out.slice(0, 2)).toEqual(copy);
    expect(others).toEqual(copy);
    expect(out[2]).toMatchObject({ id: "dull", name: "Dull", path: ROOT, kind: "web", exclusive: false });
  });

  it("adds nothing when a project already has that folder (case and slashes ignored)", () => {
    for (const path of ["d:/projects/dull", "D:\\Projects\\Dull"]) {
      const list = [project("mine", path)];
      expect(withSelfProject(list, ROOT)).toBe(list);
    }
  });

  it("suffixes the id when 'dull' is taken by another folder", () => {
    const out = withSelfProject([project("dull", "D:/Projects/Other")], ROOT);
    expect(out).toHaveLength(2);
    expect(out[1]!.id).toMatch(/^dull-.{4}$/);
  });

  it("isSelfProject matches this repo's folder only", () => {
    expect(isSelfProject(project("x", SELF_ROOT.toUpperCase()))).toBe(true);
    expect(isSelfProject(project("x", "D:/Projects/MyGame"))).toBe(false);
  });

  it("projectOut marks the Dull project self (a copy), and leaves the others as they are", () => {
    const self = project("dull", SELF_ROOT);
    expect(projectOut(self)).toEqual({ ...self, self: true });
    expect(self).not.toHaveProperty("self");
    const other = project("x", "D:/Projects/MyGame");
    expect(projectOut(other)).toBe(other);
  });
});

describe("a fresh install (owner, 2026-11-20)", () => {
  it("gets only the Dull project and the untagged starter routines", () => {
    const projects = seedProjects();
    expect(projects).toHaveLength(1);
    expect(projects[0]).toMatchObject({ id: "dull", name: "Dull", path: SELF_ROOT });
    expect(isSelfProject(projects[0]!)).toBe(true);
    const routines = withSeeds([]);
    expect(routines.map((r) => r.id)).toEqual(seedRoutines().map((r) => r.id));
    expect(routines.every((r) => r.tags.length === 0 && r.version === 1)).toBe(true);
  });
});

describe("holdsSelf", () => {
  it("is true for the repo or a parent folder, false for siblings and children", () => {
    expect(holdsSelf("D:/Projects/Dull", ROOT)).toBe(true);
    expect(holdsSelf("d:\\projects\\", ROOT)).toBe(true);
    expect(holdsSelf("D:/", ROOT)).toBe(true);
    expect(holdsSelf("D:/Projects/DullOld", ROOT)).toBe(false);
    expect(holdsSelf("D:/Projects/Dull/web", ROOT)).toBe(false);
    expect(holdsSelf("", ROOT)).toBe(false);
  });
});

describe("withSeeds: routine groups (owner, 2026-11-18)", () => {
  const saved = (id: string, category: unknown): Routine => ({ ...seedRoutines()[0]!, id, name: id, category: category as Routine["category"] });
  const groups = (list: Routine[]) => Object.fromEntries(withSeeds(list).map((r) => [r.id, r.category]));

  it("moves legacy groups: a seeded id to the seed's group, the owner's own by the legacy map", () => {
    const g = groups([
      saved("spike", "mock"), saved("store-release", "big-feature"), saved("ui-mock", "mock"),
      saved("my-big", "big-feature"), saved("my-small", "small-fix"), saved("my-mock", "mock"), saved("my-odd", "weird"),
    ]);
    expect(g).toMatchObject({
      spike: "research", "store-release": "release", "ui-mock": "design",
      "my-big": "feature", "my-small": "quick", "my-mock": "design", "my-odd": "quick",
    });
  });

  it("fills a missing group (seed's, investigate -> research, else quick) and keeps a current one", () => {
    const g = groups([saved("bug-fix", undefined), saved("investigate", undefined), saved("mine", undefined), saved("spike", "content")]);
    expect(g).toMatchObject({ "bug-fix": "quick", investigate: "research", mine: "quick", spike: "content" });
  });

  it("seeds every group but content", () => {
    expect(new Set(seedRoutines().map((r) => r.category))).toEqual(new Set(["quick", "feature", "design", "research", "release"]));
  });
});
