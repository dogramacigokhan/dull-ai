// Builds (builds.ts, shared/params.ts, queue.ts schedule blockers, routines.ts build validation): params and their env, the
// task title, script result lines, scheduling checks and blockers, the usual duration, and which routines may be builds.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { Project, RoutineParam, Task, TaskStatus } from "../../shared/types.ts";
import { buildTitle, isSafeBranch, isScriptOnly, scriptOnlyText, usualBuildMs } from "../../shared/params.ts";
import { buildFailure, commitPicks, normalizeParams, paramEnv, paramValues, parseStartAt, pinKeys, scanOutput, startAfterError } from "../src/builds.ts";
import { afterBroken, blockerFor, queuedDetail } from "../src/queue.ts";
import { db } from "../src/store.ts";
import { createRoutine, updateRoutine } from "../src/routines.ts";
import { parseCommitLog, parseRemoteRefs } from "../src/buildStart.ts";
import { LOCAL_NAME } from "../src/util.ts";

const PARAMS: RoutineParam[] = [
  { key: "BUILD", label: "Build type", kind: "choice", options: [{ value: "development", label: "Development" }, { value: "release", label: "Release" }], default: "development" },
  { key: "API", label: "API", kind: "choice", options: [{ value: "staging", label: "Staging" }, { value: "production", label: "Production" }], default: "staging" },
  { key: "BRANCH", label: "Branch", kind: "branch", default: "master" },
  { key: "RUN", label: "Build & Run", kind: "toggle", default: "off" },
];
const AT = "2026-11-18T12:00:00.000Z";
const NOW = Date.parse(AT);
const task = (id: string, status: TaskStatus, extra: Partial<Task> = {}): Task => ({
  id, num: 1, title: `Task ${id}`, description: "", projectId: "p", folder: null, routine: null, status, permissionMode: "default", model: null, effort: null,
  sessionId: null, steps: [], reports: [], etaAt: null, pending: [], suggestions: [], routineSuggestion: null, optimization: null,
  lastText: "", error: null, costUsd: 0, turns: 0, queuedMessages: [], createdAt: AT, updatedAt: AT, startedAt: null, finishedAt: null, ...extra,
});
const project: Project = { id: "p", name: "P", path: "D:/P", kind: "unity", description: "", exclusive: true, createdAt: AT };

describe("normalizeParams", () => {
  it("fills defaults, upper-cases keys, keeps hints", () => {
    const out = normalizeParams([
      { key: "build", label: "Build type", kind: "choice", options: [{ value: "development", label: "Development", hint: "Dev menu" }, { value: "release" }] },
      { key: "RUN", label: "Build & Run", kind: "toggle" },
      { key: "BRANCH", label: "Branch", kind: "branch", default: "rc/1.2" },
    ]);
    expect(out[0]).toEqual({ key: "BUILD", label: "Build type", kind: "choice", options: [{ value: "development", label: "Development", hint: "Dev menu" }, { value: "release", label: "release" }], default: "development" });
    expect(out[1]).toEqual({ key: "RUN", label: "Build & Run", kind: "toggle", default: "off" });
    expect(out[2]!.default).toBe("rc/1.2");
    expect(normalizeParams(undefined)).toEqual([]);
  });
  it("refuses bad keys, duplicates, short choices, unknown defaults, unsafe branches, more than 6", () => {
    const opts = [{ value: "a" }, { value: "b" }];
    expect(() => normalizeParams([{ key: "BUILD2", label: "x", kind: "toggle" }])).toThrow(/capital letters/);
    expect(() => normalizeParams([{ key: "A", label: "x", kind: "toggle" }, { key: "a", label: "y", kind: "toggle" }])).toThrow(/twice/);
    expect(() => normalizeParams([{ key: "A", label: "x", kind: "choice", options: [{ value: "a" }] }])).toThrow(/2 to 8/);
    expect(() => normalizeParams([{ key: "A", label: "x", kind: "choice", options: opts, default: "c" }])).toThrow(/isn't one of/);
    expect(() => normalizeParams([{ key: "A", label: "x", kind: "branch", default: "-x" }])).toThrow(/branch name/);
    expect(() => normalizeParams([{ key: "A", label: "", kind: "toggle" }])).toThrow(/label/);
    expect(() => normalizeParams([{ key: "A", label: "x", kind: "text" as never }])).toThrow(/kind/);
    expect(() => normalizeParams(Array.from({ length: 7 }, (_, i) => ({ key: `K${"ABCDEFG"[i]}`, label: "x", kind: "toggle" })))).toThrow(/at most 6/);
  });
  it("refuses <branch key>_COMMIT, in either order (that env is the branch's pinned commit)", () => {
    const branch = { key: "BRANCH", label: "Branch", kind: "branch", default: "master" };
    const commit = { key: "branch_commit", label: "Commit", kind: "toggle" };
    expect(() => normalizeParams([branch, commit])).toThrow(/Param BRANCH_COMMIT: scripts get DULL_PARAM_BRANCH_COMMIT/);
    expect(() => normalizeParams([commit, branch])).toThrow(/Param BRANCH_COMMIT/);
    expect(normalizeParams([{ ...branch, kind: "toggle", default: "off" }, commit])).toHaveLength(2);
  });
});

describe("paramValues + paramEnv", () => {
  it("defaults first, then the given values (choices by value or label, any case; toggles from booleans)", () => {
    expect(paramValues(PARAMS, undefined)).toEqual({ BUILD: "development", API: "staging", BRANCH: "master", RUN: "off" });
    expect(paramValues(PARAMS, { build: "Release", API: "PRODUCTION", BRANCH: "rc/1.2", RUN: true }))
      .toEqual({ BUILD: "release", API: "production", BRANCH: "rc/1.2", RUN: "on" });
    expect(paramValues(PARAMS, { BRANCH: "" }).BRANCH).toBe("master");
  });
  it("refuses unknown keys, other choices and branches git can't take safely", () => {
    expect(() => paramValues(PARAMS, { FLAVOR: "x" })).toThrow(/Unknown param/);
    expect(() => paramValues(PARAMS, { BUILD: "debug" })).toThrow(/one of: development, release/);
    expect(() => paramValues(PARAMS, { BRANCH: "master; rm -rf /" })).toThrow(/branch name/);
    expect(() => paramValues(PARAMS, { RUN: "maybe" })).toThrow(/"on" or "off"/);
  });
  it("env: DULL_PARAM_<KEY> only, for valid keys", () => {
    expect(paramEnv({ BUILD: "release", RUN: "on", bad1: "x" })).toEqual({ DULL_PARAM_BUILD: "release", DULL_PARAM_RUN: "on" });
    expect(paramEnv(undefined)).toEqual({});
  });
  it("env: DULL_PARAM_<KEY>_COMMIT for each pinned commit (full shas only)", () => {
    const sha = "abc1234".padEnd(40, "0");
    expect(paramEnv({ BRANCH: "master" }, { BRANCH: sha, OTHER: "abc1234", bad1: sha }))
      .toEqual({ DULL_PARAM_BRANCH: "master", DULL_PARAM_BRANCH_COMMIT: sha });
  });
  it("pinKeys: branch params only (any case, once each)", () => {
    expect(pinKeys(PARAMS, undefined)).toEqual([]);
    expect(pinKeys(PARAMS, ["branch", "BRANCH"])).toEqual(["BRANCH"]);
    expect(() => pinKeys(PARAMS, ["BUILD"])).toThrow(/"BUILD" isn't a branch param \(branch params: BRANCH\)/);
    expect(() => pinKeys(PARAMS.filter((p) => p.kind !== "branch"), ["BRANCH"])).toThrow(/this routine has none/);
    expect(() => pinKeys(PARAMS, true)).toThrow(/pin is a list/);
  });
  it("commitPicks: branch params only, 7-64 hex (lower-cased)", () => {
    expect(commitPicks(PARAMS, undefined)).toEqual({});
    expect(commitPicks(PARAMS, { branch: " ABC1234 " })).toEqual({ BRANCH: "abc1234" });
    expect(() => commitPicks(PARAMS, { BUILD: "abc1234" })).toThrow(/commits: "BUILD" isn't a branch param/);
    for (const bad of ["3f2a1b", "3f2a1bz", "HEAD~1", 7, "a".repeat(65)])
      expect(() => commitPicks(PARAMS, { BRANCH: bad })).toThrow(/isn't a commit sha/);
    expect(() => commitPicks(PARAMS, ["BRANCH"])).toThrow(/commits is branch param key/);
  });
});

describe("isSafeBranch", () => {
  it("plain ref names only", () => {
    for (const ok of ["master", "rc/1.2", "fix/v2-report_totals", "a.b"]) expect(isSafeBranch(ok)).toBe(true);
    for (const bad of ["", "-x", "/x", "x/", "a..b", "a//b", "x.lock", "x.", ".x", "a/.b", "a b", "a;b", "$(x)", "a@{1}", "x".repeat(201)])
      expect(isSafeBranch(bad)).toBe(false);
  });
});

describe("buildTitle", () => {
  it("routine · choice labels · branch, plus a toggle's label when it is on", () => {
    const v = { BUILD: "release", API: "production", BRANCH: "rc/1.2", RUN: "off" };
    expect(buildTitle("iOS build", PARAMS, v)).toBe("iOS build · Release · Production · rc/1.2");
    expect(buildTitle("iOS build", PARAMS, { ...v, RUN: "on" })).toBe("iOS build · Release · Production · rc/1.2 · Build & Run");
    expect(buildTitle("Plain", [], {})).toBe("Plain");
  });
});

describe("isScriptOnly", () => {
  it("a build no agent touched; a session or a turn makes it a coordinator task; other tasks never", () => {
    const build = { by: "owner" as const };
    expect(isScriptOnly(task("a", "running", { build }))).toBe(true);
    expect(isScriptOnly(task("b", "failed", { build }))).toBe(true);
    expect(isScriptOnly(task("c", "running", { build, sessionId: "s1" }))).toBe(false);
    expect(isScriptOnly(task("d", "review", { build, turns: 3 }))).toBe(false); // after a context reset: sessionId null again
    expect(isScriptOnly(task("e", "running"))).toBe(false);
    expect(scriptOnlyText("Mac")).toBe("Scripts on Mac · no agent");
    expect(scriptOnlyText("Mac", true)).toBe("Scripts on Mac · no agent · 0 tokens");
  });
});

describe("scanOutput", () => {
  it("the last result lines win; only http(s) urls; colour codes and CR redraws dropped", () => {
    const out = scanOutput([
      "DULL_SUMMARY=first", "\x1b[32mDULL_SUMMARY=MyGame 1.2.3 (1001) · Release\x1b[0m",
      "DULL_URL=https://lab.local/builds/1", "DULL_URL=javascript:alert(1)", "DULL_COMMIT=1234ABCDEF", "DULL_COMMIT=xyz",
      "progress 10%\rprogress 100%",
    ].join("\r\n"));
    expect(out).toEqual({ summary: "MyGame 1.2.3 (1001) · Release", url: "https://lab.local/builds/1", commit: "1234abcdef", line: "progress 100%" });
    expect(scanOutput("DULL_COMMIT=abc12").commit).toBeUndefined(); // too short
    expect(scanOutput(`DULL_SUMMARY=${"x".repeat(400)}`).summary).toHaveLength(300);
  });
  it("the failure line: the last one naming an error (\"0 errors\" left out), else the last line", () => {
    const log = ["Compiling", "Assets/Foo.cs(41,17): error CS0103: The name 'value' does not exist", "Build: 0 errors", "Exit 1"].join("\n");
    expect(scanOutput(log).line).toBe("Assets/Foo.cs(41,17): error CS0103: The name 'value' does not exist");
    expect(scanOutput("a\nb\n\n").line).toBe("b");
    expect(scanOutput("").line).toBeUndefined();
  });
  it("buildFailure: what + outcome, the line on its own line", () => {
    expect(buildFailure("Unity build", "failed · exit 1 · 9m 3s", "error CS0103")).toBe("Unity build: failed · exit 1 · 9m 3s\nerror CS0103");
    expect(buildFailure("Before the build", "timed out after 2m 0s")).toBe("Before the build: timed out after 2m 0s");
  });
});

describe("scheduling", () => {
  it("parseStartAt: future ISO or HH:MM (the next one), at most 14 days ahead", () => {
    expect(parseStartAt(null, NOW)).toBeNull();
    expect(parseStartAt("2026-11-18T22:00:00.000Z", NOW)).toBe("2026-11-18T22:00:00.000Z");
    expect(() => parseStartAt("2026-11-18T11:00:00.000Z", NOW)).toThrow(/past/);
    expect(() => parseStartAt("2026-12-03T12:00:01.000Z", NOW)).toThrow(/14 days/);
    expect(() => parseStartAt("tonight", NOW)).toThrow(/isn't a time/);
    const hm = new Date(parseStartAt("07:00", NOW)!);
    expect([hm.getHours(), hm.getMinutes()]).toEqual([7, 0]);
    expect(hm.getTime()).toBeGreaterThan(NOW);
    expect(hm.getTime() - NOW).toBeLessThanOrEqual(86_400_000);
  });
  it("startAfterError: an existing, started, unfinished task, not itself, no loop", () => {
    const tasks = [task("a", "running"), task("d", "draft"), task("f", "failed"), task("r", "review"), task("w", "queued", { startAfter: "me" })];
    expect(startAfterError("a", tasks, "me")).toBeNull();
    expect(startAfterError("x", tasks)).toMatch(/No task/);
    expect(startAfterError("a", tasks, "a")).toMatch(/itself/);
    expect(startAfterError("d", tasks)).toMatch(/hasn't started/);
    expect(startAfterError("f", tasks)).toMatch(/already failed/);
    expect(startAfterError("r", tasks)).toMatch(/ready for review/);
    expect(startAfterError("w", tasks, "me")).toMatch(/loop/);
  });
  it("blockers: a future startAt, then a startAfter task that isn't done or ready for review, before the project", () => {
    const busy = task("u", "running");
    const timed = task("t", "queued", { startAt: "2026-11-18T22:00:00.000Z" });
    expect(blockerFor(timed, [timed, busy], [project], 0, "start", false, undefined, NOW)).toEqual({ kind: "time", at: timed.startAt });
    expect(blockerFor(timed, [timed, busy], [project], 0, "start", false, undefined, Date.parse("2026-11-18T22:00:00.000Z"))?.kind).toBe("project");
    const after = task("b", "queued", { startAfter: "a" });
    for (const s of ["running", "waiting", "paused", "queued"] as TaskStatus[])
      expect(blockerFor(after, [after, task("a", s)], [project], 0, "start", false, undefined, NOW)?.kind).toBe("after");
    for (const s of ["done", "review"] as TaskStatus[]) expect(blockerFor(after, [after, task("a", s)], [project], 0, "start", false, undefined, NOW)).toBeNull();
    expect(blockerFor({ ...after, startedAt: AT }, [after, task("a", "running")], [{ ...project, exclusive: false }], 0, "message", false, undefined, NOW)).toBeNull(); // started: no schedule
  });
  it("afterBroken: failed, stopped (or back to draft) and deleted", () => {
    expect(afterBroken(task("a", "failed"))).toBe("failed");
    expect(afterBroken(task("a", "stopped"))).toBe("was stopped");
    expect(afterBroken(task("a", "draft"))).toBe("was stopped");
    expect(afterBroken(undefined)).toBe("was deleted");
    for (const s of ["running", "queued", "paused", "done", "review"] as TaskStatus[]) expect(afterBroken(task("a", s))).toBeNull();
  });
  it("queuedDetail lines", () => {
    const at = new Date(NOW);
    at.setHours(22, 0, 0, 0);
    expect(queuedDetail({ kind: "time", at: at.toISOString() }, "P", at.getTime() - 3_600_000)).toBe("Starts at 22:00.");
    expect(queuedDetail({ kind: "time", at: at.toISOString() }, "P", at.getTime() - 86_400_000)).toBe("Starts tomorrow at 22:00.");
    expect(queuedDetail({ kind: "after", task: task("a", "running", { title: "Login fixes" }) }, "P")).toBe('Starts when "Login fixes" is done or ready for review.');
  });
});

describe("usualBuildMs", () => {
  const run = (minutes: number, build: string, extra: Partial<Task> = {}) => task(`t${Math.random()}`, "done", {
    routine: { routineId: "ios", name: "", whenToUse: "", steps: [], guidelines: "", baseVersion: 1, modified: false, custom: false },
    params: { BUILD: build }, startedAt: "2026-11-17T10:00:00.000Z", finishedAt: new Date(Date.parse("2026-11-17T10:00:00.000Z") + minutes * 60_000).toISOString(), ...extra,
  });
  const routine = { id: "ios", params: PARAMS };
  it("median of the last done runs with the same first choice, no agent touched", () => {
    const tasks = [run(30, "development"), run(34, "development"), run(40, "development"), run(41, "release"), run(90, "development", { turns: 2 }), run(5, "development", { status: "failed" })];
    expect(usualBuildMs(tasks, routine, { BUILD: "development" })).toBe(34 * 60_000);
    expect(usualBuildMs(tasks, routine, { BUILD: "release" })).toBe(41 * 60_000);
    expect(usualBuildMs(tasks, routine)).toBe(34 * 60_000); // the default's
    expect(usualBuildMs([], routine)).toBeNull();
  });
});

describe("parseRemoteRefs", () => {
  it("origin's branches without HEAD, in order", () => {
    const out = ["refs/remotes/origin/HEAD\0aaa\0a1\0\0", "refs/remotes/origin/master\0bbbb\0b1\x002026-11-18T10:00:00Z\0Fix typo", "refs/remotes/origin/rc/1.2\0cccc\0c1\x002026-11-11T10:00:00Z\0Release"].join("\n");
    expect(parseRemoteRefs(out).map(({ name, sha, subject }) => [name, sha, subject])).toEqual([["master", "b1", "Fix typo"], ["rc/1.2", "c1", "Release"]]);
  });
});

describe("parseCommitLog", () => {
  it("full shas in order, the subject whole; other lines skipped", () => {
    const a = "A".repeat(40), b = "b".repeat(40);
    const out = [`${a}\x002026-11-18T10:00:00Z\0Ada\0Fix typo`, "gpg: Good signature", `${b}\x002026-11-17T09:00:00Z\0CI\0Merge a\0b`, ""].join("\n");
    expect(parseCommitLog(out)).toEqual([
      { sha: "a".repeat(40), at: "2026-11-18T10:00:00Z", author: "Ada", subject: "Fix typo" },
      { sha: b, at: "2026-11-17T09:00:00Z", author: "CI", subject: "Merge a\0b" },
    ]);
  });
});

describe("build routines (routines.ts)", () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "dull-build-")).replace(/\\/g, "/");
  db.projects.push({ ...project, id: "p_build", name: "Game", path: folder, machinePaths: { m_mac: "/Users/me/Game" } }, { ...project, id: "p_mac", name: "MacOnly", path: "", machinePaths: { m_mac: "/Users/me/M" } });
  const script = (title: string) => ({ id: "", title, detail: "", script: { run: "echo hi" } });
  it("saves params and build (not versioned), every step a script", () => {
    const r = createRoutine({ name: "iOS build", steps: [script("Branch"), script("Build")], params: PARAMS, build: { projectId: "p_build", machineId: "m_mac" } });
    expect(r.build).toEqual({ projectId: "p_build", machineId: "m_mac" });
    expect(r.params?.map((p) => p.key)).toEqual(["BUILD", "API", "BRANCH", "RUN"]);
    const u = updateRoutine(r.id, { params: [], build: { projectId: "p_build", machineId: "local", before: { run: "node ensure-lab.mjs", cwd: "../lab" } } });
    expect(u.version).toBe(1);
    expect(u.params).toBeUndefined();
    expect(u.build).toEqual({ projectId: "p_build", machineId: null, before: { run: "node ensure-lab.mjs" } }); // a cwd leaving the folder is dropped
    expect(updateRoutine(r.id, { build: null }).build).toBeUndefined();
  });
  it("refuses agent steps (also nested ones), an unknown project, no folder there, a before-script without a folder on this PC", () => {
    const build = { projectId: "p_build", machineId: "m_mac" };
    expect(() => createRoutine({ name: "x", steps: [script("A"), { id: "", title: "Think", detail: "" }], build })).toThrow(/isn't a script step/);
    const child = createRoutine({ name: "child", steps: [{ id: "", title: "Agent", detail: "" }] });
    expect(() => createRoutine({ name: "x", steps: [{ id: "", title: "Nested", detail: "", use: { routineId: child.id } }], build })).toThrow(/1.1 "Agent" isn't a script step/);
    expect(() => createRoutine({ name: "x", steps: [script("A")], build: { projectId: "nope", machineId: null } })).toThrow(/existing project/);
    expect(() => createRoutine({ name: "x", steps: [script("A")], build: { projectId: "p_mac", machineId: null } })).toThrow(`no folder on ${LOCAL_NAME}`);
    expect(() => createRoutine({ name: "x", steps: [script("A")], build: { projectId: "p_mac", machineId: "m_mac", before: { run: "x" } } })).toThrow(/no folder here/);
    expect(() => createRoutine({ name: "x", steps: [script("A")], build: { ...build, before: { run: " " } } })).toThrow(/needs a command/);
    const r = createRoutine({ name: "ok", steps: [script("A")], build });
    expect(() => updateRoutine(r.id, { steps: [...r.steps, { id: "new", title: "Think", detail: "" }] })).toThrow(/isn't a script step/);
    expect(() => updateRoutine(r.id, { params: [{ key: "1", label: "x", kind: "toggle", default: "off" }] })).toThrow(/capital letters/);
  });
});

describe("build pushes", () => {
  it("titles Build ready / Build failed, the result url as Install; other tasks as before", async () => {
    const { pushLink, pushTitle } = await import("../src/attention.ts");
    const { messageFields } = await import("../src/notify.ts");
    const build = task("b", "done", { build: { by: "owner" }, result: { summary: "1.2.3 (1001) in the lab", url: "http://lab.local/b/1" } });
    expect(pushTitle(build, "done")).toBe("Build ready");
    expect(pushTitle(build, "failed")).toBe("Build failed");
    expect(pushTitle(build, "review")).toBe("Ready for review");
    expect(pushTitle(task("x", "done"), "done")).toBeUndefined();
    expect(pushLink(build, "done")).toEqual({ url: "http://lab.local/b/1", title: "Install" });
    expect(pushLink({ ...build, result: {} }, "done")).toBeUndefined();
    expect(pushLink(build, "failed")).toBeUndefined();
    const n = { ...db.settings.notifications, publicUrl: "http://pc:4280" };
    expect(messageFields(n, "done", build, build.result!.summary!, 0, "Build ready", pushLink(build, "done")))
      .toMatchObject({ title: "Build ready", message: "Task b\n1.2.3 (1001) in the lab", url: "http://lab.local/b/1", url_title: "Install" });
    expect(messageFields(n, "done", build, "", 0)).toMatchObject({ url: "http://pc:4280/tasks/b", url_title: "Open task" });
  });
});
