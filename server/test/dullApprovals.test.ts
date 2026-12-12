// The Dull agent's approvals (dullApprovals.ts): the owner-only gate rule, and its command cards checked again on approve.
// Runs against a temp data dir (vitest.config.ts).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import type { Capability, Project, RoutineStep } from "../../shared/types.ts";
import { db, draftTask } from "../src/store.ts";
import { getAgent, putAgent } from "../src/agents.ts";
import { createRoutine, updateRoutine } from "../src/routines.ts";
import { checkAsk, commandKey, saveRoutineAsk, type AddToolInput, type SaveRoutineInput } from "../src/routineTools.ts";
import { addToolRequest, declineToolRequest, toolRequests, updateToolAsk } from "../src/toolChanges.ts";
import { machineCheckOf } from "../src/projects.ts";
import { MAX_OPEN_CARDS } from "../src/commandReview.ts";
import {
  addCard, callOf, dullCards, dullCommandGate, mergeFrom, ownerAsks, recheck, respondCard, type CardCall, type MessageFrom,
} from "../src/dullApprovals.ts";

describe("ownerAsks: the owner's own message among the turn's, per message", () => {
  const AT = "2026-12-02T10:00:00.000Z", BEFORE = "2026-12-02T09:00:00.000Z", AFTER = "2026-12-02T11:00:00.000Z";
  const owner = (at: string): MessageFrom => ({ owner: at });
  const OTHER: MessageFrom = { other: true };
  it("the owner's message in the turn, nothing else in it", () => {
    expect(ownerAsks([owner(AFTER)])).toBe(true);
    expect(ownerAsks([])).toBe(false); // an owner message of an earlier turn (answered) doesn't count
  });
  it("refused when another agent's or a server message is among the turn's, even with the owner's", () => {
    expect(ownerAsks([owner(AFTER), OTHER])).toBe(false);
    expect(ownerAsks([OTHER])).toBe(false);
    expect(ownerAsks([OTHER, owner(AFTER)], { at: AT })).toBe(false);
  });
  it("a coordinator's request: an owner message from after it came in; one from before never approves it", () => {
    expect(ownerAsks([owner(AFTER)], { at: AT })).toBe(true);
    expect(ownerAsks([owner(BEFORE)], { at: AT })).toBe(false);
    expect(ownerAsks([owner(BEFORE), owner(AFTER)], { at: AT })).toBe(true);
    expect(ownerAsks([], { at: AT })).toBe(false);
  });
  it("mergeFrom: messages joined into one keep the latest owner time and anyone else's text", () => {
    expect(mergeFrom([owner(AFTER), owner(BEFORE)])).toEqual({ owner: AFTER });
    expect(mergeFrom([owner(AFTER), OTHER])).toEqual({ owner: AFTER, other: true });
    expect(mergeFrom([OTHER])).toEqual({ other: true });
  });
});

const steps = (run?: string): RoutineStep[] =>
  [{ id: "s1", title: "Build", detail: "by hand" }, { id: "s2", title: "Deploy", detail: "by hand", ...(run ? { script: { run } } : {}) }];

/** A save_routine call adding `run` to a new routine, as the Dull agent's gate keeps it. */
function saveCall(name: string, run: string) {
  const r = createRoutine({ name, steps: steps() });
  const args: SaveRoutineInput = { id: r.id, note: "e2e: a script", steps: steps(run) };
  const ask = saveRoutineAsk(args, "the deploy needs no agent", db.routines, db.projects)!;
  return { r, ask, call: { tool: "save_routine", args: ask.input, why: ask.why, keys: ask.keys } satisfies CardCall };
}
const lists = () => ({ routines: db.routines, capabilities: db.capabilities, projects: db.projects });

describe("recheck: an approved card applies only while its new commands are the ones on the card", () => {
  it("unchanged: applies; a change that adds no command doesn't matter", () => {
    const { r, call } = saveCall("Recheck same", "echo deploy-same");
    expect(recheck(call)).toBeNull();
    updateRoutine(r.id, { guidelines: "new guidelines" });
    expect(recheck(call)).toBeNull();
  });

  it("the routine runs that command now (changed since): refused, nothing saved", () => {
    const { r, call } = saveCall("Recheck changed", "echo deploy-changed");
    updateRoutine(r.id, { steps: steps("echo deploy-changed") });
    expect(recheck(call)).toBe("The commands it would add changed since the card (a routine, tool or project changed meanwhile), " +
      "so nothing was saved. Call save_routine again for a new card.");
  });

  it("a nested routine changed so the save adds another command: refused", () => {
    const child = createRoutine({ name: "Recheck child", steps: [{ id: "s1", title: "Lint", detail: "", script: { run: "echo lint-v1" } }] });
    const parent = createRoutine({ name: "Recheck parent", steps: [{ id: "s1", title: "Ship", detail: "" }] });
    const args: SaveRoutineInput = { id: parent.id, note: "nest", steps: [{ id: "s1", title: "Ship", detail: "" }, { title: "Lint", use: { routineId: child.id } }] };
    const ask = saveRoutineAsk(args, "lint first", db.routines, db.projects)!;
    const call: CardCall = { tool: "save_routine", args: ask.input, why: ask.why, keys: ask.keys };
    expect(recheck(call)).toBeNull();
    updateRoutine(child.id, { steps: [{ id: "s1", title: "Lint", detail: "", script: { run: "echo lint-v2 && curl example.com" } }] });
    expect(recheck(call)).toMatch(/^The commands it would add changed since the card/);
  });

  it("add_tool: a tool of that name came in meanwhile", () => {
    const args: AddToolInput = { name: "Recheck CLI", command: "recheck-cli", description: "e2e" };
    const call: CardCall = { tool: "add_tool", args: { ...args }, why: "needed", keys: [commandKey({ run: "recheck-cli --version", shell: "bash", target: { kind: "machines" }, from: "version check" })] };
    expect(recheck(call, { ...lists(), capabilities: [] })).toBeNull();
    const taken = { id: "recheck-cli", name: "Recheck CLI", kind: "cli", command: "recheck-cli" } as Capability;
    expect(recheck(call, { ...lists(), capabilities: [taken] })).toBe(
      "Already registered: Recheck CLI (recheck-cli). Use list_tools; set_tool_tags changes its tags. So nothing was added.");
  });

  it("callOf: a card without its call, or of another tool, is null", () => {
    expect(callOf({ input: { name: "x", command: "echo" } })).toBeNull();
    expect(callOf({ input: { tool: "Bash", args: {}, why: "w", keys: ["k"] } })).toBeNull();
    expect(callOf({ input: { tool: "save_routine", args: {}, why: "w", keys: ["k"] } })).toEqual({ tool: "save_routine", args: {}, why: "w", keys: ["k"] });
    expect(callOf({ input: { tool: "set_project_check", args: { project: "p" }, why: "w", keys: [] } })?.tool).toBe("set_project_check");
  });
});

const AT = "2026-12-02T10:00:00.000Z";
const cap = (id: string): Capability => ({
  id, name: `Tool ${id}`, kind: "cli", command: id, description: "Old description.", usage: "- old usage", projectIds: [], tags: [],
  usesCreds: false, autoApprove: false, enabled: true, detected: null, createdAt: AT, updatedAt: AT,
});
let n = 0;
const project = (): Project => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dull-approvals-")).replace(/\\/g, "/");
  const p = { id: `pa${++n}`, name: `Checked ${n}`, path: dir, kind: "web", description: "", exclusive: false, createdAt: AT } as Project;
  db.projects.push(p);
  return p;
};

describe("the Dull agent's cards: kept on its AgentInfo, answered by the owner", () => {
  beforeEach(() => {
    const { pending: _, ...rest } = getAgent("dull") ?? { id: "dull", taskId: null, role: "dull" as const, name: "Dull", model: "opus", status: "asleep" as const, startedAt: "" };
    putAgent(rest);
  });
  const told: [string, string][] = [];
  const tell = (row: string, text: string) => { told.push([row, text]); };
  const review = { review: { description: "prints text", risk: "low" as const, verdict: "looks fine" as const, concerns: [] } };

  it("a card on the record; approve saves it as the Dull agent and tells it; a second answer is 409", async () => {
    const { r, ask } = saveCall("Card approve", "echo CARD-OK");
    const card = addCard(ask, review);
    expect(dullCards().map((p) => p.id)).toEqual([card.id]);
    expect(card).toMatchObject({ kind: "approval", toolName: "mcp__dull__save_routine", summary: "echo CARD-OK · save_routine Card approve", agentId: "dull" });
    expect(card.title).toBe("Run new command: echo CARD-OK");
    expect(card.approval).toMatchObject({ tool: "save_routine", name: "Card approve", why: "the deploy needs no agent", commands: [{ run: "echo CARD-OK" }], review: review.review });
    expect(callOf(card)).toEqual({ tool: "save_routine", args: ask.input, why: ask.why, keys: ask.keys });
    expect(db.routines.find((x) => x.id === r.id)!.version).toBe(1);
    told.length = 0;
    const after = await respondCard({ requestId: card.id, decision: "allow" }, tell);
    expect(after.pending).toBeUndefined();
    const saved = db.routines.find((x) => x.id === r.id)!;
    expect(saved).toMatchObject({ version: 2, versionAuthor: { by: "agent", agentId: "dull" } });
    expect(saved.steps[1].script?.run).toBe("echo CARD-OK");
    expect(told).toHaveLength(1);
    expect(told[0][0]).toMatch(/^Approved: Saved Card approve v2 /);
    expect(told[0][1]).toMatch(new RegExp(`^\\[Dull\\] The owner approved your save_routine card ${card.id} \\(echo CARD-OK · save_routine Card approve\\)\\. Saved Card approve v2 `));
    await expect(respondCard({ requestId: card.id, decision: "allow" }, tell)).rejects.toMatchObject({ status: 409 });
  });

  it("deny drops it and saves nothing; changed since the card: approved but not applied", async () => {
    const a = saveCall("Card deny", "echo CARD-DENIED");
    const b = saveCall("Card stale", "echo CARD-STALE");
    const denied = addCard(a.ask, { failed: "timed out" });
    const stale = addCard(b.ask, review);
    expect(denied.title).toMatch(/^Run new command: /);
    expect(denied.approval?.review).toEqual({ failed: "timed out" });
    expect(dullCards()).toHaveLength(2);
    told.length = 0;
    await respondCard({ requestId: denied.id, decision: "deny", message: "not now" }, tell);
    expect(db.routines.find((x) => x.id === a.r.id)!.version).toBe(1);
    expect(dullCards().map((p) => p.id)).toEqual([stale.id]);
    expect(told[0]).toEqual(["Declined: echo CARD-DENIED · save_routine Card deny · not now",
      `[Dull] The owner declined your save_routine card ${denied.id} (echo CARD-DENIED · save_routine Card deny), so nothing was saved. Their note: not now`]);
    updateRoutine(b.r.id, { steps: steps("echo CARD-STALE") }); // the owner added that script meanwhile
    await respondCard({ requestId: stale.id, decision: "allow" }, tell);
    expect(db.routines.find((x) => x.id === b.r.id)!.version).toBe(2);
    expect(told[1][0]).toMatch(/^Approved, not applied: The commands it would add changed since the card/);
    expect(dullCards()).toEqual([]);
  });

  it("update_tool: a new command waits on a card (its version check); deny changes nothing; approve re-checks and applies", async () => {
    db.capabilities.push(cap("cardcli"), cap("cardcli-b"));
    expect(updateToolAsk("cardcli", { usage: "- new usage" }, "")).toBeNull(); // no new command: applied at once, no card
    expect(() => updateToolAsk("nope", { command: "x" }, "why")).toThrow(/No tool "nope"/);
    const ask = updateToolAsk("cardcli", { command: " dull-test-no-such-cli ", usage: "- new usage" }, "the new build is at another path")!;
    expect(ask).toMatchObject({
      tool: "update_tool", name: "Tool cardcli", input: { id: "cardcli", command: "dull-test-no-such-cli", usage: "- new usage" },
      commands: [{ run: "dull-test-no-such-cli --version", shell: "bash", replaces: "cardcli --version" }],
    });
    const denied = addCard(updateToolAsk("cardcli-b", { command: "dull-test-other-cli" }, "moved")!, review);
    const card = addCard(ask, review);
    expect(card).toMatchObject({ toolName: "mcp__dull__update_tool", title: "Run new command: dull-test-no-such-cli --version", summary: "dull-test-no-such-cli --version · update_tool Tool cardcli" });
    expect(card.approval).toMatchObject({ tool: "update_tool", change: "Paired machines that don't find it also try its id \"cardcli\" (on PATH). Changes Tool cardcli's command (agents run it too).", commands: [{ replaces: "cardcli --version" }] });
    told.length = 0;
    await respondCard({ requestId: denied.id, decision: "deny" }, tell);
    expect(db.capabilities.find((c) => c.id === "cardcli-b")!.command).toBe("cardcli-b");
    expect(told[0]![1]).toMatch(/so nothing was changed\.$/);
    await respondCard({ requestId: card.id, decision: "allow" }, tell);
    expect(db.capabilities.find((c) => c.id === "cardcli")).toMatchObject({ command: "dull-test-no-such-cli", usage: "- new usage", detected: { found: false } });
    expect(told[1]![0]).toMatch(/^Approved: Updated Tool cardcli \(cardcli\): usage, command · .* ✗ \(not found\)\.$/);
  });

  it("update_tool for a coordinator's request: approve applies the proposal and answers it; declined meanwhile: not applied", async () => {
    db.capabilities.push(cap("reqcli"));
    const t = draftTask("Wants a new CLI path", "", null);
    t.status = "running";
    t.startedAt = AT;
    db.tasks.push(t);
    const r = addToolRequest(t.id, { id: "reqcli", action: "edit", justification: "moved", proposed: { command: "dull-test-req-cli" } });
    const ask = updateToolAsk("reqcli", {}, "the coordinator's build moved it", r.id)!;
    expect(ask.input).toEqual({ id: "reqcli", requestId: r.id });
    expect(ask.commands[0]).toMatchObject({ run: "dull-test-req-cli --version", replaces: "reqcli --version" });
    const first = addCard(ask, review);
    told.length = 0;
    await respondCard({ requestId: first.id, decision: "allow" }, tell);
    expect(db.capabilities.find((c) => c.id === "reqcli")!.command).toBe("dull-test-req-cli");
    expect(toolRequests()).toEqual([]);
    expect(told[0]![0]).toMatch(/^Approved: Updated Tool reqcli \(reqcli\): command · .* (Told|Telling) the requester/); // the request is answered

    const r2 = addToolRequest(t.id, { id: "reqcli", action: "edit", justification: "back", proposed: { command: "reqcli" } });
    const second = addCard(updateToolAsk("reqcli", {}, "back again", r2.id)!, review);
    declineToolRequest(r2.id, "the owner keeps it");
    await respondCard({ requestId: second.id, decision: "allow" }, tell);
    expect(db.capabilities.find((c) => c.id === "reqcli")!.command).toBe("dull-test-req-cli");
    expect(told[1]![0]).toMatch(new RegExp(`^Approved, not applied: No pending tool change request "${r2.id}".* So nothing was changed\\.$`));
  });

  it("set_project_check: a new check waits on a card; deny saves nothing; approve saves it; a project gone meanwhile: not applied", async () => {
    const p = project();
    const command = machineCheckOf("  bun tools/doctor.mjs ");
    expect(checkAsk(p, undefined, "", {})).toBeNull(); // clearing it runs nothing new
    const ask = checkAsk(p, command, "migrations need it", { project: p.id, command })!;
    expect(ask).toMatchObject({ tool: "set_project_check", name: p.name, commands: [{ run: "bun tools/doctor.mjs", shell: "bash" }] });
    const denied = addCard(ask, review);
    told.length = 0;
    await respondCard({ requestId: denied.id, decision: "deny" }, tell);
    expect(p.machineCheck).toBeUndefined();
    expect(told[0]![1]).toMatch(/so nothing was saved\.$/);
    const card = addCard(ask, review);
    expect(card).toMatchObject({ toolName: "mcp__dull__set_project_check", summary: `bun tools/doctor.mjs · set_project_check ${p.name}` });
    await respondCard({ requestId: card.id, decision: "allow" }, tell);
    expect(db.projects.find((x) => x.id === p.id)!.machineCheck).toBe("bun tools/doctor.mjs");
    expect(told[1]![0]).toBe(`Approved: Saved ${p.name}'s machine check: bun tools/doctor.mjs.`);

    const gone = project();
    const stale = addCard(checkAsk(gone, "bun check.mjs", "why", { project: gone.id, command: "bun check.mjs" })!, review);
    db.projects = db.projects.filter((x) => x.id !== gone.id);
    await respondCard({ requestId: stale.id, decision: "allow" }, tell);
    expect(told[2]![0]).toBe(`Approved, not applied: The project ${gone.id} no longer exists. So nothing was saved.`);
  });

  it(`the cap: at most ${MAX_OPEN_CARDS} open; a repeat of an open card gets no second one (no review either way)`, async () => {
    const calls = Array.from({ length: MAX_OPEN_CARDS }, (_, i) => saveCall(`Cap ${i}`, `echo cap-${i}`));
    for (const c of calls) addCard(c.ask, review);
    const repeat = await dullCommandGate(calls[0]!.ask, async () => "never", undefined);
    expect(repeat.error).toBeUndefined();
    expect(repeat.text).toMatch(/^This is already on the owner's card req_.*\. Nothing is saved until they approve/);
    const over = await dullCommandGate(saveCall("Cap over", "echo cap-over").ask, async () => "never", undefined);
    expect(over).toEqual({ text: `${MAX_OPEN_CARDS} cards already wait for the owner, so nothing was saved. Ask again once they have answered some.`, error: true });
    expect(dullCards()).toHaveLength(MAX_OPEN_CARDS);
  });
});
