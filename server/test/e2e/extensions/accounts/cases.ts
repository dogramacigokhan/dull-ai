// The accounts extension's e2e groups (e2e.ts imports this file when it is there).
// accounts: a second Claude account (Work), switching a task's account, a Main job. accounts-limits: plan limits with two
// accounts (a subscriber group: the CLI logs in with a fake OAuth token): Auto's switches near and at a limit, a pinned
// task's wait, Main's reserve. Both servers load the extensions in server/src/extensions (DULL_EXTENSIONS) and keep the
// fake model's env in an account's sessions (DULL_E2E_ACCOUNT_ENV). The one-login limit cases are the core's (cases.ts).
import fs from "node:fs";
import path from "node:path";
import type { AppState, LoginStatus, Task } from "../../../../../shared/types.ts";
import type { ClaudeAccount, AccountsState, AccountsTask, MainJob } from "../../../../../shared/extensions/accounts/types.ts";
import { ACCOUNTS_EXT } from "../../../../../shared/extensions/accounts/accounts.ts";
import {
  addGroup, answeredSince, assert, atReset, callsIn, goFile, lastMain, mainSince, offered, refusedSince, resetPassed, rowText, userTexts,
  waitingTask, wokeWithNote, writeFile,
} from "../../cases.ts";
import { textOf, type FakeRequest } from "../../fakeModel.ts";
import {
  addConfigDir, api, approveUntil, askedWith, bash, callTool, events, fake, finished, kinds, MAIN_DEVICE, mark, pause, PROJ, projectId, read,
  reply, running, seedDevice, SERVER_DIR, since, state, statusRows, sys, tempDir, thread, until, waitFor, waitForFile,
} from "../../harness.ts";

const API = `/api/x/${ACCOUNTS_EXT}`;
/** Both groups' server env: this extension loaded, the fake model's env kept in an account's sessions. */
const accountsEnv = () => ({ DULL_EXTENSIONS: path.join(SERVER_DIR, "src", "extensions"), DULL_E2E_ACCOUNT_ENV: "keep" });
/** The task's account fields (Task.ext.accounts; {} with none). */
const acct = (t: Pick<Task, "ext">): AccountsTask => (t.ext?.[ACCOUNTS_EXT] ?? {}) as AccountsTask;
/** The account list (AppState.ext.accounts). */
const accountsIn = (s: AppState): ClaudeAccount[] => (s.ext?.[ACCOUNTS_EXT] as AccountsState | undefined)?.accounts ?? [];
const accountOf = (id: string) => state().then((s) => accountsIn(s).find((a) => a.id === id)!);
const qa = { id: "", dir: "", device: "" };
/** The request came from a CLI on that account's folder: its device id, set up front for each folder (seedDevice). */
function onAccount(r: FakeRequest | undefined, accountId: string): boolean {
  const device = accountId === "main" ? MAIN_DEVICE : accountId === qa.id ? qa.device : "";
  return !!device && r?.device === device;
}
const NOTE_FROM = (from: string, to: string) => `[Dull] Your Claude account changed from ${from} to ${to}`;
const firstOn = (from: number, accountId: string) => since(from).find((r) => r.kind === "main" && onAccount(r, accountId));
const rowsOf = (id: string) => events(id).then((ev) => sys(ev, "").map(rowText));
const accountRows = (rows: string[]) => rows.filter((r) => /ccount|^Switched|^Pinned|^Auto may|interrupted the turn|for the switch/.test(r)).join(" | ");
function sessionFile(dir: string, sessionId: string): string | null {
  const root = path.join(dir, "projects");
  const f = (fs.readdirSync(root, { recursive: true }) as string[]).find((x) => x.endsWith(`${sessionId}.jsonl`));
  return f ? path.join(root, f) : null;
}

async function ensureWork() {
  if (qa.id) return;
  const dir = tempDir("work");
  addConfigDir(dir);
  const device = seedDevice(dir);
  let a = await api<ClaudeAccount>("POST", `${API}/accounts`, { name: "Work", configDir: dir });
  // `claude auth status` has 10 s; with every group running in parallel it can time out: check again (twice at most)
  for (let i = 0; i < 2 && a.status.error === "The login check timed out."; i++) a = await api<ClaudeAccount>("POST", `${API}/accounts/${a.id}/check`);
  assert(a.status.login === "ok" && !a.status.issues.length, `Work's login: ${JSON.stringify(a.status)}`);
  assert(a.useInAuto === false, "a new account didn't start outside Auto");
  // the cases rely on Work in Auto: Auto at idle stays on Work, the near-limit switch, the limit move, Main's reserve
  await api("PATCH", `${API}/accounts/${a.id}`, { useInAuto: true });
  assert(fs.lstatSync(path.join(dir, "projects")).isSymbolicLink(), "Work's projects is not a link to the main folder's");
  // the server's own login: read again by POST /api/login/check, shown as AppState.login; the Main account's status is its copy
  const login = await api<LoginStatus>("POST", "/api/login/check");
  const s = await state();
  assert(login.login !== "checking" && !!login.checkedAt && JSON.stringify(s.login) === JSON.stringify(login), `the login: ${JSON.stringify([login, s.login])}`);
  const main = accountsIn(s).find((x) => x.id === "main");
  assert(JSON.stringify(main?.status) === JSON.stringify({ ...login, issues: [] }), `Main's status is not the login: ${JSON.stringify(main?.status)}`);
  Object.assign(qa, { id: a.id, dir, device });
}

/** Tools a session off Main never has: its own Artifact and ArtifactComments calls are routed to Main instead. */
const NOT_OFF_MAIN = (name: string) => ["ArtifactData", "ArtifactCheck"].includes(name) || name.startsWith("mcp__claude_ai_");

// ================= accounts: a second Claude account (Work), switching a task's account =================
addGroup("accounts", accountsEnv, (c) => {
  c("accounts: a next switch at idle closes the session; the next message resumes the same session on Work", async () => {
    await ensureWork();
    let t = await api<Task>("POST", "/api/tasks", { title: "Idle switch", projectId, description: reply("IDLE-FIRST") });
    await api("POST", `/api/tasks/${t.id}/start`);
    t = await waitFor(t.id, (x) => finished(x) && x.lastText.includes("IDLE-FIRST"), "the first turn's end");
    const sessionId = t.sessionId!;
    const before = fake.requests.findLast((r) => r.kind === "main" && r.session === sessionId);
    assert(acct(t).accountId === "main" && !acct(t).lock && onAccount(before, "main"), `account at the first open: ${acct(t).accountId} lock ${acct(t).lock}`);
    await api("POST", `${API}/tasks/${t.id}/account`, { to: "acc_nope" }, 400);
    const sw = await api<Task>("POST", `${API}/tasks/${t.id}/account`, { to: qa.id });
    const rows = await rowsOf(t.id);
    const info = `rows [${accountRows(rows)}]`;
    assert(acct(sw).accountId === qa.id && acct(sw).lock === true && !acct(sw).switch, `after the request: ${JSON.stringify({ a: acct(sw).accountId, l: acct(sw).lock, s: acct(sw).switch })}`);
    assert(rows.includes("Account switch to Work requested · next good moment · Picked by the owner") && rows.includes("Switched from Main to Work · Picked by the owner"), info);
    const coordinator = (await state()).agents.find((a) => a.id === `task:${t.id}`);
    assert(coordinator?.status === "asleep", `the session didn't close: coordinator ${coordinator?.status}`);
    const again = await api<Task>("POST", `${API}/tasks/${t.id}/account`, { to: qa.id });
    assert(!acct(again).switch && acct(again).accountId === qa.id && (await rowsOf(t.id)).length === rows.length, `Work picked again: ${JSON.stringify(acct(again).switch)}`);
    const auto = await api<Task>("POST", `${API}/tasks/${t.id}/account`, { to: "auto" });
    assert(!acct(auto).lock && acct(auto).accountId === qa.id && (await rowsOf(t.id)).includes("Auto may move this task again"), `Auto at idle (Work has room, so it stays): ${JSON.stringify({ a: acct(auto).accountId, l: acct(auto).lock })}`);
    await api("DELETE", `${API}/tasks/${t.id}/account-switch`, undefined, 400);
    const file = sessionFile(qa.dir, sessionId);
    assert(file, `no ${sessionId}.jsonl under Work's projects link`);
    const size0 = fs.statSync(file).size;
    await pause(3000); // the closed CLI exits; a message before that would ride along with the switch note (1.5 s was short under load)
    const m = mark();
    await api("POST", `/api/tasks/${t.id}/message`, { text: reply("IDLE-RESUMED") });
    t = await waitFor(t.id, (x) => finished(x) && x.lastText.includes("IDLE-RESUMED"), "the resumed turn");
    const first = since(m).find((r) => r.kind === "main");
    const firstText = userTexts(first).join("\n");
    assert(t.sessionId === sessionId && first?.session === sessionId, `session ${t.sessionId} (fake ${first?.session}) vs ${sessionId}`);
    assert(onAccount(first, qa.id), `the resumed CLI isn't on Work's folder: device ${first?.device} (main ${MAIN_DEVICE})`);
    assert(firstText.includes("You just woke up") && !firstText.includes("[Dull] Your Claude account changed"), `the resume's first message: ${firstText.slice(0, 300)}`);
    const size1 = fs.statSync(file).size;
    assert(size1 > size0, `the transcript didn't grow: ${size0} -> ${size1}`);
    return `${info}; asleep; the next message resumed ${sessionId.slice(0, 8)}… on Work (transcript ${size0} -> ${size1} bytes)`;
  });

  c("accounts: a now switch mid-turn interrupts, closes and resumes on Work with the switch note", async () => {
    await ensureWork();
    const draft = await api<Task>("POST", "/api/tasks", {
      title: "Now switch", projectId,
      description: [bash(waitForFile("acc-now-go.txt", 60)), bash("node -e \"require('fs').writeFileSync('acc-now.txt', 'after')\""), reply("NOW-DONE")].join("\n"),
    });
    const id = draft.id;
    await api("PATCH", `/api/tasks/${id}`, { permissionMode: "auto" });
    await api("POST", `/api/tasks/${id}/start`);
    const busy = await approveUntil(id, running("acc-now-go.txt"), "the wait runs on Main");
    const sessionId = busy.sessionId ?? (await waitFor(id, (x) => !!x.sessionId, "the session id")).sessionId!; // under load the tool can run before the id is saved
    assert(onAccount(fake.requests.findLast((r) => r.kind === "main" && r.session === sessionId), "main"), "the first session isn't on Main's folder");
    // "next" in a busy turn: it waits for the turn's end
    const next = acct(await api<Task>("POST", `${API}/tasks/${id}/account`, { to: qa.id }));
    assert(next.switch?.when === "next" && next.switch.phase === "pending" && next.accountId === "main", `next: ${JSON.stringify(next.switch)}`);
    const m = mark();
    const t0 = Date.now();
    const now = acct(await api<Task>("POST", `${API}/tasks/${id}/account`, { to: qa.id, when: "now" }));
    assert(now.switch?.when === "now" && now.switch.requestedAt === next.switch.requestedAt, `now: ${JSON.stringify(now.switch)}`);
    await api("POST", `/api/tasks/${id}/message`, { text: "E2E-HELD: a message sent during the switch." });
    const d = await waitFor(id, (x) => finished(x) && x.lastText.includes("NOW-DONE"), "the resumed session finishes");
    const ev = await events(id);
    const rows = sys(ev, "").map(rowText);
    const at = (prefix: string) => ev.find((e) => e.event.kind === "system" && rowText(e).startsWith(prefix))?.seq ?? -1;
    const info = `rows [${accountRows(rows)}]; ${Date.now() - t0}ms from "now"`;
    assert(rows.includes("Account switch to Work requested · next good moment · Picked by the owner") && rows.includes("Account switch to Work requested · now · Picked by the owner"), info);
    assert(at("The app interrupted the turn to switch to Work") > 0 && at("Switched from Main to Work · Picked by the owner") > at("The app interrupted the turn"), info);
    const between = ev.filter((e) => e.seq > at("The app interrupted the turn") && e.seq < at("Switched from Main to Work"));
    assert(!between.some((e) => e.event.kind === "result" || e.event.kind === "status"), `the interrupted turn wasn't quiet: ${kinds(between)}; ${info}`);
    const resumed = firstOn(m, qa.id);
    const note = userTexts(resumed);
    assert(resumed?.session === sessionId && d.sessionId === sessionId, `session ${d.sessionId} (fake ${resumed?.session}) vs ${sessionId}; ${info}`);
    assert(note[0]?.startsWith(NOTE_FROM("Main", "Work")), `the resumed session's first message: ${note.join(" / ").slice(0, 400)}; ${info}`);
    assert(note.join("\n").includes("E2E-HELD"), `the message sent during the switch didn't reach the resumed session: ${note.join(" / ").slice(0, 400)}`);
    assert(read("acc-now.txt") === "after" && acct(d).accountId === qa.id && acct(d).lock && !acct(d).switch, `after: file ${read("acc-now.txt")}, account ${acct(d).accountId}, ${JSON.stringify(acct(d).switch)}`);
    return `${info}; resumed ${sessionId.slice(0, 8)}… on Work with the note + the held message; the work went on (${d.status})`;
  });

  c("accounts: the coordinator's switch_account is refused on a pinned task, allowed once unpinned", async () => {
    await ensureWork();
    const ask = callTool("mcp__dull__switch_account", { to: "main", when: "next", reason: "e2e" });
    const draft = await api<Task>("POST", "/api/tasks", { title: "Pinned", projectId, ext: { [ACCOUNTS_EXT]: { accountId: qa.id } }, description: `${ask}\n${reply("PINNED-FIRST")}` });
    const id = draft.id;
    assert(acct(draft).accountId === qa.id && acct(draft).lock === true, `a new task on Work: ${acct(draft).accountId} lock ${acct(draft).lock}`);
    const m = mark();
    await api("POST", `/api/tasks/${id}/start`);
    let t = await waitFor(id, (x) => finished(x) && x.lastText.includes("PINNED-FIRST"), "the refused turn");
    const sessionId = t.sessionId!;
    const refusedResult = since(m).some((r) => r.messages.some((x) => typeof x.content !== "string" &&
      x.content.some((b) => b.type === "tool_result" && b.is_error && textOf(b.content).includes("pinned this task to Work"))));
    let rows = await rowsOf(id);
    assert(onAccount(since(m).find((r) => r.kind === "main"), qa.id), "the pinned task didn't open on Work's folder");
    assert(refusedResult, "switch_account's error result (pinned) never reached the model");
    assert(rows.includes("Account switch refused: The owner pinned this task to Work: it stays there.") && acct(t).accountId === qa.id && !acct(t).switch, `rows [${accountRows(rows)}]`);
    const unpinned = await api<Task>("PATCH", `/api/tasks/${id}`, { ext: { [ACCOUNTS_EXT]: { lock: false } } });
    assert(!acct(unpinned).lock && (await rowsOf(id)).includes("Auto may move this task again"), `unpinned: ${acct(unpinned).lock}`);
    const m2 = mark();
    await api("POST", `/api/tasks/${id}/message`, { text: `${ask}\n${reply("UNPINNED-ASKED")}` });
    t = await waitFor(id, (x) => acct(x).accountId === "main" && finished(x) && !!firstOn(m2, "main"), "the switch to Main and the resumed turn");
    rows = await rowsOf(id);
    const info = `rows [${accountRows(rows)}]`;
    const resumed = firstOn(m2, "main");
    assert(askedWith(since(m2), "Requested. Dull switches when your turn ends").length > 0, `switch_account's answer never reached the model; ${info}`);
    assert(rows.includes("Account switch to Main requested by the coordinator · next good moment · e2e") && rows.includes("Switched from Work to Main · e2e"), info);
    assert(resumed?.session === sessionId && t.sessionId === sessionId && userTexts(resumed)[0]?.startsWith(NOTE_FROM("Work", "Main")),
      `the session on Main: ${resumed?.session} vs ${sessionId}; first message ${userTexts(resumed).join(" / ").slice(0, 300)}`);
    assert(!acct(t).lock && !acct(t).switch && t.lastText.includes("UNPINNED-ASKED"), `after: lock ${acct(t).lock}, ${JSON.stringify(acct(t).switch)}, "${t.lastText}"`);
    return `${info}; resumed on Main with the note (${t.status})`;
  });

  c("accounts: a next switch in a busy turn never asks the coordinator; it lands at the turn's end and the next message runs on Work", async () => {
    await ensureWork();
    const draft = await api<Task>("POST", "/api/tasks", {
      title: "Quiet switch", projectId,
      description: [
        bash(waitForFile("acc-quiet-go.txt", 60)),
        callTool("mcp__dull__report_progress", { stepId: "task", status: "active", bullets: ["quiet probe"], etaMinutes: 1 }),
        reply("QUIET-FIRST"),
      ].join("\n"),
    });
    const id = draft.id;
    await api("PATCH", `/api/tasks/${id}`, { permissionMode: "auto" });
    await api("POST", `/api/tasks/${id}/start`);
    const busy = await approveUntil(id, running("acc-quiet-go.txt"), "the wait runs on Main");
    const sessionId = busy.sessionId ?? (await waitFor(id, (x) => !!x.sessionId, "the session id")).sessionId!; // under load the tool can run before the id is saved
    const m = mark();
    const next = acct(await api<Task>("POST", `${API}/tasks/${id}/account`, { to: qa.id }));
    assert(next.switch?.phase === "pending" && next.accountId === "main", `next: ${JSON.stringify(next.switch)}`);
    fs.writeFileSync(path.join(PROJ, "acc-quiet-go.txt"), "go");
    let t = await waitFor(id, (x) => finished(x) && acct(x).accountId === qa.id && !acct(x).switch, "the switch at the turn's end");
    const ev = await events(id);
    const info = `rows [${accountRows(sys(ev, "").map(rowText))}]`;
    const result = ev.find((e) => e.event.kind === "result" && e.event.text.includes("QUIET-FIRST"))?.seq ?? -1;
    const switched = ev.find((e) => e.event.kind === "system" && rowText(e) === "Switched from Main to Work · Picked by the owner")?.seq ?? -1;
    const confirmed = since(m).some((r) => r.answer.kind === "call" && r.answer.name === "mcp__dull__confirm_account_switch");
    assert(!askedWith(since(m), "[Dull] Account switch").length && !confirmed, `the coordinator was asked to get ready; ${info}`);
    assert(result > 0 && switched > result, `the switch didn't land after the turn's end (result ${result}, switched ${switched}); ${info}`);
    await pause(1500); // the closed CLI exits
    const m2 = mark();
    await api("POST", `/api/tasks/${id}/message`, { text: reply("QUIET-AFTER") });
    t = await waitFor(id, (x) => finished(x) && x.lastText.includes("QUIET-AFTER"), "the next message's turn");
    const resumed = firstOn(m2, qa.id);
    assert(resumed?.session === sessionId && t.sessionId === sessionId, `the next message on Work: ${resumed?.session} vs ${sessionId}; ${info}`);
    return `${info}; no ask, switched after the turn's end, the next message resumed ${sessionId.slice(0, 8)}… on Work (${t.status})`;
  });

  c("accounts: a now switch cancelled while the app interrupts the turn: that turn ends quietly, the coordinator carries on in the same session on Main", async () => {
    await ensureWork();
    const draft = await api<Task>("POST", "/api/tasks", {
      title: "Cancel switch", projectId,
      description: [bash(waitForFile("acc-cancel-go.txt", 60)), bash("node -e \"require('fs').writeFileSync('acc-cancel.txt', 'after')\""), reply("CANCEL-DONE")].join("\n"),
    });
    const id = draft.id;
    await api("PATCH", `/api/tasks/${id}`, { permissionMode: "auto" });
    await api("POST", `/api/tasks/${id}/start`);
    const busy = await approveUntil(id, running("acc-cancel-go.txt"), "the wait runs on Main");
    const sessionId = busy.sessionId ?? (await waitFor(id, (x) => !!x.sessionId, "the session id")).sessionId!; // under load the tool can run before the id is saved
    const m = mark();
    await api("POST", `${API}/tasks/${id}/account`, { to: qa.id, when: "now" });
    // right away: before the interrupted turn's result comes back (if that result wins the race, the switch happened: 400)
    let late = "";
    const cancelled = await api<Task>("DELETE", `${API}/tasks/${id}/account-switch`).catch((e: Error) => {
      if (!e.message.includes("-> 400")) throw e;
      late = e.message;
      return null;
    });
    if (!cancelled) {
      const d = await waitFor(id, (x) => finished(x) && x.lastText.includes("CANCEL-DONE"), "the switched task goes on");
      const rows = await rowsOf(id);
      const info = `rows [${accountRows(rows)}]`;
      const resumed = firstOn(m, qa.id);
      assert(late.includes("No account switch is pending"), `the cancel: ${late}`);
      assert(rows.includes("Switched from Main to Work · Picked by the owner") && !rows.some((r) => r.includes("cancelled")), info);
      assert(resumed?.session === sessionId && d.sessionId === sessionId && userTexts(resumed)[0]?.startsWith(NOTE_FROM("Main", "Work")),
        `the session on Work: ${resumed?.session} vs ${sessionId}; first message ${userTexts(resumed).join(" / ").slice(0, 300)}; ${info}`);
      assert(acct(d).accountId === qa.id && acct(d).lock && !acct(d).switch && read("acc-cancel.txt") === "after",
        `after: ${acct(d).accountId} lock ${acct(d).lock} ${JSON.stringify(acct(d).switch)} file ${read("acc-cancel.txt")}`);
      return `cancel path not exercised (the result came first); ${info}; resumed on Work with the note (${d.status})`;
    }
    assert(!acct(cancelled).switch && acct(cancelled).accountId === "main", `cancelled: ${acct(cancelled).accountId} ${JSON.stringify(acct(cancelled).switch)}`);
    const d = await waitFor(id, (x) => finished(x) && x.lastText.includes("CANCEL-DONE"), "the task goes on");
    const ev = await events(id);
    const rows = sys(ev, "").map(rowText);
    const interruptedAt = ev.find((e) => e.event.kind === "system" && rowText(e).startsWith("The app interrupted the turn to switch to Work"))?.seq ?? -1;
    const info = `rows [${accountRows(rows)}]`;
    assert(interruptedAt > 0 && rows.includes("Account switch to Work cancelled by the owner") && !rows.some((r) => r.startsWith("Switched")), info);
    const results = ev.filter((e) => e.seq > interruptedAt && e.event.kind === "result");
    const failed = statusRows(ev.filter((e) => e.seq > interruptedAt)).filter((r) => r.startsWith("failed"));
    assert(results.length === 1 && !failed.length, `the interrupted turn wasn't quiet: ${results.length} results after the interrupt, ${failed.join(" | ")}; ${info}`);
    const told = since(m).find((r) => r.kind === "main" && userTexts(r).some((x) => x.includes("[Dull] The account switch to Work was cancelled. Carry on.")));
    assert(told?.session === sessionId && onAccount(told, "main"), `the cancel note: session ${told?.session} vs ${sessionId}, device ${told?.device}; ${info}`);
    assert(d.sessionId === sessionId && acct(d).accountId === "main" && !acct(d).switch && read("acc-cancel.txt") === "after", `after: ${d.sessionId} ${acct(d).accountId} ${JSON.stringify(acct(d).switch)} file ${read("acc-cancel.txt")}`);
    return `${info}; told to carry on, the work went on in the same session on Main (${d.status})`;
  });


  c("accounts: a task on Work asks Main for a page job: Work's session has no connector tools or ArtifactData but has main_job and the routed-pages line; the job opens on Main with only its tools and returns; the thread shows the row", async () => {
    await ensureWork();
    const html = path.join(tempDir("page"), "page.html");
    fs.writeFileSync(html, "<!doctype html><title>E2E page</title><p>MAIN-JOB-PAGE</p>");
    const notGiven = path.join(PROJ, "CLAUDE.md");
    const instruction = [
      callTool("Read", { file_path: html }),
      callTool("Read", { file_path: notGiven }),
      bash("echo MAIN-JOB-BASH"),
      reply("Did: published a page\\nhttps://claude.ai/artifact/e2e"),
    ].join("\n");
    const ask = callTool("mcp__dull__main_job", { kind: "page", instruction, files: [html] });
    const draft = await api<Task>("POST", "/api/tasks", { title: "Main job", projectId, ext: { [ACCOUNTS_EXT]: { accountId: qa.id } }, description: `${ask}\n${reply("MAIN-JOB-ASKED")}` });
    const id = draft.id;
    const m = mark();
    await api("POST", `/api/tasks/${id}/start`);
    const t = await approveUntil(id, (x) => finished(x) && x.lastText.includes("MAIN-JOB-ASKED"), "the coordinator's turn with the Main job");
    const mine = since(m).filter((r) => r.kind === "main" && r.session === t.sessionId);
    const job = since(m).filter((r) => r.kind === "main" && r.system.includes("# Main job"));
    const coordTools = [...new Set(mine.flatMap(offered))];
    const jobTools = [...new Set(job.flatMap(offered))];
    const info = `coordinator ${mine.length} requests, job ${job.length} (tools ${jobTools.join(",")})`;
    assert(mine.length && mine.every((r) => onAccount(r, qa.id)), `the coordinator isn't on Work's folder: ${mine.map((r) => r.device.slice(0, 8))}; ${info}`);
    assert(coordTools.includes("mcp__dull__main_job") && !coordTools.some(NOT_OFF_MAIN), `Work's tools: ${coordTools.join(",")}`);
    assert(mine[0].system.includes("call Artifact and ArtifactComments as usual; Dull runs each call on Main") && mine[0].system.includes("for exactly those steps call mcp__dull__main_job"),
      "Work's prompt has no routed-pages and main_job line");
    assert(job.length && job.every((r) => onAccount(r, "main") && r.session !== t.sessionId) && new Set(job.map((r) => r.session)).size === 1,
      `the job isn't one session on Main's folder: ${job.map((r) => `${r.session.slice(0, 8)}/${r.device.slice(0, 8)}`)}; ${info}`);
    assert(jobTools.includes("Read") && jobTools.every((n) => ["Read", "ToolSearch", "Artifact", "ArtifactComments"].includes(n)), `the job's tools: ${jobTools.join(",")}`);
    const calls = callsIn(job.at(-1));
    const [given, other, sh] = calls;
    const callsInfo = calls.map((x) => `${x.name}${x.error ? " (error)" : ""}: ${x.text.slice(0, 120)}`).join(" | ");
    assert(calls.length === 3 && given.name === "Read" && !given.error && given.text.includes("MAIN-JOB-PAGE"), `the Read of the given file: ${callsInfo}`);
    assert(other.name === "Read" && other.error && other.text.includes(`${notGiven} is not in your files`), `the Read of a file it wasn't given: ${callsInfo}`);
    assert(sh.name === "Bash" && sh.error && !sh.text.includes("MAIN-JOB-BASH"), `the job's Bash call: ${callsInfo}`);
    const answer = callsIn(mine.at(-1)).find((x) => x.name === "mcp__dull__main_job");
    assert(answer && !answer.error && answer.text.trim() === "Did: published a page\nhttps://claude.ai/artifact/e2e", `main_job's result: ${JSON.stringify(answer)}`);
    const rows = (await events(id)).flatMap((e) => ((e.event.kind === "ext" && e.event.ext === ACCOUNTS_EXT && e.event.type === "main_job") ? [e.event.data as MainJob] : []));
    const [start, end] = rows;
    assert(rows.length === 2 && start.status === "running" && end.status === "done" && end.id === start.id, `rows: ${JSON.stringify(rows)}`);
    assert(end.kind === "page" && end.model === "haiku" && end.outcome === "published a page" && !!end.finishedAt, `the done row: ${JSON.stringify(end)}`);
    const inThread = (await thread(`task:${id}`)).flatMap((e) => ((e.event.kind === "ext" && e.event.ext === ACCOUNTS_EXT && e.event.type === "main_job") ? [(e.event.data as MainJob).status] : []));
    assert(inThread.join(",") === "running,done", `the coordinator's thread: main_job rows ${inThread.join(",")}`);
    assert(acct(t).accountId === qa.id && acct(t).lock && t.status !== "failed", `the task after: ${acct(t).accountId} lock ${acct(t).lock} ${t.status}`);

    const m2 = mark();
    const onMain = await api<Task>("POST", "/api/tasks", { title: "No Main job on Main", projectId, ext: { [ACCOUNTS_EXT]: { accountId: "main" } }, description: reply("MAIN-NO-JOB") });
    await api("POST", `/api/tasks/${onMain.id}/start`);
    const d = await approveUntil(onMain.id, (x) => finished(x) && x.lastText.includes("MAIN-NO-JOB"), "the task on Main");
    const mainReqs = since(m2).filter((r) => r.kind === "main" && r.session === d.sessionId);
    const mainTools = [...new Set(mainReqs.flatMap(offered))];
    assert(mainReqs.length && mainReqs.every((r) => onAccount(r, "main")), "the task on Main isn't on Main's folder");
    assert(!mainTools.includes("mcp__dull__main_job") && mainReqs[0].system.includes("- Artifacts: to give the owner a page") && !mainReqs[0].system.includes("Dull runs each call on"),
      `Main's tools: ${mainTools.join(",")}`);
    const listed = (tools: string[]) => (tools.includes("Artifact") ? "yes" : "no (the fake)");
    return `${info}; job calls: ${callsInfo}; rows running -> done "${end.outcome}"; Artifact listed on Work: ${listed(coordTools)}; on Main: no main_job, Artifact listed: ${listed(mainTools)}`;
  });
});

// ================= accounts-limits: plan limits and Auto with two accounts (a subscriber group) =================
// The limit check reads the plan meters every 2 s (a minute in use), as in the core's limits group
addGroup("accounts-limits", () => ({ ...accountsEnv(), DULL_LIMIT_CHECK_S: "2" }), (c) => {
  let near!: Task;
  c("limits: near the limit: a warning at 92% on Main asks Auto for a next switch to Work, done at the turn's end", async () => {
    await api("PATCH", `/api/projects/${projectId}`, { exclusive: false }); // as in the core's limits group: tasks run side by side
    await ensureWork();
    const resetS = fake.warn(MAIN_DEVICE, 0.92, Date.now() + 8000); // a loaded run starts the task seconds later: room for its turn
    const draft = await api<Task>("POST", "/api/tasks", { title: "Near limit", projectId, description: reply("NEAR-FIRST") });
    await api("PATCH", `/api/tasks/${draft.id}`, { permissionMode: "auto" });
    await api("POST", `/api/tasks/${draft.id}/start`);
    near = await waitFor(draft.id, (x) => finished(x) && acct(x).accountId === qa.id && !acct(x).switch, "the switch to Work at the turn's end", 20_000);
    const rows = await rowsOf(near.id);
    const first = fake.requests.find((r) => r.session === near.sessionId && r.kind === "main");
    const w = (await accountOf("main")).usage.windows.five_hour;
    const info = `rows [${accountRows(rows)}]`;
    assert(onAccount(first, "main") && first?.rate === "warning", `the first turn: device ${first?.device}, ${first?.rate}`);
    assert(w?.utilization === 0.92 && w.resetsAt === resetS, `Main's 5-hour window ${JSON.stringify(w)}`);
    assert(rows.some((r) => r.startsWith("Account switch to Work requested") && r.includes("next good moment") && r.includes("92%")), info);
    assert(rows.some((r) => r.startsWith("Switched from Main to Work")) && !acct(near).lock && near.lastText.includes("NEAR-FIRST"), info);
    return info;
  });

  c("limits: a limit on Work mid-task: Auto moves the unpinned task to Main now (same session, the note with the limit line), never queued", async () => {
    const id = near.id;
    const sessionId = near.sessionId!;
    // Main's 92% window holds it for Auto until it resets
    await until(async () => { const r = (await accountOf("main")).usage.windows.five_hour?.resetsAt; return r == null || r * 1000 <= Date.now(); }, "Main's warned window resets", 20_000);
    const m = mark();
    await api("POST", `/api/tasks/${id}/message`, { text: [bash(waitForFile("lim-move-go.txt", 60)), writeFile("lim-move.txt"), reply("MOVE-DONE")].join("\n") });
    await approveUntil(id, running("lim-move-go.txt"), "the wait runs on Work");
    assert(onAccount(mainSince(m, sessionId)[0], qa.id), `the next turn after the switch isn't on Work's folder: ${mainSince(m, sessionId)[0]?.device}`);
    const m2 = mark();
    const resetAt = fake.limitFromFirst(qa.device, 3000); // from the refused turn: load can't use the window up first
    goFile("lim-move-go.txt");
    // 60 s: under a full run's load one trivial Bash call alone took 13 s here
    const d = await waitFor(id, (x) => finished(x) && x.lastText.includes("MOVE-DONE"), "the task finishes on Main", 60_000);
    const resetS = resetAt();
    const ev = (await events(id)).filter((e) => Date.parse(e.at) >= since(m)[0].at);
    const rows = sys(ev, "").map(rowText);
    const info = `rows [${rows.filter((r) => /usage limit|ccount|^Switched/.test(r)).join(" | ")}]`;
    const resumed = firstOn(m2, "main");
    const note = userTexts(resumed);
    const work = await accountOf(qa.id);
    assert(refusedSince(m2, sessionId).length === 1 && rows.some((r) => r.startsWith("Work reached its usage limit")), `refused ${refusedSince(m2, sessionId).length}; ${info}`);
    assert(rows.includes("Switched from Work to Main · Work reached its usage limit"), info);
    assert(resumed?.session === sessionId && d.sessionId === sessionId, `session ${d.sessionId} (fake ${resumed?.session}) vs ${sessionId}; ${info}`);
    assert(note[0]?.startsWith(NOTE_FROM("Work", "Main")) && note.join("\n").includes("Your last turn stopped at Work's usage limit."), `the resumed session's first message: ${note.join(" / ").slice(0, 400)}`);
    assert(!statusRows(ev).some((r) => r.startsWith("queued") || r.startsWith("failed")), `status rows [${statusRows(ev).join(" | ")}]`);
    assert(acct(d).accountId === "main" && !acct(d).lock && !d.limitWait && read("lim-move.txt") === "after", `after: ${acct(d).accountId} lock ${acct(d).lock} file ${read("lim-move.txt")}`);
    assert(atReset(work.usage.limitedUntil, resetS), `Work's limitedUntil ${work.usage.limitedUntil}`);
    return `${info}; resumed ${sessionId.slice(0, 8)}… on Main with the note`;
  });

  c("limits: a task pinned to Work waits at Work's limit although Main has room, and resumes on Work at the reset", async () => {
    await until(async () => resetPassed((await accountOf(qa.id)).usage.limitedUntil), "Work's last limit resets", 15_000);
    const t = await waitingTask("Pinned limit", "lim-pin-go.txt", [writeFile("lim-pin.txt"), reply("PIN-DONE")], { ext: { [ACCOUNTS_EXT]: { accountId: qa.id } } });
    const sessionId = t.sessionId!;
    assert(acct(t).accountId === qa.id && acct(t).lock && onAccount(lastMain(sessionId), qa.id), `pinned: ${acct(t).accountId} lock ${acct(t).lock}, device ${lastMain(sessionId)?.device}`);
    const m = mark();
    const resetAt = fake.limitFromFirst(qa.device, 5000); // from the refused turn: load can't use the window up first
    goFile("lim-pin-go.txt");
    const w = await waitFor(t.id, (x) => x.status === "queued" && !!x.limitWait, "the pinned task waits for Work", 15_000);
    const resetS = resetAt();
    const main = await accountOf("main");
    const queued = statusRows(await events(t.id)).filter((r) => r.startsWith("queued"));
    const info = `wait ${JSON.stringify(w.limitWait)}; [${queued.join(" | ")}]`;
    assert(w.limitWait!.loginKey === qa.id && atReset(w.limitWait!.resetsAt, resetS) && !w.limitWait!.told, info);
    assert(queued.some((r) => r.startsWith("queued: Held by Work's usage limit")), info);
    assert(!resetPassed(w.limitWait!.resetsAt) && resetPassed(main.usage.limitedUntil), `Main is out too: ${main.usage.limitedUntil}`);
    const d = await waitFor(t.id, (x) => finished(x) && x.lastText.includes("PIN-DONE"), "the pinned task resumes after the reset", 30_000);
    const reqs = mainSince(m, sessionId);
    const resumed = answeredSince(m, sessionId);
    const rows = await rowsOf(t.id);
    assert(reqs.length > 1 && reqs.every((r) => onAccount(r, qa.id)), `a request of the pinned task ran on another folder: ${reqs.map((r) => r.device.slice(0, 8)).join(",")}`);
    assert(resumed && resumed.at >= resetS * 1000 && wokeWithNote(resumed, "Work"), `resumed at ${resumed?.at} (reset ${resetS * 1000}): ${userTexts(resumed).join(" / ").slice(0, 300)}`);
    assert(d.sessionId === sessionId && acct(d).accountId === qa.id && acct(d).lock && !rows.some((r) => r.startsWith("Switched")), `after: ${acct(d).accountId} lock ${acct(d).lock}; rows [${accountRows(rows)}]`);
    assert(read("lim-pin.txt") === "after" && !(await accountOf(qa.id)).usage.limitedUntil, `the work didn't go on, or Work's limit stayed: file ${read("lim-pin.txt")}`);
    return `${info}; resumed on Work at +${resumed.at - resetS * 1000}ms with the note`;
  });

  c("limits: Main's reserve: with Main's 5-hour window at 88% a new unpinned task opens on Work; after the window resets, on Main again", async () => {
    fake.clearLimits();
    const resetS = fake.warn(MAIN_DEVICE, 0.88, Date.now() + 12_000); // two turns must fit before the reset, also under load
    const p = await api<Task>("POST", "/api/tasks", { title: "Reserve on Main", projectId, ext: { [ACCOUNTS_EXT]: { accountId: "main" } }, description: reply("RESERVE-MAIN") });
    await api("POST", `/api/tasks/${p.id}/start`);
    const pd = await waitFor(p.id, (x) => finished(x) && x.lastText.includes("RESERVE-MAIN"), "a turn on Main", 20_000);
    const w = (await accountOf("main")).usage.windows.five_hour;
    assert(lastMain(pd.sessionId!)?.rate === "warning" && w?.utilization === 0.88 && w.resetsAt === resetS, `Main's 5-hour window ${JSON.stringify(w)}`);
    const open = async (title: string, text: string) => {
      const x = await api<Task>("POST", "/api/tasks", { title, projectId, description: reply(text) });
      await api("POST", `/api/tasks/${x.id}/start`);
      return waitFor(x.id, (y) => finished(y) && y.lastText.includes(text), title, 20_000);
    };
    const n = await open("Reserve new", "RESERVE-Work");
    assert(acct(n).accountId === qa.id && !acct(n).lock && onAccount(lastMain(n.sessionId!), qa.id), `the new task opened on ${acct(n).accountId} (device ${lastMain(n.sessionId!)?.device})`);
    const left = resetS * 1000 - Date.now();
    assert(left > 0, "too slow: Main's window reset before the check");
    await pause(left + 200);
    const back = await open("Reserve back", "RESERVE-BACK");
    assert(acct(back).accountId === "main" && onAccount(lastMain(back.sessionId!), "main"), `after the reset the new task opened on ${acct(back).accountId}`);
    return `Main at 88% (${left}ms before its reset): the new task opened on Work; after the reset on Main; CLI side calls: ${[...new Set(fake.other)].join(", ") || "none"}`;
  });
}, { subscriber: true });
