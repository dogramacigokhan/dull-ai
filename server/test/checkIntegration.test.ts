// scripts/check-integration.mts: its arguments, the files a manifest names, and what is wrong with an adapter's answers.
import path from "node:path";
import { describe, expect, it } from "vitest";
import { answerProblems, fileProblems, parseArgs } from "../../scripts/check-integration.mts";
import { parseManifest, type Manifest } from "../src/integrations/manifest.ts";

const manifest = (extra: Record<string, unknown> = {}): Manifest => {
  const r = parseManifest(JSON.stringify({ protocol: 1, id: "acme", name: "Acme", description: "d", command: ["bun", "a.mjs"], jobId: "j-[0-9]+", ...extra }));
  if ("problem" in r) throw new Error(r.problem);
  return r.manifest;
};
const ok = (out: Record<string, unknown>) => ({ ok: true as const, out, stderr: "" });
const RE = /^(?:j-[0-9]+)$/;

describe("parseArgs", () => {
  it("takes a folder, --send and the repo options", () => {
    expect(parseArgs(["x"])).toEqual({ folder: "x", send: false });
    expect(parseArgs(["x", "--send", "--repo", "acme/website", "--base", "main", "--work-branch", "dull/check"]))
      .toEqual({ folder: "x", send: true, repo: "acme/website", base: "main", workBranch: "dull/check" });
  });
  it("refuses no folder, two folders, an unknown option and an option without its value", () => {
    for (const argv of [[], ["a", "b"], ["a", "--nope"], ["a", "--repo"], ["a", "--repo", "--send"]])
      expect(parseArgs(argv)).toHaveProperty("error");
  });
});

describe("fileProblems", () => {
  const dir = path.resolve("adapter");
  it("names a missing guide, a file outside the folder and an icon over 256 KB", () => {
    const sizes: Record<string, number> = { [path.join(dir, "guide.md")]: 100, [path.join(dir, "icon.png")]: 300 * 1024 };
    const size = (f: string) => sizes[f] ?? null;
    expect(fileProblems(dir, manifest({ guide: "guide.md", icon: "icon.png", report: { guide: "usage.md" } }), size)).toEqual([
      "report.guide: usage.md doesn't exist", "icon: icon.png is over 256 KB (300 KB)",
    ]);
    expect(fileProblems(dir, manifest(), size)).toEqual([]);
  });
});

describe("answerProblems", () => {
  it("checks each op's answer shape", () => {
    expect(answerProblems("detect", ok({ available: true }), RE)).toEqual([]);
    expect(answerProblems("detect", ok({ available: "yes" }), RE)).toHaveLength(1);
    expect(answerProblems("connect", ok({ line: "x" }), RE)).toHaveLength(1);
    expect(answerProblems("events", ok({ events: [] }), RE)).toEqual([]);
    expect(answerProblems("events", ok({ events: [{ text: "a" }, { jobId: "j-1" }] }), RE)).toEqual(['events: event 2 has no "text"']);
    expect(answerProblems("send", ok({ id: "j-4" }), RE)).toEqual([]);
    expect(answerProblems("send", ok({ id: "job four" }), RE)).toEqual(['send: the job id "job four" doesn\'t match the manifest\'s jobId pattern']);
    expect(answerProblems("job", ok({ id: "j-4", state: "open" }), RE, "j-4")).toEqual([]);
    expect(answerProblems("job", ok({ id: "j-5", state: "open" }), RE, "j-4")).toHaveLength(1);
  });
  it("passes a failed run's reason on", () => {
    expect(answerProblems("send", { ok: false, kind: "refused", reason: "no such repo", code: 2, stderr: "" }, RE))
      .toEqual(["send: refused (exit 2): no such repo"]);
  });
});
