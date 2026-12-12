import type { BuildBranch, RoutineParam, Task } from "@shared/types";
import { describe, expect, it } from "vitest";
import {
  againCommits,
  buildState,
  buildWhat,
  groupBranches,
  isCommitPicks,
  launcherValues,
  pickedCommits,
  startCopy,
  withPick,
} from "./model";

// local times (the chips and labels are local-time rules)
const NOW = new Date(2026, 10, 18, 14, 38, 20);

const PARAMS: RoutineParam[] = [
  {
    key: "BUILD_TYPE",
    label: "Build type",
    kind: "choice",
    default: "development",
    options: [
      { value: "development", label: "Development" },
      { value: "release", label: "Release" },
    ],
  },
  {
    key: "API",
    label: "API",
    kind: "choice",
    default: "staging",
    options: [
      { value: "staging", label: "Staging" },
      { value: "production", label: "Production" },
    ],
  },
  { key: "BRANCH", label: "Branch", kind: "branch", default: "master" },
  { key: "RUN", label: "Build & Run", kind: "toggle", default: "off" },
];

describe("launcher values", () => {
  it("keeps remembered picks that still fit and takes the defaults for the rest", () => {
    expect(
      launcherValues(PARAMS, {
        API: "production",
        BUILD_TYPE: "debug",
        BRANCH: "rc/1.2",
        RUN: "yes",
        OLD: "x",
      }),
    ).toEqual({ BUILD_TYPE: "development", API: "production", BRANCH: "rc/1.2", RUN: "off" });
    expect(launcherValues(PARAMS, { BRANCH: "fix/" }).BRANCH).toBe("fix/");
    expect(launcherValues(PARAMS, undefined)).toEqual({
      BUILD_TYPE: "development",
      API: "staging",
      BRANCH: "master",
      RUN: "off",
    });
  });

  it("says what a build is: choice labels, branch, toggles that are on", () => {
    expect(
      buildWhat(PARAMS, { BUILD_TYPE: "release", API: "production", BRANCH: "rc/1.2", RUN: "on" }),
    ).toEqual({
      choices: "Release · Production",
      branch: "rc/1.2",
      commit: null,
      toggles: ["Build & Run"],
    });
    expect(buildWhat(PARAMS, { BRANCH: "master" }, { BRANCH: "abc1234def".padEnd(40, "0") }).commit).toBe(
      "abc1234",
    );
  });
});

describe("which commit", () => {
  const sha = "abc1234".padEnd(40, "c");

  it("builds a pick only while its branch is still the one it was picked on", () => {
    const picks = withPick({}, "BRANCH", { branch: "master", sha });
    expect(pickedCommits(PARAMS, { BRANCH: "master" }, picks)).toEqual({ BRANCH: sha });
    expect(pickedCommits(PARAMS, { BRANCH: "rc/1.2" }, picks)).toEqual({});
    expect(pickedCommits(PARAMS, { API: "staging" }, { API: { branch: "staging", sha } })).toEqual({});
    expect(withPick(picks, "BRANCH", null)).toEqual({});
  });

  it("remembers only well-formed picks", () => {
    expect(isCommitPicks({ BRANCH: { branch: "master", sha } })).toBe(true);
    expect(isCommitPicks({ BRANCH: { branch: "master", sha: "HEAD~1" } })).toBe(false);
    expect(isCommitPicks(["BRANCH"])).toBe(false);
  });

  it("Build again picks the commits the build was built at, on its branches", () => {
    const task = { params: { BRANCH: "rc/1.2" }, pinnedCommits: { BRANCH: sha, API: sha } };
    expect(againCommits({ params: PARAMS }, task)).toEqual({ BRANCH: { branch: "rc/1.2", sha } });
    expect(againCommits({ params: PARAMS }, { params: { BRANCH: "master" } })).toEqual({});
  });
});

describe("summary and button", () => {
  it("follows the start choice", () => {
    expect(startCopy({ when: "now", readyAt: new Date(2026, 10, 18, 15, 12) }, NOW)).toEqual({
      start: "starting now",
      ready: "15:12",
      button: "Start build",
    });
    expect(startCopy({ when: "now", readyAt: null }, NOW).ready).toBeNull();
    expect(startCopy({ when: "after", afterTitle: "Login fixes" }, NOW)).toEqual({
      start: 'starting after "Login fixes"',
      ready: null,
      button: "Start after that task",
    });
    expect(startCopy({ when: "at", at: new Date(2026, 10, 18, 22, 0) }, NOW)).toEqual({
      start: "starting tonight 22:00",
      ready: null,
      button: "Schedule for tonight 22:00",
    });
  });
});

describe("branch groups", () => {
  const b = (name: string, at: string): BuildBranch => ({ name, sha: "abc1234", subject: "s", at });
  const list = [
    b("dark-mode", "2026-10-28T10:00:00Z"),
    b("rc/1.1", "2026-11-11T10:00:00Z"),
    b("master", "2026-11-18T12:00:00Z"),
    b("rc/1.2", "2026-11-11T12:00:00Z"),
    b("fix/login-timeout", "2026-11-05T10:00:00Z"),
  ];
  const names = (groups: ReturnType<typeof groupBranches>) =>
    groups.map((g) => [g.id, g.branches.map((x) => x.name)]);

  it("puts the default branch under Main, rc/* under Releases, the rest under Others, newest first", () => {
    expect(names(groupBranches(list, "master"))).toEqual([
      ["main", ["master"]],
      ["releases", ["rc/1.2", "rc/1.1"]],
      ["others", ["fix/login-timeout", "dark-mode"]],
    ]);
  });

  it("filters by name and leaves empty groups out", () => {
    expect(names(groupBranches(list, "master", " RC/1."))).toEqual([["releases", ["rc/1.2", "rc/1.1"]]]);
  });
});

describe("build rows", () => {
  const t = (over: Partial<Task>) =>
    ({ status: "queued", startAt: null, startAfter: null, steps: [], ...over }) as Task;

  it("tells waiting builds apart", () => {
    expect(buildState(t({ startAfter: "t1" }))).toBe("after");
    expect(buildState(t({ startAt: "2026-11-18T20:00:00Z" }))).toBe("scheduled");
    expect(buildState(t({}))).toBe("queued");
  });

  it("calls a build stopped before any step ran cancelled", () => {
    expect(buildState(t({ status: "stopped" }))).toBe("cancelled");
    expect(
      buildState(
        t({
          status: "stopped",
          steps: [{ stepId: "s1", status: "done", startedAt: "2026-11-18T12:00:00Z" }],
        }),
      ),
    ).toBe("stopped");
    expect(buildState(t({ status: "running" }))).toBe("building");
    expect(buildState(t({ status: "review" }))).toBe("ready");
    expect(buildState(t({ status: "failed" }))).toBe("failed");
  });
});
