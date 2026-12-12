// The Example fleet's adapter (docs/INTEGRATIONS.md "The protocol"): a demo with no real tool behind it. Run as
// `bun adapter.mjs <op> [<job id>]` in this folder, one JSON object on stdin (ops that take input) and one on stdout.
// A job's state comes from its age: open for 10 s, doing until 30 s, then done with a result that echoes its title.
// State lives in $DULL_INTEGRATION_STATE: `next` (the ex-N counter), jobs/<id>.json (title, body, sent time, dropped,
// replies) and told/<id>.<message id> (replies already handed out by `events`). Copy this folder to start a real adapter.
import fs from "node:fs";
import path from "node:path";

const STATE = process.env.DULL_INTEGRATION_STATE || path.join(import.meta.dirname, ".state");
const [op = "", id] = process.argv.slice(2);
const AGENT = "example-agent";

const file = (...p) => path.join(STATE, ...p);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** The answer: one JSON object on stdout, exit 0. */
function done(out) {
  process.stdout.write(`${JSON.stringify(out)}\n`);
  process.exit(0);
}
/** A refusal the agent sees as is (exit 2), or an error (any other code; the last stderr line is the reason). */
function fail(code, why) {
  if (code === 2) process.stdout.write(`${JSON.stringify({ error: why })}\n`);
  else process.stderr.write(`${why}\n`);
  process.exit(code);
}
async function input() {
  let s = "";
  for await (const chunk of process.stdin) s += chunk;
  try { return s.trim() ? JSON.parse(s) : {}; } catch { fail(1, "the input isn't JSON"); }
}
/** A file written whole (temp file + rename), so a concurrent read never sees half of it. */
function save(f, value) {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(`${f}.${process.pid}.tmp`, JSON.stringify(value));
  fs.renameSync(`${f}.${process.pid}.tmp`, f);
}
function load(jobId) {
  if (!jobId || !/^ex-[1-9][0-9]*$/.test(jobId) || !fs.existsSync(file("jobs", `${jobId}.json`))) fail(1, `No job ${jobId ?? "(none given)"}`);
  return JSON.parse(fs.readFileSync(file("jobs", `${jobId}.json`), "utf8"));
}

/** A job as the protocol's job view: its state and steps from its age. */
function view(j) {
  const age = (Date.now() - j.sentAt) / 1000;
  const state = j.dropped ? "dropped" : age < 10 ? "open" : age < 30 ? "doing" : "done";
  const work = age >= 30 ? "passed" : age >= 10 ? "running" : "pending";
  return {
    id: j.id, title: j.title, state,
    ...(state === "doing" || state === "done" ? { owner: AGENT } : {}),
    steps: [
      { label: "pick up", status: age >= 10 ? "passed" : "pending" },
      { label: "work", status: j.dropped ? "skipped" : work, ...(work === "running" ? { line: `${Math.round(30 - age)} s to go` } : {}) },
    ],
    ...(state === "done" ? { result: `Echo: ${j.title}. (The Example fleet is a demo: nothing was really done.)` } : {}),
    messages: j.replies ?? [],
  };
}

function jobIds() {
  try { return fs.readdirSync(file("jobs")).filter((f) => f.endsWith(".json")).map((f) => f.slice(0, -5)); } catch { return []; }
}

/** Replies not handed out yet, each marked as told. */
function untold() {
  const events = [];
  for (const jobId of jobIds()) {
    let j;
    try { j = JSON.parse(fs.readFileSync(file("jobs", `${jobId}.json`), "utf8")); } catch { continue; }
    for (const m of j.replies ?? []) {
      const mark = file("told", `${jobId}.${m.id}`);
      if (fs.existsSync(mark)) continue;
      fs.mkdirSync(file("told"), { recursive: true });
      fs.writeFileSync(mark, "");
      events.push({ jobId, messageId: m.id, text: `${AGENT} on ${jobId}: ${m.body}` });
    }
  }
  return events;
}

const serverAlive = () => {
  const pid = Number(process.env.DULL_SERVER_PID);
  if (!pid) return true;
  try { process.kill(pid, 0); return true; } catch { return false; }
};

fs.mkdirSync(STATE, { recursive: true });
switch (op) {
  case "detect":
    done({ available: true, line: "built-in demo (no real tool behind it)" });
    break;
  case "connect":
    done({ ready: true, line: "demo session" });
    break;
  case "events": {
    // A long poll: replies to example_say come back as events; state changes reach Dull by its job reads.
    const { timeoutSeconds = 60 } = await input();
    const until = Date.now() + Math.min(Number(timeoutSeconds) || 60, 600) * 1000;
    while (Date.now() < until && serverAlive()) {
      const events = untold();
      if (events.length) done({ events });
      await sleep(1000);
    }
    done({ events: [] });
    break;
  }
  case "job":
    done(view(load(id)));
    break;
  case "send": {
    const { title, body } = await input();
    if (!String(title ?? "").trim() || !String(body ?? "").trim()) fail(2, "A job needs a title and a body.");
    const n = (Number(fs.existsSync(file("next")) ? fs.readFileSync(file("next"), "utf8") : 0) || 0) + 1;
    fs.writeFileSync(file("next"), String(n));
    const job = { id: `ex-${n}`, title: String(title).trim(), body: String(body), sentAt: Date.now(), replies: [] };
    save(file("jobs", `${job.id}.json`), job);
    done({ id: job.id, title: job.title, note: "The Example fleet finishes it in about 30 seconds." });
    break;
  }
  case "say": {
    const { text } = await input();
    const j = load(id);
    if (j.dropped) fail(2, `${id} is dropped: nobody reads it.`);
    const reply = { id: `m-${(j.replies?.length ?? 0) + 1}`, from: AGENT, at: new Date().toISOString(), body: `Got it: "${String(text ?? "").slice(0, 200)}". (A demo: it only echoes.)` };
    save(file("jobs", `${id}.json`), { ...j, replies: [...(j.replies ?? []), reply] });
    done({ line: `${AGENT} got it and will answer shortly` });
    break;
  }
  case "drop": {
    const { why } = await input();
    const j = load(id);
    save(file("jobs", `${id}.json`), { ...j, dropped: { why: String(why ?? ""), at: Date.now() } });
    done({ line: `Dropped ${id}` });
    break;
  }
  default:
    fail(1, `The Example fleet has no op "${op}"`);
}
