// The field rules every task write passes through (store.ts taskInvariant, owner 2026-11-15): pausedFor only while
// paused, limitWait only while queued, finishedAt only while the run is over.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { Task } from "../../shared/types.ts";
import { taskRef } from "../../shared/taskRef.ts";
import {
  addEvent, DATA_DIR, db, deleteTask, draftTask, flush, jsonLines, lastSeq, migrateTask, numberTasks, readEvents, readJsonFile, saveTask, taskIdOf, taskInvariant,
} from "../src/store.ts";

const AT = "2026-11-15T10:00:00.000Z";
const task = (status: Task["status"]): Task => ({ ...draftTask("T", "", null), status, pausedFor: "restart", finishedAt: AT });

describe("taskInvariant", () => {
  it("keeps pausedFor only while paused", () => {
    expect(taskInvariant(task("paused")).pausedFor).toBe("restart");
    for (const s of ["running", "queued", "review", "done"] as const) expect(taskInvariant(task(s)), s).not.toHaveProperty("pausedFor");
  });
  it("keeps limitWait only while queued", () => {
    const wait = { name: null, resetsAt: null, since: AT };
    expect(taskInvariant({ ...task("queued"), limitWait: wait }).limitWait).toEqual(wait);
    for (const s of ["running", "stopped", "draft", "done"] as const) expect(taskInvariant({ ...task(s), limitWait: wait }), s).not.toHaveProperty("limitWait");
  });
  it("keeps finishedAt only while done, review, failed or stopped", () => {
    for (const s of ["done", "review", "failed", "stopped"] as const) expect(taskInvariant(task(s)).finishedAt, s).toBe(AT);
    for (const s of ["draft", "queued", "running", "waiting", "paused"] as const) expect(taskInvariant(task(s)).finishedAt, s).toBeNull();
  });
  it("drops stepsRefresh once the task stops, fails, is done or a draft again", () => {
    const asked = (s: Task["status"]) => taskInvariant({ ...task(s), stepsRefresh: { at: AT } });
    for (const s of ["running", "queued", "waiting"] as const) expect(asked(s).stepsRefresh, s).toEqual({ at: AT });
    for (const s of ["stopped", "failed", "done", "draft"] as const) expect(asked(s), s).not.toHaveProperty("stepsRefresh");
  });
});

describe("migrateTask: legacy routine groups (2026-11-18)", () => {
  const routine = (category: unknown) => ({ routineId: null, name: "c", whenToUse: "", steps: [], guidelines: "", baseVersion: null, modified: true, custom: true, category }) as unknown as Task["routine"];
  const suggestion = (category: unknown) => ({ kind: "new", routineId: null, newRoutine: null, category, reason: "", projectId: null, suggestedBy: "opus", at: AT }) as unknown as Task["routineSuggestion"];

  it("maps the snapshot's and the suggestion's group; drops an unknown snapshot group", () => {
    const t = migrateTask({ ...draftTask("T", "", null), routine: routine("mock"), routineSuggestion: suggestion("big-feature") });
    expect([t.routine!.category, t.routineSuggestion!.category]).toEqual(["design", "feature"]);
    const u = migrateTask({ ...draftTask("T", "", null), routine: routine("weird"), routineSuggestion: suggestion("small-fix") });
    expect(u.routine).not.toHaveProperty("category");
    expect(u.routineSuggestion!.category).toBe("quick");
    const v = migrateTask({ ...draftTask("T", "", null), routine: routine("release"), routineSuggestion: suggestion("content") });
    expect([v.routine!.category, v.routineSuggestion!.category]).toEqual(["release", "content"]);
  });
});

describe("migrateTask: No routine became Auto (d-0134)", () => {
  it("a stored noRoutine becomes autoRoutine, the old key gone", () => {
    const t = migrateTask({ ...draftTask("T", "", null), noRoutine: true } as Task);
    expect(t.autoRoutine).toBe(true);
    expect(t).not.toHaveProperty("noRoutine");
    expect(migrateTask(draftTask("U", "", null))).not.toHaveProperty("autoRoutine");
  });
});

describe("task numbers (owner, 2026-11-23)", () => {
  const old = (id: string, createdAt: string, num?: number) => ({ id, createdAt, ...(num ? { num } : {}) }) as Task;

  it("numberTasks: tasks without one get the next numbers by createdAt (ties by id), after the saved last and every saved num", () => {
    const tasks = [old("t_c", "2026-11-02"), old("t_b", "2026-11-01"), old("t_a", "2026-11-02"), old("t_x", "2026-10-01", 5)];
    expect(numberTasks(tasks, 3)).toEqual({ last: 8, numbered: 3 });
    expect(tasks.map((t) => [t.id, t.num])).toEqual([["t_c", 8], ["t_b", 6], ["t_a", 7], ["t_x", 5]]);
    expect(numberTasks(tasks, 8)).toEqual({ last: 8, numbered: 0 });
    expect(numberTasks([old("t_y", "2026-11-03")], 12)).toEqual({ last: 13, numbered: 1 }); // a deleted task's 12 stays used
  });
  it("draftTask takes the next number and saves the counter; a deleted task's number isn't reused", () => {
    const a = saveTask(draftTask("A", "", null));
    deleteTask(a.id);
    const b = draftTask("B", "", null);
    expect(b.num).toBe(a.num + 1);
    flush();
    expect(JSON.parse(fs.readFileSync(path.join(DATA_DIR, "counters.json"), "utf8"))).toEqual({ task: b.num });
  });
  it("taskIdOf: a ref or an id names the task; anything else comes back trimmed", () => {
    const t = saveTask(draftTask("C", "", null));
    expect(taskIdOf(taskRef(t.num))).toBe(t.id);
    expect(taskIdOf(` ${t.id} `)).toBe(t.id);
    expect(taskIdOf(" t_missing1 ")).toBe("t_missing1");
    expect(db.counters.task).toBe(t.num);
  });
});

describe("damaged data files (a crash mid-write)", () => {
  it("readJsonFile: a file that doesn't parse is copied aside before the defaults; a missing one just gives them", () => {
    const dir = fs.mkdtempSync(path.join(DATA_DIR, "bad-"));
    const f = path.join(dir, "tasks.json");
    expect(readJsonFile(f, () => ["fresh"])).toEqual(["fresh"]);
    expect(fs.readdirSync(dir)).toEqual([]);
    fs.writeFileSync(f, '[{"id":"t_1"');
    expect(readJsonFile(f, () => ["fresh"])).toEqual(["fresh"]);
    const aside = fs.readdirSync(dir).filter((n) => n.startsWith("tasks.json.corrupt-"));
    expect(aside).toHaveLength(1);
    expect(fs.readFileSync(path.join(dir, aside[0]), "utf8")).toBe('[{"id":"t_1"');
    fs.writeFileSync(f, '{"ok":true}');
    expect(readJsonFile(f, () => ({}))).toEqual({ ok: true });
  });

  it("an event log skips only a cut-off line, and the next row starts a line of its own", () => {
    expect(jsonLines('{"seq":1}\n{"seq":2,"ev\n\n{"seq":3}\n')).toEqual([{ seq: 1 }, { seq: 3 }]);
    expect(jsonLines('{"seq":1,"k":"a"}\n{"seq":2,"k":"b"\n', (l) => l.includes('"k":"'))).toEqual([{ seq: 1, k: "a" }]);
    const id = "t_cutoff1";
    const log = path.join(DATA_DIR, "events", `${id}.jsonl`);
    const row = (seq: number) => JSON.stringify({ seq, taskId: id, at: "2026-12-02T10:00:00.000Z", event: { kind: "system", text: `row ${seq}` } });
    fs.writeFileSync(log, `${row(1)}\n${row(2)}\n${row(3).slice(0, 20)}`);
    expect(readEvents(id).map((e) => e.seq)).toEqual([1, 2]);
    expect(addEvent(id, { kind: "system", text: "after the crash" }).seq).toBe(3);
    expect(readEvents(id).map((e) => [e.seq, e.event.kind === "system" ? e.event.text : ""])).toEqual([[1, "row 1"], [2, "row 2"], [3, "after the crash"]]);
    expect(lastSeq(path.join(DATA_DIR, "events", "t_none.jsonl"))).toBe(0);
  });
});
