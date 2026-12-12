import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { Task } from "../../shared/types.ts";
import {
  applyTaskFields, draftFrom, extension, extensionFiles, extensionRoutes, extensions, extensionsDir, extState, loadExtensions, notLoadedLines,
  setTaskExt, taskExt,
} from "../src/extensions.ts";

/** A folder of extension folders: name -> the text of its index.ts (null = a folder without one). */
function root(folders: Record<string, string | null>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dull-ext-"));
  for (const [name, text] of Object.entries(folders)) {
    fs.mkdirSync(path.join(dir, name));
    if (text !== null) fs.writeFileSync(path.join(dir, name, "index.ts"), text);
  }
  fs.writeFileSync(path.join(dir, "README.md"), "not a folder");
  return dir;
}
const task = (ext?: Record<string, unknown>) => ({ id: "t1", title: "T", ...(ext ? { ext } : {}) }) as Task;

const GOOD = `
let ready = false;
export default {
  id: "good",
  init() { ready = true; },
  state: () => ({ ready }),
  taskFields(t: any, body: any, create: boolean) {
    if (body === undefined) return;
    if (typeof body.label !== "string") return "label must be text.";
    t.ext = { ...t.ext, good: { label: body.label, create } };
    if (!create) return () => { t.ext.good.saved = true; };
  },
  draftFrom(from: any, draft: any) { if (from.ext?.good) draft.ext = { good: from.ext.good }; },
};`;

describe("extensionsDir", () => {
  it("is server/src/extensions, another folder, or none", () => {
    expect(extensionsDir(undefined)).toBe(path.resolve(import.meta.dirname, "../src/extensions"));
    expect(extensionsDir("")).toBe(path.resolve(import.meta.dirname, "../src/extensions"));
    expect(extensionsDir("off")).toBeNull();
    expect(extensionsDir(os.tmpdir())).toBe(path.resolve(os.tmpdir()));
  });
});

describe("extensionFiles", () => {
  it("takes folders with an index.ts, by name; not files, folders without one or a missing root", () => {
    const dir = root({ zeta: "export default {};", alpha: "export default {};", empty: null });
    expect(extensionFiles(dir)).toEqual([
      { id: "alpha", file: path.join(dir, "alpha", "index.ts") },
      { id: "zeta", file: path.join(dir, "zeta", "index.ts") },
    ]);
    expect(extensionFiles(path.join(dir, "missing"))).toEqual([]);
    expect(extensionFiles(null)).toEqual([]);
  });
});

describe("loadExtensions", () => {
  it("loads none when off", async () => {
    await loadExtensions(extensionsDir("off"));
    expect(extensions()).toEqual([]);
  });

  it("loads the good one, runs its init, and logs and leaves out every one that fails", async () => {
    const dir = root({
      good: GOOD,
      "other-id": `export default { id: "something-else" };`,
      throws: `throw new Error("boom at import");`,
      "bad-init": `export default { id: "bad-init", init() { throw new Error("boom in init"); }, state: () => 1 };`,
      "no-default": `export const id = "no-default";`,
      Bad_Name: `export default { id: "Bad_Name" };`,
      // routes that aren't a Router: refused before its init runs, and nothing of it stays (state, task fields)
      "bad-routes": `export default { id: "bad-routes", routes: {}, init() { (globalThis as any).badRoutesInit = true; }, state: () => 1, taskFields() {} };`,
      empty: null,
    });
    const lines: string[] = [];
    const mounted = extensionRoutes.stack.length;
    const failed = await loadExtensions(dir, (l) => lines.push(l));
    expect(extensions().map((e) => e.id)).toEqual(["good"]);
    expect(extension("good")).toBeDefined();
    expect(extension("bad-init")).toBeUndefined();
    expect(lines.toSorted()).toEqual([
      "Extension Bad_Name not loaded: its folder's name must be lowercase letters, digits and dashes",
      "Extension bad-init not loaded: boom in init",
      "Extension bad-routes not loaded: its routes are not an Express Router",
      "Extension no-default not loaded: index.ts has no default export",
      `Extension other-id not loaded: its id is "something-else", not its folder's name`,
      "Extension throws not loaded: boom at import",
    ]);
    expect(extState()).toEqual({ good: { ready: true } });
    expect((globalThis as { badRoutesInit?: boolean }).badRoutesInit).toBeUndefined();
    expect(applyTaskFields(task(), { "bad-routes": {} }, true)).toBe('No extension "bad-routes" takes task fields here.');
    expect(extensionRoutes.stack).toHaveLength(mounted); // GOOD has no routes, and no failed one left a mount behind

    // The failures come back (the boot shows them to the owner), and each one's line is what the restart preflight looks for.
    expect(failed.map((f) => f.id).toSorted()).toEqual(["Bad_Name", "bad-init", "bad-routes", "no-default", "other-id", "throws"]);
    expect(failed.find((f) => f.id === "bad-init")?.why).toBe("boom in init");
    expect(notLoadedLines(["Dull server on 127.0.0.1:4280", ...lines, ""].join("\r\n"))).toEqual(lines);
    expect(notLoadedLines("Dull server on 127.0.0.1:4280\nsaid: Extension x not loaded: y\n")).toEqual([]);

    // The same id from another folder: the first stays.
    const again: string[] = [];
    await loadExtensions(root({ good: GOOD }), (l) => again.push(l));
    expect(again).toEqual(["Extension good not loaded: an extension with this id is already loaded"]);
    expect(extensions()).toHaveLength(1);
  });

  it("hands each extension its part of a request's ext, and refuses what no extension takes", () => {
    const t = task();
    expect(applyTaskFields(t, undefined, true)).toEqual([]);
    expect(t.ext).toBeUndefined();
    expect(applyTaskFields(t, { good: { label: "a" } }, true)).toEqual([]);
    expect(t.ext).toEqual({ good: { label: "a", create: true } });
    expect(applyTaskFields(t, { good: { label: 1 } }, false)).toBe("label must be text.");
    expect(applyTaskFields(t, { nope: {} }, false)).toBe('No extension "nope" takes task fields here.');
    for (const bad of [null, [], "x", 3]) expect(applyTaskFields(t, bad, false)).toBe("ext must be an object keyed by extension id.");
    expect(t.ext).toEqual({ good: { label: "a", create: true } });

    // Side effects come back to run once the task is saved, not before.
    const afterSave = applyTaskFields(t, { good: { label: "b" } }, false);
    expect(afterSave).toHaveLength(1);
    expect(t.ext).toEqual({ good: { label: "b", create: false } });
    for (const run of afterSave as (() => void)[]) run();
    expect(t.ext).toEqual({ good: { label: "b", create: false, saved: true } });
  });

  it("lets each extension copy its fields onto a draft", () => {
    const draft = task();
    draftFrom(task({ good: { label: "a" } }), draft);
    expect(draft.ext).toEqual({ good: { label: "a" } });
    const plain = task();
    draftFrom(task(), plain);
    expect(plain.ext).toBeUndefined();
  });
});

describe("taskExt, setTaskExt", () => {
  it("reads, sets and drops one extension's fields; a task with none left has no ext", () => {
    const t = task();
    expect(taskExt(t, "a")).toBeUndefined();
    setTaskExt(t, "a", { n: 1 });
    setTaskExt(t, "b", "x");
    expect(t.ext).toEqual({ a: { n: 1 }, b: "x" });
    expect(taskExt<{ n: number }>(t, "a")?.n).toBe(1);
    setTaskExt(t, "a", undefined);
    expect(t.ext).toEqual({ b: "x" });
    setTaskExt(t, "b", undefined);
    expect("ext" in t).toBe(false);
  });
});
