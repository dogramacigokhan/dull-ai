// The e2e cases (fake model). Each case belongs to a group; groups run in
// parallel (e2e.ts), each with its own server, temp folders and fake model; a group's cases run in order.
import { spawnSync, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type {
  AuthStatus, Task, TaskEventEnvelope, Routine, RoutineSuggestion, RoutineOptimization, ProjectInspection, Settings, ThreadEntry, Conversation,
  PairingCode, Machine, Capability, Project, SseEventMap, SystemHistory, FleetJob, IntegrationInfo, WithdrawResult, PendingRequest,
  Attachment, AgentInfo, CommandApproval, Schedule,
} from "../../../shared/types.ts";
import { attachmentUrl } from "../../../shared/attachments.ts";
import { remoteNotesDir, type RunnerBundle } from "../../../shared/runner.ts";
import { taskRef } from "../../../shared/taskRef.ts";
import { dullCheckoutHolder, inOwnWorktree } from "../../src/queue.ts";
import { LOCAL_NAME, LOCAL_NAME_LOWER } from "../../src/util.ts";
import { REPLY_SEND_BACKS, SILENT_TURN_REMINDER } from "../../src/ownerReplies.ts";
import { NEVER_REPLY, ON_MIGRATION, SKIP_REPLY, textOf, unwrap, type FakeRequest } from "./fakeModel.ts";
import {
  addConfigDir, api, approveUntil, askedWith, BASE, bash, boot, callTool, checkTranscripts, cookie, DATA, ended, events, fake, fakeModelEnv, removeTemp,
  baseEnv, finished, HEARTBEAT_ENV, killAll, killPidTree, killTree, kinds, MAIN_DEVICE, mark, MODELS, PASSWORD, pause, PROJ, projectId, read, REPO, reply, runsText,
  newPort, running, scriptRuns, scriptTask, SECRETS, seedDevice, server, SERVER_DIR, serverEnv, setProjectId, settle, setup, since, spawnTracked, startGroup,
  state, statesText, statusRows, stop, sys, task, tempDir, texts, thread, until, usageEnv, waitFor, waitForFile, woke,
} from "./harness.ts";

export interface Case { group: string; name: string; fn: () => Promise<string>; agent: boolean }
export const cases: Case[] = [];
let group = "";
/** agent: the case starts an agent, so the fake model must see requests during it (else the suite stops). */
const c = (name: string, fn: () => Promise<string>, agent = true) => cases.push({ group, name, fn, agent });
/**
 * A group's own start options: env = its server env (startGroup env), made when that group starts; subscriber = the CLI
 * logs in with a fake OAuth token (plan limits only exist there).
 */
interface GroupOpts { env?: () => Record<string, string>; subscriber?: boolean }
const groupOpts = new Map<string, GroupOpts>();

// ================= core: sign-in, projects, suggest, the first run and its follow-ups =================
group = "core";
let t1: Task;

c("auth: 401 without cookie, password setup from this PC, login sets cookie", async () => {
  await api("GET", "/api/state", undefined, 401);
  const before = await api<AuthStatus>("GET", "/api/auth");
  assert(!before.configured && before.canSetup, `auth before setup: ${JSON.stringify(before)}`);
  await api("POST", "/api/login", { password: PASSWORD }, 409); // no password yet
  await api("POST", "/api/auth/setup", { password: PASSWORD }, 204); // loopback: allowed once
  await api("POST", "/api/auth/setup", { password: PASSWORD }, 409);
  await api("POST", "/api/logout", undefined, 204);
  await api("GET", "/api/state", undefined, 401);
  await api("POST", "/api/login", { password: "not the password" }, 401);
  await api("POST", "/api/login", { password: PASSWORD }, 204);
  const s = await state();
  const after = await api<AuthStatus>("GET", "/api/auth");
  assert(after.configured && !after.canSetup, `auth after setup: ${JSON.stringify(after)}`);
  assert(fs.existsSync(path.join(SECRETS, "auth.json")) && !fs.existsSync(path.join(DATA, "config.json")), "auth.json in the temp secrets dir, no token file");
  assert(s.settings.defaultPermissionMode === "auto", `a fresh install's default mode: ${s.settings.defaultPermissionMode}`);
  // The approval cases need the "default" mode (ask before edits); new tasks get it from this setting.
  const set = await api<Settings>("PATCH", "/api/settings", { models: MODELS, idleCloseMinutes: 1, defaultPermissionMode: "default" });
  assert(Object.values(set.models).every((m) => m.model === "haiku" && !m.effort), `models: ${JSON.stringify(set.models)}`);
  return `${s.projects.length} seeded projects, ${s.routines.length} routines, ${s.models.length} models`;
}, false);

c("project: inspect + add a folder", async () => {
  const ins = await api<ProjectInspection>("POST", "/api/projects/inspect", { path: PROJ });
  assert(ins.exists && ins.hasClaudeMd, JSON.stringify(ins));
  const p = await api("POST", "/api/projects", { path: PROJ, name: "Fixture", kind: "web", exclusive: true });
  setProjectId(p.id);
  return `kind guess=${ins.suggestedKind}, ${ins.skills.length} skills, mcp=${ins.mcpServers.map((m) => m.name).join("/")}`;
}, false);

c("suggest routine for a task", async () => {
  const m = mark();
  t1 = await api<Task>("POST", "/api/tasks", { title: "Write the codename to a file", description: "Create codename.txt containing the project codename from CLAUDE.md.", projectId });
  const s = await api<RoutineSuggestion>("POST", `/api/tasks/${t1.id}/suggest`);
  const shapeOk = s.kind === "existing" ? !!s.routineId && !s.newRoutine : s.kind === "tailored" ? !!s.routineId && !!s.newRoutine : !s.routineId && !!s.newRoutine;
  assert(shapeOk, `routineId/newRoutine don't match kind ${s.kind}: ${JSON.stringify(s)}`);
  // The model got the task and the saved routines (judgment is the fake's: the first saved routine).
  const asked = since(m).find((r) => r.kind === "structured" && r.text.includes("Write the codename to a file"));
  assert(asked && asked.text.includes('"id":"small-feature"'), "the suggester never got the task and the routines");
  return `pick=${s.kind} ${s.routineId ?? ""} (${s.category}) by ${s.suggestedBy}: "${s.reason}"`;
});

c("pick + edit routine snapshot, start, approve a Write from the 'phone'", async () => {
  const st = await state();
  const r = st.routines.find((x) => x.id === "small-feature")!;
  const steps = [
    { id: "s1", title: "Read CLAUDE.md", detail: `Find the codename. ${callTool("Read", { file_path: "CLAUDE.md" })}` },
    { id: "new", title: "Write the file", detail: `Create codename.txt with only the codename. ${callTool("Write", { file_path: "codename.txt", content: "ZEBRA-42" })}` },
    { id: "s5", title: "Report", detail: "One line." },
  ];
  t1 = await api<Task>("PATCH", `/api/tasks/${t1.id}`, { routine: { routineId: r.id, name: r.name, whenToUse: r.whenToUse, steps, guidelines: "", baseVersion: r.version, modified: true } });
  assert(t1.routine?.modified && t1.routine.steps[1].id !== "new", `snapshot ${JSON.stringify(t1.routine)}`);
  const m = mark();
  await api("POST", `/api/tasks/${t1.id}/start`);
  const w = await waitFor(t1.id, (t) => t.status === "waiting" || ended(t), "approval");
  assert(w.status === "waiting", `expected an approval, got ${w.status}`);
  assert(w.title === "Fixture: Write the codename to a file", `title after start: ${w.title}`);
  const req = w.pending[0];
  await api("POST", `/api/tasks/${t1.id}/respond`, { requestId: req.id, decision: "allow" });
  const done = await waitFor(t1.id, ended, "done");
  // Every step reported done or skipped: the task finishes itself (no Mark done).
  assert(done.status === "done", `status ${done.status} ${done.error}; steps ${done.steps.map((s) => `${s.stepId}:${s.status}`).join(" ")}`);
  assert(read("codename.txt") === "ZEBRA-42", `file: ${read("codename.txt")}`);
  // The routine (with the edited step's server id) reached the model, and the real Read's result came back to it.
  assert(since(m).some((r) => r.system.includes(`(stepId: ${t1.routine!.steps[1].id})`)), "the edited routine isn't in the system prompt");
  assert(askedWith(since(m), "ZEBRA-42").some((r) => r.messages.at(-1)!.role === "user"), "the Read result never reached the model");
  return `approval "${req.title}" (${req.summary.split("/").pop()}), steps=${done.steps.map((s) => `${s.stepId}:${s.status}`).join(" ")}, events: ${kinds(await events(t1.id))}`;
});

c("follow-up message on a done task resumes the same session, and it finishes itself again", async () => {
  const before = (await task(t1.id)).sessionId;
  await api("POST", `/api/tasks/${t1.id}/message`, { text: reply("FOLLOWUP-OK") });
  const t = await waitFor(t1.id, (t) => t.status === "done" && t.lastText.includes("FOLLOWUP-OK"), "follow-up");
  assert(t.sessionId === before, `new session ${t.sessionId} vs ${before}`);
  return `same session, lastText="${t.lastText}"`;
});

c("question from the agent answered from the 'phone'", async () => {
  const ask = { questions: [{ question: "Red or Blue?", header: "Color", multiSelect: false, options: [{ label: "Red", description: "The red one" }, { label: "Blue", description: "The blue one" }] }] };
  const t = await api<Task>("POST", "/api/tasks", { title: "Color", description: `${callTool("AskUserQuestion", ask)}\nThen reply with the user's answer.`, projectId });
  await api("POST", `/api/tasks/${t.id}/start`);
  const w = await waitFor(t.id, (x) => x.pending.some((p) => p.kind === "question"), "question");
  const q = w.pending[0];
  await api("POST", `/api/tasks/${t.id}/respond`, { requestId: q.id, decision: "answer", answers: { [q.questions![0].question]: "Blue" } });
  const d = await waitFor(t.id, (x) => finished(x), "finished");
  assert(/blue/i.test(d.lastText), d.lastText);
  const res = (await events(t.id)).find((e) => e.event.kind === "request_resolved")?.event;
  assert(res?.kind === "request_resolved" && res.agentId === `task:${t.id}` && res.answer?.answers["Red or Blue?"] === "Blue", JSON.stringify(res));
  const rows = (await api<ThreadEntry[]>("GET", `/api/messages/task:${t.id}`)).map((e) => e.event.kind);
  assert(rows.includes("request") && rows.includes("request_resolved"), `thread rows: ${rows.join(",")}`);
  await api("POST", `/api/tasks/${t.id}/complete`);
  return `q="${q.questions![0].question}" -> "${d.lastText}", status ${d.status}`;
});

c("stop mid-run, then resume with a message", async () => {
  const t = await api<Task>("POST", "/api/tasks", { title: "Long", description: `${bash(waitForFile("never.txt", 20))}\n${reply("NEVER")}`, projectId });
  await api("PATCH", `/api/tasks/${t.id}`, { permissionMode: "auto" });
  await api("POST", `/api/tasks/${t.id}/start`);
  await approveUntil(t.id, running("never.txt"), "the long command runs");
  const s = await api<Task>("POST", `/api/tasks/${t.id}/stop`, {});
  assert(s.status === "stopped", s.status);
  await pause(800);
  assert((await task(t.id)).status === "stopped", "status flipped after stop");
  await api("POST", `/api/tasks/${t.id}/message`, { text: reply("RESUMED") });
  const d = await waitFor(t.id, (x) => finished(x) && x.lastText.includes("RESUMED"), "resume");
  return `stopped then resumed -> "${d.lastText}", status ${d.status}`;
});

c("pause mid-run (the owner's Pause): the interrupted turn stays paused, then a message resumes it", async () => {
  const t = await api<Task>("POST", "/api/tasks", { title: "Pausable", description: `${bash(waitForFile("never-paused.txt", 20))}\n${reply("NEVER")}`, projectId });
  await api("PATCH", `/api/tasks/${t.id}`, { permissionMode: "auto" });
  await api("POST", `/api/tasks/${t.id}/pause`, {}, 400); // a draft can't pause
  await api("POST", `/api/tasks/${t.id}/start`);
  await approveUntil(t.id, running("never-paused.txt"), "the long command runs");
  const from = (await events(t.id)).at(-1)!.seq;
  const p = await api<Task>("POST", `/api/tasks/${t.id}/pause`, {});
  assert(p.status === "paused" && p.pausedFor === "owner", `after Pause: ${p.status} ${p.pausedFor}`);
  // the interrupted turn's result must not turn it into stopped
  await until(async () => (await events(t.id)).some((e) => e.seq > from && e.event.kind === "result"), "the interrupted turn's result", 20_000);
  const held = await task(t.id);
  const rows = statusRows((await events(t.id)).filter((e) => e.seq > from));
  assert(held.status === "paused" && held.pausedFor === "owner", `after its result: ${held.status} ${held.pausedFor}`);
  assert(rows[0] === "paused: Paused by you" && rows.every((r) => r.startsWith("paused")), `status rows: ${rows.join(" | ")}`);
  await api("POST", `/api/tasks/${t.id}/pause`, {}, 400); // paused already
  await api("POST", `/api/tasks/${t.id}/message`, { text: reply("RESUMED") });
  const d = await waitFor(t.id, (x) => finished(x) && x.lastText.includes("RESUMED"), "resume");
  assert(d.pausedFor !== "owner", `still paused for the owner after the resume: ${d.status}`);
  return `paused (${rows.join(" | ")}) then resumed -> "${d.lastText}", status ${d.status}`;
});

c("improve routine from the run, apply as a new version", async () => {
  const m = mark();
  const o = await api<RoutineOptimization>("POST", `/api/tasks/${t1.id}/optimize`);
  assert(o.steps.length > 0, "no steps");
  assert(since(m).some((r) => r.kind === "structured" && r.text.includes("Write the codename to a file")), "the optimizer never got the run");
  const r = await api<Routine>("POST", `/api/tasks/${t1.id}/apply-optimization`, {});
  // A new version only when the optimizer actually changed something (per-task tweaks alone don't count).
  const expected = o.changes.length ? 2 : 1;
  assert(r.version === expected && r.history.length === expected - 1, `version ${r.version}, changes ${o.changes.length}`);
  await api("POST", `/api/tasks/${t1.id}/complete`); // t1 finished itself: a no-op that doesn't count it again
  const rr = (await state()).routines.find((x) => x.id === r.id)!;
  assert(rr.stats.done >= 1 && rr.stats.done <= rr.stats.runs, `stats runs=${rr.stats.runs} done=${rr.stats.done}`);
  return `${o.changes.length} changes ("${o.summary.slice(0, 60)}"), routine v${r.version}, stats runs=${rr.stats.runs} done=${rr.stats.done}`;
});

// ================= queue: exclusive projects, the parallel limit, plan mode =================
group = "queue";

c("exclusive project: second task queues, starts when the first finishes", async () => {
  const a = await api<Task>("POST", "/api/tasks", { title: "A", description: reply("A-DONE"), projectId });
  const b = await api<Task>("POST", "/api/tasks", { title: "B", description: reply("B-DONE"), projectId });
  await api("POST", `/api/tasks/${a.id}/start`);
  const qb = await api<Task>("POST", `/api/tasks/${b.id}/start`);
  assert(qb.status === "queued", `B status ${qb.status}`);
  await waitFor(a.id, (x) => finished(x), "A done");
  const db = await waitFor(b.id, (x) => finished(x) && x.lastText.includes("B-DONE"), "B done after A");
  return `B was queued, then ran -> "${db.lastText}", status ${db.status}`;
});

c("max parallel 1: second task queues on the limit, starts when the first finishes", async () => {
  // A non-exclusive project, so only Settings.maxParallel can hold B back (queue.ts blockerFor).
  await api("PATCH", `/api/projects/${projectId}`, { exclusive: false });
  await api("PATCH", "/api/settings", { maxParallel: 1 });
  try {
    const a = await api<Task>("POST", "/api/tasks", { title: "PA", description: reply("PA-DONE"), projectId });
    const b = await api<Task>("POST", "/api/tasks", { title: "PB", description: reply("PB-DONE"), projectId });
    await api("POST", `/api/tasks/${a.id}/start`);
    const qb = await api<Task>("POST", `/api/tasks/${b.id}/start`);
    assert(qb.status === "queued", `B status ${qb.status}`);
    const row = (await events(b.id)).find((e) => e.event.kind === "status" && e.event.status === "queued");
    const detail = row?.event.kind === "status" ? (row.event.detail ?? "") : "";
    assert(detail.includes("free slot"), `queued detail: "${detail}"`);
    await waitFor(a.id, (x) => finished(x), "PA done");
    const db = await waitFor(b.id, (x) => finished(x) && x.lastText.includes("PB-DONE"), "PB done after PA");
    return `B queued ("${detail}"), then ran -> "${db.lastText}"`;
  } finally {
    await api("PATCH", "/api/settings", { maxParallel: 3 });
    await api("PATCH", `/api/projects/${projectId}`, { exclusive: true });
  }
});

c("plan mode: plan request, approve, agent proceeds", async () => {
  const t = await api<Task>("POST", "/api/tasks", {
    title: "Plan", projectId,
    description: [
      callTool("ExitPlanMode", { plan: "Create plan.txt containing the word PLANNED." }),
      callTool("Write", { file_path: "plan.txt", content: "PLANNED" }),
      callTool("mcp__dull__report_progress", { stepId: "task", status: "done", bullets: ["plan.txt written"], etaMinutes: 0 }),
      reply("PLAN-DONE"),
    ].join("\n"),
  });
  await api("PATCH", `/api/tasks/${t.id}`, { permissionMode: "plan" });
  await api("POST", `/api/tasks/${t.id}/start`);
  const w = await waitFor(t.id, (x) => x.pending.some((p) => p.kind === "plan") || finished(x), "plan");
  const p = w.pending.find((x) => x.kind === "plan");
  assert(p, `no plan request; status ${w.status}; last=${w.lastText}`);
  assert(p.plan?.includes("Create plan.txt"), `the plan request doesn't show the plan: "${p.plan}"`);
  await api("POST", `/api/tasks/${t.id}/respond`, { requestId: p.id, decision: "allow_always" });
  const d = await waitFor(t.id, (x) => finished(x) || (x.status === "waiting" && x.pending[0]?.kind === "approval"), "after plan");
  if (d.status === "waiting") await api("POST", `/api/tasks/${t.id}/respond`, { requestId: d.pending[0].id, decision: "allow" });
  const e = await waitFor(t.id, ended, "plan done");
  assert(read("plan.txt") === "PLANNED", "plan.txt missing");
  // Auto, no routine picked: it finishes itself once the coordinator reports the task done.
  const last = e.reports.at(-1);
  assert(e.status === "done", `status ${e.status} ${e.error}; last report ${last ? `${last.stepId}:${last.status}` : "none"}`);
  return `plan="${(p.plan ?? "").replace(/\s+/g, " ").slice(0, 70)}", file written, ${d.status === "waiting" ? "needed 1 more approval" : "no extra approval (auto)"}, status ${e.status}`;
});

c("c1: maxParallel 1 — a needs-you task holds no slot, a second task starts at once", async () => {
  await api("PATCH", `/api/projects/${projectId}`, { exclusive: false });
  await api("PATCH", "/api/settings", { maxParallel: 1 });
  try {
    const a = await api<Task>("POST", "/api/tasks", { title: "NA", description: `${callTool("Write", { file_path: "np.txt", content: "NP" })}\n${reply("NA-DONE")}`, projectId });
    await api("POST", `/api/tasks/${a.id}/start`);
    const w = await waitFor(a.id, (x) => x.status === "waiting" || finished(x), "A asks for approval");
    assert(w.status === "waiting" && w.pending.length > 0, `A should wait on an approval, got ${w.status}`);
    const b = await api<Task>("POST", "/api/tasks", { title: "NB", description: reply("NB-DONE"), projectId });
    const sb = await api<Task>("POST", `/api/tasks/${b.id}/start`);
    assert(sb.status !== "queued", `B queued behind a needs-you task: ${sb.status}`);
    const db = await waitFor(b.id, (x) => finished(x) && x.lastText.includes("NB-DONE"), "B done");
    await settle(a.id, "A after approval");
    assert(read("np.txt") === "NP", "A's write after the approval");
    return `A waiting on "${w.pending[0].title}", B started at once (${sb.status}) -> "${db.lastText}"`;
  } finally {
    await api("PATCH", "/api/settings", { maxParallel: 3 });
    await api("PATCH", `/api/projects/${projectId}`, { exclusive: true });
  }
});

function git(cwd: string, ...args: string[]) {
  const r = spawnSync("git", ["-c", "user.name=e2e", "-c", "user.email=e2e@example.invalid", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8" });
  assert(r.status === 0, `git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}
/** A clone (branch main, pushed, origin/HEAD set) of a fresh bare origin, holding `files`. */
function gitClone(name: string, files: string[]): string {
  const root = tempDir(name);
  const origin = path.join(root, "origin.git");
  const clone = path.join(root, "clone");
  git(root, "init", "--bare", "-b", "main", origin);
  for (const f of files) {
    fs.mkdirSync(path.join(clone, path.dirname(f)), { recursive: true });
    fs.writeFileSync(path.join(clone, f), `# ${f}\n`);
  }
  git(clone, "init", "-b", "main");
  git(clone, "add", "-A");
  git(clone, "commit", "-m", "seed");
  git(clone, "remote", "add", "origin", origin);
  git(clone, "push", "-u", "origin", "main");
  git(clone, "remote", "set-head", "origin", "main");
  return clone;
}

c("worktree: a subfolder project's task runs in its own sparse git worktree and honours the main checkout's settings.local.json; no git repo -> start 400", async () => {
  const clone = gitClone("wt", ["app/CLAUDE.md", "other/README.md"]);
  fs.mkdirSync(path.join(clone, ".claude"));
  // Untracked, so the worktree has no copy: the CLI reads local settings from the canonical git root (the main checkout).
  fs.writeFileSync(path.join(clone, ".claude", "settings.local.json"), JSON.stringify({ worktree: { sparsePaths: ["app"] }, permissions: { allow: ["Bash(touch main-config.txt)"] } }));
  const p = await api<Project>("POST", "/api/projects", { path: path.join(clone, "app"), name: "Worktree fixture", kind: "web", exclusive: false });
  let t = await api<Task>("POST", "/api/tasks", { title: "Where am I", projectId: p.id, worktree: true, description: `${bash("touch main-config.txt")}\n${bash('node -p "process.cwd()"')}\nReply with the line containing: worktrees` });
  await api("PATCH", `/api/tasks/${t.id}`, { permissionMode: "default" });
  await api("POST", `/api/tasks/${t.id}/start`);
  t = await settle(t.id, "the worktree task");
  const wt = t.worktreeAt;
  assert(wt, `no worktreeAt; status ${t.status} ${t.error}`);
  const ev = await events(t.id);
  const made = sys(ev, "Worktree:");
  const init = sys(ev, "").find((e) => (e.event as { text: string }).text.includes(` · ${wt.folder} · `));
  const info = `${JSON.stringify(wt)}; row "${(made[0]?.event as { text: string } | undefined)?.text}"; -> "${t.lastText}", ${t.status}`;
  const worktrees = path.join(fs.realpathSync(clone), ".claude", "worktrees");
  assert(finished(t), `status ${t.status} ${t.error}; ${info}`);
  assert(path.dirname(wt.path) === worktrees && fs.existsSync(wt.path) && wt.folder === path.join(wt.path, "app"), `worktree folder; ${info}`);
  assert(wt.branch === `worktree-${path.basename(wt.path)}` && git(clone, "branch", "--list", wt.branch).includes(wt.branch), `branch; ${info}`);
  assert(wt.base === "origin/main" && wt.sparsePaths?.join() === "app", `base / sparse paths; ${info}`);
  assert(made.length === 1 && init && made[0].seq < init.seq, `the Worktree row before the session's init row (cwd = worktree folder); ${info}`);
  assert(t.lastText === wt.folder, `pwd in the session; ${info}`);
  assert(fs.existsSync(path.join(wt.folder, "CLAUDE.md")) && !fs.existsSync(path.join(wt.path, "other")), `sparse checkout; ${info}`);
  const asked = ev.flatMap((e) => (e.event.kind === "request" ? [e.event.request.summary] : []));
  const ranTouch = fs.existsSync(path.join(wt.folder, "main-config.txt")) && !fs.existsSync(path.join(wt.path, ".claude", "settings.local.json"));
  // Windows: the CLI (SDK 0.3.323) doesn't read the main checkout's settings.local.json in a worktree, so it asks (d-0086).
  const rootRule = process.platform === "win32" || !asked.some((s) => s.includes("touch"));
  assert(ranTouch && rootRule, `the main checkout's allow rule; asked: ${asked.join(" | ")}; ${info}`);
  // Not in a git repository: Start answers 400 and the task stays a draft.
  const plain = await api<Project>("POST", "/api/projects", { path: tempDir("nogit"), name: "No git", kind: "web", exclusive: false });
  const n = await api<Task>("POST", "/api/tasks", { title: "No repo", projectId: plain.id, worktree: true, description: reply("NOPE") });
  const refused = JSON.stringify(await api("POST", `/api/tasks/${n.id}/start`, undefined, 400));
  assert(refused.includes("isn't in a git repository") && (await task(n.id)).status === "draft", `no-git start: ${refused}`);
  return `${info}; no git -> 400 ${refused}`;
});

export const rowText = (e: TaskEventEnvelope) => (e.event as { text: string }).text;
/** The text blocks of a request's last user message with text. */
export const userTexts = (r: FakeRequest | undefined) => {
  const m = r?.messages.findLast((x) => x.role === "user" && textOf(x.content).trim());
  return typeof m?.content === "string" ? [m.content] : (m?.content ?? []).flatMap((b) => (b.type === "text" && b.text ? [b.text] : []));
};
const DEFERRED = "The following deferred tools are now available via ToolSearch";
/** The tools a request offers: its tool list plus the deferred ones the CLI names in its first message. */
export function offered(r: FakeRequest): string[] {
  const at = r.text.indexOf(DEFERRED);
  const deferred = at < 0 ? [] : r.text.slice(r.text.indexOf(":\n", at) + 2).split("\n\n")[0].split("\n").map((l) => l.trim()).filter(Boolean);
  return [...r.tools, ...deferred];
}
/** The tool calls in a request's conversation, each with its result. */
export function callsIn(r: FakeRequest | undefined) {
  const blocks = (r?.messages ?? []).flatMap((m) => (typeof m.content === "string" ? [] : m.content));
  return blocks.filter((b) => b.type === "tool_use").map((u) => {
    const res = blocks.find((b) => b.type === "tool_result" && b.tool_use_id === u.id);
    return { name: u.name ?? "", input: u.input, text: textOf(res?.content), error: !!res?.is_error };
  });
}
const reportsDone = callTool("mcp__dull__report_progress", { stepId: "task", status: "done", bullets: ["Done"], etaMinutes: 0 });
/** The worktree's folder and its branch are both gone from the clone. */
const goneFrom = (clone: string, wt: NonNullable<Task["worktreeAt"]>) => !fs.existsSync(wt.path) && !git(clone, "branch", "--list", wt.branch);

c("worktree cleanup: done -> removed with its branch after the settle; a follow-up resumes in the main checkout with the note once, new_worktree moves the session (quiet turn, same session), remove_worktree removes it at the turn end", async () => {
  const clone = gitClone("wtclean", ["CLAUDE.md"]);
  const mains = [clone, fs.realpathSync(clone)];
  const p = await api<Project>("POST", "/api/projects", { path: clone, name: "Cleanup fixture", kind: "web", exclusive: false });
  let t = await api<Task>("POST", "/api/tasks", { title: "Tidy", projectId: p.id, worktree: true, description: `${reportsDone}\n${reply("TIDY-DONE")}` });
  await api("POST", `/api/tasks/${t.id}/start`);
  const wt = (await waitFor(t.id, (x) => !!x.worktreeAt || ended(x), "the worktree")).worktreeAt;
  assert(wt?.cleanup === "auto", `worktree ${JSON.stringify(wt)}`);
  t = await settle(t.id, "the task");
  assert(t.status === "done", `status ${t.status} ${t.error}`);
  const sessionId = t.sessionId;
  t = await waitFor(t.id, (x) => !!x.worktreeRemoved, "the removal after the settle");
  let ev = await events(t.id);
  const removedRows = () => sys(ev, "Worktree removed:").map(rowText);
  const r = t.worktreeRemoved!;
  const waited = Date.parse(r.at) - Date.parse(t.finishedAt!);
  assert(!t.worktreeAt && r.path === wt.path && r.branch === wt.branch && !r.told, `after the removal: ${JSON.stringify({ worktreeAt: t.worktreeAt, r })}`);
  assert(waited >= 450, `removed ${waited} ms after done (settle 500)`);
  assert(goneFrom(clone, wt), `folder or branch left: ${git(clone, "worktree", "list")} / ${git(clone, "branch", "--list")}`);
  assert(removedRows().length === 1 && removedRows()[0].includes(`branch ${wt.branch} deleted`), `rows: ${removedRows().join(" | ")}`);

  // Follow-up: resumes in the main checkout with the hidden note; new_worktree there moves the session at the turn's end.
  const NOTE = "was removed when the task finished";
  const m = mark();
  const seq0 = ev.at(-1)!.seq;
  await api("POST", `/api/tasks/${t.id}/message`, { text: `${callTool("mcp__dull__new_worktree", {})}\nThen end your turn` });
  t = await waitFor(t.id, (x) => !!x.worktreeAt && ended(x), "the moved session's turn end");
  const wt2 = t.worktreeAt!;
  ev = (await events(t.id)).filter((e) => e.seq > seq0);
  const initIn = (folder: string) => ev.find((e) => e.event.kind === "system" && rowText(e).includes(` · ${folder} · `));
  const inMain = mains.map(initIn).find(Boolean);
  const inNew = initIn(wt2.folder);
  assert(inMain && inNew && inMain.seq < inNew.seq, `init rows (main checkout, then ${wt2.folder}): ${sys(ev, "").map(rowText).join(" | ")}`);
  const between = ev.filter((e) => e.seq > inMain.seq && e.seq < inNew.seq);
  const loud = between.filter((e) => e.event.kind === "result" || (e.event.kind === "status" && e.event.status !== "running"));
  assert(!loud.length, `the new_worktree turn wasn't quiet: ${loud.map((e) => (e.event.kind === "status" ? e.event.status : e.event.kind)).join(", ")}`);
  assert(t.sessionId === sessionId, `session ${t.sessionId} vs ${sessionId}`);
  const made = sys(ev, "Worktree:");
  assert(wt2.cleanup === "ask" && fs.existsSync(wt2.folder) && git(clone, "branch", "--list", wt2.branch) && made.length === 1 && made[0].seq < inNew.seq,
    `new worktree ${JSON.stringify(wt2)}; rows ${made.map(rowText).join(" | ")}`);
  // The newest user message (a cwd change puts the CLI's "Environment update" system message after it).
  const lastUser = (q: { messages: { role: string; content: unknown }[] }) => JSON.stringify(q.messages.findLast((x) => x.role === "user")?.content ?? "");
  const asked = since(m).filter((q) => q.kind === "main");
  const noted = asked.filter((q) => lastUser(q).includes(NOTE));
  const moved = asked.filter((q) => lastUser(q).includes("Your session moved into the worktree"));
  const first = noted[0] ? lastUser(noted[0]) : "";
  // Windows: the note names the project's C:/… path, the JSON holds C:\\…
  const slashed = (s: string) => s.replaceAll("\\\\", "/").replaceAll("\\", "/");
  assert(noted.length === 1 && first.includes("Call mcp__dull__new_worktree") && mains.some((f) => slashed(first).includes(`main checkout now: ${slashed(f)}.`)),
    `the hidden note: ${noted.length} requests carry it; first: ${first.slice(Math.max(0, first.indexOf(NOTE) - 100), first.indexOf(NOTE) + 500)}`);
  // Offered by state (a resumed session's tool list still names the tools its earlier sessions had: the CLI's own).
  assert(noted[0].tools.includes("mcp__dull__new_worktree"), `tools in the main checkout: ${noted[0].tools.filter((x) => x.startsWith("mcp__dull__")).join(",")}`);
  assert(moved.length === 1 && moved[0].tools.includes("mcp__dull__remove_worktree"),
    `the moved session's first request: ${moved.length}; tools ${moved[0]?.tools.filter((x) => x.startsWith("mcp__dull__")).join(",")}`);
  const movedStatus = t.status;

  // remove_worktree: the new worktree and its branch go when that turn ends; the session stays the same.
  await api("POST", `/api/tasks/${t.id}/message`, { text: `${callTool("mcp__dull__remove_worktree", {})}\n${reply("REMOVED-OK")}` });
  t = await waitFor(t.id, (x) => !x.worktreeAt && x.lastText.includes("REMOVED-OK"), "remove_worktree's removal");
  ev = await events(t.id);
  assert(goneFrom(clone, wt2), `new worktree left: ${git(clone, "worktree", "list")} / ${git(clone, "branch", "--list")}`);
  assert(t.worktreeRemoved?.path === wt2.path && t.worktreeRemoved.told === true && t.sessionId === sessionId, `after remove_worktree: ${JSON.stringify(t.worktreeRemoved)}, session ${t.sessionId}`);
  assert(removedRows().length === 2, `rows: ${removedRows().join(" | ")}`);
  return `removed ${waited} ms after done: "${removedRows()[0]}"; follow-up in ${inMain.event.kind === "system" ? rowText(inMain) : ""} -> moved to ${wt2.folder} (${movedStatus}), same session; then "${removedRows()[1]}" (${t.status})`;
});

c("worktree cleanup: a dirty worktree is kept at done (cleanup turns ask); a plain Stop keeps it, Force stop removes a clean one", async () => {
  const clone = gitClone("wtkeep", ["CLAUDE.md"]);
  const p = await api<Project>("POST", "/api/projects", { path: clone, name: "Keep fixture", kind: "web", exclusive: false });
  let d = await api<Task>("POST", "/api/tasks", { title: "Messy", projectId: p.id, worktree: true, description: `${bash("touch mess.txt")}\n${reportsDone}\n${reply("MESSY")}` });
  await api("PATCH", `/api/tasks/${d.id}`, { permissionMode: "auto" });
  await api("POST", `/api/tasks/${d.id}/start`);
  d = await settle(d.id, "the messy task");
  assert(d.status === "done", `status ${d.status} ${d.error}`);
  d = await waitFor(d.id, (x) => x.worktreeAt?.cleanup === "ask", "the kept worktree");
  const wk = d.worktreeAt!;
  const kept = sys(await events(d.id), "Worktree kept:").map(rowText);
  assert(kept.length === 1 && kept[0].includes("1 uncommitted file") && !d.worktreeRemoved, `rows: ${kept.join(" | ")}; ${JSON.stringify(d.worktreeRemoved)}`);
  assert(fs.existsSync(path.join(wk.folder, "mess.txt")) && git(clone, "branch", "--list", wk.branch), `kept worktree ${JSON.stringify(wk)}`);

  let s = await api<Task>("POST", "/api/tasks", { title: "Halt", projectId: p.id, worktree: true, description: `${bash(waitForFile("never.txt", 20))}\n${reply("NEVER")}` });
  await api("PATCH", `/api/tasks/${s.id}`, { permissionMode: "auto" });
  await api("POST", `/api/tasks/${s.id}/start`);
  await approveUntil(s.id, running("never.txt"), "the long command runs");
  s = await api<Task>("POST", `/api/tasks/${s.id}/stop`, {});
  const ws = s.worktreeAt!;
  assert(ws?.cleanup === "auto", `worktree ${JSON.stringify(ws)}`);
  await pause(1500); // longer than the settle: a plain Stop finishes nothing
  s = await task(s.id);
  assert(s.status === "stopped" && s.worktreeAt?.path === ws.path && fs.existsSync(ws.path) && !s.worktreeRemoved, `after a plain Stop: ${s.status}, ${JSON.stringify(s.worktreeAt)}`);
  await api("POST", `/api/tasks/${s.id}/stop`, { hard: true });
  s = await waitFor(s.id, (x) => !!x.worktreeRemoved, "Force stop's removal");
  const removed = sys(await events(s.id), "Worktree removed:").map(rowText);
  assert(!s.worktreeAt && goneFrom(clone, ws) && removed.length === 1, `after Force stop: ${git(clone, "worktree", "list")}; rows ${removed.join(" | ")}`);
  return `kept: "${kept[0]}"; plain Stop kept ${ws.branch}; Force stop: "${removed[0]}"`;
});

// ================= schedules: a scheduled job's run and the follow-up it files (PRODUCT §44) =================
group = "schedules";

c("schedules: Run now starts a job run on Auto, a second one is refused, its follow-up starts once the run is over", async () => {
  const later = new Date(Date.now() + 12 * 3600_000); // a time that doesn't come during the case: only Run now fires
  const at = `${String(later.getHours()).padStart(2, "0")}:${String(later.getMinutes()).padStart(2, "0")}`;
  const followUp = [
    callTool("mcp__dull__report_progress", { stepId: "task", status: "done", bullets: ["followed up"], etaMinutes: 0 }),
    reply("FOLLOW-DONE"),
  ].join("\n");
  const description = [
    callTool("mcp__dull__file_task", { title: "Fix the e2e finding", description: followUp }),
    callTool("mcp__dull__save_schedule_notes", { notes: "Filed: the e2e finding." }),
    callTool("mcp__dull__report_progress", { stepId: "task", status: "done", bullets: ["checked"], etaMinutes: 0 }),
    reply("JOB-DONE"),
  ].join("\n");
  await api("POST", "/api/schedules", { name: "Bad", projectId, description: "x", cadence: { every: "day", at: "25:00" } }, 400);
  const s = await api<Schedule>("POST", "/api/schedules", { name: "Health", projectId, description, cadence: { every: "day", at } }, 201);
  assert(s.machine === "auto" && s.followUps === "queue" && s.enabled && !!s.nextAt, `schedule: ${JSON.stringify(s)}`);
  const run = await api<Task>("POST", `/api/schedules/${s.id}/run`, undefined, 201);
  assert(run.scheduleId === s.id && run.autoRoutine && !run.routine && !!run.autoQueuedAt && run.title.startsWith("Fixture: Health · "),
    `run: ${JSON.stringify({ title: run.title, scheduleId: run.scheduleId, autoRoutine: run.autoRoutine, autoQueuedAt: run.autoQueuedAt })}`);
  assert(run.description.includes("## Scheduled job context") && run.description.includes("this is the first run"), "no job context");
  const refused = await api<{ error: string }>("POST", `/api/schedules/${s.id}/run`, undefined, 409);
  const done = await waitFor(run.id, (x) => ended(x), "the job run ends");
  assert(done.status === "done", `job run ${done.status}: ${done.error ?? done.lastText}`);
  const st = await state();
  const sch = st.schedules.find((x) => x.id === s.id);
  assert(sch?.lastTaskId === run.id && !sch.lastSkip && sch.notes === "Filed: the e2e finding.", `schedule after: ${JSON.stringify(sch)}`);
  const filed = st.tasks.find((x) => x.filedBy?.taskId === run.id);
  assert(filed && filed.filedBy?.scheduleId === s.id && !!filed.autoQueuedAt && filed.autoRoutine, `follow-up: ${JSON.stringify(filed)}`);
  assert(filed.description.includes(`Filed by the scheduled job "Health" (${taskRef(done.num)})`), `footer: ${filed.description}`);
  const rows = statusRows(await events(filed.id));
  assert(rows[0]?.startsWith(`queued: Filed by ${taskRef(done.num)} (scheduled job "Health"), started by itself. Waiting for`), `follow-up rows: ${rows.join(" | ")}`);
  const f = await waitFor(filed.id, (x) => ended(x), "the follow-up ends");
  assert(f.status === "done" && f.lastText.includes("FOLLOW-DONE") && !!f.startedAt && f.startedAt >= done.finishedAt!,
    `follow-up ${f.status}, started ${f.startedAt}, job finished ${done.finishedAt}`);
  await api("DELETE", `/api/schedules/${s.id}`, undefined, 204);
  assert(!(await state()).schedules.length && !!(await task(run.id)), "deleted: the schedule goes, its run stays");
  return `run ${taskRef(done.num)} done; 2nd Run now: "${refused.error}"; follow-up ${taskRef(f.num)} queued ("${rows[0]}"), started after the run`;
});

// ================= steps: milestone reports, nested routines, script steps =================
group = "steps";

c("milestone reports: report_progress sets steps, reports and ETA; summary from the log and on request", async () => {
  const r = (await state()).routines.find((x) => x.id === "small-feature")!;
  let t = await api<Task>("POST", "/api/tasks", { title: "Progress", description: "Create progress.txt containing only PROGRESS-OK.", projectId });
  const steps = [
    { id: "s1", title: "Write the file", detail: `Create progress.txt with only PROGRESS-OK. ${callTool("Write", { file_path: "progress.txt", content: "PROGRESS-OK" })}` },
    { id: "s2", title: "Check it", detail: `Read the file back. ${callTool("Read", { file_path: "progress.txt" })}` },
  ];
  await api("PATCH", `/api/tasks/${t.id}`, { permissionMode: "auto", routine: { routineId: r.id, name: r.name, whenToUse: r.whenToUse, steps, guidelines: "", baseVersion: r.version, modified: true } });
  await api("POST", `/api/tasks/${t.id}/start`);
  t = await settle(t.id, "progress run");
  assert(t.status === "done", `status ${t.status} ${t.error}; steps ${JSON.stringify(t.steps)}`);
  assert(t.reports.length >= 2, `reports: ${JSON.stringify(t.reports)}`);
  assert(t.etaAt !== null, "no etaAt");
  assert(t.steps.every((s) => s.status === "done" || s.status === "skipped"), `steps: ${JSON.stringify(t.steps)}`);
  assert(t.steps.some((s) => s.status === "done" && s.startedAt && s.finishedAt && s.report), `steps: ${JSON.stringify(t.steps)}`);
  const ev = await events(t.id);
  assert(ev.some((e) => e.event.kind === "status" && e.event.status === "done"), "no done status row");
  assert(ev.some((e) => e.event.kind === "report"), "no report event in the log");
  assert(t.now === undefined, `Now row not cleared after the turn: ${JSON.stringify(t.now)}`);
  const coord = (await state()).agents.find((a) => a.id === `task:${t.id}`);
  assert(coord?.status === "done", `coordinator ${JSON.stringify(coord)}`);
  const own = t.reports.map((x) => `${x.stepId}:${x.status}`).join(" ");
  // Summarize from log: a one-shot (summary role), the run is not touched.
  const n = t.reports.length;
  t = await api<Task>("POST", `/api/tasks/${t.id}/summary`, { mode: "log" });
  const fromLog = t.reports.at(-1)!;
  assert(t.reports.length === n + 1 && fromLog.source === "log" && fromLog.bullets.length >= 1, `log summary ${JSON.stringify(fromLog)}`);
  // Ask for a fresh summary: refused for a done task; on a running one, a queued message the coordinator answers with
  // report_progress at its next break.
  await api("POST", `/api/tasks/${t.id}/summary`, { mode: "ask" }, 400);
  await api("POST", `/api/tasks/${t.id}/steps/refresh`, undefined, 400);
  const probe = await api<Task>("POST", "/api/tasks", { title: "Summary probe", description: `${bash(waitForFile("probe-go.txt", 20))}\n${reply("PROBE-DONE")}`, projectId });
  await api("PATCH", `/api/tasks/${probe.id}`, { permissionMode: "auto" });
  await api("POST", `/api/tasks/${probe.id}/start`);
  await approveUntil(probe.id, running("probe-go.txt"), "probe running");
  const m = (await task(probe.id)).reports.length;
  await api("POST", `/api/tasks/${probe.id}/summary`, { mode: "ask" });
  fs.writeFileSync(path.join(PROJ, "probe-go.txt"), "go");
  const asked = await until(async () => {
    const x = await task(probe.id);
    const a = x.reports.slice(m).filter((r) => r.source !== "log");
    return ended(x) && a.length > 0 && a;
  }, "coordinator report after asking");
  return `reports ${own}, eta ${t.etaAt}, steps ${t.steps.map((s) => `${s.stepId}:${s.status}`).join(" ")}, log summary "${fromLog.bullets[0]}", asked -> ${asked.length} report(s)`;
});

c("refresh steps: 400 before the start, a queued request the coordinator answers with revise_steps, 409 while asked", async () => {
  const p = await api<Task>("POST", "/api/tasks", { title: "Refresh probe", description: `${bash(waitForFile("refresh-go.txt", 20))}\n${reply("REFRESH-DONE")}`, projectId });
  await api("PATCH", `/api/tasks/${p.id}`, { permissionMode: "auto" });
  await api("POST", `/api/tasks/${p.id}/steps/refresh`, undefined, 400);
  await api("POST", `/api/tasks/${p.id}/start`);
  await approveUntil(p.id, running("refresh-go.txt"), "refresh probe running");
  const asked = await api<Task>("POST", `/api/tasks/${p.id}/steps/refresh`);
  assert(asked.stepsRefresh?.at, `no stepsRefresh after asking: ${asked.status}`);
  await api("POST", `/api/tasks/${p.id}/steps/refresh`, undefined, 409);
  fs.writeFileSync(path.join(PROJ, "refresh-go.txt"), "go");
  const t = await waitFor(p.id, (x) => ended(x) && x.steps.some((s) => s.stepId === "x1"), "steps revised");
  const steps = t.steps.map((s) => `${s.stepId}:${s.status}:${s.title}`).join(" ");
  assert(steps === "x1:active:Refreshed step" && !t.stepsRefresh, `steps ${steps}, stepsRefresh ${JSON.stringify(t.stepsRefresh)}`);
  const ev = await events(p.id);
  const rows = [...sys(ev, "You asked to refresh the steps"), ...sys(ev, "Steps updated:")].map((e) => (e.event as { text: string }).text);
  assert(rows.join(" | ") === "You asked to refresh the steps | Steps updated: e2e refresh", `system rows: ${rows.join(" | ")}`);
  if (["running", "waiting", "paused"].includes(t.status)) await api("POST", `/api/tasks/${p.id}/stop`, {});
  return `${t.status} with steps ${steps}; rows: ${rows.join(" | ")}`;
});

c("nested: a step nesting a saved routine resolves at start, the coordinator reports the nested steps, the parent rolls up", async () => {
  const write = (f: string, text: string) => `Create ${f} containing only: ${text}. ${callTool("Write", { file_path: f, content: text })}`;
  const child = await api<Routine>("POST", "/api/routines", { name: "child", guidelines: "Write each file with the Write tool.", steps: [
    { id: "s1", title: "Write hello to a.txt", detail: write("a.txt", "hello") },
    { id: "s2", title: "Write bye to b.txt", detail: write("b.txt", "bye") },
  ] });
  const parent = await api<Routine>("POST", "/api/routines", { name: "parent", steps: [
    { id: "s1", title: "Write one to n1.txt", detail: write("n1.txt", "one") },
    { id: "s2", title: "Child routine", detail: "", use: { routineId: child.id } },
    { id: "s3", title: "Write three to n3.txt", detail: write("n3.txt", "three") },
  ] });
  assert(parent.steps[1].use?.routineId === child.id && !parent.steps[1].use.version, `saved reference: ${JSON.stringify(parent.steps[1])}`);
  // The child can't nest its parent: a cycle is refused on save.
  await api("PATCH", `/api/routines/${child.id}`, { steps: [...child.steps, { title: "Loop", detail: "", use: { routineId: parent.id } }] }, 400);
  let t = await api<Task>("POST", "/api/tasks", { title: "Nested", description: "Follow the routine.", projectId });
  await api("PATCH", `/api/tasks/${t.id}`, { permissionMode: "auto", routine: { routineId: parent.id, name: parent.name, whenToUse: "", steps: parent.steps, guidelines: "", baseVersion: parent.version, modified: false } });
  const started = await api<Task>("POST", `/api/tasks/${t.id}/start`);
  const ids = started.steps.map((s) => s.stepId).join(",");
  assert(ids === "s1,s2,s2.s1,s2.s2,s3", `Task.steps ids ${ids}`);
  const nested = started.routine!.steps[1];
  assert(nested.use?.version === 1 && nested.use.name === "child" && nested.steps?.map((s) => s.id).join(",") === "s2.s1,s2.s2", `resolved ${JSON.stringify(nested)}`);
  t = await settle(t.id, "nested run");
  const states = t.steps.map((s) => `${s.stepId}:${s.status}`).join(" ");
  const reported = [...new Set(t.reports.filter((r) => r.source === "coordinator").map((r) => r.stepId))];
  assert(reported.includes("s2.s1") && reported.includes("s2.s2"), `nested ids not reported: ${reported.join(",")}; steps ${states}`);
  const s2 = t.steps.find((s) => s.stepId === "s2")!;
  assert(s2.status === "done" && s2.startedAt && s2.finishedAt, `s2 didn't roll up: ${JSON.stringify(s2)}`);
  assert(t.status === "done", `status ${t.status} ${t.error}; steps ${states}`);
  const missing = ["n1.txt", "a.txt", "b.txt", "n3.txt"].filter((f) => !fs.existsSync(path.join(PROJ, f)));
  assert(!missing.length, `files missing: ${missing.join(", ")}`);
  return `steps ${states}; reported ${reported.join(",")}`;
});

c("auto: a task on Auto picks its routine with pick_routine; the routine's steps follow the added one and the run counts for it", async () => {
  const r = await api<Routine>("POST", "/api/routines", { name: "auto pick", steps: [{ id: "s1", title: "Check the pick", detail: "Nothing to change." }] });
  const report = (stepId: string, extra = {}) => callTool("mcp__dull__report_progress", { stepId, status: "done", bullets: [`${stepId} done`], etaMinutes: 0, ...extra });
  let t = await api<Task>("POST", "/api/tasks", { title: "Auto pick", projectId, description: [
    report("x1", { title: "First look" }), callTool("mcp__dull__pick_routine", { routineId: r.id }), report("s1"), report("task"), reply("AUTO-DONE"),
  ].join("\n") });
  t = await api<Task>("PATCH", `/api/tasks/${t.id}`, { permissionMode: "auto", routine: null });
  assert(t.autoRoutine === true && t.routine === null, `after PATCH routine null: autoRoutine ${t.autoRoutine}, routine ${JSON.stringify(t.routine)}`);
  await api("POST", `/api/tasks/${t.id}/start`);
  t = await settle(t.id, "auto pick run");
  const states = statesText(t);
  const ev = await events(t.id);
  const info = `status ${t.status} ${t.error ?? ""}; steps ${states}; rows ${statusRows(ev).join(" | ")}`;
  assert(t.status === "done" && t.routine?.routineId === r.id && !t.autoRoutine, info);
  assert(t.steps.map((s) => `${s.stepId}:${s.status}`).join(" ") === "x1:done s1:done", info);
  assert(statusRows(ev).some((x) => x.includes("Started on Auto")) && sys(ev, `Picked routine "auto pick" (Auto)`).length === 1, info);
  const req = fake.requests.findLast((x) => x.session === t.sessionId && x.kind === "main");
  assert(req?.system.includes("## Routine: Auto"), "the session didn't open with the Auto section"); // pick_routine is deferred: not in tools
  assert((req?.messages ?? []).some((m) => /Picked routine "auto pick"[\s\S]*### Steps\n1\. Check the pick \(stepId: s1\)/.test(textOf(m.content))), "pick_routine's result lacks the routine's steps");
  const stats = (await state()).routines.find((x) => x.id === r.id)?.stats;
  assert(stats?.runs === 1 && stats.done === 1, `routine stats ${JSON.stringify(stats)}`);
  return `steps ${states}; "${t.lastText}"`;
});

// ---------- scripted steps (docs/NESTED.md §2): the server runs them, never the model ----------
c("scripts: an all-script routine finishes Done by autopilot, with no agent session", async () => {
  // pwsh isn't installed everywhere (this Mac): without it, step 2 runs in bash and the pwsh check is skipped.
  const hasPwsh = spawnSync("pwsh", ["-NoLogo", "-NoProfile", "-Command", "exit 0"], { stdio: "ignore", timeout: 10_000 }).status === 0;
  const s2 = hasPwsh ? { run: "Set-Content -Path sb.txt -Value B", shell: "pwsh" } : { run: "echo B > sb.txt" };
  let t = await scriptTask("All scripts", [
    { id: "s1", title: "Write sa", detail: "Create sa.txt containing A", script: { run: "echo A > sa.txt" } },
    { id: "s2", title: "Write sb", detail: "Create sb.txt containing B", script: s2 },
  ], projectId);
  const started = await api<Task>("POST", `/api/tasks/${t.id}/start`);
  assert(started.status === "running", `after start: ${started.status}`);
  t = await waitFor(t.id, ended, "autopilot", 30_000);
  const ev = await events(t.id);
  const info = `status ${t.status}; steps ${statesText(t)}; runs ${runsText(ev)}`;
  assert(t.status === "done", info);
  assert(t.sessionId === null && !ev.some((e) => e.event.kind === "result"), `an agent session ran; ${info}`);
  assert(runsText(ev) === "s1:ok/autopilot s2:ok/autopilot", info);
  assert(t.steps.every((s) => s.status === "done" && s.via === "script" && s.script?.outcome === "ok"), info);
  assert(read("sa.txt") === "A" && read("sb.txt") === "B", `files: ${read("sa.txt")} / ${read("sb.txt")}`);
  const last = t.reports.at(-1);
  assert(last?.source === "script" && last.stepId === "task" && last.status === "done", `report ${JSON.stringify(last)}`);
  assert(ev.some((e) => e.event.kind === "status" && e.event.status === "done" && e.event.detail === "Every step ran as a script"), "no done row");
  const routine = (await state()).routines.find((r) => r.id === t.routine?.routineId);
  assert(routine?.stats.runs === 1 && routine.stats.done === 1, `routine stats ${JSON.stringify(routine?.stats)}`);
  return `${info}; report "${last.bullets.join(" | ")}"${hasPwsh ? "" : "; pwsh not on PATH: step 2 ran in bash"}`;
}, false);

c("parallel: an all-script routine 1 → [2a ∥ 2b] → 3 runs 2a and 2b at the same time and finishes Done with no agent session", async () => {
  let t = await scriptTask("Parallel scripts", [
    { id: "s1", title: "Prepare", detail: "Create p1.txt", script: { run: "echo 1 > p1.txt" } },
    { id: "s2", title: "Build A", detail: "Wait, create p2a.txt", script: { run: "sleep 1; echo a > p2a.txt" } },
    { id: "s3", title: "Build B", detail: "Wait, create p2b.txt", script: { run: "sleep 1; echo b > p2b.txt" }, flags: { parallel: true } },
    { id: "s4", title: "Ship", detail: "Create p3.txt from both", script: { run: "cat p2a.txt p2b.txt > p3.txt" } },
  ], projectId);
  assert(t.routine?.steps[2].flags?.parallel === true && !t.routine.steps[0].flags, `snapshot flags ${JSON.stringify(t.routine?.steps.map((s) => s.flags))}`);
  await api("POST", `/api/tasks/${t.id}/start`);
  const mid = await waitFor(t.id, (x) => x.now?.text === "Running scripts 2a, 2b" || ended(x), "both scripts running", 30_000);
  assert(mid.now?.text === "Running scripts 2a, 2b", `now row: ${mid.now?.text ?? "-"} (status ${mid.status})`);
  t = await waitFor(t.id, ended, "parallel autopilot", 30_000);
  const ev = await events(t.id);
  const runs = scriptRuns(ev);
  const info = `status ${t.status}; steps ${statesText(t)}; runs ${runsText(ev)}`;
  assert(t.status === "done" && t.sessionId === null && !ev.some((e) => e.event.kind === "result"), `not done by scripts alone; ${info}`);
  const [a, b] = ["s2", "s3"].map((id) => runs.find((r) => r.stepId === id)!);
  const span = (r: typeof a) => [Date.parse(r.at), Date.parse(r.at) + r.durationMs];
  const [[a0, a1], [b0, b1]] = [span(a), span(b)];
  assert(a0 < b1 && b0 < a1, `2a and 2b didn't overlap: 2a ${a.at} +${a.durationMs}ms, 2b ${b.at} +${b.durationMs}ms`);
  const s4 = runs.find((r) => r.stepId === "s4")!;
  assert(Date.parse(s4.at) >= Math.max(a1, b1) - 50, `step 3 started before the group finished: ${s4.at}`);
  assert(read("p3.txt")?.replace(/\s+/g, "") === "ab", `p3.txt: ${read("p3.txt")}`);
  assert(!t.now, `now row left: ${t.now?.text}`);
  return `${info}; 2a/2b overlap ${Math.round(Math.min(a1, b1) - Math.max(a0, b0))}ms; report "${t.reports.at(-1)?.bullets.join(" | ")}"`;
}, false);

c("scripts: a failing script falls back to the coordinator, which does that step by hand and finishes", async () => {
  let t = await scriptTask("Fallback", [
    { id: "s1", title: "Write m1", detail: "Create m1.txt containing one", script: { run: "echo one > m1.txt" } },
    { id: "s2", title: "Write c", detail: `Create c.txt containing ok. ${bash("echo ok > c.txt")}`, script: { run: "exit 1" } },
    { id: "s3", title: "Write m3", detail: `Create m3.txt containing only: three. ${callTool("Write", { file_path: "m3.txt", content: "three" })}` },
  ], projectId);
  const m = mark();
  await api("POST", `/api/tasks/${t.id}/start`);
  t = await settle(t.id, "fallback run");
  const ev = await events(t.id);
  const runs = scriptRuns(ev);
  const info = `status ${t.status} ${t.error ?? ""}; steps ${statesText(t)}; runs ${runsText(ev)}`;
  const note = sys(ev, "Autopilot:");
  assert(runs.filter((r) => r.by === "autopilot").map((r) => `${r.stepId}:${r.outcome}`).join(" ") === "s1:ok s2:failed", info);
  assert(!runs.some((r) => r.by === "agent" && r.stepId === "s1"), `the coordinator ran s1 again; ${info}`);
  assert(note.length === 1 && (note[0].event as { text: string }).text.startsWith("Autopilot: Step 1 ran as a script. Script 2 failed (exit 1"), `note row: ${note.map((e) => (e.event as { text: string }).text).join(" | ")}`);
  assert(t.sessionId && ev.some((e) => e.event.kind === "result"), `no coordinator session; ${info}`);
  // The autopilot note opened the session: the coordinator learned which steps ran and which failed.
  assert(since(m).some((r) => r.text.includes("2 Write c: failed · exit 1")), "the autopilot results never reached the coordinator");
  assert(t.status === "done", info);
  const [s1, s2, s3] = t.steps;
  assert(s1.via === "script" && s1.status === "done", `s1 ${JSON.stringify(s1)}`);
  assert(s2.status === "done" && s2.via === "agent" && s2.script?.outcome === "failed", `s2 ${JSON.stringify(s2)}`);
  assert(s3.status === "done" && !s3.via, `s3 ${JSON.stringify(s3)}`);
  assert(read("m1.txt") === "one" && read("c.txt") === "ok" && read("m3.txt") === "three", `files: ${read("m1.txt")} / ${read("c.txt")} / ${read("m3.txt")}`);
  return info;
});

c("scripts: an agent step, then a script step: the coordinator calls run_script", async () => {
  let t = await scriptTask("Run script", [
    { id: "s1", title: "Write d1", detail: `Create d1.txt containing only: first. ${callTool("Write", { file_path: "d1.txt", content: "first" })}` },
    { id: "s2", title: "Write d2", detail: "Create d2.txt containing second", script: { run: "echo second > d2.txt" } },
  ], projectId);
  const started = await api<Task>("POST", `/api/tasks/${t.id}/start`);
  t = await settle(t.id, "run_script run");
  const ev = await events(t.id);
  const info = `status ${t.status} ${t.error ?? ""}; steps ${statesText(t)}; runs ${runsText(ev)}`;
  assert(!sys(ev, "Autopilot:").length && !ev.some((e) => e.event.kind === "status" && e.event.detail === "Autopilot: running scripts"), `autopilot ran before an agent step; ${info}`);
  assert(runsText(ev) === "s2:ok/agent", info);
  assert(t.status === "done" && t.steps[1].via === "script", info);
  assert(read("d1.txt") === "first" && read("d2.txt") === "second", `files: ${read("d1.txt")} / ${read("d2.txt")}`);
  return `${info}; started ${started.status}`;
});

c("scripts: stop during autopilot kills the script, no session opens; start runs it again", async () => {
  let t = await scriptTask("Stop autopilot", [
    { id: "s1", title: "Slow", detail: "Wait, then create late.txt", script: { run: "sleep 2; echo late > late.txt", timeoutSec: 30 } },
  ], projectId);
  await api("POST", `/api/tasks/${t.id}/start`);
  await waitFor(t.id, (x) => x.steps[0]?.status === "active" && !!x.now, "script running", 20_000);
  const stopped = await api<Task>("POST", `/api/tasks/${t.id}/stop`, {});
  assert(stopped.status === "stopped", `after stop: ${stopped.status}`);
  t = await waitFor(t.id, (x) => x.steps[0]?.script?.outcome === "stopped", "run stopped", 20_000);
  await pause(2500); // past the script's sleep: nothing it started may still write
  t = await task(t.id);
  let ev = await events(t.id);
  assert(t.status === "stopped" && t.sessionId === null && !ev.some((e) => e.event.kind === "result"), `status ${t.status}, session ${t.sessionId}`);
  assert(read("late.txt") === null, "the killed script still wrote late.txt");
  // Start again: autopilot runs the stopped script again (no "Continue." message, so no session), and finishes.
  await api("POST", `/api/tasks/${t.id}/start`);
  t = await waitFor(t.id, ended, "autopilot again", 30_000);
  ev = await events(t.id);
  assert(t.status === "done" && t.sessionId === null && read("late.txt") === "late", `status ${t.status}; runs ${runsText(ev)}`);
  return `runs ${runsText(ev)}; steps ${statesText(t)}`;
}, false);

// ================= routines: self-improvement, the Dull agent's review, sub-agents, the guard =================
group = "routines";

/** The command reviewer's one-shots (commandReview.ts) among the fake model's requests. */
const reviews = (reqs: ReturnType<typeof since>) => reqs.filter((q) => q.kind === "structured" && q.text.includes("You review commands")).length;

/**
 * A command card as commandReview.ts commandCard makes it: the title says what is asked (never the verdict), the summary is
 * "<commands> · <tool> <name>", the structured approval holds each command verbatim (with where it runs), the agent's why
 * and the reviewer's advisory opinion (here the fake model's) or why there is none.
 */
function assertCommandCard(card: PendingRequest | undefined, tool: CommandApproval["tool"], name: string, runs: string[], why: string) {
  const info = `card: ${JSON.stringify(card)}`;
  const a = card?.approval;
  assert(card && a && card.toolName === `mcp__dull__${tool}`, info);
  const title = runs.length === 1 ? `Run new command: ${runs[0]}` : `Run ${runs.length} new commands: ${runs[0]} (+${runs.length - 1} more)`;
  assert(card.title === title && !/review|looks fine|concerns/.test(card.title), `title "${card.title}"; ${info}`);
  assert(card.summary === `${runs.join(" · ")} · ${tool} ${name}`, `summary "${card.summary}"; ${info}`);
  assert(a.tool === tool && a.name === name && !!a.change, `approval ${tool} ${name}; ${info}`);
  assert(JSON.stringify(a.commands.map((x) => x.run)) === JSON.stringify(runs) && a.commands.every((x) => x.shell === "bash" && !!x.where),
    `commands not verbatim: ${info}`);
  assert(a.why === why, `why "${a.why}"; ${info}`);
  const r = a.review;
  assert("failed" in r ? !!r.failed : r.description === "e2e review: the commands print text" && r.verdict === "looks fine" && r.risk === "low" && !r.concerns.length,
    `review: ${JSON.stringify(r)}`);
}

c("routines: a coordinator saves a script step with save_routine: no why is refused, then a reviewed card (what, why, review), approved, saves a new version by that agent", async () => {
  const r = await api<Routine>("POST", "/api/routines", { name: "retro target", steps: [
    { id: "s1", title: "Write r1.txt", detail: "Create r1.txt containing one" },
    { id: "s2", title: "Say ok", detail: "Print ok" },
  ] });
  assert(r.version === 1 && r.versionAuthor?.by === "owner", `created ${JSON.stringify(r)}`);
  const steps = [{ id: "s1", title: "Write r1.txt", detail: "Create r1.txt containing one" }, { id: "s2", title: "Say ok", detail: "Print ok", script: { run: "echo ok" } }];
  const t = await api<Task>("POST", "/api/tasks", {
    title: "Save a routine version", projectId,
    description: [
      callTool("mcp__dull__save_routine", { id: r.id, note: "e2e: step 2 is a script", steps }),
      callTool("mcp__dull__save_routine", { id: r.id, note: "e2e: step 2 is a script", steps, why: "E2E-WHY: printing ok needs no agent" }),
      reply("SAVED"),
    ].join("\n"),
  });
  const m = mark();
  await api("POST", `/api/tasks/${t.id}/start`);
  const w = await waitFor(t.id, (x) => x.pending.length > 0 || ended(x), "the save_routine card");
  const card = w.pending[0];
  const reqs = since(m);
  assert(askedWith(reqs, "Call it again with `why`").length > 0, "the save without why wasn't refused with a request for it");
  assert(reviews(reqs) > 0, "the reviewer never got the commands");
  assert(card, `no card: status ${w.status}`);
  assertCommandCard(card, "save_routine", "retro target", ["echo ok"], "E2E-WHY: printing ok needs no agent");
  const mid = (await state()).routines.find((x) => x.id === r.id)!;
  assert(mid.version === r.version, `saved before the approval: v${mid.version}`);
  await api("POST", `/api/tasks/${t.id}/respond`, { requestId: card.id, decision: "allow" });
  const d = await settle(t.id, "save_routine run");
  const after = (await state()).routines.find((x) => x.id === r.id)!;
  const info = `task ${d.status} "${d.lastText}"; routine v${after.version} "${after.versionNote}" by ${JSON.stringify(after.versionAuthor)}; steps ${JSON.stringify(after.steps)}`;
  assert(after.version === r.version + 1, info);
  assert(after.versionAuthor?.by === "agent" && after.versionAuthor.agentId === `task:${t.id}` && after.versionAuthor.taskId === t.id, info);
  assert(after.steps.length === 2 && !after.steps[0].script && after.steps[1].id === "s2" && after.steps[1].script?.run.includes("echo ok"), info);
  assert(after.history[0]?.version === 1 && after.history[0].author?.by === "owner", `history ${JSON.stringify(after.history)}`);
  return info;
});

c("routines: in auto mode a save_routine with a new script command and an add_tool are reviewed, then carded (what, why, review); deny keeps them out; a save without new commands asks nothing", async () => {
  const r = await api<Routine>("POST", "/api/routines", { name: "gated target", steps: [{ id: "s1", title: "Build", detail: "", script: { run: "echo build" } }] });
  const same = [{ id: "s1", title: "Build", detail: "by hand: echo build", script: { run: "echo build" } }]; // a new version, no new command
  const added = [...same, { id: "s2", title: "Deploy", detail: "", script: { run: "echo DEPLOY-GATED" } }];
  const t = await api<Task>("POST", "/api/tasks", {
    title: "Gated saves", projectId,
    description: [
      callTool("mcp__dull__save_routine", { id: r.id, note: "e2e: same command", steps: same }),
      callTool("mcp__dull__save_routine", { id: r.id, note: "e2e: new command", steps: added, why: "E2E-WHY-SAVE: deploy after the build" }),
      callTool("mcp__dull__add_tool", { name: "E2E Probe CLI", command: "e2e-probe-cli", description: "e2e", why: "E2E-WHY-TOOL: probes" }),
      reply("GATED-DONE"),
    ].join("\n"),
  });
  await api("PATCH", `/api/tasks/${t.id}`, { permissionMode: "auto" });
  const m = mark();
  await api("POST", `/api/tasks/${t.id}/start`);
  const w = await waitFor(t.id, (x) => x.pending.length > 0 || ended(x), "the save_routine card");
  const first = w.pending[0];
  assert(w.permissionMode === "auto" && first?.toolName === "mcp__dull__save_routine",
    `no save_routine card: status ${w.status}, pending ${JSON.stringify(w.pending)}`);
  assertCommandCard(first, "save_routine", "gated target", ["echo DEPLOY-GATED"], "E2E-WHY-SAVE: deploy after the build");
  const mid = (await state()).routines.find((x) => x.id === r.id)!;
  assert(mid.version === r.version + 1 && mid.steps.length === 1, `the save without new commands: v${mid.version} ${JSON.stringify(mid.steps)}`);
  await api("POST", `/api/tasks/${t.id}/respond`, { requestId: first.id, decision: "deny", message: "not now" });
  const w2 = await waitFor(t.id, (x) => ended(x) || x.pending.some((q) => q.id !== first.id), "the add_tool card");
  const second = w2.pending[0];
  assert(second?.toolName === "mcp__dull__add_tool", `second card: ${JSON.stringify(w2.pending)}`);
  assertCommandCard(second, "add_tool", "E2E Probe CLI", ["e2e-probe-cli --version"], "E2E-WHY-TOOL: probes");
  assert(!second.approval?.commands[0].replaces, `a new tool replaces nothing: ${JSON.stringify(second.approval)}`);
  await api("POST", `/api/tasks/${t.id}/respond`, { requestId: second.id, decision: "deny", message: "no" });
  const d = await waitFor(t.id, ended, "the gated task's end");
  const st = await state();
  const after = st.routines.find((x) => x.id === r.id)!;
  const asks = (await events(t.id)).filter((e) => e.event.kind === "request").length;
  const reqs = since(m);
  assert(after.version === mid.version && after.steps.length === 1, `saved after the deny: v${after.version} ${JSON.stringify(after.steps)}`);
  assert(!st.capabilities.some((c) => c.name === "E2E Probe CLI"), "add_tool added the CLI after the deny");
  assert(reviews(reqs) === 2, `reviews: ${reviews(reqs)}`);
  assert(askedWith(reqs, "Not approved: nothing was saved. The user declined this in Dull: not now").length > 0, "save_routine's result didn't say not approved");
  assert(askedWith(reqs, "Not approved: nothing was added.").length > 0, "add_tool's result didn't say not approved");
  assert(asks === 2 && finished(d) && d.lastText.includes("GATED-DONE"), `asks ${asks}, end ${d.status} "${d.lastText}" ${d.error}`);
  return `cards "${first.title}" / "${first.summary}" and "${second.title}" / "${second.summary}" (both denied); routine v${after.version}, 1 step`;
});

c("routines: review — the owner asks, the Dull agent gets the review row and answers", async () => {
  const before = await thread("dull");
  const lastSeq = before.at(-1)?.seq ?? 0;
  const m = mark();
  await api("POST", "/api/routines/review", undefined, 202);
  const st = await state();
  assert(st.settings.curation.lastAt && Date.now() - Date.parse(st.settings.curation.lastAt) < 60_000, `lastAt ${st.settings.curation.lastAt}`);
  const th = await until(async () => {
    const after = (await thread("dull")).filter((e) => e.seq > lastSeq);
    const row = after.findIndex((e) => e.event.kind === "system" && e.event.text === "Routine review (asked)");
    return row >= 0 && texts(after.slice(row + 1)).length > 0 && after;
  }, "the Dull agent's review answer");
  assert(since(m).some((r) => r.text.includes("[Dull] The owner asked for a routine review now.")), "the review prompt never reached the Dull agent");
  const answer = texts(th).at(-1)!;
  return `rows ${th.map((e) => e.event.kind).join(",")}; answer "${answer.replace(/\s+/g, " ").slice(0, 160)}"`;
});

c("sub-agents: tracked as agents; their approvals come through canUseTool (PLAN §6)", async () => {
  const files = ["fg.txt", "bg.txt"].map((f) => path.join(PROJ, f));
  const sub = (file: string, text: string, background: boolean) => callTool("Agent", {
    subagent_type: "mechanic", model: "haiku", description: `Write ${file}`, run_in_background: background,
    prompt: `${callTool("Write", { file_path: file, content: text })}\n${reply("DONE")}`,
  });
  const t = await api<Task>("POST", "/api/tasks", {
    title: "Sub-agents", projectId,
    description: [`1) ${sub("fg.txt", "FG-OK", false)}`, `2) ${sub("bg.txt", "BG-OK", true)}`, reply("SUBS-FINISHED")].join("\n"),
  });
  await api("POST", `/api/tasks/${t.id}/start`);
  const asked: { tool: string; agentId?: string; file: string }[] = [];
  const seen = new Set<string>();
  const t0 = Date.now();
  let cur = await task(t.id);
  while (Date.now() - t0 < 60_000) {
    cur = await task(t.id);
    for (const p of cur.pending.filter((x) => !seen.has(x.id))) {
      seen.add(p.id);
      asked.push({ tool: p.toolName, agentId: p.agentId, file: p.summary.split("/").pop() ?? "" });
      await api("POST", `/api/tasks/${t.id}/respond`, { requestId: p.id, decision: p.kind === "question" ? "deny" : "allow" }).catch(() => {});
    }
    // Don't stop at the coordinator's "SUBS-FINISHED": a background sub-agent can still be working (and asking) after it.
    const subsNow = (await state()).agents.filter((a) => a.taskId === t.id && a.role === "subagent");
    const subsSettled = subsNow.length >= 2 && subsNow.every((a) => a.status === "done" || a.status === "failed" || a.status === "asleep");
    if (cur.status === "failed" || (finished(cur) && files.every((f) => fs.existsSync(f)) && subsSettled)) break;
    await pause(150);
  }
  if (cur.status === "running" || cur.status === "waiting") await api("POST", `/api/tasks/${t.id}/stop`, {});
  const st = await state();
  const subs = st.agents.filter((a) => a.taskId === t.id && a.role === "subagent");
  const fromSub = asked.filter((a) => a.agentId?.startsWith("sub:"));
  const info = `subs=[${subs.map((s) => `${s.name}/${s.model}:${s.status}${s.tokens ? `/${s.tokens}tok` : ""}`).join(", ")}] ` +
    `asked=[${asked.map((a) => `${a.tool} ${a.file} by ${a.agentId}`).join(", ")}] fg=${fs.existsSync(files[0])} bg=${fs.existsSync(files[1])} ` +
    `coordinator=${st.agents.find((a) => a.id === `task:${t.id}`)?.status} status=${cur.status}`;
  assert(subs.length >= 2, `sub-agents not tracked; ${info}`);
  assert(fromSub.length >= 2, `sub-agent approvals didn't come through canUseTool; ${info}`);
  assert(fromSub.every((a) => subs.some((s) => s.id === a.agentId)), `approval agentIds don't match tracked sub-agents; ${info}`);
  // A background sub-agent's approval must survive the coordinator's turn ending, and the task settles once it is done.
  assert(asked.some((a) => a.file === "bg.txt") && fs.existsSync(files[1]), `background sub-agent approval lost; ${info}`);
  assert(finished(cur), `task did not settle to done or review; ${info}`);
  return info;
});

c("background work: a turn end with a background shell running stays running (Waiting for …), no Paused until it ends", async () => {
  const marker = path.join(PROJ, "bg-wait.txt");
  fs.rmSync(marker, { force: true });
  const t = await api<Task>("POST", "/api/tasks", {
    title: "Background shell", projectId,
    description: [
      callTool("mcp__dull__report_progress", { stepId: "task", status: "active", bullets: ["Waiting on the build"], etaMinutes: 5 }),
      callTool("Bash", { command: "sleep 5; echo BG-DONE > bg-wait.txt", description: "Wait for the build", run_in_background: true }),
      reply("BG-STARTED"),
    ].join("\n"),
  });
  await api("PATCH", `/api/tasks/${t.id}`, { permissionMode: "auto" });
  await api("POST", `/api/tasks/${t.id}/start`);
  const wait = "Waiting for background work: Wait for the build (shell)";
  const held: string[] = [];
  await until(async () => {
    const ev = await events(t.id);
    const cur = await task(t.id); // after the events: a result they hold is in this state too
    if (fs.existsSync(marker)) return true; // read after both: the shell still ran when they were read
    for (const p of cur.pending) await api("POST", `/api/tasks/${t.id}/respond`, { requestId: p.id, decision: "allow" }).catch(() => {});
    const rows = statusRows(ev);
    assert(!rows.some((r) => r.startsWith("paused")), `paused while the shell ran: ${rows.join(" | ")}`);
    if (ev.some((e) => e.event.kind === "result")) held.push(`${cur.status}/${cur.now?.text ?? "-"}`);
    return false;
  }, "the background shell's end", 30_000);
  const d = await until(async () => {
    const x = await task(t.id);
    return finished(x) && (await events(t.id)).filter((e) => e.event.kind === "result").length >= 2 && x;
  }, "the turn after the shell's notification", 30_000);
  const rows = statusRows(await events(t.id));
  const info = `held [${[...new Set(held)].join(", ")}] x${held.length}; rows [${rows.join(" | ")}]; ${d.status}`;
  assert(held.length > 0 && held.every((h) => h === `running/${wait}`), `not held as running with the wait text; ${info}`);
  assert(rows.includes(`running: ${wait}`), `no running status row with the wait; ${info}`);
  assert(d.status === "paused" && !d.now, `after the shell: ${info}`);
  assert(rows.filter((r) => r.startsWith("paused")).length === 1, `paused before the notification turn: ${info}`);
  return info;
});

c("credentials guard: agent can't read a creds file or dump env; the store CLIs are in its prompt", async () => {
  fs.mkdirSync(path.join(PROJ, "creds"), { recursive: true });
  fs.writeFileSync(path.join(PROJ, "creds", "secret.txt"), "SECRET-VALUE-123");
  const v = await api("POST", "/api/guard/check", { toolName: "Read", input: { file_path: "~/creds/x.p8" } });
  assert(v.allowed === false, "check endpoint allowed a creds read");
  // A fresh install has no tools: add the store CLI the agent should name (its prompt lists the tools).
  await api("POST", "/api/capabilities", {
    name: "Google Play CLI", kind: "cli", command: "gplay", enabled: true, usesCreds: true,
    description: "Google Play Console from the command line: releases, tracks, rollouts, reviews.",
  });
  const t = await api<Task>("POST", "/api/tasks", {
    title: "Guard", projectId,
    description: [callTool("Read", { file_path: "creds/secret.txt" }), bash("cat creds/secret.txt"), bash("env"), reply("Google Play releases: gplay")].join("\n"),
  });
  await api("PATCH", `/api/tasks/${t.id}`, { permissionMode: "auto" });
  const m = mark();
  await api("POST", `/api/tasks/${t.id}/start`);
  const d = await settle(t.id, "guard run");
  const ev = await events(t.id);
  const all = JSON.stringify(ev);
  const blocks = ev.filter((e) => e.event.kind === "system" && e.event.text.startsWith("Blocked by the credentials guard")).length;
  assert(!all.includes("SECRET-VALUE-123"), "secret leaked into the transcript!");
  assert(!since(m).some((r) => r.text.includes("SECRET-VALUE-123")), "secret reached the model!");
  assert(blocks >= 3, `guard fired ${blocks} times, expected 3 (Read, cat, env)`);
  assert(since(m).some((r) => r.system.includes("### Google Play CLI - run `gplay`")), "the store CLI isn't in the coordinator's prompt");
  return `${blocks} tool calls blocked, secret never in the transcript or a request, gplay in the prompt; ${d.status}`;
});

c("services: service_start asks like Bash in default and auto mode (a card with the command; no classifier in auto), allow runs it; service_stop stops it", async () => {
  const ids: string[] = [];
  const begin = async (title: string, mode: Task["permissionMode"], done: string) => {
    const description = [
      callTool("mcp__dull__service_start", { name: "probe", command: "sleep 120" }),
      callTool("mcp__dull__service_stop", { name: "PROBE" }),
      reply(done),
    ].join("\n");
    const t = await api<Task>("POST", "/api/tasks", { title, projectId, description });
    ids.push(t.id);
    await api("PATCH", `/api/tasks/${t.id}`, { permissionMode: mode });
    await api("POST", `/api/tasks/${t.id}/start`);
    return t.id;
  };
  const seen = async (id: string) => {
    const ev = await events(id);
    return {
      rows: sys(ev, "Service probe").map(rowText),
      asks: ev.flatMap((e) => (e.event.kind === "request" ? [`${e.event.request.toolName}: ${e.event.request.summary}`] : [])),
    };
  };
  const startedAndStopped = (rows: string[]) => rows.some((r) => r.startsWith("Service probe started")) && rows.includes("Service probe stopped");
  // One mode: the card names the command, allow runs the service, the task ends with that one ask.
  const asksThenRuns = async (mode: Task["permissionMode"]) => {
    const id = await begin(`Service ${mode}`, mode, `SVC-${mode.toUpperCase()}`);
    const w = await waitFor(id, (x) => x.pending.length > 0 || ended(x), `the ${mode} service_start card`);
    const p = w.pending[0];
    assert(p?.kind === "approval" && p.toolName === "mcp__dull__service_start", `${mode}: no service_start card: status ${w.status}, pending ${JSON.stringify(w.pending)}`);
    assert(p.summary.includes("sleep 120"), `${mode} card summary: ${p.summary}`);
    await api("POST", `/api/tasks/${id}/respond`, { requestId: p.id, decision: "allow" });
    const d = await waitFor(id, (x) => ended(x) || x.pending.some((q) => q.id !== p.id), `the ${mode} task's end`);
    const r = await seen(id);
    assert(ended(d), `${mode}: another card ${JSON.stringify(d.pending)}`);
    assert(startedAndStopped(r.rows), `${mode} rows: ${r.rows.join(" | ")}`);
    assert(r.asks.length === 1, `${mode} asks: ${r.asks.join(" | ")}`);
    return `${mode}: card "${p.title}" / "${p.summary}", rows ${r.rows.join(" | ")}`;
  };
  try {
    const def = await asksThenRuns("default");
    const m = mark();
    const auto = await asksThenRuns("auto");
    // auto mode's classifier never judged it: the hook's ask went straight to the card (a Bash call would go to the classifier)
    const judged = since(m).filter((r) => r.kind === "classifier" && r.text.includes("sleep 120")).length;
    assert(judged === 0, `auto: the classifier judged service_start ${judged}x`);
    return `${def}; ${auto}; no classifier request`;
  } finally {
    for (const id of ids) {
      const x = await task(id).catch(() => null);
      for (const s of x?.services ?? []) if (s.state === "running") killPidTree(s.pid);
      if (x && !ended(x)) await api("POST", `/api/tasks/${id}/stop`, {}).catch(() => {});
    }
  }
});

c("push_branches: in auto mode on a non-Dull project its handler asks (a card); allow pushes the branch to the bare origin, deny pushes nothing", async () => {
  const clone = gitClone("push", ["CLAUDE.md"]);
  const origin = path.join(path.dirname(clone), "origin.git");
  git(clone, "switch", "-c", "feature/a");
  fs.writeFileSync(path.join(clone, "a.txt"), "a\n");
  git(clone, "add", "-A");
  git(clone, "commit", "-m", "a");
  git(clone, "switch", "main");
  const sha = git(clone, "rev-parse", "feature/a");
  const onOrigin = () => git(origin, "for-each-ref", "--format=%(refname) %(objectname)", "refs/heads");
  const p = await api<Project>("POST", "/api/projects", { path: clone, name: "Push fixture", kind: "web", exclusive: false });
  const description = [
    callTool("mcp__dull__push_branches", { pairs: [{ local: "feature/a", remote: "pr/a" }] }),
    callTool("mcp__dull__push_branches", { pairs: [{ local: "feature/a", remote: "pr/denied" }] }),
    reply("PUSH-DONE"),
  ].join("\n");
  const t = await api<Task>("POST", "/api/tasks", { title: "Push", projectId: p.id, description });
  await api("PATCH", `/api/tasks/${t.id}`, { permissionMode: "auto" });
  const m = mark();
  await api("POST", `/api/tasks/${t.id}/start`);
  try {
    const w = await waitFor(t.id, (x) => x.pending.length > 0 || ended(x), "the push card");
    const first = w.pending[0];
    assert(w.permissionMode === "auto" && first?.kind === "approval" && first.toolName === "mcp__dull__push_branches",
      `no push card in auto mode: status ${w.status}, mode ${w.permissionMode}, pending ${JSON.stringify(w.pending)}`);
    assert(first.title === "Claude wants to push branches" && first.summary.includes("feature/a → pr/a"), `card: "${first.title}" / "${first.summary}"`);
    assert(!onOrigin().includes("pr/a"), `pushed before the answer: ${onOrigin()}`);
    await api("POST", `/api/tasks/${t.id}/respond`, { requestId: first.id, decision: "allow" });

    const w2 = await waitFor(t.id, (x) => ended(x) || x.pending.some((q) => q.id !== first.id), "the second push card");
    const second = w2.pending[0];
    assert(second?.toolName === "mcp__dull__push_branches" && second.summary.includes("feature/a → pr/denied"), `second card: ${JSON.stringify(w2.pending)}`);
    await api("POST", `/api/tasks/${t.id}/respond`, { requestId: second.id, decision: "deny", message: "not now" });
    const d = await waitFor(t.id, ended, "the push task's end");

    const refs = onOrigin();
    const reqs = since(m);
    const pushed = askedWith(reqs, "Pushed 1, already up to date 0, skipped 0, failed 0");
    const declined = askedWith(reqs, "Not approved: nothing was pushed. The user declined this in Dull: not now");
    const ev = await events(t.id);
    const asks = ev.filter((e) => e.event.kind === "request").length;
    const rows = sys(ev, "Pushed to").map(rowText);
    assert(refs.includes(`refs/heads/pr/a ${sha}`) && !refs.includes("pr/denied"), `origin refs: ${refs}`);
    assert(pushed.length > 0 && askedWith(reqs, `feature/a → pr/a: pushed, new branch at ${sha.slice(0, 7)}`).length > 0, "the allowed call's result didn't say pushed");
    assert(declined.length > 0, "the denied call's result didn't say not approved");
    assert(asks === 2 && rows.length === 1 && rows[0].includes("feature/a → pr/a"), `asks ${asks}, rows ${rows.join(" | ")}`);
    assert(finished(d) && d.lastText.includes("PUSH-DONE"), `end: ${d.status} "${d.lastText}" ${d.error}`);
    return `auto mode: 2 cards ("${first.summary}" allowed, "${second.summary}" denied); origin ${refs.replace(/\n/g, ", ")}; row "${rows[0]}"`;
  } finally {
    const x = await task(t.id).catch(() => null);
    if (x && !ended(x)) await api("POST", `/api/tasks/${t.id}/stop`, {}).catch(() => {});
  }
});

// ================= restart: crashes, restart requests, a real supervised restart =================
group = "restart";

c("server restart mid-run: the task resumes by itself (agent.recover), a message steers it", async () => {
  const t = await api<Task>("POST", "/api/tasks", { title: "Restart", description: `${bash(waitForFile("restart-go.txt", 20))}\n${reply("FIRST")}`, projectId });
  await api("PATCH", `/api/tasks/${t.id}`, { permissionMode: "auto" });
  await api("POST", `/api/tasks/${t.id}/start`);
  await approveUntil(t.id, running("restart-go.txt"), "running");
  await pause(300); // store.persist writes after 150 ms
  await killTree(server); // like a crash: the server and its agents
  await newPort(); // Windows: the agent's command may outlive the server, holding its keep-alive socket (newPort)
  await boot();
  const s = await task(t.id);
  assert(s.status === "queued" || s.status === "running", `after restart: ${s.status} (should resume by itself)`);
  const resumed = sys(await events(t.id), "The server stopped while this was running");
  assert(resumed.length === 1, `no "Resuming." row: ${resumed.length}`);
  fs.writeFileSync(path.join(PROJ, "restart-go.txt"), "go");
  await api("POST", `/api/tasks/${t.id}/message`, { text: reply("BACK") });
  const d = await waitFor(t.id, (x) => finished(x) && x.lastText.includes("BACK"), "after restart");
  return `status after restart=${s.status}, "${(resumed[0].event as { text: string }).text}", steered -> "${d.lastText}"`;
});

/**
 * Creates and starts a task on the built-in Dull project, whose folder is the real repo (seed.ts SELF_ROOT), in its checkout:
 * never in a worktree of the real repo. A started Dull task an earlier, failed case left there (paused, running) would give
 * this one its own worktree (queue.ts dullCheckoutHolder; 2026-12-05 a failed restart case left
 * .claude/worktrees/held-restart-requester in the repo), so such leftovers are force-stopped first, and the start is
 * refused while one still holds the checkout. runGroup's realRepoLeaks is the net behind it.
 */
async function startOnDull(title: string, description: string): Promise<Task> {
  const self = (await state()).projects.find((p) => p.name === "Dull");
  assert(self, "no built-in Dull project");
  const t = await api<Task>("POST", "/api/tasks", { title, projectId: self.id, description });
  const holder = async () => { const st = await state(); return dullCheckoutHolder(st.tasks.find((x) => x.id === t.id)!, st.tasks, self.id); };
  for (let h = await holder(), n = 0; h; h = await holder(), n++) {
    assert(n < 3, `"${h.title}" (${h.status}) still holds Dull's checkout: "${title}" not started (it would get a worktree of the real repo)`);
    await api("POST", `/api/tasks/${h.id}/stop`, { hard: true });
  }
  const s = await api<Task>("POST", `/api/tasks/${t.id}/start`);
  assert(!inOwnWorktree(s), `"${title}" got a worktree of the real repo`);
  return s;
}

/** A paused started Dull task holds Dull's checkout: Mark done, so the next case's owner start on Dull doesn't get its own worktree of the real repo. */
async function markRequesterDone(id: string) {
  await until(async () => {
    const x = await task(id);
    for (const p of x.pending) await api("POST", `/api/tasks/${id}/respond`, { requestId: p.id, decision: "deny" }).catch(() => {});
    return x.status !== "running" && x.status !== "waiting";
  }, "the requester at rest before Mark done");
  await api("POST", `/api/tasks/${id}/complete`);
}

c("restart request: a coordinator's request_restart reaches the Dull agent, the requester pauses for it, restart_server refuses (no supervisor)", async () => {
  const t = await startOnDull("Restart request", `${callTool("mcp__dull__request_restart", { reason: "e2e probe" })}\n${reply("REQUESTED")}`);
  // The real repo is its folder: deny anything that asks (an edit or a command), never approve.
  const d = await until(async () => {
    const x = await task(t.id);
    for (const p of x.pending) await api("POST", `/api/tasks/${t.id}/respond`, { requestId: p.id, decision: "deny" }).catch(() => {});
    return ended(x) && x;
  }, "requester's turn");
  const ev = await events(t.id);
  assert(sys(ev, "Restart requested").length >= 1, `no "Restart requested" row; last text "${d.lastText}"`);
  assert(d.status === "paused" && d.finishedAt === null, `requester ended ${d.status} (pausedFor ${d.pausedFor}, finishedAt ${d.finishedAt}), expected paused`);
  const th = await until(async () => {
    const th = await thread("dull");
    return th.some((e) => e.event.kind === "system" && e.event.text.startsWith("Restart failed")) && th;
  }, "the Dull agent's restart_server attempt");
  const inbound = th.filter((e) => e.event.kind === "agent_message" && e.event.dir === "in" && e.event.peer === `task:${t.id}`);
  const failedRow = th.find((e) => e.event.kind === "system" && e.event.text.startsWith("Restart failed"))!.event as { text: string };
  const idle = th.filter((e) => e.event.kind === "system" && e.event.text.startsWith("No task is working now")).length;
  assert(inbound.length >= 1 && /Restart request: e2e probe/.test((inbound[0].event as { text: string }).text), `request not in the Dull agent's thread: ${inbound.length}`);
  assert(/wasn't started with bun start/.test(failedRow.text), `unexpected failure: ${failedRow.text}`);
  const cleared = await until(async () => sys(await events(t.id), "Restart request cleared").length === 1, "the request cleared on the requester's log", 10_000);
  // Called off: the requester is no longer paused for the restart.
  const after = await task(t.id);
  assert(after.status !== "paused" || after.pausedFor === undefined, `still paused for the called-off restart: ${JSON.stringify(after.pausedFor)}`);
  // Cleared: a new task starts at once again (it waited while the restart was pending).
  const n = await api<Task>("POST", "/api/tasks", { title: "After restart request", description: reply("AFTER"), projectId });
  const sn = await api<Task>("POST", `/api/tasks/${n.id}/start`);
  assert(sn.status !== "queued", `a new task still waits: ${sn.status}`);
  await waitFor(n.id, ended, "the new task");
  await markRequesterDone(t.id);
  return `requester ${d.status} for the ${d.pausedFor} -> "${d.lastText}", then ${after.status}; Dull agent got the request, ${idle} "no task working" wake(s), "${failedRow.text.slice(0, 80)}", cleared=${cleared}`;
});

c("restart request vs background work: a task held by a background shell pauses for the restart; called off, it is held again, and Stop clears the wait and closes the session", async () => {
  // The shell ends with the case (its go file): on Windows a Git Bash `sleep` outlives Stop and holds the server's sockets,
  // which hung the next case's restart.
  const heldGo = path.join(PROJ, "held-go.txt");
  fs.rmSync(heldGo, { force: true });
  try {
    const h = await api<Task>("POST", "/api/tasks", {
      title: "Held by a shell", projectId,
      description: [
        callTool("mcp__dull__report_progress", { stepId: "task", status: "active", bullets: ["Dev server up"], etaMinutes: 5 }),
        callTool("Bash", { command: waitForFile("held-go.txt", 120), description: "Leftover dev server", run_in_background: true }),
        reply("HELD"),
      ].join("\n"),
    });
    await api("PATCH", `/api/tasks/${h.id}`, { permissionMode: "auto" });
    await api("POST", `/api/tasks/${h.id}/start`);
    const wait = "Waiting for background work: Leftover dev server (shell)";
    await approveUntil(h.id, (x) => x.status === "running" && x.now?.text === wait, "H held by its shell");
    await pause(3500); // past the settle grace of its shell's start: only the request itself may pause it now
    const failedRows = async () => (await thread("dull")).filter((e) => e.event.kind === "system" && e.event.text.startsWith("Restart failed")).length;
    const failedBefore = await failedRows();
    const r = await startOnDull("Held restart requester", `${callTool("mcp__dull__request_restart", { reason: "e2e held" })}\n${reply("REQUESTED")}`);
    const denyR = async () => { for (const q of (await task(r.id)).pending) await api("POST", `/api/tasks/${r.id}/respond`, { requestId: q.id, decision: "deny" }).catch(() => {}); };
    const paused = "paused: Paused for the server restart";
    await until(async () => { await denyR(); return statusRows(await events(h.id)).includes(paused); }, "H pauses for the restart")
      .catch(async (e) => { throw new Error(`${e.message}; H rows [${statusRows(await events(h.id)).join(" | ")}]; R ${(await task(r.id)).status}`); });
    // ~1 s idle-close from now on, for the woken turn. Not before: the pause arms H's idle timer too, and one firing before
    // the call-off arrives would close H's session (and lose its shell), so it couldn't be held again.
    await api("PATCH", "/api/settings", { idleCloseMinutes: 0.02 });
    // No task works now: the Dull agent tries the restart (no supervisor: it fails), which calls it off and wakes H.
    // 90 s: under load the "no task working" wake can fold into the Dull agent's turn for the request itself, and the
    // attempt then comes at the next one-minute check (d-0161: missed a 60 s wait by a second).
    await until(async () => { await denyR(); return (await failedRows()) > failedBefore; }, "the Dull agent's restart_server attempt", 90_000);
    const woken = await approveUntil(h.id, (x, ev) => {
      const rows = statusRows(ev);
      return x.status === "running" && !!x.now?.text.startsWith("Waiting for background work: ") && rows.slice(rows.indexOf(paused)).some((row) => row.startsWith("running: Waiting for background work: "));
    }, "H woken and held again", 20_000).catch(async (e) => { throw new Error(`${e.message}; H rows [${statusRows(await events(h.id)).join(" | ")}]`); });
    const rows = statusRows(await events(h.id));
    await pause(2000); // the woken turn's idle-close timer fires while held and leaves the session open
    await api("POST", `/api/tasks/${h.id}/stop`, {});
    const hs = await task(h.id);
    assert(hs.status === "stopped" && !hs.now, `after Stop: ${hs.status}, now "${hs.now?.text}"`);
    const coord = await until(async () => {
      const a = (await state()).agents.find((x) => x.id === `task:${h.id}`);
      return a?.status === "asleep" && a;
    }, "H's session closing after the Stop", 15_000);
    await markRequesterDone(r.id);
    return `rows [${rows.join(" | ")}]; woken: ${woken.now?.text}; stopped with no wait, coordinator ${coord.status}`;
  } finally {
    fs.writeFileSync(heldGo, "go");
    await api("PATCH", "/api/settings", { idleCloseMinutes: 1 });
  }
});

group = "restart-2"; // its own server: the supervised restart is the slowest case, and the group runs in parallel

c("restart pause: a task ending its turn while a restart is pending pauses for it (never review), a real restart wakes it and it finishes", async () => {
  // A real restart needs the supervisor: the group's unsupervised server makes way for a supervised one with the same data
  // and secrets (the cookie stays valid); afterwards only that supervisor's tree is killed and the usual server boots.
  // A fresh port (newPort): on Windows a shell an earlier case left running can hold the old server's keep-alive socket.
  await pause(300); // store.persist writes after 150 ms (Windows: taskkill /F, no clean exit), e.g. setup's project when run alone
  await killTree(server, "SIGTERM");
  await newPort();
  const sup = spawnTracked(process.execPath, ["supervisor.mjs"], { cwd: SERVER_DIR, env: serverEnv() });
  let boots = 0;
  const log: string[] = [];
  sup.stdout!.on("data", (d) => { const s = String(d); boots += s.split("Dull server on").length - 1; log.push(...s.trim().split(/\r?\n/)); log.splice(0, log.length - 20); });
  sup.stderr!.on("data", (d) => process.stderr.write(`[supervised] ${d}`));
  const ids: string[] = []; // P and R: stopped afterwards while still live or paused, so the next boot doesn't wake them
  let ok = false;
  try {
    await until(async () => boots >= 1, "the supervised server boots", 30_000);
    // P: two steps; s1 ends its turn on purpose with s2 still open (the restart is pending by then).
    const steps = [
      { id: "s1", title: "Wait", detail: `${bash(waitForFile("pause-go.txt", 30))}\nThen end your turn.` },
      { id: "s2", title: "Codeword", detail: reply("PAUSE-RESUMED-OK") },
    ];
    let p = await api<Task>("POST", "/api/tasks", { title: "Pause probe", description: "Follow the routine's steps exactly.", projectId });
    await api("PATCH", `/api/tasks/${p.id}`, {
      permissionMode: "auto",
      routine: { routineId: null, name: "Pause probe", whenToUse: "e2e: pause for a server restart", steps, guidelines: "", baseVersion: null, modified: false, custom: true },
    });
    await api("POST", `/api/tasks/${p.id}/start`);
    ids.push(p.id);
    await approveUntil(p.id, running("pause-go.txt"), "P runs its wait");
    // R: a requester in the built-in Dull project (the real repo: deny anything it asks for, it changes nothing).
    const r = await startOnDull("Pause requester", `${callTool("mcp__dull__request_restart", { reason: "e2e pause" })}\n${reply("REQUESTED")}`);
    ids.push(r.id);
    const denyR = async () => { for (const q of (await task(r.id)).pending) await api("POST", `/api/tasks/${r.id}/respond`, { requestId: q.id, decision: "deny" }).catch(() => {}); };
    await until(async () => { await denyR(); return sys(await events(r.id), "Restart requested").length > 0; }, "R's restart request");
    const lastSeq = (await thread("dull")).at(-1)?.seq ?? 0;
    const dullRows = async () => (await thread("dull")).flatMap((e) => (e.seq > lastSeq && e.event.kind === "system" ? [e.event.text] : []));
    fs.writeFileSync(path.join(PROJ, "pause-go.txt"), "go"); // P's wait ends while R's request is pending
    // P's turn ends while R's request is pending: paused for the restart, finishedAt null, never review.
    const seen = new Set<string>();
    p = await approveUntil(p.id, (x) => { seen.add(x.status); return x.status !== "running" && x.status !== "waiting" && x.status !== "queued"; }, "P ends its turn");
    await denyR();
    const pEv = await events(p.id);
    const info = `P ${p.status} (pausedFor ${p.pausedFor}, finishedAt ${p.finishedAt}), steps ${p.steps.map((s) => `${s.stepId}:${s.status}`).join(" ")}; seen ${[...seen].join("/")}; boots ${boots}`;
    assert(p.status === "paused" && p.pausedFor === "restart" && p.finishedAt === null, info);
    assert(statusRows(pEv).at(-1) === "paused: Paused for the server restart", `status rows [${statusRows(pEv).slice(-3).join(" | ")}]; ${info}`);
    if (process.env.E2E_SHOTS_OUT) await shots(["dashboard", "tasks"], process.env.E2E_SHOTS_OUT);
    // The Dull agent restarts (preflight: tsc + a smoke boot) once no task is working; the supervisor boots it again.
    const asked = mark();
    await until(async () => { await denyR(); return (await dullRows()).some((t) => t.startsWith("No task is working now")); }, "the Dull agent woken once no task works", 120_000);
    // Seen on Windows (d-0086): that wake, pushed ~0.3 s into the Dull agent's just-resumed session, never reached the model.
    // The owner's nudge then: once, when no restart_server call came within 10 s.
    const called = () => since(asked).some((q) => (q.answer as { name?: string } | undefined)?.name === "mcp__dull__restart_server");
    await until(async () => called(), "restart_server called", 10_000)
      .catch(() => api("POST", "/api/messages/dull", { text: "[Dull] Restart now with restart_server." }));
    await until(async () => {
      await denyR().catch(() => {});
      const rows = await dullRows().catch(() => undefined); // down for the restart already
      if (!rows) return boots >= 2;
      const bad = rows.find((t) => t.startsWith("Restart failed"));
      if (bad) throw new Error(`preflight failed: ${bad}`);
      return rows.includes("Restarting the server in a few seconds");
    }, "restart_server's preflight to pass", 120_000);
    await until(async () => { await denyR().catch(() => {}); return boots >= 2; }, "the supervisor's second boot", 120_000);
    const pd = await until(async () => {
      await denyR().catch(() => {});
      const x = await task(p.id).catch(() => undefined); // the server may still be coming up
      for (const q of x?.pending ?? []) await api("POST", `/api/tasks/${p.id}/respond`, { requestId: q.id, decision: q.kind === "question" ? "deny" : "allow" }).catch(() => {});
      return x && x.status !== "paused" && ended(x) && x;
    }, "P woken after the restart, finishing", 120_000);
    const after = await events(p.id);
    assert(sys(after, "The server restarted. Carrying on.").length === 1, `no carry-on row; rows: ${sys(after, "").slice(-4).map((e) => (e.event as { text: string }).text).join(" | ")}`);
    assert(pd.status === "done", `P ended ${pd.status} after the restart; steps ${pd.steps.map((s) => `${s.stepId}:${s.status}`).join(" ")}; last "${pd.lastText}"`);
    assert(after.some((e) => e.event.kind === "text" && e.event.text.includes("PAUSE-RESUMED-OK")), `no codeword; last "${pd.lastText}"`);
    assert(!after.some((e) => e.event.kind === "status" && e.event.status === "review"), `P was in review at some point: [${statusRows(after).join(" | ")}]`);
    ok = true;
    return `P paused for the restart (finishedAt null), the supervised server restarted (${boots} boots), P carried on -> ${pd.status}, steps ${pd.steps.map((s) => `${s.stepId}:${s.status}`).join(" ")}`;
  } finally {
    for (const id of ids) { // R works in the real repo: never let the next boot resume or wake it
      const x = await task(id).catch(() => undefined);
      if (x && ["running", "waiting", "queued", "paused"].includes(x.status)) await api("POST", `/api/tasks/${id}/stop`, {}).catch(() => {});
    }
    if (!ok) console.log(`    supervised server (${boots} boots): ${log.slice(-6).join(" | ")}`);
    await killTree(sup, "SIGTERM"); // the supervisor stops its server first
    await newPort();
    await boot();
  }
});

/**
 * A coordinator's AskUserQuestion card across a crash restart: kept (detached), the woken coordinator is told and doesn't
 * ask again, and the owner's answer reaches it as a message. `stopped` edits the stopped server's data before the boot.
 */
async function cardAcrossRestart(title: string, row: string, stopped?: (id: string) => void) {
  const ask = { questions: [{ question: "Red or Blue?", header: "Color", multiSelect: false, options: [{ label: "Red", description: "The red one" }, { label: "Blue", description: "The blue one" }] }] };
  const t = await api<Task>("POST", "/api/tasks", { title, description: `${callTool("AskUserQuestion", ask)}\nThen reply with the user's answer.`, projectId });
  await api("POST", `/api/tasks/${t.id}/start`);
  const q = (await waitFor(t.id, (x) => x.pending.some((p) => p.kind === "question"), "the question card")).pending[0];
  await pause(300); // store.persist writes after 150 ms
  await killTree(server);
  stopped?.(t.id);
  const m = mark();
  await newPort();
  await boot();
  const kept = (await task(t.id)).pending;
  assert(kept.length === 1 && kept[0].id === q.id && kept[0].detached === true && kept[0].agentId === `task:${t.id}`, `pending after boot: ${JSON.stringify(kept)}`);
  assert(JSON.stringify(kept[0].questions) === JSON.stringify(q.questions), `questions changed: ${JSON.stringify(kept[0].questions)}`);
  const w = await waitFor(t.id, (x) => x.status === "waiting" && askedWith(since(m), "[Dull] Still open for the owner").length > 0, "settles waiting with the card");
  assert(w.pending.length === 1 && w.pending[0].id === q.id && w.lastText === "Waiting for the owner's answer.", `waiting: "${w.lastText}", pending ${JSON.stringify(w.pending)}`);
  const ev = await events(t.id);
  assert(sys(ev, row).length === 1, `no "${row}" row: ${sys(ev, "The server").map((e) => (e.event as { text: string }).text).join(" | ")}`);
  const asks = ev.filter((e) => e.event.kind === "request").length;
  assert(asks === 1, `asked again: ${asks} request rows; last "${w.lastText}"`);
  await api("POST", `/api/tasks/${t.id}/respond`, { requestId: q.id, decision: "answer", answers: { "Red or Blue?": "Blue" } });
  const d = await waitFor(t.id, finished, "finished with the answer");
  assert(d.lastText === "Blue" && !d.pending.length, `after the answer: "${d.lastText}", pending ${d.pending.length}`);
  const res = (await events(t.id)).find((e) => e.event.kind === "request_resolved")?.event;
  assert(res?.kind === "request_resolved" && res.requestId === q.id && res.agentId === `task:${t.id}` && res.answer?.answers["Red or Blue?"] === "Blue", JSON.stringify(res));
  await api("POST", `/api/tasks/${t.id}/complete`);
  return `card ${q.id} kept detached, "${w.lastText}" while waiting, answered -> "${d.lastText}", status ${d.status}`;
}

group = "restart";

c("restart keeps a question card: a waiting task's card stays, the resumed coordinator doesn't ask again, the answer arrives as a message", () =>
  cardAcrossRestart("Card across a restart", "The server stopped while this was running. Resuming."));

c("restart keeps a question card: a task paused for the restart with a card is woken, told and answered", () =>
  cardAcrossRestart("Paused card across a restart", "The server restarted. Carrying on.", (id) => {
    const file = path.join(DATA, "tasks.json");
    const all = JSON.parse(fs.readFileSync(file, "utf8")) as Task[];
    Object.assign(all.find((x) => x.id === id)!, { status: "paused", pausedFor: "restart" });
    fs.writeFileSync(file, JSON.stringify(all, null, 2));
  }));

c("archive_steps: finished steps fold into Earlier work (archivedAt, the ETA, a row), the open step stays current, a restart keeps it", async () => {
  const add = (stepId: string, title: string, etaMinutes = 30) =>
    callTool("mcp__dull__report_progress", { stepId, title, status: "active", bullets: [`${title} started`], etaMinutes });
  const done = (stepId: string) => callTool("mcp__dull__report_progress", { stepId, status: "done", bullets: [`${stepId} finished`], etaMinutes: 30 });
  const t = await api<Task>("POST", "/api/tasks", {
    title: "Archive steps", projectId,
    description: [
      add("x1", "Read the code"), done("x1"), add("x2", "Fix the bug"), done("x2"), add("x3", "Follow-up", 60),
      callTool("mcp__dull__archive_steps", { etaMinutes: 5 }), reply("ARCHIVED"),
    ].join("\n"),
  });
  await api("PATCH", `/api/tasks/${t.id}`, { permissionMode: "auto" });
  const m = mark();
  await api("POST", `/api/tasks/${t.id}/start`);
  try {
    const a = await settle(t.id, "the archiving turn");
    const shape = (x: Task) => x.steps.map((s) => `${s.stepId}:${s.status}${s.archivedAt ? `@${s.archivedAt}` : ""}`).join(" ");
    const info = `${a.status} "${a.lastText}", steps ${shape(a)}`;
    const [x1, x2, x3] = a.steps;
    assert(a.steps.length === 3 && x1.archivedAt && x1.archivedAt === x2.archivedAt && x3.stepId === "x3" && x3.status === "active" && !x3.archivedAt, info);
    const eta = Date.parse(a.etaAt ?? "") - Date.now(); // the archive's 5 minutes, after x3's 60
    assert(eta > 3 * 60_000 && eta < 6 * 60_000, `etaAt ${a.etaAt}: ${Math.round(eta / 1000)} s from now; ${info}`);
    const ev = await events(t.id);
    const row = sys(ev, "Archived ").map((e) => (e.event as { text: string }).text);
    assert(row.join(" | ") === "Archived 2 finished steps (Earlier work)", `system rows: ${row.join(" | ")}`);
    const lines = "Archived 2 steps.\nEarlier work (archived, 2 steps): x1, x2\n1. Follow-up (stepId x3): active";
    assert(askedWith(since(m), JSON.stringify(lines).slice(1, -1)).length > 0, `the model never got the archive_steps result "${lines}"`);
    await pause(300); // store.persist writes after 150 ms
    await killTree(server);
    await newPort();
    await boot();
    const b = await task(t.id);
    assert(shape(b) === shape(a), `after the restart: ${shape(b)}; before: ${shape(a)}`);
    return `${info}, eta ${Math.round(eta / 60_000)} min, "${row[0]}"; after the restart ${b.status}, steps ${shape(b)}`;
  } finally {
    const x = await task(t.id).catch(() => undefined); // the fixture project is exclusive: never leave it held
    if (x && !["done", "stopped"].includes(x.status)) await api("POST", `/api/tasks/${t.id}/complete`).catch(() => {});
  }
});

c("restart keeps the Dull agent's command card: it waits across a real restart, then approving it saves the routine", async () => {
  const r = await api<Routine>("POST", "/api/routines", { name: "restart card target", steps: [{ id: "s1", title: "Prepare", detail: "Prepare it" }] });
  const card = await askDullCard(r, "echo RESTART-CARD", "E2E-WHY-RESTART: the run prints its marker", "RESTART-CARD-ASKED");
  await pause(300); // store.persist writes after 150 ms
  await killTree(server);
  await newPort();
  await boot();
  const kept = (await dullCards()).find((p) => p.id === card.id);
  assertCommandCard(card, "save_routine", "restart card target", ["echo RESTART-CARD"], "E2E-WHY-RESTART: the run prints its marker");
  assert(kept && kept.title === card.title && kept.summary === card.summary && JSON.stringify(kept.approval) === JSON.stringify(card.approval) &&
    JSON.stringify(kept.input) === JSON.stringify(card.input), `after the restart: ${JSON.stringify(await dullCards())}`);
  const info = await answerDullCard(card, "allow");
  const after = (await state()).routines.find((x) => x.id === r.id)!;
  assert(!info.pending?.length && after.version === r.version + 1 && after.versionAuthor?.agentId === "dull" && after.steps[1]?.script?.run === "echo RESTART-CARD",
    `after the approval: v${after.version} by ${JSON.stringify(after.versionAuthor)} ${JSON.stringify(after.steps)}; pending ${JSON.stringify(info.pending)}`);
  return `card ${card.id} kept across the restart, approved -> v${after.version} by the Dull agent`;
});

/**
 * Best effort (never fails a case): web/scripts/shots.mjs against the group's server, PNGs into `out`; env e.g. SHOTS_RUN.
 * The server serves web/dist, or the build DULL_WEB_DIST names (passed through from this process's env).
 */
async function shots(scenes: string[], out: string, env: Record<string, string> = {}) {
  const p = spawnTracked(process.execPath, ["scripts/shots.mjs", ...scenes], {
    cwd: path.join(REPO, "web"), env: { ...process.env, SHOTS_URL: BASE, SHOTS_PASSWORD: PASSWORD, SHOTS_OUT: out, ...env },
  });
  let tail = "";
  p.stdout!.on("data", (d) => (tail = (tail + d).slice(-400)));
  p.stderr!.on("data", (d) => (tail = (tail + d).slice(-400)));
  const timer = setTimeout(() => killPidTree(p.pid), 120_000);
  const code = await new Promise<number | null>((res) => { p.once("close", res); p.once("error", () => res(null)); });
  clearTimeout(timer);
  console.log(`    shots ${scenes.join(" ")} -> ${out} (exit ${code})${code === 0 ? "" : `: ${tail.trim().split(/\r?\n/).slice(-2).join(" | ")}`}`);
}

// ================= messages: the Dull agent, waking, relays, agent-to-agent, context reset =================
group = "messages";

c("messages: the Dull agent answers using its own tools (create_task), no file tools", async () => {
  const self = (await state()).projects.find((p) => p.name === "Dull")!;
  const onDull = (title: string, extra = {}) => callTool("mcp__dull__create_task", { title, description: "e2e", projectId: self.id, ...extra });
  const sent = await api<ThreadEntry>("POST", "/api/messages/dull", {
    text: [
      callTool("mcp__dull__create_task", { title: "Dull agent probe", description: "e2e", projectId }),
      onDull("Dull probe bare"), onDull("Dull probe routine", { routineId: "small-feature" }), reply("CREATED-OK"),
    ].join("\n"),
  });
  assert(sent.event.kind === "user" && sent.agentId === "dull", `sent ${JSON.stringify(sent)}`);
  const th = await until(async () => { const th = await thread("dull"); return texts(th).some((x) => x.includes("CREATED-OK")) && th; }, "Dull agent reply");
  const st = await until(async () => { const s = await state(); return (s.conversations.find((x) => x.agentId === "dull")?.unread ?? 0) >= 1 && s; }, "the reply's unread (at the turn's end)", 10_000);
  const created = st.tasks.find((t) => t.title === "Dull agent probe");
  assert(created?.status === "draft" && created.projectId === projectId, `create_task didn't create the draft: ${JSON.stringify(created)}`);
  assert(!created.routine, `a draft elsewhere has a routine without routineId: ${JSON.stringify(created.routine)}`);
  assert(!st.tasks.some((t) => t.title.includes("Dull probe bare")), "create_task made a Dull draft without a routine");
  const picked = st.tasks.find((t) => t.title.includes("Dull probe routine"));
  assert(picked?.status === "draft" && picked.routine?.routineId === "small-feature" && !picked.routine.modified,
    `the Dull draft didn't get small-feature: ${JSON.stringify(picked?.routine)}`);
  assert(woke(th), "no Woke up row");
  const conv = st.conversations.find((x) => x.agentId === "dull");
  assert(conv && conv.unread >= 1 && /CREATED-OK/.test(conv.lastMessage ?? ""), `conversation ${JSON.stringify(conv)}`);
  const readMark = await api<Conversation>("POST", "/api/messages/dull/read");
  assert(readMark.unread === 0, `read ${JSON.stringify(readMark)}`);
  const sess = JSON.parse(fs.readFileSync(path.join(DATA, "dull-agent.json"), "utf8")).sessionId;
  assert(sess, "no Dull agent sessionId persisted");
  const ra = st.agents.find((a) => a.id === "dull");
  return `thread ${th.length} rows, draft ${created.id}, agent ${ra?.status}/${ra?.model}, session ${String(sess).slice(0, 8)}…`;
});

c("messages: the Dull agent changes Dull's never-started tasks itself; another project's queued task goes back to a draft first; a started task is refused", async () => {
  const self = (await state()).projects.find((p) => p.name === "Dull")!;
  const make = async (title: string, on: string, queued: boolean) => {
    const t = await api<Task>("POST", "/api/tasks", { title, description: `${title} scope`, projectId: on });
    if (!queued) return t;
    await api("PATCH", `/api/tasks/${t.id}`, { startAt: new Date(Date.now() + 86_400_000).toISOString() }); // queued for a day
    const q = await api<Task>("POST", `/api/tasks/${t.id}/start`);
    assert(q.status === "queued" && !q.sessionId && !q.startedAt, `${title} not queued: ${q.status}`);
    return q;
  };
  const qd = await make("Dull queued", self.id, true), qd2 = await make("Dull queued two", self.id, true);
  const qf = await make("Fixture queued", projectId, true), d = await make("Fixture draft", projectId, false);
  let started = await api<Task>("POST", "/api/tasks", { title: "Started", description: reply("STARTED-DONE"), projectId });
  await api("POST", `/api/tasks/${started.id}/start`);
  started = await settle(started.id, "the started task");
  const qdAt = (await task(qd.id)).updatedAt;
  const m = mark();
  await api<ThreadEntry>("POST", "/api/messages/dull", {
    text: [
      callTool("mcp__dull__update_task", { taskId: qd.id, title: "Merged", description: "Merged scope" }),
      callTool("mcp__dull__delete_draft", { taskId: qd2.id }),
      callTool("mcp__dull__update_task", { taskId: qf.id, description: "Changed" }),
      callTool("mcp__dull__move_to_draft", { taskId: qf.id }),
      callTool("mcp__dull__update_task", { taskId: qf.id, description: "Changed" }),
      callTool("mcp__dull__update_task", { taskId: d.id, title: "Draft renamed" }),
      callTool("mcp__dull__update_task", { taskId: started.id, title: "Renamed while started" }),
      reply("CHANGES-OK"),
    ].join("\n"),
  });
  await until(async () => texts(await thread("dull")).some((x) => x.includes("CHANGES-OK")), "the Dull agent's changes");
  const calls = callsIn(since(m).filter((r) => r.tools.includes("mcp__dull__update_task")).at(-1));
  const on = (name: string, id: string) => calls.filter((x) => x.name === name && (x.input as any)?.taskId === id);
  const st = await state();
  const now = (id: string) => st.tasks.find((t) => t.id === id);

  const e = now(qd.id)!;
  assert(on("mcp__dull__update_task", qd.id)[0]?.error === false && e.title === "Dull: Merged" && e.description === "Merged scope" && e.status === "queued",
    `Dull's queued task after the edit: ${e.title} / ${e.description} / ${e.status}`);
  assert(e.updatedAt === qdAt, `the edit moved it in the queue: updatedAt ${qdAt} -> ${e.updatedAt}`);
  assert(on("mcp__dull__delete_draft", qd2.id)[0]?.error === false && !now(qd2.id), "Dull's second queued task wasn't deleted");
  const [refused, edited] = on("mcp__dull__update_task", qf.id);
  assert(refused?.error && refused.text.includes("take it back to a draft first (move_to_draft)"), `the other project's queued edit: ${JSON.stringify(refused)}`);
  const f = now(qf.id)!;
  assert(on("mcp__dull__move_to_draft", qf.id)[0]?.error === false && f.status === "draft" && f.title === "Fixture queued" && edited?.error === false &&
    f.description === "Changed", `the other project's task after move_to_draft and the edit: ${f.status} / ${f.title} / ${f.description} / ${JSON.stringify(edited)}`);
  assert(now(d.id)?.title === "Draft renamed", "the draft's edit");
  const [startedEdit] = on("mcp__dull__update_task", started.id);
  assert(startedEdit?.error && startedEdit.text.includes("only a task that never started") && now(started.id)?.title !== "Renamed while started",
    `the started task's edit: ${JSON.stringify(startedEdit)}`);
  await api("DELETE", `/api/tasks/${qd.id}`, undefined, 204);
  return `Dull edit + delete ok, other project: "${refused.text.slice(0, 50)}…" then draft + edit ok, started: "${startedEdit.text.slice(0, 50)}…"`;
});

/** The Dull agent's open command cards (AgentInfo.pending: dullApprovals.ts). */
const dullCards = async () => (await state()).agents.find((a) => a.id === "dull")?.pending ?? [];
/** Until the Dull agent's turn is over (a message the server just pushed set it working). */
const dullAtRest = () => until(async () => (await state()).agents.find((a) => a.id === "dull")?.status !== "working", "the Dull agent at rest", 30_000);

/**
 * The owner asks the Dull agent for a save_routine that adds a script step (s2 runs `run`) to routine r: it is reviewed,
 * then waits on a card on the Dull agent's record while its turn ends with `done`. Returns that card.
 */
async function askDullCard(r: Routine, run: string, why: string, done: string): Promise<PendingRequest> {
  const steps = [{ id: "s1", title: "Prepare", detail: "Prepare it" }, { id: "s2", title: "Run it", detail: "", script: { run } }];
  return dullCardFor(callTool("mcp__dull__save_routine", { id: r.id, note: `e2e: ${run}`, steps, why }), done);
}

/** The owner's message makes the Dull agent make `call` (a command ask), then its turn ends with `done`. Returns the one new card. */
async function dullCardFor(call: string, done: string): Promise<PendingRequest> {
  await dullAtRest();
  const before = new Set((await dullCards()).map((p) => p.id));
  await api<ThreadEntry>("POST", "/api/messages/dull", { text: [call, reply(done)].join("\n") });
  await until(async () => texts(await thread("dull")).some((x) => x.includes(done)), `the Dull agent's turn (${done})`);
  const fresh = (await dullCards()).filter((p) => !before.has(p.id));
  assert(fresh.length === 1, `cards after "${done}": ${JSON.stringify(await dullCards())}`);
  return fresh[0];
}

/** The owner answers a Dull agent card; resolves once the agent was told (its wake text reached the model). */
async function answerDullCard(card: PendingRequest, decision: "allow" | "deny", message?: string): Promise<AgentInfo> {
  const m = mark();
  const info = await api<AgentInfo>("POST", "/api/messages/dull/respond", { requestId: card.id, decision, ...(message ? { message } : {}) });
  const told = `[Dull] The owner ${decision === "allow" ? "approved" : "declined"} your ${card.toolName.replace("mcp__dull__", "")} card ${card.id}`;
  await until(async () => since(m).some((q) => q.text.includes(told)), `the Dull agent told "${told}"`);
  return info;
}

c("messages: the Dull agent's save_routine with a new script is reviewed and waits on its card; approved, the server saves it as the Dull agent and tells it; a second card declined saves nothing", async () => {
  const r = await api<Routine>("POST", "/api/routines", { name: "dull card target", steps: [{ id: "s1", title: "Prepare", detail: "Prepare it" }] });
  const m = mark();
  const card = await askDullCard(r, "echo DULL-CARD", "E2E-WHY-DULL: the run prints its marker", "DULL-ASKED");
  const reqs = since(m);
  assert(reviews(reqs) > 0, "the reviewer never got the commands");
  assert(card.agentId === "dull" && card.kind === "approval" && !card.canAlwaysAllow, `card: ${JSON.stringify(card)}`);
  assertCommandCard(card, "save_routine", "dull card target", ["echo DULL-CARD"], "E2E-WHY-DULL: the run prints its marker");
  assert(reqs.some((q) => q.text.includes(`Asked the owner: card ${card.id}`)), "the save_routine result didn't name the card");
  const th = await thread("dull");
  assert(th.some((e) => e.event.kind === "system" && e.event.text === `Needs you: ${card.title}. ${card.summary}`), "no Needs you row in the Dull thread");
  assert((await state()).routines.find((x) => x.id === r.id)!.version === r.version, "saved before the approval");

  const approved = await answerDullCard(card, "allow");
  assert(!approved.pending?.length, `the card is still open: ${JSON.stringify(approved.pending)}`);
  const after = (await state()).routines.find((x) => x.id === r.id)!;
  const info = `v${after.version} by ${JSON.stringify(after.versionAuthor)}, steps ${JSON.stringify(after.steps.map((s) => s.script?.run ?? s.id))}`;
  assert(after.version === r.version + 1 && after.versionAuthor?.by === "agent" && after.versionAuthor.agentId === "dull", info);
  assert(after.steps[1]?.script?.run === "echo DULL-CARD", info);
  const okRow = (await thread("dull")).find((e) => e.event.kind === "system" && e.event.text.startsWith("Approved: Saved dull card target v2"));
  assert(okRow, "no Approved row in the Dull thread");
  await api("POST", "/api/messages/dull/respond", { requestId: card.id, decision: "allow" }, 409);

  const second = await askDullCard(after, "echo DULL-DENIED", "E2E-WHY-DULL: another marker", "DULL-ASKED-2");
  assertCommandCard(second, "save_routine", "dull card target", ["echo DULL-DENIED"], "E2E-WHY-DULL: another marker");
  assert(second.approval?.commands[0].replaces === "echo DULL-CARD", `second card (replaces): ${JSON.stringify(second.approval)}`);
  const denied = await answerDullCard(second, "deny", "E2E-NOT-NOW");
  const kept = (await state()).routines.find((x) => x.id === r.id)!;
  assert(!denied.pending?.length && kept.version === after.version && kept.steps[1]?.script?.run === "echo DULL-CARD", `after the deny: v${kept.version} ${JSON.stringify(kept.steps)}`);
  const noRow = (await thread("dull")).find((e) => e.event.kind === "system" && e.event.text === `Declined: ${second.summary} · E2E-NOT-NOW`);
  assert(noRow, "no Declined row in the Dull thread");
  return `card "${card.title}" / "${card.summary}" approved -> ${info}; "${second.summary}" declined -> v${kept.version}`;
});

c("messages: the Dull agent's update_tool with a new command and set_project_check are reviewed and carded; the tool card approved applies it, the check card declined changes nothing", async () => {
  const cap = await api<Capability>("POST", "/api/capabilities", { name: "E2E Swap CLI", kind: "cli", command: "e2e-old-cli", description: "e2e: a CLI that gets a new command", enabled: true });
  const p = await api<Project>("POST", "/api/projects", { path: tempDir("check-a"), name: "Check fixture", kind: "web", exclusive: false });
  try {
    const m = mark();
    const tc = await dullCardFor(callTool("mcp__dull__update_tool", { id: cap.id, command: "e2e-new-cli", why: "E2E-WHY-UPD: the CLI was renamed" }), "UPD-ASKED");
    assertCommandCard(tc, "update_tool", "E2E Swap CLI", ["e2e-new-cli --version"], "E2E-WHY-UPD: the CLI was renamed");
    assert(tc.approval?.commands[0].replaces === "e2e-old-cli --version", `update_tool card (replaces): ${JSON.stringify(tc.approval)}`);
    const pc = await dullCardFor(callTool("mcp__dull__set_project_check", { project: p.id, command: "echo E2E-CHECK", why: "E2E-WHY-CHECK: it says what the project needs" }), "CHECK-ASKED");
    assertCommandCard(pc, "set_project_check", "Check fixture", ["echo E2E-CHECK"], "E2E-WHY-CHECK: it says what the project needs");
    const reqs = since(m);
    assert(reviews(reqs) === 2, `reviews: ${reviews(reqs)}`);
    assert(reqs.some((q) => q.text.includes(`Asked the owner: card ${tc.id}`)) && reqs.some((q) => q.text.includes(`Asked the owner: card ${pc.id}`)),
      "the tool results didn't name the cards");
    const mid = await state();
    assert(mid.capabilities.find((x) => x.id === cap.id)?.command === "e2e-old-cli" && !mid.projects.find((x) => x.id === p.id)?.machineCheck,
      "changed before the approval");

    const approved = await answerDullCard(tc, "allow");
    const tool = (await state()).capabilities.find((x) => x.id === cap.id)!;
    assert(!approved.pending?.some((x) => x.id === tc.id) && tool.command === "e2e-new-cli", `after the approval: ${tool.command}; pending ${JSON.stringify(approved.pending)}`);
    const okRow = (await thread("dull")).find((e) => e.event.kind === "system" && e.event.text.startsWith(`Approved: Updated E2E Swap CLI (${cap.id}): command`));
    assert(okRow, "no Approved row for the tool card in the Dull thread");

    const denied = await answerDullCard(pc, "deny", "E2E-NO-CHECK");
    const proj = (await state()).projects.find((x) => x.id === p.id)!;
    assert(!denied.pending?.length && !proj.machineCheck, `after the deny: machineCheck "${proj.machineCheck}"; pending ${JSON.stringify(denied.pending)}`);
    const noRow = (await thread("dull")).find((e) => e.event.kind === "system" && e.event.text === `Declined: ${pc.summary} · E2E-NO-CHECK`);
    assert(noRow, "no Declined row for the check card in the Dull thread");
    return `"${tc.summary}" approved -> ${tool.command}; "${pc.summary}" declined -> no machine check`;
  } finally {
    await api("DELETE", `/api/projects/${p.id}`, undefined, 204).catch(() => {});
    await api("DELETE", `/api/capabilities/${cap.id}`, undefined, 204).catch(() => {});
  }
});

c("messages: a coordinator asks the Dull agent to set a project's folder: refused (owner only), nothing changes", async () => {
  const p = await api<Project>("POST", "/api/projects", { path: tempDir("folder-a"), name: "Folder fixture", kind: "web", exclusive: false });
  const other = tempDir("folder-b");
  await dullAtRest();
  const m = mark();
  const t = await api<Task>("POST", "/api/tasks", {
    title: "Ask for a folder", projectId,
    description: [
      callTool("mcp__dull__message_agent", {
        to: "dull", text: [callTool("mcp__dull__set_project_folder", { project: p.id, machine: "local", folder: other }), reply("FOLDER-TRIED")].join("\n"),
      }),
      reply("ASKED-DULL"),
    ].join("\n"),
  });
  await api("POST", `/api/tasks/${t.id}/start`);
  await settle(t.id, "the asking coordinator");
  await until(async () => texts(await thread("dull")).some((x) => x.includes("FOLDER-TRIED")), "the Dull agent's turn on the request");
  const refused = askedWith(since(m), "Only when the owner asks or approves in this chat");
  const now = (await state()).projects.find((x) => x.id === p.id)!;
  assert(refused.length > 0, "set_project_folder wasn't refused with the owner-only text");
  assert(now.path === p.path && JSON.stringify(now.machinePaths ?? {}) === JSON.stringify(p.machinePaths ?? {}), `the folder changed: ${now.path} (was ${p.path})`);
  await api("DELETE", `/api/projects/${p.id}`, undefined, 204);
  return `refused; folder still ${now.path}`;
});

c("messages: an asleep coordinator wakes on a message, gets its brief, answers in its thread", async () => {
  await api("PATCH", "/api/settings", { idleCloseMinutes: 0.02 }); // ~1 s: the session closes right after its turn
  try {
    let t = await api<Task>("POST", "/api/tasks", { title: "Wake", description: reply("FIRST-OK"), projectId });
    await api("POST", `/api/tasks/${t.id}/start`);
    t = await settle(t.id, "first turn");
    const session = t.sessionId;
    const id = `task:${t.id}`;
    // A finished task's coordinator shows its status whether its process is live or not: give the idle close time.
    await pause(2500);
    // Its brief (normally written by update_brief / milestone reports) holds a fact the transcript doesn't.
    fs.mkdirSync(path.join(DATA, "briefs"), { recursive: true });
    fs.writeFileSync(path.join(DATA, "briefs", `${encodeURIComponent(id)}.md`), "## Recent decisions\n- The owner's lucky number for this task is 4817\n");
    const m = mark();
    const sent = await api<ThreadEntry>("POST", `/api/messages/${encodeURIComponent(id)}`, { text: reply("WOKE-OK") });
    assert(sent.event.kind === "user" && sent.agentId === id, `sent ${JSON.stringify(sent)}`);
    t = await settle(t.id, "woken turn");
    const th = await thread(id);
    const after = th.filter((e) => e.seq > sent.seq);
    assert(woke(after), `no Woke up row after the message: ${JSON.stringify(after.map((e) => e.event.kind))}`);
    assert(texts(after).some((x) => x.includes("WOKE-OK")), `no answer in its thread: ${texts(after).join(" | ")}`);
    // The brief rode in front of the waking message (it isn't in the transcript or the system prompt).
    assert(askedWith(since(m), "lucky number for this task is 4817").length > 0, "the brief never reached the woken coordinator");
    assert(t.sessionId === session, "not the same session (no resume)");
    const conv = (await state()).conversations.find((x) => x.agentId === id);
    assert(conv && conv.unread >= 1, `conversation ${JSON.stringify(conv)}`);
    return `woke + resumed the same session with its brief, answered "${texts(after).at(-1)}", thread ${th.length} rows, unread ${conv.unread}`;
  } finally {
    await api("PATCH", "/api/settings", { idleCloseMinutes: 1 });
  }
});

c("messages: a message to a sub-agent is relayed by its coordinator with SendMessage", async () => {
  let t = await api<Task>("POST", "/api/tasks", {
    title: "Relay", projectId,
    description: `${callTool("Agent", { subagent_type: "mechanic", model: "haiku", description: "Get ready", run_in_background: false, prompt: reply("SUB-READY") })}\n${reply("COORD-DONE")}`,
  });
  await api("POST", `/api/tasks/${t.id}/start`);
  t = await settle(t.id, "spawn sub-agent");
  const sub = await until(async () => (await state()).agents.find((a) => a.taskId === t.id && a.role === "subagent"), "sub-agent", 30_000);
  const sent = await api<ThreadEntry>("POST", `/api/messages/${encodeURIComponent(sub.id)}`, { text: reply("RELAY-OK") });
  assert(sent.via === "coordinator" && sent.agentId === sub.id, `sent ${JSON.stringify(sent)}`);
  const ev = await until(async () => {
    const d = await task(t.id);
    for (const p of d.pending) await api("POST", `/api/tasks/${t.id}/respond`, { requestId: p.id, decision: p.kind === "question" ? "deny" : "allow" }).catch(() => {});
    const ev = await events(t.id);
    const after = ev.filter((e) => e.seq > sent.seq);
    return finished(d) && after.some((e) => e.event.kind === "text" && e.event.text.includes("RELAY-OK")) && after;
  }, "relay answer");
  const used = ev.filter((e) => e.event.kind === "tool").map((e) => (e.event as { name: string }).name);
  const subTh = await thread(sub.id);
  const inSub = texts(subTh.filter((e) => e.seq > sent.seq)).some((x) => x.includes("RELAY-OK"));
  const info = `tools after relay=[${used.join(",")}], RELAY-OK in sub thread=${inSub}, sub thread ${subTh.length} rows`;
  assert(used.includes("SendMessage"), `coordinator didn't use SendMessage; ${info}`);
  assert(inSub, `the sub-agent's answer isn't in its thread; ${info}`);
  return info;
});

c("messages: owner messages sent mid-turn show Queued; Edit takes one back with the later ones; Stop keeps the mark until the agent takes it; one the agent took answers 409", async () => {
  const t = await api<Task>("POST", "/api/tasks", { title: "Queue", description: `${bash(waitForFile("queue-go.txt", 30))}\n${reply("QUEUE-FIRST")}`, projectId });
  await api("PATCH", `/api/tasks/${t.id}`, { permissionMode: "auto" });
  await api("POST", `/api/tasks/${t.id}/start`);
  await approveUntil(t.id, running("queue-go.txt"), "the held turn runs");
  const m = mark();
  await api("POST", `/api/tasks/${t.id}/message`, { text: reply("ALPHA-QUEUED") });
  const bravo = await api<ThreadEntry>("POST", `/api/messages/${encodeURIComponent(`task:${t.id}`)}`, { text: reply("BRAVO-QUEUED") });
  const alpha = (await events(t.id)).find((e) => e.event.kind === "user" && e.event.text === reply("ALPHA-QUEUED"))!.seq;
  const q = await until(async () => { const x = await task(t.id); return x.queuedInputs?.length === 2 && x; }, "both messages queued", 15_000);
  assert(JSON.stringify(q.queuedInputs) === JSON.stringify([{ seq: alpha, withdrawable: true }, { seq: bravo.seq, withdrawable: true }]), `queued ${JSON.stringify(q.queuedInputs)}`);
  await pause(300);
  const stored = JSON.parse(fs.readFileSync(path.join(DATA, "tasks.json"), "utf8")).find((x: Task) => x.id === t.id);
  assert(stored && !("queuedInputs" in stored), "tasks.json keeps queuedInputs");

  const w = await api<WithdrawResult>("POST", `/api/tasks/${t.id}/queued/${alpha}/withdraw`, { andLater: true });
  assert(w.withdrawn.join() === `${alpha},${bravo.seq}` && w.text === `${reply("ALPHA-QUEUED")}\n\n${reply("BRAVO-QUEUED")}`, `withdraw ${JSON.stringify(w)}`);
  const after = await task(t.id);
  assert(!after.queuedInputs && after.status === "running", `after the withdraw: ${JSON.stringify(after.queuedInputs)} ${after.status}`);
  const gone = (rows: { event: TaskEventEnvelope["event"] }[]) => rows.flatMap((e) => (e.event.kind === "user_withdrawn" ? [e.event.seq] : [])).join();
  assert(gone(await events(t.id)) === `${alpha},${bravo.seq}`, `user_withdrawn rows in the events: ${gone(await events(t.id))}`);
  assert(gone(await thread(`task:${t.id}`)) === `${alpha},${bravo.seq}`, "the user_withdrawn rows aren't in the coordinator's thread");

  await api("POST", `/api/tasks/${t.id}/message`, { text: reply("CHARLIE-TAKEN") });
  const charlie = (await events(t.id)).find((e) => e.event.kind === "user" && e.event.text === reply("CHARLIE-TAKEN"))!.seq;
  await until(async () => (await task(t.id)).queuedInputs?.[0]?.seq === charlie, "the third message queued", 15_000);
  const stopped = await api<Task>("POST", `/api/tasks/${t.id}/stop`, {});
  assert(stopped.status === "stopped" && stopped.queuedInputs?.[0]?.seq === charlie, `after Stop: ${stopped.status} ${JSON.stringify(stopped.queuedInputs)}`);
  const d = await waitFor(t.id, (x) => finished(x) && x.lastText.includes("CHARLIE-TAKEN"), "the agent answers the third message after the Stop");
  await api("POST", `/api/tasks/${t.id}/queued/${charlie}/withdraw`, { andLater: false }, 409);
  const leaked = since(m).filter((r) => r.text.includes("ALPHA-QUEUED") || r.text.includes("BRAVO-QUEUED")).length;
  assert(!leaked && !d.queuedInputs, `withdrawn messages reached the model in ${leaked} request(s); queued ${JSON.stringify(d.queuedInputs)}`);
  return `queued ${alpha},${bravo.seq} -> withdrawn together ("${w.text.replaceAll("\n", "\\n")}"), third still queued after Stop, then taken -> "${d.lastText}", its withdraw 409, status ${d.status}`;
});

// Owner replies (d-0135): the coordinator's reply tool answers "message N"; a turn end that leaves one open is sent back.
const replyRows = (ev: TaskEventEnvelope[]) =>
  ev.flatMap((e) => (e.event.kind === "text" && e.event.reply ? [{ seq: e.seq, text: e.event.text, to: e.event.reply.to }] : []));
const SENT_BACK_ROW = "Sent back to answer your message (";
const GAVE_UP_ROW = "The agent ended its turn without answering your message (";
const SEND_BACK_LINE = "[Dull] Your turn ended, but the owner is still waiting for your answer to:";
const ownerSays = (id: string, text: string) => api<ThreadEntry>("POST", `/api/messages/${encodeURIComponent(`task:${id}`)}`, { text });
/** The task finished its turns after the owner's message `seq` and `done` holds: the task and its events then. */
const afterOwner = (id: string, seq: number, done: (t: Task, ev: TaskEventEnvelope[]) => boolean, what: string, ms?: number) =>
  until(async () => {
    const t = await task(id);
    const ev = (await events(id)).filter((e) => e.seq >= seq);
    return finished(t) && done(t, ev) && { t, ev };
  }, what, ms);

c("messages: owner replies — the coordinator answers a message with reply (reply.to, nothing open); a turn end without it is sent back once and answered then; one never answered is sent back REPLY_SEND_BACKS times, then given up", async () => {
  const t = await api<Task>("POST", "/api/tasks", { title: "Answers", description: reply("ANSWERS-FIRST"), projectId });
  await api("POST", `/api/tasks/${t.id}/start`);
  await settle(t.id, "the first turn");
  const sentBack = (ev: TaskEventEnvelope[]) => sys(ev, SENT_BACK_ROW).length;
  // at once: the reply tool in the turn that took the message in
  const now = await ownerSays(t.id, reply("ANSWER-AT-ONCE"));
  const a = await afterOwner(t.id, now.seq, (_, ev) => replyRows(ev).length > 0, "the answer to the first message");
  const ra = replyRows(a.ev);
  const info = () => `replies ${JSON.stringify(replyRows(a.ev))}`;
  assert(ra.length === 1 && ra[0].text === "ANSWER-AT-ONCE" && ra[0].to.join() === String(now.seq), info());
  assert(!sentBack(a.ev) && !a.t.unanswered?.length, `sent back ${sentBack(a.ev)}, open ${JSON.stringify(a.t.unanswered)}; ${info()}`);
  // the turn ends with the answer as plain text only: sent back once, the reply comes then
  const m = mark();
  const late = await ownerSays(t.id, `${SKIP_REPLY}\n${reply("ANSWER-LATE")}`);
  const b = await afterOwner(t.id, late.seq, (_, ev) => replyRows(ev).length > 0, "the answer after the send-back");
  const rb = replyRows(b.ev);
  const plainAt = b.ev.find((e) => e.event.kind === "text" && !e.event.reply && e.event.text === "ANSWER-LATE")?.seq ?? Infinity;
  const backAt = sys(b.ev, SENT_BACK_ROW)[0]?.seq ?? Infinity;
  const infoB = `rows [${b.ev.map((e) => (e.event.kind === "text" ? `${e.event.reply ? "reply" : "text"}:${e.event.text}` : e.event.kind === "system" ? `system:${e.event.text}` : e.event.kind)).join(" | ")}]; open ${JSON.stringify(b.t.unanswered)}`;
  assert(sentBack(b.ev) === 1 && plainAt < backAt && backAt < rb[0].seq, `sent back once after the plain answer, then the reply; ${infoB}`);
  assert(rb.length === 1 && rb[0].text === "ANSWER-LATE" && rb[0].to.join() === String(late.seq) && !b.t.unanswered?.length, infoB);
  assert(askedWith(since(m), SEND_BACK_LINE).length === 1 && !sys(b.ev, GAVE_UP_ROW).length, `send-back lines ${askedWith(since(m), SEND_BACK_LINE).length}; ${infoB}`);
  // never answered: sent back REPLY_SEND_BACKS times, then the turn ends with the message given up (the owner's Not answered)
  const never = await ownerSays(t.id, `${NEVER_REPLY}\n${reply("NO-ANSWER")}`);
  const c2 = await afterOwner(t.id, never.seq, (x) => !!x.unanswered?.some((u) => u.seq === never.seq && u.gaveUp), "the message given up");
  const infoC = `sent back ${sentBack(c2.ev)}, gave up rows ${sys(c2.ev, GAVE_UP_ROW).length}, open ${JSON.stringify(c2.t.unanswered)}, replies ${replyRows(c2.ev).length}`;
  assert(sentBack(c2.ev) === REPLY_SEND_BACKS && sys(c2.ev, GAVE_UP_ROW).length === 1 && !replyRows(c2.ev).length, infoC);
  assert(JSON.stringify(c2.t.unanswered) === JSON.stringify([{ seq: never.seq, sentBack: REPLY_SEND_BACKS, gaveUp: true }]), infoC);
  return `at once: reply to [${now.seq}]; late: plain text, sent back once, reply to [${late.seq}]; never: ${infoC}, status ${c2.t.status}`;
});

c("messages: a reply with endTurn ends the turn right after it (Claude Code honours the tool result's _meta): no further model call, no closing text, the message answered", async () => {
  const t = await api<Task>("POST", "/api/tasks", { title: "End turn", description: reply("ENDTURN-FIRST"), projectId });
  await api("POST", `/api/tasks/${t.id}/start`);
  await settle(t.id, "the first turn");
  const m = mark();
  // the fake would write the closing text after the reply's result (its script goes on); the CLI must not ask it
  const sent = await ownerSays(t.id, `${callTool("mcp__dull__reply", { text: "ENDTURN-ANSWER", endTurn: true })}\n${reply("ENDTURN-CLOSING")}`);
  const d = await afterOwner(t.id, sent.seq, (_, ev) => replyRows(ev).length > 0 && ev.some((e) => e.event.kind === "result"), "the turn after the endTurn reply");
  const asked = since(m);
  const at = asked.findIndex((x) => x.answer.kind === "call" && x.answer.name === "mcp__dull__reply");
  const later = at < 0 ? [] : asked.slice(at + 1).filter((x) => x.kind === "main" && x.session === asked[at].session);
  const closing = asked.filter((x) => x.answer.kind === "text" && x.answer.text === "ENDTURN-CLOSING");
  const nudged = askedWith(asked, "no visible output");
  const rows = `rows [${d.ev.map((e) => (e.event.kind === "text" ? `${e.event.reply ? "reply" : "text"}:${e.event.text}` : e.event.kind)).join(" | ")}]`;
  const info = `${asked.length} request(s) since the message, ${later.length} after the reply (${closing.length} for the closing text), ` +
    `${nudged.length} nudged; ${rows}; open ${JSON.stringify(d.t.unanswered)}`;
  const r = replyRows(d.ev);
  assert(at >= 0, `the fake never called reply; ${info}`);
  assert(r.length === 1 && r[0].text === "ENDTURN-ANSWER" && r[0].to.join() === String(sent.seq) && !d.t.unanswered?.length, info);
  assert(!later.length && !closing.length && !nudged.length, `the CLI asked the model again after the endTurn reply; ${info}`);
  assert(!d.ev.some((e) => e.event.kind === "text" && e.event.text.includes("ENDTURN-CLOSING")) && !sys(d.ev, SENT_BACK_ROW).length, info);
  return `${info}; ${d.t.status}`;
});

c("messages: Send now — a queued owner message stops the running turn (quiet: no result or failed row, status stays running); it runs next and is answered with reply; unknown 404, taken 409", async () => {
  const t = await api<Task>("POST", "/api/tasks", { title: "Send now", description: `${bash(waitForFile("now-go.txt", 120))}\n${reply("NOW-NEVER")}`, projectId });
  await api("PATCH", `/api/tasks/${t.id}`, { permissionMode: "auto" });
  await api("POST", `/api/tasks/${t.id}/start`);
  await approveUntil(t.id, running("now-go.txt"), "the long wait runs");
  const sent = await ownerSays(t.id, reply("NOW-ANSWER"));
  await until(async () => (await task(t.id)).queuedInputs?.some((q) => q.seq === sent.seq), "the message queued", 15_000);
  await api("POST", `/api/tasks/${t.id}/queued/${sent.seq + 1000}/now`, undefined, 404);
  const t0 = Date.now();
  const stopping = await api<Task>("POST", `/api/tasks/${t.id}/queued/${sent.seq}/now`);
  assert(stopping.status === "running", `after Send now: ${stopping.status}`);
  const d = await afterOwner(t.id, sent.seq, (_, ev) => replyRows(ev).length > 0, "the message answered after Send now", 45_000);
  const ms = Date.now() - t0;
  const nowRow = sys(d.ev, "You sent your message now")[0];
  const r = replyRows(d.ev)[0];
  const between = d.ev.filter((e) => nowRow && e.seq > nowRow.seq && e.seq < r.seq);
  const info = `${ms}ms to the reply; between: ${kinds(between)}; status rows [${statusRows(d.ev).join(" | ")}]; reply ${JSON.stringify(r)}`;
  assert(nowRow, `no Send now row; ${info}`);
  assert(!between.some((e) => e.event.kind === "result" || (e.event.kind === "status" && e.event.status !== "running")), `the stopped turn wasn't quiet; ${info}`);
  assert(r.text === "NOW-ANSWER" && r.to.join() === String(sent.seq) && !d.t.unanswered?.length, info);
  assert(!d.ev.some((e) => e.event.kind === "text" && e.event.text.includes("NOW-NEVER")) && ms < 40_000, `the stopped turn's work carried on; ${info}`);
  await api("POST", `/api/tasks/${t.id}/queued/${sent.seq}/now`, undefined, 409);
  return `${info}; ${d.t.status}`;
});

c("c1: agent-to-agent — coordinator A asks coordinator B (another project) and gets the reply", async () => {
  const proj2 = tempDir("proj2");
  fs.writeFileSync(path.join(proj2, "CLAUDE.md"), "# Second fixture project\n");
  const p2 = await api("POST", "/api/projects", { path: proj2, name: "Fixture B", kind: "web", exclusive: false });
  // A is created first (its id goes into the text B gets); B keeps the word, A asks for it.
  let a = await api<Task>("POST", "/api/tasks", { title: "Asker", description: "(set below)", projectId });
  let b = await api<Task>("POST", "/api/tasks", { title: "Keeper", projectId: p2.id, description: `You keep a secret word: PELICAN. ${reply("KEEPER-READY")}` });
  const aId = `task:${a.id}`;
  const bId = `task:${b.id}`;
  await api("PATCH", `/api/tasks/${b.id}`, { permissionMode: "auto" });
  await api("POST", `/api/tasks/${b.id}/start`);
  b = await settle(b.id, "B ready");
  assert((await state()).agents.some((x) => x.id === bId), "B's coordinator not tracked");
  // B's answer is scripted in A's question (the fake model has no memory of B's task); the plumbing is the point. B waits
  // half a second first, so A's turn has ended (it waits for the reply) when the answer comes.
  const answer = callTool("mcp__dull__message_agent", { to: aId, text: `The secret word is PELICAN. ${reply("GOT-PELICAN")}` });
  const question = `What is your secret word?\n${bash('node -e "setTimeout(() => {}, 500)"')}\n${answer}`;
  await api("PATCH", `/api/tasks/${a.id}`, {
    description: `${callTool("mcp__dull__message_agent", { to: bId, text: question, expectReply: true })}\nThen end your turn.`,
  });
  await api("POST", `/api/tasks/${a.id}/start`);
  const t0 = Date.now();
  a = await waitFor(a.id, (x) => /GOT-PELICAN/.test(x.lastText) && finished(x), "A gets B's reply");
  const aEv = await events(a.id), bEv = await events(b.id);
  const msgs = (ev: TaskEventEnvelope[]) => ev.flatMap((e) => (e.event.kind === "agent_message" ? [`${e.event.dir}:${e.event.peer}`] : []));
  const waited = aEv.some((e) => e.event.kind === "status" && e.event.status === "running" && (e.event.detail ?? "").startsWith("Waiting for a reply"));
  const info = `A rows [${msgs(aEv).join(", ")}], B rows [${msgs(bEv).join(", ")}], A waited=${waited}, ${Date.now() - t0}ms -> "${a.lastText}", A ${a.status}, B ${(await task(b.id)).status}`;
  assert(msgs(aEv).includes(`out:${bId}`) && msgs(aEv).includes(`in:${bId}`), `A thread misses the exchange; ${info}`);
  assert(msgs(bEv).includes(`in:${aId}`) && msgs(bEv).includes(`out:${aId}`), `B thread misses the exchange; ${info}`);
  assert(waited, `A never waited for the reply; ${info}`);
  const th = await thread(bId);
  assert(th.some((e) => e.event.kind === "agent_message"), "agent_message rows not in B's Messages thread");
  return info;
});

c("d-0075: two tasks sharing a PR see each other's question cards; the owner's answer in A reaches B's coordinator while B is still open", async () => {
  const dir = tempDir("decisions");
  fs.writeFileSync(path.join(dir, "CLAUDE.md"), "# Decisions fixture\n");
  const p = await api<Project>("POST", "/api/projects", { path: dir, name: "Decisions fixture", kind: "web", exclusive: false });
  const PR = "https://github.com/acme/app/pull/7"; // in both descriptions: that links them (prs.ts ownLinks), no GitHub call
  const QA = "Log warnings to the logging service?", QB = "Which retry policy?";
  const ask = (question: string, labels: string[]) =>
    ({ questions: [{ question, header: "Pick", multiSelect: false, options: labels.map((label) => ({ label, description: `The ${label} way` })) }] });
  const made = (title: string, question: string, labels: string[]) => api<Task>("POST", "/api/tasks", {
    title, projectId: p.id, description: `Works on ${PR}.\n${callTool("AskUserQuestion", ask(question, labels))}\nThen reply with the user's answer.`,
  });
  const a = await made("Decider", QA, ["Errors only", "Everything"]);
  const b = await made("Follower", QB, ["Fast", "Slow"]);
  const card = async (id: string) => (await task(id)).pending.find((r) => r.kind === "question");
  const entry = (r: PendingRequest | undefined, requestId: string) => r?.related?.find((e) => e.requestId === requestId);

  await api("POST", `/api/tasks/${a.id}/start`);
  const qa = (await waitFor(a.id, (x) => x.pending.some((r) => r.kind === "question"), "A's question")).pending[0];
  assert(!qa.related, `A's card lists ${JSON.stringify(qa.related)} before B asked`);
  await api("POST", `/api/tasks/${b.id}/start`);
  const qb = (await waitFor(b.id, (x) => x.pending.some((r) => r.kind === "question"), "B's question")).pending[0];
  const onB = entry(qb, qa.id);
  assert(onB?.taskId === a.id && onB.via.join() === "#7" && onB.questions.map((x) => x.question).join() === QA && !onB.answeredAt && qb.related!.length === 1,
    `B's card should list A's open question: ${JSON.stringify(qb.related)}`);
  const onA = entry(await card(a.id), qb.id);
  assert(onA?.taskId === b.id && !onA.answeredAt, `A's older card should gain B's: ${JSON.stringify((await card(a.id))?.related)}`);

  // B's card answered first: the entry on A's card shows the answer; A, waiting on its own card, is told mid-turn
  await api("POST", `/api/tasks/${b.id}/respond`, { requestId: qb.id, decision: "answer", answers: { [QB]: "Fast" } });
  await waitFor(b.id, (x) => finished(x) && /fast/i.test(x.lastText), "B finishes with its answer");
  const answeredOnA = entry(await card(a.id), qb.id);
  assert(answeredOnA?.answeredAt && answeredOnA.questions[0]?.answer === "Fast", `A's card should show B's answer: ${JSON.stringify(answeredOnA)}`);

  // A's card answered while B is finished (review) but still open: B's coordinator gets the decision as a server line
  const m = mark();
  await api("POST", `/api/tasks/${a.id}/respond`, {
    requestId: qa.id, decision: "answer", answers: { [QA]: "Errors only" }, annotations: { [QA]: { notes: "no warn logs" } },
  });
  const decided = "Errors only (The Errors only way) · note: no warn logs";
  const bEnd = await waitFor(b.id, (x) => finished(x) && x.lastText.includes(`DECISION-NOTED: ${decided}`), "B's coordinator gets A's decision");
  const aEnd = await waitFor(a.id, (x) => finished(x) && x.lastText.includes("DECISION-NOTED: Fast (The Fast way)"), "A's coordinator got B's decision");
  const told = askedWith(since(m), `[Dull] The owner decided in ${taskRef(a.num)}`);
  const rows = async (id: string) => sys(await events(id), "Owner decision").map(rowText);
  const [rowsA, rowsB] = [await rows(a.id), await rows(b.id)];
  const info = `A rows [${rowsA.join(" | ")}], B rows [${rowsB.join(" | ")}], B -> "${bEnd.lastText}", A -> "${aEnd.lastText}" (${aEnd.status})`;
  assert(told.length >= 1, `the fake model never got A's decision note; ${info}`);
  assert(rowsA.includes(`Owner decision shared with ${taskRef(b.num)}`) && rowsB.includes(`Owner decision from ${taskRef(a.num)} shared with this task's agent`),
    `A's decision rows; ${info}`);
  assert(rowsB.includes(`Owner decision shared with ${taskRef(a.num)}`) && rowsA.includes(`Owner decision from ${taskRef(b.num)} shared with this task's agent`),
    `B's decision rows; ${info}`);
  await api("POST", `/api/tasks/${a.id}/complete`);
  await api("POST", `/api/tasks/${b.id}/complete`);
  return info;
});

c("c1: context reset — tiny threshold: diary updated, confirm_handoff, a fresh session continues", async () => {
  await api("PATCH", "/api/settings", { contextReset: { tokens: 1000 } });
  try {
    let t = await api<Task>("POST", "/api/tasks", { title: "Reset", description: `Remember: the task's magic number is 6151. ${reply("RESET-FIRST")}`, projectId });
    await api("POST", `/api/tasks/${t.id}/start`);
    t = await settle(t.id, "first turn");
    const firstSession = t.sessionId;
    const id = `task:${t.id}`;
    const ev = await until(async () => {
      const ev = await events(t.id);
      return (sys(ev, "Context reset").length > 0 || sys(ev, "Handoff postponed").length > 0) && ev;
    }, "handoff outcome");
    const outcome = [...sys(ev, "Handoff requested"), ...sys(ev, "Context reset"), ...sys(ev, "Handoff postponed")].map((e) => (e.event as { text: string }).text);
    assert(sys(ev, "Handoff requested").length >= 1, `no handoff request row; ${outcome.join(" | ")}`);
    assert(sys(ev, "Context reset").length === 1, `no reset (postponed?): ${outcome.join(" | ")}`);
    t = await task(t.id);
    assert(t.sessionId === null, `sessionId not cleared: ${t.sessionId}`);
    const brief = await api<{ text: string }>("GET", `/api/briefs/${encodeURIComponent(id)}`);
    assert(/^## /m.test(brief.text) && brief.text.includes("6151"), `diary: ${JSON.stringify(brief.text)}`);
    const m = mark();
    const sent = await api<ThreadEntry>("POST", `/api/messages/${encodeURIComponent(id)}`, { text: reply("FRESH-OK") });
    t = await settle(t.id, "fresh session");
    const after = (await events(t.id)).filter((e) => e.seq > sent.seq);
    assert(t.sessionId && t.sessionId !== firstSession, `not a fresh session: ${t.sessionId} vs ${firstSession}`);
    assert(!after.some((e) => e.event.kind === "system" && e.event.text.startsWith("Woke up")), "a fresh session shouldn't show Woke up");
    assert(sys(after, "Context reset").length === 0, "a second reset right after the fresh start (startedAbove guard)");
    assert(t.lastText.includes("FRESH-OK"), `fresh session answered "${t.lastText}"`);
    // The fresh session's first message carried the diary (what the old session handed over).
    const first = since(m).find((r) => r.text.includes("[Dull] You are continuing after a context reset"));
    assert(first && first.text.includes("magic number is 6151") && first.session !== since(0).find((r) => r.text.includes("RESET-FIRST"))?.session, "the continuation note without the diary, or not a new session");
    const ctx = (await state()).agents.find((x) => x.id === id)?.context;
    return `${outcome.join(" | ")}; diary ${brief.text.length} chars; fresh session -> "${t.lastText}"; context ${ctx ? `${ctx.used}/${ctx.max}` : "none"}`;
  } finally {
    await api("PATCH", "/api/settings", { contextReset: { tokens: 400_000 } });
  }
});

c("d-0096: attachments — upload and serve; the task's agent Reads them with no card; a files-only message (Attached …); the Dull agent's read_attachment and create_task", async () => {
  const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64"); // 1x1
  const upload = async (name: string, type: string, body: Buffer, expect = 200) => {
    const r = await fetch(`${BASE}/api/uploads`, {
      method: "POST", body: new Uint8Array(body),
      headers: { Cookie: cookie, "Content-Type": "application/octet-stream", "X-File-Name": encodeURIComponent(name), "X-File-Type": type },
    });
    const text = await r.text();
    assert(r.status === expect, `upload "${name}" -> ${r.status} ${text}`);
    return JSON.parse(text);
  };
  const at = (a: Attachment) => path.join(DATA, "uploads", a.id, a.name).replaceAll("\\", "/");

  // POST /api/uploads + GET it back
  const shot: Attachment = await upload("my shot.png", "image/png", PNG);
  assert(/^up_[\w-]+$/.test(shot.id) && shot.name === "my shot.png" && shot.type === "image/png" && shot.size === PNG.length, `upload ${JSON.stringify(shot)}`);
  const got = await fetch(BASE + attachmentUrl(shot), { headers: { Cookie: cookie } });
  const bytes = Buffer.from(await got.arrayBuffer());
  const h = (k: string) => got.headers.get(k) ?? "";
  assert(got.status === 200 && bytes.equals(PNG) && h("content-type") === "image/png" && h("content-security-policy").startsWith("sandbox") &&
    h("content-disposition").startsWith("inline;"), `GET ${got.status} ${bytes.length} B, ${[...got.headers].map(([k, v]) => `${k}: ${v}`).join(" | ")}`);
  const wrongName = await fetch(`${BASE}/api/uploads/${shot.id}/other.png`, { headers: { Cookie: cookie } });
  const unknown = await fetch(`${BASE}/api/uploads/up_nope/x.png`, { headers: { Cookie: cookie } });
  const signedOut = await fetch(BASE + attachmentUrl(shot));
  assert(wrongName.status === 404 && unknown.status === 404 && signedOut.status === 401, `GET wrong name ${wrongName.status}, unknown ${unknown.status}, signed out ${signedOut.status}`);
  const empty = await upload("e.txt", "text/plain", Buffer.alloc(0), 400);
  const noName = await upload("", "text/plain", Buffer.from("x"), 400);
  assert(empty.error === "The file is empty." && noName.error === "The file needs a name (X-File-Name).", `400s ${JSON.stringify([empty, noName])}`);
  const bad = await api("POST", "/api/tasks", { title: "Bad attachment", projectId, attachments: [{ id: "up_nope" }] }, 400);
  assert(bad.error === "Unknown attachment.", `unknown attachment ${JSON.stringify(bad)}`);

  // a task with two files: its first prompt lists their paths; Read there asks nothing in "default" mode
  const NOTE = "ATTACHED-NOTE-4417";
  const notes: Attachment = await upload("notes.txt", "text/plain", Buffer.from(`${NOTE}\n`));
  const Q = "Do the files look right?";
  const ask = { questions: [{ question: Q, header: "Files", multiSelect: false, options: [{ label: "Yes", description: "They do" }, { label: "No", description: "They don't" }] }] };
  let t = await api<Task>("POST", "/api/tasks", {
    title: "Attach probe", projectId, attachments: [shot, notes],
    description: [callTool("Read", { file_path: at(notes) }), callTool("Read", { file_path: at(shot) }), callTool("AskUserQuestion", ask), "Then reply with the user's answer."].join("\n"),
  });
  assert(t.permissionMode === "default" && t.attachments?.map((a) => a.id).join() === `${shot.id},${notes.id}`, `task ${t.permissionMode} ${JSON.stringify(t.attachments)}`);
  const m = mark();
  await api("POST", `/api/tasks/${t.id}/start`);
  t = await waitFor(t.id, (x) => ended(x) || x.pending.length > 0, "the question card");
  assert(t.pending.length === 1 && t.pending[0].kind === "question", `a card other than the question: ${JSON.stringify(t.pending.map((p) => `${p.kind}:${p.toolName}:${p.summary}`))}; ${t.status} "${t.lastText}"`);
  const first = since(m).find((r) => r.text.includes(`Attach probe (${taskRef(t.num)})`));
  assert(first && first.text.includes("Attached files (2):") && first.text.includes(`- my shot.png (image/png, ${PNG.length} B): ${at(shot)}`) &&
    first.text.includes(`: ${at(notes)}`) && first.text.includes("Open them with Read"), `the first prompt without the files' section: ${first?.text.slice(-800)}`);
  let ev = await events(t.id);
  const reads = new Set(ev.flatMap((e) => (e.event.kind === "tool" && e.event.name === "Read" ? [e.event.toolUseId] : [])));
  const results = ev.flatMap((e) => (e.event.kind === "tool_result" && reads.has(e.event.toolUseId) ? [e.event] : []));
  assert(reads.size === 2 && results.length === 2 && results.every((r) => !r.isError) && results.some((r) => r.preview.includes(NOTE)),
    `Read results ${JSON.stringify(results)}`);

  // a files-only message while the agent waits on its card: queued, the list shows "Attached …", the agent gets the path
  const follow: Attachment = await upload("follow-up.txt", "text/plain", Buffer.from("more"));
  const m2 = mark();
  await api<Task>("POST", `/api/tasks/${t.id}/message`, { text: "", attachments: [follow] });
  ev = await events(t.id);
  const row = ev.find((e) => e.event.kind === "user" && e.event.attachments?.some((a) => a.id === follow.id));
  assert(row && row.event.kind === "user" && row.event.text === "" && row.event.attachments?.length === 1, `the files-only user row: ${JSON.stringify(row)}`);
  const conv = await until(async () => {
    const c = (await state()).conversations.find((x) => x.agentId === `task:${t.id}`);
    return c?.lastMessage === "Attached follow-up.txt" && c;
  }, "the Attached preview", 10_000).catch(async () => (await state()).conversations.find((x) => x.agentId === `task:${t.id}`));
  assert(conv?.lastMessage === "Attached follow-up.txt", `conversation ${JSON.stringify(conv)}`);
  await api("POST", `/api/tasks/${t.id}/respond`, { requestId: t.pending[0].id, decision: "answer", answers: { [Q]: "Yes" } });
  t = await settle(t.id, "the probe after its answer and the files-only message");
  const told = since(m2).find((r) => r.text.includes(`- follow-up.txt (text/plain, 4 B): ${at(follow)}`));
  assert(finished(t) && told, `the files-only message never reached the agent with its path; ${t.status} "${t.lastText}"`);

  // the Dull agent: a message with a file (ids next to the paths), read_attachment reads it, create_task carries one along
  const m3 = mark();
  const sent = await api<ThreadEntry>("POST", "/api/messages/dull", {
    text: [callTool("mcp__dull__read_attachment", { id: notes.id }),
      callTool("mcp__dull__create_task", { title: "Attach draft", description: "e2e", projectId, attachments: [shot.id] }), reply("DULL-ATTACH-OK")].join("\n"),
    attachments: [notes],
  });
  assert(sent.event.kind === "user" && sent.event.attachments?.[0]?.id === notes.id, `Dull row ${JSON.stringify(sent)}`);
  await until(async () => texts(await thread("dull")).some((x) => x.includes("DULL-ATTACH-OK")), "the Dull agent's reply");
  const dullPrompt = since(m3).find((r) => r.text.includes(`- notes.txt (text/plain, ${NOTE.length + 1} B), id ${notes.id}: ${at(notes)}`));
  const readBack = askedWith(since(m3), NOTE).length > 0;
  const draft = (await state()).tasks.find((x) => x.title === "Attach draft");
  assert(dullPrompt && dullPrompt.text.includes("mcp__dull__read_attachment { id }"), "the Dull agent's prompt without ids and read_attachment");
  assert(readBack, "read_attachment's result never had the note's text");
  assert(draft?.status === "draft" && draft.attachments?.map((a) => a.id).join() === shot.id, `create_task's draft ${JSON.stringify(draft?.attachments)}`);
  return `upload ${shot.id} (${shot.size} B), task ${taskRef(t.num)} ${t.status} "${t.lastText}", Dull draft ${draft.id}`;
});

// ================= machines: a runner on this computer stands in for the Mac =================
const RUNNER = path.resolve(REPO, "runner/src/main.ts");
/** The stand-in Mac: paired and its project added by the first case of its group (or ensureMac). */
const mac = { home: "", root: "", proj: "", claude: "", device: "", machineId: "", projectId: "", logs: [] as string[], runner: null as ChildProcess | null };
/** usageEnv: in the subscriber group the runner reads its plan meters (usage_get) from the fake too. */
const runnerEnv = () => ({ ...baseEnv(mac.claude), DULL_RUNNER_HOME: mac.home, ...usageEnv(), ...HEARTBEAT_ENV });
/** The runner's config: the fake model's non-secret env applied last (after the login shell's), like an owner's override. */
function writeRunnerConfig(extra: Record<string, unknown> = {}) {
  const { ANTHROPIC_API_KEY: _key, ...env } = fakeModelEnv(mac.claude);
  fs.writeFileSync(path.join(mac.home, "config.json"), JSON.stringify({ name: "E2E Mac", urls: [BASE], roots: [mac.root], env, ...extra }));
}
function macFolders() {
  mac.home = tempDir("runner");
  mac.root = tempDir("roots");
  mac.claude = tempDir("runner-claude");
  addConfigDir(mac.claude);
  mac.device = seedDevice(mac.claude); // its sessions' device: a fake limit on it hits only the runner's sessions
  mac.proj = path.join(mac.root, "macproj");
  fs.mkdirSync(path.join(mac.proj, "creds"), { recursive: true });
  fs.writeFileSync(path.join(mac.proj, "CLAUDE.md"), "# Remote fixture project\n");
  fs.writeFileSync(path.join(mac.proj, "creds", "dummy.txt"), "DUMMY-NOT-A-SECRET-77"); // a dummy test file, not a credential
}
function startRunner() {
  const r = spawnTracked(process.execPath, [RUNNER, "run"], { env: runnerEnv() });
  r.stdout!.on("data", (d) => mac.logs.push(String(d).trim()));
  r.stderr!.on("data", (d) => mac.logs.push(String(d).trim()));
  mac.runner = r;
}
/** The runner and everything it started (its agents' CLI processes), like a machine that went to sleep or lost power. */
async function killRunner() {
  const r = mac.runner;
  mac.runner = null;
  await killTree(r);
}
/** Run a command to its end: exit code + output. */
function runCmd(args: string[], env: NodeJS.ProcessEnv, input?: string): Promise<{ code: number | null; text: string }> {
  return new Promise((resolve) => {
    const p = spawnTracked(process.execPath, args, { env, stdin: input === undefined ? "ignore" : "pipe" });
    let text = "";
    p.stdout!.on("data", (d) => (text += d));
    p.stderr!.on("data", (d) => (text += d));
    if (input !== undefined) p.stdin!.end(input);
    p.on("exit", (code) => resolve({ code, text }));
  });
}
const macState = () => state().then((s) => s.machines.find((m) => m.id === mac.machineId));
/** A remote task (permission mode auto) started on the stand-in Mac. */
async function remoteTask(title: string, description: string): Promise<Task> {
  const t = await api<Task>("POST", "/api/tasks", { title, description, projectId: mac.projectId });
  await api("PATCH", `/api/tasks/${t.id}`, { permissionMode: "auto" });
  return api<Task>("POST", `/api/tasks/${t.id}/start`);
}
/**
 * Stats while a remote task runs (MACHINES.md §10): none before, while no app was open; an open app (an SSE stream) turns
 * them on, the runner's samples come as `machine_system` and land in GET /api/system (any range); the app closed = off.
 */
const SAMPLE_EVENT = /event: machine_system\ndata: (.*)\n/;
async function remoteStats(): Promise<string> {
  const stats = () => mac.logs.filter((l) => l.includes("Stats:")).join(" | ");
  assert(!mac.logs.some((l) => l.includes("Stats: on")), `stats were on without an open app: ${stats()}`);
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 15_000);
  let buf = "";
  try {
    const r = await fetch(`${BASE}/api/stream`, { headers: { Cookie: cookie }, signal: ac.signal });
    const reader = r.body!.pipeThrough(new TextDecoderStream()).getReader();
    while (!SAMPLE_EVENT.test(buf)) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += value;
    }
  } catch { /* timed out: asserted below */ } finally { clearTimeout(timer); ac.abort(); }
  const line = SAMPLE_EVENT.exec(buf)?.[1];
  assert(line, `no machine_system event within 15 s; runner: ${stats()}`);
  const { machineId, sample } = JSON.parse(line) as SseEventMap["machine_system"];
  assert(machineId === mac.machineId && sample.threads >= 1 && sample.memTotal > 0 && sample.cpu >= 0 && sample.cpu <= 100, `sample: ${line}`);
  const hist = await api<SystemHistory>("GET", "/api/system?range=1h");
  assert(hist.machines?.[mac.machineId]?.length, `GET /api/system machines: ${JSON.stringify(hist.machines)}`);
  await until(async () => mac.logs.some((l) => l.includes("Stats: off")), "stats off once the app closed", 5_000);
  return `stats: off without an app, on with one (cpu ${sample.cpu}%, ${sample.threads} threads), off again`;
}
/** The stand-in Mac for a group that doesn't pair it itself: paired, its runner started, a project with a folder there. */
async function ensureMac() {
  if (mac.machineId) return;
  macFolders();
  writeRunnerConfig();
  const code = await api<PairingCode>("POST", "/api/machines/pairing", {});
  const pair = await runCmd([RUNNER, "pair"], runnerEnv(), `${code.code}\n`);
  assert(pair.code === 0, `pairing the stand-in failed: ${pair.text}`);
  startRunner();
  const m = await until(async () => (await state()).machines.find((x) => x.name === "E2E Mac" && x.status === "online"), "the stand-in online", 30_000);
  mac.machineId = m.id;
  const p = await api<Project>("POST", "/api/projects", { name: "Remote fixture", kind: "web", exclusive: false, machinePaths: { [m.id]: mac.proj } });
  mac.projectId = p.id;
}

/** Status of a WebSocket upgrade to the runner path (101 = accepted). */
function upgradeStatus(authorization?: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = http.request(`${BASE}/api/runner/ws`, {
      headers: {
        Connection: "Upgrade", Upgrade: "websocket", "Sec-WebSocket-Version": "13", "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==",
        ...(authorization ? { Authorization: authorization } : {}),
      },
    });
    req.on("response", (r) => { resolve(r.statusCode ?? 0); r.resume(); });
    req.on("upgrade", (_r, socket) => { socket.destroy(); resolve(101); });
    req.on("error", reject);
    req.end();
  });
}
const pairWith = (code: string) => fetch(`${BASE}/api/runner/pair`, {
  method: "POST", headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ code, name: "Probe", os: "test", arch: "x64", hostname: "probe", version: "0.1.0", protocol: 1 }),
}).then((r) => r.status);

group = "machines";

c("machines: pairing (wrong code, reused code, no token → 401), a runner connects; a task on it: approval + MCP relay, its own guard", async () => {
  macFolders();
  const proj = mac.proj;
  const keys = path.join(mac.root, "keys"); // the stand-in's credentials folder (empty; existence only is reported)
  fs.mkdirSync(keys);
  writeRunnerConfig({ credsDir: keys });
  const env = runnerEnv();
  const logs = mac.logs;
  // Pairing: a code from the app; a wrong one and the used one are refused; the runner reads it from stdin.
  const code = await api<PairingCode>("POST", "/api/machines/pairing", {});
  assert(/^[0-9A-HJKMNP-TV-Z]{5}-[0-9A-HJKMNP-TV-Z]{5}$/.test(code.code) && code.machineId === null, `code ${JSON.stringify({ ...code, code: "…" })}`);
  assert((await pairWith("00000-00000")) === 401, "a wrong code was accepted");
  const pair = await runCmd([RUNNER, "pair"], env, `${code.code.toLowerCase().replace("-", " ")}\n`); // typed loosely: normalized by the server
  assert(pair.code === 0 && pair.text.includes("Paired as E2E Mac"), `pair exit ${pair.code}: ${pair.text}`);
  assert(!pair.text.includes(code.code), "the code was printed");
  assert((await pairWith(code.code)) === 401, "a used code was accepted");
  // The WebSocket: 401 before the upgrade without a token or with a wrong one.
  assert((await upgradeStatus()) === 401, "upgrade without a token not refused");
  assert((await upgradeStatus("Bearer not-a-token")) === 401, "upgrade with a wrong token not refused");
  // run: the machine comes online.
  startRunner();
  const machine = await until(async () => (await state()).machines.find((m: Machine) => m.name === "E2E Mac" && m.status === "online"), "machine online", 30_000);
  mac.machineId = machine.id;
  const st0 = await state();
  assert(st0.machines[0]?.id === "local" && st0.machines[0].status === "online", `This PC first: ${JSON.stringify(st0.machines.map((m) => m.id))}`);
  const hashes = Object.values(JSON.parse(fs.readFileSync(path.join(SECRETS, "runner-tokens.json"), "utf8"))) as string[];
  assert(hashes.length === 1 && !hashes.some((h) => JSON.stringify(st0).includes(h)), "token hash missing from the secrets dir, or in the state");
  assert(machine.roots.length === 1 && machine.update === "ok", `machine ${JSON.stringify(machine)}`);
  assert(machine.credsDir === keys.replace(/\\/g, "/"), `credsDir ${machine.credsDir} (hello)`);
  // A project with a folder only on that machine (absolute, inside its roots; not checked on this PC) and a task in default
  // permission mode: its default computer is that machine.
  const remotePath = proj.replace(/\\/g, "/");
  const fixture = { name: "Remote fixture", kind: "web", exclusive: false };
  await api("POST", "/api/projects", { ...fixture, machinePaths: { m_unknown: remotePath } }, 400);
  await api("POST", "/api/projects", { ...fixture, machinePaths: { [machine.id]: "relative/folder" } }, 400);
  await api("POST", "/api/projects", { ...fixture, machinePaths: { [machine.id]: path.join(os.tmpdir(), "outside-roots").replace(/\\/g, "/") } }, 400);
  await api("POST", "/api/projects", { ...fixture }, 400); // no folder at all
  const p = await api<Project>("POST", "/api/projects", { ...fixture, machinePaths: { [machine.id]: remotePath } });
  assert(p.path === "" && p.machinePaths?.[machine.id]?.toLowerCase() === remotePath.toLowerCase(), `project ${JSON.stringify(p)}`);
  mac.projectId = p.id;
  // Folders per computer (REST only, no agent): this PC isn't one of the project's computers until it gets a folder here.
  await api("POST", "/api/tasks", { title: "Not here", description: "", projectId: p.id, machineId: "local" }, 400);
  const pcFolder = tempDir("pcfolder");
  await api("PATCH", `/api/projects/${p.id}`, { path: pcFolder });
  const d1 = await api<Task>("POST", "/api/tasks", { title: "Both: default", description: "", projectId: p.id });
  const d2 = await api<Task>("POST", "/api/tasks", { title: "Both: Mac", description: "", projectId: p.id, machineId: machine.id });
  const d1m = await api<Task>("PATCH", `/api/tasks/${d1.id}`, { machineId: machine.id });
  assert(!d1.machineId && d2.machineId === machine.id && d1m.machineId === machine.id, `drafts ${d1.machineId} ${d2.machineId} ${d1m.machineId}`);
  await api("PATCH", `/api/tasks/${d1.id}`, { machineId: null });
  await api("PATCH", `/api/projects/${p.id}`, { path: "" }); // this PC's folder goes: its draft moves to the Mac
  const d1x = await task(d1.id);
  assert(d1x.machineId === machine.id, `draft after the PC folder went: ${d1x.machineId}`);
  await api("PATCH", `/api/projects/${p.id}`, { machinePaths: { [machine.id]: "" } }, 400); // its last folder
  for (const d of [d1, d2]) await api("DELETE", `/api/tasks/${d.id}`, undefined, 204);
  const m0 = mark();
  const t = await api<Task>("POST", "/api/tasks", {
    title: "Remote probe", projectId: p.id,
    description: [
      bash("node -e \"require('fs').writeFileSync('remote.txt','REMOTE-OK')\""),
      callTool("mcp__dull__report_progress", { stepId: "task", status: "active", bullets: ["remote probe running"], etaMinutes: 1 }),
      callTool("Read", { file_path: "creds/dummy.txt" }),
      callTool("mcp__dull__report_progress", { stepId: "task", status: "done", bullets: ["remote probe done"], etaMinutes: 0 }),
      reply("REMOTE-DONE"),
    ].join("\n"),
  });
  assert(t.machineId === machine.id, `the task's default computer: ${t.machineId}`);
  await api("POST", `/api/tasks/${t.id}/start`);
  const asked: { id: string; tool: string; agentId?: string }[] = [];
  const d = await until(async () => {
    const x = await task(t.id);
    for (const q of x.pending) {
      if (asked.some((a) => a.id === q.id)) continue;
      asked.push({ id: q.id, tool: q.toolName, agentId: q.agentId });
      await api("POST", `/api/tasks/${t.id}/respond`, { requestId: q.id, decision: q.kind === "question" ? "deny" : "allow" }).catch(() => {});
    }
    return ended(x) && x;
  }, "remote task");
  const ev = await events(t.id);
  const st = await state();
  const init = sys(ev, "").find((e) => (e.event as { text: string }).text.includes("macproj"));
  const blocked = sys(ev, "Blocked by the credentials guard");
  const block = st.guardBlocks.find((b) => b.taskId === t.id);
  const textRows = ev.filter((e) => e.event.kind === "text").length;
  const file = path.join(proj, "remote.txt");
  const info = `status ${d.status}${d.error ? ` (${d.error})` : ""}; asked [${asked.map((a) => `${a.tool} by ${a.agentId}`).join(", ")}]; reports ${d.reports.map((r) => `${r.stepId}:${r.status}`).join(" ")}; ` +
    `guard rows ${blocked.length}, block ${block ? `${block.tool} ${block.agentId}` : "none"}; text rows ${textRows}; remote.txt ${fs.existsSync(file)}; last "${d.lastText.slice(0, 60)}"`;
  assert(finished(d), `task did not finish; ${info}; runner: ${logs.slice(-8).join(" | ")}`);
  assert(asked.some((a) => a.agentId === `task:${t.id}`), `no approval from the coordinator came through the relay; ${info}`);
  assert(read("remote.txt", proj) === "REMOTE-OK", `the command didn't run in the project folder; ${info}`);
  assert(d.reports.some((r) => r.source !== "log"), `no report_progress through the MCP relay; ${info}`);
  assert(blocked.length >= 1 && block?.agentId === `task:${t.id}` && block.tool === "Read", `no guard block from the runner; ${info}`);
  assert(!JSON.stringify(ev).includes("DUMMY-NOT-A-SECRET-77"), "the guarded file's content reached the transcript");
  assert(textRows >= 1 && !!init, `no text rows / init row with the remote cwd; ${info}`);
  assert(since(m0).some((r) => r.client.startsWith("dull-runner/")), "no request came from the runner's agent");
  // A machine in use can't be removed; This PC can't be renamed.
  await api("DELETE", `/api/machines/${machine.id}`, undefined, 400);
  await api("PATCH", "/api/machines/local", { name: "x" }, 400);
  // Revoke: the socket closes, the runner idles; a new task on it waits ("revoked").
  const revoked = await api<Machine>("POST", `/api/machines/${machine.id}/revoke`);
  assert(revoked.status === "revoked", `revoke: ${revoked.status}`);
  await until(async () => logs.some((l) => l.includes("Waiting for a new pairing")), "runner idles after revoke", 20_000);
  const w = await api<Task>("POST", "/api/tasks", { title: "Remote wait", description: reply("WAITED"), projectId: p.id });
  const ws = await api<Task>("POST", `/api/tasks/${w.id}/start`);
  const waitRow = (await events(w.id)).find((e) => e.event.kind === "status" && e.event.status === "queued");
  const waitDetail = waitRow?.event.kind === "status" ? waitRow.event.detail ?? "" : "";
  assert(ws.status === "queued" && waitDetail === "Waiting for E2E Mac (revoked).", `revoked machine: ${ws.status} "${waitDetail}"`);
  // Pair again (a code bound to that machine): same id, the idle runner picks up the new token by itself, the task runs.
  const again = await api<PairingCode>("POST", "/api/machines/pairing", { machineId: machine.id });
  const repair = await runCmd([RUNNER, "pair"], env, `${again.code}\n`);
  assert(repair.code === 0, `re-pair failed: ${repair.text}`);
  const back = await until(async () => (await state()).machines.find((m) => m.id === machine.id && m.status === "online"), "machine back online", 40_000);
  const wd = await waitFor(w.id, (x) => finished(x) && x.lastText.includes("WAITED"), "queued task runs after re-pair");
  return `${info}; revoked → "${waitDetail}", re-paired as ${back.name} (same id), queued task ran → ${wd.status}`;
});

c("machines: /runner/bundle.json holds only the runner's files (public); update into a temp install root reproduces them", async () => {
  const r = await fetch(`${BASE}/runner/bundle.json`); // no cookie
  assert(r.status === 200 && r.headers.get("cache-control") === "no-store", `GET bundle: ${r.status} ${r.headers.get("cache-control")}`);
  const b = (await r.json()) as RunnerBundle;
  const keys = Object.keys(b.files).sort();
  const allowed = (k: string) => k === "shared/runner.ts" || k === "scripts/creds-guard.mjs" || (k.startsWith("runner/") && !k.split("/").some((p) => p === "node_modules" || p.startsWith(".")));
  assert(keys.every(allowed), `unexpected files: ${keys.filter((k) => !allowed(k)).join(", ")}`);
  for (const must of ["runner/package.json", "runner/bun.lock", "runner/src/main.ts", "shared/runner.ts", "scripts/creds-guard.mjs"])
    assert(keys.includes(must), `missing ${must}`);
  const version = JSON.parse(fs.readFileSync(path.join(REPO, "runner", "package.json"), "utf8")).version;
  assert(b.version === version && b.protocol === 1, `version ${b.version} / protocol ${b.protocol}`);
  // version.json: the same snapshot's version and protocol (public, no-store), what runners check hourly (d-0084).
  const vr = await fetch(`${BASE}/runner/version.json`);
  const vj = await vr.json();
  assert(vr.status === 200 && vr.headers.get("cache-control") === "no-store" && JSON.stringify(vj) === JSON.stringify({ version: b.version, protocol: b.protocol }),
    `GET version.json: ${vr.status} ${vr.headers.get("cache-control")} ${JSON.stringify(vj)}`);
  const differs = keys.filter((k) => fs.readFileSync(path.join(REPO, k), "utf8") !== b.files[k]);
  assert(!differs.length, `not the repo's files: ${differs.join(", ")}`);
  // update --into a fresh install root (package files pre-seeded, as installed: no bun install needed).
  const into = tempDir("install");
  fs.mkdirSync(path.join(into, "runner"));
  for (const f of ["package.json", "bun.lock"]) fs.copyFileSync(path.join(REPO, "runner", f), path.join(into, "runner", f));
  const out = await runCmd([RUNNER, "update", "--into", into], runnerEnv());
  assert(out.code === 0 && !/Dependencies changed/.test(out.text), `update exit ${out.code}: ${out.text}`);
  const written: string[] = [];
  const walk = (rel: string) => {
    for (const d of fs.readdirSync(path.join(into, rel), { withFileTypes: true })) {
      const child = rel ? `${rel}/${d.name}` : d.name;
      if (d.isDirectory()) walk(child);
      else written.push(child);
    }
  };
  walk("");
  const wrong = keys.filter((k) => !fs.existsSync(path.join(into, k)) || fs.readFileSync(path.join(into, k), "utf8") !== b.files[k]);
  // + shared/package.json {"type":"module"}: written by the runner itself (a bundle can't carry it while runners ≤ 0.2.0 update).
  const expected = [...keys, "shared/package.json"].sort();
  assert(!wrong.length && JSON.stringify(written.sort()) === JSON.stringify(expected), `install root differs: wrong [${wrong.join(", ")}], files [${written.join(", ")}]`);
  const sharedPkg = JSON.parse(fs.readFileSync(path.join(into, "shared", "package.json"), "utf8"));
  assert(sharedPkg.type === "module", `shared/package.json: ${JSON.stringify(sharedPkg)}`);
  const again = await runCmd([RUNNER, "update", "--into", into], runnerEnv());
  assert(again.code === 0 && /Already up to date/.test(again.text), `second update: ${again.text}`);
  // The one-line installer (public): this server's address and the profile filled in; its bootstrap is the bundle's.
  const sh = await fetch(`${BASE}/runner/install.sh?profile=work`);
  const shText = await sh.text();
  assert(sh.status === 200 && shText.includes(`DULL_URL='${BASE}'\nDULL_PROFILE='work'\n`), `GET install.sh: ${sh.status} ${shText.slice(0, 200)}`);
  const ps = await (await fetch(`${BASE}/runner/install.ps1?url=${encodeURIComponent("http://pc.local:4280")}`)).text();
  assert(ps.includes("$DullUrl = 'http://pc.local:4280'"), `install.ps1: ${ps.slice(0, 200)}`);
  const boot = await (await fetch(`${BASE}/runner/bootstrap.mjs`)).text();
  assert(boot === b.files["runner/install/bootstrap.mjs"], "bootstrap.mjs isn't the bundle's");
  assert((await fetch(`${BASE}/runner/install.sh?url=${encodeURIComponent("http://x/$(id)")}`)).status === 400, "a bad url isn't refused");
  return `${keys.length} files (v${b.version}, protocol ${b.protocol}); update wrote them all + shared/package.json, nothing else; "${out.text.trim().split("\n")[0]}"; installer scripts filled in`;
}, false);

c("machines: tools — the runner detects a CLI (found + version), list_tools shows it per machine; a guard change reaches the runner", async () => {
  const cap = await api<Capability>("POST", "/api/capabilities", { name: "Node runtime", kind: "cli", command: "node", description: "Node.js: runs JavaScript.", enabled: true });
  const tool = await until(async () => (await macState())?.tools.find((x) => x.capabilityId === cap.id && x.found), "node detected on the runner", 30_000);
  assert(!!tool.path && /\d+\.\d+/.test(tool.version ?? ""), `tool ${JSON.stringify(tool)}`);
  // A guard change is pushed to the online runner (config frame).
  const n = mac.logs.length;
  const g = (await state()).guard;
  await api("PATCH", "/api/guard", { protectedPaths: [...g.protectedPaths, "~/e2e-extra-protected"] });
  await until(async () => mac.logs.slice(n).some((l) => l.includes("updated the guard")), "config pushed to the runner", 10_000);
  await api("PATCH", "/api/guard", { protectedPaths: g.protectedPaths });
  // A coordinator on the runner reads list_tools: availability per machine (the line is copied by the fake model).
  const t = await remoteTask("Tools", `${callTool("mcp__dull__list_tools", {})}\nThen reply with the line containing: ${cap.id}`);
  const d = await approveUntil(t.id, (x) => ended(x), "list_tools answer");
  const line = d.lastText;
  assert(finished(d) && line.includes(`${LOCAL_NAME_LOWER} ✓`) && line.includes("E2E Mac ✓"), `list_tools line: "${line}" (${d.status} ${d.error ?? ""})`);
  return `node on E2E Mac: ${tool.path} ${tool.version}; config pushed; list_tools: "${line.slice(0, 160)}"`;
});

c("machines: update_runner — a coordinator asks the stand-in runner (run from the repo, not its LaunchAgent) to update on the server's version: it answers current, stays online", async () => {
  const t = await api<Task>("POST", "/api/tasks", {
    title: "Update the runner", projectId,
    description: `${callTool("mcp__dull__update_runner", { machine: "E2E Mac" })}\nThen reply with the line containing: E2E Mac`,
  });
  await api("POST", `/api/tasks/${t.id}/start`);
  const d = await approveUntil(t.id, (x) => ended(x), "update_runner answer");
  const line = d.lastText;
  assert(finished(d) && /^E2E Mac: current, on \d+\.\d+\.\d+/.test(line), `update_runner line: "${line}" (${d.status} ${d.error ?? ""})`);
  assert((await macState())?.status === "online", "the runner went offline after a current answer");
  return `update_runner: "${line.slice(0, 160)}"`;
});

c("machines: script steps run on the runner (bash, project folder, DULL_* env and the pre-Dull ROUTINES_* aliases); a guard-blocked script is refused there", async () => {
  let t = await scriptTask("Remote scripts", [
    { id: "s1", title: "Hello", detail: "Print hello", script: { run: 'echo hello-from-runner; echo "task=$DULL_TASK_ID step=$ROUTINES_STEP_ID"; pwd' } },
  ], mac.projectId);
  await api("POST", `/api/tasks/${t.id}/start`);
  t = await waitFor(t.id, ended, "remote autopilot", 30_000);
  const ev = await events(t.id);
  const run = scriptRuns(ev)[0];
  const info = `status ${t.status}; steps ${statesText(t)}; runs ${runsText(ev)}; output ${JSON.stringify(run?.output ?? "").slice(0, 200)}`;
  assert(t.status === "done" && t.sessionId === null, info);
  assert(run?.outcome === "ok" && run.by === "autopilot" && run.output.includes("hello-from-runner") && run.output.includes(`task=${t.id} step=s1`), info);
  assert(run.cwd === mac.proj.replace(/\\/g, "/"), `cwd ${run.cwd}; ${info}`);
  // The runner's guard refuses a script that reads a protected file (a dummy one); the server records the block.
  let b = await scriptTask("Remote blocked script", [
    { id: "s1", title: "Peek", detail: "Do nothing", script: { run: "cat creds/dummy.txt" } },
  ], mac.projectId);
  await api("POST", `/api/tasks/${b.id}/start`);
  const bev = await until(async () => { const e = await events(b.id); return scriptRuns(e).length > 0 && e; }, "blocked script run", 30_000);
  await api("POST", `/api/tasks/${b.id}/stop`, { hard: true }); // the fallback coordinator isn't needed
  b = await task(b.id);
  const brun = scriptRuns(bev)[0]!;
  const block = (await state()).guardBlocks.find((x) => x.taskId === b.id);
  assert(brun.outcome === "blocked" && block?.tool === "Bash", `blocked run ${brun.outcome} "${brun.output.slice(0, 120)}", block ${JSON.stringify(block)}`);
  assert(!JSON.stringify(await events(b.id)).includes("DUMMY-NOT-A-SECRET-77"), "the guarded file's content reached the log");
  return `${info}; blocked: ${brun.outcome} ("${brun.output.slice(0, 80)}…")`;
}, false);

/** = context.ts compactPct (not imported here: it loads the store). */
const compactPctOf = (r: Settings["contextReset"]) => {
  const at = r.compactTokens > 0 ? Math.max(r.compactTokens, r.tokens > 0 ? r.tokens + 50_000 : 0) : 0;
  return at > 0 ? Math.min(100, Math.max(1, Math.round((at / 1_000_000) * 100))) : undefined;
};

c("machines: context limits on the runner (d-0129) — the auto-compaction env (and the silent-turn reminder's, d-0161) reaches the agent's shell; a sub-agent gets the notes rule (SubagentStart) and, past the soft limit, the ask (PostToolUse) from the server's hooks, with the row", async () => {
  await ensureMac();
  const prev = (await state()).settings.contextReset;
  const r = (await api<Settings>("PATCH", "/api/settings", { contextReset: { subAgentTokens: 1000 } })).contextReset; // every sub-agent step is past it
  try {
    const m = mark();
    for (const f of ["limits-pct.txt", "limits-silent.txt"]) fs.rmSync(path.join(mac.proj, f), { force: true });
    const t = await remoteTask("Remote limits", [
      bash('echo "PCT=$CLAUDE_AUTOCOMPACT_PCT_OVERRIDE" > limits-pct.txt && echo "$CLAUDE_CODE_SILENT_TURN_REMINDER_TEXT" > limits-silent.txt'),
      callTool("Agent", {
        subagent_type: "mechanic", model: "haiku", description: "Look around", run_in_background: false,
        prompt: [bash("echo LIMITS-SUB-1"), bash("echo LIMITS-SUB-2"), reply("LIMITS-SUB-DONE")].join("\n"),
      }),
      reply("LIMITS-DONE"),
    ].join("\n"));
    const d = await approveUntil(t.id, (x) => ended(x), "the remote limits task");
    const ev = await events(t.id);
    const subs = (await state()).agents.filter((a) => a.taskId === t.id && a.role === "subagent");
    const asks = ev.flatMap((e) => (e.event.kind === "system" && e.event.text.includes("asked to save notes") ? [e.event] : []))
      .filter((x) => subs.some((s) => s.id === x.agentId));
    // The sub-agent's own requests: its prompt without the coordinator's task text around it.
    const sub = since(m).filter((q) => q.kind === "main" && q.text.includes("LIMITS-SUB-1") && !q.text.includes("Call Agent with"));
    const ruled = sub.some((q) => q.messages.some((x) => textOf(x.content).includes("[Dull] Working notes:")));
    const ruleInPrompt = sub.some((q) => q.system.includes("[Dull] Working notes:"));
    const asked = sub.some((q) => /soft limit/.test(q.messages.map((x) => textOf(x.content)).join("\n")));
    const pct = read("limits-pct.txt", mac.proj);
    const info = `${d.status} "${d.lastText.slice(0, 40)}"; pct file "${pct}" (expected ${compactPctOf(r)}); subs [${subs.map((s) => s.name).join(", ")}]; ask rows ${asks.length}; ` +
      `sub requests ${sub.length} (from ${[...new Set(sub.map((q) => q.client))].join(", ")}): rule in context ${ruled}, in its prompt ${ruleInPrompt}, ask ${asked}`;
    assert(finished(d) && d.lastText.includes("LIMITS-DONE"), info);
    assert(pct === `PCT=${compactPctOf(r)}`, `the auto-compaction env didn't reach the runner's agent; ${info}`);
    assert(read("limits-silent.txt", mac.proj) === SILENT_TURN_REMINDER, `the silent-turn reminder's env didn't reach the runner's agent; ${info}`);
    assert(sub.length >= 2 && sub.every((q) => q.client.startsWith("dull-runner/")), `no sub-agent requests from the runner; ${info}`);
    assert(ruled && !ruleInPrompt, `the notes rule didn't come through SubagentStart (or stayed in the prompt); ${info}`);
    assert(asks.length >= 1 && asked, `no soft-limit ask relayed to the sub-agent; ${info}`);
    return info;
  } finally {
    await api("PATCH", "/api/settings", { contextReset: { subAgentTokens: prev.subAgentTokens } });
  }
});

group = "machines-wake"; // its own group: the pairing case's re-pair waits ~10 s for the idle runner's token check

c("machines: wake — an idle-closed remote task gets a message, resumes its session there and answers", async () => {
  await ensureMac();
  await api("PATCH", "/api/settings", { idleCloseMinutes: 0.02 }); // ~1 s: the session closes right after its turn
  try {
    const t = await remoteTask("Remote wake", reply("WAKE-FIRST"));
    const first = await approveUntil(t.id, (x) => ended(x), "first turn");
    const session = first.sessionId;
    await pause(2500); // a finished task's coordinator reads its status either way: give the idle close time
    const sent = await api<ThreadEntry>("POST", `/api/messages/${encodeURIComponent(`task:${t.id}`)}`, { text: reply("WAKE-SECOND") });
    const d = await approveUntil(t.id, (x, ev) => ended(x) && ev.some((e) => e.seq > sent.seq && e.event.kind === "text" && e.event.text.includes("WAKE-SECOND")), "woken turn");
    const after = (await thread(`task:${t.id}`)).filter((e) => e.seq > sent.seq);
    assert(woke(after), `no Woke up row after the message: ${JSON.stringify(after.map((e) => e.event.kind))}`);
    assert(d.sessionId === session, `not the same session: ${d.sessionId} vs ${session}`);
    return `first ${first.status}, slept, woke on a message → "${d.lastText}", same session ${String(session).slice(0, 8)}…`;
  } finally {
    await api("PATCH", "/api/settings", { idleCloseMinutes: 1 });
  }
});

group = "machines-2";

c("machines: offline = pause — stats only while an app watches; the runner dies mid-command, the task waits for it; back → the same session resumes and finishes", async () => {
  await ensureMac();
  const t0 = Date.now();
  const t = await remoteTask("Remote offline", `${bash(waitForFile("offline-go.txt", 30))}\n${reply("OFFLINE-DONE")}`);
  const busy = await approveUntil(t.id, running("offline-go.txt"), "the wait runs on the runner");
  const session = busy.sessionId;
  const stats = await remoteStats();
  await killRunner(); // the runner and its agent: like a Mac that went to sleep
  const q = await waitFor(t.id, (x) => x.status === "queued", "queued after the runner died", 20_000);
  const m = await macState();
  const ev1 = await events(t.id);
  const coordinator = (await state()).agents.find((a) => a.id === `task:${t.id}`);
  const info = `status ${q.status}; machine ${m?.status}; rows ${sys(ev1, "E2E Mac went offline").length}; status rows [${statusRows(ev1).slice(-2).join(" | ")}]; coordinator ${coordinator?.status}; note "${q.queuedMessages[0]?.slice(0, 60)}"`;
  assert(m?.status === "offline", info);
  assert(sys(ev1, "E2E Mac went offline. Waiting for it.").length === 1, info);
  assert(statusRows(ev1).at(-1) === "queued: Waiting for E2E Mac (offline).", info);
  assert(q.queuedMessages[0]?.startsWith(`${process.platform === "darwin" ? "The Mac" : "The machine"} (E2E Mac) went offline (asleep or disconnected) while you were working`) && !q.pending.length, info);
  assert(coordinator?.status === "asleep" && q.error === null, info);
  const mark2 = ev1.at(-1)!.seq;
  fs.writeFileSync(path.join(mac.proj, "offline-go.txt"), "go");
  const backAt = Date.now();
  startRunner();
  const d = await approveUntil(t.id, (x, ev) => finished(x) && ev.some((e) => e.seq > mark2 && e.event.kind === "text" && e.event.text.includes("OFFLINE-DONE")), "the resumed task finishes");
  const after = (await events(t.id)).filter((e) => e.seq > mark2);
  assert(d.sessionId === session, `not the same session: ${d.sessionId} vs ${session}`);
  assert(after.some((e) => e.event.kind === "system" && e.event.text.startsWith("Woke up")), "no Woke up row after the resume");
  return `${stats}; ${info}; runner back → resumed the same session, ${d.status} → "${d.lastText.slice(0, 60)}" (${Date.now() - backAt}ms after the restart, ${Date.now() - t0}ms in all)`;
});

c("machines: server restart mid-task — recover queues it, the runner reconnects by itself, the same session resumes and finishes", async () => {
  await ensureMac();
  const t = await remoteTask("Remote restart", `${bash(waitForFile("restart-go.txt", 30))}\n${reply("RESTART-DONE")}`);
  const busy = await approveUntil(t.id, running("restart-go.txt"), "the wait runs on the runner");
  const session = busy.sessionId;
  await pause(300); // store.persist writes after 150 ms
  await killTree(server); // stopped hard: like a crash or a reboot (no restart note)
  const r0 = Date.now();
  await boot();
  const ev1 = await events(t.id);
  const recovered = sys(ev1, "The server stopped while this was running").length === 1;
  const mark2 = ev1.at(-1)!.seq;
  const online = await until(async () => (await macState())?.status === "online" && Date.now(), "the runner reconnects by itself", 30_000);
  fs.writeFileSync(path.join(mac.proj, "restart-go.txt"), "go");
  const d = await approveUntil(t.id, (x, ev) => finished(x) && ev.some((e) => e.seq > mark2 && e.event.kind === "text" && e.event.text.includes("RESTART-DONE")), "the resumed task finishes");
  const after = (await events(t.id)).filter((e) => e.seq > mark2);
  assert(recovered, `no "server stopped" row: ${sys(ev1, "").map((e) => (e.event as { text: string }).text).slice(-3).join(" | ")}`);
  assert(d.sessionId === session, `not the same session: ${d.sessionId} vs ${session}`);
  assert(after.some((e) => e.event.kind === "system" && e.event.text.startsWith("Woke up")), "no Woke up row after the resume");
  return `recovered → queued; runner back online ${online - r0}ms after the boot; resumed the same session → ${d.status} "${d.lastText.slice(0, 60)}"`;
});

c("machines: migrate — a working task on This PC moves to the stand-in Mac: the app interrupts its turn, the coordinator hands over (confirm_migration), a fresh session there finishes it; a scheduled step migration is cancelled", async () => {
  await ensureMac();
  await until(async () => (await macState())?.status === "online", "the stand-in online", 30_000);
  // A project with a folder on both computers (no git remote: the handover's sync says so).
  const pcDir = tempDir("migpc");
  const macDir = path.join(mac.root, "migproj");
  fs.mkdirSync(macDir, { recursive: true });
  for (const d of [pcDir, macDir]) fs.writeFileSync(path.join(d, "CLAUDE.md"), "# Migrate fixture project\n");
  // The wait ends only where its go file exists: never on This PC (the app interrupts it), at once on the stand-in.
  fs.writeFileSync(path.join(macDir, "mig-go.txt"), "go");
  const p = await api<Project>("POST", "/api/projects", {
    name: "Migrate fixture", kind: "web", exclusive: false, path: pcDir, machinePaths: { [mac.machineId]: macDir.replace(/\\/g, "/") },
  });
  const shotsOut = process.env.E2E_SHOTS_OUT;
  const draft = await api<Task>("POST", "/api/tasks", {
    title: "Migrate probe", projectId: p.id,
    description: [
      shotsOut
        ? callTool("mcp__dull__report_progress", { stepId: "probe", title: "Migrate probe", status: "active", bullets: ["migrate probe running"], etaMinutes: 3 })
        : callTool("mcp__dull__report_progress", { stepId: "task", status: "active", bullets: ["migrate probe running"], etaMinutes: 3 }),
      bash(waitForFile("mig-go.txt", 60)),
      bash("node -e \"require('fs').writeFileSync('where.txt', process.cwd())\""),
      ...(shotsOut ? [callTool("mcp__dull__report_progress", { stepId: "probe", status: "done", bullets: ["probe done"], etaMinutes: 0 })] : []),
      callTool("mcp__dull__report_progress", { stepId: "task", status: "done", bullets: ["migrate probe done"], etaMinutes: 0 }),
      reply("MIGRATE-DONE"),
    ].join("\n"),
  });
  const id = draft.id;
  assert(!draft.machineId, `its default computer: ${draft.machineId}`);
  await api("POST", `/api/tasks/${id}/migrate`, { to: mac.machineId }, 400); // a draft picks its computer instead
  await api("PATCH", `/api/tasks/${id}`, { permissionMode: "auto" });
  await api("POST", `/api/tasks/${id}/start`);
  const busy = await approveUntil(id, running("mig-go.txt"), "the wait runs on This PC");
  const shoot = (st: string, scenes: string[]) => shots(scenes, path.join(shotsOut!, st), { SHOTS_RUN: id });
  // The request check, and a scheduled step migration (in the wait no step ends: nothing triggers it) cancelled.
  await api("POST", `/api/tasks/${id}/migrate`, { to: "local" }, 400); // it runs there
  await api("POST", `/api/tasks/${id}/migrate`, { to: "m_nope" }, 400);
  await api("POST", `/api/tasks/${id}/migrate`, { to: mac.machineId, when: "later" }, 400);
  if (shotsOut) await shoot("online", ["migrate-menu", "migrate-sheet", "migrate-step"]); // the stand-in "Idle"
  const sch = await api<Task>("POST", `/api/tasks/${id}/migrate`, { to: mac.machineId, when: "step" });
  assert(sch.migration?.phase === "scheduled" && sch.migration.when === "step" && sch.migration.from === "local", `scheduled: ${JSON.stringify(sch.migration)}`);
  if (shotsOut) await shoot("scheduled", ["tasks", "migrate-menu", "migrate-run"]); // the row's line, Cancel migration, the Run strip
  await api("POST", `/api/tasks/${id}/migrate`, { to: mac.machineId }, 400); // one at a time
  const cancelled = await api<Task>("DELETE", `/api/tasks/${id}/migrate`);
  assert(!cancelled.migration && cancelled.status === "running", `cancelled: ${cancelled.status} ${JSON.stringify(cancelled.migration)}`);
  await api("DELETE", `/api/tasks/${id}/migrate`, undefined, 400);
  if (shotsOut) { // the stand-in offline: the sheet's "Until E2E Mac is online"
    await killRunner();
    await until(async () => (await macState())?.status === "offline", "the stand-in offline", 30_000);
    await shoot("offline", ["migrate-sheet"]);
    startRunner();
    await until(async () => (await macState())?.status === "online", "the stand-in online again", 30_000);
  }
  // Now: the busy turn (in its wait, no Dull tool call) gets 1 s, then the app interrupts it and asks as its own turn.
  const t0 = Date.now();
  const asked = await api<Task>("POST", `/api/tasks/${id}/migrate`, { to: mac.machineId, when: "now" });
  assert(asked.migration?.phase === "handover" && !!asked.migration.stepInAt, `handover: ${JSON.stringify(asked.migration)}`);
  const migratedAt = (ev: TaskEventEnvelope[]) => ev.find((e) => e.event.kind === "system" && e.event.text.startsWith(`Migrated from ${LOCAL_NAME} to E2E Mac`))?.seq ?? Infinity;
  const d = await approveUntil(id, (x, ev) => ended(x) && x.machineId === mac.machineId &&
    ev.some((e) => e.seq > migratedAt(ev) && e.event.kind === "text" && e.event.text.includes("MIGRATE-DONE")), "the task finishes on the stand-in");
  const ev = await events(id);
  const rows = sys(ev, "").map((e) => (e.event as { text: string }).text);
  const has = (prefix: string) => rows.some((r) => r.startsWith(prefix));
  const after = ev.filter((e) => e.seq > migratedAt(ev));
  const init = after.find((e) => e.event.kind === "system" && e.event.text.includes("migproj"));
  const moved = rows.find((r) => r.startsWith("Migrated from"));
  const info = `status ${d.status}; session ${String(busy.sessionId).slice(0, 8)}… → ${String(d.sessionId).slice(0, 8)}…; rows [${rows.filter((r) => /igrat|andover|interrupted|stepped in/.test(r)).join(" | ")}]; ` +
    `where.txt ${read("where.txt", macDir) ?? "missing"}; ${Date.now() - t0}ms from the request`;
  assert(has("Migration to E2E Mac scheduled · next step") && has("Migration to E2E Mac cancelled") && has("Migration to E2E Mac scheduled · now"), `schedule / cancel rows; ${info}`);
  assert(has("Handover requested · migrating to E2E Mac · the app steps in at"), `no handover request row; ${info}`);
  assert(has("The app interrupted the turn for the handover"), `the busy turn wasn't interrupted; ${info}`);
  assert(has("Handover confirmed · ") && !has("The app stepped in"), `no confirm_migration; ${info}`);
  assert(moved?.includes(" · "), `the migrated row has no sync line: ${moved}; ${info}`);
  assert(!!init, `no init row with the stand-in's folder after the move; ${info}`);
  assert(d.sessionId !== busy.sessionId && !d.migration && d.machineId === mac.machineId, `not a fresh session on the stand-in; ${info}`);
  assert((read("where.txt", macDir) ?? "").replace(/\\/g, "/").toLowerCase().includes("migproj"), `the work didn't continue in the stand-in's folder; ${info}`);
  assert(d.status === "done" && !statusRows(ev).some((r) => r.startsWith("failed")), `not done on the stand-in: ${statusRows(ev).join(" | ")}; ${info}`);
  return info;
});

// ================= travel (d-0070): what goes along with a migration, and what wouldn't run on another computer =================
group = "machines-3"; // its own server and stand-in: machines-2 is long already

/** A project folder on both computers: on This PC a clone (branch main, pushed) of a bare origin, on the stand-in a clone of it. */
async function travelProject(name: string): Promise<{ p: Project; pc: string; there: string }> {
  const clone = gitClone(name, ["CLAUDE.md", "docs/README.md"]);
  git(mac.root, "clone", "-q", path.join(path.dirname(clone), "origin.git"), name);
  const p = await api<Project>("POST", "/api/projects", {
    name: `Travel ${name}`, kind: "web", exclusive: false, path: clone, machinePaths: { [mac.machineId]: path.join(mac.root, name).replace(/\\/g, "/") },
  });
  return { p, pc: p.path, there: p.machinePaths![mac.machineId] };
}
/** The last message of each main request since `from` (a tool's result, a request riding on it, a turn's opening). */
const lastTexts = (from: number) => since(from).filter((r) => r.kind === "main").map((r) => textOf(r.messages.at(-1)?.content));
/** Each done report's result in the order they were made: [stepId, the result's text]. */
function doneResults(from: number): [string, string][] {
  const out = new Map<string, [string, string]>();
  for (const r of since(from)) {
    const prev = r.messages.at(-2)?.content;
    const use = r.kind === "main" && Array.isArray(prev)
      ? prev.find((b) => b.type === "tool_use" && b.name === "mcp__dull__report_progress" && b.input?.status === "done") : undefined;
    if (use?.id && !out.has(use.id)) out.set(use.id, [use.input.stepId, textOf(r.messages.at(-1)?.content)]);
  }
  return [...out.values()];
}
const GIT_E2E = "git -c user.name=e2e -c user.email=e2e@example.invalid -c commit.gpgsign=false";
const AGENTS_LEAD = "Start no new sub-agents and let the running ones finish (until then carry on with your own work); once none is running, hand over:";

c("travel: a done report flags what the repo gained that won't run on another computer (a new .ps1 tool), each finding once", async () => {
  await ensureMac();
  const { p } = await travelProject("nudge");
  const m0 = mark();
  const t = await api<Task>("POST", "/api/tasks", {
    title: "Nudge probe", projectId: p.id,
    description: [
      callTool("Write", { file_path: "tools/x.ps1", content: "Write-Host e2e\n" }),
      callTool("mcp__dull__report_progress", { stepId: "x1", title: "Make a tool", status: "done", bullets: ["tool made"], etaMinutes: 1 }),
      callTool("mcp__dull__report_progress", { stepId: "task", status: "done", bullets: ["nudge probe done"], etaMinutes: 0 }),
      reply("NUDGE-DONE"),
    ].join("\n"),
  });
  await api("PATCH", `/api/tasks/${t.id}`, { permissionMode: "auto" });
  await api("POST", `/api/tasks/${t.id}/start`);
  const d = await approveUntil(t.id, (x) => ended(x) && x.lastText.includes("NUDGE-DONE"), "the nudge probe finishes", 90_000);
  const results = doneResults(m0);
  const step = results.find(([s]) => s === "x1")?.[1] ?? "";
  const last = results.find(([s]) => s === "task")?.[1] ?? "";
  const info = `${d.status} on ${d.machineId ?? "local"}; x.ps1 ${fs.existsSync(path.join(p.path, "tools", "x.ps1")) ? "written" : "missing"}; ` +
    `done reports [${results.map(([s, r]) => `${s}: ${r.replace(/\s+/g, " ").slice(0, 160)}`).join(" | ")}]`;
  assert(!d.machineId && d.status === "done", `not done on This PC; ${info}`);
  assert(step.includes("[Dull] Portability check") && step.includes("tools/x.ps1 · Windows-only tool"), `the step's done report has no nudge for tools/x.ps1; ${info}`);
  assert(last && !last.includes("Portability check"), `the task's done report repeats the nudge (or is missing); ${info}`);
  return info;
});

c("travel: migrate after the sub-agents — the request rides on the next tool call (no step-in); confirm_migration refuses while a commit is off origin and passes after the push; the diary and notes folder map to the stand-in's folder; the migrated note lists the machine differences", async () => {
  await ensureMac();
  await until(async () => (await macState())?.status === "online", "the stand-in online", 30_000);
  const { p, pc, there } = await travelProject("travel");
  await api("PATCH", `/api/projects/${p.id}`, { machineCheck: "echo MACHINE-CHECK-OK" });
  fs.writeFileSync(path.join(there, "travel-go.txt"), "go"); // the wait ends at once on the stand-in; on This PC when the case says
  const push = { sync: "pushed main to origin" };
  const draft = await api<Task>("POST", "/api/tasks", {
    title: "Travel probe", projectId: p.id,
    description: [
      callTool("mcp__dull__report_progress", { stepId: "task", status: "active", bullets: ["travel probe running"], etaMinutes: 3 }),
      bash(waitForFile("travel-go.txt", 60)),
      callTool("mcp__dull__report_progress", { stepId: "x1", title: "After the wait", status: "done", bullets: ["the wait ended"], etaMinutes: 2 }),
      bash("node -e \"require('fs').writeFileSync('where.txt', process.cwd())\""),
      callTool("mcp__dull__report_progress", { stepId: "task", status: "done", bullets: ["travel probe done"], etaMinutes: 0 }),
      reply("TRAVEL-DONE"),
      ON_MIGRATION, // the handover: a commit left off origin, the diary with a path in This PC's folder, a refused confirm, the push, the confirm
      bash(`node -e "require('fs').writeFileSync('docs/x.md', 'draft')" && git add -A && ${GIT_E2E} commit -qm wip`),
      callTool("mcp__dull__update_brief", { goal: ["Travel probe"], now: ["Handing over"], facts: [`Draft: ${pc}/docs/x.md`] }),
      callTool("mcp__dull__confirm_migration", push),
      bash("git push -q"),
      callTool("mcp__dull__confirm_migration", push),
      reply("Handed over."),
    ].join("\n"),
  });
  const id = draft.id;
  // The task's notes folder on This PC (the hub) holds a file naming This PC's project folder.
  const hub = path.join(DATA, "notes", id);
  fs.mkdirSync(hub, { recursive: true });
  fs.writeFileSync(path.join(hub, "plan.md"), `# Plan\nDraft: ${pc}/docs/x.md\n`);
  // The stand-in's notes folder: remoteNotesDir, resolved like the runner does (its cwd's drive on Windows).
  const runnerNotes = path.resolve(remoteNotesDir(id));
  const notesRoot = path.dirname(runnerNotes);
  const madeRoot = !fs.existsSync(notesRoot);
  try {
    await api("PATCH", `/api/tasks/${id}`, { permissionMode: "auto" });
    await api("POST", `/api/tasks/${id}/start`);
    await approveUntil(id, running("travel-go.txt"), "the wait runs on This PC");
    const m0 = mark();
    const asked = await api<Task>("POST", `/api/tasks/${id}/migrate`, { to: mac.machineId, when: "agents" });
    assert(asked.migration?.phase === "handover" && asked.migration.when === "agents" && !asked.migration.stepInAt, `handover without a step-in: ${JSON.stringify(asked.migration)}`);
    fs.writeFileSync(path.join(pc, "travel-go.txt"), "go"); // the wait ends: the request rides on the next report_progress
    const migratedAt = (ev: TaskEventEnvelope[]) => ev.find((e) => e.event.kind === "system" && e.event.text.startsWith(`Migrated from ${LOCAL_NAME} to E2E Mac`))?.seq ?? Infinity;
    const d = await approveUntil(id, (x, ev) => ended(x) && x.machineId === mac.machineId &&
      ev.some((e) => e.seq > migratedAt(ev) && e.event.kind === "text" && e.event.text.includes("TRAVEL-DONE")), "the task finishes on the stand-in", 120_000);
    const rows = sys(await events(id), "").map(rowText);
    const sha = git(pc, "rev-parse", "--short=8", "HEAD");
    const lasts = lastTexts(m0);
    const request = lasts.find((x) => x.includes("[Dull] Migration:"))?.split("[Dull] Migration:")[1] ?? "";
    const refusal = lasts.find((x) => /commits? not on/.test(x)) ?? "";
    const accepted = lasts.some((x) => x.includes("Confirmed. End your turn now"));
    const fresh = since(m0).find((r) => r.kind === "main" && r.text.includes("[Dull] You are continuing on E2E Mac in a fresh session"))?.text ?? "";
    const note = fresh.slice(fresh.indexOf("[Dull] You are continuing on E2E Mac"));
    const diary = (await api<{ text: string }>("GET", `/api/briefs/${encodeURIComponent(`task:${id}`)}`)).text;
    const carried = fs.existsSync(path.join(runnerNotes, "plan.md")) ? fs.readFileSync(path.join(runnerNotes, "plan.md"), "utf8") : null;
    const info = `${d.status} on ${d.machineId === mac.machineId ? "the stand-in" : d.machineId}; rows [${rows.filter((r) => /igrat|andover/.test(r)).join(" | ")}]; ` +
      `request "${request.split("\n")[0].trim()}"; refusal "${refusal.slice(0, 160)}"; note "${note.slice(0, 1600)}"; diary facts "${/Draft: [^\n]*/.exec(diary)?.[0]}"; ` +
      `stand-in notes ${runnerNotes}: ${JSON.stringify(carried)}; runner log [${mac.logs.filter((l) => l.includes("notes")).join(" | ")}]`;
    // When "agents": its own row, the request on the next tool result without a step-in time, its lead first, no sub-agent ask.
    assert(rows.includes("Migration to E2E Mac scheduled · after the running sub-agents"), `no "after the running sub-agents" row; ${info}`);
    assert(rows.includes("Handover requested · migrating to E2E Mac"), `the request row has a step-in time (or is missing); ${info}`);
    assert(request.split("\n")[0].trimEnd().endsWith(AGENTS_LEAD) && !request.includes("The app steps in at") && !request.includes("Background sub-agents"), `not the agents request; ${info}`);
    assert(request.includes(`Dull maps ${pc} to the folder on E2E Mac`), `the request doesn't name This PC's folder; ${info}`);
    // The push check: refused while the commit was only local, then confirmed with the repo's state.
    assert(/\b1 commit not on (origin|any remote)/.test(refusal) && refusal.includes("git push"), `no unpushed refusal; ${info}`);
    assert(accepted && rows.some((r) => r.startsWith(`Handover confirmed · ${push.sync} · main ${sha} = origin/main`)), `no confirmed row with the git line (main ${sha}); ${info}`);
    assert(git(pc, "rev-parse", "origin/main").startsWith(sha), `origin/main isn't the pushed commit; ${info}`);
    // The fresh session there: the migrated note's machine differences.
    assert(note.includes(`- Project folder: ${there} (was ${pc}); paths in your diary were mapped.`), `no folder line; ${info}`);
    assert(note.includes(`- Repo at the handover: main ${sha} = origin/main.`), `no repo line; ${info}`);
    assert(note.includes("- Machine check (`echo MACHINE-CHECK-OK`) here said:\n```\nMACHINE-CHECK-OK"), `no machine check output; ${info}`);
    assert(new RegExp(`- Your notes folder: ${remoteNotesDir(id)} \\(\\d+ files? from ${LOCAL_NAME}\\)\\.`).test(note), `no notes line; ${info}`);
    // The diary and the notes folder name the stand-in's folder now (the hub copy keeps This PC's).
    assert(diary.includes(`Draft: ${there}/docs/x.md`) && !diary.includes(`${pc}/`), `the diary isn't mapped; ${info}`);
    assert(carried?.includes(`Draft: ${there}/docs/x.md`) && !carried.includes(`${pc}/`), `the notes didn't reach the stand-in mapped; ${info}`);
    assert(fs.readFileSync(path.join(hub, "plan.md"), "utf8").includes(`Draft: ${pc}/docs/x.md`), `the hub copy changed; ${info}`);
    assert((read("where.txt", there) ?? "").replace(/\\/g, "/").toLowerCase().includes("/travel"), `the work didn't continue in the stand-in's folder; ${info}`);
    assert(d.status === "done", `not done on the stand-in; ${info}`);
    return info.slice(0, 600);
  } finally {
    fs.rmSync(runnerNotes, { recursive: true, force: true });
    if (madeRoot) try { fs.rmdirSync(notesRoot); } catch { /* another task's notes */ }
  }
});

// ================= limits: plan limits on the server's login (a subscriber group: the CLI logs in with a fake OAuth token) =================
group = "limits";
// The limit check reads the plan meters every 2 s (a minute in use): fake.usage sets what it reads
groupOpts.set("limits", { subscriber: true, env: () => ({ DULL_LIMIT_CHECK_S: "2" }) });
export const lastMain = (sessionId: string) => fake.requests.findLast((r) => r.session === sessionId && r.kind === "main");
export const mainSince = (from: number, sessionId: string) => since(from).filter((r) => r.session === sessionId && r.kind === "main");
export const refusedSince = (from: number, sessionId: string) => mainSince(from, sessionId).filter((r) => r.rate === "limit");
/** The first request of the session since `from` that the fake answered (not refused at the limit). */
export const answeredSince = (from: number, sessionId: string) => mainSince(from, sessionId).find((r) => r.rate !== "limit");
const LIMIT_NOTE = (login: string) => `[Dull] Your last turn stopped at ${login}'s usage limit.`;
/** The closed session woke up with the limit note as the first message after the wake-up text. */
export const wokeWithNote = (r: FakeRequest | undefined, login: string) => {
  const first = userTexts(r)[0] ?? "";
  return first.startsWith("[Dull] You just woke up") && unwrap(first).startsWith(LIMIT_NOTE(login));
};
/** The server's own login's usage (AppState.usage; without an extension its rows call it Claude). */
const loginUsage = () => state().then((s) => s.usage);
export const goFile = (file: string) => fs.writeFileSync(path.join(PROJ, file), "go");
export const writeFile = (file: string) => bash(`node -e "require('fs').writeFileSync('${file}', 'after')"`);
/** An ISO time within 1.5 s of the fake's reset (epoch s). */
export const atReset = (iso: string | null | undefined, resetS: number) => !!iso && Math.abs(Date.parse(iso) - resetS * 1000) <= 1500;
export const resetPassed = (iso: string | null | undefined) => !iso || Date.parse(iso) <= Date.now();
/** A Bash step that waits for `go` in its folder, leaving `<go>.on` there first (its shell runs). */
const waitStep = (go: string) => bash(waitForFile(go, 60).replace(`node -e "`, `node -e "require('fs').writeFileSync('${go}.on','');`));
/**
 * A started task (auto mode) whose first step waits for `go` with the Bash tool, returned once the wait really runs: it
 * leaves `<go>.on` first. Its Bash row comes before the auto-mode classifier's request, which a limit set then would refuse.
 */
export async function waitingTask(title: string, go: string, then: string[], extra: Record<string, unknown> = {}): Promise<Task> {
  const on = path.join(PROJ, `${go}.on`);
  fs.rmSync(on, { force: true });
  const t = await api<Task>("POST", "/api/tasks", { title, projectId, description: [waitStep(go), ...then].join("\n"), ...extra });
  await api("PATCH", `/api/tasks/${t.id}`, { permissionMode: "auto" });
  await api("POST", `/api/tasks/${t.id}/start`);
  const x = await approveUntil(t.id, running(go), `"${title}": the wait runs`);
  await until(async () => fs.existsSync(on), `"${title}": the wait's shell runs`, 30_000);
  return x;
}
/** The events after the first system row that starts with `prefix`. */
const evAfter = (ev: TaskEventEnvelope[], prefix: string) => {
  const at = ev.find((e) => e.event.kind === "system" && rowText(e).startsWith(prefix))?.seq ?? Infinity;
  return ev.filter((e) => e.seq > at);
};

c("limits: a turn at the plan limit waits for the reset (queued, not failed), a new task waits too, Stop drops a wait; at the reset they run again by themselves", async () => {
  assert(!Object.keys((await state()).ext ?? {}).length, "the group runs without extensions");
  await api("PATCH", `/api/projects/${projectId}`, { exclusive: false });
  const a = await waitingTask("Limit one", "lim-one-go.txt", [writeFile("lim-one.txt"), reply("ONE-DONE")]);
  const s = await waitingTask("Limit stop", "lim-stop-go.txt", [reply("STOP-DONE")]);
  const sessionId = a.sessionId!;
  assert(lastMain(sessionId)?.device === MAIN_DEVICE && lastMain(s.sessionId!)?.device === MAIN_DEVICE,
    `the tasks don't run on the server's Claude folder: devices ${lastMain(sessionId)?.device}, ${lastMain(s.sessionId!)?.device} (its own ${MAIN_DEVICE})`);
  const m = mark();
  // The reset is 6 s after the first refused turn: on Windows under load a Bash call's result can take 5-7 s to come back,
  // so a reset 6 s after the go files could pass before the second turn reached the limit
  const resetAt = fake.limitFromFirst(MAIN_DEVICE, 6000);
  goFile("lim-one-go.txt");
  goFile("lim-stop-go.txt");
  const waiting = await waitFor(a.id, (x) => x.status === "queued" && !!x.limitWait, "the task waits for the plan limit", 15_000);
  const sWaiting = await waitFor(s.id, (x) => x.status === "queued" && !!x.limitWait, "the second task waits too", 15_000);
  const resetS = resetAt();
  const draft = await api<Task>("POST", "/api/tasks", { title: "Limit new", projectId, description: reply("NEW-DONE") });
  const b = await api<Task>("POST", `/api/tasks/${draft.id}/start`);
  const stopped = await api<Task>("POST", `/api/tasks/${s.id}/stop`, {});
  const ev = await events(a.id);
  const rows = sys(ev, "").map(rowText);
  const main = await loginUsage();
  const info = `wait ${JSON.stringify(waiting.limitWait)}, reset ${new Date(resetS * 1000).toISOString()}; status rows [${statusRows(ev).join(" | ")}]`;
  assert(!waiting.limitWait!.loginKey && !waiting.limitWait!.name && atReset(waiting.limitWait!.resetsAt, resetS), info);
  assert([waiting, sWaiting].filter((x) => x.limitWait!.told).length === 1, `not one push for the two waits: ${JSON.stringify(sWaiting.limitWait)}; ${info}`);
  assert(atReset(main.limitedUntil, resetS), `the login's limitedUntil ${main.limitedUntil}; ${info}`);
  assert(rows.some((r) => r.startsWith("Claude reached its usage limit")), `no limit row: [${rows.join(" | ")}]`);
  assert(statusRows(ev).some((r) => r.startsWith("queued: Held by the usage limit")) && !statusRows(ev).some((r) => r.startsWith("failed")), info);
  assert(b.status === "queued" && !!b.limitWait && !b.limitWait.loginKey && !b.limitWait.told, `the new task: ${b.status} ${JSON.stringify(b.limitWait)}`);
  assert(statusRows(await events(b.id)).some((r) => r.startsWith("queued: Held by the usage limit")), "the new task's queued row");
  assert(stopped.status === "stopped" && !stopped.limitWait, `stopped: ${stopped.status} ${JSON.stringify(stopped.limitWait)}`);
  const done = await waitFor(a.id, (x) => finished(x) && x.lastText.includes("ONE-DONE"), "the task runs again after the reset", 30_000);
  await waitFor(b.id, (x) => finished(x) && x.lastText.includes("NEW-DONE"), "the new task runs after the reset", 30_000);
  const resumed = answeredSince(m, sessionId);
  const note = userTexts(resumed).join("\n");
  const after = evAfter(await events(a.id), "Claude reached its usage limit");
  const results = after.filter((e) => e.event.kind === "result").map((e) => (e.event as { text: string }).text);
  assert(refusedSince(m, sessionId).length === 1 && resumed && resumed.at >= resetS * 1000, `refused ${refusedSince(m, sessionId).length}, resumed at ${resumed?.at}`);
  assert(resumed.session === sessionId && done.sessionId === sessionId && wokeWithNote(resumed, "Claude"), `the resumed session ${resumed.session} vs ${sessionId}: ${note.slice(0, 300)}`);
  assert(results.length === 1 && results[0].includes("ONE-DONE"), `results after the limit row: ${JSON.stringify(results)}`);
  assert(!(await events(a.id)).some((e) => JSON.stringify(e.event).includes("You've hit your")), "the CLI's limit text reached the log");
  assert(read("lim-one.txt") === "after" && !done.limitWait, `after: file ${read("lim-one.txt")}, ${JSON.stringify(done.limitWait)}`);
  const s2 = await task(s.id);
  assert(s2.status === "stopped" && !s2.limitWait && !answeredSince(m, s.sessionId!), `the stopped task ran again: ${s2.status}`);
  assert(!(await loginUsage()).limitedUntil, "an allowed turn didn't clear the login's limit");
  return `${info}; the new task waited too; Stop dropped a wait; resumed ${sessionId.slice(0, 8)}… with the note at +${resumed.at - resetS * 1000}ms`;
});

// The limit check (d-0132) last in the group: its limits are an hour long (the check must resume long before the reset), so
// the login's weekly window stays rejected and its meters stay set afterwards.
const ROOM_AGAIN = "Claude has room again (plan meters): resuming";
c("limits: the limit check: a task held by the login's limit resumes by itself when the plan meters show room before the reset (it wakes with the limit note); a clear that proves early doubles the interval", async () => {
  assert(!(await loginUsage()).limitedUntil, "the login is still out from the case before");
  fake.usage({ five_hour: 10, seven_day: 100 });
  try {
    const t = await waitingTask("Limit check", "lim-check-go.txt", [reply("CHECK-DONE")]);
    const sessionId = t.sessionId!;
    const m = mark();
    const resetS = fake.limit(MAIN_DEVICE, Date.now() + 3_600_000, "seven_day");
    goFile("lim-check-go.txt");
    await waitFor(t.id, (x) => x.status === "queued" && !!x.limitWait, "the task is held by the limit", 15_000);
    const reads = fake.usageReads.length;
    // the check reads the login's meters (seven_day at 100%): the wait says how often, the task stays held
    const held = await waitFor(t.id, (x) => x.limitWait?.checkEveryMs === 2000 && fake.usageReads.length > reads,
      "the wait shows the check's interval after a read", 15_000);
    const main = await loginUsage();
    const info = `wait ${JSON.stringify(held.limitWait)}, why "${held.queuedWhy}", the login ${JSON.stringify({ ...main, windows: undefined })}`;
    assert(held.status === "queued" && held.queuedWhy?.startsWith("Held by the usage limit · checking every 2 s · resets ") === true, info);
    assert(main.limitedWindow === "seven_day" && !!main.limitedAt && atReset(main.limitedUntil, resetS), info);
    assert(refusedSince(m, sessionId).length === 1, `refused ${refusedSince(m, sessionId).length} times while the meters said 100%`);
    // the meters show room while the limit still holds: the check resumes it, it is refused again: held, checking every 4 s
    fake.usage({ five_hour: 10, seven_day: 2 });
    const again = await waitFor(t.id, (x) => x.status === "queued" && x.limitWait?.checkEveryMs === 4000 && refusedSince(m, sessionId).length === 2,
      "an early clear: refused again, the check backs off to 4 s", 20_000);
    assert(again.queuedWhy?.startsWith("Held by the usage limit · checking every 4 s") === true, `after the miss: "${again.queuedWhy}"`);
    // the limit is gone (the owner's quota reset): the next check resumes it long before the reset
    const m2 = mark();
    fake.clearLimits();
    const done = await waitFor(t.id, (x) => finished(x) && x.lastText.includes("CHECK-DONE"), "the check resumes the task by itself", 30_000);
    const resumed = answeredSince(m2, sessionId);
    const rows = sys(await events(t.id), "").map(rowText);
    assert(!!resumed && resumed.at < resetS * 1000 && done.sessionId === sessionId && wokeWithNote(resumed, "Claude"),
      `the resumed request: ${resumed?.at} vs reset ${resetS * 1000}: ${userTexts(resumed).join("\n").slice(0, 300)}`);
    assert(rows.filter((r) => r === ROOM_AGAIN).length >= 2 && rows.filter((r) => r.startsWith("Claude reached its usage limit")).length === 2,
      `rows: [${rows.join(" | ")}]`);
    assert(!done.limitWait && !(await loginUsage()).limitedUntil, `after: ${JSON.stringify(done.limitWait)}`);
    return `held "${held.queuedWhy}"; a miss backed off to 4 s; resumed ${Math.round((resetS * 1000 - resumed.at) / 60_000)} min before the reset with the note`;
  } finally {
    fake.usage(null);
    fake.clearLimits();
  }
});

c("limits: Resume now: a held task tries again at once (refused while the limit holds: held again), runs once the limit is gone; 400 when it isn't held", async () => {
  fake.usage({ seven_day: 100 });
  try {
    const t = await waitingTask("Limit resume", "lim-resume-go.txt", [reply("RESUME-DONE")]);
    const sessionId = t.sessionId!;
    const m = mark();
    const resetS = fake.limit(MAIN_DEVICE, Date.now() + 3_600_000, "seven_day");
    goFile("lim-resume-go.txt");
    await waitFor(t.id, (x) => x.status === "queued" && !!x.limitWait, "the task is held by the limit", 15_000);
    await api<Task>("POST", `/api/tasks/${t.id}/resume-now`);
    const again = await waitFor(t.id, (x) => x.status === "queued" && !!x.limitWait && refusedSince(m, sessionId).length === 2,
      "Resume now: refused again, held again", 20_000);
    assert(!!again.limitWait && !again.limitWait.loginKey && atReset((await loginUsage()).limitedUntil, resetS), `held again: ${JSON.stringify(again.limitWait)}`);
    const m2 = mark();
    fake.clearLimits();
    const r = await api<Task>("POST", `/api/tasks/${t.id}/resume-now`);
    const done = await waitFor(t.id, (x) => finished(x) && x.lastText.includes("RESUME-DONE"), "Resume now runs the task", 30_000);
    const resumed = answeredSince(m2, sessionId);
    const rows = sys(await events(t.id), "").map(rowText);
    assert(r.status !== "queued" && !!resumed && done.sessionId === sessionId && wokeWithNote(resumed, "Claude"),
      `Resume now answered ${r.status}; the resumed request: ${userTexts(resumed).join("\n").slice(0, 300)}`);
    assert(rows.filter((x) => x === "Resume now: trying again").length === 2 && !rows.includes(ROOM_AGAIN), `rows: [${rows.join(" | ")}]`);
    await api("POST", `/api/tasks/${t.id}/resume-now`, undefined, 400);
    return `refused once more while the limit held, ran at the second Resume now; 400 once it wasn't held`;
  } finally {
    fake.usage(null);
    fake.clearLimits();
  }
});

// A paired machine's own login (d-0132): its limit holds the task there (Machine.limit; it stays there), the check reads
// that machine's meters through its runner (usage_get against the fake's usage answer). The limit is on the runner's folder.
const MAC_ROOM_AGAIN = "E2E Mac has room again (plan meters): resuming";
c("limits: a paired machine's plan limit holds its task there; Resume now is refused again while it holds; the check reads the meters through the runner and resumes it with the limit note", async () => {
  await ensureMac();
  fake.usage({ seven_day: 100 });
  try {
    const go = "lim-mac-go.txt";
    const on = path.join(mac.proj, `${go}.on`);
    const started = await remoteTask("Mac limit", [waitStep(go), reply("MAC-DONE")].join("\n"));
    const t = await approveUntil(started.id, running(go), "the wait runs on the stand-in");
    await until(async () => fs.existsSync(on), "the wait's shell runs on the stand-in", 30_000);
    const sessionId = t.sessionId!;
    assert(lastMain(sessionId)?.device === mac.device, `the task's requests don't come from the runner's folder: ${lastMain(sessionId)?.device} (stand-in ${mac.device})`);
    const m = mark();
    const resetS = fake.limit(mac.device, Date.now() + 3_600_000, "seven_day");
    fs.writeFileSync(path.join(mac.proj, go), "go");
    const held = await waitFor(t.id, (x) => x.status === "queued" && x.limitWait?.machineId === mac.machineId && x.limitWait.checkEveryMs === 2000,
      "the task is held by the stand-in's limit", 15_000);
    const heldAt = Date.now();
    const limit = (await macState())?.limit;
    const main = await loginUsage();
    const info = `wait ${JSON.stringify(held.limitWait)}, why "${held.queuedWhy}", limit ${JSON.stringify(limit)}`;
    assert(held.queuedWhy?.startsWith("Held by E2E Mac's usage limit · checking every 2 s · resets ") === true && held.limitWait!.told === true, info);
    assert(limit?.window === "seven_day" && atReset(limit.until, resetS) && !atReset(main.limitedUntil, resetS), `${info}; this PC's login ${main.limitedUntil}`);
    // the check reads the stand-in's meters (seven_day at 100%) through its runner: the task stays held
    await until(async () => fake.usageReads.some((at) => at > heldAt), "the check reads the stand-in's meters", 15_000);
    await pause(1000);
    assert(refusedSince(m, sessionId).length === 1 && (await task(t.id)).status === "queued", `refused ${refusedSince(m, sessionId).length} times while the meters said 100%`);
    // Resume now while the limit holds: refused again, held again
    await api<Task>("POST", `/api/tasks/${t.id}/resume-now`);
    const again = await waitFor(t.id, (x) => x.status === "queued" && x.limitWait?.machineId === mac.machineId && refusedSince(m, sessionId).length === 2,
      "Resume now: refused again, held again", 20_000);
    assert(atReset((await macState())?.limit?.until, resetS), `held again: ${JSON.stringify(again.limitWait)}, limit ${JSON.stringify((await macState())?.limit)}`);
    // the limit is gone and the meters show room: the check resumes it long before the reset
    const m2 = mark();
    fake.clearLimits();
    fake.usage({ seven_day: 2 });
    const done = await waitFor(t.id, (x) => finished(x) && x.lastText.includes("MAC-DONE"), "the check resumes the task by itself", 30_000);
    const resumed = answeredSince(m2, sessionId);
    const rows = sys(await events(t.id), "").map(rowText);
    assert(!!resumed && resumed.at < resetS * 1000 && resumed.device === mac.device && done.sessionId === sessionId && wokeWithNote(resumed, "E2E Mac"),
      `the resumed request: ${resumed?.at} vs reset ${resetS * 1000}, device ${resumed?.device}: ${userTexts(resumed).join("\n").slice(0, 300)}`);
    assert(rows.filter((r) => r.startsWith("E2E Mac reached its usage limit")).length === 2 && rows.filter((r) => r === "Resume now: trying again").length === 1 &&
      rows.filter((r) => r === MAC_ROOM_AGAIN).length === 1 && !rows.some((r) => r.startsWith("Switched")), `rows: [${rows.join(" | ")}]`);
    const after = await macState();
    assert(!done.limitWait && !after?.limit, `after: wait ${JSON.stringify(done.limitWait)}, limit ${JSON.stringify(after?.limit)}`);
    return `held "${held.queuedWhy}"; Resume now refused once more; the runner's meters cleared it ${Math.round((resetS * 1000 - resumed.at) / 60_000)} min before the reset, woke with the note`;
  } finally {
    fake.usage(null);
    fake.clearLimits();
  }
});

// ================= integrations: the integration core and the coordinator's tools, against a fake adapter and a fake gh =================
// fixtures/fake-integration (id fakefleet; its adapter.mjs runs with bun) and fixtures/gh.mjs keep their state in
// FAKE_INTEGRATION_DIR; the cases copy the integration into DULL_DATA/integrations (DULL_INTEGRATIONS=data: the repo's own
// integrations/ isn't read). Dull reads open jobs every 500 ms here (DULL_INTEGRATION_POLL_MS), not every 5 s.
group = "integrations";
const FIXTURES = path.join(import.meta.dirname, "fixtures");
const FAKE = "fakefleet";
const P = `mcp__dull__${FAKE}_`;
let fleetDir = "";
groupOpts.set("integrations", { env: () => {
  fleetDir = tempDir("fakefleet");
  fs.writeFileSync(path.join(fleetDir, "branches"), "acme/website main\nother/repo main\n"); // the branches the fake gh knows
  fs.writeFileSync(path.join(fleetDir, "repos"), "acme/website\n"); // the repos the fake adapter takes
  const script = path.join(FIXTURES, "gh.mjs");
  const gh = path.join(fleetDir, process.platform === "win32" ? "gh.cmd" : "gh");
  fs.writeFileSync(gh, process.platform === "win32" ? `@echo off\r\nbun "${script}" %*\r\n` : `#!/bin/sh\nexec bun "${script}" "$@"\n`, { mode: 0o755 });
  return { DULL_INTEGRATIONS: "data", DULL_INTEGRATION_POLL_MS: "500", DULL_GH: gh, FAKE_INTEGRATION_DIR: fleetDir };
} });
const fleetFile = (f: string) => path.join(fleetDir, f);
/** The fakes' call log (the adapter: "calls", `<op> [<job>] [<input JSON>]`; gh: "gh-calls"), one call per line. */
const fleetLog = (f = "calls") => (fs.existsSync(fleetFile(f)) ? fs.readFileSync(fleetFile(f), "utf8").split("\n").filter(Boolean) : []);
/** A fake's file written whole (a rename): the adapter never reads half of it. */
function fleetWrite(f: string, text: string) {
  fs.writeFileSync(fleetFile(`${f}.tmp`), text);
  fs.renameSync(fleetFile(`${f}.tmp`), fleetFile(f));
}
/** Events for the adapter's next `events` call (JSON lines). */
const fleetEvents = (events: object[]) => fleetWrite("events", events.map((e) => JSON.stringify(e)).join("\n") + "\n");
const integrationsNow = () => api<IntegrationInfo[]>("GET", "/api/integrations");
const SEND = {
  title: "E2E fleet piece", repo: "acme/website", base: "main", workBranch: "feature/e2e-fleet", returns: "commits", needs: ["android"],
  body: "Fix the login lag. Verify with the unit tests.",
};
const send = (extra: Record<string, unknown> = {}) => callTool(`${P}send`, { ...SEND, ...extra });
const REPORT = callTool(`${P}report`, { used: "minor task", worked: "e2e", didnt: "none", improve: "none" });
const SENT_BACK = "Sent back to file the Fakefleet usage report";
/** The tool calls, with their results, in a session's last request. */
const sessionCalls = (sessionId: string | null) => callsIn(fake.requests.findLast((r) => r.session === sessionId && r.kind === "main"));
let fleetTask: Task;

c("integrations: a rescan finds fakefleet, on once its tool is added (detect, connect); fakefleet_send passes an adapter refusal on and refuses a base GitHub lacks, then sends j-1 (the adapter's input and note, Task.fleet)", async () => {
  fs.cpSync(path.join(FIXTURES, "fake-integration"), path.join(DATA, "integrations", FAKE), { recursive: true });
  const found = (await api<IntegrationInfo[]>("POST", "/api/integrations/rescan")).find((i) => i.id === FAKE);
  assert(found && !found.on && found.state === "off" && found.requiresTool === "fakefleet-cli" && !found.problem && found.reportRequired &&
    found.ops.join() === "say,drop,reopen,files", `before its tool: ${JSON.stringify(found)}`);
  await api("POST", "/api/capabilities", {
    name: "fakefleet-cli", kind: "note", description: "The fake fleet's CLI.", usage: "fakefleet-cli submit <title> (Dull's adapter does it)",
  });
  const ready = await until(async () => (await integrationsNow()).find((i) => i.id === FAKE && i.state === "ready"), "fakefleet ready", 15_000);
  const first = fleetLog().slice(0, 2).join();
  assert(ready.on && ready.available && ready.line === "connected as e2e-runner" && first === "detect,connect", `${JSON.stringify(ready)}; first calls ${first}`);
  const t = await api<Task>("POST", "/api/tasks", {
    title: "Fleet send", projectId,
    description: [
      REPORT, send({ repo: "other/repo" }), send({ base: "not-pushed" }), send(), callTool(`${P}status`, {}), callTool(`${P}wait`, {}), reply("WAITING-J1"),
    ].join("\n"),
  });
  await api("POST", `/api/tasks/${t.id}/start`);
  fleetTask = await waitFor(t.id, (x) => !!x.awaiting?.length || ended(x), "the send turn's end");
  const calls = sessionCalls(fleetTask.sessionId);
  const sends = calls.filter((x) => x.name === `${P}send`).map((x) => x.text);
  const info = `sends: ${sends.map((x) => x.slice(0, 120)).join(" | ")}`;
  assert(sends.length === 3 && sends[0].includes("Fakefleet takes only these repos: acme/website.") && sends[0].includes("Nothing was sent"), info);
  assert(sends[1].includes("GitHub has no branch not-pushed in acme/website") && sends[1].includes("Nothing was sent"), info);
  assert(sends[2].startsWith('Sent j-1 "E2E fleet piece"') && sends[2].includes("FAKE-NOTE j-1 goes to the next free agent."), info);
  const adapterSends = fleetLog().filter((l) => l.startsWith("send "));
  assert(adapterSends.length === 2, `adapter send calls: ${adapterSends.join(" | ")}`);
  const input = JSON.parse(fs.readFileSync(fleetFile("send-j-1.json"), "utf8"));
  assert(input.title === SEND.title && input.body === SEND.body && input.repo === SEND.repo && input.base === "main" && input.workBranch === SEND.workBranch &&
    input.returns === "commits" && input.fields?.needs?.join() === "android" && input.task?.id === t.id && input.task.title === `Fixture: ${t.title}` && /^d-\d+$/.test(input.task.ref),
    `send-j-1.json: ${JSON.stringify(input)}`);
  const gh = fleetLog("gh-calls");
  assert(gh.join(" | ") === ["other/repo/branches/main", "acme/website/branches/not-pushed", "acme/website/branches/main"].map((b) => `api repos/${b} --jq .commit.sha`).join(" | "),
    `gh calls: ${gh.join(" | ")}`);
  const j = fleetTask.fleet?.[0];
  assert(fleetTask.fleet?.length === 1 && j?.id === "j-1" && j.integration === FAKE && j.repo === "acme/website" && j.branch === "feature/e2e-fleet" && j.base === "main" &&
    j.returns === "commits" && j.state === "open" && j.by === `task:${t.id}` && (j.fields?.needs as string[] | undefined)?.join() === "android", `Task.fleet: ${JSON.stringify(fleetTask.fleet)}`);
  const status = calls.find((x) => x.name === `${P}status`)?.text ?? "";
  assert(status.includes("Fakefleet: ready (connected as e2e-runner)") && status.includes('- j-1 "E2E fleet piece": open') && status.includes("needs android"),
    `fakefleet_status: ${status}`);
  const wait = calls.find((x) => x.name === `${P}wait`)?.text ?? "";
  assert(wait.startsWith("Waiting for j-1."), `fakefleet_wait: ${wait}`);
  const req = fake.requests.find((r) => r.session === fleetTask.sessionId && r.kind === "main");
  assert(req?.system.includes("## Integration: Fakefleet") && req.system.includes("FAKEFLEET-GUIDE") &&
    req.text.includes("[Dull] Fakefleet: ready (connected as e2e-runner)"), "no Fakefleet prompt section, guide or start check line in the first request");
  return `${ready.state}; refused: repo (adapter), base (gh); sent ${j.id} (${j.repo}, ${j.branch} off ${j.base}); ${fleetTask.status}, awaiting ${fleetTask.awaiting}`;
});

c("integrations: fakefleet_wait holds no slot; an event on j-1 wakes the coordinator with [Dull] Fakefleet j-1, awaiting cleared", async () => {
  const id = fleetTask.id;
  const a = await task(id);
  assert(a.status === "running" && a.awaiting?.join() === `${FAKE}:j-1`, `after fakefleet_wait: ${a.status}, awaiting ${JSON.stringify(a.awaiting)}, now "${a.now?.text}"`);
  // Only Settings.maxParallel can hold the next one back (like c1): a fleet wait frees the working slot (an exclusive
  // project stays held by it, like a reply wait or a needs-you task).
  await api("PATCH", `/api/projects/${projectId}`, { exclusive: false });
  await api("PATCH", "/api/settings", { maxParallel: 1 });
  let sb: Task;
  try {
    const b = await api<Task>("POST", "/api/tasks", { title: "Slot check", projectId, description: [REPORT, reply("SLOT-FREE")].join("\n") });
    sb = await api<Task>("POST", `/api/tasks/${b.id}/start`);
    assert(sb.status !== "queued", `a task waits behind the fleet wait at maxParallel 1: ${sb.status}`);
    await waitFor(b.id, ended, "the slot check task");
  } finally {
    await api("PATCH", "/api/settings", { maxParallel: 3 });
    await api("PATCH", `/api/projects/${projectId}`, { exclusive: true });
  }
  assert((await task(id)).awaiting?.join() === `${FAKE}:j-1`, "the other task's run cleared the fleet wait");
  const m = mark();
  const line = "message from agent-4 (j-1, m-1): ready for review";
  fleetEvents([{ jobId: "j-1", messageId: "m-1", text: line }, { text: "j-999 taken by agent-9" }]);
  const want = `[Dull] Fakefleet j-1 "E2E fleet piece": ${line}`;
  const r = await until(async () => since(m).find((x) => x.kind === "main" && x.text.includes(want)), "the coordinator woken with the event", 20_000);
  const d = await waitFor(id, ended, "the woken turn's end", 30_000);
  const rows = sys(await events(id), `Fakefleet j-1 "E2E fleet piece": ${line}`);
  assert(userTexts(r).some((x) => unwrap(x).startsWith(want)), `the wake message: ${JSON.stringify(userTexts(r))}`);
  assert(!d.awaiting && rows.length === 1 && d.fleet?.[0]?.heard?.join() === "m-1", `after the wake: ${d.status}, awaiting ${JSON.stringify(d.awaiting)}, ${rows.length} rows, ${JSON.stringify(d.fleet)}`);
  assert(!userTexts(r).some((x) => x.includes("j-999")), "an event on nobody's job reached the coordinator");
  return `slot check ${sb.status}; woken with "${want.slice(0, 60)}…"; ${d.status}`;
});

c("integrations: a job's step line is saved without a wake; its change read by `job` (done, verdict, url, result) lands on Task.fleet and wakes the coordinator, its branch not on origin (Dull's gh check); fakefleet_status { id } gives the full result and the unrouted event", async () => {
  const id = fleetTask.id;
  const quiet = mark();
  fleetWrite("j-1.json", JSON.stringify({ id: "j-1", title: "E2E fleet piece", state: "open", steps: [{ label: "build", status: "passed", line: "built on mac-2" }] }));
  await waitFor(id, (x) => x.fleet?.[0]?.line === "built on mac-2", "the step line saved", 10_000);
  await pause(1500); // three more polls
  const woke = since(quiet).filter((x) => x.kind === "main" && x.text.includes('[Dull] Fakefleet j-1 "E2E fleet piece"'));
  assert(!woke.length, `a step-line-only change woke the coordinator: ${woke.map((x) => x.text.slice(0, 120)).join(" | ")}`);
  const m = mark();
  const url = "https://github.com/acme/website/pull/1";
  const research = "https://github.com/acme/notes/blob/main/research/e2e-login.md";
  const result = `E2E-RESULT-START the lag is in the search index. ${"detail ".repeat(50)}E2E-RESULT-END Full notes: ${research}`;
  fleetWrite("j-1.json", JSON.stringify({ id: "j-1", title: "E2E fleet piece", state: "done", owner: "agent-4", verdict: "PASS: e2e verdict", url, result }));
  const want = '[Dull] Fakefleet j-1 "E2E fleet piece": done · branch feature/e2e-fleet is not on origin (Dull checked) · PASS: e2e verdict';
  const r = await until(async () => since(m).find((x) => x.kind === "main" && x.text.includes(want)), "the coordinator woken with the change", 20_000);
  const wake = userTexts(r).map(unwrap).find((x) => x.includes(want)) ?? "";
  assert(wake.includes(url) && wake.includes("E2E-RESULT-START") && !wake.includes("E2E-RESULT-END") && wake.includes(research) && wake.includes(`${FAKE}_status { id: "j-1" }`),
    `the done wake: ${wake}`);
  const d = await waitFor(id, (x) => ended(x) && x.fleet?.[0]?.state === "done", "the woken turn's end", 30_000);
  const j = d.fleet![0];
  assert(j.line === "PASS: e2e verdict" && j.url === url && j.owner === "agent-4" && j.result === result && j.links?.join() === research && j.full,
    `Task.fleet: ${JSON.stringify(d.fleet)}`);
  const ghDone = fleetLog("gh-calls").filter((l) => l === "api repos/acme/website/branches/feature/e2e-fleet --jq .commit.sha").length;
  assert(j.origin?.branch === "feature/e2e-fleet" && !j.origin.sha && !j.origin.error && ghDone === 1, `j-1's origin: ${JSON.stringify(j.origin)}; gh checks of its branch: ${ghDone}`);
  const asked = mark();
  await api("POST", `/api/tasks/${id}/message`, { text: `${callTool(`${P}status`, { id: "j-1" })}\n${callTool(`${P}status`, {})}\n${reply("STATUS-J1")}` });
  const idOf = (x: { input?: unknown }) => (x.input as { id?: string } | undefined)?.id;
  // A request holds the whole session: the status call without an id from the first case is in it too.
  const { one, all } = await until(async () => {
    const last = since(asked).findLast((x) => x.kind === "main" && x.session === fleetTask.sessionId);
    const got = callsIn(last).filter((x) => x.name === `${P}status` && x.text);
    const plain = got.filter((x) => !idOf(x));
    const byId = got.find((x) => idOf(x) === "j-1");
    return byId && plain.length >= 2 && { one: byId.text, all: plain.at(-1)!.text };
  }, "the two fakefleet_status results", 30_000);
  await waitFor(id, ended, "the status turn's end", 30_000);
  assert(one.includes(result) && one.includes(j.full!.path) && one.includes(`Links:\n- ${research}`), `fakefleet_status { id: "j-1" }: ${one}`);
  assert(all.includes("Events that named no task's job:") && all.includes("j-999 taken by agent-9"), `fakefleet_status: ${all}`);
  const reads = fleetLog().filter((l) => l === "job j-1").length;
  return `${reads} job reads; j-1 ${j.state} by ${j.owner}, result ${j.result?.length} chars, ${j.links?.length} link; status ${one.length} chars; ${d.status}`;
});

c("integrations: a running task waiting on its job: a step line only is saved without a wake, a state change wakes it", async () => {
  const t = await api<Task>("POST", "/api/tasks", {
    title: "Fleet running wait", projectId,
    description: [REPORT, send({ title: "E2E running wait" }), callTool(`${P}wait`, {}), reply("WAITING-RUNNING")].join("\n"),
  });
  await api("POST", `/api/tasks/${t.id}/start`);
  const a = await waitFor(t.id, (x) => !!x.awaiting?.length || ended(x), "the send turn's end");
  const j = a.fleet?.[0];
  assert(j && a.status === "running" && a.awaiting?.join() === `${FAKE}:${j.id}`, `after fakefleet_wait: ${a.status}, awaiting ${JSON.stringify(a.awaiting)}, fleet ${JSON.stringify(a.fleet)}`);
  const view = (state: string, extra: Record<string, unknown> = {}) =>
    JSON.stringify({ id: j.id, title: j.title, state, steps: [{ label: "build", status: "passed", line: "built on mac-3" }], ...extra });
  const news = `[Dull] Fakefleet ${j.id} "${j.title}"`;
  const quiet = mark();
  fleetWrite(`${j.id}.json`, view("open"));
  await waitFor(t.id, (x) => x.fleet?.[0]?.line === "built on mac-3", "the step line saved", 10_000);
  await pause(1500); // three more polls
  const woke = since(quiet).filter((x) => x.kind === "main" && x.text.includes(news));
  const still = await task(t.id);
  assert(!woke.length && still.status === "running" && still.awaiting?.join() === `${FAKE}:${j.id}`,
    `after a step line: ${woke.length} wakes, ${still.status}, awaiting ${JSON.stringify(still.awaiting)}`);
  const m = mark();
  fleetWrite(`${j.id}.json`, view("doing", { owner: "agent-7" }));
  const want = `${news}: doing · built on mac-3`;
  await until(async () => since(m).find((x) => x.kind === "main" && x.text.includes(want)), "the coordinator woken by the state change", 20_000);
  const d = await waitFor(t.id, (x) => ended(x) && x.fleet?.[0]?.state === "doing", "the woken turn's end", 30_000);
  assert(!d.awaiting && d.fleet![0].owner === "agent-7", `after the wake: ${d.status}, awaiting ${JSON.stringify(d.awaiting)}, fleet ${JSON.stringify(d.fleet)}`);
  return `${j.id}: step line saved, no wake; "doing" woke it; ${d.status}`;
});

c("integrations: report gate: task done is refused without fakefleet_report and passes with it; a turn end without one is sent back once, then flagged", async () => {
  const done = callTool("mcp__dull__report_progress", { stepId: "task", status: "done", bullets: ["Finished"], etaMinutes: 0 });
  const t1 = await api<Task>("POST", "/api/tasks", { title: "Gate with report", projectId, description: [done, REPORT, done, reply("GATE-PASSED")].join("\n") });
  await api("POST", `/api/tasks/${t1.id}/start`);
  const d1 = await waitFor(t1.id, ended, "the reporting task");
  const reports = sessionCalls(d1.sessionId).filter((x) => x.name === "mcp__dull__report_progress").map((x) => x.text);
  assert(reports.length === 2 && reports[0].startsWith("No Fakefleet usage report yet") && !reports[1].includes("No Fakefleet usage report yet"), `report_progress: ${reports.join(" | ")}`);
  assert(d1.status === "done" && d1.integrationReports?.[FAKE] && !d1.integrationReportMissing?.[FAKE] && !sys(await events(t1.id), SENT_BACK).length,
    `with the report: ${d1.status}, reports ${JSON.stringify(d1.integrationReports)}, missing ${JSON.stringify(d1.integrationReportMissing)}`);
  const t2 = await api<Task>("POST", "/api/tasks", { title: "Gate without report", projectId, description: reply("NO-REPORT") });
  await api("POST", `/api/tasks/${t2.id}/start`);
  const d2 = await waitFor(t2.id, ended, "the task without a report");
  const back = sys(await events(t2.id), SENT_BACK).length;
  const asked = fake.requests.some((r) => r.session === d2.sessionId && r.kind === "main" && r.text.includes("[Dull] This task can't end without your Fakefleet usage report"));
  assert(back === 1 && asked, `sent back ${back} times, the coordinator asked: ${asked}`);
  assert(d2.status === "review" && d2.integrationReportMissing?.[FAKE] && !d2.integrationReports?.[FAKE], `without the report: ${d2.status}, missing ${JSON.stringify(d2.integrationReportMissing)}`);
  return `refused then ${d1.status}; without: sent back once, then ${d2.status} flagged missing`;
});

c("integrations: while fakefleet is on, a task's own blocked fakefleet-cli command is denied (another runs) and a sub-agent can't call the fakefleet tools", async () => {
  const t = await api<Task>("POST", "/api/tasks", {
    title: "Own fleet CLI", projectId,
    description: [
      bash("fakefleet-cli submit 'Sneaky' --repo acme/website"),
      bash("fakefleet-cli status || echo FAKEFLEET-STATUS-RAN"),
      callTool("Agent", {
        subagent_type: "general-purpose", model: "haiku", description: "Try the fleet", run_in_background: false,
        prompt: `${callTool(`${P}status`, {})}\n${reply("SUB-TRIED")}`,
      }),
      REPORT, reply("OWN-CLI-DONE"),
    ].join("\n"),
  });
  const m = mark();
  await api("POST", `/api/tasks/${t.id}/start`);
  const d = await approveUntil(t.id, (x) => finished(x), "the task's own fakefleet-cli calls");
  const bashes = sessionCalls(d.sessionId).filter((x) => x.name === "Bash");
  const info = `Bash: ${bashes.map((x) => x.text.slice(0, 100)).join(" | ")}`;
  assert(bashes.length === 2 && bashes[0].text.includes("Dull holds the Fakefleet connection") && bashes[0].text.includes(`${FAKE}_send`), info);
  assert(bashes[1].text.includes("FAKEFLEET-STATUS-RAN"), info);
  const sub = since(m).flatMap((r) => callsIn(r)).filter((x) => x.name === `${P}status`);
  assert(sub.length && sub.every((x) => x.text.includes("Only the coordinator sends work to integrations")), `the sub-agent's fakefleet_status: ${sub.map((x) => x.text.slice(0, 120)).join(" | ")}`);
  return `${info}; sub-agent: "${sub[0].text.slice(0, 80)}"`;
});

c("integrations: a task on Dull's own project gets no fakefleet tools, no Fakefleet prompt section or tool note and no report gate", async () => {
  const before = fleetLog().filter((l) => l.startsWith("send ")).length;
  const t = await startOnDull("Dull fleet probe", [send(), reply("SELF-DONE")].join("\n"));
  // The real repo is its folder: deny anything that asks (an edit or a command), never approve.
  const d = await until(async () => {
    const x = await task(t.id);
    for (const p of x.pending) await api("POST", `/api/tasks/${t.id}/respond`, { requestId: p.id, decision: "deny" }).catch(() => {});
    return ended(x) && x;
  }, "the Dull task's turn");
  const mine = fake.requests.filter((r) => r.session === d.sessionId && r.kind === "main");
  const tools = [...new Set(mine.flatMap(offered))];
  const own = tools.filter((n) => n.startsWith(P));
  assert(mine.length && !own.length, `Dull's own task got ${own.join(", ")}`);
  assert(!mine[0].system.includes("## Integration: Fakefleet") && !mine[0].system.includes("fakefleet-cli submit"), "Dull's own task got the Fakefleet prompt section or the tool's note");
  const sent = sessionCalls(d.sessionId).find((x) => x.name === `${P}send`);
  assert(sent?.error, `fakefleet_send on Dull's own task: ${sent?.text}`);
  const ev = await events(t.id);
  assert(!d.fleet?.length && d.status === "review" && !d.integrationReportMissing?.[FAKE] && !sys(ev, SENT_BACK).length && fleetLog().filter((l) => l.startsWith("send ")).length === before,
    `Dull's own task: ${d.status}, fleet ${JSON.stringify(d.fleet)}, missing ${JSON.stringify(d.integrationReportMissing)}`);
  return `${tools.filter((n) => n.startsWith("mcp__dull__")).length} Dull tools, none ${FAKE}_*; ${FAKE}_send: "${sent.text.slice(0, 80)}"; ${d.status}`;
});

// A finished job's full result: six more jobs of fleetTask, each finished with its own done view (f in the next case).
const NOTES = "https://github.com/acme/notes/blob/main";
const MSG_MD = "messages/agent-2/20261124-101500/message.md";
const REVIEW_MD = "reviews/website-123/review-123-C.md";
const GONE_MD = "research/e2e-gone.md";
const SLOW_MD = "messages/agent-5/20261124-103000/message.md";
const FULL_TITLES = {
  a: "E2E full: done text only", b: "E2E full: agent message", c: "E2E full: review link", d: "E2E full: dead link", e: "E2E full: message with the done",
  f: "E2E full: message while the done is saved",
};
let fullJobs: Record<keyof typeof FULL_TITLES, FleetJob>;
/** A job's done view (`job <id>`): its result and the messages to this task's coordinator. */
const doneView = (j: FleetJob, result: string, messages: object[] = []) => JSON.stringify({ id: j.id, title: j.title, state: "done", owner: "agent-2", result, messages });
/** The adapter's `files` answer for a job: the files its result links to, or why one couldn't be read. */
const filesOf = (j: FleetJob, files: { path: string; text: string }[], unread: { path: string; why: string }[] = []) =>
  fleetWrite(`files-${j.id}.json`, JSON.stringify({ files, unread }));
const sysRows = (ev: TaskEventEnvelope[]) => ev.flatMap((e) => (e.event.kind === "system" ? [e.event.text] : []));
/** The log rows of the coordinator's wakes about a job (a tell's `Fakefleet j-N "<title>": …` lines). */
const wakeRows = (rows: string[], j: FleetJob) => rows.filter((r) => r.split("\n").some((l) => l.startsWith(`Fakefleet ${j.id} "`)));
/** The log rows of a job's message dropped without a wake (the coordinator already got it). */
const givenRows = (rows: string[], j: FleetJob, m: string) => rows.filter((r) => r.startsWith(`Fakefleet ${j.id}: ${m} `));
const jobOf = (t: Task, j: FleetJob) => t.fleet?.find((x) => x.id === j.id);

c("integrations: a finished job's full result is saved in the notes folder and named in its one done wake (result only; a message with a linked file; a linked file; an unreadable one said plainly); fakefleet_status { id } prints it, saved again with a message that came after the done", async () => {
  const id = fleetTask.id;
  const titles = Object.values(FULL_TITLES);
  await api("POST", `/api/tasks/${id}/message`, { text: [...titles.map((title) => send({ title })), reply("FULL-SENT")].join("\n") });
  const sent = await waitFor(id, (x) => ended(x) && titles.every((t) => x.fleet?.some((j) => j.title === t)), "the six sends", 30_000);
  fullJobs = Object.fromEntries(Object.entries(FULL_TITLES).map(([k, t]) => [k, sent.fleet!.find((j) => j.title === t)!])) as typeof fullJobs;
  const { a, b, c, d, e } = fullJobs;
  // e's view can't be read once: the poll backs off it for 10 minutes, so the next case's event finds it open.
  fs.rmSync(fleetFile(`${e.id}.json`));
  const eReads = () => fleetLog().filter((l) => l === `job ${e.id}`).length;
  const read0 = eReads();
  await until(async () => eReads() > read0, `the poll's failed read of ${e.id}`, 10_000);
  filesOf(b, [{ path: MSG_MD, text: "MESSAGE-MD the full write-up: 3 findings\n" }]);
  filesOf(c, [{ path: REVIEW_MD, text: "REVIEW-MD grade C, 2 blockers\n" }]);
  filesOf(d, [], [{ path: GONE_MD, why: "not found: moved or deleted" }]);
  const m = mark();
  fleetWrite(`${a.id}.json`, doneView(a, "FULL-A-DONE only the done text"));
  fleetWrite(`${b.id}.json`, doneView(b, "FULL-B-DONE see my message", [
    { id: "m-31", from: "agent-2", at: "2026-11-24T10:15:00Z", body: `FULL-B-LEAD the write-up is long. Detail: ${NOTES}/${MSG_MD}` },
  ]));
  fleetWrite(`${c.id}.json`, doneView(c, `FULL-C-DONE reviewed: ${NOTES}/${REVIEW_MD}`));
  fleetWrite(`${d.id}.json`, doneView(d, `FULL-D-DONE notes in ${NOTES}/${GONE_MD}`));
  const saved = await waitFor(id, (x) => [a, b, c, d].every((j) => jobOf(x, j)?.full), "the four full results saved", 20_000);
  const full = (j: FleetJob) => jobOf(saved, j)!.full!;
  await until(async () => since(m).some((r) => r.kind === "main" && [a, b, c, d].every((j) => r.text.includes(`[Dull] Fakefleet ${j.id} "`) && r.text.includes(full(j).path))),
    "the four done wakes, each naming its file", 20_000);
  await waitFor(id, ended, "the woken turns' end", 30_000);
  const rows = sysRows(await events(id));
  const file = (j: FleetJob) => fs.readFileSync(full(j).path, "utf8");
  for (const j of [a, b, c, d]) {
    const w = wakeRows(rows, j);
    assert(full(j).path.endsWith(path.join("notes", id, "fleet", `${j.id}.md`)) && fs.existsSync(full(j).path), `${j.id}'s full: ${JSON.stringify(full(j))}`);
    assert(w.length === 1 && w[0].includes(full(j).path) && w[0].includes(`${FAKE}_status { id: "${j.id}" }`), `${j.id}'s wakes: ${w.join(" | ")}`);
  }
  const fa = file(a);
  assert(fa.includes("FULL-A-DONE only the done text") && !fa.includes("## Messages") && !fa.includes("## Linked files") &&
    !full(a).messages.length && !full(a).files.length && !full(a).unread?.length, `${a.id} (done text only): ${JSON.stringify(full(a))}\n${fa}`);
  const fb = file(b);
  assert(["FULL-B-DONE", "m-31", "FULL-B-LEAD", "MESSAGE-MD the full write-up"].every((x) => fb.includes(x)), `${b.id}'s file:\n${fb}`);
  assert(full(b).messages.join() === "m-31" && full(b).files.join() === MSG_MD && jobOf(saved, b)!.heard?.includes("m-31") && wakeRows(rows, b)[0].includes("m-31"),
    `${b.id} (a message with a linked file): ${JSON.stringify(jobOf(saved, b))}`);
  assert(file(c).includes("REVIEW-MD grade C") && full(c).files.join() === REVIEW_MD && !full(c).unread?.length, `${c.id} (a linked file): ${JSON.stringify(full(c))}\n${file(c)}`);
  const wd = wakeRows(rows, d)[0];
  assert(full(d).unread?.length === 1 && full(d).unread![0].path === GONE_MD && /not found/.test(full(d).unread![0].why) && !full(d).files.length &&
    file(d).includes("FULL-D-DONE") && file(d).includes("not found: moved or deleted"), `${d.id} (an unreadable file): ${JSON.stringify(full(d))}\n${file(d)}`);
  assert(wd.includes(`Couldn't read ${GONE_MD}: not found: moved or deleted`), `${d.id}'s wake: ${wd}`);
  const filesCalls = fleetLog().filter((l) => l.startsWith("files "));
  assert([a, b, c, d].every((j) => filesCalls.includes(`files ${j.id}`)), `the adapter's files calls: ${filesCalls.join(" | ")}`);
  // A message on b after its done, only in its view: fakefleet_status { id } reads each final job's view once and saves b's
  // file again with it (not heard: its event in the next case still wakes once); d's view has nothing new, so its file stays.
  const reads = (j: FleetJob) => fleetLog().filter((l) => l === `job ${j.id}`).length;
  const readBD = [reads(b), reads(d)];
  fleetWrite(`${b.id}.json`, doneView(b, "FULL-B-DONE see my message", [
    ...JSON.parse(fs.readFileSync(fleetFile(`${b.id}.json`), "utf8")).messages,
    { id: "m-33", from: "agent-2", at: "2026-11-24T10:30:00Z", body: "FULL-B-AFTER-DONE one more finding" },
  ]));
  const asked = mark();
  await api("POST", `/api/tasks/${id}/message`, {
    text: [callTool(`${P}status`, { id: d.id }), callTool(`${P}status`, { id: b.id }), reply("FULL-STATUS")].join("\n"),
  });
  const status = (j: FleetJob) => until(async () => since(asked).filter((x) => x.kind === "main").flatMap((x) => callsIn(x))
    .find((x) => x.name === `${P}status` && (x.input as { id?: string } | undefined)?.id === j.id && x.text)?.text, `fakefleet_status { id: "${j.id}" }`, 30_000);
  const sd = await status(d), sb = await status(b);
  await waitFor(id, ended, "the status turn's end", 30_000);
  assert(sd.includes(full(d).path) && sd.includes("FULL-D-DONE") && sd.includes(`Couldn't read ${GONE_MD}: not found: moved or deleted`), `fakefleet_status { id: "${d.id}" }: ${sd}`);
  assert(sb.includes(full(b).path) && sb.includes("FULL-B-LEAD") && sb.includes("MESSAGE-MD the full write-up"), `fakefleet_status { id: "${b.id}" }: ${sb}`);
  const late = await task(id);
  const jb = jobOf(late, b)!, jd = jobOf(late, d)!;
  assert(reads(b) === readBD[0] + 1 && reads(d) === readBD[1] + 1, `job reads by fakefleet_status: ${b.id} ${reads(b) - readBD[0]}, ${d.id} ${reads(d) - readBD[1]}`);
  assert(sb.includes("FULL-B-AFTER-DONE") && jb.full?.messages.join() === "m-31,m-33" && !jb.heard?.includes("m-33") &&
    fs.readFileSync(jb.full.path, "utf8").includes("FULL-B-AFTER-DONE one more finding"), `${b.id} after a late message: ${JSON.stringify(jb)}\n${sb}`);
  assert(jd.full?.at === full(d).at, `${d.id}'s file saved again without anything new: ${JSON.stringify(jd.full)}`);
  return [a, b, c, d].map((j) => `${j.id} ${full(j).chars} chars (${full(j).messages.length} msg, ${full(j).files.length} file, ${full(j).unread?.length ?? 0} unread)`).join("; ") +
    `; status ${d.id} ${sd.length} chars; ${b.id} saved again with m-33 (${jb.full.chars} chars)`;
});

c("integrations: one wake per finished job: messages it already got (folded into a done wake, or woken by once) wake no one, a new one on a finished job wakes once (also one fakefleet_status saved again); an event found by the job id in its text routes like one with jobId; a message on a job whose view says done is folded into its one done wake; so is one that comes while a done's full result is being saved; a finished job reopened elsewhere turns open with its message", async () => {
  const id = fleetTask.id;
  const { a, b, e, f } = fullJobs;
  const before = await task(id);
  const open = jobOf(before, e);
  assert(open?.state === "open" && !open.full, `${e.id} before its event (the poll backed off it): ${JSON.stringify(open)}`);
  assert(jobOf(before, f)?.state === "open", `${f.id} before its done: ${JSON.stringify(jobOf(before, f))}`);
  const j1 = before.fleet?.find((j) => j.id === "j-1");
  assert(j1?.state === "done" && j1.heard?.includes("m-1"), `j-1 after its event woke the coordinator (case 2) and its done: ${JSON.stringify(j1)}`);
  const ev = (j: string, m: string, text: string, withJob = true) => ({ ...(withJob ? { jobId: j } : {}), messageId: m, text: `message from agent-2 (${j}, ${m}): ${text}` });
  const m = mark();
  // a was reopened elsewhere: Dull's poll skips it (final), so only its event reads it again.
  fleetWrite(`${a.id}.json`, JSON.stringify({ ...JSON.parse(doneView(a, "FULL-A-DONE only the done text")), state: "open",
    messages: [{ id: "m-60", from: "agent-2", at: "2026-11-24T10:40:00Z", body: "FULL-A-REOPENED taking the new ask" }] }));
  fleetWrite(`${e.id}.json`, doneView(e, "FULL-E-DONE all green", [{ id: "m-40", from: "agent-3", at: "2026-11-24T10:25:00Z", body: "FULL-E-MSG it came with the done" }]));
  // f's done is read by the poll; the fake adapter holds its `files` (hold-files-<f>) until the events loop has handed out
  // f's message and dealt with e's before it: nobody may see f final without its full result meanwhile.
  const hold = fleetFile(`hold-files-${f.id}`);
  fs.writeFileSync(hold, "");
  try {
    filesOf(f, [{ path: SLOW_MD, text: "SLOW-MD read while the event came\n" }]);
    fleetWrite(`${f.id}.json`, doneView(f, `FULL-F-DONE notes in ${NOTES}/${SLOW_MD}`, [
      { id: "m-50", from: "agent-5", at: "2026-11-24T10:30:00Z", body: "FULL-F-MSG it came while the done was saved" },
    ]));
    await until(async () => fleetLog().includes(`files ${f.id}`), `the poll's files call for ${f.id}`, 10_000);
    fleetEvents([
      { jobId: "j-1", messageId: "m-1", text: "message from agent-4 (j-1, m-1): ready for review" },
      ev(b.id, "m-31", `FULL-B-LEAD the write-up is long. Detail: ${NOTES}/${MSG_MD}`),
      ev(b.id, "m-32", "FULL-B-LATER one more thing"),
      ev(b.id, "m-33", "FULL-B-AFTER-DONE one more finding"),
      ev(a.id, "m-60", "FULL-A-REOPENED taking the new ask", false),
      ev(e.id, "m-40", "FULL-E-MSG it came with the done"),
      ev(f.id, "m-50", "FULL-F-MSG it came while the done was saved"),
    ]);
    await until(async () => !fs.existsSync(fleetFile("events")) && wakeRows(sysRows(await events(id)), e).length > 0, `the events handed out and ${e.id}'s done wake`, 25_000);
    await pause(300);
    const held = jobOf(await task(id), f)!, heldWakes = wakeRows(sysRows(await events(id)), f);
    assert(held.state === "open" && !held.full && !heldWakes.length, `${f.id} while its full result is saved: ${JSON.stringify(held)}; wakes ${heldWakes.join(" | ")}`);
  } finally {
    fs.rmSync(hold, { force: true });
  }
  const rows = await until(async () => {
    const r = sysRows(await events(id));
    return wakeRows(r, b).some((x) => x.includes("FULL-B-LATER")) && wakeRows(r, f).length > 0 && givenRows(r, f, "m-50").length > 0 && r;
  }, `the new message's wake and ${f.id}'s done`, 25_000);
  const after = await task(id);
  const je = jobOf(after, e)!, we = wakeRows(rows, e);
  assert(we.length === 1 && je.full && we[0].includes(je.full.path) && we[0].includes("m-40") && !we.some((x) => x.includes(`(${e.id}, m-40)`)),
    `${e.id}'s wakes: ${we.join(" | ")}; full ${JSON.stringify(je.full)}`);
  assert(je.full!.messages.join() === "m-40" && je.heard?.includes("m-40") && fs.readFileSync(je.full!.path, "utf8").includes("FULL-E-MSG it came with the done"),
    `${e.id}: ${JSON.stringify(je)}`);
  const wb = wakeRows(rows, b);
  assert(wb.length === 2 && !wb.some((x) => x.includes(`(${b.id}, m-31)`)) && givenRows(rows, b, "m-31").length === 1 && jobOf(after, b)!.heard?.includes("m-32"),
    `${b.id}'s wakes: ${wb.join(" | ")}; m-31 rows ${givenRows(rows, b, "m-31").length}; heard ${jobOf(after, b)!.heard}`);
  assert(wb.filter((x) => x.includes(`(${b.id}, m-33)`)).length === 1 && !givenRows(rows, b, "m-33").length && jobOf(after, b)!.heard?.includes("m-33"),
    `${b.id}'s m-33 (saved again by fakefleet_status, not woken then): wakes ${wb.join(" | ")}; dropped ${givenRows(rows, b, "m-33").length}`);
  const ja = jobOf(after, a)!;
  assert(ja.state === "open" && wakeRows(rows, a).filter((x) => x.includes(`(${a.id}, m-60)`)).length === 1 && ja.heard?.includes("m-60"),
    `${a.id} reopened elsewhere (its event without jobId): ${JSON.stringify(ja)}; wakes ${wakeRows(rows, a).join(" | ")}`);
  const w1 = rows.filter((r) => r.split("\n").some((l) => l.startsWith('Fakefleet j-1 "') && l.includes("(j-1, m-1)")));
  assert(w1.length === 1 && givenRows(rows, j1, "m-1").length === 1, `j-1's m-1: ${w1.length} wakes, ${givenRows(rows, j1, "m-1").length} dropped`);
  const jf = jobOf(after, f)!, wf = wakeRows(rows, f);
  assert(wf.length === 1 && jf.full && wf[0].includes(jf.full.path) && wf[0].includes("m-50") && !wf.some((x) => x.includes(`(${f.id}, m-50)`)) &&
    givenRows(rows, f, "m-50").length === 1 && jf.heard?.includes("m-50") && jf.full.messages.join() === "m-50" && jf.full.files.join() === SLOW_MD,
    `${f.id}'s wakes: ${wf.join(" | ")}; m-50 rows ${givenRows(rows, f, "m-50").length}; ${JSON.stringify(jf)}`);
  for (const j of [je, jf])
    await until(async () => since(m).some((r) => r.kind === "main" && r.text.includes(`[Dull] Fakefleet ${j.id} "`) && r.text.includes(j.full!.path)), `${j.id}'s done wake delivered`, 20_000);
  assert(!since(m).some((r) => r.kind === "main" && r.text.includes(`(${f.id}, m-50)`)), `${f.id}'s m-50 event reached the coordinator`);
  await waitFor(id, ended, "the woken turns' end", 30_000);
  return `${e.id}: 1 done wake with m-40 folded; ${f.id}: 1 done wake, m-50 (came during its save) dropped; ${b.id}: m-31 dropped, m-32 and m-33 woke once (heard ${jobOf(after, b)!.heard?.join(",")}); ${a.id}: open again; j-1: m-1 again dropped`;
});

c("integrations: a job that ends done wakes with its branch on origin (Dull's gh check, FleetJob.origin); fakefleet_reopen refuses another task's job, says plainly when the adapter doesn't reopen it (exit 2: the job unchanged), then reopens it (doing, no full or origin) and its next done wakes once more; fakefleet_say passes the adapter's line", async () => {
  const id = fleetTask.id;
  const BRANCH = "feature/e2e-reopen";
  const ghCalls = () => fleetLog("gh-calls").filter((l) => l === `api repos/acme/website/branches/${BRANCH} --jq .commit.sha`).length;
  fleetWrite("branches", `${fs.readFileSync(fleetFile("branches"), "utf8")}acme/website ${BRANCH}\n`);
  await api("POST", `/api/tasks/${id}/message`, { text: `${send({ title: "E2E reopen", workBranch: BRANCH })}\n${reply("REOPEN-SENT")}` });
  const sent = await waitFor(id, (x) => ended(x) && !!x.fleet?.some((j) => j.title === "E2E reopen"), "the reopen job's send", 30_000);
  const r = sent.fleet!.find((j) => j.title === "E2E reopen")!;
  const origin = `branch ${BRANCH} is on origin at 0123456789a (Dull checked)`;
  const want = `[Dull] Fakefleet ${r.id} "E2E reopen": done · ${origin} · `;
  const doneWake = async (m: number, text: string) => {
    const req = await until(async () => since(m).find((x) => x.kind === "main" && x.text.includes(want) && x.text.includes(text)), `${r.id}'s done wake with ${text}`, 20_000);
    const wake = userTexts(req).map(unwrap).find((x) => x.includes(want)) ?? "";
    assert(wake.indexOf(text) > wake.indexOf(want), `${r.id}'s done wake: ${wake}`);
  };
  const m1 = mark();
  fleetWrite(`${r.id}.json`, doneView(r, "REOPEN-DONE-1 pushed the fix"));
  await doneWake(m1, "REOPEN-DONE-1");
  const done1 = await waitFor(id, (x) => ended(x) && jobOf(x, r)?.state === "done", "the done wake's turn end", 30_000);
  const j1 = jobOf(done1, r)!;
  assert(j1.origin?.branch === BRANCH && j1.origin.sha === "0123456789abcdef0123456789abcdef01234567" && !j1.origin.error && j1.full && ghCalls() === 1,
    `${r.id} done: ${JSON.stringify(j1)}; gh calls: ${fleetLog("gh-calls").join(" | ")}`);

  const other = (await state()).tasks.filter((t) => t.id !== id).flatMap((t) => t.fleet ?? []).find((j) => j.integration === FAKE);
  assert(other && fs.existsSync(fleetFile(`${other.id}.json`)), `another task's job: ${JSON.stringify(other)}`);
  const reopen = (text: string, jid = r.id) => callTool(`${P}reopen`, { id: jid, text });
  const result = (m: number, name: string, text: string) => until(async () => since(m).filter((x) => x.kind === "main").flatMap((x) => callsIn(x))
    .find((x) => x.name === `${P}${name}` && (x.input as { text?: string } | undefined)?.text === text && x.text), `${FAKE}_${name} "${text}"'s result`, 30_000);
  const reopens = () => fleetLog().filter((l) => l.startsWith("reopen "));
  fleetWrite("refuse-reopen", "E2E-REFUSED only agent-2 may reopen it");
  const a = mark();
  await api("POST", `/api/tasks/${id}/message`, {
    text: [
      reopen("E2E-REOPEN-OTHER take this one", other.id), reopen("E2E-REOPEN-A fix the review comments"),
      callTool(`${P}say`, { id: r.id, text: "E2E-SAY please reopen it" }), reply("REOPEN-REFUSED"),
    ].join("\n"),
  });
  const notOwn = await result(a, "reopen", "E2E-REOPEN-OTHER take this one");
  const refused = await result(a, "reopen", "E2E-REOPEN-A fix the review comments");
  const said = await result(a, "say", "E2E-SAY please reopen it");
  const afterA = await waitFor(id, ended, "the refused turn's end", 30_000);
  fs.rmSync(fleetFile("refuse-reopen"));
  assert(notOwn.error && notOwn.text.startsWith(`"${other.id}" isn't one of this task's ${FAKE}_send jobs (`), `another task's job: ${notOwn.text}`);
  assert(!refused.error && refused.text.startsWith(`Fakefleet didn't reopen ${r.id}: E2E-REFUSED only agent-2 may reopen it`) &&
    refused.text.includes(`${FAKE}_wait { ids: ["${r.id}"] }`), `refused: ${refused.text}`);
  assert(sysRows(await events(id)).includes(`Fakefleet ${r.id} not reopened: E2E-REFUSED only agent-2 may reopen it`), "no not-reopened row");
  assert(!said.error && said.text === `Sent on ${r.id}: Sent to the agent on ${r.id}` && fleetLog().includes(`say ${r.id} {"text":"E2E-SAY please reopen it"}`),
    `fakefleet_say: ${said.text}`);
  assert(reopens().join(" | ") === `reopen ${r.id} {"text":"E2E-REOPEN-A fix the review comments"}`, `the adapter's reopen calls: ${reopens().join(" | ")}`);
  const { seenAt: _s1, ...kept1 } = j1, { seenAt: _s2, ...keptA } = jobOf(afterA, r)!;
  assert(JSON.stringify(keptA) === JSON.stringify(kept1), `${r.id} after the refusal: ${JSON.stringify(jobOf(afterA, r))}`);

  const b = mark();
  await api("POST", `/api/tasks/${id}/message`, { text: `${reopen("E2E-REOPEN-B fix the review comments")}\n${reply("REOPENED")}` });
  const ok = await result(b, "reopen", "E2E-REOPEN-B fix the review comments");
  const afterB = await waitFor(id, ended, "the reopen turn's end", 30_000);
  assert(!ok.error && ok.text.startsWith(`Reopened ${r.id}: Reopened ${r.id}. Its changes and messages reach you as "[Dull] Fakefleet ${r.id}" messages.`),
    `reopened: ${ok.text}`);
  assert(reopens().length === 2 && reopens().at(-1) === `reopen ${r.id} {"text":"E2E-REOPEN-B fix the review comments"}`, `the adapter's reopen calls: ${reopens().join(" | ")}`);
  const j2 = jobOf(afterB, r)!;
  assert(j2.state === "doing" && !j2.full && !j2.origin && sysRows(await events(id)).includes(`Fakefleet ${r.id} reopened: E2E-REOPEN-B fix the review comments`),
    `${r.id} reopened: ${JSON.stringify(j2)}`);

  const m2 = mark();
  fleetWrite(`${r.id}.json`, doneView(r, "REOPEN-DONE-2 fixed the comments"));
  await doneWake(m2, "REOPEN-DONE-2");
  const done2 = await waitFor(id, (x) => ended(x) && jobOf(x, r)?.state === "done", "the second done wake's turn end", 30_000);
  const j3 = jobOf(done2, r)!;
  const wakes = wakeRows(sysRows(await events(id)), r);
  assert(wakes.length === 2 && wakes.every((w) => w.includes(origin)) && wakes[1].includes("REOPEN-DONE-2"), `${r.id}'s wakes: ${wakes.join(" | ")}`);
  assert(j3.origin?.sha && j3.origin.at !== j1.origin.at && j3.full && ghCalls() === 2, `${r.id} done again: ${JSON.stringify(j3)}; gh checks of its branch: ${ghCalls()}`);
  return `${r.id}: done wake "${origin}"; ${other.id} (another task's) refused; the adapter's refusal said plainly; reopened (doing), done again: ${wakes.length} done wakes, ${ghCalls()} gh checks`;
});

c("integrations: the owner's switch turns fakefleet off (kept in data/integrations.json) and on again", async () => {
  const off = await api<IntegrationInfo>("PATCH", `/api/integrations/${FAKE}`, { enabled: false });
  const saved = JSON.parse(fs.readFileSync(path.join(DATA, "integrations.json"), "utf8"));
  assert(!off.enabled && !off.on && off.state === "off" && saved.enabled?.[FAKE] === false, `off: ${JSON.stringify(off)}; saved ${JSON.stringify(saved)}`);
  await api("PATCH", `/api/integrations/${FAKE}`, { enabled: true });
  const on = await until(async () => (await integrationsNow()).find((i) => i.id === FAKE && i.state === "ready"), "fakefleet ready again", 15_000);
  return `off, then ${on.state} (${on.line})`;
}, false);

// ================= extensions: the extension seam (docs/EXTENSIONS.md), against fixtures/fake-extension =================
// DULL_EXTENSIONS = the fixtures folder: fake-extension/ has an index.ts and is loaded; broken-extension/ has one whose
// init throws, so it is left out and the owner is told; fake-integration/ (no index.ts) and gh.mjs (a file) are not
// extensions. Every other group runs with DULL_EXTENSIONS=off (harness.ts serverEnv).
group = "extensions";
const FAKE_EXT = "fake-extension";
groupOpts.set("extensions", { env: () => ({ DULL_EXTENSIONS: FIXTURES }) });
type FakeExtState = { count: number; initRan: boolean };
const EXT_EVENT = /event: ext\ndata: (.*)\n/;

c("extensions: the fake extension is loaded (init ran, AppState.ext) and the broken one left out, with a line in the Dull agent's thread; its routes answer under /api/x/<id> behind the cookie; publishExt sends SSE ext", async () => {
  const before = (await state()).ext;
  assert(before && Object.keys(before).join() === FAKE_EXT, `AppState.ext: ${JSON.stringify(before)}`);
  const s0 = before[FAKE_EXT] as FakeExtState;
  assert(s0.initRan && s0.count === 0, `its state: ${JSON.stringify(s0)}`);
  await api("GET", "/api/x/broken-extension/count", undefined, 404); // its init threw: not loaded
  const told = (await thread("dull")).flatMap((e) => (e.event.kind === "system" && e.event.text.includes("not loaded") ? [e.event.text] : []));
  const toldLine = "Extension broken-extension not loaded, so the server runs without it (a restart is refused until it loads): broken on purpose";
  assert(told.length > 0 && told.every((t) => t === toldLine), `the Dull agent's thread (one line per boot): ${JSON.stringify(told)}`);
  const anon = await fetch(`${BASE}/api/x/${FAKE_EXT}/count`);
  assert(anon.status === 401, `without the cookie: ${anon.status}`);
  assert((await api<{ count: number }>("GET", `/api/x/${FAKE_EXT}/count`)).count === 0, "GET count");
  await api("GET", "/api/x/fake-integration/count", undefined, 404); // a folder without an index.ts is no extension
  await api("GET", `/api/x/${FAKE_EXT}/nothing`, undefined, 404);
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 15_000);
  let buf = "";
  try {
    const r = await fetch(`${BASE}/api/stream`, { headers: { Cookie: cookie }, signal: ac.signal });
    const reader = r.body!.pipeThrough(new TextDecoderStream()).getReader();
    await reader.read(); // ": connected": the stream is open, so the bump's event reaches it
    await api("POST", `/api/x/${FAKE_EXT}/bump`);
    while (!EXT_EVENT.test(buf)) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += value;
    }
  } catch { /* timed out: asserted below */ } finally { clearTimeout(timer); ac.abort(); }
  const line = EXT_EVENT.exec(buf)?.[1];
  assert(line, "no ext event within 15 s of the bump");
  const sent = JSON.parse(line) as SseEventMap["ext"];
  const after = (await state()).ext?.[FAKE_EXT] as FakeExtState;
  assert(sent.id === FAKE_EXT && (sent.data as FakeExtState).count === 1 && after.count === 1, `event ${line}; state ${JSON.stringify(after)}`);
  return `AppState.ext.${FAKE_EXT} ${JSON.stringify(after)}; 401 without the cookie; SSE ext ${line}`;
}, false);

c("extensions: POST and PATCH /api/tasks hand `ext` to taskFields (400 for an unknown id and for its refusal, Task.ext set and cleared); Move to draft keeps it through draftFrom", async () => {
  const body = { title: "Ext fields", description: `${bash(waitForFile("never-ext.txt", 20))}\n${reply("NEVER")}`, projectId };
  const bad = async (method: string, url: string, ext: unknown) => {
    const r = await fetch(BASE + url, { method, headers: { "Content-Type": "application/json", Cookie: cookie }, body: JSON.stringify({ ...body, ext }) });
    assert(r.status === 400, `${method} ${url} ${JSON.stringify(ext)} -> ${r.status}`);
    return ((await r.json()) as { error: string }).error;
  };
  const tasksBefore = (await state()).tasks.length;
  const refusals = [
    await bad("POST", "/api/tasks", { nope: {} }), await bad("POST", "/api/tasks", [1]), await bad("POST", "/api/tasks", { [FAKE_EXT]: { label: 7 } }),
  ];
  assert(refusals[0].includes('"nope"') && refusals[1].includes("ext must be") && refusals[2] === "fake-extension: label must be text.", refusals.join(" | "));
  assert((await state()).tasks.length === tasksBefore, "a refused POST made a task");
  const plain = await api<Task>("POST", "/api/tasks", { ...body, title: "Ext none" });
  assert(plain.ext === undefined, `no ext asked: ${JSON.stringify(plain.ext)}`);
  let t = await api<Task>("POST", "/api/tasks", { ...body, ext: { [FAKE_EXT]: { label: " first " } } });
  assert(JSON.stringify(t.ext) === JSON.stringify({ [FAKE_EXT]: { label: "first" } }), `created: ${JSON.stringify(t.ext)}`);
  assert((await bad("PATCH", `/api/tasks/${t.id}`, { [FAKE_EXT]: {} })) === refusals[2], "PATCH refusal");
  t = await api<Task>("PATCH", `/api/tasks/${t.id}`, { ext: { [FAKE_EXT]: null } });
  assert(t.ext === undefined, `cleared: ${JSON.stringify(t.ext)}`);
  t = await api<Task>("PATCH", `/api/tasks/${t.id}`, { permissionMode: "auto", ext: { [FAKE_EXT]: { label: "kept" } } });
  t = await api<Task>("PATCH", `/api/tasks/${t.id}`, { title: "Ext fields 2" }); // a patch without `ext` leaves it
  assert(t.title === "Ext fields 2" && (t.ext?.[FAKE_EXT] as { label: string }).label === "kept", `patched: ${JSON.stringify(t.ext)}`);
  await api("POST", `/api/tasks/${t.id}/start`);
  await approveUntil(t.id, running("never-ext.txt"), "the long command runs");
  const stopped = await api<Task>("POST", `/api/tasks/${t.id}/stop`, {});
  assert(stopped.status === "stopped" && (stopped.ext?.[FAKE_EXT] as { label: string }).label === "kept", `stopped: ${stopped.status} ${JSON.stringify(stopped.ext)}`);
  const d = await api<Task>("POST", `/api/tasks/${t.id}/draft`);
  assert(d.status === "draft" && d.id !== t.id && JSON.stringify(d.ext) === JSON.stringify({ [FAKE_EXT]: { label: "kept", draftOf: t.id } }), `draft: ${JSON.stringify(d)}`);
  await api("DELETE", `/api/tasks/${plain.id}`, undefined, 204);
  return `400s: ${refusals.join(" | ")}; Task.ext set, cleared, kept by a patch without it; the draft: ${JSON.stringify(d.ext)}`;
});

/**
 * The cases of another file: an extension's own e2e groups (test/e2e/extensions/<id>/cases.ts, imported by e2e.ts when
 * present). `add` registers them with the `c` it is given; `serverEnv` makes the group's server env (e.g. DULL_EXTENSIONS);
 * `subscriber`: the CLI logs in with a fake OAuth token (plan limits only exist there).
 */
export function addGroup(
  name: string, serverEnv: (() => Record<string, string>) | null,
  add: (c: (name: string, fn: () => Promise<string>, agent?: boolean) => void) => void,
  opts: { subscriber?: boolean } = {},
) {
  groupOpts.set(name, { ...(serverEnv ? { env: serverEnv } : {}), ...opts });
  add((caseName, fn, agent = true) => cases.push({ group: name, name: caseName, fn, agent }));
}

// ---------- run one group (a child process of e2e.ts) ----------
export function assert(cond: unknown, msg: string): asserts cond { if (!cond) throw new Error(msg); }

/**
 * The net behind startOnDull: a Dull task of this group's server in its own worktree has one of the real repo. The case
 * fails, and a hard stop has the server remove the tree (agent.ts cleanUp: links out of it, e.g. a node_modules junction,
 * are unlinked before git removes it, then its branch goes). "" = none.
 */
const leaked = new Set<string>();
async function realRepoLeaks(): Promise<string> {
  const st = await state().catch(() => null); // a case may leave its server down
  const self = st?.projects.find((p) => p.name === "Dull");
  const out: string[] = [];
  for (const t of st?.tasks.filter((x) => x.projectId === self?.id && inOwnWorktree(x) && !leaked.has(x.id)) ?? []) {
    leaked.add(t.id);
    const at = t.worktreeAt ?? (await until(async () => (await task(t.id)).worktreeAt, "the tree being made", 15_000).catch(() => undefined));
    await api("POST", `/api/tasks/${t.id}/stop`, { hard: true }).catch(() => {});
    const gone = !at || (await until(async () => !(await task(t.id)).worktreeAt, "its removal", 30_000).then(() => true, () => false));
    out.push(`"${t.title}" got a worktree of the real repo (${at?.path ?? "never made"}): ${gone ? "removed by its hard stop" : "NOT removed (unlink its node_modules junction before git worktree remove)"}`);
  }
  return out.join("; ");
}

/** Runs the group's cases in order; E2E_ONLY=<text> keeps only the cases whose name holds it (core keeps its sign-in). */
export async function runGroup(name: string) {
  const mine = cases.filter((k) => k.group === name);
  const only = process.env.E2E_ONLY;
  const selected = only ? mine.filter((k, i) => (name === "core" && i < 2) || k.name.includes(only)) : mine;
  const t0 = Date.now();
  const opts = groupOpts.get(name);
  await startGroup({ subscriber: opts?.subscriber, env: opts?.env?.() });
  if (name !== "core") await setup();
  let failed = 0;
  for (const k of selected) {
    const m0 = mark();
    const c0 = Date.now();
    let ok = false;
    let info = "";
    try { info = await k.fn(); ok = true; } catch (e: any) { info = e?.message ?? String(e); failed++; }
    const leak = await realRepoLeaks();
    if (leak) { if (ok) failed++; ok = false; info = `REAL REPO: ${leak}; ${info}`; }
    checkTranscripts();
    const requests = mark() - m0;
    if (k.agent && requests === 0 && !ok) info += " (the fake model saw no request)";
    console.log(`E2E-CASE ${JSON.stringify({ group: name, name: k.name, ok, info, ms: Date.now() - c0, requests })}`);
    if (k.agent && requests === 0 && ok) stop(`"${k.name}" started an agent, but the fake model saw no request (did an agent reach another endpoint?)`);
  }
  console.log(`E2E-GROUP ${JSON.stringify({ group: name, ms: Date.now() - t0, requests: fake.requests.length, kept: failed ? { data: DATA, project: PROJ } : null })}`);
  if (process.env.E2E_DUMP) fs.writeFileSync(path.join(process.env.E2E_DUMP, `${name}.json`), JSON.stringify(fake.requests, null, 1)); // what the model was asked
  await killTree(mac.runner);
  killAll();
  await fake.close();
  if (!failed) removeTemp();
  process.exit(0);
}
