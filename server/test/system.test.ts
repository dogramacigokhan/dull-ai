// PC stats: downsampling into the 10m/1h/24h ring buffers, typeperf columns, process -> task attribution; paired machines'
// samples: the untrusted frame's validation and the 10-minute window.
import { describe, expect, it } from "vitest";
import type { SystemSample } from "../../shared/types.ts";
import {
  attributeProcesses, averageSamples, createHistory, forgetMachineSamples, machineHistories, parseIoregDiskBytes, recordMachineSample, toMachineSample, typeperfColumns, type Proc,
} from "../src/system.ts";

const sample = (i: number, extra: Partial<SystemSample> = {}): SystemSample => ({
  at: new Date(Date.UTC(2026, 10, 13, 14, 0, i * 2)).toISOString(), cpu: i * 10, cores: [i, i * 2], memUsed: 100 * i, memTotal: 1000,
  diskRead: i, diskWrite: 2 * i, netDown: 3 * i, netUp: 4 * i, ...extra,
});

describe("averageSamples", () => {
  it("averages every number, cores per index, and keeps the last time", () => {
    const p = averageSamples([sample(1), sample(2), sample(3)]);
    expect(p).toMatchObject({ at: sample(3).at, cpu: 20, cores: [2, 4], memUsed: 200, memTotal: 1000, diskRead: 2, diskWrite: 4, netDown: 6, netUp: 8 });
  });
  it("averages GPU fields over the samples that have them, and leaves them out when none do", () => {
    expect(averageSamples([sample(1, { gpu: 10, vramUsed: 4 }), sample(2), sample(3, { gpu: 30, vramUsed: 8 })])).toMatchObject({ gpu: 20, vramUsed: 6 });
    expect(averageSamples([sample(1), sample(2)])).not.toHaveProperty("gpu");
  });
});

describe("createHistory", () => {
  const ranges = { "10m": { every: 1, keep: 4 }, "1h": { every: 2, keep: 2 }, "24h": { every: 3, keep: 2 } };
  it("keeps raw samples for 10m and averaged points for the coarser ranges, capped to their size", () => {
    const h = createHistory(ranges);
    for (let i = 1; i <= 7; i++) h.add(sample(i));
    expect(h.get("10m").map((s) => s.cpu)).toEqual([40, 50, 60, 70]); // last 4 raw
    expect(h.get("1h").map((s) => s.cpu)).toEqual([35, 55]); // (3,4) (5,6); 7 still pending; (1,2) dropped
    expect(h.get("24h").map((s) => s.cpu)).toEqual([20, 50]); // (1,2,3) (4,5,6)
    expect(h.get("1h")[1].at).toBe(sample(6).at);
  });
  it("hands out copies", () => {
    const h = createHistory(ranges);
    h.add(sample(1));
    h.get("10m").pop();
    expect(h.get("10m")).toHaveLength(1);
  });
});

describe("typeperfColumns", () => {
  it("maps counters to fields and sums network adapters", () => {
    const header = '"(PDH-CSV 4.0)","\\\\PC\\PhysicalDisk(_Total)\\Disk Read Bytes/sec","\\\\PC\\PhysicalDisk(_Total)\\Disk Write Bytes/sec",' +
      '"\\\\PC\\Network Interface(A)\\Bytes Received/sec","\\\\PC\\Network Interface(B)\\Bytes Received/sec","\\\\PC\\Network Interface(A)\\Bytes Sent/sec"';
    expect(typeperfColumns(header)).toEqual([null, "diskRead", "diskWrite", "netDown", "netDown", "netUp"]);
  });
});

describe("parseIoregDiskBytes (macOS)", () => {
  it("sums every disk driver's Bytes (Read) / Bytes (Write); null without any", () => {
    const driver = (r: number, w: number) => `+-o IOBlockStorageDriver  <class IOBlockStorageDriver, id 0x1000002a1, registered, matched, active, busy 0 (0 ms), retain 7>
    {
      "Statistics" = {"Operations (Write)"=1200,"Latency Time (Write)"=0,"Bytes (Read)"=${r},"Errors (Write)"=0,"Total Time (Read)"=987,"Bytes (Write)"=${w},"Operations (Read)"=300}
    }`;
    expect(parseIoregDiskBytes(`${driver(1000, 2000)}
${driver(5, 7)}`)).toEqual({ read: 1005, write: 2007 });
    expect(parseIoregDiskBytes("")).toBeNull();
    expect(parseIoregDiskBytes("+-o IOBlockStorageDriver <class IOBlockStorageDriver>")).toBeNull();
  });
});

describe("attributeProcesses", () => {
  const SERVER = 100;
  const proc = (pid: number, parentPid: number, name: string, command = ""): Proc => ({ pid, parentPid, name, command, cpu: 1, mem: 1 });
  const procs = [
    proc(1, SERVER, "claude.exe", "C:\\claude.exe --resume sess-a"),
    proc(2, 1, "bash.exe", "bash -c npm test"),
    proc(3, 2, "node.exe", "node vitest"),
    proc(4, SERVER, "claude.exe", "C:\\claude.exe"),
    proc(5, 77, "node.exe", "node D:\\Projects\\MyApp\\scripts\\dev.js"),
    proc(6, 77, "Unity.exe", "Unity.exe -projectPath D:/Projects/MyGame"),
  ];
  const tasks = [
    { id: "a", projectPath: "D:/Projects/MyGame", sessionId: "sess-a" },
    { id: "b", projectPath: "D:/Projects/MyApp", sessionId: null },
  ];
  it("matches claude/node command lines by session id or project path, and descendants inherit", () => {
    const m = attributeProcesses(procs, tasks, SERVER);
    expect(Object.fromEntries(m)).toEqual({ 1: "a", 2: "a", 3: "a", 5: "b" }); // 4: unknown claude, 6: not an agent process
  });
  it("gives a process in a worktree to its task, not to the main checkout's task listed first", () => {
    const wt = [proc(1, 77, "node.exe", "node /Users/me/App/.claude/worktrees/fix-x/dev.js"), proc(2, 77, "node.exe", "node /Users/me/App/dev.js")];
    const m = attributeProcesses(wt, [{ id: "main", projectPath: "/Users/me/App", sessionId: null }, { id: "wt", projectPath: "/Users/me/App/.claude/worktrees/fix-x", sessionId: null }], SERVER);
    expect(Object.fromEntries(m)).toEqual({ 1: "wt", 2: "main" });
  });
  it("gives the server's own agent children to the only live task", () => {
    const m = attributeProcesses(procs, [{ id: "b", projectPath: "D:/Projects/MyApp", sessionId: null }], SERVER);
    expect(m.get(1)).toBe("b");
    expect(m.get(4)).toBe("b");
    expect(m.get(3)).toBe("b");
    expect(m.has(6)).toBe(false);
  });
});

describe("paired machines' samples", () => {
  const AT = "2026-11-15T10:00:00.000Z";
  const raw = { cpu: 12.34, threads: 10, memUsed: 8e9, memTotal: 16e9, disk: 1234.6, netDown: 500, netUp: 20, uptimeS: 3600 };
  it("toMachineSample keeps a valid frame (stamped, cpu one decimal, sizes whole) and nothing else", () => {
    expect(toMachineSample({ ...raw, extra: "x", at: "spoofed" }, AT)).toEqual({ ...raw, at: AT, cpu: 12.3, disk: 1235 });
    const s = toMachineSample({ ...raw, cpu: 250, memUsed: 20e9, disk: -1, netDown: "5", netUp: Number.NaN }, AT);
    expect(s).toEqual({ at: AT, cpu: 100, threads: 10, memUsed: 16e9, memTotal: 16e9, uptimeS: 3600 }); // clamped; bad optionals left out
  });
  it("toMachineSample refuses frames missing or breaking a required field", () => {
    for (const bad of [null, [], "x", { ...raw, cpu: undefined }, { ...raw, threads: 2.5 }, { ...raw, threads: 0 }, { ...raw, memTotal: 0 },
      { ...raw, memUsed: Infinity }, { ...raw, uptimeS: -1 }]) expect(toMachineSample(bad, AT)).toBeNull();
  });
  it("keeps 10 minutes per machine; machines without samples are left out; removal forgets them", () => {
    const t0 = Date.parse(AT);
    expect(recordMachineSample("m_x", { cpu: 1 }, t0)).toBeNull();
    recordMachineSample("m_x", raw, t0);
    recordMachineSample("m_x", { ...raw, cpu: 50 }, t0 + 9 * 60_000);
    recordMachineSample("m_y", raw, t0);
    expect(machineHistories(t0 + 9 * 60_000).m_x?.map((s) => s.cpu)).toEqual([12.3, 50]);
    const later = machineHistories(t0 + 15 * 60_000);
    expect(later.m_x?.map((s) => s.cpu)).toEqual([50]);
    expect(later).not.toHaveProperty("m_y");
    forgetMachineSamples("m_x");
    expect(machineHistories(t0 + 9 * 60_000)).toEqual({});
  });
});
