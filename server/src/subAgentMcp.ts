import fs from "node:fs";
import path from "node:path";
import { DATA_DIR, readJsonFile } from "./store.ts";

/**
 * Lean sub-agents (d-0120): the MCP servers a coordinator's coder / researcher / mechanic start without (their
 * AgentDefinition.disallowedTools). Dull's own server always; the login-wide ones (claude.ai connectors, plugins' servers)
 * unless the task names them. A server's names are known only from a session's init, so they are learned per machine and
 * login (data/mcp-servers.json) and applied from the next session on.
 */

/** The page tools (Artifact): no sub-agent gets them (owner, d-0120: pages are the coordinator's; the Artifact schema alone is about 10k tokens). */
export const PAGE_TOOLS = ["Artifact", "ArtifactComments", "ArtifactData", "ArtifactCheck"];

const CONNECTOR = "claude.ai ";
const PLUGIN = "plugin:";

/**
 * A server's `mcp__<name>` (its tools are `mcp__<name>__<tool>`), normalized as the CLI does: every character outside
 * [A-Za-z0-9_-] becomes "_"; for a claude.ai connector, runs of "_" then collapse to one and "_" is trimmed from both ends.
 */
export function mcpToolPrefix(server: string): string {
  let name = server.replace(/[^A-Za-z0-9_-]/g, "_");
  if (server.startsWith(CONNECTOR)) name = name.replace(/_+/g, "_").replace(/^_|_$/g, "");
  return `mcp__${name}`;
}

/** The login brings it to every session: a claude.ai connector or a plugin's server. */
const loginWide = (server: string) => server.startsWith(CONNECTOR) || server.startsWith(PLUGIN);

/** The name a task would use for it: "Sentry", "Google Drive" (connectors), "firebase" (plugin:firebase:firebase). */
const shortName = (server: string) =>
  (server.startsWith(CONNECTOR) ? server.slice(CONNECTOR.length) : server.split(":").at(-1) ?? "").trim();

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** uses names the server: its tool prefix, or its short name as a whole word (case-insensitive). */
function named(server: string, uses: string): boolean {
  if (uses.toLowerCase().includes(mcpToolPrefix(server).toLowerCase())) return true;
  const short = shortName(server);
  return !!short && new RegExp(`(?<![A-Za-z0-9])${escapeRegExp(short)}(?![A-Za-z0-9])`, "i").test(uses);
}

/**
 * disallowedTools entries for a task's sub-agents: `mcp__dull` first (coordinator-only tools), then every login-wide
 * server that uses doesn't name. Other servers (user, local or project scope) are never denied. Server-level specs only:
 * the CLI ignores prefix wildcards like `mcp__claude_ai_*`, and `mcp__*` would drop project servers too.
 */
export function subAgentMcpDenials(servers: readonly string[], uses: string): string[] {
  const out = new Set(["mcp__dull"]);
  for (const s of servers) if (loginWide(s) && !named(s, uses)) out.add(mcpToolPrefix(s));
  return [...out];
}

// ---------- learned server names (data/mcp-servers.json) ----------
const FILE = path.join(DATA_DIR, "mcp-servers.json");
let seen: Record<string, string[]> | null = null;

function load(): Record<string, string[]> {
  if (seen) return seen;
  const raw = readJsonFile<unknown>(FILE, () => ({}));
  seen = {};
  if (raw && typeof raw === "object" && !Array.isArray(raw))
    for (const [k, v] of Object.entries(raw)) if (Array.isArray(v)) seen[k] = v.filter((n): n is string => typeof n === "string");
  return seen;
}

/** One machine's sessions on one login (SessionPlan.loginKey; null: the machine's own). */
export const mcpServersKey = (machineId: string, loginKey: string | null): string => (loginKey ? `${machineId}/${loginKey}` : machineId);

/** A session's init named these servers: the login-wide ones join what is stored (a stale name is harmless). */
export function noteMcpServers(key: string, names: readonly string[]): void {
  const s = load();
  const had = s[key] ?? [];
  const add = [...new Set(names.filter((n) => loginWide(n) && !had.includes(n)))];
  if (!add.length) return;
  s[key] = [...had, ...add].sort();
  try {
    fs.writeFileSync(FILE + ".tmp", JSON.stringify(s, null, 2));
    fs.renameSync(FILE + ".tmp", FILE);
  } catch (e: any) {
    console.error(`mcp-servers.json not saved: ${e?.message ?? e}`); // still used until the server restarts
  }
}

/** The login-wide servers seen on that machine and login so far. */
export const seenMcpServers = (key: string): string[] => load()[key] ?? [];
