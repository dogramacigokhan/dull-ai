// A test integration, "acme" (Acme), switched on in this test file's own data folder (test/setup.ts): its integration.json
// goes to <DATA_DIR>/integrations/acme, DULL_INTEGRATIONS=data keeps the repo's adapters out, scan() finds it and
// setDetected makes it on (no requiresTool: no Tools entry needed).
import fs from "node:fs";
import path from "node:path";
import { DATA_DIR } from "../src/store.ts";
import { getIntegration, scan, setDetected, type Integration } from "../src/integrations/registry.ts";

export const ACME_MANIFEST = {
  protocol: 1,
  id: "acme",
  name: "Acme",
  description: "A test fleet.",
  command: ["bun", "adapter.mjs"],
  jobId: "j-[1-9][0-9]*",
  send: { repo: true, returns: ["result", "commits", "branch", "draft-pr"], fields: { needs: { type: "array", items: { type: "string" } } } },
  ops: ["say", "drop", "reopen", "files"],
  report: { required: true },
  improvements: { projectId: "acme-tool" },
  routineTag: "acme-fleet",
};

/** Writes acme's manifest (with `extra` on top), scans and marks it available; returns it. */
export function installAcme(extra: Record<string, unknown> = {}): Integration {
  const dir = path.join(DATA_DIR, "integrations", "acme");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "integration.json"), JSON.stringify({ ...ACME_MANIFEST, ...extra }));
  process.env.DULL_INTEGRATIONS = "data";
  scan();
  setDetected("acme", { available: true, at: new Date().toISOString() });
  return getIntegration("acme")!;
}
