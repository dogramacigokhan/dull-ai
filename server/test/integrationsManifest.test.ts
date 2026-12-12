// An integration's manifest (integrations/manifest.ts) and the adapter protocol's pure helpers (integrations/protocol.ts).
import { describe, expect, it } from "vitest";
import {
  awaitKey, camelId, jobIdRegex, jobIdScan, parseManifest, pollOf, returnsOf, sendFieldShape, splitAwait, toolMatches, toolPrefix,
  wantsReport, type Manifest,
} from "../src/integrations/manifest.ts";
import { exitCode, jsonObject, opResult } from "../src/integrations/protocol.ts";

const base = { protocol: 1, id: "acme", name: "Acme", description: "A test fleet.", command: ["bun", "adapter.mjs"] };
const parse = (extra: Record<string, unknown> = {}) => parseManifest(JSON.stringify({ ...base, ...extra }));
const problem = (extra: Record<string, unknown>) => {
  const r = parse(extra);
  return "problem" in r ? r.problem : null;
};
const manifest = (extra: Record<string, unknown> = {}): Manifest => {
  const r = parse(extra);
  if ("problem" in r) throw new Error(r.problem);
  return r.manifest;
};

describe("parseManifest", () => {
  it("takes a minimal and a full manifest (a BOM too); routineTag lowercased", () => {
    expect(manifest()).toMatchObject(base);
    const full = manifest({
      jobId: "j-[1-9][0-9]*", requiresTool: "acme-cli", guide: "guide.md", icon: "icon.png",
      send: { repo: true, returns: ["result", "draft-pr"], fields: { needs: { type: "array", items: { type: "string" } } }, required: ["needs"] },
      ops: ["say", "drop"], blockedCommands: ["\\bacme-cli\\s+submit\\b"], report: { required: true, guide: "usage.md" },
      improvements: { projectId: "acme-tool" }, routineTag: "Acme-Fleet", poll: { jobSeconds: 5 },
    });
    expect(full.routineTag).toBe("acme-fleet");
    expect(full.send?.required).toEqual(["needs"]);
    expect("manifest" in parseManifest(`\uFEFF${JSON.stringify(base)}`)).toBe(true);
  });

  it("says why in plain words: not JSON, missing fields, bad ids, reserved ids, bad regexes, paths outside the folder", () => {
    expect(parseManifest("{ nope")).toMatchObject({ problem: expect.stringMatching(/^integration\.json isn't JSON: /) });
    expect(problem({ name: undefined })).toMatch(/^integration\.json: name /);
    expect(problem({ protocol: 2 })).toMatch(/^integration\.json: protocol /);
    expect(problem({ id: "Acme" })).toBe("integration.json: id must match ^[a-z][a-z0-9-]{1,30}$");
    for (const id of ["task", "sub", "dull"]) expect(problem({ id })).toBe("integration.json: id is reserved (task, sub, dull)");
    expect(problem({ jobId: "j-(" })).toBe("integration.json: jobId isn't a valid regex");
    expect(problem({ blockedCommands: ["ok", "[x"] })).toBe("integration.json: blockedCommands.1 isn't a valid regex");
    expect(problem({ guide: "../guide.md" })).toBe("integration.json: guide must be a plain path inside the folder");
    expect(problem({ guide: "C:/guide.md" })).toBe("integration.json: guide must be a plain path inside the folder");
    expect(problem({ icon: "icon.gif" })).toBe("integration.json: icon must be a .png or .webp file");
    expect(problem({ ops: ["say", "fly"] })).toMatch(/^integration\.json: ops\.1 /);
  });

  it("send fields: no reuse of the generic keys, required ones must exist", () => {
    expect(problem({ send: { fields: { title: { type: "string" } } } }))
      .toBe("integration.json: send.fields can't reuse title, body, repo, base, workBranch, returns or task");
    expect(problem({ send: { fields: { needs: { type: "string" } }, required: ["needs", "model", "effort"] } }))
      .toBe("integration.json: send.required names fields send.fields lacks: model, effort");
    expect(problem({ send: { fields: { "bad key": { type: "string" } } } })).toMatch(/^integration\.json: send\.fields\.bad key /);
  });
});

describe("manifest helpers", () => {
  it("names: tool prefix and camel id", () => {
    expect(toolPrefix("my-tool")).toBe("my_tool");
    expect(camelId("my-tool-2")).toBe("myTool2");
  });

  it("job ids: the whole id, and ids in a text but not inside a longer word", () => {
    const m = { jobId: "j-[1-9][0-9]*" };
    expect(jobIdRegex(m).test("j-14")).toBe(true);
    expect(jobIdRegex(m).test("j-14x")).toBe(false);
    expect(jobIdRegex(m).test("xj-14")).toBe(false);
    expect("Done: j-14, j-15. Not obj-16 or j-17x or j-18_b.".match(jobIdScan(m))).toEqual(["j-14", "j-15"]);
    expect(jobIdRegex({}).test("ab.c-1_2")).toBe(true); // the default: a plain token
    expect(jobIdRegex({}).test("-ab")).toBe(false);
  });

  it("defaults: returns, poll, report wanted", () => {
    expect(returnsOf({})).toEqual(["result"]);
    expect(returnsOf({ send: { returns: ["branch"] } })).toEqual(["branch"]);
    expect(pollOf({})).toEqual({ jobSeconds: 60, eventsSeconds: 240 });
    expect(pollOf({ poll: { jobSeconds: 5 } })).toEqual({ jobSeconds: 5, eventsSeconds: 240 });
    expect(wantsReport({ manifest: {} })).toBe(false);
    expect(wantsReport({ manifest: { report: { required: true } } })).toBe(true);
    expect(wantsReport({ manifest: { improvements: {} } })).toBe(true);
  });

  it("sendFieldShape: the manifest's JSON schemas, optional unless required", () => {
    const shape = sendFieldShape(manifest({
      send: { fields: { needs: { type: "array", items: { type: "string" } }, note: { type: "string" } }, required: ["needs"] },
    }));
    expect(Object.keys(shape)).toEqual(["needs", "note"]);
    expect(shape.needs!.safeParse(["android"]).success).toBe(true);
    expect(shape.needs!.safeParse(undefined).success).toBe(false);
    expect(shape.needs!.safeParse("android").success).toBe(false);
    expect(shape.note!.safeParse(undefined).success).toBe(true);
  });

  it("toolMatches: a Tools entry by id, or by name in any case", () => {
    expect(toolMatches({ id: "c1", name: "Acme CLI" }, "c1")).toBe(true);
    expect(toolMatches({ id: "c1", name: "Acme CLI" }, " acme cli ")).toBe(true);
    expect(toolMatches({ id: "c1", name: "Acme CLI" }, "acme")).toBe(false);
  });

  it("waits: an integration's job key splits back; agent ids don't", () => {
    expect(awaitKey("acme", "j-4")).toBe("acme:j-4");
    expect(splitAwait("acme:j-4")).toEqual({ id: "acme", job: "j-4" });
    expect(splitAwait("my-fleet:a:b")).toEqual({ id: "my-fleet", job: "a:b" });
    for (const a of ["task:t_1", "sub:t_1:2", "dull", "acme:", "Acme:j-4"]) expect(splitAwait(a)).toBeNull();
  });
});

describe("protocol", () => {
  it("jsonObject: the whole text, else from the first { to the last }; arrays and junk are none", () => {
    expect(jsonObject(' {"a":1} ')).toEqual({ a: 1 });
    expect(jsonObject('log line\n{"a":{"b":2}}\nbye')).toEqual({ a: { b: 2 } });
    expect(jsonObject("[1,2]")).toBeUndefined();
    expect(jsonObject("nothing")).toBeUndefined();
    expect(jsonObject("{ broken")).toBeUndefined();
  });

  it("exitCode: its own code, 124 when killed, 127 when it couldn't run", () => {
    expect(exitCode(null)).toBe(0);
    expect(exitCode({ code: 2 })).toBe(2);
    expect(exitCode({ killed: true })).toBe(124);
    expect(exitCode({ signal: "SIGTERM" })).toBe(124);
    expect(exitCode({ code: "ENOENT" })).toBe(127);
  });

  it("opResult: ok, refused, not connected, timed out, other failures", () => {
    expect(opResult("send", 0, '{"id":"j-4"}', "")).toEqual({ ok: true, out: { id: "j-4" }, stderr: "" });
    expect(opResult("send", 0, "sent\nok", "")).toMatchObject({ ok: false, kind: "error", reason: "send: the adapter's output isn't a JSON object (sent)" });
    expect(opResult("send", 0, "", "")).toMatchObject({ reason: "send: the adapter's output isn't a JSON object (nothing)" });
    expect(opResult("send", 2, '{"error":" No such repo "}', "warn\nlast")).toMatchObject({ ok: false, kind: "refused", reason: "No such repo", code: 2 });
    expect(opResult("send", 2, "", "first\nbusy\n")).toMatchObject({ kind: "refused", reason: "busy" });
    expect(opResult("send", 2, "out one\nout two", "")).toMatchObject({ kind: "refused", reason: "out two" });
    expect(opResult("send", 2, "", "")).toMatchObject({ kind: "refused", reason: "refused" });
    expect(opResult("job", 4, "", "token expired")).toMatchObject({ kind: "not-connected", reason: "token expired" });
    expect(opResult("job", 4, "", "")).toMatchObject({ kind: "not-connected", reason: "not connected" });
    expect(opResult("job", 124, "", "partial")).toMatchObject({ kind: "error", reason: "job timed out" });
    expect(opResult("job", 1, "", "Traceback\nBoom")).toMatchObject({ kind: "error", reason: "Boom", code: 1 });
    expect(opResult("job", 1, '{"error":"bad id"}', "")).toMatchObject({ reason: "bad id" });
    expect(opResult("job", 3, "", "")).toMatchObject({ reason: "job: the adapter exited 3" });
  });
});
