// Tool deletes and edits by the Dull agent, and coordinators' requests for them (toolChanges.ts). Temp data (vitest.config.ts).
import { beforeEach, describe, expect, it } from "vitest";
import type { Capability, Task } from "../../shared/types.ts";
import { db, draftTask, readEvents } from "../src/store.ts";
import {
  addToolRequest, declineToolRequest, deleteTool, deleteToolAs, editError, requestMessage, toolRequests, toolRequestsText, updateTool, updateToolAs,
} from "../src/toolChanges.ts";

const AT = "2026-11-22T10:00:00.000Z";
const cap = (id: string, more: Partial<Capability> = {}): Capability => ({
  id, name: `Tool ${id}`, kind: "cli", command: id, description: "Old description.", usage: "- old usage", projectIds: [], tags: ["x"],
  usesCreds: false, autoApprove: false, enabled: true, detected: null, createdAt: AT, updatedAt: AT, ...more,
});
const tool = (id: string) => db.capabilities.find((c) => c.id === id);
const started = (title: string): Task => {
  const t = draftTask(title, "", null);
  t.status = "running";
  t.startedAt = AT;
  db.tasks.push(t);
  return t;
};
const fromDull = (taskId: string) =>
  readEvents(taskId).map((e) => e.event).filter((e) => e.kind === "agent_message" && e.dir === "in" && e.peer === "dull");

beforeEach(() => {
  db.capabilities = [cap("plain"), cap("creds", { usesCreds: true }), cap("auto", { autoApprove: true }), cap("memo", { kind: "note", command: "" })];
  db.toolRequests = [];
});

describe("editError", () => {
  it("refuses nothing to change, a command on a note, an empty CLI command and a guarded command", () => {
    const [plain, creds, auto, memo] = db.capabilities;
    expect(editError(plain!, {})).toMatch(/Nothing to change/);
    expect(editError(plain!, { description: " Old description. ", command: "plain" })).toMatch(/Nothing to change/);
    expect(editError(memo!, { command: "memo" })).toMatch(/is a note: it has no command/);
    expect(editError(plain!, { command: "  " })).toMatch(/needs its command/);
    expect(editError(creds!, { command: "creds2" })).toBe("Tool creds takes credential paths: its command stays the owner's (Tools page).");
    expect(editError(auto!, { command: "auto2" })).toMatch(/is auto-approved: its command stays the owner's/);
    expect(editError(creds!, { description: "New.", usage: "- new" })).toBeNull();
    expect(editError(plain!, { command: "/usr/local/bin/plain" })).toBeNull();
  });
});

describe("deleteTool / updateTool", () => {
  it("delete removes the tool; unknown ids are refused", () => {
    expect(deleteTool("plain")).toBe("Deleted Tool plain (plain).");
    expect(tool("plain")).toBeUndefined();
    expect(() => deleteTool("plain")).toThrow(/No tool "plain"/);
  });

  it("update changes only the given fields; a new command is detected again", async () => {
    expect(await updateTool("creds", { description: " New. ", usage: "- new" })).toBe("Updated Tool creds (creds): description, usage.");
    expect(tool("creds")).toMatchObject({ description: "New.", usage: "- new", command: "creds", usesCreds: true, tags: ["x"], detected: null });
    const out = await updateTool("plain", { command: "dull-test-no-such-command" });
    expect(out).toMatch(/^Updated Tool plain \(plain\): command · .* ✗ \(not found\)\.$/);
    expect(tool("plain")).toMatchObject({ command: "dull-test-no-such-command", detected: { found: false } });
    await expect(updateTool("auto", { command: "x" })).rejects.toThrow(/auto-approved/);
    expect(tool("auto")!.command).toBe("auto");
  });
});

describe("requests", () => {
  it("checks a request: tool, justification, an edit's proposal; a delete takes none", () => {
    const t = started("Checks");
    expect(() => addToolRequest(t.id, { id: "nope", action: "delete", justification: "x" })).toThrow(/No tool "nope"/);
    expect(() => addToolRequest(t.id, { id: "plain", action: "delete", justification: " " })).toThrow(/justification is required/);
    expect(() => addToolRequest(t.id, { id: "plain", action: "edit", justification: "x" })).toThrow(/An edit needs proposed/);
    expect(() => addToolRequest(t.id, { id: "creds", action: "edit", justification: "x", proposed: { command: "c2" } })).toThrow(/stays the owner's/);
    expect(() => addToolRequest(t.id, { id: "plain", action: "delete", justification: "x", proposed: { usage: "y" } })).toThrow(/takes no proposal/);
    expect(toolRequests()).toEqual([]);
  });

  it("keeps one per task and tool: a repeat replaces it in place; only changed fields are proposed", () => {
    const a = started("A"), b = started("B");
    const first = addToolRequest(a.id, { id: "plain", action: "delete", justification: "Unused" });
    addToolRequest(b.id, { id: "plain", action: "delete", justification: "Unused too" });
    const again = addToolRequest(a.id, { id: "plain", action: "edit", justification: "Wrong usage", proposed: { description: "Old description.", usage: "- right" } });
    expect(again.id).not.toBe(first.id);
    expect(toolRequests().map((r) => [r.taskId, r.action])).toEqual([[a.id, "edit"], [b.id, "delete"]]);
    expect(again).toMatchObject({ toolId: "plain", toolName: "Tool plain", justification: "Wrong usage", proposed: { usage: "- right" } });
    expect(again.proposed).not.toHaveProperty("description");
    db.tasks = db.tasks.filter((x) => x.id !== b.id);
    expect(toolRequests().map((r) => r.taskId)).toEqual([a.id]); // a deleted task's request is gone
  });

  it("the Dull agent's message carries the request in full and what to do", () => {
    const t = started("Release 1.2");
    const r = addToolRequest(t.id, { id: "plain", action: "edit", justification: "The usage names a removed flag", proposed: { usage: "- `plain run`" } });
    const text = requestMessage(r, t);
    expect(text).toContain(`Tool change request ${r.id} from "Release 1.2" (task:${t.id}): edit Tool plain (plain): usage.`);
    expect(text).toContain("Justification: The usage names a removed flag");
    expect(text).toContain("usage:\n- `plain run`");
    expect(text).toContain("Never apply it before the owner's OK");
    expect(text).toContain(`update_tool { id: "plain", requestId: "${r.id}" }`);
    expect(text).toContain(`decline_tool_change { requestId: "${r.id}", reason }`);
    expect(toolRequestsText(toolRequests(), db.tasks)).toContain(`- ${r.id}: "Release 1.2" (task:${t.id}) asks to edit Tool plain (plain): usage · The usage names`);
  });
});

describe("answers", () => {
  it("approve a delete: the tool and the request are gone, the requester is told", () => {
    const t = started("Delete it");
    const r = addToolRequest(t.id, { id: "plain", action: "delete", justification: "Unused" });
    expect(deleteToolAs("plain", r.id)).toBe(`Deleted Tool plain (plain). Told the requester (task:${t.id}).`);
    expect(tool("plain")).toBeUndefined();
    expect(toolRequests()).toEqual([]);
    expect(fromDull(t.id)).toMatchObject([{ text: `The owner approved your request ${r.id}: Tool plain (plain) is deleted.` }]);
  });

  it("approve an edit: omitted fields take the proposal, the owner's changes win and are named", async () => {
    const t = started("Edit it");
    const r = addToolRequest(t.id, { id: "creds", action: "edit", justification: "Stale", proposed: { description: "Proposed.", usage: "- proposed" } });
    expect(await updateToolAs("creds", { description: "Owner's." }, r.id)).toBe(`Updated Tool creds (creds): description, usage. Told the requester (task:${t.id}).`);
    expect(tool("creds")).toMatchObject({ description: "Owner's.", usage: "- proposed" });
    expect(toolRequests()).toEqual([]);
    expect(fromDull(t.id)[0]).toMatchObject({ text: expect.stringContaining("is updated, with the owner's changes to description") });
    const r2 = addToolRequest(t.id, { id: "plain", action: "edit", justification: "Stale", proposed: { usage: "- new" } });
    await updateToolAs("plain", {}, r2.id);
    expect(fromDull(t.id)[1]).toMatchObject({ text: expect.stringContaining("is updated as proposed") });
  });

  it("decline: the request is gone, the tool unchanged, the requester gets the reason", () => {
    const t = started("Decline it");
    const r = addToolRequest(t.id, { id: "plain", action: "delete", justification: "Unused" });
    expect(() => declineToolRequest(r.id, " ")).toThrow(/reason is required/);
    expect(declineToolRequest(r.id, "The owner still uses it")).toBe(`Declined ${r.id}. Told the requester (task:${t.id}).`);
    expect(tool("plain")).toBeDefined();
    expect(toolRequests()).toEqual([]);
    expect(fromDull(t.id)[0]).toMatchObject({ text: `The owner declined your request ${r.id} to delete Tool plain (plain). Why: The owner still uses it` });
  });

  it("refuses a wrong tool, a wrong action or an unknown request before changing anything", async () => {
    const t = started("Wrong");
    const del = addToolRequest(t.id, { id: "plain", action: "delete", justification: "Unused" });
    const edit = addToolRequest(t.id, { id: "creds", action: "edit", justification: "Stale", proposed: { usage: "- new" } });
    expect(() => deleteToolAs("auto", del.id)).toThrow(/is about Tool plain \(plain\), not "auto"/);
    expect(() => deleteToolAs("creds", edit.id)).toThrow(/asks to edit the tool: answer it with update_tool/);
    await expect(updateToolAs("plain", { usage: "x" }, del.id)).rejects.toThrow(/asks to delete the tool: answer it with delete_tool/);
    expect(() => deleteToolAs("plain", "tr_nope")).toThrow(/No pending tool change request "tr_nope"/);
    expect(() => declineToolRequest("tr_nope", "x")).toThrow(/No pending/);
    expect(db.capabilities.map((c) => c.id)).toEqual(["plain", "creds", "auto", "memo"]);
    expect(tool("plain")!.usage).toBe("- old usage");
    expect(toolRequests().map((r) => r.id)).toEqual([del.id, edit.id]);
    expect(fromDull(t.id)).toEqual([]);
  });
});
