// `dull-runner run`: dial out to the server (outbound only), say hello, answer pings, run the tasks' agents it opens.
// URLs in config order, backoff 1 s → 30 s with jitter; a refused token (401 or close 4401: revoked / paired again) idles
// until the token file changes. Every query is closed when the connection goes (its session stays on disk).
// Self-update (d-0084, only as its service: LaunchAgent, systemd user unit or scheduled task): after a welcome whose `update`
// isn't "ok", every UPDATE_CHECK_MS and on an `update` frame, the server's version vs this running code (install.ts
// decideUpdate); once idle (or now) it closes the connection and updates between connections (ops.ts selfUpdate), which
// restarts the service.
import fs from "node:fs";
import os from "node:os";
import {
  CLOSE_REVOKED, heartbeatTimings, remoteNotesDir, RUNNER_PROTOCOL, RUNNER_VERSION_PATH, RUNNER_WS_PATH, splitFrame, UPDATE_CHECK_ENV,
  UPDATE_CHECK_MS, type RunnerCap, type RunnerFrame, type RunnerGuard, type RunnerToolResult, type RunnerVersionInfo, type ServerFrame,
} from "../../shared/runner.ts";
import { DEFAULT_GUARD, scrubEnv } from "../../scripts/creds-guard.mjs";
import {
  HOME, HOME_LINE, log, logError, osLine, readConfig, readState, readToken, SERVER_CHECKOUT, VERSION, writeHookFiles, writeState, type Config,
} from "./home.ts";
import { decideUpdate, selfUpdateOff, SERVICE_ENV, type UpdateAttempt } from "./install.ts";
import { selfUpdate } from "./ops.ts";
import { ROOT_PROBLEM, RUNNING_SERVICE as SERVICE } from "./service.ts";
import { backoffMs, capsWithPaths, insideRoots, isTaskId, netErrorText, refusedOptions, runnerGuard } from "./pure.ts";
import { createBatteryWatcher } from "./battery.ts";
import { prepareNotesDir, readNotes, writeNotes } from "./notes.ts";
import { startScript } from "./script.ts";
import { Session, type Link } from "./session.ts";
import { createSampler } from "./stats.ts";
import { detectTools, toolsKey } from "./tools.ts";
import { readUsage } from "./usage.ts";

const OPEN_TIMEOUT_MS = 15_000;
/** No frame for this long = a dead connection (45 s; DULL_RUNNER_DEAD_MS overrides it, e.g. in the e2e). */
const { deadMs: DEAD_MS } = heartbeatTimings(process.env);
const IDLE_CHECK_MS = 10_000;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const errText = (e: unknown) => String((e as Error)?.message ?? e);
/** " (left out: a, b, c and 2 more)" for a log line; "" for none. */
const leftOut = (paths: string[]) => (paths.length ? ` (left out: ${paths.slice(0, 5).join(", ")}${paths.length > 5 ? ` and ${paths.length - 5} more` : ""})` : "");

/** How often a connected runner asks for the server's version (UPDATE_CHECK_ENV overrides it, e.g. in the e2e). */
const UPDATE_EVERY_MS = ((n) => (n > 0 && n < 2 ** 31 ? n : UPDATE_CHECK_MS))(Number(process.env[UPDATE_CHECK_ENV]));
/** Each new self-update line once (the timer's checks repeat themselves). */
let updateSaid = "";
const updateLog = (text: string) => { if (text !== updateSaid) { updateSaid = text; log(text); } };

/** "update": closed to update between connections (`update` says to what). */
type Outcome = "connected" | "failed" | "rejected" | "update";
/** A self-update the connection closed for: the service it runs as, the attempt recorded in state.json; reinstall = an earlier try at it failed. */
interface Planned { service: string; attempt: UpdateAttempt; reinstall: boolean }

/** Live sessions of the current connection (closed when it goes). */
let current: { closeAll(): void } | null = null;

/** The server's { version, protocol } (RUNNER_VERSION_PATH); throws "HTTP 404" etc. */
async function serverVersion(url: string): Promise<RunnerVersionInfo> {
  const r = await fetch(`${url}${RUNNER_VERSION_PATH}`, { signal: AbortSignal.timeout(10_000) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const v = (await r.json()) as Partial<RunnerVersionInfo> | null;
  if (typeof v?.version !== "string" || typeof v.protocol !== "number") throw new Error("not a version");
  return { version: v.version, protocol: v.protocol };
}

export async function run(): Promise<never> {
  log(`Dull runner ${VERSION} (protocol ${RUNNER_PROTOCOL}), home ${HOME_LINE}`);
  for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, () => { current?.closeAll(); process.exit(0); });
  // Agents and scripts inherit which service they run inside (their `dull-runner service|update` refuse or only kickstart):
  // launchd's XPC_SERVICE_NAME doesn't reach them, macOS sets it to 0 in every fork() child (d-0136).
  if (SERVICE) process.env[SERVICE_ENV] = SERVICE;
  // Back on the version an attempt went for: an error recorded while the restart ended this process is stale.
  const last = readState().update;
  if (last?.to === VERSION && last.error) writeState({ update: { ...last, error: undefined } });
  let attempt = 0;
  let urlIndex = 0;
  let rejected: string | null = null; // the token the server refused: idle until the file holds another one
  let said = "";
  const once = (text: string) => { if (said !== text) { said = text; log(text); } };
  while (true) {
    const token = readToken();
    if (!token) { once("Not paired: run `dull-runner pair` in Terminal."); await sleep(IDLE_CHECK_MS); continue; }
    if (token === rejected) { await sleep(IDLE_CHECK_MS); continue; }
    let cfg: Config;
    try { cfg = readConfig(); } catch (e) { once(errText(e)); await sleep(IDLE_CHECK_MS); continue; }
    const url = cfg.urls[urlIndex % cfg.urls.length]!;
    const { outcome, update } = await connectOnce(url, token, cfg);
    if (update) {
      // Between connections: no session or script runs. Success restarts the service (this process ends).
      const error = await selfUpdate(update.service, cfg.urls, update.reinstall);
      logError(`Update failed: ${error}`);
      writeState({ update: { ...update.attempt, error } });
    }
    if (outcome === "rejected") {
      rejected = token;
      log("The server refused this machine's token (revoked, or paired again elsewhere). Waiting for a new pairing…");
      writeState({ lastError: "Token refused", lastErrorAt: new Date().toISOString() });
      continue;
    }
    said = "";
    if (outcome === "connected" || outcome === "update") { attempt = 0; urlIndex = 0; } // was up: LAN first again, short delay
    else urlIndex++; // couldn't connect there: the next URL
    await sleep(backoffMs(attempt++));
  }
}

/** One connection, until it ends. */
function connectOnce(url: string, token: string, cfg: Config): Promise<{ outcome: Outcome; update: Planned | null }> {
  return new Promise((resolve) => {
    const wsUrl = `${url.replace(/^http/i, "ws")}${RUNNER_WS_PATH}`;
    const sessions = new Map<string, Session>();
    const scripts = new Map<string, { kill(): void }>();
    let welcome: Extract<ServerFrame, { t: "welcome" }> | null = null;
    let opened = false;
    let ended = false;
    let lastFrameAt = Date.now();
    // Self-update: the timer of this connection's checks, an update waiting for the sessions and scripts to end, a check
    // in flight (the automatic ones don't pile up), the update this connection closed for.
    let updateTimer: ReturnType<typeof setInterval> | null = null;
    let updateWaits = false;
    let checking = false;
    let planned: Planned | null = null;
    // The guard and capabilities from the server (welcome, then config frames) over this machine's own settings (its
    // credentials folder, passEnv), the CLIs found here, and what they were found for.
    const local = { passEnv: cfg.passEnv, credsDir: cfg.credsDir };
    let guard: RunnerGuard = runnerGuard(null, DEFAULT_GUARD, process.platform, local);
    let caps: RunnerCap[] = [];
    let tools: RunnerToolResult[] = [];
    let toolsFor = "";
    // Node's WebSocket (undici) takes { headers } as its second argument; @types/node only declares the browser's protocols.
    const ws = new WebSocket(wsUrl, { headers: { Authorization: `Bearer ${token}` } } as unknown as string[]);

    let frameNo = 0;
    const send = (f: RunnerFrame) => {
      if (ended || ws.readyState !== WebSocket.OPEN) return;
      for (const m of splitFrame(JSON.stringify(f), String(frameNo++))) ws.send(m);
    };
    /** Sessions read guard and caps at every check, so a `config` reaches running sessions too. */
    const link: Link = { send, get guard() { return guard; }, get caps() { return capsWithPaths(caps, tools); } };
    /** Stats only while the server asks (`watch_stats`); off on a new connection, stopped when it ends. */
    const stats = createSampler((s) => send({ t: "stats", s }));
    /** The battery only while the server asks (`watch_battery`); off on a new connection, stopped when it ends. */
    const battery = createBatteryWatcher((b) => send({ t: "battery", b }));
    const closeAll = () => {
      stats.stop();
      battery.stop();
      for (const s of sessions.values()) s.close();
      sessions.clear();
      for (const s of scripts.values()) s.kill();
      scripts.clear();
    };
    current = { closeAll };
    /**
     * welcome / config: the server's guard over this machine's floor, its capabilities; tools detected again when the CLIs
     * changed. The global hook's files follow (now, and once the tools add this machine's paths).
     */
    const configure = (g: RunnerGuard, c: RunnerCap[]) => {
      guard = runnerGuard(g, DEFAULT_GUARD, process.platform, local);
      caps = Array.isArray(c) ? c : [];
      writeHookFiles(guard, link.caps);
      const key = toolsKey(caps);
      if (key === toolsFor) return;
      toolsFor = key;
      void detectTools(caps).then((results) => {
        if (toolsFor !== key) return; // a newer config is being detected
        tools = results;
        writeHookFiles(guard, link.caps);
        send({ t: "tools", results });
        log(`Tools: ${results.map((r) => `${r.id} ${r.found ? r.version ?? "found" : "not found"}`).join(", ") || "none"}`);
      });
    };
    const end = (outcome: Outcome, why: string) => {
      if (ended) return;
      ended = true;
      clearInterval(timer);
      if (updateTimer) clearInterval(updateTimer);
      closeAll();
      try { ws.close(); } catch { /* already closing */ }
      if (opened) log(`Disconnected from ${url}: ${why}`);
      else if (outcome !== "rejected") logError(`Can't connect to ${url}: ${why}`);
      writeState(outcome === "connected" || outcome === "update" ? {} : { lastError: why, lastErrorAt: new Date().toISOString() });
      resolve({ outcome, update: planned });
    };

    /**
     * Self-update (install.ts decideUpdate): the server's version against this running code. `frame` = the id of an
     * `update` frame to answer (update_status); else a check (welcome, the timer, the last session or script ending while
     * an update waits) that logs each new outcome once. go = record the attempt, close the connection, update after.
     */
    async function checkUpdate(now: boolean, frame?: string) {
      if (ended || (frame === undefined && checking)) return;
      checking = true;
      const offered = await serverVersion(url).catch((e) => `Couldn't read ${url}${RUNNER_VERSION_PATH}: ${errText(e)}`);
      checking = false;
      if (ended) return;
      if (typeof offered === "string") {
        if (frame === undefined) return updateLog(`Update check skipped: ${offered}`);
        log(`The server asked for an update: ${offered}`);
        return send({ t: "update_status", id: frame, state: "failed", from: VERSION, to: null, detail: offered });
      }
      const d = decideUpdate({
        offered, running: { version: VERSION, protocol: RUNNER_PROTOCOL },
        off: selfUpdateOff({ service: SERVICE, checkout: SERVER_CHECKOUT, autoUpdate: cfg.autoUpdate, elsewhere: ROOT_PROBLEM }),
        busy: { sessions: sessions.size, scripts: scripts.size }, now, last: readState().update ?? null, nowMs: Date.now(),
      });
      if (frame !== undefined) {
        log(`The server asked for an update${now ? " now" : ""}: ${d.detail}`);
        send({ t: "update_status", id: frame, state: d.state, from: VERSION, to: offered.version, detail: d.detail });
      } else if (!d.go && d.state !== "current") updateLog(d.detail);
      updateWaits = d.state === "waiting";
      if (!d.go || !SERVICE) return;
      const prev = readState().update;
      const attempt: UpdateAttempt = { from: VERSION, to: offered.version, at: new Date().toISOString() };
      writeState({ update: attempt });
      planned = { service: SERVICE, attempt, reinstall: prev?.to === offered.version }; // a try at it that didn't land: bun install again
      log(`Update ${VERSION} → ${offered.version}: closing the connection`);
      end("update", `updating to ${offered.version}`);
    }
    /** A session or script ended: an update waiting for them goes once none runs. */
    const ranOut = () => { if (updateWaits && !sessions.size && !scripts.size) void checkUpdate(false); };
    // A dead connection (the server asleep or gone) may never close by itself: give up on it after DEAD_MS without a frame.
    const timer = setInterval(() => {
      if (!opened && Date.now() - lastFrameAt > OPEN_TIMEOUT_MS) end("failed", "timed out");
      else if (opened && Date.now() - lastFrameAt > DEAD_MS) end("connected", `no frame for ${Math.round(DEAD_MS / 1000)} s`);
    }, Math.min(5_000, Math.max(250, Math.floor(DEAD_MS / 3))));

    ws.onopen = () => {
      opened = true;
      lastFrameAt = Date.now();
      send({
        t: "hello", version: VERSION, protocol: RUNNER_PROTOCOL, os: osLine(), arch: os.arch(), hostname: os.hostname(), roots: cfg.roots, node: process.version,
        credsDir: cfg.credsDir, credsDirExists: fs.existsSync(cfg.credsDir), // existence only: never listed or read
      });
      writeState({ lastConnectedAt: new Date().toISOString(), lastUrl: url });
    };
    ws.onerror = () => { /* close follows */ };
    ws.onclose = (ev) => {
      if (ev.code === CLOSE_REVOKED) return end("rejected", "token revoked");
      if (opened) return end("connected", ev.reason || `closed (${ev.code})`);
      // The handshake failed: a WebSocket can't read the HTTP status, so ask the same path whether the token is the reason.
      void fetch(`${url}${RUNNER_WS_PATH}`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10_000) })
        .then((r) => end(r.status === 401 ? "rejected" : "failed", `HTTP ${r.status}`), (e) => end("failed", netErrorText(e, process.platform)));
    };
    ws.onmessage = (ev) => {
      if (ended) return; // closed (an update, a dead connection): nothing new starts on it
      lastFrameAt = Date.now();
      let f: ServerFrame;
      try { f = JSON.parse(String(ev.data)); } catch { return; }
      switch (f.t) {
        case "welcome":
          welcome = f;
          configure(f.guard, f.caps);
          log(`Connected to ${url} as "${f.name}"${f.update === "ok" ? "" : ` (update ${f.update})`}`);
          writeState({ machineId: f.machineId, name: f.name });
          updateTimer ??= setInterval(() => void checkUpdate(false), UPDATE_EVERY_MS);
          if (f.update !== "ok") void checkUpdate(false);
          return;
        case "update": return void checkUpdate(f.now === true, String(f.id ?? ""));
        case "config":
          configure(f.guard, f.caps);
          log("The server updated the guard / tools.");
          return;
        case "script": return script(f);
        case "script_kill": return scripts.get(f.runId)?.kill();
        case "ping": return send({ t: "pong" });
        case "watch_stats": return stats.set(f.on === true);
        case "watch_battery": return battery.set(f.on === true);
        case "notes_get": return notesGet(f);
        case "notes_put": return notesPut(f); // synchronous: on disk before the next frame (the session's `open`)
        case "usage_get": return usageGet(f);
        case "revoked": log("This machine was revoked in the app."); return;
        case "open": return open(f);
        case "input": return sessions.get(f.task)?.push(f.m);
        case "input_end": return sessions.get(f.task)?.endInput();
        case "mcp": return sessions.get(f.task)?.mcpIn(f.server, f.m);
        case "rpc_result": { for (const s of sessions.values()) if (s.answer(f.id, f.result)) return; return; }
        case "hook_result": { for (const s of sessions.values()) if (s.hookResult(f.id, f.output)) return; return; }
        case "control": {
          const s = sessions.get(f.task);
          if (!s) return send({ t: "control_done", id: f.id, task: f.task, ...(f.op === "close" ? {} : { error: "No session for this task." }) });
          s.control(f.op, f.mode).then(
            () => send({ t: "control_done", id: f.id, task: f.task }),
            (e) => send({ t: "control_done", id: f.id, task: f.task, error: errText(e) }),
          );
        }
      }
    };

    /** A script step of a task (script.ts): answered by script_done; killed with the connection. */
    function script(f: Extract<ServerFrame, { t: "script" }>) {
      if (!welcome) return send({ t: "script_done", runId: f.runId, outcome: "error", exitCode: null, output: "The runner isn't ready yet." });
      let over = false;
      const h = startScript(f, { name: welcome.name, roots: cfg.roots, guard, caps: link.caps }, (d) => {
        over = true;
        scripts.delete(f.runId);
        log(`Script ${f.runId} (task ${f.task}): ${d.outcome}${d.exitCode !== null ? ` (exit ${d.exitCode})` : ""}`);
        send(d);
        ranOut();
      });
      if (!over) scripts.set(f.runId, h);
    }

    /** `notes_get` (runner 0.7.0+): the task's notes folder (remoteNotesDir) as one `notes` frame (split when long). */
    function notesGet(f: Extract<ServerFrame, { t: "notes_get" }>) {
      const id = String(f.id ?? "");
      if (!isTaskId(f.task)) return send({ t: "notes", id, files: {}, error: "Not a task id." });
      const dir = remoteNotesDir(f.task);
      try {
        const { files, skipped } = readNotes(dir, guard.protectedFiles);
        log(`Task ${f.task}: sent ${Object.keys(files).length} notes files${leftOut(skipped)}`);
        send({ t: "notes", id, files });
      } catch (e) {
        logError(`Task ${f.task}: couldn't read ${dir}: ${errText(e)}`);
        send({ t: "notes", id, files: {}, error: `Couldn't read ${dir}: ${errText(e)}` });
      }
    }

    /** `usage_get` (runner 0.11.0+): this machine's plan meters (usage.ts), with the env its agents get (its own login). */
    function usageGet(f: Extract<ServerFrame, { t: "usage_get" }>) {
      const id = String(f.id ?? "");
      void readUsage({ ...scrubEnv(process.env, guard), CLAUDE_AGENT_SDK_CLIENT_APP: `dull-runner/${VERSION}` }).then((r) => {
        if ("error" in r) logError(`Plan meters: ${r.error}`);
        send({ t: "usage", id, ...r });
      });
    }

    /** `notes_put` (runner 0.7.0+): the task's notes, written into remoteNotesDir before its session opens here. */
    function notesPut(f: Extract<ServerFrame, { t: "notes_put" }>) {
      if (!isTaskId(f.task)) return;
      const dir = remoteNotesDir(f.task);
      try {
        prepareNotesDir(dir);
        const { written, skipped } = writeNotes(dir, f.files, guard.protectedFiles);
        log(`Task ${f.task}: wrote ${written} notes files into ${dir}${leftOut(skipped)}`);
      } catch (e) {
        logError(`Task ${f.task}: couldn't write the notes into ${dir}: ${errText(e)}`);
      }
    }

    /** A task's query, in its project's folder, which must be inside this runner's roots. */
    function open(f: Extract<ServerFrame, { t: "open" }>) {
      const refuse = (error: string) => { logError(`Refused task ${f.task}: ${error}`); send({ t: "ended", task: f.task, error }); };
      if (!welcome) return refuse("The runner isn't ready yet.");
      const cwd = String(f.options?.cwd ?? "");
      let real: string;
      try { real = fs.realpathSync(cwd); } catch { return refuse(`Folder not found on ${welcome.name}: ${cwd}`); }
      const roots = cfg.roots.flatMap((r) => { try { return [fs.realpathSync(r)]; } catch { return []; } });
      if (!insideRoots(real, roots, process.platform === "win32"))
        return refuse(`${cwd} is outside this runner's folders (${cfg.roots.join(", ")}). Move the project or add its folder to roots in ${HOME}/config.json.`);
      const refused = refusedOptions(f.options as Record<string, unknown>);
      if (refused) return refuse(refused);
      // The notes folder the agent's prompt names: private to this user before the agent writes there.
      if (isTaskId(f.task)) {
        try { prepareNotesDir(remoteNotesDir(f.task)); } catch (e) { return refuse(`Its notes folder isn't private: ${errText(e)}`); }
      }
      sessions.get(f.task)?.close();
      const s = new Session(f.task, link, () => {
        if (sessions.get(f.task) === s) sessions.delete(f.task);
        ranOut();
      });
      sessions.set(f.task, s);
      try {
        s.start(f.options);
        log(`Task ${f.task}: session in ${cwd}`);
      } catch (e) {
        sessions.delete(f.task);
        refuse(`Couldn't start the agent: ${errText(e)}`);
      }
    }
  });
}
