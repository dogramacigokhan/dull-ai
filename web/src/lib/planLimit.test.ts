import type { Machine, Task, TaskLimitWait } from "@shared/types";
import { describe, expect, it } from "vitest";
import { atLimit, canResumeNow, heldNote, loginLimit, queuedWaitLine } from "./planLimit";

describe("plan limits", () => {
  const now = new Date(2026, 10, 23, 12);
  const at = (day: number, h: number) => new Date(2026, 10, day, h).toISOString();
  const waits = (name: string | null = null, resetsAt: string | null = at(23, 17)): Task => {
    const limitWait: TaskLimitWait = { name, resetsAt, since: at(23, 11) };
    return { status: "queued", limitWait } as Task;
  };

  it("reads a login as out only until its limit passes", () => {
    expect(atLimit({ usage: { limitedUntil: null } }, now)).toBeNull();
    expect(atLimit({ usage: { limitedUntil: at(23, 11) } }, now)).toBeNull();
    expect(atLimit({ usage: { limitedUntil: at(23, 17) } }, now)).toEqual({
      until: new Date(2026, 10, 23, 17),
    });
  });

  it("says what limit holds a waiting task, how often Dull checks it and when it resets", () => {
    const held = (wait: Partial<TaskLimitWait>, machine: Pick<Machine, "id" | "name"> | null = null) =>
      heldNote(
        { status: "queued", limitWait: { name: null, resetsAt: at(23, 17), since: at(23, 11), ...wait } },
        machine,
        now,
      );
    expect(held({ checkEveryMs: 60_000 })).toEqual({
      text: "Held by the usage limit · checking every minute · resets 17:00",
      short: "Held by the usage limit",
    });
    expect(held({ checkEveryMs: 120_000 })?.text).toBe(
      "Held by the usage limit · checking every 2 min · resets 17:00",
    );
    expect(held({ name: "Ext", loginKey: "k1", resetsAt: at(24, 9), checkEveryMs: 240_000 })).toEqual({
      text: "Held by Ext's usage limit · checking every 4 min · resets tomorrow 09:00",
      short: "Held by Ext's usage limit",
    });
    expect(held({ resetsAt: at(26, 9), checkEveryMs: 900_000 })?.text).toBe(
      "Held by the usage limit · checking every 15 min · resets Thu 09:00",
    );
    const mac = { id: "m_1", name: "Mac" };
    expect(held({ machineId: "m_1", checkEveryMs: 60_000 }, mac)?.text).toBe(
      "Held by Mac's usage limit · checking every minute · resets 17:00",
    );
    expect(held({ machineId: "m_1", checkEveryMs: 60_000 }, null)?.text).toBe(
      "Held by the usage limit · checking every minute · resets 17:00",
    );
  });

  it("leaves out what it doesn't know: no check (null or an older wait), no reset time, a reset already past", () => {
    const held = (wait: Partial<TaskLimitWait>) =>
      heldNote(
        { status: "queued", limitWait: { name: null, resetsAt: at(23, 17), since: at(23, 11), ...wait } },
        null,
        now,
      )?.text;
    expect(held({ checkEveryMs: null })).toBe("Held by the usage limit · resets 17:00");
    expect(held({})).toBe("Held by the usage limit · resets 17:00");
    expect(held({ resetsAt: new Date(2026, 11, 2, 9).toISOString() })).toBe(
      "Held by the usage limit · resets 2 Dec 09:00",
    );
    expect(held({ resetsAt: null, checkEveryMs: 60_000 })).toBe(
      "Held by the usage limit · checking every minute",
    );
    expect(held({ resetsAt: at(23, 11) })).toBe("Held by the usage limit");
    expect(heldNote({ status: "running", limitWait: waits().limitWait }, null, now)).toBeNull();
    expect(heldNote({ status: "queued" }, null, now)).toBeNull();
  });

  it("puts a machine that can't take the task before its limit; Resume now only once the machine can", () => {
    const mac = { id: "m_1", name: "Mac", status: "online" } as Machine;
    const offline = { ...mac, status: "offline" } as Machine;
    const task = waits();
    expect(queuedWaitLine(task, mac, now)).toBe("Held by the usage limit · resets 17:00");
    expect(queuedWaitLine(task, offline, now)).toBe("Waiting for Mac");
    expect(queuedWaitLine({ status: "queued" }, mac, now)).toBeNull();
    expect(canResumeNow(task, null)).toBe(true);
    expect(canResumeNow(task, mac)).toBe(true);
    expect(canResumeNow(task, offline)).toBe(false);
    expect(canResumeNow({ status: "queued" }, null)).toBe(false);
    expect(canResumeNow({ ...task, status: "running" }, null)).toBe(false);
  });

  it("shows the login's plan-limit card only while it is out and holds a task of this computer", () => {
    const out = { limitedUntil: at(23, 17) };
    const onMac = {
      status: "queued",
      limitWait: { name: null, resetsAt: null, since: at(23, 11), machineId: "m_1" },
    } as Task;
    expect(loginLimit(out, [waits(), { status: "running" } as Task], now)).toEqual({
      until: new Date(2026, 10, 23, 17),
      waiting: 1,
    });
    expect(loginLimit(out, [], now)).toBeNull();
    expect(loginLimit(out, [onMac], now)).toBeNull();
    expect(loginLimit({ limitedUntil: null }, [waits()], now)).toBeNull();
  });
});
