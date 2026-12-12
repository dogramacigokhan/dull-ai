#!/usr/bin/env bun
// Conformance check of an integration adapter (docs/INTEGRATIONS.md "Checking an adapter"):
//   bun scripts/check-integration.mts <folder> [--send [--repo owner/name --base main --work-branch dull/check]]
// Validates integration.json and the files it names, runs detect, connect and one short events call, and with --send a
// send + job round trip (dropped again when the adapter has drop). Prints each step and what is wrong in plain words;
// exit 0 = no problems. The adapter's state goes to a temp folder, never to Dull's data folder.
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isFinal, parseJobView } from "../server/src/integrations/jobs.ts";
import { hasOp, jobIdRegex, parseManifest, returnsOf, type Manifest } from "../server/src/integrations/manifest.ts";
import { exitCode, LIMIT_MS, opResult, type Op, type OpResult } from "../server/src/integrations/protocol.ts";

export interface Args { folder: string; send: boolean; repo?: string; base?: string; workBranch?: string }

const USAGE = "Usage: bun scripts/check-integration.mts <folder> [--send [--repo owner/name --base <branch> --work-branch <branch>]]";

/** The command line as Args, or what is wrong with it. Pure. */
export function parseArgs(argv: readonly string[]): Args | { error: string } {
  const out: Partial<Args> & { send: boolean } = { send: false };
  const value: Record<string, "repo" | "base" | "workBranch"> = { "--repo": "repo", "--base": "base", "--work-branch": "workBranch" };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--send") out.send = true;
    else if (value[a]) {
      const v = argv[++i];
      if (!v || v.startsWith("--")) return { error: `${a} needs a value. ${USAGE}` };
      out[value[a]] = v;
    } else if (a.startsWith("--")) return { error: `Unknown option ${a}. ${USAGE}` };
    else if (out.folder) return { error: `One folder only. ${USAGE}` };
    else out.folder = a;
  }
  return out.folder ? (out as Args) : { error: USAGE };
}

/** The files a manifest names that are missing, outside its folder or too big. `size`: a file's size, null = none. Pure. */
export function fileProblems(dir: string, m: Manifest, size: (file: string) => number | null): string[] {
  const named: [string, string | undefined][] = [
    ["guide", m.guide], ["report.guide", m.report?.guide], ["improvements.guide", m.improvements?.guide], ["icon", m.icon],
  ];
  const problems: string[] = [];
  for (const [field, rel] of named) {
    if (!rel) continue;
    const file = path.resolve(dir, rel);
    const inside = path.relative(path.resolve(dir), file);
    if (!inside || inside.startsWith("..") || path.isAbsolute(inside)) { problems.push(`${field}: ${rel} is outside the folder`); continue; }
    const n = size(file);
    if (n === null) problems.push(`${field}: ${rel} doesn't exist`);
    else if (field === "icon" && n > 256 * 1024) problems.push(`icon: ${rel} is over 256 KB (${Math.round(n / 1024)} KB)`);
    else if (field !== "icon" && n > 8000 * 4) problems.push(`${field}: ${rel} is long (${n} bytes): Dull keeps its first 8000 characters`);
  }
  return problems;
}

/** What is wrong with one op's answer (empty = fine). `jobRe`: the manifest's job id pattern. Pure. */
export function answerProblems(op: Op, r: OpResult, jobRe: RegExp, jobId?: string): string[] {
  if (!r.ok) return [`${op}: ${r.kind} (exit ${r.code}): ${r.reason}`];
  const o = r.out;
  const str = (k: string) => typeof o[k] === "string";
  switch (op) {
    case "detect": return typeof o.available === "boolean" ? [] : ['detect: "available" must be true or false'];
    case "connect": return typeof o.ready === "boolean" ? [] : ['connect: "ready" must be true or false'];
    case "events": {
      if (!Array.isArray(o.events)) return ['events: "events" must be a list (an empty one is fine)'];
      return o.events.flatMap((e, i) =>
        e && typeof e === "object" && typeof (e as { text?: unknown }).text === "string" ? [] : [`events: event ${i + 1} has no "text"`]);
    }
    case "send":
      if (!str("id")) return ['send: no "id" in the answer'];
      return jobRe.test(String(o.id)) ? [] : [`send: the job id "${o.id}" doesn't match the manifest's jobId pattern`];
    case "job": {
      const view = parseJobView(o, jobId ?? String(o.id ?? ""));
      if (!view) return [`job: not a job view of ${jobId} (an object with "id" ${jobId})`];
      return view.state ? [] : ['job: no "state"'];
    }
    default: return [];
  }
}

/** One op of the adapter in its folder, like Dull runs it (no shell; JSON in, JSON out). */
function runOp(dir: string, m: Manifest, stateDir: string, op: Op, opts: { jobId?: string; input?: unknown; timeoutMs?: number } = {}): Promise<OpResult> {
  const [file, ...args] = m.command;
  return new Promise((resolve) => {
    const child = execFile(file, [...args, op, ...(opts.jobId ? [opts.jobId] : [])], {
      cwd: dir, timeout: opts.timeoutMs ?? (op === "events" ? 125_000 : LIMIT_MS[op]), encoding: "utf8", maxBuffer: 8 << 20, windowsHide: true,
      env: { ...process.env, DULL_INTEGRATION_ID: m.id, DULL_INTEGRATION_STATE: stateDir, DULL_SERVER_PID: String(process.pid) },
    }, (err, stdout, stderr) => resolve(opResult(op, exitCode(err), String(stdout ?? ""), String(stderr ?? "") || String(err?.message ?? ""))));
    child.stdin?.on("error", () => {});
    child.stdin?.end(opts.input === undefined ? "" : JSON.stringify(opts.input));
  });
}

async function main(): Promise<number> {
  const args = parseArgs(process.argv.slice(2));
  if ("error" in args) { console.error(args.error); return 2; }
  const dir = path.resolve(args.folder);
  let text: string;
  try { text = fs.readFileSync(path.join(dir, "integration.json"), "utf8"); } catch { console.error(`No integration.json in ${dir}`); return 1; }
  const parsed = parseManifest(text);
  if ("problem" in parsed) { console.log(`FAIL manifest: ${parsed.problem}`); return 1; }
  const m = parsed.manifest;
  const problems: string[] = fileProblems(dir, m, (f) => { try { return fs.statSync(f).size; } catch { return null; } });
  console.log(`${problems.length ? "FAIL" : "ok  "} manifest: ${m.name} (${m.id})${problems.map((p) => `\n     ${p}`).join("")}`);
  if (m.disabled) console.log("     note: \"disabled\": true, so Dull keeps it off until the owner enables it in Settings");
  const stateDir = path.join(os.tmpdir(), `dull-check-${m.id}`);
  fs.mkdirSync(stateDir, { recursive: true });
  const jobRe = jobIdRegex(m);
  const step = async (op: Op, opts: { jobId?: string; input?: unknown; timeoutMs?: number } = {}) => {
    const t0 = Date.now();
    const r = await runOp(dir, m, stateDir, op, opts);
    const found = answerProblems(op, r, jobRe, opts.jobId);
    problems.push(...found);
    const line = r.ok ? JSON.stringify(r.out).slice(0, 160) : r.reason;
    console.log(`${found.length ? "FAIL" : "ok  "} ${op}${opts.jobId ? ` ${opts.jobId}` : ""} (${Date.now() - t0} ms): ${found.join("; ") || line}`);
    return r;
  };

  const detect = await step("detect");
  if (detect.ok && detect.out.available !== true) { console.log("stop: detect says unavailable here, so Dull would hide it"); return 1; }
  const connect = await step("connect");
  if (connect.ok && connect.out.ready !== true) { console.log("stop: connect says not ready (Dull would show it as refused)"); return 1; }
  if (!connect.ok) return 1;
  await step("events", { input: { timeoutSeconds: 3 } });
  if (args.send) {
    if (m.send?.repo && !(args.repo && args.base && args.workBranch)) {
      console.log("skip send: this adapter takes a repo; pass --repo owner/name --base <branch> --work-branch <branch>");
    } else {
      const sent = await step("send", {
        input: {
          title: "Dull conformance check", body: "A test job from scripts/check-integration.mts. Nothing to do: drop it.",
          ...(m.send?.repo ? { repo: args.repo, base: args.base, workBranch: args.workBranch } : {}),
          returns: returnsOf(m)[0], fields: {}, task: { id: "check", ref: "d-0000", title: "Conformance check" },
        },
      });
      const id = sent.ok && typeof sent.out.id === "string" ? sent.out.id : undefined;
      if (id) {
        const view = await step("job", { jobId: id });
        const state = view.ok ? String(view.out.state ?? "") : "";
        if (hasOp(m, "drop") && state && !isFinal(state)) await step("drop", { jobId: id, input: { why: "Dull conformance check" } });
      }
    }
  }
  console.log(problems.length ? `${problems.length} problem${problems.length === 1 ? "" : "s"}.` : "No problems found.");
  return problems.length ? 1 : 0;
}

if (import.meta.main) process.exit(await main());
