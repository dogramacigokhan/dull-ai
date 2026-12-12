// A paired machine goes offline (docs/MACHINES.md §4): working tasks pause (detach + requeue), idle sessions just end.
import { describe, expect, it } from "vitest";
import { offlineAction, offlineNote, offlineRow } from "../src/offline.ts";

const idle = { busy: false, asks: 0, background: 0, turnActive: false, handoff: false };

describe("offlineAction", () => {
  it("a working task detaches: running or waiting, or anything in flight on the machine", () => {
    expect(offlineAction("running", idle)).toBe("detach");
    expect(offlineAction("waiting", idle)).toBe("detach");
    expect(offlineAction("review", { ...idle, busy: true })).toBe("detach");
    expect(offlineAction("review", { ...idle, asks: 1 })).toBe("detach");
    expect(offlineAction("done", { ...idle, background: 2 })).toBe("detach");
    expect(offlineAction("review", { ...idle, turnActive: true })).toBe("detach");
    expect(offlineAction("review", { ...idle, handoff: true })).toBe("detach");
  });
  it("an idle session ends quietly (its turn over, nobody asking): the next message resumes it there", () => {
    for (const s of ["review", "done", "failed", "stopped", "queued"] as const) expect(offlineAction(s, idle)).toBe("quiet");
  });
});

describe("offline texts", () => {
  it("the resume note names the machine and says what was interrupted; the row says it waits", () => {
    expect(offlineNote("Mac", true)).toMatch(/^The Mac \(Mac\) went offline \(asleep or disconnected\) while you were working, and this message resumes your session\. Whatever was in flight was interrupted/);
    expect(offlineNote("E2E Mac", false)).toMatch(/^The machine \(E2E Mac\) went offline/);
    expect(offlineRow("Mac")).toBe("Mac went offline. Waiting for it.");
  });
});
