// Queued owner messages (queuedInputs.ts): command_lifecycle frames -> Task.queuedInputs, the withdraw plan and its cancel loop.
import { describe, expect, it } from "vitest";
import {
  applyLifecycle, cancelInOrder, lifecycleOf, queuedView, settleWithdraw, withdrawnText, withdrawPlan, type SentInput,
} from "../src/queuedInputs.ts";

const owner = (uuid: string, seq: number, queued = true): SentInput => ({ uuid, owner: { seq, text: `msg ${seq}` }, queued });

describe("lifecycleOf", () => {
  it("reads a command_lifecycle frame, nothing else", () => {
    expect(lifecycleOf({ type: "command_lifecycle", command_uuid: "u1", state: "started" })).toEqual({ uuid: "u1", state: "started" });
    expect(lifecycleOf({ type: "command_lifecycle", command_uuid: "u1", state: "paused" })).toBeNull();
    expect(lifecycleOf({ type: "command_lifecycle", state: "queued" })).toBeNull();
    expect(lifecycleOf({ type: "system", subtype: "init" })).toBeNull();
    expect(lifecycleOf(null)).toBeNull();
  });
});

describe("applyLifecycle", () => {
  it("queued marks an owner's input only when the session advertised msg_lifecycle_v1", () => {
    const inputs = [owner("u1", 5, false)];
    expect(applyLifecycle(inputs, { uuid: "u1", state: "queued" }, false)).toEqual({ changed: false });
    expect(inputs[0].queued).toBe(false);
    expect(applyLifecycle(inputs, { uuid: "u1", state: "queued" }, true)).toEqual({ changed: true });
    expect(queuedView(inputs, true)).toEqual([{ seq: 5, withdrawable: true }]);
  });

  it("ignores inputs not linked to an owner row (housekeeping, an idle push)", () => {
    const inputs: SentInput[] = [{ uuid: "h1" }];
    expect(applyLifecycle(inputs, { uuid: "h1", state: "queued" }, true)).toEqual({ changed: false });
    expect(applyLifecycle(inputs, { uuid: "nope", state: "started" }, true)).toEqual({ changed: false });
    expect(inputs[0].queued).toBeUndefined();
  });

  it("started unmarks and reports the taken row; cancelled unmarks without one", () => {
    const inputs = [owner("u1", 5), owner("u2", 7)];
    expect(applyLifecycle(inputs, { uuid: "u1", state: "started" }, true)).toEqual({ changed: true, taken: 5 });
    expect(applyLifecycle(inputs, { uuid: "u1", state: "completed" }, true)).toEqual({ changed: false, taken: 5 });
    expect(applyLifecycle(inputs, { uuid: "u2", state: "cancelled" }, true)).toEqual({ changed: true });
    expect(queuedView(inputs, true)).toEqual([]);
  });

  it("cancelled on a sent input no withdraw is cancelling: lost, to send again (a batch the CLI dropped whole)", () => {
    const b: SentInput = { ...owner("b", 2), text: "owner b" };
    const agent: SentInput = { uuid: "m", text: "from another agent" };
    const inputs = [b, agent, { uuid: "h", text: null }];
    expect(applyLifecycle(inputs, { uuid: "b", state: "cancelled" }, true)).toEqual({ changed: true, lost: b });
    expect(applyLifecycle(inputs, { uuid: "m", state: "cancelled" }, true)).toEqual({ changed: false, lost: agent });
    expect(applyLifecycle(inputs, { uuid: "h", state: "cancelled" }, true)).toEqual({ changed: false });
  });

  it("cancelled while a withdraw cancels it: no lost, only marked for settleWithdraw", () => {
    const b: SentInput = { ...owner("b", 2), text: "owner b", withdrawing: true };
    expect(applyLifecycle([b], { uuid: "b", state: "cancelled" }, true)).toEqual({ changed: true });
    expect(b).toMatchObject({ queued: false, cancelled: true });
  });
});

describe("settleWithdraw", () => {
  const sent = (uuid: string, seq: number): SentInput => ({ ...owner(uuid, seq), text: `owner ${seq}`, withdrawing: true });

  it("a real false: the stopped one is taken and unqueued; the withdrawn ones are gone, nothing lost", () => {
    const [a, b] = [sent("a", 1), sent("b", 2)];
    const inputs = [b];
    expect(settleWithdraw(inputs, [a, b], { stopped: b })).toEqual({ taken: 2, lost: [] });
    expect(b.queued).toBe(false);
    expect([a.withdrawing, b.withdrawing]).toEqual([false, false]);
  });

  it("a throw leaves the stopped one as it was", () => {
    const b = sent("b", 2);
    expect(settleWithdraw([b], [b], { stopped: b, error: "socket closed" })).toEqual({ lost: [] });
    expect(b.queued).toBe(true);
  });

  it("a false that dropped the batch anyway: every plan input still sent with a cancelled frame is lost, none taken", () => {
    const [b, c, d] = [sent("b", 2), sent("c", 3), sent("d", 4)];
    b.cancelled = true;
    c.cancelled = true;
    expect(settleWithdraw([b, c, d], [b, c, d], { stopped: b })).toEqual({ lost: [b, c] });
  });
});

describe("withdrawPlan", () => {
  const inputs: SentInput[] = [owner("a", 1), { uuid: "h" }, owner("b", 2, false), owner("c", 3), owner("d", 4)];

  it("one row alone, or it and every later queued owner row in push order", () => {
    expect(withdrawPlan(inputs, 3, false)?.map((x) => x.uuid)).toEqual(["c"]);
    expect(withdrawPlan(inputs, 1, true)?.map((x) => x.uuid)).toEqual(["a", "c", "d"]);
  });

  it("null when the row isn't queued", () => {
    expect(withdrawPlan(inputs, 2, true)).toBeNull();
    expect(withdrawPlan(inputs, 99, false)).toBeNull();
  });
});

describe("cancelInOrder", () => {
  const plan = ["a", "b", "c"];

  it("cancels oldest first and withdraws every one that cancels", async () => {
    const asked: string[] = [];
    const out = await cancelInOrder(plan, async (x) => { asked.push(x); return true; }, () => true);
    expect(asked).toEqual(["a", "b", "c"]);
    expect(out).toEqual({ withdrawn: ["a", "b", "c"] });
  });

  it("stops at the first false: the agent has it, and the later ones are never asked", async () => {
    const asked: string[] = [];
    const out = await cancelInOrder(plan, async (x) => { asked.push(x); return x !== "b"; }, () => true);
    expect(asked).toEqual(["a", "b"]);
    expect(out).toEqual({ withdrawn: ["a"], stopped: "b" });
  });

  it("a throw stops with its text; only a strict true counts", async () => {
    expect(await cancelInOrder(plan, async () => { throw new Error("socket closed"); }, () => true))
      .toEqual({ withdrawn: [], stopped: "a", error: "socket closed" });
    expect(await cancelInOrder(plan, async () => "yes", () => true)).toEqual({ withdrawn: [], stopped: "a" });
  });

  it("take false (it went elsewhere meanwhile) stops like a false", async () => {
    expect(await cancelInOrder(plan, async () => true, (x) => x !== "b")).toEqual({ withdrawn: ["a"], stopped: "b" });
  });
});

describe("withdrawnText", () => {
  it("the owner's texts with a blank line between", () => {
    expect(withdrawnText([{ seq: 1, text: "first\nline two" }, { seq: 2, text: "second" }])).toBe("first\nline two\n\nsecond");
  });
});
