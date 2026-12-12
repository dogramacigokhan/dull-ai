// PRs section (PRODUCT §21): push output, PR links, which events link a task, and the review state.
import { describe, expect, it } from "vitest";
import type { FleetJob, Task, TaskEvent } from "../../shared/types.ts";
import {
  type Created, type GqlPr, type KnownPr, type PrLink, createdWhile, foldEvent, githubRepo, lostPrLinks, newFold, parsePush, prKey, prQueries,
  prUrls, relatedTaskIds, reviewState, taskLinks, unverified, workedLinks,
} from "../src/prs.ts";

const Y = "acme/website";
const at = (s: number) => new Date(Date.UTC(2026, 10, 25, 12, 0, s)).toISOString();
const pr = (n: number) => `https://github.com/o/r/pull/${n}`;
const t1 = { id: "t1" } as Task;
const me = "octo-dev";
const made = (when: string, author: string | null = me): Created => ({ at: when, author });
const folded = (events: [string, TaskEvent][]) => {
  const f = newFold();
  for (const [when, e] of events) foldEvent(f, "t1", e, when);
  return new Map([["t1", f]]);
};
const bash = (id: string, command: string, parentToolUseId: string | null = null): TaskEvent =>
  ({ kind: "tool", toolUseId: id, name: "Bash", summary: command, input: { command }, parentToolUseId });
const result = (id: string, preview: string, prs?: string[]): TaskEvent =>
  ({ kind: "tool_result", toolUseId: id, isError: false, preview, ...(prs ? { prs } : {}) });

describe("push output", () => {
  it("reads new and updated branches under each To line", () => {
    expect(parsePush([
      "To github.com:acme/website.git",
      " * [new branch]              feature/e2e-discard-x -> feature/e2e-discard-x",
      "branch 'feature/e2e-discard-x' set up to track 'origin/feature/e2e-discard-x'.",
    ].join("\n"))).toEqual([{ repo: Y, branch: "feature/e2e-discard-x" }]);
    expect(parsePush([
      "To github.com:acme/website.git",
      "   1111111aaaa..2222222bbbb  topic-1of2 -> feature/PROJ-12-login-form",
      "To https://github.com/o/r",
      " + 3333333cccc...4444444dddd  wt -> refs/heads/feature/forced (forced update)",
    ].join("\n"))).toEqual([
      { repo: Y, branch: "feature/PROJ-12-login-form" },
      { repo: "o/r", branch: "feature/forced" },
    ]);
  });
  it("has no repo without a To line; skips a non-GitHub remote, a fetch, deletes, rejects, main and a clipped last line", () => {
    expect(parsePush("   5555555eeee..6666666ffff  feature/x -> feature/x")).toEqual([{ repo: null, branch: "feature/x" }]);
    expect(parsePush([
      " * branch                    feature/y -> FETCH_HEAD",
      "From github.com:o/r",
      "   aaaa111..bbbb222  feature/z -> origin/feature/z",
      "To gitlab.com:o/r.git",
      "   aaaa111..bbbb222  feature/elsewhere -> feature/elsewhere",
      "To git@github.com:o/r.git",
      " - [deleted]         feature/old",
      " ! [rejected]        feature/a -> feature/a (non-fetch first)",
      " = [up to date]      feature/b -> feature/b",
      " * [new tag]         v1 -> v1",
      "   aaaa111..bbbb222  main -> main",
      "remote: https://github.com/o/r/pull/new/feature/c",
      "   aaaa111..bbbb222  feature/c -> feature/c",
      "   aaaa111..bbbb222  feature/clipped -> feature/cli…",
    ].join("\n"))).toEqual([{ repo: "o/r", branch: "feature/c" }]);
  });
  it("knows GitHub remote URLs", () => {
    for (const url of ["github.com:o/r.git", "git@github.com:o/r.git", "https://github.com/o/r", "https://github.com/o/r.git", "ssh://git@github.com/o/r"])
      expect(githubRepo(url)).toBe("o/r");
    expect(githubRepo("git@gitlab.com:o/r.git")).toBeNull();
  });
  it("PR links, not /pull/new/", () => {
    expect(prUrls("see https://github.com/o/r/pull/12/files and https://github.com/o/r/pull/new/feature/x"))
      .toEqual([{ repo: "o/r", number: 12 }]);
  });
});

describe("which events link a task", () => {
  const fold = (events: TaskEvent[]) => [...folded(events.map((e, i) => [at(i), e])).get("t1")!.links.values()];

  it("a push's and a gh pr create's result (sub-agents' too); not other tool results", () => {
    expect(fold([
      bash("a", "git -C /w push -u origin feature/x 2>&1 | tail -3 && gh pr create --draft --title X", "parent"),
      bash("b", "gh pr view 7"),
      result("b", pr(7)),
      result("a", `To github.com:o/r.git\n * [new branch]  feature/x -> feature/x\n${pr(8)}`),
      result("a", `To github.com:o/r.git\n * [new branch]  feature/again -> feature/again`),
    ])).toEqual([{ repo: "o/r", branch: "feature/x" }, { repo: "o/r", number: 8 }]);
  });
  it("push_branches' system row links its branches, not main or master; a plain system row links nothing", () => {
    expect(fold([
      { kind: "system", text: `see ${pr(3)}` },
      { kind: "system", text: "Pushed to o/r (fast-forward): …", pushed: [
        { repo: "o/r", branch: "feature/a" }, { repo: null, branch: "pr/b" }, { repo: "o/r", branch: "main" }, { repo: "o/r", branch: "master" },
      ] },
    ])).toEqual([{ repo: "o/r", branch: "feature/a" }, { repo: null, branch: "pr/b" }]);
  });
  it("the owner's messages, the coordinator's own text and its reports; not sub-agents' text", () => {
    expect(fold([
      { kind: "user", text: `look at ${pr(1)}` },
      { kind: "text", text: pr(2), parentToolUseId: null },
      { kind: "text", text: pr(3), parentToolUseId: null, agentId: "task:t1" },
      { kind: "text", text: pr(4), parentToolUseId: "p1", agentId: "task:t1:sub" },
      { kind: "text", text: pr(5), parentToolUseId: null, agentId: "task:t1:sub" },
      { kind: "report", report: { stepId: "s", status: "done", bullets: [`opened ${pr(6)}`], etaAt: null, risks: [pr(1)], at: "" } },
    ]).map((l) => ("number" in l ? l.number : l.branch))).toEqual([1, 2, 3, 6]);
  });
  it("adds the description's PR links and the worktree branches at query time", () => {
    const t = { id: "t1", description: `Fix ${pr(9)}`, worktreeAt: { branch: "worktree-a" }, worktreeRemoved: { branch: "worktree-b" } } as Task;
    expect(taskLinks([t], new Map())).toEqual(new Map([["t1", [{ repo: "o/r", number: 9 }, { repo: null, branch: "worktree-a" }, { repo: null, branch: "worktree-b" }]]]));
  });
  it("asks for PRs and branches per repo in one query", () => {
    const [q] = prQueries([{ repo: "o/r", number: 9 }, { repo: "O/R", branch: "feature/x" }, { repo: "o/s", number: 1 }]);
    expect(q.query).toContain('r0: repository(owner: "o", name: "r") { p9: pullRequest(number: 9) { ...F } b1: pullRequests(headRefName: "feature/x", states: OPEN, first: 5)');
    expect([...q.aliases.keys()]).toEqual(["r0.p9", "r0.b1", "r1.p1"]);
  });
  it("asks for other fields without the fragment", () => {
    const [q] = prQueries([{ repo: "o/r", number: 12 }], "{ createdAt }");
    expect(q.query).toContain("p12: pullRequest(number: 12) { createdAt }");
    expect(q.query).not.toContain("fragment");
    const [d] = prQueries([{ repo: "o/r", number: 12 }]);
    expect(d.query).toContain("p12: pullRequest(number: 12) { ...F }");
    expect(d.query).toContain("fragment F on PullRequest");
  });

  it("d-0060: the 9 PRs a script printed link once GitHub says the call created them", () => {
    const names = ["a", "b", "c", "d", "e", "f", "g", "h", "i"];
    const prs = names.map((_, i) => ({ repo: Y, number: 101 + i }));
    const folds = folded([
      ["2026-11-25T12:45:09.931Z", bash("a", "bash /n/open-prs.sh | tee /n/prs.txt")],
      ["2026-11-25T12:45:41.418Z", result("a", names.map((n, i) => `${i + 1}-${n} https://github.com/${Y}/pull/${101 + i}`).join("\n"))],
    ]);
    const created = new Map(prs.map((l, i) => [prKey(l), made(`2026-11-25T12:45:${[14, 18, 22, 25, 29, 32, 34, 37, 40][i]}Z`)]));
    expect(taskLinks([t1], folds, created, me).get("t1")).toEqual(prs);
    expect(taskLinks([t1], folds, new Map(), me).has("t1")).toBe(false);
    expect(unverified([t1], folds, new Map())).toEqual(prs);
    expect(unverified([t1], folds, created)).toEqual([]);
  });
  it("a looked-at PR, created days before the call, doesn't link", () => {
    const folds = folded([[at(0), bash("a", "gh pr view 99")], [at(2), result("a", `url: https://github.com/${Y}/pull/99`)]]);
    const created = new Map([[prKey({ repo: Y, number: 99 }), made("2026-11-20T09:00:00Z")]]);
    expect(unverified([t1], folds, new Map())).toEqual([{ repo: Y, number: 99 }]);
    expect(taskLinks([t1], folds, created, me).has("t1")).toBe(false);
    expect(unverified([t1], folds, created)).toEqual([]);
  });
  it("created within 10 s of the call", () => {
    expect([-9, -11, 39, 41].map((s) => createdWhile(at(s), [[at(0), at(30)]]))).toEqual([true, false, true, false]);
    expect(createdWhile(at(100), [[at(0), at(30)], [at(95), at(99)]])).toBe(true);
  });
  it("a printed PR links only when the owner's GitHub account opened it (any case); no viewer, no link", () => {
    const folds = folded([[at(0), bash("a", "./open.sh")], [at(5), result("a", "opened…", [pr(6)])]]);
    const links = (author: string | null, viewer: string | null) =>
      taskLinks([t1], folds, new Map([[prKey({ repo: "o/r", number: 6 }), made(at(3), author)]]), viewer).get("t1");
    expect(links(me, me)).toEqual([{ repo: "o/r", number: 6 }]);
    expect(links("Octo-Dev", me)).toEqual([{ repo: "o/r", number: 6 }]);
    expect([links("teammate", me), links(null, me), links(me, null), links(null, null)]).toEqual([undefined, undefined, undefined, undefined]);
  });
  it("gh pr create: its preview's PR links link at once, the ones only the clipped part had are candidates", () => {
    const folds = folded([[at(0), bash("a", "gh pr create --fill")], [at(5), result("a", `${pr(4)}\nCreating…`, [pr(5)])]]);
    expect([...folds.get("t1")!.links.values()]).toEqual([{ repo: "o/r", number: 4 }]);
    expect(unverified([t1], folds, new Map())).toEqual([{ repo: "o/r", number: 5 }]);
    const created = (author: string) => new Map([[prKey({ repo: "o/r", number: 5 }), made(at(3), author)]]);
    expect(taskLinks([t1], folds, created(me), me).get("t1")).toEqual([{ repo: "o/r", number: 4 }, { repo: "o/r", number: 5 }]);
    expect(taskLinks([t1], folds, created("teammate"), me).get("t1")).toEqual([{ repo: "o/r", number: 4 }]);
  });
  it("a background script's PRs link when a later call reads its output file; the same read alone doesn't", () => {
    const out = "/private/tmp/claude-501/-Users-x/0285ba3a/tasks/bv4ov8ftt.output";
    const read: [string, TaskEvent][] = [
      [at(61), { kind: "tool", toolUseId: "r", name: "Read", summary: out, input: { file_path: out }, parentToolUseId: null }],
      [at(62), result("r", `1-a ${pr(7)}`)],
    ];
    const created = new Map([[prKey({ repo: "o/r", number: 7 }), made(at(30))]]);
    const background = folded([
      [at(0), bash("a", "bash /n/open-prs.sh")],
      [at(1), result("a", `Command running in background with ID: bv4ov8ftt. Output is being written to: ${out}. You will be notified when it completes. ...`)],
      ...read,
    ]);
    expect(taskLinks([t1], background, created, me).get("t1")).toEqual([{ repo: "o/r", number: 7 }]);
    expect(taskLinks([t1], folded(read), created, me).has("t1")).toBe(false);
  });
  it("lostPrLinks: the PR links the preview lost, unique, at most 20", () => {
    expect(lostPrLinks([pr(1), `${pr(2)}/files`, pr(3), pr(2), pr(45)].join("\n"), `${pr(1)}\nhttps://github.com/o/r/pull/4…`))
      .toEqual([pr(2), pr(3), pr(45)]);
    const many = Array.from({ length: 30 }, (_, i) => pr(i + 1)).join("\n");
    expect(lostPrLinks(many, "")).toEqual(Array.from({ length: 20 }, (_, i) => pr(i + 1)));
    expect(lostPrLinks(many, many)).toEqual([]);
  });
});

describe("fleet jobs", () => {
  const job = (j: Partial<FleetJob>) => ({ id: "j-1", title: "J", state: "done", by: "task:t1", sentAt: at(0), seenAt: at(600), ...j }) as FleetJob;

  it("link the PRs created while they ran (any author), and a draft-pr job's branch unless it is master or its base", () => {
    const t = { id: "t1", fleet: [
      job({ links: [pr(1), pr(2)], returns: "result", repo: Y, branch: "feature/result" }),
      job({ returns: "draft-pr", repo: Y, branch: "feature/a", base: "master" }),
      job({ returns: "draft-pr", repo: Y, branch: "master" }),
      job({ returns: "draft-pr", repo: Y, branch: "feature/base", base: "feature/base" }),
    ] } as Task;
    const created = new Map([[prKey({ repo: "o/r", number: 1 }), made(at(300), "fleet-bot")], [prKey({ repo: "o/r", number: 2 }), made(at(-60))]]);
    const expected = [{ repo: Y, branch: "feature/a" }, { repo: "o/r", number: 1 }];
    expect(taskLinks([t], new Map(), created, me).get("t1")).toEqual(expected);
    expect(taskLinks([t], new Map(), created).get("t1")).toEqual(expected);
  });
  it("a PR both a tool call printed and a job brought back links when either rule passes", () => {
    const t = { id: "t1", fleet: [job({ links: [pr(1)] })] } as Task;
    const folds = folded([[at(290), bash("a", "gh pr list")], [at(291), result("a", pr(1))]]);
    expect(taskLinks([t], folds, new Map([[prKey({ repo: "o/r", number: 1 }), made(at(300), "fleet-bot")]]), me).get("t1"))
      .toEqual([{ repo: "o/r", number: 1 }]);
  });
});

describe("review state", () => {
  const base: GqlPr = {
    number: 1, title: "T", url: "https://github.com/o/r/pull/1", isDraft: false, state: "OPEN", headRefName: "f", baseRefName: "master",
    updatedAt: "2026-11-22T10:00:00Z", author: { login: "me" }, headRepositoryOwner: { login: "o" }, reviewDecision: null,
    latestReviews: { nodes: [] }, latestOpinionatedReviews: { nodes: [] }, reviewRequests: { nodes: [] },
  };
  const review = (login: string, state: string) => ({ author: { login }, state });
  const user = (login: string) => ({ requestedReviewer: { __typename: "User", login } });

  it("approved by GitHub's decision while three are still requested", () => {
    const approved = [review("ann", "APPROVED"), review("bob", "APPROVED")];
    expect(reviewState({
      ...base, reviewDecision: "APPROVED", latestReviews: { nodes: approved }, latestOpinionatedReviews: { nodes: approved },
      reviewRequests: { nodes: [user("cat"), user("dan"), user("eve")] },
    })).toEqual({
      review: "approved",
      reviewers: [
        { login: "cat", state: "pending" }, { login: "dan", state: "pending" }, { login: "eve", state: "pending" },
        { login: "ann", state: "approved" }, { login: "bob", state: "approved" },
      ],
    });
  });
  it("a draft with no reviews and no decision is pending", () => {
    expect(reviewState({ ...base, isDraft: true })).toEqual({ review: "pending", reviewers: [] });
  });
  it("one changes request blocks; a re-request makes that reviewer pending", () => {
    const changes = (requested: string[], others: ReturnType<typeof review>[] = []) => {
      const nodes = [review("ann", "CHANGES_REQUESTED"), review("bob", "APPROVED"), ...others];
      return reviewState({
        ...base, reviewDecision: "CHANGES_REQUESTED", latestReviews: { nodes }, latestOpinionatedReviews: { nodes },
        reviewRequests: { nodes: requested.map(user) },
      });
    };
    expect(changes([])).toEqual({ review: "changes", reviewers: [{ login: "ann", state: "changes" }, { login: "bob", state: "approved" }] });
    expect(changes(["ann"])).toEqual({ review: "pending", reviewers: [{ login: "ann", state: "pending" }, { login: "bob", state: "approved" }] });
    expect(changes(["ann"], [review("cat", "CHANGES_REQUESTED")]).review).toBe("changes");
  });
  it("the author's own comment doesn't count; another's does; a team request is pending", () => {
    expect(reviewState({
      ...base, reviewDecision: "REVIEW_REQUIRED",
      latestReviews: { nodes: [review("me", "COMMENTED"), review("Zed", "COMMENTED")] },
      reviewRequests: { nodes: [{ requestedReviewer: { __typename: "Team", slug: "web" } }] },
    })).toEqual({ review: "commented", reviewers: [{ login: "Zed", state: "commented" }, { login: "web", team: true, state: "pending" }] });
    expect(reviewState({ ...base, reviewDecision: "REVIEW_REQUIRED", latestReviews: { nodes: [review("me", "COMMENTED")] } }).review).toBe("pending");
  });
  it("without branch protection: approved once someone approved", () => {
    const nodes = [review("ann", "APPROVED")];
    expect(reviewState({ ...base, latestReviews: { nodes }, latestOpinionatedReviews: { nodes } }).review).toBe("approved");
  });
});

describe("related tasks (d-0075)", () => {
  const job = (j: Partial<FleetJob>) => ({ id: "j-1", title: "J", state: "done", by: "task:t1", sentAt: at(0), seenAt: at(600), ...j }) as FleetJob;
  const num = (repo: string, number: number): PrLink => ({ repo, number });
  const branch = (repo: string | null, name: string): PrLink => ({ repo, branch: name });
  const known = (number: number, head: string, taskIds: string[] = [], repo = "o/r"): KnownPr => ({ repo, number, head, taskIds });
  const related = (links: Record<string, PrLink[]>, prs: KnownPr[] = [], id = "t1") => relatedTaskIds(id, new Map(Object.entries(links)), prs);

  it("workedLinks: every fleet job's branch, any returns; not main, master or the job's base", () => {
    expect(workedLinks({ fleet: [
      job({ returns: "result", repo: Y, branch: "feature/result" }),
      job({ returns: "commits", repo: "o/r", branch: "feature/commits", base: "master" }),
      job({ returns: "draft-pr", branch: "feature/no-repo" }),
      job({ returns: "result", repo: Y, branch: "master" }),
      job({ returns: "commits", repo: Y, branch: "main" }),
      job({ returns: "commits", repo: Y, branch: "feature/base", base: "feature/base" }),
      job({ returns: "result", repo: Y }),
    ] })).toEqual([
      { repo: Y, branch: "feature/result" }, { repo: "o/r", branch: "feature/commits" }, { repo: null, branch: "feature/no-repo" },
    ]);
    expect(workedLinks({})).toEqual([]);
  });
  it("a shared PR (repo in any case) or a shared branch relates two tasks; another repo doesn't", () => {
    expect(related({ t1: [num("o/r", 5)], t2: [num("O/R", 5)], t3: [num("o/other", 5)], t4: [num("o/r", 6)] }))
      .toEqual([{ taskId: "t2", via: ["#5"] }]);
    expect(related({ t1: [branch("o/r", "feature/x")], t2: [branch("O/r", "feature/x")], t3: [branch("o/other", "feature/x")], t4: [branch("o/r", "feature/y")] }))
      .toEqual([{ taskId: "t2", via: ["feature/x"] }]);
  });
  it("a branch with no repo matches the branch in any repo", () => {
    expect(related({ t1: [branch(null, "feature/x")], t2: [branch("o/r", "feature/x")], t3: [branch("o/s", "feature/x")] }))
      .toEqual([{ taskId: "t2", via: ["feature/x"] }, { taskId: "t3", via: ["feature/x"] }]);
    expect(related({ t1: [branch("o/r", "feature/x")], t2: [branch(null, "feature/x")] }, [], "t2")).toEqual([{ taskId: "t1", via: ["feature/x"] }]);
  });
  it("two branches with no repo (worktree branches) match only in the same project", () => {
    const projects: Record<string, string | null> = { t1: "p1", t2: "p1", t3: "p2", t4: null, t5: "p2" };
    const links = new Map(Object.entries({
      t1: [branch(null, "feature/x")], t2: [branch(null, "feature/x")], t3: [branch(null, "feature/x")], t4: [branch(null, "feature/x")],
      t5: [branch("o/r", "feature/x")],
    }));
    expect(relatedTaskIds("t1", links, [], (id) => projects[id])).toEqual([{ taskId: "t2", via: ["feature/x"] }, { taskId: "t5", via: ["feature/x"] }]);
    // no project on either side, or none known: null vs null never matches; a known repo still matches by name
    expect(relatedTaskIds("t4", links, [], (id) => projects[id])).toEqual([{ taskId: "t5", via: ["feature/x"] }]);
    expect(related({ t1: [branch(null, "feature/x")], t2: [branch(null, "feature/x")] })).toEqual([]);
  });
  it("a PR and its head branch are one key (branch repo equal or none), and a PR's taskIds link to it", () => {
    const prs = [known(5, "feature/head", ["t4"])];
    expect(related({ t1: [num("o/r", 5)], t2: [branch("o/r", "feature/head")], t3: [branch(null, "feature/head")], t5: [branch("o/s", "feature/head")] }, prs))
      .toEqual([{ taskId: "t2", via: ["#5"] }, { taskId: "t3", via: ["#5"] }, { taskId: "t4", via: ["#5"] }]);
    // the other way round: the branch task sees the PR task, and the task GitHub lists on the PR
    expect(related({ t1: [num("o/r", 5)], t2: [branch("o/r", "feature/head")] }, prs, "t2")).toEqual([{ taskId: "t1", via: ["#5"] }, { taskId: "t4", via: ["#5"] }]);
    // without GitHub's answer the PR and the branch stay apart
    expect(related({ t1: [num("o/r", 5)], t2: [branch("o/r", "feature/head")] })).toEqual([]);
  });
  it("never lists the task itself, not even when a PR's taskIds hold it", () => {
    expect(related({ t1: [num("o/r", 5), branch("o/r", "feature/x")] }, [known(5, "feature/x", ["t1"])])).toEqual([]);
  });
  it("via: shared PRs by number, then shared branches (sorted) that aren't a shared PR's head; unique; at most 3", () => {
    const mine = [branch("o/r", "zeta"), num("o/r", 9), branch("o/r", "feature/head"), num("o/r", 2), branch("o/r", "alpha")];
    expect(related({ t1: mine, t2: [...mine].reverse() }, [known(2, "feature/head")])).toEqual([{ taskId: "t2", via: ["#2", "#9", "alpha"] }]);
    expect(related({ t1: mine.slice(0, 3), t2: mine.slice(0, 3) }, [known(9, "feature/head")])).toEqual([{ taskId: "t2", via: ["#9", "zeta"] }]);
    // the same number in two repos shows once
    expect(related({ t1: [num("o/r", 4), num("o/s", 4)], t2: [num("o/r", 4), num("o/s", 4)] })).toEqual([{ taskId: "t2", via: ["#4"] }]);
  });
});
