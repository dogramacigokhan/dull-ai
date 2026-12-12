// The runner on every OS (runner/src/install.ts, legacy.ts): profiles and their names, the service it runs as, the systemd
// unit and scheduled task definitions and their status parsers, the command wrapper, setup's args. The server's one-line
// installer (server/src/runnerInstall.ts): url / profile checks, quoting into the scripts, the routes.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import express, { type NextFunction, type Request, type Response } from "express";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  buildSystemdUnit, buildTaskScript, buildWrapper, defaultName, onPath, parseSetupArgs, parseSystemctlShow, parseTaskQuery, pickProfile,
  profileRootProblem, psQuote, runnerNames, runningService, serviceNameOn, shQuote, systemdQuote, taskQueryScript, taskRegisterScript,
  taskStopScript,
} from "../../runner/src/install.ts";
import { installedLabel, labelsFor, LEGACY_LABEL, pickHome, serviceFiles } from "../../runner/src/legacy.ts";
import { fillInstaller, installerArgs, installRoutes, safeServerUrl } from "../src/runnerInstall.ts";
import { HttpError } from "../src/util.ts";

describe("profiles", () => {
  it("--profile <name>, --profile=<name> anywhere, taken out of the args; else DULL_RUNNER_PROFILE; none = the default runner", () => {
    expect(pickProfile(["status", "--profile", "work"], {})).toEqual({ profile: "work", args: ["status"] });
    expect(pickProfile(["--profile=home-2", "init", "--name", "Mac"], {})).toEqual({ profile: "home-2", args: ["init", "--name", "Mac"] });
    expect(pickProfile(["run"], { DULL_RUNNER_PROFILE: "work" })).toEqual({ profile: "work", args: ["run"] });
    expect(pickProfile(["run", "--profile", "home"], { DULL_RUNNER_PROFILE: "work" }).profile).toBe("home");
    expect(pickProfile(["run"], { DULL_RUNNER_PROFILE: "" })).toEqual({ profile: null, args: ["run"] });
  });
  it("refuses a bad or empty name", () => {
    for (const bad of ["Work", "a b", "../x", "x".repeat(21), "w_1"]) expect(() => pickProfile(["--profile", bad], {})).toThrow(/1 to 20 lowercase/);
    expect(() => pickProfile(["--profile"], {})).toThrow(/needs a name/);
    expect(() => pickProfile([], { DULL_RUNNER_PROFILE: "Bad!" })).toThrow(/1 to 20 lowercase/);
  });
  it("no profile = exactly the names every install had; a profile gets its own", () => {
    expect(runnerNames(null)).toEqual({
      profile: null, home: ".dull-runner", install: "dull-runner", wrapper: "dull-runner", label: "com.dull.runner", logs: "dull-runner",
      unit: "dull-runner", task: "Dull Runner",
    });
    expect(runnerNames("work")).toEqual({
      profile: "work", home: ".dull-runner-work", install: "dull-runner-work", wrapper: "dull-runner-work", label: "com.dull.runner.work",
      logs: "dull-runner-work", unit: "dull-runner-work", task: "Dull Runner (work)",
    });
    expect([serviceNameOn("darwin", runnerNames("w")), serviceNameOn("linux", runnerNames("w")), serviceNameOn("win32", runnerNames("w"))])
      .toEqual(["com.dull.runner.w", "dull-runner-w", "Dull Runner (w)"]);
  });
  it("a profile's home, LaunchAgent labels and logs; DULL_RUNNER_HOME still wins; the default runner keeps its pre-Dull fallbacks", () => {
    const me = "/Users/me";
    const none = () => false;
    expect(pickHome({}, me, none, "work")).toEqual({ dir: path.join(me, ".dull-runner-work"), fromEnv: false, note: "profile work" });
    expect(pickHome({ DULL_RUNNER_HOME: "/h" }, me, none, "work").dir).toBe("/h");
    expect(pickHome({}, me, (p) => p === path.join(me, ".routines-runner"), null).dir).toBe(path.join(me, ".routines-runner"));
    expect(labelsFor("com.dull.runner.work", "work")).toEqual(["com.dull.runner.work"]);
    expect(labelsFor("com.dull.runner", null)).toEqual(["com.dull.runner", LEGACY_LABEL]);
    expect(installedLabel((l) => l === LEGACY_LABEL, labelsFor("com.dull.runner.work", "work"))).toBeNull();
    expect(serviceFiles("com.dull.runner.work", me, "dull-runner-work").logs).toBe(path.join(me, "Library", "Logs", "dull-runner-work"));
  });
  it("a profile runs only from its own install folder (else it would update another install); no profile: anywhere", () => {
    const same = (a: string, b: string) => a === b;
    const base = { root: "/Users/me/dull-runner", expected: "/Users/me/dull-runner-work", checkout: false, same };
    expect(profileRootProblem({ ...base, profile: "work" })).toMatch(/profile work runs from \/Users\/me\/dull-runner, not its own install folder .*\?profile=work/);
    expect(profileRootProblem({ ...base, profile: "work", root: "/Users/me/dull-runner-work" })).toBeNull();
    expect(profileRootProblem({ ...base, profile: null })).toBeNull();
    expect(profileRootProblem({ ...base, profile: "work", checkout: true })).toBeNull();
  });
});

describe("runningService (it may update itself)", () => {
  it("DULL_RUNNER_SERVICE naming one of its services; on macOS launchd's XPC_SERVICE_NAME too (older plists)", () => {
    expect(runningService({ DULL_RUNNER_SERVICE: "dull-runner" }, "linux", ["dull-runner"])).toBe("dull-runner");
    expect(runningService({ DULL_RUNNER_SERVICE: "Dull Runner" }, "win32", ["Dull Runner (work)"])).toBeNull(); // the default runner's, inherited by an agent
    expect(runningService({ XPC_SERVICE_NAME: "com.routines.runner" }, "darwin", ["com.dull.runner", "com.routines.runner"])).toBe("com.routines.runner");
    expect(runningService({ XPC_SERVICE_NAME: "dull-runner" }, "linux", ["dull-runner"])).toBeNull();
    expect(runningService({}, "darwin", ["com.dull.runner"])).toBeNull();
  });
});

describe("systemd user unit", () => {
  const input = { name: "dull-runner-work", bin: "/home/me/.bun/bin/bun", main: "/home/me/dull-runner-work/runner/src/main.ts", root: "/home/me/dull-runner-work", profile: "work" };
  it("bun main.ts run, restarted 10 s after it exits, its name and profile in the env, enabled for the user's session", () => {
    const unit = buildSystemdUnit({ ...input, path: "/home/me/.bun/bin:/usr/bin" });
    expect(unit).toContain('ExecStart="/home/me/.bun/bin/bun" "/home/me/dull-runner-work/runner/src/main.ts" run');
    expect(unit).toContain("WorkingDirectory=/home/me/dull-runner-work");
    expect(unit).toContain('Environment="DULL_RUNNER_SERVICE=dull-runner-work"');
    expect(unit).toContain('Environment="DULL_RUNNER_PROFILE=work"');
    expect(unit).toContain('Environment="PATH=/home/me/.bun/bin:/usr/bin"');
    expect(unit).toMatch(/Restart=always\nRestartSec=10\n/);
    expect(unit).toMatch(/\[Install\]\nWantedBy=default.target\n$/);
    expect(buildSystemdUnit({ ...input, profile: null, name: "dull-runner" })).not.toContain("DULL_RUNNER_PROFILE");
  });
  it("quotes values: backslash and double quote escaped, % doubled, $ doubled in ExecStart; no line breaks", () => {
    expect(systemdQuote('a"b\\c%d$e')).toBe('"a\\"b\\\\c%%d$e"');
    expect(systemdQuote("/x/$HOME", true)).toBe('"/x/$$HOME"');
    expect(() => buildSystemdUnit({ ...input, root: "/a\nExecStartPre=/bin/evil" })).toThrow(/line break/);
  });
  it("status from systemctl show", () => {
    expect(parseSystemctlShow("LoadState=loaded\nActiveState=active\nSubState=running\nMainPID=4242\nExecMainStatus=0\n"))
      .toEqual({ state: "active (running)", pid: 4242, lastExit: null });
    expect(parseSystemctlShow("LoadState=loaded\nActiveState=failed\nSubState=failed\nMainPID=0\nExecMainStatus=1"))
      .toEqual({ state: "failed", pid: null, lastExit: "1" });
    expect(parseSystemctlShow("LoadState=not-found\nActiveState=inactive")).toBe("not installed");
  });
});

describe("Windows scheduled task", () => {
  const t = {
    name: "Dull Runner (work)", bin: "C:\\Users\\me O'Neil\\.bun\\bin\\bun.exe", main: "C:\\Users\\me O'Neil\\dull-runner-work\\runner\\src\\main.ts",
    root: "C:\\Users\\me O'Neil\\dull-runner-work", profile: "work", log: "C:\\Users\\me O'Neil\\.dull-runner-work\\logs\\runner.log",
    pidFile: "C:\\Users\\me O'Neil\\.dull-runner-work\\service.pid",
  };
  it("the loop script: env, the runner through cmd with its log appended, its pid recorded, started again 10 s after it exits", () => {
    const script = buildTaskScript(t);
    expect(script).toContain("$env:DULL_RUNNER_SERVICE = 'Dull Runner (work)'");
    expect(script).toContain("$env:DULL_RUNNER_PROFILE = 'work'");
    expect(script).toContain(`-ArgumentList '/d /s /c ""C:\\Users\\me O''Neil\\.bun\\bin\\bun.exe" "C:\\Users\\me O''Neil\\dull-runner-work\\runner\\src\\main.ts" run >> "C:\\Users\\me O''Neil\\.dull-runner-work\\logs\\runner.log" 2>&1"'`);
    expect(script).toContain("Set-Content -LiteralPath 'C:\\Users\\me O''Neil\\.dull-runner-work\\service.pid' -Value $p.Id");
    expect(script).toMatch(/while \(\$true\) \{[\s\S]*WaitForExit\(\)\r\n {2}Start-Sleep -Seconds 10\r\n\}/);
    expect(() => buildTaskScript({ ...t, bin: 'C:\\a"b\\bun.exe' })).toThrow(/double quote/);
  });
  it("register (at logon, hidden, restart on failure), stop (only this install's runner), query", () => {
    const reg = taskRegisterScript({ task: t.name, script: "C:\\Users\\me\\.dull-runner\\service.ps1", root: "C:\\Users\\me\\dull-runner" });
    expect(reg).toContain(`-Argument '-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "C:\\Users\\me\\.dull-runner\\service.ps1"'`);
    expect(reg).toContain("New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME");
    expect(reg).toContain("-RestartCount 999");
    expect(reg).toContain("Register-ScheduledTask -TaskName 'Dull Runner (work)'");
    const stop = taskStopScript({ task: t.name, pidFile: t.pidFile, main: t.main, stopTask: true });
    expect(stop).toContain("Stop-ScheduledTask -TaskName 'Dull Runner (work)'");
    expect(stop).toContain(`$c.CommandLine.Contains('C:\\Users\\me O''Neil\\dull-runner-work\\runner\\src\\main.ts')`);
    expect(stop).toContain("taskkill.exe /PID ([int]$id) /T /F");
    expect(taskStopScript({ task: t.name, pidFile: t.pidFile, main: t.main, stopTask: false })).not.toContain("Stop-ScheduledTask");
    expect(taskQueryScript({ task: t.name, pidFile: t.pidFile, main: t.main })).toContain("'{0}|{1}|{2}' -f $t.State, $alive, $id");
  });
  it("status from the query", () => {
    expect(parseTaskQuery("none\r\n")).toBe("not installed");
    expect(parseTaskQuery("Running|True|4242\r\n")).toEqual({ state: "running", pid: 4242, lastExit: null });
    expect(parseTaskQuery("Running|False|4242")).toMatchObject({ state: expect.stringMatching(/^starting/), pid: null });
    expect(parseTaskQuery("Ready|False|")).toMatchObject({ state: "not running (task ready)" });
  });
  it("psQuote and shQuote", () => {
    expect(psQuote("it's")).toBe("'it''s'");
    expect(shQuote("it's")).toBe(`'it'\\''s'`);
  });
});

/** Whether a POSIX sh runs here (Git Bash on Windows). */
const sh = spawnSync("sh", ["-c", "echo ok"], { encoding: "utf8" }).stdout?.trim() === "ok";

describe("the command wrapper and setup", () => {
  it("sh: pins the profile (or clears it), execs bun main.ts with the args", () => {
    const w = buildWrapper({ windows: false, bin: "/home/me/.bun/bin/bun", main: "/home/me/dull-runner-work/runner/src/main.ts", profile: "work" });
    expect(w).toMatch(/^#!\/bin\/sh\n/);
    expect(w).toContain("export DULL_RUNNER_PROFILE='work'\nexec '/home/me/.bun/bin/bun' '/home/me/dull-runner-work/runner/src/main.ts' \"$@\"\n");
    expect(buildWrapper({ windows: false, bin: "/b", main: "/m", profile: null })).toContain("unset DULL_RUNNER_PROFILE\n");
  });
  it.skipIf(!sh)("sh: the wrapper passes every arg through as is", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wrapper-"));
    const file = path.join(dir, "w");
    fs.writeFileSync(file, buildWrapper({ windows: false, bin: "printf", main: "%s|", profile: "work" }).replace(/^exec /m, "exec "));
    const out = spawnSync("sh", [file.replace(/\\/g, "/"), "a b", "$HOME", "x;y"], { encoding: "utf8" }).stdout;
    expect(out).toBe("a b|$HOME|x;y|");
    fs.rmSync(dir, { recursive: true, force: true });
  });
  it("cmd: setlocal, the profile, bun main.ts %*, % doubled", () => {
    const w = buildWrapper({ windows: true, bin: "C:\\Users\\me\\.bun\\bin\\bun.exe", main: "C:\\Users\\100%\\dull-runner\\runner\\src\\main.ts", profile: null });
    expect(w).toBe('@echo off\r\nrem Dull runner command (written by its installer: run the installer again to update or repair it).\r\nsetlocal\r\nset "DULL_RUNNER_PROFILE="\r\n"C:\\Users\\me\\.bun\\bin\\bun.exe" "C:\\Users\\100%%\\dull-runner\\runner\\src\\main.ts" %*\r\n');
  });
  it("onPath: the folder among PATH's (Windows: any case and slash)", () => {
    expect(onPath("/home/me/.local/bin", "/usr/bin:/home/me/.local/bin/", false)).toBe(true);
    expect(onPath("/home/me/.local/bin", "/usr/bin", false)).toBe(false);
    expect(onPath("C:\\Users\\Me\\.local\\bin", "C:\\Windows;c:/users/me/.local/bin\\", true)).toBe(true);
  });
  it("setup args and the default name", () => {
    expect(parseSetupArgs(["--url", "http://192.0.2.10:4280/"])).toEqual({ url: "http://192.0.2.10:4280", name: null });
    expect(parseSetupArgs(["--url=https://pc.example", "--name", "Studio"])).toEqual({ url: "https://pc.example", name: "Studio" });
    expect(() => parseSetupArgs([])).toThrow(/--url is required/);
    expect(() => parseSetupArgs(["--url", "ftp://x"])).toThrow(/Only http/);
    expect(defaultName("my-laptop.local")).toBe("my-laptop");
    expect(defaultName(" ")).toBe("Runner");
  });
});

describe("installer (server)", () => {
  it("safeServerUrl: http(s) host[:port][/path], trailing slashes off; nothing that could leave a quoted string", () => {
    expect(safeServerUrl("http://192.0.2.10:4280/")).toBe("http://192.0.2.10:4280");
    expect(safeServerUrl("https://pc.tail1234.ts.net")).toBe("https://pc.tail1234.ts.net");
    expect(safeServerUrl("http://[fd00::5]:4280")).toBe("http://[fd00::5]:4280");
    expect(safeServerUrl("http://pc.local:4281/dull/")).toBe("http://pc.local:4281/dull");
    for (const bad of ["ftp://x", "http://u:p@x", "http://x/?a=1", "http://x/#f", "javascript:alert(1)", "http://x/'$(id)'", "http://x/$(id)", "not a url"])
      expect(safeServerUrl(bad), bad).toBeNull();
  });
  it("installerArgs: the query's url, else the request's address; a checked profile; 400 otherwise", () => {
    expect(installerArgs({}, "http://192.0.2.10:4280")).toEqual({ url: "http://192.0.2.10:4280", profile: "" });
    expect(installerArgs({ url: "http://pc.local:4280", profile: "work" }, "http://localhost:4280")).toEqual({ url: "http://pc.local:4280", profile: "work" });
    const status = (f: () => unknown) => { try { f(); } catch (e) { return (e as HttpError).status; } return 200; };
    expect(status(() => installerArgs({ url: "http://x/'; rm -rf ~; '" }, "http://ok:1"))).toBe(400);
    expect(status(() => installerArgs({ profile: "a;b" }, "http://ok:1"))).toBe(400);
    expect(status(() => installerArgs({}, "http://bad host"))).toBe(400);
  });
  it("fillInstaller quotes the values for sh and PowerShell (sh: LF line ends)", () => {
    const a = { url: "http://192.0.2.10:4280", profile: "work" };
    expect(fillInstaller("A=__DULL_URL__\r\nB=__DULL_PROFILE__\r\n", "sh", a)).toBe("A='http://192.0.2.10:4280'\nB='work'\n");
    expect(fillInstaller("$a = __DULL_URL__; $b = __DULL_PROFILE__", "ps1", { ...a, profile: "" })).toBe("$a = 'http://192.0.2.10:4280'; $b = ''");
    expect(fillInstaller("x=__DULL_URL__ __DULL_PROFILE__", "sh", { url: "http://x/it's", profile: "" })).toBe(`x='http://x/it'\\''s' ''`);
  });

  let base = "";
  let close = () => {};
  beforeAll(async () => {
    const app = express();
    app.use(installRoutes);
    app.use((err: HttpError, _req: Request, res: Response, _next: NextFunction) => { res.status(err.status ?? 500).json({ error: err.message }); });
    const server = app.listen(0, "127.0.0.1");
    await new Promise((r) => server.once("listening", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    close = () => server.close();
  });
  afterAll(() => close());

  it("serves install.sh / install.ps1 filled in (default: the address it was fetched from), and bootstrap.mjs", async () => {
    const shText = await (await fetch(`${base}/runner/install.sh?profile=work`)).text();
    expect(shText).toMatch(/^#!\/bin\/sh\n/);
    expect(shText).toContain(`DULL_URL='${base}'\nDULL_PROFILE='work'\n`);
    expect(shText).not.toContain("__DULL_");
    expect(shText).not.toContain("\r");
    const ps = await fetch(`${base}/runner/install.ps1?url=${encodeURIComponent("http://pc.local:4280/")}`);
    expect(ps.headers.get("cache-control")).toBe("no-store");
    const psText = await ps.text();
    expect(psText).toContain("$DullUrl = 'http://pc.local:4280'");
    expect(psText).toContain("$DullProfile = ''");
    const boot = await fetch(`${base}/runner/bootstrap.mjs`);
    expect(boot.headers.get("content-type")).toMatch(/javascript/);
    expect(await boot.text()).toContain("bun bootstrap.mjs --url <server url> [--profile <name>]");
    expect((await fetch(`${base}/runner/install.sh?profile=Bad`)).status).toBe(400);
    expect((await fetch(`${base}/runner/install.sh?url=${encodeURIComponent("http://x/$(id)")}`)).status).toBe(400);
  });
  it.skipIf(!sh)("install.sh parses as POSIX sh", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "installer-"));
    const file = path.join(dir, "install.sh");
    fs.writeFileSync(file, await (await fetch(`${base}/runner/install.sh`)).text());
    const r = spawnSync("sh", ["-n", file.replace(/\\/g, "/")], { encoding: "utf8" });
    expect(r.status, r.stderr).toBe(0);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
