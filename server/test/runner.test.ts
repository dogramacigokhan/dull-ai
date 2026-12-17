// The runner's pure helpers (runner/src/pure.ts): roots check, option whitelist, guard floor, bypass refusal, tool detection,
// backoff, plan text, the stats parsers (macOS vm_stat / netstat -ib / iostat -Id, CPU deltas), the battery parser (pmset -g
// batt); the shared heartbeat timings and frame splitting.
import { describe, expect, it } from "vitest";
import {
  backoffMs, capsWithPaths, cpuBusy, envOverrides, expandHome, firstLine, insideRoots, isSessionEnv, lastChars, LOGIN_ENV_COMMAND, mergeLoginEnv, netErrorText,
  parseEnvDump, parseIostatMB, parseNetstatIb, parsePmsetBatt, parseVmStat, perSecond, pickOptions, refusedOptions, relayedHooks, runnerGuard, strippedEnvNames, toolCandidates, versionLine,
  withoutPlan, withPlan,
} from "../../runner/src/pure.ts";
import { runningService } from "../../runner/src/install.ts";
import { checkToolCall, DEFAULT_GUARD, scrubEnv } from "../../scripts/creds-guard.mjs";
import {
  createJoiner, heartbeatTimings, projectsReads, projectsWrites, relayedEnv, RUNNER_PART_CHARS, splitFrame, type RunnerCap,
} from "../../shared/runner.ts";

describe("insideRoots", () => {
  const roots = ["/Users/me/Projects"];
  it("a folder inside a root or the root itself; not a sibling with the same prefix, not outside", () => {
    expect(insideRoots("/Users/me/Projects/MyApp", roots, false)).toBe(true);
    expect(insideRoots("/Users/me/Projects", roots, false)).toBe(true);
    expect(insideRoots("/Users/me/ProjectsOld/x", roots, false)).toBe(false);
    expect(insideRoots("/Users/me", roots, false)).toBe(false);
    expect(insideRoots("/etc", roots, false)).toBe(false);
    expect(insideRoots("/Users/me/projects/x", roots, false)).toBe(false); // case-sensitive off Windows
  });
  it("Windows: backslashes and case don't matter; a bare filesystem root is never a root", () => {
    expect(insideRoots("C:\\Users\\Me\\Temp\\proj", ["c:/users/me/temp"], true)).toBe(true);
    expect(insideRoots("/anything", ["/"], false)).toBe(false);
  });
});

describe("pickOptions", () => {
  it("keeps only the whitelisted keys", () => {
    const got = pickOptions({ cwd: "/p", model: "opus", env: { A: "1" }, hooks: {}, pathToClaudeCodeExecutable: "/x", executable: "node", sdkMcpServers: {}, resume: undefined });
    expect(got).toEqual({ cwd: "/p", model: "opus" });
  });
});

describe("context limits (open's options.limits)", () => {
  it("relayedEnv: only the auto-compaction, silent-turn reminder and claude.ai Project keys, string values", () => {
    const uuid = "0b5e7c1a-2d3f-4a6b-8c9d-0e1f2a3b4c5d";
    expect(relayedEnv({ CLAUDE_AUTOCOMPACT_PCT_OVERRIDE: "45", CLAUDE_CODE_SILENT_TURN_REMINDER_TEXT: "Hi.", CLAUDE_PROJECT_UUID: uuid, PATH: "/evil", NODE_OPTIONS: "--inspect" }))
      .toEqual({ CLAUDE_AUTOCOMPACT_PCT_OVERRIDE: "45", CLAUDE_CODE_SILENT_TURN_REMINDER_TEXT: "Hi.", CLAUDE_PROJECT_UUID: uuid });
    expect(relayedEnv({ CLAUDE_AUTOCOMPACT_PCT_OVERRIDE: 45 })).toEqual({});
    expect(relayedEnv(null)).toEqual({});
  });
  it("relayedHooks: known events once each, never PreToolUse (the runner's own guard)", () => {
    const known = ["PreToolUse", "PostToolUse", "SessionStart", "SubagentStart"] as const;
    expect(relayedHooks(["SubagentStart", "PreToolUse", "PostToolUse", "PostToolUse", "Nope", 3], known)).toEqual(["PostToolUse", "SubagentStart"]);
    expect(relayedHooks("PostToolUse", known)).toEqual([]);
    expect(relayedHooks(undefined, known)).toEqual([]);
  });
});

describe("the linked claude.ai Project's tool (d-0172)", () => {
  it("reads pass without a card; writes, deletes and unknown methods ask; other tools are neither", () => {
    for (const method of ["project_info", "project_read", "project_search", "project_memory_list", "project_memory_read"]) {
      expect(projectsReads("Projects", { method })).toBe(true);
      expect(projectsWrites("Projects", { method })).toBe(false);
    }
    for (const input of [{ method: "project_write" }, { method: "project_delete" }, { method: "project_rename" }, {}, null]) {
      expect(projectsReads("Projects", input)).toBe(false);
      expect(projectsWrites("Projects", input)).toBe(true);
    }
    expect(projectsReads("Read", { method: "project_read" })).toBe(false);
    expect(projectsWrites("Write", { method: "project_write" })).toBe(false);
  });
});

describe("runnerGuard", () => {
  it("always on, and macOS Keychains protected on a Mac", () => {
    const g = runnerGuard({ ...DEFAULT_GUARD, enabled: false }, DEFAULT_GUARD, "darwin");
    expect(g.enabled).toBe(true);
    expect(g.protectedPaths).toContain("~/Library/Keychains");
    expect(runnerGuard(null, DEFAULT_GUARD, "win32").protectedPaths).toEqual(DEFAULT_GUARD.protectedPaths);
  });
  it("the defaults are a floor: the server adds protected paths and files, never removes them", () => {
    const g = runnerGuard({ ...DEFAULT_GUARD, protectedPaths: ["/Volumes/Keys"], protectedFiles: ["*.secret"] }, DEFAULT_GUARD, "linux");
    expect(g.protectedPaths).toEqual([...DEFAULT_GUARD.protectedPaths, "/Volumes/Keys"]);
    expect(g.protectedFiles).toEqual([...DEFAULT_GUARD.protectedFiles, "*.secret"]);
    const emptied = runnerGuard({ enabled: true, protectedPaths: [], protectedFiles: [], allowPaths: [], passEnv: [] }, DEFAULT_GUARD, "linux");
    expect(emptied.protectedPaths).toEqual(DEFAULT_GUARD.protectedPaths);
    expect(emptied.protectedFiles).toEqual(DEFAULT_GUARD.protectedFiles);
  });
  it("exceptions only shrink: the server can drop an allowPath / passEnv of the defaults, never add one", () => {
    const g = runnerGuard({ ...DEFAULT_GUARD, allowPaths: ["**", "**/.env.example"], passEnv: ["GITHUB_TOKEN"] }, DEFAULT_GUARD, "linux");
    expect(g.allowPaths).toEqual(["**/.env.example"]);
    expect(g.passEnv).toEqual([]);
    expect(runnerGuard({ enabled: true }, DEFAULT_GUARD, "darwin").allowPaths).toEqual(DEFAULT_GUARD.allowPaths); // not sent = the defaults
  });
  it("the machine's own config: its passEnv goes through (the server's still can't), SSH_AUTH_SOCK on macOS, its creds folder protected", () => {
    const local = { passEnv: ["GH_TOKEN", "bad name"], credsDir: "/Users/me/Secrets" };
    const g = runnerGuard({ ...DEFAULT_GUARD, passEnv: ["NPM_TOKEN"] }, DEFAULT_GUARD, "darwin", local);
    expect(g.passEnv).toEqual(["GH_TOKEN", "SSH_AUTH_SOCK"]);
    expect(g.protectedPaths).toEqual([...DEFAULT_GUARD.protectedPaths, "/Users/me/Secrets"]);
    expect(runnerGuard(null, DEFAULT_GUARD, "linux", local).passEnv).toEqual(["GH_TOKEN"]); // SSH_AUTH_SOCK: macOS only
    const env = { PATH: "/bin", GH_TOKEN: "x", NPM_TOKEN: "y", SSH_AUTH_SOCK: "/tmp/agent.sock", AWS_SECRET_ACCESS_KEY: "z" };
    expect(Object.keys(scrubEnv(env, g))).toEqual(["PATH", "GH_TOKEN", "SSH_AUTH_SOCK"]);
    expect(strippedEnvNames(env, (e) => scrubEnv(e, g))).toEqual(["AWS_SECRET_ACCESS_KEY", "NPM_TOKEN"]);
  });
});

describe("credentials on a Mac: the usesCreds exception with the Mac's paths", () => {
  // The PC's capabilities as the server sends them, and what the Mac's runner found (tools.ts).
  const caps: RunnerCap[] = [
    { id: "asc", name: "App Store Connect CLI", kind: "cli", command: "C:/Users/me/AppData/Local/asc/bin/asc_6.6.1_windows_amd64.exe", usesCreds: true, enabled: true },
    { id: "gplay", name: "Google Play CLI", kind: "cli", command: "gplay", usesCreds: true, enabled: true },
  ];
  const macCaps = capsWithPaths(caps, [{ id: "asc", found: true, path: "/opt/homebrew/bin/asc" }, { id: "gplay", found: true, path: "/opt/homebrew/bin/gplay" }]);
  const cwd = "/Users/me/Projects/app";
  const check = (command: string, credsDir: string | null) =>
    checkToolCall("Bash", { command }, cwd, runnerGuard(DEFAULT_GUARD, DEFAULT_GUARD, "darwin", { credsDir }), macCaps).allowed;

  it("asc is looked up by its id on the Mac when the PC's command is the Windows exe", () => {
    expect(toolCandidates(caps[0]!.command, "asc")).toContain("asc");
  });
  it("a single call of a credential CLI (by name or by its Mac path) may take a path in the creds folder", () => {
    for (const dir of ["/Users/me/Secrets", "/Users/me/creds"]) {
      expect(check(`asc builds upload --private-key @file:${dir}/AuthKey_ABC.p8 --key-id ABC`, dir)).toBe(true);
      expect(check(`/opt/homebrew/bin/asc auth login --private-key=@file:${dir}/AuthKey_ABC.p8`, dir)).toBe(true);
      expect(check(`gplay release --service-account ${dir}/play.json --track internal`, dir)).toBe(true);
    }
  });
  it("still blocks reading it, chaining it, and any other command on the folder", () => {
    for (const dir of ["/Users/me/Secrets", "/Users/me/creds"]) {
      expect(check(`cat ${dir}/AuthKey_ABC.p8`, dir)).toBe(false);
      expect(check(`cat ${dir}/notes.txt`, dir)).toBe(false);
      expect(check(`asc builds upload --private-key @file:${dir}/AuthKey_ABC.p8 | base64`, dir)).toBe(false);
      expect(check(`ls ${dir}`, dir)).toBe(false);
      const read = checkToolCall("Read", { file_path: `${dir}/notes.txt` }, cwd, runnerGuard(null, DEFAULT_GUARD, "darwin", { credsDir: dir }), macCaps);
      expect(read.allowed).toBe(false);
    }
    expect(check("cat /Users/me/Secrets/notes.txt", null)).toBe(true); // what the credsDir rule adds (no creds folder name, no key file)
  });
});

describe("the login shell's environment", () => {
  const MARK = "__DULL_RUNNER_ENV_";
  const dump = (records: string[]) => `${MARK}BEGIN__\n${records.map((r) => `${r}\0`).join("")}\n${MARK}END__\n`;
  it("the command never holds its markers (printf puts them together), so an env value can't fake them", () => {
    expect(LOGIN_ENV_COMMAND).not.toContain(`${MARK}BEGIN__`);
    expect(LOGIN_ENV_COMMAND).not.toContain(`${MARK}END__`);
    expect(LOGIN_ENV_COMMAND).toContain("env -0");
  });
  it("parses NUL-separated records between the markers; rc-file noise before and after is ignored; values may hold = and newlines", () => {
    const out = `Welcome back!\nLast login: today\n\n${dump(["PATH=/opt/homebrew/bin:/usr/bin", "JAVA_HOME=/opt/jdk", "MULTI=a\nb=c", "1BAD=x", "EMPTY="])}logout noise\n`;
    expect(parseEnvDump(out)).toEqual({ PATH: "/opt/homebrew/bin:/usr/bin", JAVA_HOME: "/opt/jdk", MULTI: "a\nb=c", EMPTY: "" });
  });
  it("null without both markers, without env -0 output, or with nothing in it", () => {
    expect(parseEnvDump("zsh: command not found: env")).toBeNull();
    expect(parseEnvDump(`${MARK}BEGIN__\nPATH=/bin\nHOME=/x\n\n${MARK}END__\n`)).toBeNull(); // newline-separated: not env -0
    expect(parseEnvDump(`${MARK}BEGIN__\nPATH=/bin\0`)).toBeNull();
    expect(parseEnvDump(`${MARK}BEGIN__\n\n${MARK}END__\n`)).toBeNull();
  });
  it("merge: the login shell's variables over launchd's, minus session ones; HOME, USER, LOGNAME, TMPDIR, SSH_AUTH_SOCK, DULL_* and the pre-Dull ROUTINES_* stay", () => {
    const own = {
      HOME: "/Users/me", USER: "me", TMPDIR: "/var/folders/x/", SSH_AUTH_SOCK: "/private/tmp/launchd/Listeners", PATH: "/usr/bin:/bin",
      DULL_RUNNER_HOME: "/dh", ROUTINES_RUNNER_HOME: "/rh", XPC_SERVICE_NAME: "com.dull.runner", XPC_FLAGS: "1",
    };
    const login = {
      HOME: "/elsewhere", USER: "other", LOGNAME: "me", TMPDIR: "/tmp/", SSH_AUTH_SOCK: "/Users/me/.1password/agent.sock", PATH: "/opt/homebrew/bin:/usr/bin:/bin",
      DULL_RUNNER_HOME: "/other", ROUTINES_RUNNER_HOME: "/other", ANDROID_HOME: "/Users/me/Library/Android/sdk", PWD: "/Users/me", OLDPWD: "/", SHLVL: "2", _: "/usr/bin/env",
      TERM: "xterm-256color", TERM_PROGRAM: "iTerm.app", TERM_SESSION_ID: "w0", COLORTERM: "truecolor", ITERM_PROFILE: "Default", PS1: "%~ ",
      PROMPT: "> ", ZSH: "/Users/me/.oh-my-zsh", ZSH_THEME: "x", P9K_SSH: "0", _P9K_TTY: "old", POWERLEVEL9K_MODE: "nerd",
      XPC_SERVICE_NAME: "0", XPC_FLAGS: "0x0", // macOS sets these in every fork() child: the capture always has them
    };
    expect(mergeLoginEnv(own, login)).toEqual({ ...own, LOGNAME: "me", PATH: "/opt/homebrew/bin:/usr/bin:/bin", ANDROID_HOME: "/Users/me/Library/Android/sdk" });
    expect(isSessionEnv("TERMINFO")).toBe(true);
    expect(isSessionEnv("JAVA_HOME")).toBe(false);
  });
  it("d-0136: launchd's XPC_SERVICE_NAME survives the merge, so a LaunchAgent's self-update knows it runs inside its service", () => {
    const merged = mergeLoginEnv({ XPC_SERVICE_NAME: "com.dull.runner" }, { XPC_SERVICE_NAME: "0", PATH: "/opt/homebrew/bin:/usr/bin" });
    expect(runningService(merged, "darwin", ["com.dull.runner"])).toBe("com.dull.runner");
    expect(mergeLoginEnv({}, { XPC_SERVICE_NAME: "0" })).toEqual({}); // a terminal-run runner never takes the login shell's
  });
  it("config env overrides: plain names with string values; secret-looking and Claude login names refused", () => {
    const secret = (n: string) => !(n in scrubEnv({ [n]: "x" }));
    expect(envOverrides({ JAVA_HOME: "/opt/jdk", PATH: "/x:/y", GITHUB_TOKEN: "t", ANTHROPIC_API_KEY: "k", "BAD-NAME": "1", NUM: 3 }, secret)).toEqual({
      env: { JAVA_HOME: "/opt/jdk", PATH: "/x:/y" }, refused: ["GITHUB_TOKEN", "ANTHROPIC_API_KEY", "BAD-NAME", "NUM"],
    });
    expect(envOverrides(undefined, secret)).toEqual({ env: {}, refused: [] });
    expect(envOverrides(["A=1"], secret)).toEqual({ env: {}, refused: [] });
  });
  it("~ expands to the home folder", () => {
    expect(expandHome("~/creds", "/Users/me")).toBe("/Users/me/creds");
    expect(expandHome("~", "/Users/me/")).toBe("/Users/me/");
    expect(expandHome("/Volumes/Keys", "/Users/me")).toBe("/Volumes/Keys");
    expect(expandHome("~other/x", "/Users/me")).toBe("~other/x");
  });
});

describe("refusedOptions", () => {
  it("never without permission checks", () => {
    expect(refusedOptions({ permissionMode: "bypassPermissions" })).toMatch(/bypassPermissions/);
    expect(refusedOptions({ permissionMode: "default", allowDangerouslySkipPermissions: true })).toMatch(/permission checks/);
    expect(refusedOptions({ permissionMode: "auto" })).toBeNull();
    expect(refusedOptions({ permissionMode: "plan" })).toBeNull();
    expect(refusedOptions(null)).toBeNull();
  });
});

describe("tool detection helpers", () => {
  it("looks a command up by its basename (no Windows extension), then by the capability id", () => {
    expect(toolCandidates("C:/Users/x/AppData/Local/asc/bin/asc_6.6.1_windows_amd64.exe", "asc")).toEqual(["asc_6.6.1_windows_amd64", "asc"]);
    expect(toolCandidates("gplay", "gplay")).toEqual(["gplay"]);
    expect(toolCandidates("/opt/homebrew/bin/node", "node")).toEqual(["node"]);
    expect(toolCandidates("C:\\Tools\\gh.cmd", "github-cli")).toEqual(["gh", "github-cli"]);
    expect(toolCandidates("rm -rf /; x", "bad id!")).toEqual([]); // nothing that isn't a plain name
  });
  it("first line of where / command -v; --version's first non-empty line, ≤ 80 chars", () => {
    expect(firstLine("\r\nC:\\Program Files\\nodejs\\node.exe\r\nC:\\other\\node.exe\r\n")).toBe("C:\\Program Files\\nodejs\\node.exe");
    expect(firstLine("")).toBeNull();
    expect(versionLine("\nv24.11.0\n")).toBe("v24.11.0");
    expect(versionLine("x".repeat(100))).toHaveLength(80);
  });
  it("the runner's guard also knows each CLI by the path found on that machine", () => {
    const caps = [{ id: "asc", command: "C:/asc/asc.exe", usesCreds: true }, { id: "gplay", command: "gplay", usesCreds: true }];
    const got = capsWithPaths(caps, [{ id: "asc", found: true, path: "/opt/homebrew/bin/asc" }, { id: "gplay", found: false, path: null }]);
    expect(got).toEqual([...caps, { id: "asc", command: "/opt/homebrew/bin/asc", usesCreds: true }]);
  });
  it("script output keeps its end", () => {
    expect(lastChars("abcdef", 3)).toBe("def");
    expect(lastChars("ab", 3)).toBe("ab");
  });
});

describe("heartbeatTimings", () => {
  it("15 s / 45 s unless the env says otherwise; dead is at least two pings", () => {
    expect(heartbeatTimings({})).toEqual({ pingMs: 15_000, deadMs: 45_000 });
    expect(heartbeatTimings({ DULL_RUNNER_PING_MS: "1000", DULL_RUNNER_DEAD_MS: "3000" })).toEqual({ pingMs: 1000, deadMs: 3000 });
    expect(heartbeatTimings({ DULL_RUNNER_PING_MS: "2000", DULL_RUNNER_DEAD_MS: "1000" })).toEqual({ pingMs: 2000, deadMs: 4000 });
    expect(heartbeatTimings({ DULL_RUNNER_PING_MS: "-5", DULL_RUNNER_DEAD_MS: "soon" })).toEqual({ pingMs: 15_000, deadMs: 45_000 });
  });
  it("the pre-Dull names still work; the new ones win", () => {
    expect(heartbeatTimings({ ROUTINES_RUNNER_PING_MS: "1000", ROUTINES_RUNNER_DEAD_MS: "3000" })).toEqual({ pingMs: 1000, deadMs: 3000 });
    expect(heartbeatTimings({ DULL_RUNNER_PING_MS: "2000", ROUTINES_RUNNER_PING_MS: "1000", ROUTINES_RUNNER_DEAD_MS: "9000" })).toEqual({ pingMs: 2000, deadMs: 9000 });
  });
});

describe("netErrorText", () => {
  const failed = (code: string) => Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error(`connect ${code} 192.0.2.245:4280`), { code }) });
  it("adds the cause's code to fetch's bare message (also an AggregateError's first one)", () => {
    expect(netErrorText(failed("ECONNREFUSED"), "darwin")).toBe("fetch failed (ECONNREFUSED)");
    expect(netErrorText(failed("ENOTFOUND"), "linux")).toBe("fetch failed (ENOTFOUND)");
    const many = Object.assign(new TypeError("fetch failed"), { cause: new AggregateError([Object.assign(new Error("x"), { code: "ETIMEDOUT" })]) });
    expect(netErrorText(many, "win32")).toBe("fetch failed (ETIMEDOUT)");
    expect(netErrorText(new Error("connect ECONNREFUSED 127.0.0.1:4280"), "darwin")).toBe("connect ECONNREFUSED 127.0.0.1:4280");
    expect(netErrorText("boom", "darwin")).toBe("boom");
  });
  it("EHOSTUNREACH on macOS: the Local Network hint", () => {
    expect(netErrorText(failed("EHOSTUNREACH"), "darwin")).toMatch(/^fetch failed \(EHOSTUNREACH\)\. macOS: allow Local Network for bun in System Settings › Privacy & Security › Local Network\.$/);
    expect(netErrorText(failed("EHOSTUNREACH"), "linux")).toBe("fetch failed (EHOSTUNREACH)");
  });
});

describe("backoffMs", () => {
  it("1 s doubling to 30 s, ±20% jitter", () => {
    expect(backoffMs(0, 0.5)).toBe(1000);
    expect(backoffMs(3, 0.5)).toBe(8000);
    expect(backoffMs(10, 0.5)).toBe(30_000);
    expect(backoffMs(0, 0)).toBe(800);
    expect(backoffMs(10, 1)).toBe(36_000);
  });
});

describe("plan text for ExitPlanMode", () => {
  it("adds the file's text as plan when only planFilePath is given, and strips it from the answer", () => {
    const { input, added } = withPlan("ExitPlanMode", { planFilePath: "/p/plan.md" }, () => "# Plan");
    expect(added).toBe(true);
    expect(input).toEqual({ planFilePath: "/p/plan.md", plan: "# Plan" });
    expect(withoutPlan({ behavior: "allow", updatedInput: input }, added)).toEqual({ behavior: "allow", updatedInput: { planFilePath: "/p/plan.md" } });
    expect(withoutPlan({ behavior: "deny", message: "no" }, added)).toEqual({ behavior: "deny", message: "no" });
  });
  it("leaves other tools, given plans and unreadable files alone", () => {
    expect(withPlan("Bash", { command: "ls" }, () => "x").added).toBe(false);
    expect(withPlan("ExitPlanMode", { plan: "inline", planFilePath: "/p" }, () => "x").added).toBe(false);
    expect(withPlan("ExitPlanMode", { planFilePath: "/p" }, () => null)).toEqual({ input: { planFilePath: "/p" }, added: false });
  });
});

describe("stats parsers (macOS outputs)", () => {
  const VM_STAT = `Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages free:                                3518.
Pages active:                            288283.
Pages inactive:                          283810.
Pages speculative:                         2955.
Pages throttled:                              0.
Pages wired down:                        147466.
Pages purgeable:                           9474.
"Translation faults":                 893185443.
Pages copy-on-write:                   26468093.
File-backed pages:                       209383.
Anonymous pages:                         365665.
Pages stored in compressor:              986734.
Pages occupied by compressor:            298431.
Decompressions:                        13583036.
`;
  const NETSTAT = `Name       Mtu   Network       Address            Ipkts Ierrs     Ibytes    Opkts Oerrs     Obytes  Coll
lo0        16384 <Link#1>                       2215318     0  893483613  2215318     0  893483613     0
lo0        16384 127           127.0.0.1        2215318     -  893483613  2215318     -  893483613     -
gif0*      1280  <Link#2>                             0     0          0        0     0          0     0
en0        1500  <Link#11>   f0:2f:4b:12:34:56 23746093     0 30144356701 10392043     0 2194560376     0
en0        1500  192.0.2       192.0.2.20       23746093     - 30144356701 10392043     - 2194560376     -
en1        1500  <Link#12>   36:1a:22:aa:bb:01        0     0          0        0     0          0     0
utun0      1380  <Link#16>                           12     0       1234       34     0       2345     0
`;
  const IOSTAT = `              disk0               disk4 
    KB/t  xfrs   MB     KB/t  xfrs   MB 
   21.62 23517693 496494.87   512.00     12     6.00 
`;
  it("vm_stat: used = active + inactive + speculative + wired + compressor − purgeable − file-backed, × the header's page size", () => {
    expect(parseVmStat(VM_STAT)).toEqual({ used: (288283 + 283810 + 2955 + 147466 + 298431 - 9474 - 209383) * 16384 });
    expect(parseVmStat(VM_STAT.replace("page size of 16384", "page size of 4096"))?.used).toBe(802088 * 4096);
    expect(parseVmStat(VM_STAT.replace(/^Pages active.*$/m, ""))).toBeNull();
    expect(parseVmStat("garbage")).toBeNull();
  });
  it("netstat -ib: only the en<N> Link rows (no loopback, VPN or address rows), columns from the end of the row", () => {
    expect(parseNetstatIb(NETSTAT)).toEqual({ rx: 30144356701, tx: 2194560376 });
    expect(parseNetstatIb(NETSTAT.replace(/^en.*$/gm, ""))).toBeNull();
  });
  it("iostat -Id: every disk's MB on the last numeric line, summed", () => {
    expect(parseIostatMB(IOSTAT)).toBeCloseTo(496500.87, 2);
    expect(parseIostatMB("    KB/t  xfrs   MB\n")).toBeNull();
  });
  it("CPU busy over all cores between two readings; rates only with a baseline, time passed and no counter going backwards", () => {
    const at = (user: number, idle: number) => ({ times: { user, nice: 0, sys: 0, irq: 0, idle } });
    expect(cpuBusy([at(100, 900), at(0, 1000)], [at(400, 1000), at(100, 1100)])).toBe(66.7); // busy 400 of 600 ms
    expect(cpuBusy([at(1, 1)], [at(1, 1)])).toBe(0);
    expect(perSecond(1000, 6000, 5)).toBe(1000);
    expect(perSecond(null, 6000, 5)).toBeNull();
    expect(perSecond(6000, 1000, 5)).toBeNull(); // reboot / interface reset: re-baseline
    expect(perSecond(1000, 6000, 0)).toBeNull();
  });
});

describe("battery parser (macOS pmset -g batt)", () => {
  const BATT = "Now drawing from 'Battery Power'\n";
  const AC = "Now drawing from 'AC Power'\n";
  const line = (rest: string) => ` -InternalBattery-0 (id=6488163)\t${rest} present: true\n`;
  it("discharging / charging with their minutes (to empty / to full); finishing charge = charging", () => {
    expect(parsePmsetBatt(BATT + line("85%; discharging; 4:12 remaining"))).toEqual({ percent: 85, state: "discharging", minutesLeft: 252 });
    expect(parsePmsetBatt(AC + line("92%; charging; 0:35 remaining"))).toEqual({ percent: 92, state: "charging", minutesLeft: 35 });
    expect(parsePmsetBatt(AC + line("99%; finishing charge; 0:05 remaining"))).toEqual({ percent: 99, state: "charging", minutesLeft: 5 });
  });
  it("charged and AC attached / not charging have no minutes; no estimate (or a discharging 0:00) = null", () => {
    expect(parsePmsetBatt(AC + line("100%; charged; 0:00 remaining"))).toEqual({ percent: 100, state: "charged", minutesLeft: null });
    expect(parsePmsetBatt(AC + line("80%; AC attached; not charging"))).toEqual({ percent: 80, state: "ac", minutesLeft: null });
    expect(parsePmsetBatt(BATT + line("57%; discharging; (no estimate)"))).toEqual({ percent: 57, state: "discharging", minutesLeft: null });
    expect(parsePmsetBatt(AC + line("40%; charging; (no estimate)"))).toEqual({ percent: 40, state: "charging", minutesLeft: null });
    expect(parsePmsetBatt(BATT + line("85%; discharging; 0:00 remaining"))?.minutesLeft).toBeNull();
  });
  it("percent clamped to 0..100; a desktop Mac (no InternalBattery line) = null; anything else = undefined", () => {
    expect(parsePmsetBatt(AC + line("120%; charged; 0:00 remaining"))?.percent).toBe(100);
    expect(parsePmsetBatt(AC)).toBeNull();
    expect(parsePmsetBatt("garbage")).toBeUndefined();
    expect(parsePmsetBatt("")).toBeUndefined();
    expect(parsePmsetBatt(AC + line("80%; exploding; 0:10 remaining"))).toBeUndefined();
    expect(parsePmsetBatt(AC + " -InternalBattery-0 (id=6488163)\tno percent here\n")).toBeUndefined();
  });
});

describe("split runner frames (splitFrame, createJoiner)", () => {
  const MAX = 64 * 1024 * 1024;
  /** Bun counts UTF-8 bytes against its 16 MiB cap, and a lone surrogate wouldn't survive the encoding. */
  const sendable = (p: string) => Buffer.byteLength(p, "utf8") < 16 * 1024 * 1024 && Buffer.from(p, "utf8").toString("utf8") === p;
  const join = (parts: string[], max = MAX) => {
    const j = createJoiner(max);
    const results = parts.map((p) => j.add(JSON.parse(p)));
    expect(results.slice(0, -1).every((r) => "pending" in r)).toBe(true);
    const last = results.at(-1)!;
    return "done" in last ? last.done : last;
  };
  const part = (id: string, i: number, n: number, data = "x") => ({ id, i, n, data });

  it("a frame up to RUNNER_PART_CHARS goes as itself", () => {
    const json = JSON.stringify({ t: "pong" });
    expect(splitFrame(json, "1")).toEqual([json]);
    const edge = "x".repeat(RUNNER_PART_CHARS);
    expect(splitFrame(edge, "1")).toEqual([edge]);
  });
  it("a ~40 MB base64 tool result (carried twice): parts under Bun's 16 MiB, joined back exactly", () => {
    const b64 = Buffer.alloc(15_000_000, "Dull runner frame ").toString("base64");
    const json = JSON.stringify({ t: "msg", task: "t1~a", m: { content: [{ type: "image", data: b64 }], tool_use_result: { data: b64 } } });
    expect(json.length).toBeGreaterThan(40_000_000);
    const parts = splitFrame(json, "7");
    expect(parts).toHaveLength(Math.ceil(json.length / RUNNER_PART_CHARS));
    expect(parts.every(sendable)).toBe(true);
    expect(join(parts) === json).toBe(true);
  });
  it("a split point inside a surrogate pair round-trips", () => {
    const head = '{"t":"msg","task":"t","m":"';
    const json = JSON.stringify({ t: "msg", task: "t", m: `${"a".repeat(RUNNER_PART_CHARS - 1 - head.length)}${"😀".repeat(10)}b` });
    expect(json.charCodeAt(RUNNER_PART_CHARS - 1)).toBe(0xd83d);
    const parts = splitFrame(json, "s");
    expect(parts).toHaveLength(2);
    expect(parts.every(sendable)).toBe(true);
    expect(JSON.parse(parts[0]!).data.endsWith("\ud83d")).toBe(true);
    expect(join(parts) === json).toBe(true);
  });
  it("quotes, backslashes and control characters round-trip", () => {
    let nasty = '"\\/\u2028\u2029\ufeff€😀';
    for (let c = 0; c < 32; c++) nasty += String.fromCharCode(c);
    const frame = { t: "msg", task: "t", m: { text: nasty.repeat(Math.ceil(RUNNER_PART_CHARS / nasty.length)) } };
    const json = JSON.stringify(frame);
    const parts = splitFrame(json, "q");
    expect(parts.length).toBeGreaterThan(2);
    expect(parts.every(sendable)).toBe(true);
    const joined = join(parts);
    expect(joined === json).toBe(true);
    expect(JSON.parse(joined as string)).toEqual(frame);
  });
  it("joiner: a part out of order drops the frame and skips its later parts; the next frame joins", () => {
    const j = createJoiner(100);
    expect(j.add(part("1", 0, 4, "a"))).toEqual({ pending: true });
    expect(j.add(part("1", 2, 4))).toEqual({ error: "part 3 of 4 out of order" });
    expect(j.add(part("1", 3, 4))).toEqual({ pending: true });
    expect(j.add(part("2", 0, 2, "{"))).toEqual({ pending: true });
    expect(j.add(part("2", 1, 2, "}"))).toEqual({ done: "{}" });
    expect(j.add(part("3", 1, 2))).toHaveProperty("error");
    expect(j.add(part("4", 0, 2))).toEqual({ pending: true });
    expect(j.add(part("4", 1, 3))).toHaveProperty("error");
    expect(j.add({ id: "5", i: 1, n: 1, data: "" })).toEqual({ error: "malformed part" });
  });
  it("joiner: another id in the middle of a frame drops it", () => {
    const j = createJoiner(100);
    expect(j.add(part("1", 0, 2))).toEqual({ pending: true });
    expect(j.add(part("2", 1, 2))).toHaveProperty("error");
    expect(j.add(part("3", 0, 2))).toEqual({ pending: true });
    expect(j.add(part("4", 0, 2))).toHaveProperty("error");
    expect(j.add(part("4", 1, 2))).toEqual({ pending: true });
  });
  it("joiner: a frame over the limit is dropped once; its later parts are skipped", () => {
    const j = createJoiner(5);
    expect(j.add(part("1", 0, 3, "abc"))).toEqual({ pending: true });
    expect(j.add(part("1", 1, 3, "def"))).toEqual({ error: "frame over 5 characters" });
    expect(j.add(part("1", 2, 3, "g"))).toEqual({ pending: true });
    expect(j.add(part("2", 0, 2, "123"))).toEqual({ pending: true });
    expect(j.add(part("2", 1, 2, "45"))).toEqual({ done: "12345" });
  });
});
