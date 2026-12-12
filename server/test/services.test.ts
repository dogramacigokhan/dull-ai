import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Task, TaskService } from "../../shared/types.ts";
import { taskRef } from "../../shared/taskRef.ts";
import { db, draftTask, notesDir, saveTask, updateTask } from "../src/store.ts";
import { listText, portHolder, serviceTools, startInputError } from "../src/services.ts";

const T0 = "2026-11-25T10:00:00.000Z";
const svc = (over: Partial<TaskService> = {}): TaskService =>
  ({ name: "metro", command: "sleep 30", cwd: "/w", pid: 11, log: "/n/metro.log", state: "running", startedAt: T0, ...over });

describe("startInputError", () => {
  it("accepts a plain name, command and port", () => {
    expect(startInputError({ name: "metro.8081_a-b", command: "npm start", port: 8081 })).toBeNull();
    expect(startInputError({ name: "x", command: "sleep 1" })).toBeNull();
  });
  it("refuses a bad name", () => {
    for (const name of ["Bad Name", "-metro", "", "a".repeat(41), "a/b"])
      expect(startInputError({ name, command: "sleep 1" })).toContain("isn't a service name");
  });
  it("refuses an empty or too long command", () => {
    expect(startInputError({ name: "x", command: "  " })).toBe("The command is empty.");
    expect(startInputError({ name: "x", command: "x".repeat(2001) })).toContain("longer than 2000");
  });
  it("refuses a bad port", () => {
    for (const port of [0, 65536, 80.5, -1]) expect(startInputError({ name: "x", command: "sleep 1", port })).toContain("isn't a port");
  });
});

describe("portHolder", () => {
  it("finds the running service of any task on that port, ignoring ended ones", () => {
    const a = draftTask("A", "", null);
    a.services = [svc({ name: "old", port: 8081, state: "exited" })];
    const b = draftTask("B", "", null);
    b.services = [svc({ name: "web", port: 9000 }), svc({ name: "metro", port: 8081 })];
    expect(portHolder([a, b], 8081)).toEqual({ task: b, service: b.services[1] });
    expect(portHolder([a, b], 1234)).toBeNull();
    expect(portHolder([a], 8081)).toBeNull();
  });
});

describe("listText", () => {
  it("puts running services first, each with its log's last lines", () => {
    const text = listText(
      [svc({ name: "old", state: "exited", exitCode: 1, endedAt: T0 }), svc({ port: 8081 })],
      { metro: ["Bundling", "Ready"], old: [] },
    );
    expect(text.indexOf("metro: running (pid 11, port 8081)")).toBe(0);
    expect(text).toContain("  log: /n/metro.log\n  last lines:\n    Bundling\n    Ready\n\nold: exited (code 1)");
    expect(text.split("old:")[1]).not.toContain("last lines");
  });
  it("says so when there are none", () => {
    expect(listText([], {})).toBe("No services. Start one with service_start.");
  });
});

describe.skipIf(process.platform === "win32")("service tools", () => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "dull-services-"));
  const servers: net.Server[] = [];

  const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
  const listen = (port = 0) => new Promise<net.Server>((resolve) => {
    const s = net.createServer();
    s.listen(port, "127.0.0.1", () => resolve(s));
  });
  const freePort = async () => {
    const s = await listen();
    const port = (s.address() as net.AddressInfo).port;
    await new Promise((r) => s.close(r));
    return port;
  };
  function task(title: string): Task {
    const t = draftTask(title, "", null);
    t.folder = work;
    t.status = "running";
    return saveTask(t);
  }
  async function call(t: Task, name: string, args: Record<string, unknown> = {}) {
    const r = await serviceTools(t.id).find((x) => x.name === name)!.handler(args as never, {});
    return { error: r.isError === true, text: (r.content[0] as { text: string }).text };
  }
  const rec = (t: Task, name: string) => t.services?.find((s) => s.name === name);

  beforeEach(() => { db.tasks = []; });
  afterEach(async () => {
    for (const s of db.tasks.flatMap((t) => t.services ?? []))
      if (s.state === "running") try { process.kill(-s.pid, "SIGKILL"); } catch {}
    await Promise.all(servers.splice(0).map((s) => new Promise((r) => s.close(r))));
  });
  afterAll(() => fs.rmSync(work, { recursive: true, force: true }));

  it("starts a process, records it running and logs to the task's notes folder", async () => {
    const t = task("A");
    const r = await call(t, "service_start", { name: "sleeper", command: "echo \"hello $DULL_SERVICE\"; sleep 30" });
    const s = rec(t, "sleeper")!;
    expect(r.error).toBe(false);
    expect(r.text).toContain(`Started sleeper (pid ${s.pid}). Log: ${s.log}.`);
    expect(s).toMatchObject({ state: "running", cwd: work, log: path.join(notesDir(t.id), "services", "sleeper.log") });
    expect(alive(s.pid)).toBe(true);
    const log = fs.readFileSync(s.log, "utf8");
    expect(log).toMatch(/^--- \S+ service_start sleeper: echo "hello \$DULL_SERVICE"; sleep 30 \(cwd .+\)\n/);
    expect(log).toContain("hello sleeper\n");
  });

  it("lists it with its state, pid, log path and last lines", async () => {
    const t = task("A");
    await call(t, "service_start", { name: "sleeper", command: "echo ready; sleep 30" });
    const s = rec(t, "sleeper")!;
    const r = await call(t, "service_list");
    expect(r.text).toMatch(new RegExp(`^sleeper: running \\(pid ${s.pid}\\) since \\d\\d:\\d\\d\n`));
    expect(r.text).toContain(`  log: ${s.log}\n  last lines:\n`);
    expect(r.text).toContain("    ready");
  });

  it("refuses a second start on the port of a running service, of this task or another, and on a foreign listener", async () => {
    const a = task("A");
    const port = await freePort();
    expect((await call(a, "service_start", { name: "web", command: "sleep 30", port })).error).toBe(false);
    const pid = rec(a, "web")!.pid;
    const same = await call(a, "service_start", { name: "web2", command: "sleep 30", port });
    expect(same).toEqual({ error: true, text: `Port ${port} is held by service web of this task (pid ${pid}). Nothing was started.` });
    const b = task("B");
    const other = await call(b, "service_start", { name: "web", command: "sleep 30", port });
    expect(other.text).toBe(`Port ${port} is held by service web of ${taskRef(a.num)} (pid ${pid}). Nothing was started.`);
    const foreign = await listen();
    servers.push(foreign);
    const busy = (foreign.address() as net.AddressInfo).port;
    const held = await call(b, "service_start", { name: "other", command: "sleep 30", port: busy });
    expect(held).toEqual({ error: true, text: `Port ${busy} is in use by another process: stop it or pick another port. Nothing was started.` });
    expect(rec(a, "web2")).toBeUndefined();
    expect(b.services ?? []).toEqual([]);
  });

  it("matches names case-insensitively: a running metro refuses Metro, and service_stop METRO stops it", async () => {
    const t = task("A");
    expect((await call(t, "service_start", { name: "metro", command: "sleep 30" })).error).toBe(false);
    const pid = rec(t, "metro")!.pid;
    expect(await call(t, "service_start", { name: "Metro", command: "sleep 30" }))
      .toEqual({ error: true, text: `metro is already running (pid ${pid}): stop it first, or pick another name. Nothing was started.` });
    expect(t.services!.map((s) => s.name)).toEqual(["metro"]);
    expect(await call(t, "service_stop", { name: "METRO" })).toEqual({ error: false, text: `Stopped metro (pid ${pid}).` });
    expect(rec(t, "metro")).toMatchObject({ state: "stopped", stoppedBy: "service_stop" });
    await expect.poll(() => alive(pid), { timeout: 2000, interval: 50 }).toBe(false);
  });

  it("stops the task's services when the task is done", async () => {
    const t = task("A");
    await call(t, "service_start", { name: "sleeper", command: "sleep 30" });
    const pid = rec(t, "sleeper")!.pid;
    updateTask(t.id, (x) => { x.status = "done"; });
    await expect.poll(() => rec(t, "sleeper")!.state, { timeout: 3000, interval: 50 }).toBe("stopped");
    expect(rec(t, "sleeper")).toMatchObject({ stoppedBy: "the task ended", endedAt: expect.any(String) });
    await expect.poll(() => alive(pid), { timeout: 2000, interval: 50 }).toBe(false);
  });
});
