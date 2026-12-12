import type { PullRequestInfo } from "@shared/types";
import { describe, expect, it } from "vitest";
import { jiraKeys, type PrGroup, prGroups, prStacks } from "./model";

const pr = (
  number: number,
  branch: string,
  base: string,
  repo = "acme/website",
  taskIds: string[] = [],
): PullRequestInfo => ({
  repo,
  number,
  title: `PR ${number}`,
  url: `https://github.com/${repo}/pull/${number}`,
  draft: false,
  author: "me",
  branch,
  base,
  updatedAt: "2026-11-22T10:00:00Z",
  review: "pending",
  reviewers: [],
  taskIds,
});

const numbers = (groups: PullRequestInfo[][]) => groups.map((group) => group.map((p) => p.number));

describe("prStacks", () => {
  it("orders a stack bottom first, whatever the input order", () => {
    const groups = prStacks([pr(3, "c", "b"), pr(1, "a", "master"), pr(2, "b", "a")]);
    expect(numbers(groups)).toEqual([[1, 2, 3]]);
  });

  it("walks PRs on the same branch depth first, lower number first", () => {
    const groups = prStacks([pr(5, "d", "a"), pr(1, "a", "master"), pr(4, "e", "b"), pr(2, "b", "a")]);
    expect(numbers(groups)).toEqual([[1, 2, 4, 5]]);
  });

  it("keeps separate stacks apart, ordered by their most recently updated member", () => {
    const groups = prStacks([
      pr(31, "feature/PROJ-12-next", "feature/PROJ-12-login-form"),
      pr(10, "x", "master"),
      pr(30, "feature/PROJ-12-login-form", "master"),
      pr(21, "z", "y"),
      pr(20, "y", "master"),
    ]);
    expect(numbers(groups)).toEqual([[30, 31], [10], [20, 21]]);
  });

  it("joins only within a repo, comparing repos case-insensitively", () => {
    const groups = prStacks([
      pr(2, "b", "a", "Org/One"),
      pr(1, "a", "main", "org/one"),
      pr(7, "b", "a", "org/two"),
    ]);
    expect(numbers(groups)).toEqual([[1, 2], [7]]);
  });

  it("returns a single PR as a group of one", () => {
    expect(numbers(prStacks([pr(1, "a", "master")]))).toEqual([[1]]);
    expect(prStacks([])).toEqual([]);
  });

  it("doesn't hang on a cycle and keeps every PR once", () => {
    const groups = prStacks([pr(2, "b", "a"), pr(1, "a", "b"), pr(3, "c", "c"), pr(4, "d", "master")]);
    expect(numbers(groups)).toEqual([[1, 2], [3], [4]]);
  });
});

describe("prGroups", () => {
  const REPO = "acme/website";
  const onTask = (number: number, taskIds: string[], branch = `b${number}`, base = "master") =>
    pr(number, branch, base, REPO, taskIds);
  const tasks = [
    { id: "t_a", num: 10 },
    { id: "t_b", num: 3 },
    { id: "t_c", num: 7 },
  ];
  const shape = (groups: PrGroup[]) =>
    groups.map((g) => [
      g.taskId,
      g.rows.map((r) => (r.stack ? `${r.pr.number}:${r.stack.i}/${r.stack.n}` : r.pr.number)),
    ]);

  it("groups the PRs by task, ordered by task number, keeping the input's order inside", () => {
    const groups = prGroups(
      [onTask(5, ["t_a"]), onTask(4, ["t_b"]), onTask(3, ["t_a"]), onTask(2, ["t_c"])],
      tasks,
    );
    expect(shape(groups)).toEqual([
      ["t_b", [4]],
      ["t_c", [2]],
      ["t_a", [5, 3]],
    ]);
  });

  it("shows a PR linked to several tasks once, under its oldest task", () => {
    const groups = prGroups([onTask(1, ["t_a", "t_c", "t_b"]), onTask(2, ["t_a"])], tasks);
    expect(shape(groups)).toEqual([
      ["t_b", [1]],
      ["t_a", [2]],
    ]);
  });

  it("keeps a stack whole under its bottom PR's task", () => {
    const groups = prGroups([onTask(2, ["t_b"], "two", "one"), onTask(1, ["t_a"], "one")], tasks);
    expect(shape(groups)).toEqual([["t_a", ["1:1/2", "2:2/2"]]]);
  });

  it("lists a task's stacks first, each whole and in the input's order, then its other PRs", () => {
    const groups = prGroups(
      [
        onTask(9, ["t_a"]),
        onTask(8, ["t_a"], "y2", "y1"),
        onTask(7, ["t_a"], "x2", "x1"),
        onTask(6, ["t_a"]),
        onTask(5, ["t_a"], "x1"),
        onTask(4, ["t_a"], "y1"),
      ],
      tasks,
    );
    expect(shape(groups)).toEqual([["t_a", ["4:1/2", "8:2/2", "5:1/2", "7:2/2", 9, 6]]]);
  });

  it("puts a task without a number after the numbered ones, and PRs with no known task last", () => {
    const groups = prGroups(
      [onTask(4, ["t_gone"]), onTask(3, ["t_old"]), onTask(2, ["t_gone", "t_c"]), onTask(1, [])],
      [...tasks, { id: "t_old", num: 0 }],
    );
    expect(shape(groups)).toEqual([
      ["t_c", [2]],
      ["t_old", [3]],
      [null, [4, 1]],
    ]);
  });

  it("returns no groups for no PRs", () => {
    expect(prGroups([], tasks)).toEqual([]);
  });
});

describe("jiraKeys", () => {
  it("finds every ticket in the title, once each, in order", () => {
    expect(jiraKeys("[PROJ-15] [Web] Save drafts")).toEqual(["PROJ-15"]);
    expect(jiraKeys("[PROJ-2][WEB-10] Fix PROJ-2 again")).toEqual(["PROJ-2", "WEB-10"]);
    expect(jiraKeys("PROJ-7: login, PROJ-8-follow-up")).toEqual(["PROJ-7", "PROJ-8"]);
  });

  it("skips lowercase keys, keys inside words and numbers starting with 0", () => {
    expect(jiraKeys("proj-12 feature/xPROJ-3 PROJ-0 PROJ-12a A-1")).toEqual([]);
    expect(jiraKeys("No ticket here")).toEqual([]);
  });
});
