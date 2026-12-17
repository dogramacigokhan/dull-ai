import type { ClaudeAccount } from "@shared/extensions/accounts/types";
import type { Task, TaskLimitWait } from "@shared/types";
import { describe, expect, it } from "vitest";
import {
  accountNeeds,
  autoAccount,
  folderFor,
  freshest,
  keepsReserve,
  loginCommands,
  newTaskAccount,
  roomLine,
  serverOnWindows,
  showsAccounts,
  signInEnd,
  taskAccountName,
} from "./accounts";

describe("folderFor", () => {
  it("slugs the name", () => {
    expect(folderFor("Work 2")).toBe("~/.claude-work-2");
    expect(folderFor("  Work!! ")).toBe("~/.claude-work");
    expect(folderFor("Zoë's")).toBe("~/.claude-zoe-s");
  });
  it("falls back when nothing is left", () => {
    expect(folderFor("")).toBe("~/.claude-2");
    expect(folderFor("!!!")).toBe("~/.claude-2");
  });
});

describe("loginCommands", () => {
  it("uses double quotes for a plain folder", () => {
    expect(loginCommands("/Users/me/.claude-work 2", "posix")).toEqual([
      'CLAUDE_CONFIG_DIR="/Users/me/.claude-work 2" claude',
      "/login",
      "/exit",
    ]);
    expect(loginCommands("C:\\Users\\me\\.claude-work", "powershell")?.[0]).toBe(
      '$env:CLAUDE_CONFIG_DIR="C:\\Users\\me\\.claude-work"; claude',
    );
  });
  it("single-quotes a backslash in a POSIX shell; keeps letters of any language", () => {
    expect(loginCommands("C:\\Users\\me\\.claude-work", "posix")?.[0]).toBe(
      "CLAUDE_CONFIG_DIR='C:\\Users\\me\\.claude-work' claude",
    );
    expect(loginCommands("/Users/zoë/.claude-çalışma", "posix")?.[0]).toBe(
      'CLAUDE_CONFIG_DIR="/Users/zoë/.claude-çalışma" claude',
    );
  });
  it.each([
    "/Users/me/$it",
    "/Users/me/it's",
    "/Users/me/a!b",
    "C:\\Users\\me\\a`b",
    "/Users/me/a&b",
    "/tmp/a\u0007b",
    "/tmp/\u201cx\u201d",
    "",
  ])("gives no command for a folder with other characters: %j", (folder) => {
    expect(loginCommands(folder, "posix")).toBeNull();
    expect(loginCommands(folder, "powershell")).toBeNull();
  });
});

describe("serverOnWindows", () => {
  it("reads an extra's folder first, else the data folder", () => {
    expect(
      serverOnWindows([{ configDir: null }, { configDir: "C:/Users/me/.claude-work" }], "/srv/dull/data"),
    ).toBe(true);
    expect(serverOnWindows([{ configDir: "/Users/me/.claude-work" }], "C:\\dull\\data")).toBe(false);
    expect(serverOnWindows([{ configDir: null }], "D:\\dull\\data")).toBe(true);
    expect(serverOnWindows([], "/Users/me/dull/data")).toBe(false);
  });
});

describe("freshest", () => {
  const at = (login: ClaudeAccount["status"]["login"], checkedAt: string | null) =>
    ({ id: "acc_1", status: { login, checkedAt } }) as ClaudeAccount;
  it("keeps the latest check", () => {
    const state = at("logged_out", "2026-11-23T10:00:00.000Z");
    const polled = at("ok", "2026-11-23T10:00:05.000Z");
    expect(freshest(state, polled, null)).toBe(polled);
    expect(freshest(state, at("checking", null))).toBe(state);
    expect(freshest(undefined, null)).toBeNull();
  });
});

describe("task accounts", () => {
  const two = [
    { id: "main", name: "Main" },
    { id: "acc_1", name: "Work" },
  ] as ClaudeAccount[];
  it("shows only with two accounts and for a task on this PC", () => {
    expect(showsAccounts(two.slice(0, 1))).toBe(false);
    expect(showsAccounts(two)).toBe(true);
    expect(showsAccounts(two, { projectId: "p1", machineId: null })).toBe(true);
    expect(showsAccounts(two, { projectId: "p1", machineId: "m_mac" })).toBe(false);
  });
  it("names the task's account", () => {
    expect(taskAccountName(two, undefined)).toBe("Auto");
    expect(taskAccountName(two, "acc_1")).toBe("Work");
    expect(taskAccountName(two, "acc_gone")).toBe("Removed");
  });
  it("reads the 5-hour and weekly use from the meters, else the windows", () => {
    expect(
      roomLine({
        meters: [
          { window: "five_hour", utilization: 0.42, resetsAt: null },
          { window: "seven_day", utilization: 0.61, resetsAt: null },
        ],
        windows: {},
      }),
    ).toBe("5 h 42% · week 61%");
    expect(
      roomLine({
        meters: null,
        windows: { seven_day: { status: "allowed", utilization: 0.3, resetsAt: null, updatedAt: "" } },
      }),
    ).toBe("week 30%");
    expect(roomLine({ meters: [], windows: {} })).toBe("");
  });
});

describe("Main's reserve", () => {
  const now = new Date(2026, 10, 23, 12);
  const at = (day: number, h: number) => new Date(2026, 10, day, h).toISOString();
  const account = (
    id: string,
    name: string,
    limitedUntil: string | null = null,
    status: Partial<ClaudeAccount["status"]> = {},
  ) =>
    ({
      id,
      name,
      status: { login: "ok", loginExpiresAt: null, ...status },
      usage: { limitedUntil },
    }) as ClaudeAccount;

  it("keeps Main's reserve only while another Auto account is usable or out at its limit", () => {
    const main = { ...account("main", "Main"), configDir: null, useInAuto: true };
    const work = (
      limitedUntil: string | null,
      login: ClaudeAccount["status"]["login"],
      useInAuto = true,
    ) => ({
      ...account("acc_1", "Work", limitedUntil, { login }),
      configDir: "/Users/me/.claude-work",
      useInAuto,
    });
    expect(keepsReserve([main], now)).toBe(false);
    expect(keepsReserve([main, work(null, "ok")], now)).toBe(true);
    expect(keepsReserve([main, work(null, "logged_out")], now)).toBe(false);
    expect(keepsReserve([main, work(null, "ok", false)], now)).toBe(false);
    expect(keepsReserve([main, work(at(23, 17), "logged_out")], now)).toBe(true);
    expect(keepsReserve([main, work(at(23, 11), "logged_out")], now)).toBe(false);
  });
});

describe("the account Auto would pick", () => {
  const now = new Date(2026, 10, 23, 12);
  const later = new Date(2026, 10, 23, 17).toISOString();
  const acc = (
    id: string,
    weekUsed: number | null,
    more: { login?: ClaudeAccount["status"]["login"]; useInAuto?: boolean; limitedUntil?: string } = {},
  ) =>
    ({
      id,
      name: id,
      configDir: id === "main" ? null : `/Users/me/.claude-${id}`,
      useInAuto: more.useInAuto ?? true,
      status: { login: more.login ?? "ok" },
      usage: {
        windows: {},
        meters: weekUsed === null ? null : [{ window: "seven_day", utilization: weekUsed, resetsAt: null }],
        limitedUntil: more.limitedUntil ?? null,
      },
    }) as unknown as ClaudeAccount;
  const pick = (...accounts: ClaudeAccount[]) => autoAccount(accounts, now)?.id ?? null;

  it("picks the account with the most room", () => {
    expect(pick(acc("main", 0.5), acc("work", 0.3), acc("work2", 0.1))).toBe("work2");
    expect(pick(acc("main", 0.1), acc("work", 0.5))).toBe("main");
  });

  it("gives a tie to Main", () => {
    expect(pick(acc("main", null), acc("work", null))).toBe("main");
    expect(pick(acc("main", 0), acc("work", 0.15))).toBe("main");
  });

  it("keeps Main's reserve and never picks a held Main", () => {
    expect(pick(acc("main", 0.7), acc("work", 0.8))).toBe("work");
    expect(pick(acc("main", 0.8), acc("work", 0.5))).toBe("work");
    expect(pick(acc("main", 0.85), acc("work", 0.99))).toBe("work");
    expect(pick(acc("main", 0.85), acc("work", 0.2, { limitedUntil: later }))).toBeNull();
    expect(pick(acc("main", 0.8), acc("work", 0.5, { useInAuto: false }))).toBe("main");
  });

  it("skips an account that is out, logged out or not in Auto", () => {
    expect(pick(acc("main", 0.5), acc("work", 0, { limitedUntil: later }))).toBe("main");
    expect(pick(acc("main", 0.5), acc("work", 0, { login: "logged_out" }))).toBe("main");
    expect(pick(acc("main", 0.5), acc("work", 0, { useInAuto: false }))).toBe("main");
  });

  it("is nothing when every account is out", () => {
    expect(
      pick(acc("main", 0.5, { limitedUntil: later }), acc("work", 0.2, { limitedUntil: later })),
    ).toBeNull();
  });

  it("names the account a new task would run on: pinned, else Auto's pick, else Main", () => {
    const all = [acc("main", 0.5), acc("work", 0.1)];
    expect(newTaskAccount(all, "main", now)?.id).toBe("main");
    expect(newTaskAccount(all, null, now)?.id).toBe("work");
    const out = [acc("main", 0.5, { limitedUntil: later }), acc("work", 0.2, { limitedUntil: later })];
    expect(newTaskAccount(out, null, now)?.id).toBe("main");
  });
});

describe("signInEnd", () => {
  const now = new Date(2026, 10, 23, 12);
  it("warns within 3 days and once past", () => {
    expect(signInEnd(null, now)).toBeNull();
    expect(signInEnd(new Date(2026, 11, 21).toISOString(), now)).toEqual({
      text: "Sign-in ends 21 Dec",
      warn: false,
    });
    expect(signInEnd(new Date(2026, 10, 25).toISOString(), now)).toEqual({
      text: "Sign-in ends 25 Nov",
      warn: true,
    });
    expect(signInEnd(new Date(2026, 10, 20).toISOString(), now)).toEqual({
      text: "Sign-in ended 20 Nov",
      warn: true,
    });
    expect(signInEnd(new Date(2027, 0, 5).toISOString(), now)?.text).toBe("Sign-in ends 5 Jan 2027");
  });
});

describe("the accounts' needs", () => {
  const now = new Date(2026, 10, 23, 12);
  const at = (day: number, h: number) => new Date(2026, 10, day, h).toISOString();
  const account = (
    id: string,
    name: string,
    limitedUntil: string | null = null,
    status: Partial<ClaudeAccount["status"]> = {},
  ) =>
    ({
      id,
      name,
      useInAuto: true,
      status: { login: "ok", loginExpiresAt: null, ...status },
      usage: { limitedUntil },
    }) as ClaudeAccount;
  const waits = (): Task => {
    const limitWait: TaskLimitWait = { name: null, resetsAt: at(23, 17), since: at(23, 11) };
    return { status: "queued", limitWait } as Task;
  };

  it("lists all out (only while a task waits), logins, sign-ins ending", () => {
    const main = account("main", "Main", at(23, 17));
    const work = account("acc_1", "Work", at(23, 15));
    const gone = account("acc_2", "Work2", null, { login: "folder_missing" });
    const ending = account("acc_3", "QA4", null, { loginExpiresAt: at(25, 9) });
    expect(accountNeeds([main, work], [], now)).toEqual([]);
    expect(accountNeeds([main, work, gone], [waits(), { status: "running" } as Task], now)).toEqual([
      { key: "acc-out", kind: "accounts_out", until: new Date(2026, 10, 23, 15), waiting: 1 },
      { key: "acc-login:acc_2", kind: "account_login", account: gone, problem: "folder_missing" },
    ]);
    expect(accountNeeds([main, ending], [waits()], now)).toEqual([
      { key: "acc-signin:acc_3", kind: "account_signin", account: ending, ends: "Sign-in ends 25 Nov" },
    ]);
  });

  it("all out counts only the accounts in Auto, and Main", () => {
    const main = { ...account("main", "Main", at(23, 17)), useInAuto: false };
    const work = account("acc_1", "Work", at(23, 15));
    const spare = { ...account("acc_2", "Spare"), useInAuto: false };
    expect(accountNeeds([main, work, spare], [waits()], now)).toEqual([
      { key: "acc-out", kind: "accounts_out", until: new Date(2026, 10, 23, 15), waiting: 1 },
    ]);
    expect(accountNeeds([main, { ...spare, useInAuto: true }], [waits()], now)).toEqual([]);
  });

  it("with one account, only the plan limit while a task waits", () => {
    const out = account("main", "Main", at(23, 17));
    expect(accountNeeds([out], [waits()], now)).toEqual([
      { key: "acc-out", kind: "accounts_out", until: new Date(2026, 10, 23, 17), waiting: 1 },
    ]);
    expect(accountNeeds([account("main", "Main", null, { login: "error" })], [], now)).toEqual([]);
    expect(accountNeeds([account("main", "Main", null, { login: "logged_out" })], [waits()], now)).toEqual(
      [],
    );
    expect(accountNeeds([account("main", "Main", null, { loginExpiresAt: at(25, 9) })], [], now)).toEqual([]);
  });
});
