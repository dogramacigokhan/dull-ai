// routePage (d-0076): an off-Main coordinator's Artifact call runs as a page job on Main and its answer becomes the guard
// hook's text. agent.ts and the SDK's query() are faked; the job's session yields one result and ends.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { Options } from "@anthropic-ai/claude-agent-sdk";
import type { Task } from "../../../../shared/types.ts";
import { db, draftTask, notesDir, readEvents } from "../../../src/store.ts";
import { routePage } from "../../../src/extensions/accounts/mainJob.ts";
import { rowJob, sameKey } from "../../../src/extensions/accounts/mainJobRules.ts";

const fake = vi.hoisted(() => ({ dir: "", calls: [] as { prompt: string; options: Options }[], out: [] as unknown[] }));

vi.mock("@anthropic-ai/claude-agent-sdk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@anthropic-ai/claude-agent-sdk")>()),
  query: (args: { prompt: string; options: Options }) => {
    fake.calls.push(args);
    const out = fake.out.splice(0);
    return { async *[Symbol.asyncIterator]() { yield* out; }, close() {} };
  },
}));
vi.mock("../../../src/agent.ts", () => ({
  ownerApproval: () => async () => ({ behavior: "allow" }), sessionHandle: () => ({}), workFolder: () => fake.dir,
}));

fake.dir = fs.mkdtempSync(path.join(os.tmpdir(), "dull-route-page-"));
const task: Task = { ...draftTask("T", "Do it", null), folder: fake.dir, status: "running" };
db.tasks.push(task);
const signal = new AbortController().signal;
const result = (text: string, ok = true) => (ok
  ? { type: "result", subtype: "success", is_error: false, result: text, total_cost_usd: 0 }
  : { type: "result", subtype: "error_during_execution", is_error: true, errors: [text], total_cost_usd: 0 });
const toolUse = (id: string, input: unknown) =>
  ({ type: "assistant", parent_tool_use_id: null, message: { content: [{ type: "tool_use", id, name: "Artifact", input }] } });
const toolResult = (id: string, content: unknown, is_error = false) =>
  ({ type: "user", parent_tool_use_id: null, message: { content: [{ type: "tool_result", tool_use_id: id, content, is_error }] } });

describe("routePage", () => {
  it("runs the call as a page job with its files and returns the result as the hook's text", async () => {
    fake.out = [result("Did: published a page\nhttps://claude.ai/artifact/x")];
    const input = { action: "publish", file_path: "page.html", title: "P" };
    const text = await routePage(task.id, "Artifact", input, fake.dir, signal);
    expect(text).toMatch(/^Not an error: this account has no pages, so Dull ran this exact Artifact call on .+ and it returned:\nhttps:\/\/claude\.ai\/artifact\/x$/);
    const { prompt, options } = fake.calls.at(-1)!;
    expect(prompt).toContain('"file_path": "page.html"');
    expect(prompt).toContain(`Files you may read:\n- ${path.join(fake.dir, "page.html")}`);
    expect(options).toMatchObject({ cwd: fake.dir, model: "haiku" });
    expect(options.disallowedTools).not.toContain("Artifact");
    const rows = readEvents(task.id).flatMap((e) => rowJob(e.event) ?? []);
    expect(rows.map((j) => `${j.kind} ${j.status}`)).toEqual(["page running", "page done"]);
  });

  it("a published page is remembered: the next publish of that file without url goes to it, with a read first", async () => {
    const url = "https://claude.ai/code/artifact/00000000-0000-4000-8000-000000000001";
    fake.out = [result(`Did: published a page\n${url}`)];
    await routePage(task.id, "Artifact", { action: "publish", file_path: "report.html" }, fake.dir, signal);
    const file = path.join(fake.dir, "report.html");
    expect(JSON.parse(fs.readFileSync(path.join(notesDir(task.id), "routed-pages.json"), "utf8"))).toMatchObject({ [sameKey(file)]: url });

    fake.out = [result(`Did: updated a page\n${url}`)];
    const text = await routePage(task.id, "Artifact", { action: "publish", file_path: "report.html" }, fake.dir, signal);
    expect(text.split("\n")[0]).toBe(`Dull added url ${url}: this file was published to that page before, and a fresh Main session would have made a new page.`);
    expect(text).toContain("so Dull ran this exact Artifact call on");
    const { prompt } = fake.calls.at(-1)!;
    expect(prompt).toContain(`1. {"action":"read","url":"${url}"}: only so the publish below is accepted.`);
    expect(JSON.parse(prompt.match(/```json\n([\s\S]*?)\n```/)![1]!)).toEqual({ action: "publish", file_path: "report.html", url });
  });

  it("the Artifact call's own result goes back verbatim, not the job's retelling, and its url is remembered", async () => {
    const url = "https://claude.ai/artifact/long";
    const long = `Published ${url}\n${"comment line\n".repeat(4000)}end`;
    const input = { action: "publish", file_path: "long.html" };
    fake.out = [toolUse("t1", input), toolResult("t1", [{ type: "text", text: long }]), result(`Did: published a page\n${url} (comments shortened)`)];
    const text = await routePage(task.id, "Artifact", input, fake.dir, signal);
    expect(text.split("\n")[0]).toMatch(/^Not an error: this account has no pages, so Dull ran this exact Artifact call on .+ and it returned:$/);
    expect(text.slice(text.indexOf("\n") + 1)).toBe(long);
    expect(JSON.parse(fs.readFileSync(path.join(notesDir(task.id), "routed-pages.json"), "utf8"))[sameKey(path.join(fake.dir, "long.html"))]).toBe(url);
  });

  it("the call's error flag counts as failed, though the job ended fine", async () => {
    fake.out = [toolUse("t2", { action: "read", url: "https://claude.ai/artifact/x" }), toolResult("t2", "No such page", true), result("Did: tried")];
    expect(await routePage(task.id, "Artifact", { action: "read", url: "https://claude.ai/artifact/x" }, fake.dir, signal))
      .toMatch(/^Dull ran this Artifact call on .+, and it failed: No such page$/);
  });

  it("the job runs in the session's folder when it is inside the work folder, else in the work folder", async () => {
    const sub = path.join(fake.dir, "sub");
    fs.mkdirSync(sub, { recursive: true });
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "dull-route-outside-"));
    const input = { action: "publish", file_path: "notes.html" };
    for (const [cwd, ran] of [[sub, sub], [outside, fake.dir]] as const) {
      fake.out = [result("Did: published a page")];
      await routePage(task.id, "Artifact", input, cwd, signal);
      const { prompt, options } = fake.calls.at(-1)!;
      expect(options.cwd).toBe(ran);
      expect(prompt).toContain(`Files you may read:\n- ${path.join(cwd, "notes.html")}`);
    }
  });

  it("a failed job: the failure as the hook's text", async () => {
    fake.out = [result("boom", false)];
    expect(await routePage(task.id, "ArtifactComments", { action: "read", url: "https://claude.ai/artifact/x" }, fake.dir, signal))
      .toMatch(/^Dull ran this ArtifactComments call on .+, and it failed: The Main job failed: boom$/);
  });

  it("edits: no job, apply them yourself", async () => {
    const before = fake.calls.length;
    expect(await routePage(task.id, "Artifact", { action: "publish", file_path: "page.html", edits: [{ old: "a", new: "b" }] }, fake.dir, signal))
      .toMatch(/a routed call can't edit files: apply the edits to the file yourself, then publish it again\.$/);
    expect(fake.calls.length).toBe(before);
  });
});
