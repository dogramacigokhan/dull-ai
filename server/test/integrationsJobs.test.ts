// The job model (integrations/jobs.ts, pure): job views as patches, waking and its words, event routing, the start check,
// <prefix>_status texts and naming a job.
import { describe, expect, it } from "vitest";
import type { FleetJob, Task } from "../../shared/types.ts";
import {
  applyPatch, changeText, clipLine, downDue, downText, endsNow, eventJob, eventsText, findJob, fleetWaiters, fullSummary, isFinal,
  jobDetail, jobText, newsText, originText, parseEvents, parseJobView, routeEvents, splitHeard, staleFleetWaits, startCheck,
  trimWatch, urlsIn, viewLinks, viewMessages, withCheckFact, type Label,
} from "../src/integrations/jobs.ts";
import { jobIdScan } from "../src/integrations/manifest.ts";

const AT = "2026-11-20T10:00:00.000Z";
const LATER = "2026-11-20T10:05:00.000Z";
const ACME: Label = { id: "acme", name: "Acme", prefix: "acme" };
const SCAN = jobIdScan({ jobId: "j-[1-9][0-9]*" });
const job = (x: Partial<FleetJob> = {}): FleetJob =>
  ({ id: "j-14", integration: "acme", title: "Fix login", state: "doing", by: "task:t1", sentAt: AT, seenAt: AT, ...x });
const task = (id: string, fleet: FleetJob[], status: Task["status"] = "running") => ({ id, status, fleet }) as Task;
const pr = (n: number) => `https://github.com/acme/website/pull/${n}`;

describe("job views", () => {
  it("urlsIn: https only, trailing punctuation and markdown dropped", () => {
    expect(urlsIn(`See **${pr(1)}**, (${pr(2)}). Not http://x.y or ftp://z`)).toEqual([pr(1), pr(2)]);
  });

  it("viewLinks: links (strings or {url}), prs and the result's URLs; https, unique, at most 8", () => {
    expect(viewLinks({ links: [pr(1), { url: pr(2) }, "http://no", 5], prs: [pr(1), { url: pr(3) }] }, `Merged ${pr(4)}.`))
      .toEqual([pr(1), pr(2), pr(3), pr(4)]);
    expect(viewLinks({ links: Array.from({ length: 12 }, (_, i) => pr(i)) }, undefined)).toHaveLength(8);
  });

  it("parseJobView: only a view of the job asked for; owner and branch keys clear; steps need label and status", () => {
    expect(parseJobView(null, "j-14")).toBeNull();
    expect(parseJobView([1], "j-14")).toBeNull();
    expect(parseJobView({ id: "j-15" }, "j-14")).toBeNull();
    expect(parseJobView({}, "j-14")).toEqual({ id: "j-14", line: null });
    expect(parseJobView({
      id: "j-14", title: " Fix ", state: "doing", owner: "", branch: " ", repo: "acme/website", url: "http://not-https",
      steps: [{ label: "Build", status: "done", line: "ok" }, { label: "Test" }, { status: "doing" }, { label: "Lint", status: "doing" }],
      prs: [pr(7)],
    }, "j-14")).toEqual({
      id: "j-14", title: "Fix", state: "doing", owner: null, branch: null, repo: "acme/website",
      steps: [{ label: "Build", status: "done", line: "ok" }, { label: "Lint", status: "doing" }], links: [pr(7)], line: "ok",
    });
    expect(parseJobView({ state: "doing" }, "j-14")).not.toHaveProperty("owner"); // no key: the holder stays
  });

  it("parseJobView line: the verdict, else why it waits (string or {why}), else a final job's result, else the last step line", () => {
    const steps = [{ label: "Build", status: "done", line: "built" }];
    expect(parseJobView({ state: "doing", verdict: "Looks wrong", waiting: "x", steps }, "j-14")?.line).toBe("Looks wrong");
    expect(parseJobView({ state: "waiting", waiting: "Needs a key", steps }, "j-14")).toMatchObject({ line: "Needs a key", waiting: "Needs a key" });
    expect(parseJobView({ state: "waiting", waiting: { why: "On hold" } }, "j-14")).toMatchObject({ line: "On hold", waiting: "On hold" });
    expect(parseJobView({ state: "doing", waiting: "stale", steps }, "j-14")?.line).toBe("built");
    expect(parseJobView({ state: "done", result: "All green", steps }, "j-14")?.line).toBe("All green");
    expect(parseJobView({ state: "dropped", result: "Gave up" }, "j-14")?.line).toBe("Gave up");
    expect(parseJobView({ state: "doing", result: "partial", steps }, "j-14")?.line).toBe("built");
  });

  it("viewMessages: id and body needed, sender defaults, a time only when it parses", () => {
    expect(viewMessages({ messages: [
      { id: "m-1", from: "agent-4", at: AT, body: "Started" }, { id: "m-2", body: "Hi", at: "soon" }, { id: "m-3" }, { body: "x" }, null,
    ] })).toEqual([{ id: "m-1", from: "agent-4", at: AT, body: "Started" }, { id: "m-2", from: "unknown", body: "Hi" }]);
    expect(viewMessages({ messages: "no" })).toEqual([]);
    expect(viewMessages([])).toEqual([]);
  });

  it("applyPatch: the same object when nothing changes; owner null removes; a null line clears unless final; seenAt moves", () => {
    const j = job({ owner: "agent-4", line: "building", branch: "feature/a" });
    expect(applyPatch(j, { id: "j-14", state: "doing", owner: "agent-4", line: "building" }, LATER)).toBe(j);
    expect(applyPatch(j, { id: "j-15", state: "done" }, LATER)).toBe(j);
    const next = applyPatch(j, { id: "j-14", owner: null, line: null, branch: null }, LATER);
    expect(next).not.toHaveProperty("owner");
    expect(next).not.toHaveProperty("line");
    expect(next).toMatchObject({ branch: "feature/a", seenAt: LATER });
    const done = job({ state: "done", line: "All green" });
    expect(applyPatch(done, { id: "j-14", line: null }, LATER)).toBe(done);
    expect(applyPatch(j, { id: "j-14", state: "done", result: "ok", links: [pr(1)] }, LATER)).toMatchObject({ state: "done", result: "ok", links: [pr(1)] });
    expect([isFinal("done"), isFinal("dropped"), isFinal("drop-requested"), isFinal("waiting")]).toEqual([true, true, true, false]);
  });
});

describe("events", () => {
  const tasks = [task("t1", [job()]), task("t2", [job({ id: "j-15" })]), task("t3", [job({ id: "j-16" })], "done"),
    task("t4", [job({ id: "j-17", integration: "other" })])];

  it("parseEvents: text required, junk dropped", () => {
    expect(parseEvents({ events: [{ text: " a ", jobId: "j-14", messageId: "m-1" }, { text: "" }, { jobId: "j-1" }, null, { text: "b" }] }))
      .toEqual([{ text: "a", jobId: "j-14", messageId: "m-1" }, { text: "b" }]);
    expect(parseEvents({})).toEqual([]);
  });

  it("eventJob: its jobId when a task sent it, else the first owned id in the text (not inside a word, trailing dots off)", () => {
    expect(eventJob({ jobId: "j-14", text: "x" }, tasks, "acme", SCAN)).toBe("j-14");
    expect(eventJob({ jobId: "j-99", text: "j-99 waits on j-15." }, tasks, "acme", SCAN)).toBe("j-15");
    expect(eventJob({ text: "obj-14 and j-150 are nobody's" }, tasks, "acme", SCAN)).toBeUndefined();
    expect(eventJob({ text: "j-17 is another integration's" }, tasks, "acme", SCAN)).toBeUndefined();
    expect(eventJob({ text: "j-14 done" }, tasks, "acme")).toBeUndefined(); // no scan: only the jobId
  });

  it("routeEvents: by task; nobody's job or a finished task's stays unrouted, named by its jobId", () => {
    const r = routeEvents([
      { jobId: "j-14", text: "started", messageId: "m-1" }, { text: "j-15 needs a key" }, { text: "j-14 done" },
      { jobId: "j-16", text: "late news" }, { text: "fleet restarts at noon" }, { jobId: "j-99", text: "j-99 queued" },
    ], tasks, "acme", SCAN);
    expect(r.routed).toEqual([
      { taskId: "t1", lines: [{ job: "j-14", text: "started", messageId: "m-1" }, { job: "j-14", text: "j-14 done" }] },
      { taskId: "t2", lines: [{ job: "j-15", text: "j-15 needs a key" }] },
    ]);
    expect(r.unrouted).toEqual(["j-16: late news", "fleet restarts at noon", "j-99 queued"]);
  });

  it("splitHeard: a message the coordinator already got is heard", () => {
    const t = task("t1", [job({ heard: ["m-1"] })]);
    const lines = [{ job: "j-14", text: "a", messageId: "m-1" }, { job: "j-14", text: "b", messageId: "m-2" }, { job: "j-14", text: "c" }];
    const { fresh, heard } = splitHeard(t, "acme", { taskId: "t1", lines });
    expect(heard.map((l) => l.text)).toEqual(["a"]);
    expect(fresh.map((l) => l.text)).toEqual(["b", "c"]);
  });

  it("eventsText and clipLine: one [Dull] line per event; a long line keeps its Detail link", () => {
    const t = task("t1", [job()]);
    expect(eventsText(ACME, t, { taskId: "t1", lines: [{ job: "j-14", text: "started" }, { job: "j-99", text: "x" }] }))
      .toBe('[Dull] Acme j-14 "Fix login": started\n[Dull] Acme j-99: x');
    const url = "https://acme.test/jobs/14";
    const long = clipLine(`${"word ".repeat(400)}Detail: ${url}`, 100);
    expect(long.length).toBeLessThanOrEqual(100);
    expect(long.endsWith(` … Detail: ${url}`)).toBe(true);
    expect(clipLine("short")).toBe("short");
  });
});

describe("waking and its words", () => {
  it("originText: on origin with the short sha, not on origin, or why the check failed", () => {
    expect(originText({ branch: "b", at: AT, sha: "0123456789abcdef" })).toBe("branch b is on origin at 0123456789a (Dull checked)");
    expect(originText({ branch: "b", at: AT })).toBe("branch b is not on origin (Dull checked)");
    expect(originText({ branch: "b", at: AT, error: "gh failed" })).toBe("couldn't check branch b on origin: gh failed");
  });

  it("fullSummary: what the saved result holds, its path, and what couldn't be read", () => {
    expect(fullSummary({ path: "/n/fleet/j-14.md", at: AT, chars: 10, messages: ["m-1", "m-2"], files: ["a.md"], unread: [{ path: "b.md", why: "gone" }] }))
      .toBe("Full result (done result, messages m-1, m-2, 1 linked file): /n/fleet/j-14.md · Couldn't read b.md: gone");
    expect(fullSummary({ path: "/p", at: AT, chars: 1, messages: [], files: [] })).toBe("Full result (done result): /p");
  });

  it("newsText: state, line, branch, url; a final job adds origin, result, first other link and the status hint", () => {
    expect(newsText(ACME, job({ line: "building", url: "https://acme.test/j/14" }), "branch feature/a"))
      .toBe('[Dull] Acme j-14 "Fix login": doing · building · branch feature/a · https://acme.test/j/14');
    expect(newsText(ACME, job({ state: "done", line: "All green", result: "All green", links: [pr(1)], origin: { branch: "b", at: AT, sha: "abc" } })))
      .toBe('[Dull] Acme j-14 "Fix login": done · branch b is on origin at abc (Dull checked) · All green · ' +
        `${pr(1)} · acme_status { id: "j-14" } gives the full result and links.`);
    expect(newsText(ACME, job({ state: "done", full: { path: "/p", at: AT, chars: 1, messages: [], files: [] } })))
      .toBe('[Dull] Acme j-14 "Fix login": done · Full result (done result): /p · acme_status { id: "j-14" } prints it.');
  });

  it("changeText: a state, verdict, url or new waiting reason wakes; step lines don't; a task in review wakes only at the end", () => {
    const running = { status: "running" } as Task;
    const before = job({ line: "building" });
    expect(changeText(ACME, running, before, job({ line: "testing" }))).toBeNull();
    expect(changeText(ACME, running, before, job({ state: "waiting", line: "Needs a key" }))).toMatch(/: waiting · Needs a key$/);
    expect(changeText(ACME, running, before, job({ line: "Wrong repo" }), "Wrong repo")).toMatch(/: doing · Wrong repo$/);
    const waiting = job({ state: "waiting", line: "Needs a key" });
    expect(changeText(ACME, running, waiting, job({ state: "waiting", line: "Needs a token" }), undefined, "Needs a token")).toMatch(/Needs a token$/);
    expect(changeText(ACME, running, waiting, waiting, undefined, "Needs a key")).toBeNull();
    expect(changeText(ACME, running, before, job({ line: "building", url: "https://acme.test/j/14" }))).toMatch(/https:\/\/acme\.test\/j\/14$/);
    expect(changeText(ACME, running, before, job({ line: "building", branch: "feature/b", state: "waiting" }))).toMatch(/· branch feature\/b$/);
    const review = { status: "review" } as Task;
    expect(changeText(ACME, review, before, job({ state: "waiting" }))).toBeNull();
    expect(changeText(ACME, review, before, job({ state: "done" }))).toMatch(/: done$/);
    expect(changeText(ACME, { status: "done" } as Task, before, job({ state: "done" }))).toBeNull();
  });

  it("endsNow and trimWatch: a watched final job ends again on another final state or a new result", () => {
    expect(endsNow({ state: "doing" }, { state: "done" })).toBe(true);
    expect(endsNow({ state: "done" }, { state: "done" })).toBe(false);
    expect(endsNow({ state: "done", watch: AT }, { state: "done" })).toBe(false);
    expect(endsNow({ state: "done", watch: AT, result: "a" }, { state: "done", result: "b" })).toBe(true);
    expect(endsNow({ state: "done", watch: AT }, { state: "dropped" })).toBe(true);
    expect(endsNow({ state: "done", watch: AT }, { state: "doing" })).toBe(false);
    const watched = job({ state: "done", watch: AT });
    expect(trimWatch(watched, false)).toBe(watched);
    expect(trimWatch(watched, true)).not.toHaveProperty("watch");
    expect(trimWatch(job({ watch: AT }), false)).not.toHaveProperty("watch"); // open again
  });

  it("downText and downDue: what a waiting task hears, at most once per 6 hours", () => {
    expect(downText(ACME, { state: "refused", line: "token expired" })).toBe("[Dull] Acme is refused: token expired. Your jobs keep " +
      "running there; check with acme_status, and tell the owner if it stays down.");
    expect(downText(ACME, { state: "off" })).toMatch(/^\[Dull\] Acme is off\. /);
    const at = Date.parse(AT);
    expect(downDue(undefined, at)).toBe(true);
    expect(downDue(new Date(at - 5 * 3600_000).toISOString(), at)).toBe(false);
    expect(downDue(new Date(at - 6 * 3600_000).toISOString(), at)).toBe(true);
  });

  it("staleFleetWaits and fleetWaiters: waits nothing will wake; tasks waiting on the integration", () => {
    const fleet = [job(), job({ id: "j-15", state: "done" }), job({ id: "j-16", state: "done", watch: AT }), job({ id: "j-17", integration: "other" })];
    expect(staleFleetWaits(["acme:j-14", "acme:j-15", "acme:j-16", "acme:j-17", "acme:j-99", "task:t2", "dull"], fleet))
      .toEqual(["acme:j-15", "acme:j-17", "acme:j-99"]);
    expect(staleFleetWaits(["acme:j-14"], undefined)).toEqual(["acme:j-14"]);
    const asks: Record<string, string[]> = { t1: ["acme:j-14"], t2: ["task:t1"], t3: ["acme:j-16"], t4: ["other:j-1"] };
    const ts = [task("t1", []), task("t2", []), task("t3", [], "stopped"), task("t4", [])];
    expect(fleetWaiters(ts, (id) => asks[id] ?? [], "acme").map((t) => t.id)).toEqual(["t1"]);
  });
});

describe("start check and status texts", () => {
  it("startCheck: ready names the send tool; blocked (or off) asks the owner first", () => {
    const ready = startCheck(ACME, { on: true, state: "ready", line: "3 runners" }, AT);
    expect(ready.fact).toMatch(/^Acme: ready \(3 runners\) \(checked \d\d:\d\d\) → acme_send$/);
    expect(ready.line).toContain("mcp__dull__acme_send");
    const refused = startCheck(ACME, { on: true, state: "refused", line: "token expired" }, AT);
    expect(refused.fact).toMatch(/^Acme BLOCKED: refused: token expired \(checked \d\d:\d\d\)$/);
    expect(refused.line).toContain("AskUserQuestion");
    expect(refused.line).toContain('category "runner refused"');
    expect(startCheck(ACME, { on: false, state: "ready" }, AT).fact).toMatch(/^Acme BLOCKED: off \(checked/);
    expect(withCheckFact(["Repo: x", "Acme: ready (checked 09:00) → acme_send", "Acmeville: y"], "Acme BLOCKED: off", "Acme"))
      .toEqual(["Repo: x", "Acmeville: y", "Acme BLOCKED: off"]);
  });

  it("jobText: the job's line for <prefix>_status", () => {
    const j = job({
      owner: "agent-4", repo: "acme/website", branch: "feature/a", base: "main", returns: "draft-pr", fields: { needs: ["android", "phone"] },
      line: "testing", steps: [{ label: "Build", status: "done" }, { label: "Test", status: "doing" }], url: "https://acme.test/j/14",
      links: [pr(1), pr(2), pr(3), pr(4)], full: { path: "/p", at: AT, chars: 1, messages: [], files: [] },
    });
    expect(jobText(j)).toBe([
      '- j-14 "Fix login": doing by agent-4 · repo acme/website · branch feature/a off main · returns a draft PR · needs android,phone',
      "  testing", "  steps: Build done · Test doing", "  https://acme.test/j/14", `  ${pr(1)}`, `  ${pr(2)}`, `  ${pr(3)}`, "  full result: /p",
    ].join("\n"));
    expect(jobText(job())).toBe('- j-14 "Fix login": doing');
  });

  it("jobDetail: the full result when it fits, else its path and the result; links; branch", () => {
    expect(jobDetail(job())).toBe("Result: none yet (doing)\nLinks: none");
    expect(jobDetail(job({ state: "done", links: [pr(1)], branch: "b", base: "main" })))
      .toBe(`Result: none given\nLinks:\n- ${pr(1)}\nBranch: b off main`);
    const full = { path: "/p", at: AT, chars: 20_000, messages: [], files: [], unread: [{ path: "x.md", why: "gone" }] };
    expect(jobDetail(job({ state: "done", result: "ok", full }), "# Full")).toBe("Full result (saved at /p):\n# Full\nCouldn't read x.md: gone\nLinks: none");
    expect(jobDetail(job({ state: "done", result: "ok", full }), "x".repeat(12_001)))
      .toBe("Full result: 20000 chars saved at /p: Read it.\nResult:\nok\nCouldn't read x.md: gone\nLinks: none");
    expect(jobDetail(job({ state: "done", result: "ok", full }), null)).toMatch(/^Full result: 20000 chars saved at \/p: Read it\./);
  });

  it("findJob: the same id in any case, else the one id ending in -given or _given", () => {
    const jobs = [{ id: "j-14" }, { id: "j-114" }, { id: "x_7" }, { id: "y-7" }];
    expect(findJob(jobs, " J-14 ")).toEqual({ id: "j-14" });
    expect(findJob(jobs, "114")).toEqual({ id: "j-114" });
    expect(findJob(jobs, "14")).toEqual({ id: "j-14" }); // "j-114" ends in "14" but not "-14"
    expect(findJob(jobs, "7")).toBeUndefined(); // two match
    expect(findJob(jobs, "")).toBeUndefined();
  });
});
