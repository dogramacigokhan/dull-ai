// The e2e fake extension (the `extensions` group runs its server with DULL_EXTENSIONS = this folder's parent): each hook
// the core calls today, doing something a case can see. docs/EXTENSIONS.md describes the interface.
import { Router } from "express";
import { publishExt, setTaskExt, taskExt, type ServerExtension } from "../../../../src/extensions.ts";

const ID = "fake-extension";
interface Fields { label: string; draftOf?: string }

let count = 0;
let initRan = false;

const routes = Router();
routes.get("/count", (_req, res) => { res.json({ count }); });
routes.post("/bump", (_req, res) => {
  count++;
  publishExt(ID);
  res.json({ count });
});

export default {
  id: ID,
  init() { initRan = true; },
  routes,
  state: () => ({ count, initRan }),
  /** `ext: { "fake-extension": { label } }` sets the label, null clears it. */
  taskFields(t, body) {
    if (body === undefined) return;
    if (body === null) return setTaskExt(t, ID, undefined);
    const label = (body as { label?: unknown }).label;
    if (typeof label !== "string" || !label.trim()) return "fake-extension: label must be text.";
    setTaskExt(t, ID, { label: label.trim() } satisfies Fields);
  },
  draftFrom(from, draft) {
    const kept = taskExt<Fields>(from, ID);
    if (kept) setTaskExt(draft, ID, { label: kept.label, draftOf: from.id } satisfies Fields);
  },
} satisfies ServerExtension;
