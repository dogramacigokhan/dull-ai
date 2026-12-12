import type { PullRequestInfo, Task } from "@shared/types";

/** A PR's place in its stack: i of n, the bottom (the one on a branch no listed PR heads) is 1. */
export interface StackPlace {
  i: number;
  n: number;
}

const key = (repo: string, branch: string) => `${repo.toLowerCase()}\n${branch}`;
const byNumber = (a: PullRequestInfo, b: PullRequestInfo) => a.number - b.number;

function groupBy(prs: readonly PullRequestInfo[], by: (pr: PullRequestInfo) => string) {
  const map = new Map<string, PullRequestInfo[]>();
  for (const pr of prs) map.set(by(pr), [...(map.get(by(pr)) ?? []), pr]);
  return map;
}

/**
 * The PRs grouped into stacks: B sits on A when B's base is A's head branch in the same repo. Each stack runs from its
 * bottom up, depth first (PRs on the same branch: lower number first); a PR in no stack is a group of one. Groups keep
 * the input's order by their first listed member (the input is newest first).
 */
export function prStacks(prs: readonly PullRequestInfo[]): PullRequestInfo[][] {
  const byHead = groupBy(prs, (pr) => key(pr.repo, pr.branch));
  const byBase = groupBy(prs, (pr) => key(pr.repo, pr.base));
  const isBottom = (pr: PullRequestInfo) => !byHead.get(key(pr.repo, pr.base))?.some((below) => below !== pr);

  const seen = new Set<PullRequestInfo>();
  const walk = (pr: PullRequestInfo, group: PullRequestInfo[]) => {
    if (seen.has(pr)) return;
    seen.add(pr);
    group.push(pr);
    for (const above of (byBase.get(key(pr.repo, pr.branch)) ?? []).toSorted(byNumber)) walk(above, group);
  };

  const groups: PullRequestInfo[][] = [];
  // Bottoms first; whatever is left sits on a cycle and starts at its lowest number.
  for (const start of [...prs.filter(isBottom), ...prs.toSorted(byNumber)]) {
    if (seen.has(start)) continue;
    const group: PullRequestInfo[] = [];
    walk(start, group);
    groups.push(group);
  }
  const order = new Map(prs.map((pr, at) => [pr, at]));
  const first = (group: PullRequestInfo[]) => Math.min(...group.map((pr) => order.get(pr) ?? Infinity));
  return groups.toSorted((a, b) => first(a) - first(b));
}

export interface PrRow {
  pr: PullRequestInfo;
  stack?: StackPlace;
}

/** One task's PRs; `taskId` null = the PRs none of whose tasks are known. */
export interface PrGroup {
  taskId: string | null;
  rows: PrRow[];
}

/**
 * The PRs grouped by task (owner, 2026-11-26), each PR once: under its oldest linked task (lowest number), a stack whole
 * under its bottom PR's task (or the next one up with a known task). A group lists its stacks first (bottom up), then its
 * other PRs in the input's order. Groups run by task number (a task without one last), then the PRs with no known task.
 */
export function prGroups(
  prs: readonly PullRequestInfo[],
  tasks: readonly Pick<Task, "id" | "num">[],
): PrGroup[] {
  const nums = new Map(tasks.map((t) => [t.id, t.num]));
  const rank = (taskId: string | null) => (taskId && nums.get(taskId)) || Number.MAX_SAFE_INTEGER;
  const oldestTask = (pr: PullRequestInfo) => {
    let oldest: string | null = null;
    for (const taskId of pr.taskIds) {
      if (nums.has(taskId) && (oldest === null || rank(taskId) < rank(oldest))) oldest = taskId;
    }
    return oldest;
  };

  const groups = new Map<string | null, { stacks: PrRow[]; singles: PrRow[] }>();
  for (const stack of prStacks(prs)) {
    const taskId = stack.map(oldestTask).find((t) => t !== null) ?? null;
    const group = groups.get(taskId) ?? { stacks: [], singles: [] };
    groups.set(taskId, group);
    const n = stack.length;
    if (n === 1) group.singles.push(...stack.map((pr) => ({ pr })));
    else group.stacks.push(...stack.map((pr, k) => ({ pr, stack: { i: k + 1, n } })));
  }
  const last = (taskId: string | null) => (taskId === null ? 1 : 0);
  return [...groups]
    .map(([taskId, { stacks, singles }]) => ({ taskId, rows: [...stacks, ...singles] }))
    .toSorted((a, b) => last(a.taskId) - last(b.taskId) || rank(a.taskId) - rank(b.taskId));
}

/** An uppercase project key, a dash and a number ("PROJ-123"), not inside a longer word. */
const JIRA_KEY = /(?<![\w-])[A-Z][A-Z0-9_]+-[1-9]\d*(?!\w)/g;

/** The Jira ticket keys in a PR title, each once, in order: "[PROJ-1][PROJ-2] Fix" → ["PROJ-1", "PROJ-2"]. */
export const jiraKeys = (title: string) => [...new Set(title.match(JIRA_KEY))];
