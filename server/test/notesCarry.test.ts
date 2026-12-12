// A task's notes folder carried with a migration (d-0070, docs/MACHINES.md §11.6): the notes frames' file selection and
// caps (runner/src/pure.ts selectNotes), the folder read / write both ends use (runner/src/notes.ts), the version gate
// (machines.ts versionAtLeast), the land decision (notesCarry.ts planCarry), and the carry over a real WebSocket with a
// fake runner: fetched into the hub and mapped, sent before open, errors, timeouts, an old runner, a restart mid-carry.
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import {
  LOCAL_MACHINE, NOTES_FILE_MAX, NOTES_TOTAL_MAX, RUNNER_PROTOCOL, RUNNER_WS_PATH, remoteNotesDir, type RunnerFrame, type ServerFrame,
} from "../../shared/runner.ts";
import type { Project, Task, TaskMigration } from "../../shared/types.ts";
import { notesEntries, selectNotes } from "../../runner/src/pure.ts";
import { prepareNotesDir, privateDir, readNotes, userTmpDir, writeNotes } from "../../runner/src/notes.ts";
import { createPairing, handleUpgrade, machineSeenLately, pair, requestNotes, sendNotes, versionAtLeast } from "../src/machines.ts";
import { carrying, notesDelta, onCarried, planCarry, sendNotesBeforeOpen, startCarry } from "../src/notesCarry.ts";
import { db, draftTask, notesDir } from "../src/store.ts";

// The project-root mapping is portable.ts's (tested there): a plain replace keeps these tests about the carry.
vi.mock("../src/portable.ts", () => ({ mapRoot: (text: string, from: string, to: string) => text.split(from).join(to) }));

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "dull-notes-test-"));

describe("selectNotes (both ends of a notes frame)", () => {
  it("keeps notes paths with text; leaves out dot entries, credentials folders, escapes, binary and non-text", () => {
    const { files, skipped } = selectNotes([
      { rel: "plan.md", text: "# Plan" }, { rel: "sub/a.md", text: "a" }, { rel: ".env", text: "x" }, { rel: "creds/key.txt", text: "x" },
      { rel: "a/../b", text: "x" }, { rel: "/abs", text: "x" }, { rel: "C:/x", text: "x" }, { rel: "a\\b", text: "x" },
      { rel: "bin.dat", text: "a\u0000b" }, { rel: "num.md", text: 5 },
    ]);
    expect(files).toEqual({ "plan.md": "# Plan", "sub/a.md": "a" });
    expect(skipped).toEqual([".env", "/abs", "C:/x", "a/../b", "a\\b", "bin.dat", "creds/key.txt", "num.md"]);
  });
  it("each file ≤ NOTES_FILE_MAX; past NOTES_TOTAL_MAX the largest are left out", () => {
    const big = "x".repeat(NOTES_FILE_MAX);
    const many = Array.from({ length: 9 }, (_, i) => ({ rel: `f${i}.md`, text: big }));
    const { files, skipped } = selectNotes([...many, { rel: "small.md", text: "s" }, { rel: "huge.md", text: `${big}x` }]);
    expect(Object.keys(files)).toHaveLength(Math.floor((NOTES_TOTAL_MAX - 1) / NOTES_FILE_MAX) + 1);
    expect(files["small.md"]).toBe("s");
    expect(skipped).toContain("huge.md");
    expect(Object.values(files).reduce((n, t) => n + t.length, 0)).toBeLessThanOrEqual(NOTES_TOTAL_MAX);
  });
  it("never carries a credential-looking name: the floor, and the guard's own protected files", () => {
    const { files, skipped } = selectNotes([
      { rel: "plan.md", text: "p" }, { rel: "AuthKey_X.p8", text: "x" }, { rel: "sub/key.PEM", text: "x" },
      { rel: "keystore.properties", text: "x" }, { rel: "service-account.json", text: "x" }, { rel: "my-credentials.json", text: "x" },
      { rel: "id_rsa", text: "x" }, { rel: "secrets.yaml", text: "x" },
    ], ["secrets.yaml"]);
    expect(files).toEqual({ "plan.md": "p" });
    expect(skipped).toHaveLength(7);
    expect(selectNotes([{ rel: "secrets.yaml", text: "x" }]).files).toEqual({ "secrets.yaml": "x" });
  });
  it("a received files value that isn't an object carries nothing", () => {
    expect(notesEntries(null)).toEqual([]);
    expect(notesEntries(["a"])).toEqual([]);
    expect(notesEntries({ "a.md": "x" })).toEqual([{ rel: "a.md", text: "x" }]);
  });
});

describe("readNotes / writeNotes", () => {
  it("round trip: nested folders; dot entries and credentials folders unseen; binary named as left out; a missing folder is empty", () => {
    const src = tmp();
    fs.mkdirSync(path.join(src, "sub", "deep"), { recursive: true });
    fs.mkdirSync(path.join(src, "creds"));
    fs.writeFileSync(path.join(src, "plan.md"), "# Plan\n");
    fs.writeFileSync(path.join(src, "sub", "deep", "n.md"), "deep");
    fs.writeFileSync(path.join(src, ".secret"), "x");
    fs.writeFileSync(path.join(src, "creds", "token"), "x");
    fs.writeFileSync(path.join(src, "shot.png"), Buffer.from([137, 80, 78, 71, 0, 1]));
    const read = readNotes(src);
    expect(read).toEqual({ files: { "plan.md": "# Plan\n", "sub/deep/n.md": "deep" }, skipped: ["shot.png"] });
    expect(readNotes(path.join(src, "nope"))).toEqual({ files: {}, skipped: [] });

    const dst = tmp();
    fs.writeFileSync(path.join(dst, "plan.md"), "old");
    fs.writeFileSync(path.join(dst, "mine.md"), "stays");
    expect(writeNotes(dst, { ...read.files, "../escape.md": "x", ".hidden": "x" })).toEqual({ written: 2, skipped: ["../escape.md", ".hidden"].sort() });
    expect(readNotes(dst).files).toEqual({ "mine.md": "stays", "plan.md": "# Plan\n", "sub/deep/n.md": "deep" });
    expect(fs.existsSync(path.join(path.dirname(dst), "escape.md"))).toBe(false);
    expect(writeNotes(dst, "not files")).toEqual({ written: 0, skipped: [] });
  });

  it("credential-looking files are named as left out, never read; the guard's own protected files too", () => {
    const src = tmp();
    fs.writeFileSync(path.join(src, "plan.md"), "p");
    fs.writeFileSync(path.join(src, "AuthKey_X.p8"), "x");
    fs.writeFileSync(path.join(src, "vault.yaml"), "x");
    expect(readNotes(src, ["vault.yaml"])).toEqual({ files: { "plan.md": "p" }, skipped: ["AuthKey_X.p8", "vault.yaml"] });
    const dst = tmp();
    expect(writeNotes(dst, { "a.md": "a", "k.key": "x", "vault.yaml": "x" }, ["vault.yaml"])).toEqual({ written: 1, skipped: ["k.key", "vault.yaml"] });
    expect(fs.readdirSync(dst)).toEqual(["a.md"]);
  });

  /** A symlink (a junction for a folder on Windows); false where this account can't make one. */
  const link = (target: string, at: string, dir: boolean) => {
    try { fs.symlinkSync(target, at, dir ? "junction" : "file"); return true; } catch { return false; }
  };
  it("symlinks: a symlinked root is refused; inside, a symlinked folder or file is never read or written through", () => {
    const outside = tmp();
    fs.writeFileSync(path.join(outside, "rc"), "mine");
    const src = tmp();
    fs.writeFileSync(path.join(src, "plan.md"), "p");
    const root = path.join(tmp(), "notes");
    if (link(src, root, true)) {
      expect(() => readNotes(root)).toThrow(/symlink/);
      expect(() => writeNotes(root, { "a.md": "a" })).toThrow(/symlink/);
    }
    const dst = tmp();
    if (link(outside, path.join(dst, "sub"), true)) {
      expect(readNotes(dst).files).toEqual({});
      expect(writeNotes(dst, { "sub/rc": "evil", "ok.md": "ok" })).toEqual({ written: 1, skipped: ["sub/rc"] });
      expect(fs.readFileSync(path.join(outside, "rc"), "utf8")).toBe("mine");
    }
    if (link(path.join(outside, "rc"), path.join(dst, "plan.md"), false)) {
      expect(readNotes(dst).files).toEqual({ "ok.md": "ok" });
      expect(writeNotes(dst, { "plan.md": "evil" }).skipped).toEqual(["plan.md"]);
      expect(fs.readFileSync(path.join(outside, "rc"), "utf8")).toBe("mine");
    }
  });
});

describe("privateDir / prepareNotesDir (folders only this OS user may use)", () => {
  const win = process.platform === "win32";
  const mode = (p: string) => fs.statSync(p).mode & 0o777;
  it("makes a missing folder (parents too), 0700 on POSIX; userTmpDir carries the uid there", () => {
    const dir = path.join(tmp(), "a", "b");
    expect(privateDir(dir)).toBe(dir);
    expect(fs.statSync(dir).isDirectory()).toBe(true);
    if (!win) expect(mode(dir)).toBe(0o700);
    expect(path.basename(userTmpDir("dull-x"))).toBe(win ? "dull-x" : `dull-x-${process.getuid!()}`);
  });
  it.skipIf(win)("POSIX: an existing folder of ours loses group/other access; a symlink or a file is refused", () => {
    const loose = path.join(tmp(), "loose");
    fs.mkdirSync(loose, { mode: 0o777 });
    fs.chmodSync(loose, 0o755);
    privateDir(loose);
    expect(mode(loose)).toBe(0o700);
    const at = path.join(tmp(), "link");
    fs.symlinkSync(tmp(), at);
    expect(() => privateDir(at)).toThrow(/isn't a real folder/);
    const file = path.join(tmp(), "f");
    fs.writeFileSync(file, "x");
    expect(() => privateDir(file)).toThrow(/isn't a real folder/);
    const notes = path.join(tmp(), "dull-notes", "t_1");
    prepareNotesDir(notes);
    expect([mode(path.dirname(notes)), mode(notes)]).toEqual([0o700, 0o700]);
  });
});

describe("versionAtLeast", () => {
  it("numeric parts; a missing or unreadable version is never at least", () => {
    expect(versionAtLeast("0.7.0", "0.7.0")).toBe(true);
    expect(versionAtLeast("0.10.0", "0.7.0")).toBe(true);
    expect(versionAtLeast("1.0.0", "0.7.0")).toBe(true);
    expect(versionAtLeast("0.7.1-beta", "0.7.0")).toBe(true);
    expect(versionAtLeast("0.6.9", "0.7.0")).toBe(false);
    expect(versionAtLeast(null, "0.7.0")).toBe(false);
    expect(versionAtLeast("dev", "0.7.0")).toBe(false);
  });
});

describe("planCarry", () => {
  const base = {
    from: "m_mac", to: LOCAL_MACHINE, fromName: "Mac", toName: "This PC", fromOnline: true, fromSeenLately: false, fromRunner: "0.7.0", toRunner: null,
  };
  it("a paired source that is online with a new runner is fetched", () => {
    expect(planCarry(base)).toEqual({ notes: "fetch" });
  });
  it("a paired source offline or with an older runner: left, saying why", () => {
    expect(planCarry({ ...base, fromOnline: false })).toEqual({ notes: "left", why: "Mac is offline" });
    expect(planCarry({ ...base, fromRunner: "0.6.2" })).toEqual({ notes: "left", why: "Mac's runner 0.6.2 can't send notes: update it (dull-runner update)" });
  });
  it("offline but seen lately (a blip, a server restart): waited for; its version is checked once it is back", () => {
    expect(planCarry({ ...base, fromOnline: false, fromSeenLately: true })).toEqual({ notes: "wait" });
    expect(planCarry({ ...base, fromOnline: false, fromSeenLately: true, fromRunner: null })).toEqual({ notes: "wait" });
  });
  it("from this PC: carried at once (the hub is its folder), unless the paired target's runner can't take them", () => {
    const fromPc = { ...base, from: LOCAL_MACHINE, to: "m_mac", fromName: "This PC", toName: "Mac", fromRunner: null, toRunner: "0.7.0" };
    expect(planCarry(fromPc)).toEqual({ notes: "carried" });
    expect(planCarry({ ...fromPc, toRunner: "0.6.2" })).toEqual({ notes: "left", why: "Mac's runner 0.6.2 can't take notes: update it (dull-runner update)" });
    expect(planCarry({ ...fromPc, toRunner: null })).toMatchObject({ notes: "left" });
  });
});

describe("carrying notes over a runner connection", () => {
  let server: http.Server;
  let port = 0;
  const sockets: WebSocket[] = [];
  const settled: string[] = [];

  /** A paired machine whose runner (version) is connected; it answers notes_get with answer(task) (null = silence). */
  const pairOnly = (name: string, version: string) => pair({ code: createPairing(null).code, name, version, protocol: RUNNER_PROTOCOL }, "192.0.2.30");
  async function fakeRunner(
    name: string, version: string, answer: (task: string, id: string) => RunnerFrame | null = () => null, paired = pairOnly(name, version),
  ) {
    const { machineId, token } = paired;
    const ws = new WebSocket(`ws://127.0.0.1:${port}${RUNNER_WS_PATH}`, { headers: { Authorization: `Bearer ${token}` } });
    sockets.push(ws);
    await new Promise((resolve, reject) => { ws.once("open", resolve); ws.once("error", reject); });
    const got: ServerFrame[] = [];
    const welcome = new Promise<void>((resolve) => ws.on("message", (d) => {
      const f = JSON.parse(String(d)) as ServerFrame;
      got.push(f);
      if (f.t === "welcome") resolve();
      if (f.t === "notes_get") { const a = answer(f.task, f.id); if (a) ws.send(JSON.stringify(a)); }
    }));
    ws.send(JSON.stringify({ t: "hello", version, protocol: RUNNER_PROTOCOL, os: "macOS 26.1 (arm64)", arch: "arm64", hostname: name, roots: ["/Users/me/Projects"], node: "v24" }));
    await welcome;
    return { machineId, got };
  }

  function landedTask(title: string, m: Pick<TaskMigration, "from" | "to"> & Partial<TaskMigration>, projectId: string): Task {
    const t: Task = { ...draftTask(title, "", projectId), status: "queued", machineId: m.to === LOCAL_MACHINE ? null : m.to };
    t.migration = { when: "now", whileOffline: "keep", phase: "waiting", at: new Date().toISOString(), ...m };
    db.tasks.push(t);
    return t;
  }
  const hub = (t: Task) => notesDir(t.id);

  beforeAll(async () => {
    server = http.createServer().on("upgrade", handleUpgrade);
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    port = (server.address() as AddressInfo).port;
    onCarried((id) => settled.push(id));
  });
  afterAll(() => {
    for (const ws of sockets) ws.close();
    server.close();
  });

  it("from a paired Mac to this PC: carrying holds the task, the files land in the hub mapped, others there stay", async () => {
    const mac = await fakeRunner("Mac", "0.7.0", (task, id) => ({
      t: "notes", id, files: { "plan.md": "See /Users/me/Projects/NC/src/a.ts", "sub/b.md": "b", ".hidden": "x", "../evil": "x" },
    }));
    const project = { id: "p_nc", name: "NC", path: "D:/Projects/NC", machinePaths: { [mac.machineId]: "/Users/me/Projects/NC" } } as unknown as Project;
    db.projects.push(project);
    const t = landedTask("From the Mac", { from: mac.machineId, to: LOCAL_MACHINE }, project.id);
    fs.mkdirSync(hub(t), { recursive: true });
    fs.writeFileSync(path.join(hub(t), "plan.md"), "old plan");
    fs.writeFileSync(path.join(hub(t), "old.md"), "kept from D:/Projects/NC");

    startCarry(t.id);
    expect(t.migration?.notes).toBe("carrying");
    expect(notesDelta(t)).toEqual({ state: "carrying" });
    expect(carrying(t.id)).toBe(true);

    await vi.waitFor(() => expect(settled).toContain(t.id));
    expect(mac.got.filter((f) => f.t === "notes_get")).toEqual([expect.objectContaining({ task: t.id })]);
    expect(t.migration?.notes).toBe("carried");
    expect(carrying(t.id)).toBe(false);
    expect(readNotes(hub(t)).files).toEqual({ "old.md": "kept from D:/Projects/NC", "plan.md": "See D:/Projects/NC/src/a.ts", "sub/b.md": "b" });
    expect(notesDelta(t)).toEqual({ state: "carried", dir: hub(t).replaceAll("\\", "/"), count: 3 });
    startCarry(t.id); // settled: a second call does nothing
    expect(mac.got.filter((f) => f.t === "notes_get")).toHaveLength(1);
  });

  it("from this PC to a paired Mac: carried at once, sent mapped right before open; never to a runner older than 0.7.0", async () => {
    const mac = await fakeRunner("Mac Two", "0.7.1");
    const old = await fakeRunner("Old Mac", "0.6.2");
    const project = {
      id: "p_two", name: "Two", path: "D:/Projects/Two", machinePaths: { [mac.machineId]: "/Users/me/Projects/Two", [old.machineId]: "/Users/me/Projects/Two" },
    } as unknown as Project;
    db.projects.push(project);
    const t = landedTask("To the Mac", { from: LOCAL_MACHINE, to: mac.machineId }, project.id);
    fs.mkdirSync(path.join(hub(t), "fleet"), { recursive: true });
    fs.writeFileSync(path.join(hub(t), "plan.md"), "Open D:/Projects/Two/x.ts");
    fs.writeFileSync(path.join(hub(t), "fleet", "t-1.md"), "done");

    startCarry(t.id);
    expect(t.migration?.notes).toBe("carried");
    expect(carrying(t.id)).toBe(false);
    expect(settled).not.toContain(t.id); // an at-once outcome is on the task; no hook
    expect(notesDelta(t)).toEqual({ state: "carried", dir: remoteNotesDir(t.id), count: 2 });
    expect(sendNotesBeforeOpen(t, mac.machineId)).toBe(true);
    await vi.waitFor(() => expect(mac.got.some((f) => f.t === "notes_put")).toBe(true));
    expect(mac.got.find((f) => f.t === "notes_put")).toEqual({
      t: "notes_put", task: t.id, files: { "fleet/t-1.md": "done", "plan.md": "Open /Users/me/Projects/Two/x.ts" },
    });

    const toOld = landedTask("To the old Mac", { from: LOCAL_MACHINE, to: old.machineId }, project.id);
    startCarry(toOld.id);
    expect(toOld.migration).toMatchObject({ notes: "left", notesWhy: "Old Mac's runner 0.6.2 can't take notes: update it (dull-runner update)" });
    expect(notesDelta(toOld)).toEqual({ state: "left", why: toOld.migration!.notesWhy, fromDir: hub(toOld).replaceAll("\\", "/") });
    expect(sendNotesBeforeOpen(toOld, old.machineId)).toBe(false);
    expect(sendNotes(old.machineId, toOld.id, { "a.md": "a" })).toBe(false);
    await expect(requestNotes(old.machineId, toOld.id, 1000)).rejects.toThrow("Old Mac's runner 0.6.2 can't send notes");
    expect(old.got.some((f) => f.t === "notes_get" || f.t === "notes_put")).toBe(false);
  });

  it("requestNotes: an error answer, no answer in time, an offline machine; a failed fetch leaves the notes with why", async () => {
    const mac = await fakeRunner("Error Mac", "0.7.0", (task, id) => (task === "t_slow" ? null : { t: "notes", id, files: {}, error: "Couldn't read /tmp/dull-notes/x: EACCES" }));
    await expect(requestNotes(mac.machineId, "t_err", 5000)).rejects.toThrow("Error Mac: Couldn't read /tmp/dull-notes/x: EACCES");
    await expect(requestNotes(mac.machineId, "t_slow", 50)).rejects.toThrow("Error Mac didn't send the notes within 0 s");
    await expect(requestNotes("m_nope", "t_x", 50)).rejects.toThrow("m_nope is offline");
    expect(sendNotes("m_nope", "t_x", {})).toBe(false);

    const t = landedTask("Fails", { from: mac.machineId, to: LOCAL_MACHINE }, "p_nc");
    startCarry(t.id);
    await vi.waitFor(() => expect(settled).toContain(t.id));
    expect(t.migration).toMatchObject({ notes: "left", notesWhy: "Error Mac: Couldn't read /tmp/dull-notes/x: EACCES" });
    expect(notesDelta(t)).toEqual({ state: "left", why: t.migration!.notesWhy, fromDir: remoteNotesDir(t.id) });
  });

  it("a source offline at land but seen lately (the server just booted) is waited for, then fetched once it connects", async () => {
    const paired = pairOnly("Blip Mac", "0.7.0");
    expect(machineSeenLately(paired.machineId)).toBe(true); // this server booted moments ago
    expect(machineSeenLately(paired.machineId, Date.now() + 10 * 60_000)).toBe(false); // long gone, never seen
    expect(machineSeenLately("m_nope")).toBe(false);
    const t = landedTask("Blip", { from: paired.machineId, to: LOCAL_MACHINE }, "p_nc");
    startCarry(t.id);
    expect(t.migration?.notes).toBe("carrying");
    expect(carrying(t.id)).toBe(true);
    await fakeRunner("Blip Mac", "0.7.0", (task, id) => ({ t: "notes", id, files: { "n.md": `back for ${task}` } }), paired);
    await vi.waitFor(() => expect(settled).toContain(t.id));
    expect(t.migration?.notes).toBe("carried");
    expect(readNotes(hub(t)).files).toEqual({ "n.md": `back for ${t.id}` });
  });

  it("after a restart (carrying on disk, nothing in flight) carrying() fetches again; a cancelled migration takes nothing", async () => {
    const mac = await fakeRunner("Restart Mac", "0.7.0", (task, id) => ({ t: "notes", id, files: { "n.md": `notes of ${task}` } }));
    const t = landedTask("Restarted", { from: mac.machineId, to: LOCAL_MACHINE, notes: "carrying" }, "p_nc");
    expect(carrying(t.id)).toBe(true); // resumed: the source is online, asked again
    await vi.waitFor(() => expect(settled).toContain(t.id));
    expect(t.migration?.notes).toBe("carried");
    expect(readNotes(hub(t)).files).toEqual({ "n.md": `notes of ${t.id}` });

    const c = landedTask("Cancelled", { from: mac.machineId, to: LOCAL_MACHINE }, "p_nc");
    startCarry(c.id);
    delete c.migration; // cancelled before the answer arrived
    expect(carrying(c.id)).toBe(false);
    await vi.waitFor(() => expect(mac.got.filter((f) => f.t === "notes_get" && f.task === c.id)).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 50));
    expect(settled).not.toContain(c.id);
    expect(fs.existsSync(hub(c))).toBe(false);
  });
});
