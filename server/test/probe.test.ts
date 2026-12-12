// probe.ts: the server's own short bash runs (repo probe, machine check): the head cut, the check's text, and real runs
// on this PC (Git Bash / bash).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { LOCAL_MACHINE } from "../../shared/runner.ts";
import { capOutput, checkResult, failWhy, PROBE_MAX, probeScript, runProbe } from "../src/probe.ts";
import { gitBash } from "../src/scripts.ts";

describe("probeScript / capOutput", () => {
  it("cuts a head probe's output at its source; a tail one runs as written", () => {
    expect(probeScript("echo a\r\necho b", "head")).toBe(`{\necho a\necho b\n} 2>&1 | head -c ${PROBE_MAX}\n`);
    expect(probeScript("echo a")).toBe("echo a\n");
  });
  it("keeps the start or the end", () => {
    const long = "a".repeat(PROBE_MAX) + "b".repeat(10);
    expect(capOutput(long, "head")).toBe("a".repeat(PROBE_MAX));
    expect(capOutput(long, "tail").endsWith("b".repeat(10))).toBe(true);
    expect(capOutput("short", "head")).toBe("short");
  });
});

describe("checkResult", () => {
  it("ok: the output's tail", () => {
    expect(checkResult("bun tools/doctor.mjs", { ok: true, exitCode: 0, output: "chrome: ok\npython: missing\n" }, 60))
      .toEqual({ command: "bun tools/doctor.mjs", ok: true, output: "chrome: ok\npython: missing" });
  });
  it("failed: why, then what it printed; never ran: the reason", () => {
    expect(checkResult("x", { ok: false, exitCode: 1, output: "bun: not found" }, 60).output).toBe("exit 1: bun: not found");
    expect(checkResult("x", { ok: false, exitCode: null, output: "", timedOut: true }, 60).output).toBe("timed out after 60 s");
    expect(checkResult("x", { ok: false, exitCode: null, output: "Mac is offline" }, 60)).toEqual({ command: "x", ok: false, output: "Mac is offline" });
    expect(failWhy({ ok: true, exitCode: 0, output: "" }, 5)).toBe("");
  });
});

describe.skipIf(!gitBash())("runProbe on this PC", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dull-probe-"));
  it("runs in the folder and reports the exit code", async () => {
    fs.writeFileSync(path.join(dir, "marker.txt"), "x");
    const r = await runProbe(LOCAL_MACHINE, dir, "ls; echo done; exit 3", 10);
    expect(r).toMatchObject({ ok: false, exitCode: 3 });
    expect(r.output).toContain("marker.txt");
    expect(r.output).toContain("done");
  });
  it("head: stderr too, exit 0", async () => {
    const r = await runProbe(LOCAL_MACHINE, dir, "echo @head abc >&2; echo @branch main", 10, { keep: "head" });
    expect(r.ok).toBe(true);
    expect(r.output).toContain("@head abc");
    expect(r.output).toContain("@branch main");
  });
  it("times out", async () => {
    const r = await runProbe(LOCAL_MACHINE, dir, "sleep 5", 1);
    expect(r).toMatchObject({ ok: false, timedOut: true });
  }, 10_000);
  it("a missing folder never runs", async () => {
    const r = await runProbe(LOCAL_MACHINE, path.join(dir, "nope"), "echo hi", 5);
    expect(r).toEqual({ ok: false, exitCode: null, output: `Folder not found: ${path.join(dir, "nope")}` });
  });
});
