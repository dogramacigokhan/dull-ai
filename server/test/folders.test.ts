// A project's folder per computer (owner, 2026-11-15): which computers a project is on, a task's default and actual
// computer, whether a computer is at work, the folder check against a machine's roots, and the migration from one machine
// per project.
import { describe, expect, it } from "vitest";
import type { Project, Task } from "../../shared/types.ts";
import { defaultMachine, folderMachines, folderOn, machineWorking, taskMachine } from "../../shared/folders.ts";
import { migrateProjectMachines } from "../src/store.ts";
import { machineFolder } from "../src/machines.ts";

const AT = "2026-11-15T09:00:00.000Z";
const project = (id: string, path: string, machinePaths?: Record<string, string>): Project =>
  ({ id, name: id, path, ...(machinePaths ? { machinePaths } : {}), kind: "web", description: "", exclusive: false, createdAt: AT });
const task = (id: string, projectId: string | null, extra: Partial<Task> = {}) =>
  ({ id, projectId, folder: null, status: "draft", ...extra }) as Task;

const both = project("myapp", "D:/Projects/MyApp", { m_mac: "/Users/me/Projects/MyApp" });
const macOnly = project("mysite", "", { m_mac: "/Users/me/Projects/MySite", m_air: "/Users/me/Projects/MySite" });
const pcOnly = project("mywebgame", "D:/Projects/MyWebGame");

describe("folders per computer", () => {
  it("folderOn: this PC = path, a machine = its machinePaths entry; none = null", () => {
    expect(folderOn(both, "local")).toBe("D:/Projects/MyApp");
    expect(folderOn(both, "m_mac")).toBe("/Users/me/Projects/MyApp");
    expect(folderOn(macOnly, "local")).toBeNull();
    expect(folderOn(pcOnly, "m_mac")).toBeNull();
    expect(folderOn(project("x", "", { m_mac: "" }), "m_mac")).toBeNull();
  });
  it("folderMachines: this PC first, then the machines in order; default = the first", () => {
    expect(folderMachines(both)).toEqual(["local", "m_mac"]);
    expect(folderMachines(macOnly)).toEqual(["m_mac", "m_air"]);
    expect(folderMachines(pcOnly)).toEqual(["local"]);
    expect(defaultMachine(both)).toBe("local");
    expect(defaultMachine(macOnly)).toBe("m_mac");
    expect(defaultMachine(project("none", ""))).toBeNull();
  });
  it("taskMachine: Task.machineId; absent / null = this PC; a task without a project runs on this PC", () => {
    expect(taskMachine(task("a", "myapp", { machineId: "m_mac" }))).toBe("m_mac");
    expect(taskMachine(task("a", "myapp", { machineId: null }))).toBe("local");
    expect(taskMachine(task("a", "myapp"))).toBe("local");
    expect(taskMachine(task("a", null, { machineId: "m_mac", folder: "D:/Projects" }))).toBe("local");
  });
  it("machineWorking: a task on that computer is running (waiting, queued or done ones don't count)", () => {
    const tasks = [task("a", "myapp", { machineId: "m_mac", status: "waiting" }), task("b", "myapp", { status: "running" })];
    expect(machineWorking("m_mac", tasks)).toBe(false);
    expect(machineWorking("local", tasks)).toBe(true);
    expect(machineWorking("m_mac", [...tasks, task("c", "mysite", { machineId: "m_mac", status: "running" })])).toBe(true);
    expect(machineWorking("m_mac", [task("d", null, { machineId: "m_mac", status: "running" })])).toBe(false); // no project: this PC
  });
});

describe("machineFolder (a project's folder on a paired machine)", () => {
  const mac = { name: "Mac", roots: ["/Users/me/Projects"] };
  it("an absolute POSIX path inside the roots, normalized", () => {
    expect(machineFolder("/Users/me/Projects/MyApp/", mac)).toBe("/Users/me/Projects/MyApp");
    expect(machineFolder("  /Users/me/Projects//a/../MyApp ", mac)).toBe("/Users/me/Projects/MyApp");
    expect(machineFolder("/Users/me/Projects", mac)).toBe("/Users/me/Projects");
  });
  it("refuses relative paths, paths outside the roots (also via ..) and look-alike prefixes", () => {
    expect(() => machineFolder("Projects/MyApp", mac)).toThrow(/absolute path on Mac/);
    expect(() => machineFolder("", mac)).toThrow(/absolute path/);
    expect(() => machineFolder(42, mac)).toThrow(/absolute path/);
    expect(() => machineFolder("/Users/me/Documents/x", mac)).toThrow(/outside Mac's folders/);
    expect(() => machineFolder("/Users/me/Projects/../.ssh", mac)).toThrow(/outside/);
    expect(() => machineFolder("/Users/me/ProjectsOld/x", mac)).toThrow(/outside/);
    expect(() => machineFolder("/users/me/projects/x", mac)).toThrow(/outside/); // POSIX: case-sensitive
  });
  it("no roots reported yet: refused", () => {
    expect(() => machineFolder("/Users/me/Projects/x", { name: "Mac", roots: [] })).toThrow(/hasn't reported its folders/);
  });
  it("a runner on Windows: X:/ paths, backslashes and case-insensitive roots", () => {
    const win = { name: "E2E Mac", roots: ["C:\\Temp\\Roots\\"] };
    expect(machineFolder("c:\\temp\\roots\\proj", win)).toBe("c:/temp/roots/proj");
    expect(() => machineFolder("C:/Other/proj", win)).toThrow(/outside/);
  });
});

describe("migrateProjectMachines (one machine per project -> folders per computer)", () => {
  it("moves a machine project's folder into machinePaths and gives its tasks that machine", () => {
    const old = { ...project("app", "/Users/me/Projects/MyApp"), machineId: "m_mac" } as Project;
    const pc = { ...project("webgame", "D:/Projects/MyWebGame"), machineId: null } as Project;
    const plain = project("game", "D:/Projects/MyGame");
    const tasks = [task("t1", "app"), task("t2", "app", { machineId: null }), task("t3", "webgame"), task("t4", null)];
    expect(migrateProjectMachines([old, pc, plain], tasks)).toBe(true);
    expect(old).toEqual(project("app", "", { m_mac: "/Users/me/Projects/MyApp" }));
    expect(pc).toEqual(project("webgame", "D:/Projects/MyWebGame")); // machineId null = this PC: just dropped
    expect(plain).toEqual(project("game", "D:/Projects/MyGame"));
    expect(tasks.map((t) => t.machineId)).toEqual(["m_mac", null, undefined, undefined]); // t2 already chose this PC
  });
  it("keeps other machines' folders and does nothing the second time", () => {
    const old = { ...project("app", "/Users/me/Projects/MyApp", { m_air: "/Users/me/Projects/App" }), machineId: "m_mac" } as Project;
    const projects = [old];
    expect(migrateProjectMachines(projects, [])).toBe(true);
    expect(old.machinePaths).toEqual({ m_air: "/Users/me/Projects/App", m_mac: "/Users/me/Projects/MyApp" });
    expect(migrateProjectMachines(projects, [])).toBe(false);
  });
});
