// An adapter's integration.json (docs/INTEGRATIONS.md): its zod schema and the pure helpers around it (tool names, job id
// patterns, send fields as tool inputs, the "<id>:<job>" waits). Nothing here touches the disk or the store.
import path from "node:path";
import { z } from "zod";
import type { FleetReturns } from "../../../shared/types.ts";

export const PROTOCOL = 1;
export const RETURNS: readonly FleetReturns[] = ["result", "commits", "branch", "draft-pr"];
export const OPTIONAL_OPS = ["say", "drop", "reopen", "files"] as const;
export type OptionalOp = (typeof OPTIONAL_OPS)[number];
export const DEFAULT_JOB_ID = "[A-Za-z0-9][A-Za-z0-9._-]{0,63}";
/** Ids an integration can't take: agent ids start with them ("task:<id>", "sub:<id>:<n>", "dull"), and Task.awaiting mixes both. */
const RESERVED = new Set(["task", "sub", "dull"]);
/** The generic send fields: a manifest's send.fields can't reuse them. */
const SEND_KEYS = new Set(["title", "body", "repo", "base", "workBranch", "returns", "task", "fields"]);
const ID = /^[a-z][a-z0-9-]{1,30}$/;

const validRegex = (src: string) => { try { new RegExp(src); return true; } catch { return false; } };
/** A file named by the manifest: a plain relative path inside its folder. */
const relFile = z.string().trim().min(1).max(200)
  .refine((p) => !path.isAbsolute(p) && !/^[a-z]:/i.test(p) && !p.split(/[\\/]/).some((s) => s === ".." || s === ""), "must be a plain path inside the folder");

export const manifestSchema = z.object({
  protocol: z.literal(PROTOCOL),
  id: z.string().regex(ID, "must match ^[a-z][a-z0-9-]{1,30}$").refine((id) => !RESERVED.has(id), "is reserved (task, sub, dull)"),
  name: z.string().trim().min(1).max(60),
  description: z.string().trim().min(1).max(600),
  command: z.array(z.string().min(1)).min(1),
  icon: relFile.refine((p) => /\.(png|webp)$/i.test(p), "must be a .png or .webp file").optional(),
  requiresTool: z.string().trim().min(1).max(80).optional(),
  platforms: z.array(z.string().min(1)).optional(),
  jobId: z.string().min(1).max(200).refine(validRegex, "isn't a valid regex").optional(),
  guide: relFile.optional(),
  send: z.object({
    repo: z.boolean().optional(),
    returns: z.array(z.enum(RETURNS as [FleetReturns, ...FleetReturns[]])).min(1).optional(),
    fields: z.record(z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,40}$/), z.record(z.string(), z.unknown()))
      .refine((f) => !Object.keys(f).some((k) => SEND_KEYS.has(k)), "can't reuse title, body, repo, base, workBranch, returns or task")
      .optional(),
    required: z.array(z.string()).optional(),
  }).optional(),
  ops: z.array(z.enum(OPTIONAL_OPS)).optional(),
  blockedCommands: z.array(z.string().min(1).refine(validRegex, "isn't a valid regex")).optional(),
  report: z.object({ required: z.boolean().optional(), guide: relFile.optional() }).optional(),
  improvements: z.object({ projectId: z.string().trim().min(1).optional(), guide: relFile.optional() }).optional(),
  routineTag: z.string().trim().toLowerCase().min(1).max(40).optional(),
  poll: z.object({
    jobSeconds: z.number().int().min(5).max(3600).optional(),
    eventsSeconds: z.number().int().min(5).max(900).optional(),
  }).optional(),
  /** Off until the owner switches it on in Settings (a demo shouldn't reach every task of a fresh install). */
  disabled: z.boolean().optional(),
});
export type Manifest = z.infer<typeof manifestSchema>;

/** Why a manifest's text isn't one, in plain words, or the manifest. Pure. */
export function parseManifest(text: string): { manifest: Manifest } | { problem: string } {
  let raw: unknown;
  try { raw = JSON.parse(text.replace(/^﻿/, "")); } catch (e: any) { return { problem: `integration.json isn't JSON: ${String(e?.message ?? e)}` }; }
  const r = manifestSchema.safeParse(raw);
  if (!r.success) {
    const issues = r.error.issues.slice(0, 4).map((i) => `${i.path.join(".") || "(root)"} ${i.message}`);
    return { problem: `integration.json: ${issues.join("; ")}` };
  }
  const m = r.data;
  const fields = Object.keys(m.send?.fields ?? {});
  const unknown = (m.send?.required ?? []).filter((k) => !fields.includes(k));
  if (unknown.length) return { problem: `integration.json: send.required names fields send.fields lacks: ${unknown.join(", ")}` };
  for (const [k, schema] of Object.entries(m.send?.fields ?? {})) {
    try { z.fromJSONSchema(schema as any); } catch (e: any) { return { problem: `integration.json: send.fields.${k} isn't a JSON schema zod can read: ${String(e?.message ?? e)}` }; }
  }
  return { manifest: m };
}

/** Tool names start with it: "<prefix>_send" (dashes as underscores). Pure. */
export const toolPrefix = (id: string) => id.replace(/-/g, "_");
/** "my-tool" -> "myTool": the start of an older Task field name (legacy `<camel>Report`, migrate.ts). Pure. */
export const camelId = (id: string) => id.replace(/-([a-z0-9])/g, (_, c: string) => c.toUpperCase());
/** The manifest's job id pattern as a whole-id regex. Pure. */
export const jobIdRegex = (m: Pick<Manifest, "jobId">) => new RegExp(`^(?:${m.jobId ?? DEFAULT_JOB_ID})$`);
/** The manifest's job id pattern for finding ids in text (global; not inside a longer word). Pure. */
export const jobIdScan = (m: Pick<Manifest, "jobId">) => new RegExp(`(?<![A-Za-z0-9_.-])(?:${m.jobId ?? DEFAULT_JOB_ID})(?![A-Za-z0-9_-])`, "g");
/** The ops it supports beyond the required ones. */
export const hasOp = (m: Pick<Manifest, "ops">, op: OptionalOp) => !!m.ops?.includes(op);
/** What its jobs may hand back (send.returns, default "result" only). */
export const returnsOf = (m: Pick<Manifest, "send">): FleetReturns[] => m.send?.returns ?? ["result"];
/** It asks its coordinators for a usage report (<id>_report): report.required, or improvements to fold them into. */
export const wantsReport = (i: { manifest: Pick<Manifest, "report" | "improvements"> }) => !!i.manifest.report?.required || !!i.manifest.improvements;
/** Its job poll and events wait, in seconds. */
export const pollOf = (m: Pick<Manifest, "poll">) => ({ jobSeconds: m.poll?.jobSeconds ?? 60, eventsSeconds: m.poll?.eventsSeconds ?? 240 });

/** The manifest's send.fields as zod inputs for <id>_send (required ones without .optional()). Pure. */
export function sendFieldShape(m: Pick<Manifest, "send">): Record<string, z.ZodType> {
  const required = new Set(m.send?.required ?? []);
  return Object.fromEntries(Object.entries(m.send?.fields ?? {}).map(([k, schema]) => {
    const t = z.fromJSONSchema(schema as any) as z.ZodType;
    return [k, required.has(k) ? t : t.optional()];
  }));
}

/** Whether a Tools entry is the one `requiresTool` names (its id, or its name, any case). Pure. */
export const toolMatches = (c: { id: string; name: string }, req: string) =>
  c.id === req || c.name.trim().toLowerCase() === req.trim().toLowerCase();

/** What a coordinator waits on for an integration's job (Task.awaiting, <id>_wait): "<id>:<job id>". */
export const awaitKey = (id: string, job: string) => `${id}:${job}`;

/** A Task.awaiting entry (or ask) as an integration wait; null = an agent id ("task:…", "sub:…", "dull"). Pure. */
export function splitAwait(a: string): { id: string; job: string } | null {
  const i = a.indexOf(":");
  if (i < 0) return null;
  const id = a.slice(0, i), job = a.slice(i + 1);
  return ID.test(id) && !RESERVED.has(id) && job ? { id, job } : null;
}
