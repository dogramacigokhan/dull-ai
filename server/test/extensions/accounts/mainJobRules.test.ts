// Main jobs (M3b): the request checks, the job's tool gate, the Did line.
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { TaskEvent } from "../../../../shared/types.ts";
import type { MainJob } from "../../../../shared/extensions/accounts/types.ts";
import { OLD_ACCOUNTS_EXT } from "../../../../shared/extensions/accounts/accounts.ts";
import {
  jobRequest, jobRow, jobToolDecision, lastPageResult, mainOnlyTool, splitDid, connectorReply, NO_DID, pageUrlIn, routedInstruction, routedPlan, routedReason, sameKey,
  staleJobs, withoutDid,
} from "../../../src/extensions/accounts/mainJobRules.ts";

const abs = (...p: string[]) => path.resolve("/", "work", ...p);
const CWD = abs("task");
const PAGE = abs("task", "page.html");
/** routed-pages keys: lowercased on Windows. */
const KEY = sameKey(PAGE);
const ASSETS = abs("task", "assets");
const FILES = [PAGE, ASSETS];
const page = (tool: string, input: unknown) => jobToolDecision("page", FILES, tool, input, CWD).allow;
const connector = (tool: string, input: unknown) => jobToolDecision("connector", FILES, tool, input, CWD).allow;

describe("jobRequest", () => {
  it("needs an instruction and absolute files", () => {
    expect(jobRequest({ kind: "page", instruction: "  " })).toHaveProperty("error");
    expect(jobRequest({ kind: "page", instruction: "Publish it", files: ["page.html"] })).toHaveProperty("error");
  });
  it("normalizes files, drops duplicates, defaults the model by kind", () => {
    const r = jobRequest({ kind: "page", instruction: " Publish it ", files: [PAGE, abs("task", "x", "..", "page.html")] });
    expect(r).toEqual({ kind: "page", instruction: "Publish it", files: [PAGE], model: "haiku" });
    expect(jobRequest({ kind: "connector", instruction: "Read PROJ-1" })).toMatchObject({ model: "sonnet", files: [] });
    expect(jobRequest({ kind: "connector", instruction: "Read PROJ-1", model: "opus", effort: "high" })).toMatchObject({ model: "opus", effort: "high" });
  });
});

describe("jobToolDecision", () => {
  it("page: Artifact, ArtifactComments, ToolSearch; Read only inside files", () => {
    expect(page("ToolSearch", { query: "select:Artifact" })).toBe(true);
    expect(page("Artifact", { file_path: PAGE })).toBe(true);
    expect(page("Artifact", { action: "read", url: "https://claude.ai/artifact/x" })).toBe(true);
    expect(page("ArtifactComments", { url: "https://claude.ai/artifact/x" })).toBe(true);
    expect(page("Read", { file_path: PAGE })).toBe(true);
    expect(page("Read", { file_path: path.join(ASSETS, "a.css") })).toBe(true); // a folder entry
    expect(page("Read", { file_path: abs("task", "notes.md") })).toBe(false);
    expect(page("Read", { file_path: path.join(ASSETS, "..", "secret.txt") })).toBe(false); // `..` escape
    expect(page("Read", { file_path: `${ASSETS}-other/a.css` })).toBe(false); // a sibling with the folder's name as prefix
    const d = jobToolDecision("page", FILES, "Read", { file_path: abs("task", "CLAUDE.md") }, CWD);
    expect(d.allow ? "" : d.reason).toBe(`${abs("task", "CLAUDE.md")} is not in your files: skip it and use only the files you were given.`);
  });
  it("~ is the home folder; a Read needs an absolute path", () => {
    const withCwd = [...FILES, CWD]; // the task folder given as a folder: "~/x" is not inside it
    expect(jobToolDecision("page", withCwd, "Read", { file_path: "~/Documents/x.txt" }, CWD).allow).toBe(false);
    expect(jobToolDecision("page", withCwd, "Read", { file_path: "page.html" }, CWD).allow).toBe(false);
    expect(jobToolDecision("page", withCwd, "Artifact", { file_path: "~/Documents/x.html" }, CWD).allow).toBe(false);
    expect(jobToolDecision("page", withCwd, "Artifact", { file_path: PAGE, root: "~", files: { "x.txt": "x.txt" } }, CWD).allow).toBe(false);
    const docs = path.join(os.homedir(), "Documents");
    expect(jobToolDecision("page", [docs], "Read", { file_path: "~/Documents/x.txt" }, CWD).allow).toBe(true);
    expect(jobToolDecision("page", [docs], "Artifact", { file_path: "~/Documents/x.html" }, CWD).allow).toBe(true);
  });
  it("page: every local Artifact path inside files; no edits", () => {
    expect(page("Artifact", { file_path: "page.html" })).toBe(true); // relative: against the job's cwd
    expect(page("Artifact", { file_path: PAGE, files: { "a.css": path.join(ASSETS, "a.css"), "b.png": { from: "assets/b.png" } } })).toBe(true);
    expect(page("Artifact", { file_path: PAGE, files: { "x.css": { artifact: "https://claude.ai/artifact/y", path: "x.css" } } })).toBe(true);
    expect(page("Artifact", { file_path: abs("elsewhere", "page.html") })).toBe(false);
    expect(page("Artifact", { file_path: PAGE, files: { "k.txt": abs("task", "keys.txt") } })).toBe(false);
    expect(page("Artifact", { file_path: PAGE, files: [{ path: "../other/x.css" }] })).toBe(false);
    expect(page("Artifact", { action: "read", url: "u", path: "a.css", out_dir: abs("tmp") })).toBe(false);
    expect(page("Artifact", { file_path: PAGE, edits: [{ old_str: "a", new_str: "b" }] })).toBe(false);
  });
  it("connector: claude.ai connectors, Read inside files, ToolSearch; no Artifact", () => {
    expect(connector("mcp__claude_ai_Atlassian_MCP__getJiraIssue", { issueIdOrKey: "PROJ-1" })).toBe(true);
    expect(connector("ToolSearch", { query: "jira" })).toBe(true);
    expect(connector("Read", { file_path: PAGE })).toBe(true);
    expect(connector("Read", { file_path: abs("task", "src", "a.ts") })).toBe(false);
    expect(connector("Artifact", { file_path: PAGE })).toBe(false);
  });
  it("denies everything else, with a reason", () => {
    for (const tool of ["Bash", "Edit", "Write", "Agent", "WebFetch", "Skill", "mcp__dull__report_progress", "mcp__unity-mcp__x"]) {
      expect(page(tool, {})).toBe(false);
      expect(connector(tool, {})).toBe(false);
    }
    expect(page("mcp__claude_ai_Slack__slack_send_message", {})).toBe(false);
    const d = jobToolDecision("connector", [], "Bash", { command: "ls" }, CWD);
    expect(d.allow ? "" : d.reason).toMatch(/Bash isn't allowed/);
  });
});

describe("mainOnlyTool", () => {
  it("every Artifact* tool and the claude.ai connectors", () => {
    for (const t of ["Artifact", "ArtifactComments", "ArtifactData", "ArtifactCheck", "mcp__claude_ai_Slack__slack_read_channel"]) expect(mainOnlyTool(t)).toBe(true);
    for (const t of ["Read", "Bash", "mcp__dull__main_job", "mcp__unity-mcp__run"]) expect(mainOnlyTool(t)).toBe(false);
  });
  it("a page job still gets only Artifact and ArtifactComments", () => {
    expect(page("ArtifactCheck", { url: "https://claude.ai/artifact/x" })).toBe(false);
    expect(page("ArtifactData", {})).toBe(false);
  });
});

describe("Did line", () => {
  it("parses it with markdown marks, else none", () => {
    expect(splitDid("Did: published a page.\nhttps://claude.ai/artifact/x")).toEqual({ did: "published a page", rest: "https://claude.ai/artifact/x" });
    expect(splitDid("**Did:** read 3 Jira tickets\n\nPROJ-1 ...").did).toBe("read 3 Jira tickets");
    expect(splitDid("Here it is.\nNo summary line.").did).toBeNull();
    expect(NO_DID).toBeTruthy();
  });
  it("the connector reply: Did line, file, size and the start", () => {
    const text = connectorReply("read 1 Jira ticket", "Did: read 1 Jira ticket\nPROJ-1: Fix the login", "/n/main-jobs/mj_1.md");
    expect(text).toBe("Did: read 1 Jira ticket\nSaved the full result (2 lines, 1 KB) to /n/main-jobs/mj_1.md. Read it there.\n\nIt starts:\nPROJ-1: Fix the login");
  });
});

describe("routed page calls", () => {
  it("the instruction holds the input unchanged, as JSON", () => {
    const input = { action: "publish", file_path: "page.html", title: "Status \"today\"" };
    const text = routedInstruction("Artifact", input);
    expect(text.split("\n")[0]).toBe("Make exactly one Artifact call with this input, unchanged.");
    expect(JSON.parse(text.match(/```json\n([\s\S]*?)\n```/)![1]!)).toEqual(input);
    expect(text).toContain("give the tool's result verbatim");
  });
  it("the reason: the result as it is, or the failure; a job's answer without its Did line, or the Did line alone", () => {
    expect(routedReason("Artifact", "Main", "Did: published\nhttps://claude.ai/artifact/x", false))
      .toBe("Not an error: this account has no pages, so Dull ran this exact Artifact call on Main and it returned:\nDid: published\nhttps://claude.ai/artifact/x");
    expect(routedReason("Artifact", "Main", "The Main job failed: no reason given.", true))
      .toBe("Dull ran this Artifact call on Main, and it failed: The Main job failed: no reason given.");
    expect(withoutDid("Did: published a page\nhttps://claude.ai/artifact/x")).toBe("https://claude.ai/artifact/x");
    expect(withoutDid("**Did:** read the comments.")).toBe("Did: read the comments");
  });
  it("lastPageResult: the last Artifact or ArtifactComments call's result, verbatim, with its error flag", () => {
    const use = (id: string, name: string, input: unknown = {}) => ({ type: "assistant", message: { content: [{ type: "tool_use", id, name, input }] } });
    const result = (id: string, content: unknown, is_error?: boolean) => ({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, content, is_error }] } });
    expect(lastPageResult([use("a", "ToolSearch"), result("a", "found")])).toBeNull();
    expect(lastPageResult([use("a", "Artifact")])).toBeNull();
    expect(lastPageResult([use("a", "ArtifactComments"), result("a", [{ type: "text", text: " one " }, { type: "image" }, { type: "text", text: "two" }])]))
      .toEqual({ text: " one \ntwo", isError: false });
    const read = use("r", "Artifact", { action: "read", url: "https://claude.ai/artifact/p" });
    const publish = use("p", "Artifact", { action: "publish", file_path: "page.html" });
    const both = [read, result("r", "the page"), publish, result("p", "Refused: the page changed", true)];
    expect(lastPageResult(both, true)).toEqual({ text: "Refused: the page changed", isError: true });
    expect(lastPageResult(both.slice(0, 2), true)).toBeNull();
    expect(lastPageResult(both.slice(0, 2))).toEqual({ text: "the page", isError: false });
  });
  it("pageUrlIn: the first page link in a result", () => {
    expect(pageUrlIn("Did: published a page\nhttps://claude.ai/artifact/a1B_2-c, then https://claude.ai/artifact/z")).toBe("https://claude.ai/artifact/a1B_2-c");
    expect(pageUrlIn("Live at <https://claude.ai/code/artifact/00000000-0000-4000-8000-000000000001>.")).toBe("https://claude.ai/code/artifact/00000000-0000-4000-8000-000000000001");
    expect(pageUrlIn("Did: read the comments\nhttps://claude.ai/chat/x and https://example.com/artifact/y")).toBeNull();
  });
  it("routedPlan: a republish of a known file gets its url and a read first; a publish with a url reads first", () => {
    const known = { [KEY]: "https://claude.ai/artifact/p" };
    expect(routedPlan("Artifact", { action: "publish", file_path: PAGE, title: "P" }, CWD, known)).toEqual({
      input: { action: "publish", file_path: PAGE, title: "P", url: "https://claude.ai/artifact/p" },
      file: KEY, addedUrl: "https://claude.ai/artifact/p", readFirst: "https://claude.ai/artifact/p",
    });
    expect(routedPlan("Artifact", { file_path: "page.html" }, CWD, known)).toMatchObject({ file: KEY, addedUrl: "https://claude.ai/artifact/p" });
    const own = { action: "publish", file_path: PAGE, url: "https://claude.ai/artifact/q" };
    expect(routedPlan("Artifact", own, CWD, known)).toEqual({ input: own, file: KEY, readFirst: "https://claude.ai/artifact/q" });
  });
  it("routedPlan: a new file, a read and comments go as they are", () => {
    const other = { action: "publish", file_path: "other.html" };
    expect(routedPlan("Artifact", other, CWD, { [KEY]: "https://claude.ai/artifact/p" })).toEqual({ input: other, file: sameKey(abs("task", "other.html")) });
    for (const [tool, input] of [["Artifact", { action: "read", url: "https://claude.ai/artifact/p" }], ["ArtifactComments", { url: "https://claude.ai/artifact/p", file_path: PAGE }]] as const)
      expect(routedPlan(tool, input, CWD, { [KEY]: "https://claude.ai/artifact/p" })).toEqual({ input });
  });
  it("routedInstruction with a read first: the read, then the call unchanged, never force", () => {
    const input = { action: "publish", file_path: "page.html", url: "https://claude.ai/artifact/p" };
    const text = routedInstruction("Artifact", input, "https://claude.ai/artifact/p");
    expect(text.split("\n")[0]).toBe("Make two Artifact calls: read the page, then publish this input unchanged.");
    expect(text).toContain('1. {"action":"read","url":"https://claude.ai/artifact/p"}: only so the publish below is accepted.');
    expect(JSON.parse(text.match(/```json\n([\s\S]*?)\n```/)![1]!)).toEqual(input);
    expect(text).toContain("give the refusal verbatim and stop: never add force or overwrite_unread");
  });
});

describe("staleJobs", () => {
  const job = (id: string, status: MainJob["status"]): MainJob =>
    ({ id, kind: "page", title: id, status, model: "haiku", startedAt: "2026-11-23T10:00:00.000Z" });
  const row = (id: string, status: MainJob["status"]) => ({ event: jobRow(job(id, status)) });
  /** A log from before the extension: its own main_job row. */
  const oldRow = (id: string, status: MainJob["status"]) => ({ event: { kind: "main_job", job: job(id, status) } as unknown as TaskEvent });
  it("the jobs whose latest row is still running, in old logs too", () => {
    const events = [row("a", "running"), oldRow("b", "running"), { event: { kind: "user", text: "hi" } } as { event: TaskEvent }, row("b", "done"), oldRow("c", "running")];
    expect(staleJobs(events).map((j) => j.id)).toEqual(["a", "c"]);
    expect(staleJobs([oldRow("b", "running"), row("b", "stopped")])).toEqual([]);
    const harbor = (id: string, status: MainJob["status"]) => ({ event: { ...jobRow(job(id, status)), ext: OLD_ACCOUNTS_EXT } });
    expect(staleJobs([harbor("d", "running"), harbor("e", "running"), row("e", "stopped")]).map((j) => j.id)).toEqual(["d"]); // the id before d-0197
  });
  it("a job's row text reads as the web's job row: failed, stopped, a done job's result file", () => {
    const text = (j: Partial<MainJob>) => jobRow({ ...job("a", "running"), title: "read tickets", ...j }).text;
    expect(text({})).toBe("Main job: read tickets");
    expect(text({ status: "failed", outcome: "no access" })).toBe("Main job failed: no access");
    expect(text({ status: "stopped", outcome: "Stopped by the owner" })).toBe("Main job stopped · Stopped by the owner");
    expect(text({ status: "done", outcome: "read 3 tickets", resultPath: String.raw`C:\notes\t1\main-jobs\mj_1.md` })).toBe("Main job: read 3 tickets · mj_1.md");
  });
});
