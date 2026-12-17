// Projects (projects.ts): adding one (POST /api/projects and the Dull agent's create_project) with its defaults and
// folder checks; updates (PATCH /api/projects/:id and set_project_folder): a folder per computer merged per machine, the check against active tasks on a computer whose folder changes, drafts following the
// folders, Dull's own project, the linked claude.ai Project (and what a coordinator may link or clear). Runs against a temp
// data dir (vitest.config.ts).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { Machine, Project, Task, TaskStatus } from "../../shared/types.ts";
import { db, saveTask } from "../src/store.ts";
import { pumpQueue, reopenProjectSessions } from "../src/agent.ts";
import { coordinatorClaudeLink, createProject, updateProject } from "../src/projects.ts";
import { claudeProjectId } from "../../shared/projects.ts";
import { SELF_ROOT } from "../src/seed.ts";

vi.mock("../src/agent.ts", () => ({ pumpQueue: vi.fn(), reopenProjectSessions: vi.fn() }));

const pcDir = fs.mkdtempSync(path.join(os.tmpdir(), "dull-project-")).replace(/\\/g, "/");
db.machines.push({ id: "m_mac", name: "Mac", roots: ["/Users/me/Projects"] } as Machine);

let n = 0;
const project = (extra: Partial<Project>): Project => {
  const p = { id: `p${++n}`, name: `P${n}`, path: "", kind: "web", description: "", exclusive: true, createdAt: "", ...extra } as Project;
  db.projects.push(p);
  return p;
};
const task = (projectId: string, status: TaskStatus, machineId: string | null) =>
  saveTask({ id: `t${++n}`, title: "t", projectId, machineId, folder: null, status } as Task);

describe("createProject", () => {
  const dir = (files: Record<string, string> = {}) => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), "dull-new-")).replace(/\\/g, "/");
    for (const [f, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(d, f)), { recursive: true });
      fs.writeFileSync(path.join(d, f), text);
    }
    return d;
  };

  it("defaults: name from the folder, kind guessed from its files, exclusive for Unity only; the id is the slugged name", () => {
    const web = dir({ "package.json": JSON.stringify({ dependencies: { react: "19" } }) });
    const p = createProject({ path: web });
    expect(p).toMatchObject({ name: path.basename(web), path: web, kind: "web", exclusive: false, description: "" });
    expect(p.id).toBe(path.basename(web).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, ""));
    expect(db.projects).toContain(p);
    expect(createProject({ path: dir({ "ProjectSettings/ProjectVersion.txt": "x" }) })).toMatchObject({ kind: "unity", exclusive: true });
    const given = createProject({ path: dir(), name: " Sample ", kind: "js-game", exclusive: true, description: "A game" });
    expect(given).toMatchObject({ id: "sample", name: "Sample", kind: "js-game", exclusive: true, description: "A game" });
    expect(createProject({ path: dir(), name: "Sample" }).id).toMatch(/^sample-.{4}$/); // the id is taken: a suffix
  });

  it("refuses a missing folder, one another project has, an unknown routine; nothing is saved", () => {
    const count = db.projects.length;
    expect(() => createProject({ path: path.join(pcDir, "nope") })).toThrow(/Folder not found/);
    expect(() => createProject({})).toThrow(/Add the project's folder/);
    const taken = project({ name: "Taken", path: dir() });
    // Another case of the same folder only where the file system ignores case (Windows, macOS); Linux: the same path.
    const again = process.platform === "linux" ? taken.path : taken.path.toUpperCase();
    expect(() => createProject({ path: again })).toThrow(/already Taken/);
    expect(() => createProject({ path: dir(), defaultRoutineId: "r_nope" })).toThrow(/Unknown routine/);
    expect(db.projects.length).toBe(count + 1); // only the helper's
  });
});

describe("updateProject", () => {
  it("sets and removes one machine's folder, keeping the others; the last folder can't go", () => {
    const p = project({ path: pcDir });
    updateProject(p, { machinePaths: { m_mac: "/Users/me/Projects/A/" } });
    expect(p).toMatchObject({ path: pcDir, machinePaths: { m_mac: "/Users/me/Projects/A" } });
    expect(() => updateProject(p, { machinePaths: { m_mac: "/Users/me/Documents/A" } })).toThrow(/outside Mac's folders/);
    updateProject(p, { path: "" });
    expect(p.path).toBe("");
    expect(() => updateProject(p, { machinePaths: { m_mac: "" } })).toThrow(/at least one computer/);
    expect(p.machinePaths).toEqual({ m_mac: "/Users/me/Projects/A" }); // a refused update changes nothing
  });

  it("refuses while a task runs, waits or queues on a computer whose folder changes; drafts there move to the default", () => {
    const pc = fs.mkdtempSync(path.join(os.tmpdir(), "dull-project-")).replace(/\\/g, "/");
    const p = project({ machinePaths: { m_mac: "/Users/me/Projects/B" } }); // on the Mac only
    const draft = task(p.id, "draft", "m_mac");
    const running = task(p.id, "running", "m_mac");
    expect(() => updateProject(p, { path: pc, machinePaths: { m_mac: "" } })).toThrow(/Stop this project's tasks on Mac first/);
    expect(p.path).toBe("");
    updateProject(p, { path: pc }); // a folder added on this PC, the Mac's unchanged: fine
    running.status = "done";
    updateProject(p, { machinePaths: { m_mac: "" } });
    expect(p.machinePaths).toBeUndefined();
    expect(draft.machineId).toBeNull(); // moved to this PC, the project's default now
    expect(pumpQueue).not.toHaveBeenCalled();
    updateProject(p, { exclusive: false });
    expect(pumpQueue).toHaveBeenCalledTimes(1);
  });

  it("machineCheck: trimmed, kept across other updates, cleared by \"\" or null, ≤ 300 chars (d-0070)", () => {
    const p = project({ path: fs.mkdtempSync(path.join(os.tmpdir(), "dull-project-")).replace(/\\/g, "/") });
    updateProject(p, { machineCheck: "  bun tools/doctor.mjs " });
    expect(p.machineCheck).toBe("bun tools/doctor.mjs");
    updateProject(p, { description: "x" });
    expect(p.machineCheck).toBe("bun tools/doctor.mjs");
    expect(() => updateProject(p, { machineCheck: "x".repeat(301) })).toThrow(/longer than 300/);
    expect(() => updateProject(p, { machineCheck: 5 })).toThrow(/must be a command/);
    expect(p.machineCheck).toBe("bun tools/doctor.mjs");
    updateProject(p, { machineCheck: "" });
    expect("machineCheck" in p).toBe(false);
    updateProject(p, { machineCheck: "bun tools/doctor.mjs" });
    updateProject(p, { machineCheck: null });
    expect("machineCheck" in p).toBe(false);
  });

  it("claudeProject: a claude.ai project link or bare uuid, stored as the lower-case uuid; anything else 400; \"\" / null clears (d-0172)", () => {
    const uuid = "0b5e7c1a-2d3f-4a6b-8c9d-0e1f2a3b4c5d";
    expect(claudeProjectId(` https://claude.ai/project/${uuid.toUpperCase()} `)).toBe(uuid);
    expect(claudeProjectId(`claude.ai/project/${uuid}/chat?x=1`)).toBe(uuid);
    expect(claudeProjectId(uuid)).toBe(uuid);
    for (const bad of ["", "nope", `https://example.com/project/${uuid}`, `https://claude.ai/chat/${uuid}`, `${uuid}x`, `https://claude.ai/project/${uuid}x`])
      expect(claudeProjectId(bad)).toBeNull();
    const p = project({ path: fs.mkdtempSync(path.join(os.tmpdir(), "dull-project-")).replace(/\\/g, "/") });
    vi.mocked(reopenProjectSessions).mockClear();
    updateProject(p, { claudeProject: `https://claude.ai/project/${uuid}` });
    expect(p.claudeProject).toBe(uuid);
    expect(reopenProjectSessions).toHaveBeenCalledWith(p.id); // live sessions keep their start env
    updateProject(p, { description: "x" });
    updateProject(p, { claudeProject: uuid });
    expect(p.claudeProject).toBe(uuid);
    expect(reopenProjectSessions).toHaveBeenCalledTimes(1);
    expect(() => updateProject(p, { claudeProject: "https://claude.ai/chat/abc" })).toThrow(/claude.ai project link/);
    expect(() => updateProject(p, { claudeProject: 5 })).toThrow(/claude.ai project link/);
    expect(p.claudeProject).toBe(uuid);
    updateProject(p, { claudeProject: "" });
    expect("claudeProject" in p).toBe(false);
    expect(reopenProjectSessions).toHaveBeenCalledTimes(2);
    updateProject(p, { claudeProject: uuid });
    updateProject(p, { claudeProject: null });
    expect("claudeProject" in p).toBe(false);
  });

  it("Dull's own project keeps this PC's folder only", () => {
    const self = db.projects.find((x) => x.path.toLowerCase() === SELF_ROOT.toLowerCase()) ?? project({ path: SELF_ROOT });
    expect(() => updateProject(self, { machinePaths: { m_mac: "/Users/me/Projects/Dull" } })).toThrow(/Dull itself/);
    expect(() => updateProject(self, { path: pcDir })).toThrow(/Dull itself/);
    expect(() => updateProject(self, { autoPull: { every: "12h" } })).toThrow(/Settings › About/);
  });

  it("autoPull: sets only every (server fields stay), needs a folder on this PC, drops the status with another folder", () => {
    const dir = () => fs.mkdtempSync(path.join(os.tmpdir(), "dull-project-")).replace(/\\/g, "/");
    const p = project({ path: dir(), autoPull: { every: "never", lastCheckAt: "2026-11-22T10:00:00Z", handedOver: "abc" } });
    updateProject(p, { autoPull: { every: "12h", lastCheckAt: "x", handedOver: "y" } });
    expect(p.autoPull).toEqual({ every: "12h", lastCheckAt: "2026-11-22T10:00:00Z", handedOver: "abc" });
    expect(() => updateProject(p, { autoPull: { every: "weekly" } })).toThrow(/autoPull\.every must be/);
    expect(() => updateProject(p, { autoPull: null })).toThrow(/autoPull\.every must be/);
    const remote = project({ machinePaths: { m_mac: "/Users/me/Projects/R" } });
    expect(() => updateProject(remote, { autoPull: { every: "daily" } })).toThrow(/folder on this computer/);
    expect(updateProject(remote, { autoPull: { every: "never" } }).autoPull).toEqual({ every: "never" });
    expect(updateProject(p, { path: dir() }).autoPull).toEqual({ every: "12h" });
  });
});

describe("coordinatorClaudeLink (a coordinator's set_claude_project, d-0197)", () => {
  const uuid = "0b5e7c1a-2d3f-4a6b-8c9d-0e1f2a3b4c5d";
  const own = { id: "p_own", name: "Own" }, other = { id: "p_other", name: "Other" };

  it("links any project to a Project the owner gave in this task's thread (its link or bare id, any case)", () => {
    const said = ["Hi", `Please link it: https://claude.ai/project/${uuid.toUpperCase()}`];
    expect(coordinatorClaudeLink(own, own.id, `https://claude.ai/project/${uuid}`, said)).toEqual({ uuid });
    expect(coordinatorClaudeLink(other, own.id, uuid, said)).toEqual({ uuid });
    expect(coordinatorClaudeLink(other, null, ` ${uuid} `, [`id ${uuid}`])).toEqual({ uuid });
  });

  it("refuses a Project the owner didn't give here, and anything that isn't a Project link", () => {
    const elsewhere = "1a2b3c4d-0000-4a6b-8c9d-0e1f2a3b4c5d";
    expect(coordinatorClaudeLink(own, own.id, uuid, [])).toEqual({ refused: expect.stringContaining("this task's thread") });
    expect(coordinatorClaudeLink(own, own.id, uuid, [`https://claude.ai/project/${elsewhere}`])).toEqual({ refused: expect.stringContaining("this task's thread") });
    expect(coordinatorClaudeLink(own, own.id, "https://claude.ai/chat/abc", ["https://claude.ai/chat/abc"])).toEqual({ refused: expect.stringContaining("Not a claude.ai Project link") });
  });

  it("clears only the task's own project's link", () => {
    expect(coordinatorClaudeLink(own, own.id, "", [])).toEqual({ uuid: null });
    expect(coordinatorClaudeLink(own, own.id, "  ", [])).toEqual({ uuid: null });
    expect(coordinatorClaudeLink(other, own.id, "", [])).toEqual({ refused: expect.stringContaining("Other's in Edit project") });
    expect(coordinatorClaudeLink(other, null, "", [])).toEqual({ refused: expect.stringContaining("Edit project") });
  });
});
