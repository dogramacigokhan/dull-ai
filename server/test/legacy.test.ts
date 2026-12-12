// Pre-Dull compatibility (legacy.ts): env fallbacks, script env aliases and result lines, the old marker, and the one-time
// data migration on a temp data folder shaped like a pre-Dull install.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { envVar, isPreDull, migratePreDull, startsWithMarked, withLegacyEnv } from "../src/legacy.ts";
import { scanOutput } from "../src/builds.ts";
import { isMigratedNote, migratedNote } from "../src/migration.ts";

describe("env", () => {
  it("DULL_<name> first, then the pre-Dull ROUTINES_<name>; an empty DULL_ value wins", () => {
    expect(envVar("DATA", { DULL_DATA: "/d", ROUTINES_DATA: "/r" })).toBe("/d");
    expect(envVar("SUPERVISED", { ROUTINES_SUPERVISED: "1" })).toBe("1"); // the old supervisor's child stays supervised
    expect(envVar("SUPERVISED", { DULL_SUPERVISED: "", ROUTINES_SUPERVISED: "1" })).toBe("");
    expect(envVar("DATA", {})).toBeUndefined();
  });
  it("scripts get every DULL_* again as ROUTINES_*; other variables untouched", () => {
    expect(withLegacyEnv({ PATH: "/bin", DULL_TASK_ID: "t_1", DULL_PARAM_BUILD_COMMIT: "abc" })).toEqual({
      PATH: "/bin", DULL_TASK_ID: "t_1", DULL_PARAM_BUILD_COMMIT: "abc", ROUTINES_TASK_ID: "t_1", ROUTINES_PARAM_BUILD_COMMIT: "abc",
    });
  });
  it("result lines: DULL_ and pre-Dull ROUTINES_ ones, the last wins", () => {
    expect(scanOutput("ROUTINES_SUMMARY=old\nROUTINES_URL=https://lab.local/1\nDULL_COMMIT=1234abc")).toMatchObject({
      summary: "old", url: "https://lab.local/1", commit: "1234abc",
    });
    expect(scanOutput("DULL_SUMMARY=a\nROUTINES_SUMMARY=b").summary).toBe("b");
  });
});

describe("stored texts", () => {
  it("a queued migration note with the old [Routines app] marker still counts", () => {
    const note = migratedNote({ from: "This PC", to: "Mac", folder: "/Users/me/Projects/App" } as never);
    expect(isMigratedNote(note)).toBe(true);
    expect(isMigratedNote(note.replace("[Dull]", "[Routines app]"))).toBe(true);
    expect(isMigratedNote("[Routines app] Something else")).toBe(false);
    expect(startsWithMarked("[Routines app] Hi there", "[Dull] Hi")).toBe(true);
    expect(startsWithMarked("Hi there", "Hi")).toBe(true);
  });
});

describe("migratePreDull", () => {
  const SELF = "D:/Projects/Dull";
  const write = (dir: string, rel: string, v: unknown) => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), typeof v === "string" ? v : JSON.stringify(v, null, 2));
  };
  const read = (dir: string, rel: string) => fs.readFileSync(path.join(dir, rel), "utf8");
  const json = (dir: string, rel: string) => JSON.parse(read(dir, rel));
  const line = (v: unknown) => JSON.stringify(v);

  function preDull(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dull-legacy-"));
    write(dir, "agents.json", [
      { id: "routines", taskId: null, role: "routines", name: "Routines", model: "opus", status: "asleep" },
      { id: "task:t_a", taskId: "t_a", role: "coordinator", name: "Fix", model: "opus", status: "asleep" },
    ]);
    write(dir, "conversations.json", [{ agentId: "routines", title: "Routines", unread: 0, updatedAt: "T" }, { agentId: "task:t_a", title: "Fix", unread: 1, updatedAt: "T" }]);
    write(dir, "projects.json", [
      { id: "routines", name: "Routines", path: SELF, kind: "web" },
      { id: "other", name: "Routines", path: "D:/Projects/Other", kind: "web" },
    ]);
    write(dir, "routines.json", [{
      id: "ship", version: 3, versionAuthor: { by: "agent", agentId: "routines" },
      steps: [{ id: "s1", title: "Report", detail: "Call mcp__routines__report_progress, then mcp__routines__update_brief." }],
      guidelines: "Use mcp__routines__save_routine", whenToUse: "always",
      history: [{ version: 2, author: { by: "agent", agentId: "routines" }, steps: [{ id: "s1", title: "x", detail: "mcp__routines__run_script" }] }],
    }]);
    write(dir, "tasks.json", [{ id: "t_a", projectId: "routines", awaiting: ["routines", "task:t_b"], build: { by: "agent", agentId: "routines" } }]);
    write(dir, "guardBlocks.json", [{ at: "T", taskId: null, agentId: "routines", tool: "Bash", reason: null, target: "x" }]);
    write(dir, "reviewRuns.json", [{ id: "rv_1", at: "T", asked: false, status: "done", routines: 3 }]);
    write(dir, "routines-agent.json", { sessionId: "sess-1" });
    write(dir, "briefs/routines.md", "## Now\n- reviewing\n");
    write(dir, "briefs/task%3At_a.md", "## Now\n- fixing\n");
    write(dir, "messages/routines.jsonl", [
      line({ seq: 1, agentId: "routines", at: "T", event: { kind: "user", text: "Hi" } }),
      line({ seq: 2, agentId: "routines", at: "T", event: { kind: "agent_message", dir: "in", peer: "task:t_a", peerName: "Fix · Routines", text: "x" } }),
    ].join("\n") + "\n");
    write(dir, "events/t_a.jsonl", [
      line({ seq: 1, taskId: "t_a", at: "T", event: { kind: "text", text: "routines are great", parentToolUseId: null } }),
      line({ seq: 2, taskId: "t_a", at: "T", event: { kind: "agent_message", dir: "out", peer: "routines", peerName: "Routines agent", text: "Hi" } }),
    ].join("\n") + "\n");
    write(dir, "events/t_b.jsonl", line({ seq: 1, taskId: "t_b", at: "T", event: { kind: "text", text: "nothing to do", parentToolUseId: null } }) + "\n");
    return dir;
  }

  it("no-op on a fresh data folder", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dull-legacy-"));
    expect(isPreDull(dir)).toBe(false);
    expect(migratePreDull(dir, SELF)).toBeNull();
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it("backs up, renames the agent everywhere, names the self project Dull, rewrites tool names; a second run changes nothing", () => {
    const dir = preDull();
    const untouched = read(dir, "events/t_b.jsonl");
    const r = migratePreDull(dir, SELF, new Date("2026-11-20T21:00:00.000Z"))!;
    expect(path.basename(r.backupDir)).toBe("backup-pre-dull-2026-11-20T21-00-00-000Z");
    expect(r.changed.toSorted()).toEqual([
      "agents.json", "briefs/routines.md", "conversations.json", "events/t_a.jsonl", "guardBlocks.json", "messages/routines.jsonl",
      "projects.json", "routines-agent.json", "routines.json", "tasks.json",
    ]);
    // the backup holds the old files as they were
    expect(json(r.backupDir, "agents.json")[0].id).toBe("routines");
    expect(read(r.backupDir, "briefs/routines.md")).toBe("## Now\n- reviewing\n");
    expect(fs.existsSync(path.join(r.backupDir, "events/t_b.jsonl"))).toBe(false);

    expect(json(dir, "agents.json")[0]).toMatchObject({ id: "dull", role: "dull", name: "Dull" });
    expect(json(dir, "agents.json")[1].id).toBe("task:t_a");
    expect(json(dir, "conversations.json")[0]).toMatchObject({ agentId: "dull", title: "Dull" });
    expect(json(dir, "projects.json").map((p: { id: string; name: string }) => `${p.id}:${p.name}`)).toEqual(["routines:Dull", "other:Routines"]);
    const routine = json(dir, "routines.json")[0];
    expect(routine.version).toBe(3);
    expect(routine.versionAuthor.agentId).toBe("dull");
    expect(routine.history[0].author.agentId).toBe("dull");
    expect(routine.steps[0].detail).toBe("Call mcp__dull__report_progress, then mcp__dull__update_brief.");
    expect(routine.guidelines).toBe("Use mcp__dull__save_routine");
    expect(routine.history[0].steps[0].detail).toBe("mcp__dull__run_script");
    expect(json(dir, "tasks.json")[0]).toMatchObject({ projectId: "routines", awaiting: ["dull", "task:t_b"], build: { agentId: "dull" } });
    expect(json(dir, "guardBlocks.json")[0].agentId).toBe("dull");
    expect(json(dir, "reviewRuns.json")[0].routines).toBe(3);

    expect(fs.existsSync(path.join(dir, "routines-agent.json"))).toBe(false);
    expect(json(dir, "dull-agent.json")).toEqual({ sessionId: "sess-1" });
    expect(fs.existsSync(path.join(dir, "briefs/routines.md"))).toBe(false);
    expect(read(dir, "briefs/dull.md")).toBe("## Now\n- reviewing\n");
    expect(read(dir, "briefs/task%3At_a.md")).toBe("## Now\n- fixing\n");
    expect(fs.existsSync(path.join(dir, "messages/routines.jsonl"))).toBe(false);
    const thread = read(dir, "messages/dull.jsonl").trim().split("\n").map((l) => JSON.parse(l));
    expect(thread.map((e) => e.agentId)).toEqual(["dull", "dull"]);
    expect(thread[1].event.peerName).toBe("Fix · Routines"); // history text stays
    const events = read(dir, "events/t_a.jsonl").trim().split("\n").map((l) => JSON.parse(l));
    expect(events[0].event.text).toBe("routines are great");
    expect(events[1].event).toMatchObject({ peer: "dull", peerName: "Dull agent" });
    expect(read(dir, "events/t_b.jsonl")).toBe(untouched);

    expect(isPreDull(dir)).toBe(false);
    const files = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true })
      .flatMap((e) => (e.isDirectory() ? files(path.join(d, e.name)).map((f) => `${e.name}/${f}`) : [e.name])).sort();
    const before = files(dir).map((f) => `${f}=${read(dir, f)}`);
    expect(migratePreDull(dir, SELF)).toBeNull();
    expect(files(dir).map((f) => `${f}=${read(dir, f)}`)).toEqual(before);
  });

  it("an agents.json that names the old agent is enough to run it", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dull-legacy-"));
    write(dir, "agents.json", [{ id: "routines", taskId: null, role: "routines", name: "Routines" }]);
    expect(isPreDull(dir)).toBe(true);
    expect(migratePreDull(dir, SELF)!.changed).toEqual(["agents.json"]);
    expect(json(dir, "agents.json")[0].id).toBe("dull");
  });
});
