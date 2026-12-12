// The coordinator's integration tools (docs/INTEGRATIONS.md): <prefix>_send / status / wait, and say / drop / reopen when
// the adapter lists them, for each integration on for the task (agent.ts integrationsOn: never Dull's own work). Sub-agents
// can't call them (agent.ts guardHook). Dull keeps the generic checks (title and body; with send.repo: an "owner/name"
// repo, plain branch names, the base branch on GitHub with no unpushed commits); the adapter checks its own fields.
import fs from "node:fs";
import { tool } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import type { FleetJob, FleetReturns, IntegrationInfo } from "../../../shared/types.ts";
import { taskRef } from "../../../shared/taskRef.ts";
import { addCoordinatorTools, integrationsOn, workFolder } from "../agent.ts";
import { coordinatorId } from "../agents.ts";
import { addAsk, awaitedBy } from "../agentMessages.ts";
import { remoteBranch, run, type RemoteBranch } from "../gh.ts";
import { addEvent, db, updateTask } from "../store.ts";
import { clip, hhmm, now, oneLine, validBranch } from "../util.ts";
import { findJob, isFinal, jobDetail, jobText, returnsWord } from "./jobs.ts";
import { awaitKey, hasOp, returnsOf, sendFieldShape, splitAwait } from "./manifest.ts";
import type { Integration } from "./registry.ts";
import { call, clearWaits, infoOf, markReopened, readJob, refresh, unroutedLines } from "./runner.ts";

const reply = (text: string) => ({ content: [{ type: "text" as const, text }] });
const failed = (text: string) => ({ ...reply(text), isError: true });
const TEXT_MAX = 16_000;

// ---------- pure ----------
/** `git remote -v` names the GitHub repo "owner/name" (ssh or https, with or without .git). */
export function remoteMatches(remotes: string, repo: string): boolean {
  const want = repo.trim().toLowerCase();
  for (const m of remotes.matchAll(/github\.com[:/]+([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?(?=\s|$)/gim))
    if (`${m[1]}/${m[2]}`.toLowerCase() === want) return true;
  return false;
}

/** The send's base check: the branch on GitHub, and the task's local branch of that name (null = none, or another repo). */
export function baseVerdict(repo: string, base: string, remote: RemoteBranch, local: { unpushed: number } | null):
  { ok: true; warning?: string } | { ok: false; reason: string } {
  if (remote.kind === "missing")
    return { ok: false, reason: `GitHub has no branch ${base} in ${repo} (or gh can't see the repo): push ${base} first, then send again.` };
  if (local && local.unpushed > 0)
    return { ok: false, reason: `${local.unpushed} unpushed commit${local.unpushed === 1 ? "" : "s"} on ${base}: push first, then send again.` };
  if (remote.kind === "error") return { ok: true, warning: `Couldn't check ${base} on GitHub (${remote.line}); sent anyway: make sure it's pushed.` };
  return { ok: true };
}

/** The connection in one line: "<name>: ready (line), checked hh:mm". */
export const connLine = (s: Pick<IntegrationInfo, "name" | "state" | "on" | "line" | "checkedAt">) =>
  `${s.name}: ${s.on ? s.state : "off"}${s.line ? ` (${s.line})` : ""}${s.checkedAt ? `, checked ${hhmm(s.checkedAt)}` : ""}`;

const notReady = (s: IntegrationInfo) =>
  `${connLine(s)}. Nothing was sent. Tell the owner, and keep the piece local with category "runner refused".`;

/** The id an adapter's send returned, when it is one: the manifest's job id pattern. */
const sentId = (i: Integration, v: unknown) => (typeof v === "string" && i.jobRe.test(v.trim()) ? v.trim() : null);
const strList = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && !!x.trim()).map((x) => clip(oneLine(x), 400)) : []);
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

// ---------- git ----------
/** Commits on the task's local `base` that GitHub's `remoteSha` lacks; null = no such branch here, or the folder is another repo. */
async function localBase(cwd: string, repo: string, base: string, remoteSha?: string): Promise<{ unpushed: number } | null> {
  const git = (...args: string[]) => run("git", ["-C", cwd, ...args]);
  if (!remoteMatches((await git("remote", "-v")).stdout, repo)) return null;
  const local = (await git("rev-parse", "--verify", "--quiet", `refs/heads/${base}^{commit}`)).stdout.trim();
  if (!/^[0-9a-f]{40}$/.test(local)) return null;
  if (local === remoteSha) return { unpushed: 0 };
  const known = remoteSha && (await git("cat-file", "-e", `${remoteSha}^{commit}`)).code === 0;
  const r = known ? await git("rev-list", "--count", `${remoteSha}..${local}`) : await git("rev-list", "--count", local, "--not", "--remotes");
  const n = Number(r.stdout.trim());
  return r.code === 0 && Number.isFinite(n) ? { unpushed: n } : null;
}

// ---------- the tools ----------
const taskOf = (taskId: string) => db.tasks.find((x) => x.id === taskId);

/** The integration now: ready as is, else one connect (or the one under way) waited for at most 20 s. */
async function ready(i: Integration): Promise<IntegrationInfo> {
  const s = infoOf(i.id);
  return s?.state === "ready" ? s : refresh(i.id, 20_000);
}

/** The saved full result's text; null = unreadable (moved, deleted). */
function readFull(file: string): string | null {
  try { return fs.readFileSync(file, "utf8"); } catch { return null; }
}

export function integrationTools(taskId: string, i: Integration) {
  const { name, prefix: p, manifest: m } = i;
  const jobsOf = () => (taskOf(taskId)?.fleet ?? []).filter((j) => j.integration === i.id);
  /** One of the task's jobs of this integration by id, else the reason it isn't one. */
  const ownJob = (id: string): { job: FleetJob } | { error: string } => {
    const jobs = jobsOf();
    const job = findJob(jobs, id);
    return job ? { job } : { error: `"${clip(id, 60)}" isn't one of this task's ${p}_send jobs (${jobs.map((j) => j.id).join(", ") || "none yet"}).` };
  };
  const again = (id: string) => `Its changes and messages reach you as "[Dull] ${name} ${id}" messages. To wait for it, call ${p}_wait and end your turn.`;
  const returns = returnsOf(m);
  const repoArgs: z.ZodRawShape = m.send?.repo ? {
    repo: z.string().describe('GitHub "owner/name" the work is on'),
    base: z.string().describe("The pushed branch the work starts from"),
    workBranch: z.string().describe("The branch the work goes on (or is tested on, for a result)"),
  } : {};
  const returnsArg: z.ZodRawShape = returns.length > 1
    ? { returns: z.enum(returns as [FleetReturns, ...FleetReturns[]]).describe(`What comes back: ${returns.map((r) => `${r} (${returnsWord(r)})`).join(", ")}`) }
    : {};

  // One shape whatever the manifest adds (repo fields, returns, send.fields): the handler reads it as a plain record.
  const sendShape: z.ZodRawShape = {
    title: z.string().describe(`Short job title for ${name}`),
    ...repoArgs,
    ...returnsArg,
    ...sendFieldShape(m),
    body: z.string().describe("The brief: goal, context, steps, how to verify, and what to send back; self-contained"),
  };
  const send = tool(`${p}_send`,
    `Send a piece of this task to ${name}: ${m.description} Write the body: goal, context, steps, how to verify and what comes ` +
    `back, self-contained.${m.send?.repo ? " Dull checks the base branch is pushed (refused when it isn't)." : ""} Refused while ` +
    `${name} isn't ready. Returns the new job id; its changes and messages then reach you as messages.`,
    sendShape,
    async (a: Record<string, any>) => {
      const t = taskOf(taskId);
      if (!t) return failed("This task is gone.");
      const title = clip(oneLine(String(a.title ?? "")), 200);
      const body = String(a.body ?? "").trim();
      if (!title) return failed("Give the job a title. Nothing was sent.");
      if (!body) return failed("The body is empty: write the brief. Nothing was sent.");
      const ret: FleetReturns = a.returns ?? returns[0];
      const fields = Object.fromEntries(Object.keys(m.send?.fields ?? {}).filter((k) => a[k] !== undefined).map((k) => [k, a[k]]));
      let repo: string | undefined, base: string | undefined, workBranch: string | undefined, warning: string | undefined;
      if (m.send?.repo) {
        repo = String(a.repo ?? "").trim();
        base = String(a.base ?? "").trim();
        workBranch = String(a.workBranch ?? "").trim();
        if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) return failed('repo must be GitHub\'s "owner/name". Nothing was sent.');
        if (!validBranch(base) || !validBranch(workBranch)) return failed("base and workBranch must be plain branch names. Nothing was sent.");
      }
      const s = await ready(i);
      if (s.state !== "ready") return failed(notReady(s));
      if (repo && base) {
        const remote = await remoteBranch(repo, base);
        let cwd: string | null = null;
        try { cwd = workFolder(t); } catch { /* no folder here: the GitHub check alone */ }
        const local = cwd ? await localBase(cwd, repo, base, remote.kind === "found" ? remote.sha : undefined) : null;
        const verdict = baseVerdict(repo, base, remote, local);
        if (!verdict.ok) return failed(`${verdict.reason} Nothing was sent.`);
        warning = verdict.warning;
      }
      const r = await call(i, "send", {
        input: {
          title, body, ...(repo ? { repo, base, workBranch } : {}), returns: ret, fields,
          task: { id: t.id, ref: taskRef(t.num), title: t.title },
        },
      });
      if (!r.ok) return failed(r.kind === "refused" ? `${r.reason} Nothing was sent.` : `${name} send: ${r.reason}. Check ${p}_status before sending it again.`);
      const id = sentId(i, r.out.id);
      if (!id) return failed(`${name} gave no job id (${clip(JSON.stringify(r.out), 200)}): check ${p}_status before sending it again.`);
      const at = now();
      const url = typeof r.out.url === "string" && /^https:\/\/\S+$/.test(r.out.url) ? r.out.url : undefined;
      const kept = isRecord(r.out.fields) ? r.out.fields : fields;
      const job: FleetJob = {
        id, integration: i.id, title: typeof r.out.title === "string" && r.out.title.trim() ? clip(oneLine(r.out.title), 200) : title,
        state: "open", ...(repo ? { repo, branch: workBranch, base } : {}), returns: ret,
        ...(Object.keys(kept).length ? { fields: kept } : {}), ...(url ? { url } : {}),
        by: coordinatorId(taskId), sentAt: at, seenAt: at,
      };
      updateTask(taskId, (x) => { x.fleet = [...(x.fleet ?? []).filter((j) => !(j.id === job.id && j.integration === i.id)), job]; });
      addEvent(taskId, { kind: "system", text: `${name} ${job.id} sent: "${job.title}"${repo ? ` (${repo}, returns ${returnsWord(ret)})` : ""}` });
      const where = repo ? ` (repo ${repo}, base ${base}, work branch ${workBranch}, returns ${returnsWord(ret)})` : ` (returns ${returnsWord(ret)})`;
      return reply([
        `Sent ${job.id} "${job.title}"${where}. ${again(job.id)}`,
        ...(typeof r.out.note === "string" && r.out.note.trim() ? [clip(r.out.note.trim(), 1500)] : []),
        ...strList(r.out.notes),
        warning ?? "",
      ].filter(Boolean).join("\n"));
    },
    { alwaysLoad: true });

  const status = tool(`${p}_status`,
    `${name}'s connection and this task's ${name} jobs, open ones read fresh: state, holder, branch, latest line, steps, links. ` +
    "With an id: that job's full result (the done result, its messages and linked files, saved in the task's notes folder; its " +
    "path when long) and all its links. Also the jobs you wait on and recent events that named no task's job.",
    { id: z.string().optional().describe("One job; default: all of this task's jobs") },
    async (a) => {
      const one0 = a.id ? ownJob(a.id) : null;
      if (one0 && "error" in one0) return failed(one0.error);
      const jid = one0?.job.id;
      const s = infoOf(i.id)!;
      const pick = () => jobsOf().filter((j) => !jid || j.id === jid);
      const stale: string[] = [];
      if (s.state === "ready")
        for (const j of pick())
          if ((!!jid || !isFinal(j.state)) && !(await readJob(i.id, taskId, j.id, { wake: false, full: !!jid }))) stale.push(j.id);
      const jobs = pick();
      const one = jid ? jobs[0] : undefined;
      const waits = awaitedBy(coordinatorId(taskId)).flatMap((x) => { const w = splitAwait(x); return w?.id === i.id ? [w.job] : []; });
      const lines = unroutedLines(i.id).slice(-10);
      return reply([
        connLine(infoOf(i.id)!),
        one ? `Job:\n${jobText({ ...one, line: one.line === one.result ? undefined : one.line, links: undefined, full: undefined })}\n\n` +
          jobDetail(one, one.full ? readFull(one.full.path) : null)
        : jobs.length ? `Jobs:\n${jobs.map(jobText).join("\n")}` : `No ${name} jobs yet.`,
        s.state !== "ready" && jobs.length ? `Shown as last seen: ${name} isn't ready.` : "",
        stale.length ? `Couldn't read ${stale.join(", ")} now: shown as last seen.` : "",
        waits.length ? `Waiting on: ${waits.join(", ")}` : "",
        !jid && lines.length ? `Events that named no task's job:\n${lines.map((l) => `- ${hhmm(l.at)} ${clip(l.line, 300)}`).join("\n")}` : "",
      ].filter(Boolean).join("\n\n"));
    },
    { alwaysLoad: true });

  const wait = tool(`${p}_wait`,
    `Wait for your ${name} jobs without holding a slot: it returns at once, then you end your turn. You're woken when one of ` +
    `them changes or a message on it arrives. Default: all your open ${p}_send jobs. Pass a done or dropped job's id to wait ` +
    "for its next message, reopen or end.",
    { ids: z.array(z.string()).optional().describe("Jobs to wait for, done ones too; default: all your open ones") },
    async (a) => {
      const mine = jobsOf();
      const ids = a.ids?.length ? a.ids : mine.filter((j) => !isFinal(j.state)).map((j) => j.id);
      if (!ids.length)
        return reply([
          mine.length ? mine.map((j) => `- ${j.id} ${j.state}${j.line ? `: ${clip(oneLine(j.line), 200)}` : ""}`).join("\n") : `No ${name} jobs yet.`,
          "Nothing open to wait for. To wait for a message or a reopen on a done job, pass its id.",
        ].join("\n"));
      const open: string[] = [], watched: FleetJob[] = [];
      for (const id of ids) {
        const own = ownJob(id);
        if ("error" in own) return failed(own.error);
        if (open.includes(own.job.id) || watched.some((j) => j.id === own.job.id)) continue;
        if (isFinal(own.job.state)) watched.push(own.job);
        else open.push(own.job.id);
      }
      const watch = watched.map((j) => j.id);
      if (watch.length) {
        const at = now();
        updateTask(taskId, (x) => { x.fleet = x.fleet?.map((j) => (j.integration === i.id && watch.includes(j.id) ? { ...j, watch: at } : j)); });
      }
      const all = [...open, ...watch];
      for (const id of all) addAsk(coordinatorId(taskId), awaitKey(i.id, id));
      const s = infoOf(i.id)!;
      return reply([
        `Waiting for ${all.join(", ")}. End your turn now: you're woken when ${all.length === 1 ? "it" : "one of them"} changes ` +
        "or a message on it arrives, and the task holds no slot meanwhile.",
        watched.length ? `${watched.map((j) => `${j.id} is ${j.state}`).join(", ")}: you're woken by ` +
          `${watched.length === 1 ? "its" : "their"} next message, reopen or end.` : "",
        s.state === "ready" ? "" : `${connLine(s)}: news comes only once it is ready again.`,
      ].filter(Boolean).join("\n"));
    },
    { alwaysLoad: true });

  const say = tool(`${p}_say`,
    `Message whoever works on one of your ${name} jobs. Returns ${name}'s line.`,
    {
      id: z.string().describe("The job"),
      text: z.string().describe("The message: short and self-contained, the lines that matter first"),
    },
    async (a) => {
      const own = ownJob(a.id);
      if ("error" in own) return failed(own.error);
      const text = a.text.trim();
      if (!text) return failed("Empty message.");
      if (text.length > TEXT_MAX) return failed(`Too long (${text.length} characters; at most ${TEXT_MAX}): shorten it.`);
      const s = await ready(i);
      if (s.state !== "ready") return failed(notReady(s));
      const r = await call(i, "say", { jobId: own.job.id, input: { text } });
      if (!r.ok) return failed(`${name} say: ${r.reason}`);
      return reply(`Sent on ${own.job.id}${typeof r.out.line === "string" && r.out.line.trim() ? `: ${clip(oneLine(r.out.line), 300)}` : "."}`);
    });

  const drop = tool(`${p}_drop`,
    `Drop one of your ${name} jobs, with the reason. A done or dropped job answers "already closed" (a no-op), so dropping all ` +
    "your jobs is safe.",
    {
      id: z.string().describe("The job"),
      why: z.string().describe("One line: why it is no longer needed"),
    },
    async (a) => {
      const own = ownJob(a.id);
      if ("error" in own) return failed(own.error);
      const why = oneLine(a.why);
      if (!why) return failed("Say why.");
      const closed = (j: FleetJob) => {
        clearWaits(taskId, i.id, [j.id]);
        return reply(`${j.id} is ${j.state} already: nothing to drop (already closed).`);
      };
      if (isFinal(own.job.state)) return closed(own.job);
      const s = await ready(i);
      if (s.state !== "ready") return failed(notReady(s));
      const r = await call(i, "drop", { jobId: own.job.id, input: { why } });
      if (!r.ok) {
        await readJob(i.id, taskId, own.job.id, { wake: true });
        const fresh = jobsOf().find((j) => j.id === own.job.id);
        if (fresh && isFinal(fresh.state)) return closed(fresh);
        return failed(`${name} drop: ${r.reason}.${hasOp(m, "say") ? ` If someone holds it, ask them to drop it with ${p}_say.` : ""}`);
      }
      clearWaits(taskId, i.id, [own.job.id]);
      await readJob(i.id, taskId, own.job.id, { wake: false });
      return reply(`Dropped ${own.job.id}${typeof r.out.line === "string" && r.out.line.trim() ? `: ${clip(oneLine(r.out.line), 300)}` : "."}`);
    });

  const reopen = tool(`${p}_reopen`,
    `Reopen one of your finished ${name} jobs, e.g. for review fixes on its branch. When ${name} doesn't reopen it (e.g. it ` +
    "asked whoever owns the job to do it instead), its answer says so and the job stays as it is.",
    {
      id: z.string().describe("The job, done or dropped"),
      text: z.string().describe("One line: what is asked of it now"),
    },
    async (a) => {
      const own = ownJob(a.id);
      if ("error" in own) return failed(own.error);
      const { job } = own;
      if (!isFinal(job.state)) return failed(`${job.id} is ${job.state}: ${hasOp(m, "say") ? `use ${p}_say` : "it is still open"}.`);
      const text = oneLine(a.text);
      if (!text) return failed("Say what is asked of it.");
      if (text.length > TEXT_MAX) return failed(`Too long (${text.length} characters; at most ${TEXT_MAX}): shorten it.`);
      const s = await ready(i);
      if (s.state !== "ready") return failed(notReady(s));
      const r = await call(i, "reopen", { jobId: job.id, input: { text } });
      const line = r.ok && typeof r.out.line === "string" && r.out.line.trim() ? clip(oneLine(r.out.line), 300) : "";
      if (!r.ok) { // not reopened (exit 2: refused, routed to its owner, or reopened meanwhile): never marked reopened here
        await readJob(i.id, taskId, job.id, { wake: false, final: true });
        const fresh = jobsOf().find((j) => j.id === job.id) ?? job;
        if (!isFinal(fresh.state))
          return reply(`${job.id} is ${fresh.state} again${fresh.owner ? ` (held by ${fresh.owner})` : ""}: someone reopened it ` +
            `meanwhile (${name} reopen: ${r.reason}). Your text didn't go with it${hasOp(m, "say") ? `: send it with ${p}_say` : ""}. ${again(job.id)}`);
        const newJob = `send a new job with ${p}_send${job.branch ? ` whose base is its branch ${job.branch} (pushed) and` : ""} whose body names what to fix.`;
        if (r.kind !== "refused") return failed(`${name} reopen: ${r.reason}. Else ${newJob}`);
        addEvent(taskId, { kind: "system", text: `${name} ${job.id} not reopened: ${clip(oneLine(r.reason), 300)}` });
        return reply(`${name} didn't reopen ${job.id}: ${r.reason}\nIf it asked someone else to, their reopen or reply reaches you as a ` +
          `"[Dull] ${name} ${job.id}" message: call ${p}_wait { ids: ["${job.id}"] } and end your turn. Else ${newJob}`);
      }
      addEvent(taskId, { kind: "system", text: `${name} ${job.id} reopened: ${clip(text, 300)}` });
      await markReopened(i.id, taskId, job.id);
      return reply(`Reopened ${job.id}${line ? `: ${line}` : ""}. ${again(job.id)}`);
    });

  return [send, status, wait, ...(hasOp(m, "say") ? [say] : []), ...(hasOp(m, "drop") ? [drop] : []), ...(hasOp(m, "reopen") ? [reopen] : [])];
}

// Only coordinators of tasks an integration is on for get its tools, never on Dull's own project (agent.ts integrationsOn).
addCoordinatorTools((taskId) => {
  const t = taskOf(taskId);
  return t ? integrationsOn(t).flatMap((i) => integrationTools(taskId, i)) : [];
});
