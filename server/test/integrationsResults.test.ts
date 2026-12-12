// A final job's full result (integrations/results.ts) and older tasks' fields folded into the generic ones (integrations/migrate.ts).
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { FleetJob, Task } from "../../shared/types.ts";
import { fullText, parseFiles, saveFull } from "../src/integrations/results.ts";
import { migrateIntegrationFields } from "../src/integrations/migrate.ts";
import type { Label } from "../src/integrations/jobs.ts";
import { draftTask, notesDir, saveTask } from "../src/store.ts";

const AT = "2026-11-20T10:00:00.000Z";
const ACME: Label = { id: "acme", name: "Acme", prefix: "acme" };
const pr = (n: number) => `https://github.com/acme/website/pull/${n}`;
const job = (x: Partial<FleetJob> = {}): FleetJob =>
  ({ id: "j-14", integration: "acme", title: "Fix login", state: "done", by: "task:t1", sentAt: AT, seenAt: AT, ...x });
const none = { files: [], unread: [] };

describe("parseFiles", () => {
  it("text files with a path, at most 8 (the rest unread), each clipped; junk dropped; null is none", () => {
    const files = Array.from({ length: 10 }, (_, i) => ({ path: ` f${i}.md `, text: `text ${i}` }));
    const out = parseFiles({ files: [...files, { path: "", text: "x" }, { path: "bin", text: 5 }, null], unread: [{ path: "a.png", why: "binary\nfile" }, { path: "b" }, { why: "x" }] });
    expect(out.files.map((f) => f.path)).toEqual(["f0.md", "f1.md", "f2.md", "f3.md", "f4.md", "f5.md", "f6.md", "f7.md"]);
    expect(out.unread).toEqual([
      { path: "a.png", why: "binary file" }, { path: "b", why: "unreadable" },
      { path: "f8.md", why: "not read: over 8 files" }, { path: "f9.md", why: "not read: over 8 files" },
    ]);
    expect(parseFiles({ files: [{ path: "big", text: "x".repeat(70_000) }] }).files[0]!.text.length).toBeLessThanOrEqual(60_000);
    expect(parseFiles(null)).toEqual(none);
  });
});

describe("fullText", () => {
  it("the done result, the messages, the linked files (or why not) and the links", () => {
    const text = fullText(ACME, job({ result: "All green", links: [pr(1)] }),
      [{ id: "m-1", from: "agent-4", at: AT, body: "Started" }, { id: "m-2", from: "unknown", body: "Done" }],
      { files: [{ path: "notes/run.md", text: "Run log\n\n" }], unread: [{ path: "shot.png", why: "binary" }] }, AT);
    const parts = text.split("\n\n");
    expect(parts[0]).toMatch(/^# Acme j-14 "Fix login": done\nSaved by Dull \d\d:\d\d from the Acme adapter\. acme_status \{ id: "j-14" \} prints it\.$/);
    expect(text).toContain("## Done result\nAll green\n\n## Messages (2)\n### m-1 · agent-4 · ");
    expect(text).toContain("\nStarted\n\n### m-2 · unknown\nDone\n\n## Linked files (2)\n### notes/run.md\nRun log\n\n### shot.png\nCouldn't read it: binary.");
    expect(text.endsWith(`## Links\n- ${pr(1)}\n`)).toBe(true);
    const bare = fullText(ACME, job(), [], none, AT);
    expect(bare).toContain("## Done result\n(none given)\n");
    expect(bare).not.toContain("## Messages");
    expect(bare).not.toContain("## Links");
  });
});

describe("saveFull", () => {
  it("writes <notes>/fleet/<job>.md and returns what it holds; nothing to save or no task: null", () => {
    const t = saveTask(draftTask("Fix login", "", null));
    const linked = { files: [{ path: "a.md", text: "A" }], unread: [{ path: "b.md", why: "gone" }] };
    const saved = saveFull(t.id, ACME, job({ result: "All green" }), [{ id: "m-1", from: "agent-4", body: "Hi" }], linked)!;
    const file = path.join(notesDir(t.id), "fleet", "j-14.md");
    expect(saved.full).toMatchObject({ path: file, messages: ["m-1"], files: ["a.md"], unread: [{ path: "b.md", why: "gone" }] });
    expect(saved.messages).toEqual(["m-1"]);
    const text = fs.readFileSync(file, "utf8");
    expect(saved.full.chars).toBe(text.length);
    expect(text).toContain("## Done result\nAll green");
    expect(saveFull(t.id, ACME, job(), [], none)).toBeNull();
    expect(saveFull("t_gone", ACME, job({ result: "ok" }), [], none)).toBeNull();
    expect(saveFull(t.id, ACME, job({ links: [pr(1)] }), [], none)?.full).not.toHaveProperty("unread");
  });
});

describe("migrateIntegrationFields", () => {
  const known = [{ id: "my-fleet", jobRe: /^j-[0-9]+$/ }, { id: "acme", jobRe: /^a[0-9]+$/ }];
  const report = { at: AT, used: "j-1", worked: "-", didnt: "-", improve: "-" };
  const old = (x: Record<string, unknown>) => ({ ...draftTask("Old", "", null), ...x }) as unknown as Task;

  it("folds <camel id>Report / ReportMissing / Draft into the generic fields; existing ones win; old keys go", () => {
    const t = old({
      myFleetReport: report, myFleetReportMissing: "2026-11-19T00:00:00.000Z",
      myFleetDraft: { writtenAt: AT, print: "p1", kind: "my-fleet" }, acmeDraft: { writtenAt: AT, print: "p2" },
      acmeReport: { used: "no at" },
    });
    expect(migrateIntegrationFields(t, known)).toBe(true);
    expect(t.integrationReports).toEqual({ "my-fleet": report });
    expect(t.integrationReportMissing).toEqual({ "my-fleet": "2026-11-19T00:00:00.000Z" });
    expect(t.integrationDraft).toEqual({ integration: "my-fleet", writtenAt: AT, print: "p1", kind: "integration" }); // first wins
    const raw = t as unknown as Record<string, unknown>;
    for (const k of ["myFleetReport", "myFleetReportMissing", "myFleetDraft", "acmeDraft"]) expect(raw).not.toHaveProperty(k);
    expect(raw.acmeReport).toEqual({ used: "no at" }); // not a report: left alone
    expect(migrateIntegrationFields(t, known)).toBe(false);

    const kept = old({ acmeReport: report, integrationReports: { acme: { ...report, used: "newer" } }, acmeDraft: { writtenAt: AT, print: "p" } });
    migrateIntegrationFields(kept, known);
    expect(kept.integrationReports?.acme?.used).toBe("newer");
    expect(kept.integrationDraft?.kind).toBe("dull");
  });

  it("jobs: the integration whose job id matches (else the first), send fields under fields, via and queuePath dropped", () => {
    const t = old({ fleet: [
      { ...job({ id: "a7" }), integration: undefined, via: "runner", queuePath: "/q", needs: ["android"], model: "opus" },
      { ...job({ id: "x-1" }), integration: undefined, effort: "high", fields: { effort: "low", note: "n" } },
      job({ id: "j-3", integration: "acme" }),
    ] });
    expect(migrateIntegrationFields(t, known)).toBe(true);
    const [a, b, c] = t.fleet!;
    expect(a).toMatchObject({ integration: "acme", fields: { needs: ["android"], model: "opus" } });
    for (const k of ["via", "queuePath", "needs", "model"]) expect(a).not.toHaveProperty(k);
    expect(b).toMatchObject({ integration: "my-fleet", fields: { effort: "low", note: "n" } });
    expect(c).toEqual(job({ id: "j-3", integration: "acme" }));
    expect(migrateIntegrationFields(t, known)).toBe(false);
  });

  it("changes nothing without a known integration", () => {
    const t = old({ acmeReport: report, fleet: [{ ...job(), integration: undefined }] });
    expect(migrateIntegrationFields(t, [])).toBe(false);
    expect((t as unknown as Record<string, unknown>).acmeReport).toEqual(report);
  });
});
