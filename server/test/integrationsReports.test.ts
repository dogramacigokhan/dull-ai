// Usage reports and improvements drafts (integrations/reports.ts): the coordinator's <prefix>_report, the Dull agent's
// create-or-update of the Dull draft and the integration's own draft; plus the send's pure checks (tools.ts, gh.ts).
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Project, Task } from "../../shared/types.ts";
import { autoStartAt } from "../../shared/dullProject.ts";
import { db, draftTask, getTask, readEvents, saveTask } from "../src/store.ts";
import {
  adoptableDrafts, currentDraft, draftText, draftTools, reportTool, saveImprovementsDraft, unfoldedReports,
} from "../src/integrations/reports.ts";
import { baseVerdict, remoteMatches } from "../src/integrations/tools.ts";
import type { Integration } from "../src/integrations/registry.ts";
import { ghBranch } from "../src/gh.ts";
import { onSelfProject } from "../src/routines.ts";
import { isSelfProject } from "../src/seed.ts";
import { registerDeliverer } from "../src/agentMessages.ts";
import { integrationsOn } from "../src/agent.ts";
import { blockedDenial, SUB_AGENT_DENIAL, subAgentDenial } from "../src/integrations/prompt.ts";
import { installAcme } from "./acme.ts";

registerDeliverer("dull", () => undefined); // dullAgent.ts's own deliverer would open a real SDK session

let acme: Integration;
const report = (at: string) => ({ at, used: "j-14", worked: "fast", didnt: "slow logs", improve: "stream logs" });
const withReport = (title: string, at: string) => {
  const t = draftTask(title, "", null);
  t.status = "done";
  t.startedAt = at;
  t.integrationReports = { acme: report(at) };
  return saveTask(t);
};
const save = (a: Parameters<typeof saveImprovementsDraft>[1]) => saveImprovementsDraft(acme, a);
const draftId = (id: string) => getTask(id).integrationReports?.acme?.draftId;
const text = (res: { content: { text: string }[] }) => res.content[0]!.text;
const selfId = () => db.projects.find(isSelfProject)?.id ?? null;

let clock = Date.parse("2026-11-23T10:00:00.000Z");
const step = () => vi.setSystemTime((clock += 60_000));
beforeAll(() => { acme = installAcme(); });
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  step();
  db.tasks = [];
});
afterEach(() => vi.useRealTimers());

describe("acme_report", () => {
  const call = (taskId: string, a: { used: string; worked: string; didnt: string; improve: string }) =>
    reportTool(taskId, acme).handler(a, {}) as Promise<{ content: { text: string }[] }>;

  it("stores the report (a later one replaces it, not folded), clears the missing flag and messages the Dull agent", async () => {
    const t = saveTask({ ...draftTask("Fix login", "", null), integrationReportMissing: { acme: "2026-11-23T09:00:00.000Z" } });
    t.integrationReports = { acme: { ...report("2026-11-22T10:00:00.000Z"), draftId: "t_old" } };
    expect(text(await call(t.id, { used: " sent j-14 ", worked: "a", didnt: "b", improve: "c" }))).toMatch(/^Report saved and sent to the Dull agent/);
    expect(getTask(t.id).integrationReports?.acme).toMatchObject({ used: "sent j-14", worked: "a", didnt: "b", improve: "c" });
    expect(draftId(t.id)).toBeUndefined();
    expect(getTask(t.id).integrationReportMissing).toBeUndefined();
    const sent = readEvents(t.id).map((e) => e.event).find((e) => e.kind === "agent_message");
    expect(sent).toMatchObject({ dir: "out", peer: "dull", text: expect.stringContaining('Acme report from "Fix login"') });
  });

  it("keeps an identical report as is (still folded) and sends nothing", async () => {
    const t = saveTask(draftTask("Fix login", "", null));
    t.integrationReports = { acme: { ...report("2026-11-22T10:00:00.000Z"), draftId: "t_old" } };
    expect(text(await call(t.id, { used: "j-14 ", worked: "fast", didnt: "slow logs", improve: " stream logs" }))).toBe("Already sent; nothing changed.");
    expect(getTask(t.id).integrationReports?.acme?.draftId).toBe("t_old");
    expect(readEvents(t.id).some((e) => e.event.kind === "agent_message")).toBe(false);
  });

  it("without improvements it only saves", async () => {
    const plain = { ...acme, manifest: { ...acme.manifest, improvements: undefined } };
    const t = saveTask(draftTask("Fix login", "", null));
    const res = await reportTool(t.id, plain).handler({ used: "minor task", worked: "a", didnt: "none", improve: "c" }, {});
    expect(text(res as never)).toBe("Report saved.");
    expect(readEvents(t.id).some((e) => e.event.kind === "agent_message")).toBe(false);
  });
});

describe("saveImprovementsDraft", () => {
  it("creates the Dull draft on Dull's project, then updates it while the owner hasn't touched it", () => {
    const a = withReport("A", "2026-11-23T09:00:00.000Z");
    const first = save({ description: "- item 1", taskIds: [a.id] });
    expect(first).toMatchObject({ dull: { created: true, adopted: false }, integration: null, marked: 1 });
    expect(first.dull!.draft).toMatchObject({ title: "Acme improvements", description: "- item 1", status: "draft", projectId: selfId() });
    expect(first.dull!.draft.integrationDraft).toMatchObject({ integration: "acme", kind: "dull" });
    expect(draftId(a.id)).toBe(first.dull!.draft.id);

    step();
    const b = withReport("B", "2026-11-23T09:30:00.000Z");
    const second = save({ description: "- item 1\n- item 2", taskIds: [b.id, "t_unknown"] });
    expect(second).toMatchObject({ dull: { created: false }, marked: 1 });
    expect(second.dull!.draft.id).toBe(first.dull!.draft.id);
    expect(unfoldedReports(db.tasks, "acme")).toEqual([]);
  });

  const acted: [string, (t: Task) => void][] = [
    ["edited", (t) => { t.description += "\n- mine"; }],
    ["started", (t) => { t.startedAt = new Date().toISOString(); t.status = "running"; }],
    ["deleted", (t) => { db.tasks = db.tasks.filter((x) => x.id !== t.id); }],
  ];
  it.each(acted)("creates a new draft once the owner %s the last one", (_, act) => {
    const first = save({ description: "- item 1", taskIds: [] }).dull!.draft;
    act(first);
    step();
    const next = save({ description: "- item 2", taskIds: [] });
    expect(next.dull!.created).toBe(true);
    expect(next.dull!.draft.id).not.toBe(first.id);
    expect(currentDraft(db.tasks, "acme")?.id).toBe(next.dull!.draft.id);
  });

  it("without a description only marks the reports: the current draft's id, else none", () => {
    const a = withReport("A", "2026-11-23T09:00:00.000Z");
    expect(save({ taskIds: [a.id] })).toEqual({ dull: null, integration: null, marked: 1 });
    expect(draftId(a.id)).toBe("none");
    const draft = save({ description: "- item 1", taskIds: [] }).dull!.draft;
    const b = withReport("B", "2026-11-23T09:30:00.000Z");
    save({ description: "  ", taskIds: [b.id] });
    expect(draftId(b.id)).toBe(draft.id);
  });

  const handMade = (title = "Dull: Acme improvements (fleet tools)", projectId = selfId()) => saveTask(draftTask(title, "- by hand", projectId));

  it("adopts a never-started draft (offered until a draft can be updated); refuses unknown or started ones, changing nothing", () => {
    const own = handMade();
    handMade("Fix login");
    const started = handMade("Acme notes");
    started.startedAt = new Date().toISOString();
    started.status = "done";
    expect(draftText(acme)).toContain(`Drafts you could adopt (save_acme_draft adopt): "${own.title}" (${own.id})`);
    expect(adoptableDrafts(db.tasks, acme).map((t) => t.id)).toEqual([own.id]);
    const a = withReport("A", "2026-11-23T09:00:00.000Z");
    expect(() => save({ description: "- x", taskIds: [a.id], adopt: "t_unknown" })).toThrow("No task t_unknown: nothing saved.");
    expect(() => save({ description: "- x", taskIds: [a.id], adopt: started.id }))
      .toThrow(`${started.id} isn't a draft that never started, so it can't be adopted: nothing saved.`);
    expect(draftId(a.id)).toBeUndefined();

    const res = save({ description: "- item 1", taskIds: [a.id], adopt: own.id });
    expect(res).toMatchObject({ dull: { created: false, adopted: true }, marked: 1 });
    expect(getTask(own.id)).toMatchObject({ title: "Dull: Acme improvements (fleet tools)", description: "- item 1" });
    expect(draftText(acme)).not.toContain("Drafts you could adopt");
    step();
    expect(save({ description: "- item 2", taskIds: [] }).dull!.draft.id).toBe(own.id);
  });

  it("lists unfolded reports oldest first, the newest 10", () => {
    for (let i = 0; i < 12; i++) withReport(`T${i}`, `2026-11-23T09:${String(10 + i)}:00.000Z`);
    expect(unfoldedReports(db.tasks, "acme").map((t) => t.title)).toEqual(["T2", "T3", "T4", "T5", "T6", "T7", "T8", "T9", "T10", "T11"]);
    expect(unfoldedReports(db.tasks, "other")).toEqual([]);
  });

  it("refuses an integrationDescription without the integration's project, saving nothing", () => {
    const a = withReport("A", "2026-11-23T09:00:00.000Z");
    expect(() => save({ description: "- dull", integrationDescription: "- fleet", taskIds: [a.id] }))
      .toThrow("No project acme-tool for the Acme draft: nothing saved.");
    expect(currentDraft(db.tasks, "acme")).toBeNull();
    expect(draftText(acme)).toContain("Acme draft: there is no project acme-tool, so integrationDescription can't be saved.");
  });

  describe("with the integration's project", () => {
    const TOOL: Project = {
      id: "acme-tool", name: "Acme Tool", path: "/Users/me/Projects/acme-tool", kind: "other", description: "", exclusive: false,
      createdAt: "2026-11-23T00:00:00.000Z",
    };
    beforeEach(() => { db.projects.push({ ...TOOL }); });
    afterEach(() => { db.projects = db.projects.filter((p) => p.id !== TOOL.id); });

    it("writes the Dull draft on Dull's project (starts by itself) and the Acme one on its project (never does)", () => {
      const a = withReport("A", "2026-11-23T09:00:00.000Z");
      const res = save({ description: "- dull", integrationDescription: "- fleet", taskIds: [a.id] });
      expect(res).toMatchObject({ dull: { created: true }, integration: { created: true, changed: true }, marked: 1 });
      const dull = res.dull!.draft, own = res.integration!.draft;
      expect(dull.routine?.routineId).toBe("small-feature");
      expect(autoStartAt(dull, onSelfProject(dull))).not.toBeNull();
      expect(own).toMatchObject({ title: "Acme system improvements", description: "- fleet", projectId: "acme-tool" });
      expect(own.integrationDraft).toMatchObject({ integration: "acme", kind: "integration" });
      expect(autoStartAt(own, onSelfProject(own))).toBeNull();
      expect(draftId(a.id)).toBe(dull.id);

      step();
      const again = save({ integrationDescription: "- fleet", taskIds: [] });
      expect(again).toMatchObject({ dull: null, integration: { created: false, changed: false } });
      expect(currentDraft(db.tasks, "acme", "integration")?.id).toBe(own.id);
    });

    it("with only an integrationDescription marks the reports with the Acme draft", () => {
      const a = withReport("A", "2026-11-23T09:00:00.000Z");
      const res = save({ integrationDescription: "- fleet", taskIds: [a.id] });
      expect(res.dull).toBeNull();
      expect(draftId(a.id)).toBe(res.integration!.draft.id);
    });

    it("never adopts or offers a draft on the integration's project", () => {
      const there = saveTask(draftTask("Acme fixes", "- by hand", "acme-tool"));
      expect(adoptableDrafts(db.tasks, acme)).toEqual([]);
      expect(() => save({ description: "- x", taskIds: [], adopt: there.id }))
        .toThrow(`${there.id} is on the Acme Tool project: only the Dull draft can be adopted. Nothing saved.`);
    });

    it("acme_draft shows each draft it can still update; save_acme_draft tells the agent what to tell the owner", async () => {
      expect(draftText(acme)).toBe(
        "Dull draft: none to update (none yet, or the owner started, edited or deleted the last one), so saving description creates a new one." +
        "\n\nAcme draft: none to update (none yet, or the owner started, edited or deleted the last one), so saving integrationDescription " +
        "creates a new one on the Acme Tool project.\n\nNo reports waiting.");
      const [, saveTool] = draftTools(acme);
      const call = async (a: { description?: string; integrationDescription?: string; taskIds: string[] }) =>
        text(await saveTool!.handler({ description: undefined, integrationDescription: undefined, adopt: undefined, routineId: undefined, ...a }, {}) as never);
      const a = withReport("A", "2026-11-23T09:00:00.000Z");
      const created = await call({ integrationDescription: "- fleet", taskIds: [a.id] });
      const own = currentDraft(db.tasks, "acme", "integration")!;
      expect(created).toBe(`Created the Acme draft "Acme system improvements" (${own.id}) for the owner's review: tell the owner in one ` +
        "line in your thread what it holds now.\n1 report folded in.");
      step();
      expect(await call({ integrationDescription: "- fleet", taskIds: [] })).toBe(`The Acme draft (${own.id}) is unchanged.\n0 reports folded in.`);
      expect(await call({ taskIds: [] })).toBe("Marked 0 reports as read; no draft change.");
      expect(draftText(acme)).toContain(`Acme draft "Acme system improvements" (${own.id}, Acme Tool project):\n- fleet`);
    });
  });
});

describe("gate and hooks", () => {
  it("integrationsOn: on for other tasks, off for Dull's own work; a requiresTool must be among the task's tools", () => {
    expect(integrationsOn(saveTask(draftTask("Fix login", "", null))).map((i) => i.id)).toEqual(["acme"]);
    expect(integrationsOn(saveTask(draftTask("Fix Dull", "", selfId())))).toEqual([]);
    installAcme({ requiresTool: "acme-cli" });
    try { expect(integrationsOn(saveTask(draftTask("Fix login", "", null)))).toEqual([]); }
    finally { acme = installAcme(); }
  });

  it("subAgentDenial and blockedDenial: sub-agents can't use the integration's tools; its blocked commands are refused", () => {
    expect(subAgentDenial("mcp__dull__acme_send", "a1", ["acme"])).toBe(SUB_AGENT_DENIAL);
    expect(subAgentDenial("mcp__dull__save_acme_draft", "a1", ["acme"])).toBe(SUB_AGENT_DENIAL);
    expect(subAgentDenial("mcp__dull__acme_send", undefined, ["acme"])).toBeNull();
    expect(subAgentDenial("mcp__dull__report_progress", "a1", ["acme"])).toBeNull();
    const on = [{ name: "Acme", prefix: "acme", blocked: [/\bacme-cli\s+submit\b/] }];
    expect(blockedDenial("Bash", { command: "acme-cli submit job.json" }, on))
      .toBe("Dull holds the Acme connection: use mcp__dull__acme_send / acme_wait / acme_status.");
    expect(blockedDenial("Bash", { command: "acme-cli status" }, on)).toBeNull();
    expect(blockedDenial("Read", { command: "acme-cli submit" }, on)).toBeNull();
  });
});

describe("send checks", () => {
  it("remoteMatches: the GitHub repo in git remote -v, ssh or https, any case", () => {
    expect(remoteMatches("origin\tgit@github.com:acme/website.git (fetch)\n", "acme/website")).toBe(true);
    expect(remoteMatches("origin\thttps://github.com/Acme/Website (push)", "acme/website")).toBe(true);
    expect(remoteMatches("origin\thttps://github.com/acme/website-old.git (fetch)", "acme/website")).toBe(false);
    expect(remoteMatches("origin\thttps://gitlab.com/acme/website.git (fetch)", "acme/website")).toBe(false);
  });

  it("baseVerdict: missing on GitHub or unpushed refuses; a failed check warns", () => {
    const found = { kind: "found" as const, sha: "a".repeat(40) };
    expect(baseVerdict("acme/website", "main", found, null)).toEqual({ ok: true });
    expect(baseVerdict("acme/website", "main", found, { unpushed: 0 })).toEqual({ ok: true });
    expect(baseVerdict("acme/website", "dev", { kind: "missing" }, null)).toEqual({
      ok: false, reason: "GitHub has no branch dev in acme/website (or gh can't see the repo): push dev first, then send again.",
    });
    expect(baseVerdict("acme/website", "dev", found, { unpushed: 2 })).toEqual({ ok: false, reason: "2 unpushed commits on dev: push first, then send again." });
    expect(baseVerdict("acme/website", "dev", { kind: "error", line: "rate limited" }, null))
      .toEqual({ ok: true, warning: "Couldn't check dev on GitHub (rate limited); sent anyway: make sure it's pushed." });
  });

  it("ghBranch: a sha, missing on 404, else the failure's last line", () => {
    expect(ghBranch(0, `${"b".repeat(40)}\n`, "")).toEqual({ kind: "found", sha: "b".repeat(40) });
    expect(ghBranch(1, "", "gh: Not Found (HTTP 404)")).toEqual({ kind: "missing" });
    expect(ghBranch(1, "", "warn\nauth required\n")).toEqual({ kind: "error", line: "auth required" });
    expect(ghBranch(0, "", "")).toEqual({ kind: "error", line: "no sha in gh's answer" });
    expect(ghBranch(3, "", "")).toEqual({ kind: "error", line: "gh exited 3" });
  });
});
