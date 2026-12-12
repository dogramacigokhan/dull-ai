// The e2e fake integration's adapter (group "integrations" in ../../cases.ts; docs/INTEGRATIONS.md "The protocol"). Run as
// `bun adapter.mjs <op> [<job id>]`, JSON on stdin and stdout. Its state is files in $FAKE_INTEGRATION_DIR (else
// $DULL_INTEGRATION_STATE), which the cases write and read:
// - calls: one line per call, `<op> [<job id>] [<input JSON>]`;
// - unavailable: detect says unavailable; refuse-connect: connect says not ready (the file's text as its line);
// - lost: every op but detect and connect exits 4 (not connected); connect removes it;
// - events: JSON lines ({text, jobId?, messageId?}), handed out and removed by the next `events` call, which otherwise
//   waits up to its timeoutSeconds (FAKE_EVENTS_S caps it) and answers none;
// - next: the j-N counter; send writes body-j-N.md, send-j-N.json (its input) and j-N.json ({id, title, state: open});
//   repos: the repos send takes, one per line (none: any); refuse-send: send refuses with its text;
// - j-N.json: the job view `job j-N` prints (the cases rewrite it; reopen sets its state to doing);
// - refuse-reopen: reopen refuses (exit 2) with its text;
// - files-j-N.json: the `files` answer for j-N (none: no files); hold-files-j-N: `files j-N` waits while it exists (at most 30 s).
import fs from "node:fs";
import path from "node:path";

const dir = process.env.FAKE_INTEGRATION_DIR || process.env.DULL_INTEGRATION_STATE;
if (!dir) fail(1, "FAKE_INTEGRATION_DIR is not set");
fs.mkdirSync(dir, { recursive: true });
const [op = "", jobId] = process.argv.slice(2);
const file = (f) => path.join(dir, f);
const has = (f) => fs.existsSync(file(f));
const text = (f) => (has(f) ? fs.readFileSync(file(f), "utf8").trim() : "");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const input = await readInput();
fs.appendFileSync(file("calls"), `${[op, jobId, input && JSON.stringify(input)].filter(Boolean).join(" ")}\n`);

function out(v) {
  process.stdout.write(`${JSON.stringify(v)}\n`);
  process.exit(0);
}
function fail(code, why) {
  if (code === 2) process.stdout.write(`${JSON.stringify({ error: why })}\n`);
  else process.stderr.write(`${why}\n`);
  process.exit(code);
}
async function readInput() {
  let s = "";
  for await (const chunk of process.stdin) s += chunk;
  try { return s.trim() ? JSON.parse(s) : undefined; } catch { return undefined; }
}
/** A file written whole (a rename), so a case never reads half of it. */
function write(f, body) {
  fs.writeFileSync(file(`${f}.tmp`), body);
  fs.renameSync(file(`${f}.tmp`), file(f));
}
function job(id) {
  if (!id || !has(`${id}.json`)) fail(1, `No job ${id ?? "(none given)"}`);
  return JSON.parse(text(`${id}.json`));
}
const serverAlive = () => {
  const pid = Number(process.env.DULL_SERVER_PID);
  if (!pid) return true;
  try { process.kill(pid, 0); return true; } catch { return false; }
};

if (op === "detect") out(has("unavailable") ? { available: false, line: "fakefleet-cli not found" } : { available: true, line: "fakefleet-cli 1.0 (fake)" });
if (op === "connect") {
  fs.rmSync(file("lost"), { force: true });
  out(has("refuse-connect") ? { ready: false, line: text("refuse-connect") || "refused" } : { ready: true, line: "connected as e2e-runner" });
}
if (has("lost")) fail(4, "not connected");

switch (op) {
  case "events": {
    const secs = Math.min(Number(input?.timeoutSeconds) || 20, Number(process.env.FAKE_EVENTS_S) || 600);
    const until = Date.now() + secs * 1000;
    while (Date.now() < until && serverAlive()) {
      const taken = file(`events.${process.pid}`);
      if (has("events") && text("events")) {
        try { fs.renameSync(file("events"), taken); } catch { await sleep(200); continue; }
        const events = fs.readFileSync(taken, "utf8").split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l));
        fs.rmSync(taken, { force: true });
        out({ events });
      }
      await sleep(200);
    }
    out({ events: [] });
    break;
  }
  case "job":
    out(job(jobId));
    break;
  case "send": {
    if (has("refuse-send")) fail(2, text("refuse-send") || "refused");
    const repos = text("repos").split("\n").map((l) => l.trim()).filter(Boolean);
    if (repos.length && !repos.includes(input?.repo)) fail(2, `Fakefleet takes only these repos: ${repos.join(", ")}.`);
    const n = (Number(text("next")) || 0) + 1;
    write("next", String(n));
    const id = `j-${n}`;
    write(`body-${id}.md`, String(input?.body ?? ""));
    write(`send-${id}.json`, JSON.stringify(input ?? {}));
    write(`${id}.json`, JSON.stringify({ id, title: input?.title, state: "open" }));
    out({ id, title: input?.title, note: `FAKE-NOTE ${id} goes to the next free agent.` });
    break;
  }
  case "say":
    job(jobId);
    out({ line: `Sent to the agent on ${jobId}` });
    break;
  case "drop":
    job(jobId);
    out({ line: `Dropped ${jobId}` });
    break;
  case "reopen": {
    const view = job(jobId);
    if (has("refuse-reopen")) fail(2, text("refuse-reopen") || `${jobId}: not reopened`);
    write(`${jobId}.json`, JSON.stringify({ ...view, state: "doing" }));
    out({ line: `Reopened ${jobId}` });
    break;
  }
  case "files": {
    job(jobId);
    for (let i = 0; i < 150 && has(`hold-files-${jobId}`); i++) await sleep(200);
    out(has(`files-${jobId}.json`) ? JSON.parse(text(`files-${jobId}.json`)) : { files: [] });
    break;
  }
  default:
    fail(1, `fakefleet: no op ${op}`);
}
