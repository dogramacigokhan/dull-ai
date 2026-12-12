// A detached question card (kept across a restart) answered or declined (agent.ts respond -> answerDetached): the cards of
// related tasks that list it change only once the answer went out to the coordinator (d-0075). No session is opened: the
// delivery either queues behind an exclusive project's working task or fails on a project that is gone.
import { describe, expect, it } from "vitest";
import type { PendingRequest, Project, Task } from "../../shared/types.ts";
import { relatedEntry } from "../src/decisions.ts";
import { db, draftTask } from "../src/store.ts";
import { respond } from "../src/agent.ts";

const project = { id: "p_excl", name: "Excl", path: "", kind: "web", description: "", exclusive: true, createdAt: "" } as Project;
db.projects.push(project);
const AT = "2026-11-26T10:00:00.000Z";
const QUESTION = { question: "Which helper?", header: "H", multiSelect: false, options: [{ label: "Explicit", description: "" }] };
const card = (id: string, extra: Partial<PendingRequest> = {}): PendingRequest => ({
  id, kind: "question", toolName: "AskUserQuestion", title: "Claude has a question", summary: "", input: {}, questions: [QUESTION],
  canAlwaysAllow: false, createdAt: AT, ...extra,
});
const task = (extra: Partial<Task>): Task => {
  const t: Task = { ...draftTask("T", "", project.id), startedAt: AT, ...extra };
  db.tasks.push(t);
  return t;
};
/** Task A asleep on detached card `id`, and task B whose open card lists it. */
function pair(id: string, projectId: string) {
  const mine = card(id, { detached: true });
  const a = task({ status: "waiting", sessionId: "sess", projectId, pending: [mine] });
  const b = task({ status: "waiting", pending: [card(`${id}-b`, { related: [relatedEntry(a.id, mine, ["#7"])] })] });
  const listed = () => db.tasks.find((x) => x.id === b.id)!.pending[0].related;
  return { a, listed };
}

describe("answerDetached and related cards", () => {
  task({ status: "running" }); // holds the exclusive project: a message to another task there queues

  it("answered and delivered (queued): the related card shows the answer", async () => {
    const { a, listed } = pair("req-ok", project.id);
    await respond(a.id, { requestId: "req-ok", decision: "answer", answers: { [QUESTION.question]: "Explicit" } });
    expect(db.tasks.find((x) => x.id === a.id)!.status).toBe("queued");
    expect(listed()).toMatchObject([{ requestId: "req-ok", questions: [{ answer: "Explicit" }] }]);
    expect(listed()![0].answeredAt).toBeTruthy();
  });
  it("declined and delivered: it drops out of the related card", async () => {
    const { a, listed } = pair("req-no", project.id);
    await respond(a.id, { requestId: "req-no", decision: "deny", message: "not now" });
    expect(listed()).toBeUndefined();
  });
  it("the delivery failed: the card is back and the related card still lists it as open", async () => {
    const { a, listed } = pair("req-fail", "p_gone");
    await expect(respond(a.id, { requestId: "req-fail", decision: "answer", answers: { [QUESTION.question]: "Explicit" } })).rejects.toThrow(/Project not found/);
    expect(db.tasks.find((x) => x.id === a.id)!.pending.map((p) => p.id)).toEqual(["req-fail"]);
    expect(listed()).toMatchObject([{ requestId: "req-fail" }]);
    expect(listed()![0]).not.toHaveProperty("answeredAt");
  });
});
