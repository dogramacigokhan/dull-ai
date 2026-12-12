// Screenshots of every route (docs/DESIGN.md §2) at phone (390px) and desktop (1440px) size against a running
// server, driving the installed Edge (Chrome off Windows) through playwright-core (no browser download). It signs
// in through POST /api/login with a password that is never printed. Per shot it reports console errors, failed requests
// (4xx/5xx) and horizontal overflow. It never presses anything that spends Claude usage (Suggest, Start, Optimize,
// Ask, Send).
//
// Usage (from web/): bun scripts/shots.mjs [scene …]
//   SHOTS_URL      the server (default http://localhost:4280)
//   SHOTS_PASSWORD the server's password (the owner's own runs)
//   SHOTS_SETUP=1  only for a throwaway server (temp data + temp DULL_SECRETS_DIR) without a password yet: the
//                  script creates a random one through the loopback setup. Never against the real server.
//   SHOTS_OUT      where the PNGs go (default <os tmp>/dull-shots); keep them out of the repo
//   SHOTS_TASK   a draft task id: /new?task, pick a routine + its popups, the draft's run page
//   SHOTS_RUN    a started task id: the run page and the node panel (light + dark). Scenes with a group run only
//                when asked by name or group: `migrate` (SHOTS_RUN a task that can migrate: the Tasks row's ⋯ menu,
//                the Migrate sheet, the sheet on "Next step", the Run page with its migration strip if one is scheduled)
//   SHOTS_AGENT  the thread to open (default "dull")
//   SHOTS_ROUTINE the routine detail to open (default "small-feature")
//   SHOTS_PROJECT the project card whose Edit panel opens (a name on it; default the first card)
//   SHOTS_BROWSER a playwright channel (default msedge on Windows, else chrome)
//   SHOTS_FAKE   only for a throwaway server: a JSON file laid over GET /api/state, { usage, tasks: { <id>: fields },
//                ext: { <id>: … } } (usage and each task merge one level deep; an extension lays its own part over
//                with its shots.mjs), with the SSE usage/ext events ignored (and task events when tasks are given)
// An extension's own scenes and its part of SHOTS_FAKE: web/src/extensions/<id>/shots.mjs, when the folder is there
// (docs/EXTENSIONS.md): `scenes({ go, tap, enc, run, task })` returns more scenes, `fake(state, fake)` the AppState.
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright-core";

const base = (process.env.SHOTS_URL ?? "http://localhost:4280").replace(/\/$/, "");
const out = process.env.SHOTS_OUT ?? path.join(os.tmpdir(), "dull-shots");
const task = process.env.SHOTS_TASK;
const run = process.env.SHOTS_RUN;
const agent = process.env.SHOTS_AGENT ?? "dull";
const routine = process.env.SHOTS_ROUTINE ?? "small-feature";
const editProject = process.env.SHOTS_PROJECT;
const fake = process.env.SHOTS_FAKE ? JSON.parse(readFileSync(process.env.SHOTS_FAKE, "utf8")) : null;
mkdirSync(out, { recursive: true });

/** The extensions' shots.mjs files (web/src/extensions/<id>/shots.mjs), in the order of their ids. */
const extDir = path.resolve(import.meta.dirname, "../src/extensions");
const exts = [];
for (const id of existsSync(extDir) ? readdirSync(extDir).sort() : []) {
  const file = path.join(extDir, id, "shots.mjs");
  if (existsSync(file)) exts.push(await import(pathToFileURL(file).href));
}

/** SHOTS_FAKE over the AppState: usage and tasks here, then each extension's part (its fake). */
function fakeState(state) {
  const next = {
    ...state,
    usage: { ...state.usage, ...fake.usage },
    tasks: state.tasks?.map((t) => ({ ...t, ...fake.tasks?.[t.id] })),
  };
  return exts.reduce((s, e) => (e.fake ? e.fake(s, fake) : s), next);
}

/** Routes GET /api/state through fakeState and drops the SSE listeners that would replace the overlay. */
async function applyFake(ctx) {
  await ctx.route(
    (url) => url.pathname === "/api/state",
    async (route) => {
      if (route.request().method() !== "GET") return route.fallback();
      const response = await route.fetch();
      if (!response.ok()) return route.fulfill({ response });
      await route.fulfill({ json: fakeState(await response.json()) });
    },
  );
  await ctx.addInitScript(
    (skip) => {
      const add = EventSource.prototype.addEventListener;
      EventSource.prototype.addEventListener = function (type, ...rest) {
        if (!skip.includes(type)) add.call(this, type, ...rest);
      };
    },
    ["usage", "ext", ...(fake.tasks ? ["task"] : [])],
  );
}

/** SHOTS_PASSWORD, or (SHOTS_SETUP=1, a throwaway server without one) a random password created here. */
async function signInPassword() {
  if (process.env.SHOTS_PASSWORD) return process.env.SHOTS_PASSWORD;
  const status = await fetch(`${base}/api/auth`).then((r) => r.json());
  if (process.env.SHOTS_SETUP === "1" && !status.configured && status.canSetup) {
    const password = randomBytes(18).toString("base64url");
    const r = await fetch(`${base}/api/auth/setup`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password }),
    });
    if (r.status !== 204) throw new Error(`password setup failed: HTTP ${r.status}`);
    return password;
  }
  throw new Error(
    status.configured
      ? "set SHOTS_PASSWORD to this server's password"
      : "this server has no password yet: create it at http://localhost:4280 (SHOTS_SETUP=1 is only for a throwaway server)",
  );
}

let password = "";
const redact = (s) =>
  password
    ? String(s).replaceAll(password, "<password>").replaceAll(encodeURIComponent(password), "<password>")
    : String(s);
const say = (...a) => console.log(redact(a.join(" ")));
try {
  password = await signInPassword();
} catch (e) {
  say("SIGN-IN FAILED:", e.message);
  process.exit(1);
}

const sizes = {
  phone: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
  desktop: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 },
};

/** Click the first visible element with this role + name, centred first so fixed bars never cover it. */
const tap = async (page, role, name) => {
  const loc = page.getByRole(role, { name }).filter({ visible: true }).first();
  await loc.evaluate((el) => el.scrollIntoView({ block: "center" }));
  await loc.click();
  await page.waitForTimeout(500);
};
const go = (p) => (page) => page.goto(base + p);
const enc = encodeURIComponent;
/** The Tasks page with SHOTS_RUN's row menu (⋯) open. */
const rowMenu = async (page) => {
  await go("/tasks")(page);
  const button = page
    .locator(`a[href="/tasks/${enc(run)}"]`)
    .getByRole("button", { name: /^Actions for / })
    .filter({ visible: true })
    .first();
  await button.evaluate((el) => el.scrollIntoView({ block: "center" }));
  await button.click();
  await page.waitForTimeout(500);
};
/** The Migrate sheet from the row menu (never "Cancel migration"). */
const migrateSheet = async (page) => (await rowMenu(page), tap(page, "menuitem", /^Migrate to/));

// [name, open(page), { full, only: "phone" | "desktop", dark, need, group }]
const scenes = [
  ["login", go("/login")],
  ["dashboard", go("/"), { full: true, dark: true }],
  ["node-panel", go(`/?task=${enc(run ?? task ?? "")}`), { need: run ?? task, dark: !!run }],
  ["system", go("/system"), { full: true }],
  ["tasks", go("/tasks"), { full: true }],
  ["new", go("/new")],
  ["new-draft", go(`/new?task=${enc(task ?? "")}`), { need: task, dark: true }],
  ["pick", go(`/tasks/${enc(task ?? "")}/routine`), { need: task, full: true }],
  [
    "pick-edit",
    async (p) => (await go(`/tasks/${enc(task)}/routine`)(p), tap(p, "button", "Edit for this task")),
    { need: task },
  ],
  [
    "pick-custom",
    async (p) => (await go(`/tasks/${enc(task)}/routine`)(p), tap(p, "button", /Custom routine/)),
    { need: task },
  ],
  ["run-draft", go(`/tasks/${enc(task ?? "")}`), { need: task }],
  ["run", go(`/tasks/${enc(run ?? "")}`), { need: run, dark: true }],
  // the tray's question (a task with a pending question): Answer opens the form in the sheet
  ["run-answer", async (p) => (await go(`/tasks/${enc(run)}`)(p), tap(p, "button", "Answer")), { need: run }],
  [
    "run-script",
    async (p) => {
      await go(`/tasks/${enc(run)}`)(p);
      await p
        .getByRole("button", { name: /exit \d/ })
        .first()
        .click(); // a script row (tracker or feed) opens the ScriptSheet
    },
    { need: run },
  ],
  // migration (docs/MACHINES.md §11.5): it opens the menu and the sheet, never presses Migrate or Cancel
  ["migrate-menu", rowMenu, { need: run, group: "migrate" }],
  ["migrate-sheet", migrateSheet, { need: run, group: "migrate" }],
  [
    "migrate-step",
    async (p) => {
      await migrateSheet(p);
      // a plain click: tap's scrollIntoView would scroll the phone drawer's header away
      await p.getByRole("button", { name: "Next step" }).click();
    },
    { need: run, group: "migrate" },
  ],
  ["migrate-run", go(`/tasks/${enc(run ?? "")}`), { need: run, group: "migrate" }],
  ["messages", go("/messages")],
  ["messages-new", async (p) => (await go("/messages")(p), tap(p, "button", "New message"))],
  ["thread", go(`/messages/${enc(agent)}`)],
  ["thread-brief", async (p) => (await go(`/messages/${enc(agent)}`)(p), tap(p, "button", /^Brief/))],
  ["routines", go("/routines"), { full: true }],
  ["routine", go(`/routines/${enc(routine)}`), { full: true }],
  [
    "routine-edit",
    async (p) => {
      await go(`/routines/${enc(routine)}`)(p);
      await tap(p, "button", "Routine actions");
      await tap(p, "menuitem", "Edit steps");
    },
  ],
  ["projects", go("/projects"), { full: true, dark: true }],
  ["project-add", async (p) => (await go("/projects")(p), tap(p, "button", "Add project"))],
  [
    "project-edit",
    async (p) => {
      await go("/projects")(p);
      const card = p
        .locator("article")
        .filter({ hasText: editProject ?? "" })
        .first();
      await card.evaluate((el) => el.scrollIntoView({ block: "center" }));
      await card.getByRole("button", { name: "Edit" }).click();
      await p.waitForTimeout(600);
    },
    { dark: true },
  ],
  ["tools", go("/tools"), { full: true }],
  ["schedules", go("/schedules"), { full: true, dark: true }],
  ["schedule-new", async (p) => (await go("/schedules")(p), tap(p, "button", /^New schedule/))],
  ["settings", go("/settings"), { full: true }],
  ["more", go("/more"), { only: "phone" }],
  ...exts.flatMap((e) => e.scenes?.({ go, tap, enc, run, task }) ?? []),
];

const only = process.argv.slice(2);
const browser = await chromium.launch({
  channel: process.env.SHOTS_BROWSER ?? (process.platform === "win32" ? "msedge" : "chrome"),
});
let problems = 0;

for (const scheme of ["light", "dark"])
  for (const [size, opts] of Object.entries(sizes)) {
    const todo = scenes.filter(
      ([name, , o = {}]) =>
        (only.length ? only.includes(name) || only.includes(o.group) : !o.group) &&
        (scheme === "light" || o.dark) &&
        (!o.only || o.only === size) &&
        (!("need" in o) || o.need),
    );
    if (!todo.length) continue;
    const ctx = await browser.newContext({ ...opts, colorScheme: scheme });
    try {
      // The context's request API shares its cookie jar: the session cookie lands in the browser context.
      const r = await ctx.request.post(`${base}/api/login`, { data: { password } });
      if (r.status() !== 204) throw new Error(`HTTP ${r.status()} ${await r.text()}`);
    } catch (e) {
      say("LOGIN FAILED", size, scheme, e.message.split("\n")[0]);
      await ctx.close();
      continue;
    }
    if (fake) await applyFake(ctx);
    for (const [name, open, o = {}] of todo) {
      const page = await ctx.newPage();
      const issues = [];
      page.on("console", (m) => m.type() === "error" && issues.push(`console: ${m.text()}`));
      page.on("pageerror", (e) => issues.push(`pageerror: ${e.message}`));
      page.on(
        "response",
        (r) => r.status() >= 400 && issues.push(`HTTP ${r.status()} ${r.request().method()} ${r.url()}`),
      );
      try {
        await open(page);
        await page.evaluate(() => document.fonts.ready);
        // Let skeletons resolve (lazy chunks, GET /api/system's process sample), then the first SSE sample.
        await page
          .waitForFunction(() => !document.querySelector('[data-slot="skeleton"]'), null, { timeout: 8000 })
          .catch(() => issues.push("still loading after 8s"));
        await page.waitForTimeout(1200);
        // Page-level horizontal scroll, plus the widest offenders not inside their own scroll/clip box.
        const wide = await page.evaluate(() => {
          const W = document.documentElement.clientWidth;
          const found = [];
          if (document.documentElement.scrollWidth > W + 1)
            found.push(`page scrollWidth ${document.documentElement.scrollWidth}`);
          for (const el of document.querySelectorAll("body *")) {
            const r = el.getBoundingClientRect();
            if (r.width === 0 || r.right <= W + 1) continue;
            let p = el.parentElement;
            let clipped = false;
            while (p && p !== document.body) {
              if (getComputedStyle(p).overflowX !== "visible") {
                clipped = true;
                break;
              }
              p = p.parentElement;
            }
            if (!clipped && getComputedStyle(el).position !== "fixed")
              found.push(
                `${el.tagName.toLowerCase()}.${String(el.className).split(" ").slice(0, 3).join(".")} (${Math.round(r.right)}px)`,
              );
            if (found.length >= 4) break;
          }
          return found;
        });
        if (wide.length) issues.push(`overflow: ${wide.join(" | ")}`);
        const file = path.join(out, `${name}-${size}${scheme === "dark" ? "-dark" : ""}.png`);
        await page.screenshot({ path: file, fullPage: !!o.full });
        say("saved", path.basename(file));
      } catch (e) {
        issues.push(`FAILED: ${e.message.split("\n")[0]}`);
      } finally {
        for (const i of issues) say("  !", name, size, scheme, i);
        problems += issues.length;
        await page.close();
      }
    }
    await ctx.close();
  }

await browser.close();
say(`done: ${problems} issue(s); shots in ${out}`);
process.exit(0);
