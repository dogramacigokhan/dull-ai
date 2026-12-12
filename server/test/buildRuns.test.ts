// Build runs end to end on this PC (agent.ts autopilot for Task.build, buildStart.ts startBuild): real Git Bash scripts, a
// fake SDK query() that records every session (a build never opens one by itself), pushes recorded. Scheduling: a time
// waits, Start now runs it, a startAfter task that fails cancels the build, one that is done starts it. Which commit: a bare
// repo as origin and its clone as the project folder.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import type { PushKind, Routine, RoutineParam, Task } from "../../shared/types.ts";
import { db, draftTask, getTask, readEvents, saveTask, updateTask } from "../src/store.ts";
import { createRoutine } from "../src/routines.ts";
import { buildCommits, startBuild } from "../src/buildStart.ts";
import { message, pumpQueue, reschedule, stop } from "../src/agent.ts";
import { LOCAL_NAME } from "../src/util.ts";

const fake = vi.hoisted(() => {
  class FakeQuery {
    sent: string[] = [];
    constructor(prompt: AsyncIterable<{ message: { content: unknown } }>) {
      void (async () => { for await (const m of prompt) this.sent.push(String(m.message.content)); })();
    }
    async *[Symbol.asyncIterator]() { await new Promise(() => {}); }
    interrupt() { return Promise.resolve(); }
    setPermissionMode() { return Promise.resolve(); }
    close() {}
  }
  return { FakeQuery, sessions: [] as FakeQuery[], pushes: [] as [string, PushKind][], notes: [] as [string, string, string | undefined][] };
});
vi.mock("@anthropic-ai/claude-agent-sdk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@anthropic-ai/claude-agent-sdk")>()),
  createSdkMcpServer: (o: { name: string; tools: unknown[] }) => ({ type: "sdk", name: o.name, instance: {}, tools: o.tools }),
  query: ({ prompt }: { prompt: AsyncIterable<SDKUserMessage> }) => {
    const q = new fake.FakeQuery(prompt);
    fake.sessions.push(q);
    return q;
  },
}));
vi.mock("../src/attention.ts", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/attention.ts")>();
  return { ...real, schedulePush: (id: string, kind: PushKind) => { fake.pushes.push([id, kind]); } };
});
vi.mock("../src/notify.ts", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/notify.ts")>();
  return { ...real, notify: async (_e: string, t: { id: string }, line: string, title?: string) => { fake.notes.push([t.id, line, title]); return true; } };
});

const folder = fs.mkdtempSync(path.join(os.tmpdir(), "dull-buildruns-")).replace(/\\/g, "/");
db.settings.maxParallel = 0;
db.projects.push({ id: "p_game", name: "Game", path: folder, kind: "unity", description: "", exclusive: false, createdAt: "2026-11-18T00:00:00.000Z" });
const PARAMS: RoutineParam[] = [
  { key: "BUILD", label: "Build type", kind: "choice", options: [{ value: "development", label: "Development" }, { value: "release", label: "Release" }], default: "development" },
  { key: "BRANCH", label: "Branch", kind: "branch", default: "master" },
  { key: "RUN", label: "Build & Run", kind: "toggle", default: "off" },
];
const script = (title: string, run: string) => ({ id: "", title, detail: "", script: { run } });
function routine(steps: ReturnType<typeof script>[], before?: string): Routine {
  return createRoutine({ name: `iOS build ${Math.random().toString(36).slice(2, 6)}`, params: PARAMS, steps, build: { projectId: "p_game", machineId: null, ...(before ? { before: { run: before } } : {}) } });
}
const OK = [
  script("Get the branch", 'echo "on $DULL_PARAM_BRANCH"\necho "DULL_COMMIT=1234abc"'),
  script("Upload", 'echo "DULL_SUMMARY=Built $DULL_PARAM_BUILD from $DULL_PARAM_BRANCH run=$DULL_PARAM_RUN"\necho "DULL_URL=http://lab.local/builds/7"'),
];
const settled = (id: string, status: Task["status"]) => vi.waitFor(() => expect(getTask(id).status).toBe(status), { timeout: 15_000, interval: 50 });
const details = (id: string) => readEvents(id).flatMap((e) => (e.event.kind === "status" && e.event.detail ? [e.event.detail] : []));
const running = (title: string): Task => saveTask({ ...draftTask(title, "", "p_game"), status: "running", startedAt: new Date().toISOString() });

describe("a build run (no agent)", () => {
  it("every script ok: done, the result lines, the params in the env, no session, a done push", async () => {
    const r = routine(OK);
    const t = await startBuild({ routine: r.id, params: { BUILD: "Release", RUN: true } }, { by: "owner" });
    expect(t.title).toBe(`${r.name} · Release · master · Build & Run`);
    expect(t.params).toEqual({ BUILD: "release", BRANCH: "master", RUN: "on" });
    expect(t.description).toMatch(/^Branch: master \(latest when it starts\)$/m);
    expect(t.pinnedCommits).toBeUndefined();
    await settled(t.id, "done");
    const done = getTask(t.id);
    expect(done.result).toEqual({ summary: "Built release from master run=on", url: "http://lab.local/builds/7", commit: "1234abc" });
    expect(done.lastText).toBe("Built release from master run=on");
    expect(done.steps.every((s) => s.status === "done" && s.via === "script")).toBe(true);
    expect(fake.sessions).toHaveLength(0);
    expect(fake.pushes).toContainEqual([t.id, "done"]);
    expect(db.routines.find((x) => x.id === r.id)!.stats).toMatchObject({ runs: 1, done: 1 });
  }, 20_000);

  it("a failing script: failed with the step, the outcome and the error line; no session; a failed push", async () => {
    const r = routine([OK[0]!, script("Unity build", 'echo "Assets/X.cs(41,17): error CS0103: no value"\necho "Build: 0 errors"\necho done\nexit 3')]);
    const t = await startBuild({ routine: r.id }, { by: "agent", agentId: "task:t_x" });
    await settled(t.id, "failed");
    const failed = getTask(t.id);
    expect(failed.error).toMatch(/^Unity build: failed · exit 3 · .+\nAssets\/X\.cs\(41,17\): error CS0103: no value$/);
    expect(failed.build).toEqual({ by: "agent", agentId: "task:t_x" });
    expect(fake.sessions).toHaveLength(0);
    expect(fake.pushes).toContainEqual([t.id, "failed"]);
    expect(db.routines.find((x) => x.id === r.id)!.stats.failed).toBe(1);

    // "Ask an agent": a message opens a coordinator, told what ran (it never reruns the scripts)
    message(t.id, "Why did it fail?");
    await vi.waitFor(() => expect(fake.sessions.at(-1)?.sent.length).toBe(1));
    const first = fake.sessions.at(-1)!.sent[0]!;
    expect(first).toMatch(new RegExp(`This task is a build: its steps ran as scripts on ${LOCAL_NAME} with no agent`));
    expect(first).toMatch(/Unity build: failed · exit 3/);
    expect(first).toMatch(/Why did it fail\?/);
    expect(getTask(t.id).status).toBe("running");
  }, 20_000);

  it("the before-script runs on this PC first; when it fails the build fails before any step", async () => {
    const r = routine(OK, 'echo "lab is down"\nexit 4');
    const t = await startBuild({ routine: r.id }, { by: "owner" });
    await settled(t.id, "failed");
    expect(getTask(t.id).error).toMatch(/^Before the build: failed · exit 4 · .+\nlab is down$/);
    expect(getTask(t.id).steps.every((s) => s.status === "pending")).toBe(true);
    const runs = readEvents(t.id).flatMap((e) => (e.event.kind === "script" ? [e.event.run] : []));
    expect(runs.map((x) => x.stepId)).toEqual(["before"]);
    const ok = await startBuild({ routine: routine(OK, "echo ready").id }, { by: "owner" });
    await settled(ok.id, "done");
    expect(readEvents(ok.id).flatMap((e) => (e.event.kind === "script" ? [e.event.run.stepId] : []))).toEqual(["before", "s1", "s2"]);
  }, 20_000);

  it("refuses what can't run", async () => {
    const plain = createRoutine({ name: "Plain", steps: [{ id: "", title: "Think", detail: "" }] });
    await expect(startBuild({ routine: plain.id }, { by: "owner" })).rejects.toThrow(/isn't a build routine/);
    const r = routine(OK);
    await expect(startBuild({ routine: r.id, params: { FLAVOR: "x" } }, { by: "owner" })).rejects.toThrow(/Unknown param/);
    await expect(startBuild({ routine: r.id, startAt: "2020-01-01T00:00:00Z" }, { by: "owner" })).rejects.toThrow(/past/);
    await expect(startBuild({ routine: r.id, startAfter: "t_none" }, { by: "owner" })).rejects.toThrow(/No task/);
    await expect(startBuild({ routine: r.id, pin: ["BUILD"] }, { by: "owner" })).rejects.toThrow(/"BUILD" isn't a branch param \(branch params: BRANCH\)/);
    await expect(startBuild({ routine: r.id, pin: "BRANCH" }, { by: "owner" })).rejects.toThrow(/pin is a list/);
    expect(db.tasks.filter((x) => x.routine?.routineId === r.id)).toHaveLength(0);
  });
});

describe("scheduled builds", () => {
  it("startAt waits queued; Start now (both cleared + reschedule) runs it", async () => {
    const r = routine(OK);
    const t = await startBuild({ routine: r.id, startAt: new Date(Date.now() + 3_600_000).toISOString() }, { by: "owner" });
    expect(t.status).toBe("queued");
    expect(details(t.id).at(-1)).toMatch(/^Starts (at |tomorrow at )\d\d:\d\d\.$/);
    updateTask(t.id, (x) => { delete x.startAt; });
    reschedule(t.id);
    await settled(t.id, "done");
    expect(getTask(t.id).startAt).toBeUndefined();
  }, 20_000);

  it("startAfter: waits for that task; done or ready for review starts it", async () => {
    const a = running("Login fixes");
    const t = await startBuild({ routine: routine(OK).id, startAfter: a.id }, { by: "owner" });
    expect(t.status).toBe("queued");
    expect(details(t.id).at(-1)).toBe('Starts when "Login fixes" is done or ready for review.');
    pumpQueue();
    expect(getTask(t.id).status).toBe("queued");
    updateTask(a.id, (x) => { x.status = "review"; });
    await settled(t.id, "done");
  }, 20_000);

  it("startAfter: that task fails → cancelled (stopped) with a push; a stopped waiting build is stopped, not a draft", async () => {
    const a = running("Settings page");
    const t = await startBuild({ routine: routine(OK).id, startAfter: a.id }, { by: "owner" });
    updateTask(a.id, (x) => { x.status = "failed"; });
    await settled(t.id, "stopped");
    expect(getTask(t.id).lastText).toBe('Cancelled: "Settings page" failed, so it didn\'t start.');
    expect(getTask(t.id).startAfter).toBeUndefined();
    expect(fake.notes).toContainEqual([t.id, '"Settings page" failed, so it didn\'t start.', "Build cancelled"]);

    const b = running("Other");
    const w = await startBuild({ routine: routine(OK).id, startAfter: b.id }, { by: "owner" });
    await stop(w.id);
    expect(getTask(w.id).status).toBe("stopped");
    expect(getTask(w.id).startAfter).toBeUndefined();
  }, 20_000);
});

describe("which commit (a bare repo as origin, its clone as the project folder)", () => {
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", ["-c", "user.name=CI", "-c", "user.email=ci@example.com", "-c", "commit.gpgsign=false", ...args], {
      cwd, encoding: "utf8", stdio: "pipe",
    }).trim();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "dull-commits-")).replace(/\\/g, "/");
  git(root, "init", "--quiet", "--bare", "-b", "master", "origin.git");
  git(root, "clone", "--quiet", "origin.git", "work");
  const work = `${root}/work`;
  const commit = (m: string) => {
    git(work, "commit", "--quiet", "--no-verify", "--allow-empty", "-m", m);
    return git(work, "rev-parse", "HEAD");
  };
  const first = commit("First");
  const second = commit("Second");
  git(work, "push", "--quiet", "--no-verify", "origin", "master");
  const local = commit("Not pushed");
  db.projects.push({ id: "p_repo", name: "Repo", path: work, kind: "unity", description: "", exclusive: false, createdAt: "2026-11-18T00:00:00.000Z" });
  const r = createRoutine({ name: "Repo build", params: PARAMS, steps: OK, build: { projectId: "p_repo", machineId: null } });

  it("lists origin's newest commits on a branch, head first", async () => {
    const list = await buildCommits(r.id, "master");
    expect(list.commits.map((c) => [c.sha, c.subject, c.author])).toEqual([[second, "Second", "CI"], [first, "First", "CI"]]);
    expect(list.fetchedAt).not.toBeNull();
    expect(await buildCommits(r.id, "nope")).toEqual({ commits: [], fetchedAt: list.fetchedAt });
    await expect(buildCommits(r.id, "../x")).rejects.toThrow(/branch must be a branch name/);
    await expect(buildCommits(r.id, undefined)).rejects.toThrow(/branch must be a branch name/);
  }, 20_000);

  it("builds a picked commit on the branch (it wins over pin); refuses one that isn't on it", async () => {
    const t = await startBuild({ routine: r.id, commits: { BRANCH: first.slice(0, 7) }, pin: ["BRANCH"] }, { by: "owner" });
    expect(t.pinnedCommits).toEqual({ BRANCH: first });
    expect(t.description).toContain(`Branch: master @ ${first.slice(0, 7)} (this commit)`);
    await settled(t.id, "done");
    const pinned = await startBuild({ routine: r.id, pin: ["BRANCH"] }, { by: "owner" });
    expect(pinned.pinnedCommits).toEqual({ BRANCH: second });
    await settled(pinned.id, "done");
    await expect(startBuild({ routine: r.id, commits: { BRANCH: local } }, { by: "owner" }))
      .rejects.toThrow(`${local.slice(0, 7)} isn't on master on GitHub: push it first, or build the latest.`);
    await expect(startBuild({ routine: r.id, commits: { BRANCH: "deadbee" } }, { by: "owner" }))
      .rejects.toThrow("deadbee isn't a commit in Repo's folder: refresh the list.");
    await expect(startBuild({ routine: r.id, params: { BRANCH: "nope" }, commits: { BRANCH: first } }, { by: "owner" }))
      .rejects.toThrow("nope isn't on GitHub: push it first, or build the latest.");
    expect(db.tasks.filter((x) => x.routine?.routineId === r.id)).toHaveLength(2);
  }, 30_000);
});
