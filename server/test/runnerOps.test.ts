// The runner's ops commands (runner/src/install.ts: init args, bundle checks, the self-update decision, LaunchAgent plist,
// launchctl summary, SDK binary), its pre-Dull install decisions (runner/src/legacy.ts: home, LaunchAgent label) and the
// server's bundle filter (server/src/bundle.ts).
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildPlist, decideUpdate, parseInitArgs, parseLaunchctlPrint, parseUpdateArgs, protocolOf, sdkBinaryCandidates, selfUpdateOff, SERVICE_LABEL,
  serviceSummary, validateBundle,
} from "../../runner/src/install.ts";
import { installedLabel, LEGACY_LABEL, pickHome, serviceFiles, serviceNote } from "../../runner/src/legacy.ts";
import { bundlePaths } from "../src/bundle.ts";

const posixAbsolute = (p: string) => p.startsWith("/");

describe("parseInitArgs", () => {
  it("repeated --url and --root, --flag=value, trailing slashes stripped, --force", () => {
    const a = parseInitArgs(
      ["--name", "Mac", "--url", "http://192.0.2.245:4280/", "--url=https://pc.example:4280//", "--root", "/Users/me/Projects/", "--root=/Volumes/Work", "--force"],
      posixAbsolute,
    );
    expect(a).toEqual({
      name: "Mac", urls: ["http://192.0.2.245:4280", "https://pc.example:4280"], roots: ["/Users/me/Projects", "/Volumes/Work"], force: true,
    });
  });
  it("missing pieces, bad URLs, relative roots and unknown flags are errors", () => {
    const ok = ["--name", "Mac", "--url", "http://h:4280", "--root", "/p"];
    expect(parseInitArgs(ok, posixAbsolute).force).toBe(false);
    expect(() => parseInitArgs(ok.slice(2), posixAbsolute)).toThrow(/--name/);
    expect(() => parseInitArgs(["--name", "Mac", "--root", "/p"], posixAbsolute)).toThrow(/--url/);
    expect(() => parseInitArgs(["--name", "Mac", "--url", "http://h"], posixAbsolute)).toThrow(/--root/);
    expect(() => parseInitArgs([...ok, "--root", "Projects"], posixAbsolute)).toThrow(/absolute/);
    expect(() => parseInitArgs([...ok, "--url", "ftp://h"], posixAbsolute)).toThrow(/http/);
    expect(() => parseInitArgs([...ok, "--url", "not a url"], posixAbsolute)).toThrow(/Not a URL/);
    expect(() => parseInitArgs([...ok, "--name"], posixAbsolute)).toThrow(/needs a value/);
    expect(() => parseInitArgs([...ok, "--token", "x"], posixAbsolute)).toThrow(/Unknown/);
  });
  it("no --root = the default root (~/Projects) when one is given; a --root replaces it", () => {
    const base = ["--name", "Mac", "--url", "http://h:4280"];
    expect(parseInitArgs(base, posixAbsolute, "/Users/me/Projects").roots).toEqual(["/Users/me/Projects"]);
    expect(parseInitArgs([...base, "--root", "/Volumes/Work"], posixAbsolute, "/Users/me/Projects").roots).toEqual(["/Volumes/Work"]);
  });
});

describe("parseUpdateArgs", () => {
  it("--force and --into <dir>", () => {
    expect(parseUpdateArgs([])).toEqual({ force: false, into: null });
    expect(parseUpdateArgs(["--into", "/tmp/r", "--force"])).toEqual({ force: true, into: "/tmp/r" });
    expect(() => parseUpdateArgs(["--into"])).toThrow(/folder/);
    expect(() => parseUpdateArgs(["--now"])).toThrow(/Unknown/);
  });
});

describe("validateBundle", () => {
  const files = { "runner/package.json": "{}", "runner/src/main.ts": "", "runner/src/legacy.ts": "", "shared/runner.ts": "", "scripts/creds-guard.mjs": "" };
  const ok = { version: "0.2.0", protocol: 1, files };
  it("accepts a well-formed bundle", () => {
    expect(validateBundle(ok)).toEqual(ok);
  });
  it("accepts shared/package.json (runner 0.2.1+), not other shared files", () => {
    const withPkg = { ...ok, files: { ...files, "shared/package.json": '{"type":"module"}\n' } };
    expect(validateBundle(withPkg)).toEqual(withPkg);
    expect(() => validateBundle({ ...ok, files: { ...files, "shared/types.ts": "" } })).toThrow(/refused path/);
  });
  it("refuses escaping, absolute, backslash, node_modules, dot and other paths", () => {
    for (const bad of ["../x", "runner/../../x", "/etc/passwd", "C:/x", "runner\\src\\x.ts", "runner/node_modules/a.js", "runner/.env", "runner/creds/token", "server/src/index.ts", "data/tasks.json"]) {
      expect(() => validateBundle({ ...ok, files: { ...files, [bad]: "x" } }), bad).toThrow(/refused path/);
    }
  });
  it("refuses non-string contents, a missing version / protocol / files, and a bundle without the runner's two files", () => {
    expect(() => validateBundle({ ...ok, files: { ...files, "runner/src/x.ts": 1 } })).toThrow(/not text/);
    expect(() => validateBundle({ ...ok, version: "" })).toThrow(/version/);
    expect(() => validateBundle({ ...ok, protocol: "1" })).toThrow(/protocol/);
    expect(() => validateBundle({ ...ok, files: [] })).toThrow(/files/);
    expect(() => validateBundle(null)).toThrow();
    const { "runner/src/main.ts": _, ...noMain } = files;
    expect(() => validateBundle({ ...ok, files: noMain })).toThrow(/main\.ts/);
  });
  it("protocolOf reads the installed shared/runner.ts", () => {
    expect(protocolOf("// x\nexport const RUNNER_PROTOCOL = 3;\n")).toBe(3);
    expect(protocolOf(null)).toBe(null);
  });
});

describe("bundlePaths (server)", () => {
  it("only the runner's own files, shared/runner.ts and the guard; nothing the guard protects", () => {
    const got = bundlePaths(
      [
        "runner/src/x.ts", "runner/package.json", "shared/runner.ts", "scripts/creds-guard.mjs",
        "runner/node_modules/ws/index.js", "runner/.env", "runner/creds/token", "runner/src/server.key", "runner/id_rsa",
        "server/src/index.ts", "web/src/main.tsx", "data/tasks.json", "shared/types.ts", "scripts/install-autostart.ps1",
      ],
      "/repo",
    );
    expect(got).toEqual(["runner/package.json", "runner/src/x.ts", "scripts/creds-guard.mjs", "shared/runner.ts"]);
  });
});

describe("buildPlist", () => {
  const input = {
    label: SERVICE_LABEL, bin: "/opt/homebrew/bin/bun", main: "/Users/me/dull-runner/runner/src/main.ts", root: "/Users/me/dull-runner",
    logs: "/Users/me/Library/Logs/dull-runner", home: "/Users/me",
  };
  it("label, bun main.ts run, working dir, keep-alive, throttle, logs, HOME + PATH", () => {
    const xml = buildPlist(input);
    expect(xml).toMatch(/^<\?xml version="1.0" encoding="UTF-8"\?>\n<!DOCTYPE plist/);
    expect(xml).toContain("<key>Label</key>\n  <string>com.dull.runner</string>");
    expect(xml).toContain(
      "<key>ProgramArguments</key>\n  <array>\n    <string>/opt/homebrew/bin/bun</string>\n    <string>/Users/me/dull-runner/runner/src/main.ts</string>\n    <string>run</string>\n  </array>",
    );
    expect(xml).toContain("<key>WorkingDirectory</key>\n  <string>/Users/me/dull-runner</string>");
    expect(xml).toContain("<key>RunAtLoad</key>\n  <true/>");
    expect(xml).toContain("<key>KeepAlive</key>\n  <true/>");
    expect(xml).toContain("<key>ThrottleInterval</key>\n  <integer>10</integer>");
    expect(xml).toContain("<key>StandardOutPath</key>\n  <string>/Users/me/Library/Logs/dull-runner/out.log</string>");
    expect(xml).toContain("<key>StandardErrorPath</key>\n  <string>/Users/me/Library/Logs/dull-runner/err.log</string>");
    expect(xml).toContain("<key>HOME</key>\n    <string>/Users/me</string>");
    expect(xml).toContain("<key>PATH</key>\n    <string>/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>");
    expect(xml).not.toContain("DULL_RUNNER_HOME");
  });
  it("the login shell's PATH when given (else the default)", () => {
    const xml = buildPlist({ ...input, path: "/opt/homebrew/bin:/usr/local/bin:/Users/me/.local/bin:/usr/bin:/bin" });
    expect(xml).toContain("<key>PATH</key>\n    <string>/opt/homebrew/bin:/usr/local/bin:/Users/me/.local/bin:/usr/bin:/bin</string>");
    expect(buildPlist({ ...input, path: " " })).toContain("<string>/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>");
  });
  it("DULL_RUNNER_HOME when given; values are XML-escaped", () => {
    const xml = buildPlist({ ...input, root: "/Users/a&b/<r>", runnerHome: `/Users/me/"rh"'` });
    expect(xml).toContain("<string>/Users/a&amp;b/&lt;r&gt;</string>");
    expect(xml).toContain("<key>DULL_RUNNER_HOME</key>\n    <string>/Users/me/&quot;rh&quot;&apos;</string>");
  });
  it("a pre-Dull LaunchAgent keeps its label when update refreshes its plist", () => {
    expect(buildPlist({ ...input, label: LEGACY_LABEL })).toContain("<key>Label</key>\n  <string>com.routines.runner</string>");
  });
  it("a profile's LaunchAgent carries DULL_RUNNER_PROFILE; the default one doesn't", () => {
    expect(buildPlist({ ...input, label: "com.dull.runner.work", profile: "work" })).toContain("<key>DULL_RUNNER_PROFILE</key>\n    <string>work</string>");
    expect(buildPlist({ ...input, profile: null })).not.toContain("DULL_RUNNER_PROFILE");
  });
});

describe("parseLaunchctlPrint", () => {
  const running = [
    "gui/501/com.dull.runner = {",
    "\tactive count = 1",
    "\tpath = /Users/me/Library/LaunchAgents/com.dull.runner.plist",
    "\ttype = LaunchAgent",
    "\tstate = running",
    "",
    "\tprogram = /usr/local/bin/node",
    "\targuments = {",
    "\t\t/usr/local/bin/node",
    "\t\trun",
    "\t}",
    "\tendpoints = {",
    "\t\t\"x\" = {",
    "\t\t\tstate = waiting",
    "\t\t\tpid = 9",
    "\t\t}",
    "\t}",
    "\tpid = 4321",
    "\tlast exit code = (never exited)",
    "}",
  ].join("\n");
  it("top-level state, pid and last exit code (nested blocks ignored)", () => {
    expect(parseLaunchctlPrint(running)).toEqual({ state: "running", pid: 4321, lastExit: "(never exited)" });
    expect(serviceSummary(parseLaunchctlPrint(running))).toBe("running, pid 4321, last exit code (never exited)");
  });
  it("not running: no pid", () => {
    const s = parseLaunchctlPrint("gui/501/com.dull.runner = {\n\tstate = not running\n\tlast exit code = 78: EX_CONFIG\n}\n");
    expect(s).toEqual({ state: "not running", pid: null, lastExit: "78: EX_CONFIG" });
    expect(serviceSummary("not installed")).toBe("not installed");
    expect(serviceSummary("not loaded")).toBe("installed, not loaded (run: dull-runner service install)");
  });
});

describe("pre-Dull installs (legacy.ts)", () => {
  const me = "/Users/me";
  const dull = path.join(me, ".dull-runner");
  const old = path.join(me, ".routines-runner");
  const existing = (...found: string[]) => (p: string) => found.includes(p);
  it("home: DULL_RUNNER_HOME, then the pre-Dull env name (either goes into the plist)", () => {
    expect(pickHome({ DULL_RUNNER_HOME: "/h", ROUTINES_RUNNER_HOME: "/r" }, me, existing(old))).toEqual({ dir: "/h", fromEnv: true, note: "from DULL_RUNNER_HOME" });
    const legacyEnv = pickHome({ DULL_RUNNER_HOME: "", ROUTINES_RUNNER_HOME: "/r" }, me, existing(dull));
    expect(legacyEnv).toMatchObject({ dir: "/r", fromEnv: true });
    expect(legacyEnv.note).toMatch(/ROUTINES_RUNNER_HOME, the pre-Dull name/);
  });
  it("home: ~/.routines-runner (with its config and token) only while ~/.dull-runner doesn't exist", () => {
    const legacyHome = pickHome({}, me, existing(old));
    expect(legacyHome).toMatchObject({ dir: old, fromEnv: false });
    expect(legacyHome.note).toMatch(/pre-Dull home/);
    expect(pickHome({}, me, existing(old, dull))).toEqual({ dir: dull, fromEnv: false, note: "" });
    expect(pickHome({}, me, existing(dull))).toEqual({ dir: dull, fromEnv: false, note: "" });
    expect(pickHome({}, me, existing())).toEqual({ dir: dull, fromEnv: false, note: "" });
  });
  it("update / status target the installed LaunchAgent: com.dull.runner first, else the pre-Dull one, else none", () => {
    expect(installedLabel(existing(SERVICE_LABEL, LEGACY_LABEL))).toBe("com.dull.runner");
    expect(installedLabel(existing(LEGACY_LABEL))).toBe("com.routines.runner");
    expect(installedLabel(existing())).toBeNull();
  });
  it("each label's plist and logs folder; a note only for the pre-Dull one", () => {
    expect(serviceFiles(SERVICE_LABEL, me)).toEqual({
      plist: path.join(me, "Library", "LaunchAgents", "com.dull.runner.plist"), logs: path.join(me, "Library", "Logs", "dull-runner"),
    });
    expect(serviceFiles(LEGACY_LABEL, me)).toEqual({
      plist: path.join(me, "Library", "LaunchAgents", "com.routines.runner.plist"), logs: path.join(me, "Library", "Logs", "routines-runner"),
    });
    expect(serviceNote(SERVICE_LABEL)).toBe("");
    expect(serviceNote(LEGACY_LABEL)).toMatch(/pre-Dull .*dull-runner service install/);
  });
});

describe("sdkBinaryCandidates", () => {
  it("the SDK's platform package and binary name", () => {
    expect(sdkBinaryCandidates("darwin", "arm64")).toEqual(["@anthropic-ai/claude-agent-sdk-darwin-arm64/claude"]);
    expect(sdkBinaryCandidates("win32", "x64")).toEqual(["@anthropic-ai/claude-agent-sdk-win32-x64/claude.exe"]);
    expect(sdkBinaryCandidates("linux", "x64")).toEqual(["@anthropic-ai/claude-agent-sdk-linux-x64/claude", "@anthropic-ai/claude-agent-sdk-linux-x64-musl/claude"]);
    expect(sdkBinaryCandidates("linux", "arm64", true)[0]).toBe("@anthropic-ai/claude-agent-sdk-linux-arm64-musl/claude");
  });
});

describe("decideUpdate (runner self-update)", () => {
  const running = { version: "0.8.0", protocol: 1 };
  const offered = { version: "0.9.0", protocol: 1 };
  const nowMs = Date.parse("2026-11-28T12:00:00Z");
  const base = { offered, running, off: null, busy: { sessions: 0, scripts: 0 }, now: false, last: null, nowMs };
  const minsAgo = (m: number) => new Date(nowMs - m * 60_000).toISOString();

  it("idle and behind: updating, go", () => {
    expect(decideUpdate(base)).toMatchObject({ state: "updating", go: true, detail: expect.stringMatching(/0\.8\.0 → 0\.9\.0: closing the connection\.$/) });
  });
  it("busy: waiting, naming what runs; now: updating anyway, ending them", () => {
    const busy = { sessions: 2, scripts: 1 };
    expect(decideUpdate({ ...base, busy })).toEqual({ state: "waiting", go: false, detail: "Update 0.8.0 → 0.9.0: 2 task sessions and 1 script run: it updates once they end." });
    expect(decideUpdate({ ...base, busy: { sessions: 1, scripts: 0 } }).detail).toMatch(/1 task session runs: it updates once it ends/);
    expect(decideUpdate({ ...base, busy, now: true })).toMatchObject({ state: "updating", go: true, detail: expect.stringMatching(/ends 2 task sessions and 1 script \(their tasks resume after\)/) });
  });
  it("on the server's version and protocol: current, even where self-update is off", () => {
    expect(decideUpdate({ ...base, offered: running })).toMatchObject({ state: "current", go: false });
    expect(decideUpdate({ ...base, offered: running, off: "x" }).state).toBe("current");
  });
  it("protocol differs on the same version: updating", () => {
    expect(decideUpdate({ ...base, offered: { version: "0.8.0", protocol: 2 } })).toMatchObject({ state: "updating", go: true, detail: expect.stringMatching(/protocol 1 → 2/) });
  });
  it("off: a server checkout, another install's folder, not its service, or autoUpdate false (each names the manual command)", () => {
    expect(selfUpdateOff({ service: "com.dull.runner", checkout: false, autoUpdate: true })).toBeNull();
    expect(selfUpdateOff({ service: "dull-runner-work", checkout: false, autoUpdate: true, elsewhere: null })).toBeNull();
    expect(selfUpdateOff({ service: "com.dull.runner", checkout: true, autoUpdate: true })).toMatch(/server checkout/);
    expect(selfUpdateOff({ service: "Dull Runner (work)", checkout: false, autoUpdate: true, elsewhere: "profile work runs from X" })).toBe("profile work runs from X");
    const notService = selfUpdateOff({ service: null, checkout: false, autoUpdate: true });
    const disabled = selfUpdateOff({ service: SERVICE_LABEL, checkout: false, autoUpdate: false });
    expect(notService).toMatch(/not running as its service.*dull-runner update.*dull-runner service install/);
    expect(disabled).toMatch(/"autoUpdate" is false.*dull-runner update/);
    expect(decideUpdate({ ...base, off: disabled })).toMatchObject({ state: "off", go: false, detail: expect.stringContaining(disabled!) });
  });
  it("anti-loop: a try at the same version within 30 min answers failed with its reason; another version or later goes", () => {
    const last = { from: "0.8.0", to: "0.9.0", at: minsAgo(10), error: "bun install failed" };
    const d = decideUpdate({ ...base, last, now: true });
    expect(d).toMatchObject({ state: "failed", go: false });
    expect(d.detail).toMatch(/10 min ago and it failed: bun install failed\. It tries again in 20 min/);
    expect(decideUpdate({ ...base, last: { ...last, error: undefined } }).detail).toMatch(/it came back on 0\.8\.0/);
    expect(decideUpdate({ ...base, last: { ...last, at: minsAgo(31) } }).go).toBe(true);
    expect(decideUpdate({ ...base, last: { ...last, to: "0.8.5" } }).go).toBe(true);
  });
});
